package main

// SSH guard (Security center): a small root service on every server, a copy of this binary named "nexguard" (the
// engine itself has no rights on the firewall). It reads the SSH logins in the system journal and tells the engine
// about brute force: a pattern (many usernames, many passwords, faster than a person types), never one mistake.
// The engine bans the IP on every server; the guard refuses new SSH connections from every IP the Security center bans,
// in its own firewall table (fail2ban, ufw and the other tables are never touched). An IP that keeps connecting while
// blocked is banned permanently. Stopping the guard removes its table.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const guardTable = "nexpanel_guard"

// what the engine tells the guard every 2 s (ctrl /ssh_bans)
type guardCfg struct {
	Watch     bool             `json:"watch"` // SSH brute force detection on
	Block     bool             `json:"block"` // block mode (else log only)
	Users     int              `json:"users"`
	Fails     int              `json:"fails"`
	Fast      int              `json:"fast"`
	Window    int              `json:"window"`
	PermTries int              `json:"perm_tries"`
	Temp      map[string]int64 `json:"temp"` // ip -> unix expiry
	Perm      []string         `json:"perm"`
}

// what the guard reports (ctrl /ssh_report)
type guardReport struct {
	IP    string `json:"ip"`
	Rule  string `json:"rule"`
	Fails int    `json:"fails"`
	Users int    `json:"users"`
	Secs  int64  `json:"secs"`
	Perm  bool   `json:"perm"`
	Tries int    `json:"tries"`
}

// ---- engine side ----

func handleSSHBans(w http.ResponseWriter, r *http.Request) {
	s := cfg()
	out := guardCfg{Watch: s.WafEnabled && s.WafSSH, Block: s.WafMode != "log", Users: s.SSHBfUsers, Fails: s.SSHBfFails, Fast: s.SSHBfFast,
		Window: s.SSHBfWindow, PermTries: s.SSHPermTries, Temp: map[string]int64{}, Perm: []string{}}
	if out.Watch && out.Block {
		now := time.Now().Unix()
		repMu.RLock()
		for ip, exp := range bans {
			if exp <= now || wafTrusted(ip, s) || ipIn(ip, s.WafSoft) {
				continue
			}
			if exp >= permBan {
				out.Perm = append(out.Perm, ip)
			} else {
				out.Temp[ip] = exp
			}
		}
		repMu.RUnlock()
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}

func handleSSHReport(w http.ResponseWriter, r *http.Request) {
	var e guardReport
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&e) != nil {
		http.Error(w, "bad report", http.StatusBadRequest)
		return
	}
	w.Write([]byte(`{"ok":true}`))
	ip, s := canonIP(e.IP), cfg()
	if ip == "" || !s.WafEnabled || !s.WafSSH || wafTrusted(ip, s) {
		return
	}
	cc, _ := geo(ip)
	ev := secEvent{IP: ip, Kind: "ssh", Method: "SSH", Path: "ssh", Country: cc}
	block := s.WafMode != "log" && !ipIn(ip, s.WafSoft)
	if e.Perm {
		if !block || !isBanned(ip) {
			return
		}
		wafPermBan(ip)
		ev.Rule, ev.Action, ev.Detail = "kept connecting while blocked", "permanent", fmt.Sprintf("%d new SSH connections within 30 s while blocked", e.Tries)
	} else {
		ev.Rule, ev.Action = secClip(e.Rule, 60), "logged"
		ev.Detail = fmt.Sprintf("%d failed SSH logins with %d username(s) within %d s", e.Fails, e.Users, e.Secs)
		if block {
			wafBan(ip, "ssh", s)
			ev.Action = "banned"
		}
	}
	secReport(ev)
}

func canonIP(s string) string {
	p := net.ParseIP(strings.TrimSpace(s))
	if p == nil {
		return ""
	}
	if v4 := p.To4(); v4 != nil {
		return v4.String()
	}
	return p.String()
}

// ---- guard side ----

// sshd lines (journal, sshd process only: other programs cannot fake them). Usernames are chosen by the attacker,
// so the IP is read from the end of the line ("user x from 1.2.3.4 port 1" in a username cannot frame another IP).
var (
	sshInvalidRe = regexp.MustCompile(`^Invalid user (.*) from (\S+) port \d+$`)
	sshFailRe    = regexp.MustCompile(`^Failed (?:password|keyboard-interactive/pam) for (invalid user )?(.*) from (\S+) port \d+ ssh2$`)
	sshOKRe      = regexp.MustCompile(`^Accepted \S+ for \S+ from (\S+) port \d+ ssh2(?::.*)?$`)
)

// kind: "fail" (a wrong username or password), "ok" (signed in), "" (anything else). A failed key is not a failure
// (an SSH agent offering several keys before the right one), nor a disconnection.
func sshLine(l string) (ip, user, kind string) {
	if m := sshInvalidRe.FindStringSubmatch(l); m != nil {
		return canonIP(m[2]), m[1], "fail"
	}
	if m := sshFailRe.FindStringSubmatch(l); m != nil {
		if m[1] != "" {
			return "", "", "" // already counted on its "Invalid user" line
		}
		return canonIP(m[3]), m[2], "fail"
	}
	if m := sshOKRe.FindStringSubmatch(l); m != nil {
		return canonIP(m[1]), "", "ok"
	}
	return "", "", ""
}

type sshTry struct {
	t    int64
	user string
}

type firewall interface {
	apply(add, del []string) error
	counters() (map[string]uint64, error)
	reset() error
}

type sshGuard struct {
	cfg      guardCfg
	tries    map[string][]sshTry
	in       map[string]bool    // IPs in the firewall sets
	pkts     map[string]uint64  // last counter of a blocked IP (new connections it tried)
	conns    map[string][]int64 // new connections while temporarily blocked
	reported map[string]bool    // permanent ban asked
	fw       firewall
	report   func(guardReport)
}

func newSSHGuard(fw firewall, report func(guardReport)) *sshGuard {
	return &sshGuard{tries: map[string][]sshTry{}, in: map[string]bool{}, pkts: map[string]uint64{}, conns: map[string][]int64{},
		reported: map[string]bool{}, fw: fw, report: report}
}

// one sshd line; a successful login forgets the IP's mistakes
func (g *sshGuard) line(l string, now int64) {
	ip, user, kind := sshLine(l)
	if ip == "" || !g.cfg.Watch {
		return
	}
	if kind == "ok" {
		delete(g.tries, ip)
		return
	}
	if g.in[ip] {
		return
	}
	if r, ok := g.fail(ip, user, now); ok {
		g.report(r)
	}
}

// a brute force is a pattern, never one mistake: many usernames, many passwords, or faster than a person types
func (g *sshGuard) fail(ip, user string, now int64) (guardReport, bool) {
	c := g.cfg
	win := int64(max(60, c.Window))
	var l []sshTry
	for _, x := range g.tries[ip] {
		if x.t > now-win {
			l = append(l, x)
		}
	}
	l = append(l, sshTry{now, user})
	if len(l) > 200 {
		l = l[len(l)-200:]
	}
	us, fast := map[string]bool{}, 0
	for _, x := range l {
		us[x.user] = true
		if x.t > now-15 {
			fast++
		}
	}
	rule := ""
	switch {
	case c.Users > 0 && len(us) >= c.Users:
		rule = "many usernames"
	case c.Fails > 0 && len(l) >= c.Fails:
		rule = "many passwords"
	case c.Fast > 0 && fast >= c.Fast:
		rule = "too fast for a person"
	}
	if rule == "" {
		if len(g.tries) < 100000 || g.tries[ip] != nil {
			g.tries[ip] = l
		}
		return guardReport{}, false
	}
	delete(g.tries, ip)
	return guardReport{IP: ip, Rule: rule, Fails: len(l), Users: len(us), Secs: now - l[0].t}, true
}

// the firewall follows the Security center's bans; new SSH connections of a temporarily blocked IP count towards a permanent ban
func (g *sshGuard) sync(c guardCfg, now int64) {
	g.cfg = c
	want := map[string]bool{}
	if c.Watch && c.Block {
		for ip, exp := range c.Temp {
			if exp > now {
				want[ip] = true
			}
		}
		for _, ip := range c.Perm {
			want[ip] = true
		}
	}
	var add, del []string
	for ip := range want {
		if !g.in[ip] && canonIP(ip) != "" {
			add = append(add, ip)
		}
	}
	for ip := range g.in {
		if !want[ip] {
			del = append(del, ip)
		}
	}
	sort.Strings(add)
	sort.Strings(del)
	if len(add)+len(del) > 0 {
		if err := g.fw.apply(add, del); err != nil {
			log.Printf("firewall: %v (table rebuilt)", err)
			if g.fw.reset() == nil {
				g.in, g.pkts, g.conns, g.reported = map[string]bool{}, map[string]uint64{}, map[string][]int64{}, map[string]bool{}
			}
			return
		}
		for _, ip := range add {
			g.in[ip], g.pkts[ip] = true, 0
		}
		for _, ip := range del {
			delete(g.in, ip)
			delete(g.pkts, ip)
			delete(g.conns, ip)
			delete(g.reported, ip)
		}
	}
	if c.PermTries <= 0 || len(c.Temp) == 0 {
		return
	}
	cnt, err := g.fw.counters()
	if err != nil {
		return
	}
	for ip, exp := range c.Temp {
		n, ok := cnt[ip]
		if !ok || exp <= now || g.reported[ip] {
			continue
		}
		if d := n - min(n, g.pkts[ip]); d > 0 {
			l := g.conns[ip][:0]
			for _, t := range g.conns[ip] {
				if t > now-30 {
					l = append(l, t)
				}
			}
			for i := uint64(0); i < min(d, 100); i++ {
				l = append(l, now)
			}
			g.conns[ip] = l
		}
		g.pkts[ip] = n
		if len(g.conns[ip]) >= c.PermTries {
			g.reported[ip] = true
			g.report(guardReport{IP: ip, Perm: true, Tries: len(g.conns[ip])})
		}
	}
}

// ---- nftables ----

type nftFW struct{ ports []int }

func nft(script string) error {
	cmd := exec.Command("nft", "-f", "-")
	cmd.Stdin = strings.NewReader(script)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%v: %s", err, bytes.TrimSpace(out))
	}
	return nil
}

func nftSetup(ports []int) error {
	ps := make([]string, len(ports))
	for i, p := range ports {
		ps[i] = strconv.Itoa(p)
	}
	return nft(fmt.Sprintf(`table inet %[1]s
delete table inet %[1]s
table inet %[1]s {
	set ban4 { type ipv4_addr; counter; }
	set ban6 { type ipv6_addr; counter; }
	chain input {
		type filter hook input priority -5; policy accept;
		tcp dport { %[2]s } tcp flags & (syn | ack) == syn ip saddr @ban4 reject with tcp reset
		tcp dport { %[2]s } tcp flags & (syn | ack) == syn ip6 saddr @ban6 reject with tcp reset
	}
}
`, guardTable, strings.Join(ps, ", ")))
}

func (f nftFW) apply(add, del []string) error {
	var b strings.Builder
	line := func(op, ip string) {
		set := "ban4"
		if strings.Contains(ip, ":") {
			set = "ban6"
		}
		fmt.Fprintf(&b, "%s element inet %s %s { %s }\n", op, guardTable, set, ip)
	}
	for _, ip := range add {
		line("add", ip)
	}
	for _, ip := range del {
		line("delete", ip)
	}
	return nft(b.String())
}

// the table again, empty (changed or removed by someone else)
func (f nftFW) reset() error { return nftSetup(f.ports) }

func (nftFW) counters() (map[string]uint64, error) {
	out := map[string]uint64{}
	for _, set := range []string{"ban4", "ban6"} {
		b, err := exec.Command("nft", "-j", "list", "set", "inet", guardTable, set).Output()
		if err != nil {
			return nil, err
		}
		var j struct {
			Nftables []struct {
				Set *struct {
					Elem []struct {
						Elem struct {
							Val     string `json:"val"`
							Counter struct {
								Packets uint64 `json:"packets"`
							} `json:"counter"`
						} `json:"elem"`
					} `json:"elem"`
				} `json:"set"`
			} `json:"nftables"`
		}
		if err := json.Unmarshal(b, &j); err != nil {
			return nil, err
		}
		for _, x := range j.Nftables {
			if x.Set != nil {
				for _, e := range x.Set.Elem {
					out[e.Elem.Val] = e.Elem.Counter.Packets
				}
			}
		}
	}
	return out, nil
}

// the ports sshd listens on (22 when unknown)
func sshPorts() []int {
	var ps []int
	if b, err := exec.Command("sshd", "-T").Output(); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			if f := strings.Fields(l); len(f) == 2 && f[0] == "port" {
				if p, err := strconv.Atoi(f[1]); err == nil && p > 0 && p < 65536 {
					ps = append(ps, p)
				}
			}
		}
	}
	if len(ps) == 0 {
		ps = []int{22}
	}
	return ps
}

func followSSHLog(lines chan<- string) {
	for {
		cmd := exec.Command("journalctl", "-f", "-n", "0", "-o", "cat", "_COMM=sshd", "_COMM=sshd-session", "_COMM=sshd-auth")
		if out, err := cmd.StdoutPipe(); err == nil && cmd.Start() == nil {
			sc := bufio.NewScanner(out)
			sc.Buffer(make([]byte, 64<<10), 64<<10)
			for sc.Scan() {
				lines <- sc.Text()
			}
			cmd.Wait()
		}
		time.Sleep(5 * time.Second)
	}
}

func guardMain() {
	log.SetFlags(0)
	log.SetPrefix("nexguard: ")
	addr := strings.Replace(os.Getenv("NP_CTRL_ADDR"), "0.0.0.0", "127.0.0.1", 1)
	cl := &http.Client{Timeout: 5 * time.Second}
	call := func(path string, body any) (*http.Response, error) {
		var rd io.Reader
		method := http.MethodGet
		if body != nil {
			b, _ := json.Marshal(body)
			rd, method = bytes.NewReader(b), http.MethodPost
		}
		req, _ := http.NewRequest(method, "http://"+addr+path, rd)
		req.Header.Set("X-Np-Key", key)
		return cl.Do(req)
	}
	if _, err := exec.LookPath("nft"); err != nil {
		log.Print("nft is not installed: SSH guard idle")
		select {}
	}
	ports := sshPorts()
	if err := nftSetup(ports); err != nil {
		log.Printf("firewall table: %v", err)
		time.Sleep(time.Minute)
		os.Exit(1)
	}
	log.Printf("watching SSH on port(s) %v", ports)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	g := newSSHGuard(nftFW{ports}, func(r guardReport) {
		what := r.Rule
		if r.Perm {
			what = "kept connecting while blocked"
		}
		res, err := call("/ssh_report", r)
		if err != nil {
			log.Printf("%s (%s): engine unreachable: %v", r.IP, what, err)
			return
		}
		res.Body.Close()
		log.Printf("%s (%s): reported, HTTP %d", r.IP, what, res.StatusCode)
	})
	lines := make(chan string, 4096)
	go followSSHLog(lines)
	tick := time.NewTicker(2 * time.Second)
	for {
		select {
		case l := <-lines:
			g.line(l, time.Now().Unix())
		case <-tick.C:
			res, err := call("/ssh_bans", nil)
			if err != nil {
				// engine restarting: the blocks stay, the temporary ones end on time
				g.sync(g.cfg, time.Now().Unix())
				continue
			}
			var c guardCfg
			if res.StatusCode == http.StatusOK && json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(&c) == nil {
				g.sync(c, time.Now().Unix())
			}
			res.Body.Close()
		case <-stop:
			nft("delete table inet " + guardTable + "\n")
			os.Exit(0)
		}
	}
}
