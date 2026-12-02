package main

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSSHLine(t *testing.T) {
	cases := []struct{ line, ip, user, kind string }{
		{"Failed password for root from 203.0.113.5 port 51234 ssh2", "203.0.113.5", "root", "fail"},
		{"Invalid user oracle from 203.0.113.6 port 40022", "203.0.113.6", "oracle", "fail"},
		{"Failed password for invalid user oracle from 203.0.113.6 port 40022 ssh2", "", "", ""}, // counted on its Invalid user line
		{"Failed keyboard-interactive/pam for admin from 2001:db8::7 port 3333 ssh2", "2001:db8::7", "admin", "fail"},
		{"Failed password for root from ::ffff:198.51.100.9 port 22 ssh2", "198.51.100.9", "root", "fail"},
		{"Accepted password for root from 203.0.113.5 port 51300 ssh2", "203.0.113.5", "", "ok"},
		{"Accepted publickey for root from 203.0.113.5 port 51301 ssh2: RSA SHA256:abc", "203.0.113.5", "", "ok"},
		// a username made to look like another IP: the real address is the one at the end
		{"Invalid user x from 192.0.2.1 port 1 from 203.0.113.8 port 5555", "203.0.113.8", "x from 192.0.2.1 port 1", "fail"},
		{"Failed publickey for root from 203.0.113.5 port 51234 ssh2: RSA SHA256:abc", "", "", ""}, // an agent offering keys
		{"Connection closed by authenticating user root 203.0.113.5 port 51234 [preauth]", "", "", ""},
		{"error: maximum authentication attempts exceeded for root from 203.0.113.5 port 1 ssh2 [preauth]", "", "", ""},
		{"Failed password for root from not-an-ip port 1 ssh2", "", "root", "fail"},
	}
	for _, c := range cases {
		ip, user, kind := sshLine(c.line)
		if ip != c.ip || kind != c.kind || (c.kind == "fail" && user != c.user) {
			t.Errorf("%q -> %q %q %q", c.line, ip, user, kind)
		}
	}
}

type fakeFW struct {
	set    map[string]bool
	cnt    map[string]uint64
	fail   bool
	resets int
}

func (f *fakeFW) apply(add, del []string) error {
	if f.fail {
		return errors.New("no such element")
	}
	for _, ip := range add {
		f.set[ip] = true
	}
	for _, ip := range del {
		delete(f.set, ip)
	}
	return nil
}
func (f *fakeFW) counters() (map[string]uint64, error) {
	out := map[string]uint64{}
	for ip := range f.set {
		out[ip] = f.cnt[ip]
	}
	return out, nil
}
func (f *fakeFW) reset() error { f.resets++; f.set = map[string]bool{}; return nil }

func guardDefaults() guardCfg {
	return guardCfg{Watch: true, Block: true, Users: 4, Fails: 10, Fast: 5, Window: 600, PermTries: 5, Temp: map[string]int64{}}
}

func newTestGuard() (*sshGuard, *fakeFW, *[]guardReport) {
	fw := &fakeFW{set: map[string]bool{}, cnt: map[string]uint64{}}
	var got []guardReport
	g := newSSHGuard(fw, func(r guardReport) { got = append(got, r) })
	g.cfg = guardDefaults()
	return g, fw, &got
}

// a person getting the password wrong a few times (one username, a few seconds each) is never reported; the patterns are
func TestSSHPatterns(t *testing.T) {
	g, _, got := newTestGuard()
	now := int64(1_800_000_000)
	ip := "203.0.113.20"
	for i := 0; i < 3; i++ { // first try: 3 typos, 6 s apart, then signed in
		g.line("Failed password for root from "+ip+" port 1 ssh2", now+int64(i*6))
	}
	g.line("Accepted password for root from "+ip+" port 2 ssh2", now+20)
	for i := 0; i < 9; i++ { // later: 9 typos in 9 minutes (one username)
		g.line("Failed password for root from "+ip+" port 1 ssh2", now+100+int64(i*60))
	}
	g.line("Invalid user rooot from "+ip+" port 3", now+700) // and one typo in the username
	if len(*got) != 0 {
		t.Fatalf("a person was reported: %+v", *got)
	}
	cases := []struct {
		ip, rule string
		lines    func(ip string, at int64)
	}{
		{"203.0.113.21", "many usernames", func(ip string, at int64) {
			for i, u := range []string{"admin", "test", "oracle", "ubuntu"} {
				g.line("Invalid user "+u+" from "+ip+" port 1", at+int64(i*40))
			}
		}},
		{"203.0.113.22", "many passwords", func(ip string, at int64) {
			for i := 0; i < 10; i++ {
				g.line("Failed password for root from "+ip+" port 1 ssh2", at+int64(i*30))
			}
		}},
		{"203.0.113.23", "too fast for a person", func(ip string, at int64) {
			for i := 0; i < 5; i++ {
				g.line("Failed password for root from "+ip+" port 1 ssh2", at+int64(i*2))
			}
		}},
	}
	for _, c := range cases {
		*got = nil
		c.lines(c.ip, now)
		if len(*got) != 1 || (*got)[0].IP != c.ip || (*got)[0].Rule != c.rule || (*got)[0].Perm {
			t.Fatalf("%s: %+v", c.rule, *got)
		}
	}
	// failures spread beyond the window do not add up
	*got = nil
	for i := 0; i < 12; i++ {
		g.line("Failed password for root from 203.0.113.24 port 1 ssh2", now+int64(i*120))
	}
	if len(*got) != 0 {
		t.Fatalf("slow failures over hours reported: %+v", *got)
	}
	// a rule set to 0 is off
	g.cfg.Fast, g.cfg.Fails = 0, 0
	*got = nil
	for i := 0; i < 20; i++ {
		g.line("Failed password for root from 203.0.113.25 port 1 ssh2", now+int64(i))
	}
	if len(*got) != 0 {
		t.Fatal("rules set to 0 still reported")
	}
	// detection off
	g.cfg = guardDefaults()
	g.cfg.Watch = false
	for i := 0; i < 20; i++ {
		g.line("Invalid user u"+string(rune('a'+i))+" from 203.0.113.26 port 1", now+int64(i))
	}
	if len(*got) != 0 {
		t.Fatal("reported while SSH protection is off")
	}
}

// the firewall follows the bans; a blocked IP that keeps connecting fast is reported for a permanent ban, a slow retry is not
func TestSSHGuardSync(t *testing.T) {
	g, fw, got := newTestGuard()
	now := int64(1_800_000_000)
	c := guardDefaults()
	c.Temp = map[string]int64{"203.0.113.30": now + 300, "203.0.113.31": now + 300, "203.0.113.32": now - 1}
	c.Perm = []string{"2001:db8::30"}
	g.sync(c, now)
	if !fw.set["203.0.113.30"] || !fw.set["203.0.113.31"] || fw.set["203.0.113.32"] || !fw.set["2001:db8::30"] {
		t.Fatalf("firewall: %v", fw.set)
	}
	fw.cnt["203.0.113.30"] = 4 // 4 new connections now
	g.sync(c, now+2)
	fw.cnt["203.0.113.31"] = 1 // one retry every 20 s
	g.sync(c, now+4)
	fw.cnt["203.0.113.31"] = 2
	g.sync(c, now+24)
	fw.cnt["203.0.113.31"] = 3
	g.sync(c, now+44)
	if len(*got) != 0 {
		t.Fatalf("reported too early: %+v", *got)
	}
	fw.cnt["203.0.113.30"] = 6
	g.sync(c, now+6)
	if len(*got) != 1 || !(*got)[0].Perm || (*got)[0].IP != "203.0.113.30" {
		t.Fatalf("kept connecting while blocked not reported: %+v", *got)
	}
	fw.cnt["203.0.113.30"] = 60
	g.sync(c, now+8)
	if len(*got) != 1 {
		t.Fatal("reported twice")
	}
	// unbanned / expired: out of the firewall
	c.Temp = map[string]int64{"203.0.113.31": now + 300}
	c.Perm = nil
	g.sync(c, now+10)
	if fw.set["203.0.113.30"] || fw.set["2001:db8::30"] || !fw.set["203.0.113.31"] {
		t.Fatalf("firewall after unban: %v", fw.set)
	}
	// log mode: nothing blocked
	c.Block = false
	g.sync(c, now+12)
	if len(fw.set) != 0 {
		t.Fatalf("log mode blocks: %v", fw.set)
	}
	// someone removed the table: rebuilt, everything added again
	c.Block = true
	fw.fail = true
	g.sync(c, now+14)
	fw.fail = false
	g.sync(c, now+16)
	if fw.resets != 1 || !fw.set["203.0.113.31"] {
		t.Fatalf("not rebuilt: resets=%d set=%v", fw.resets, fw.set)
	}
}

// engine side: a report bans the IP everywhere (5 min), a permanent report bans it for good; servers and admin IPs never
func TestSSHEngineReports(t *testing.T) {
	wafSetFor(t)
	setMu.Lock()
	set.WafSSH, set.SSHBfUsers, set.SSHBfFails, set.SSHBfFast, set.SSHBfWindow, set.SSHPermTries = true, 4, 10, 5, 600, 5
	set.WafTrusted, set.WafSoft = "203.0.113.99", "203.0.113.98"
	setMu.Unlock()
	defer wafClear("203.0.113.40", "203.0.113.41", "203.0.113.98", "203.0.113.99")
	post := func(r guardReport) {
		b, _ := json.Marshal(r)
		handleSSHReport(httptest.NewRecorder(), httptest.NewRequest("POST", "/ssh_report", strings.NewReader(string(b))))
	}
	now := time.Now().Unix()
	post(guardReport{IP: "203.0.113.40", Rule: "many usernames", Fails: 4, Users: 4, Secs: 120})
	if e := banExp("203.0.113.40"); e >= permBan || e < now+295 {
		t.Fatalf("SSH brute force not blocked 5 min: %d", e-now)
	}
	post(guardReport{IP: "203.0.113.40", Perm: true, Tries: 6})
	if banExp("203.0.113.40") != permBan {
		t.Fatal("not banned permanently")
	}
	post(guardReport{IP: "203.0.113.41", Perm: true, Tries: 6}) // not blocked: a permanent report alone does nothing
	post(guardReport{IP: "203.0.113.99", Rule: "many passwords", Fails: 10, Users: 1})
	post(guardReport{IP: "203.0.113.98", Rule: "many passwords", Fails: 10, Users: 1})
	if isBanned("203.0.113.41") || isBanned("203.0.113.99") || isBanned("203.0.113.98") {
		t.Fatal("server, admin IP or unblocked IP banned")
	}
	secMu.Lock()
	b, p, l := secAgg["203.0.113.40|ssh|banned"], secAgg["203.0.113.40|ssh|permanent"], secAgg["203.0.113.98|ssh|logged"]
	secMu.Unlock()
	if b == nil || p == nil || l == nil || !strings.Contains(b.Detail, "4 failed SSH logins") {
		t.Fatalf("events: %+v %+v %+v", b, p, l)
	}
	// an IP banned for an SSH brute force cannot use the web either, and its web logins count towards a permanent ban
	if !wafStop(httptest.NewRecorder(), wafReq("GET", "/player_api.php?username=a&password=b", "", nil, ""), "203.0.113.40") {
		t.Fatal("SSH attacker reached the web")
	}
	// what the guard gets: every banned IP (web ones too), never servers or admin IPs
	repMu.Lock()
	bans["203.0.113.41"], banWhy["203.0.113.41"] = now+120, "sqli"
	bans["203.0.113.98"] = now + 120
	repMu.Unlock()
	w := httptest.NewRecorder()
	handleSSHBans(w, httptest.NewRequest("GET", "/ssh_bans", nil))
	var c guardCfg
	json.Unmarshal(w.Body.Bytes(), &c)
	if !c.Watch || !c.Block || c.Users != 4 || c.PermTries != 5 || c.Temp["203.0.113.41"] == 0 || c.Temp["203.0.113.98"] != 0 ||
		!strings.Contains(strings.Join(c.Perm, ","), "203.0.113.40") {
		t.Fatalf("guard config: %+v", c)
	}
	setMu.Lock()
	set.WafSSH = false
	setMu.Unlock()
	post(guardReport{IP: "203.0.113.42", Rule: "many passwords", Fails: 10, Users: 1})
	if isBanned("203.0.113.42") {
		t.Fatal("banned while SSH protection is off")
	}
}
