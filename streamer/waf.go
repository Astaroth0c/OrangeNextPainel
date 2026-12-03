package main

// Security center, engine side: every public request (panel, API, apps, streams) is checked before it is served.
// Injections, path traversal, attack tools and probes of files that do not exist here block the IP on every server for a few
// minutes; if it keeps attacking (or brute forcing logins) while blocked it is banned until an admin unbans it.
// In "block" mode a banned IP is refused everywhere (panel and API included). Events go to the panel's security log.

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type wafRule struct {
	kind, rule string
	re         *regexp.Regexp
}

var wafRules = []wafRule{
	{"sqli", "union select", regexp.MustCompile(`(?i)\bunion\b(?:\s|/\*.*?\*/|\+|\()+(?:(?:all|distinct)\b(?:\s|/\*.*?\*/|\+|\()+)?select\b`)},
	{"sqli", "always true", regexp.MustCompile(`(?i)['"\x60)]\s*(?:\b(?:or|and|xor)\b|\|\||&&)\s*\(?\s*['"]?[\w.]*['"]?\s*(?:=|<>|!=|<=>|\blike\b|\bis\b)\s*\(?\s*['"]?[\w.]*`)},
	{"sqli", "time delay", regexp.MustCompile(`(?i)\b(?:pg_sleep|sleep|benchmark)\s*\(\s*\d|\bwaitfor\s+delay\s+'`)},
	{"sqli", "system tables", regexp.MustCompile(`(?i)\b(?:information_schema|pg_catalog|pg_shadow|pg_authid|pg_user|mysql\.user|sysobjects|sqlite_master)\b`)},
	{"sqli", "stacked query", regexp.MustCompile(`(?i);\s*(?:drop|truncate|alter|create|insert|update|delete|select|copy|exec|declare|shutdown)\b\s+[\w*@(]`)},
	{"sqli", "comment", regexp.MustCompile(`['"]\s*(?:--(?:\s|-|$)|#|/\*)`)},
	{"sqli", "functions", regexp.MustCompile(`(?i)\b(?:load_file|extractvalue|updatexml|xp_cmdshell|lo_import|lo_export|dblink_connect|current_setting|pg_read_file|pg_ls_dir)\s*\(|\binto\s+(?:out|dump)file\b|\bfrom\s+program\b`)},
	{"xss", "html tag", regexp.MustCompile(`(?i)<\s*/?\s*(?:script|iframe|frame|object|embed|applet|meta|base|form|svg|math|style|link)\b`)},
	{"xss", "event handler", regexp.MustCompile(`(?i)<[^>]*\bon[a-z]{3,20}\s*=`)},
	{"xss", "script url", regexp.MustCompile(`(?i)\b(?:javascript|vbscript|livescript)\s*:|\bdata\s*:\s*text/html`)},
	{"xss", "dom access", regexp.MustCompile(`(?i)\bdocument\s*\.\s*(?:cookie|domain|write|location)\b|\bwindow\s*\.\s*location\b|\beval\s*\(|\balert\s*\(`)},
	{"traversal", "parent folder", regexp.MustCompile(`(?i)(?:\.\.|%2e%2e|\.%2e|%2e\.)(?:[/\\]|%2f|%5c)|[/\\]\.\.$`)},
	{"traversal", "system files", regexp.MustCompile(`(?i)/etc/(?:passwd|shadow|group|hosts|issue|nexpanel|nexlb)|/proc/(?:self|\d+)/|/var/lib/nexpanel|/opt/nexpanel|/root/|c:[/\\]windows|\b(?:win|boot)\.ini\b`)},
	{"traversal", "null byte", regexp.MustCompile(`\x00`)},
	{"traversal", "file wrapper", regexp.MustCompile(`(?i)\b(?:file|php|phar|zip|expect|gopher|dict|jar|glob)://`)},
	{"cmd", "shell command", regexp.MustCompile("(?i)(?:;|\\||&&|\\$\\(|`)\\s*(?:cat|wget|curl|bash|sh|zsh|nc|ncat|netcat|python[23]?|perl|ruby|php|chmod|chown|rm|whoami|uname|id|ping|nslookup|powershell|cmd(?:\\.exe)?)\\b")},
	{"cmd", "log4shell", regexp.MustCompile(`(?i)\$\{\s*(?:jndi|env|sys|java|lower|upper|base64|date|ctx|main|bundle|spring)\s*:|\$\{[^{}]{0,30}\$\{|\$\{[^{}]{0,20}:-[^{}]{0,8}\}`)},
	{"cmd", "shellshock", regexp.MustCompile(`\(\s*\)\s*\{\s*:\s*;\s*\}\s*;`)},
	{"cmd", "template", regexp.MustCompile(`\{\{\s*\d+\s*\*\s*\d+\s*\}\}|\$\{\s*\d+\s*\*\s*\d+\s*\}`)},
}

// attack tools that announce themselves
var wafTools = []string{"sqlmap", "nikto", "nmap scripting engine", "masscan", "zgrab", "nuclei", "wpscan", "dirbuster", "gobuster",
	"feroxbuster", "ffuf", "wfuzz", "acunetix", "netsparker", "nessus", "openvas", "w3af", "havij", "fimap", "jaeles", "xsstrike",
	"commix", "arachni", "skipfish", "whatweb", "zmeu", "morfeus"}

// first folders and file endings of well-known secrets and admin tools: none exists on a NexPanel server
var wafProbeDirs = map[string]bool{".env": true, ".git": true, ".svn": true, ".hg": true, ".bzr": true, ".aws": true, ".ssh": true,
	".docker": true, ".kube": true, ".ds_store": true, ".htaccess": true, ".htpasswd": true, ".vscode": true, ".idea": true, ".npmrc": true,
	".bash_history": true, "wp-admin": true, "wp-login.php": true, "wp-content": true, "wp-includes": true, "wp-json": true,
	"wp-config.php": true, "xmlrpc.php": true, "phpmyadmin": true, "pma": true, "myadmin": true, "mysqladmin": true, "sqladmin": true,
	"adminer": true, "adminer.php": true, "phpinfo.php": true, "info.php": true, "vendor": true, "cgi-bin": true, "actuator": true,
	"server-status": true, "server-info": true, "boaform": true, "hnap1": true, "solr": true, "jenkins": true, "_ignition": true,
	"telescope": true, "owa": true, "autodiscover": true, "ecp": true, "geoserver": true, "druid": true, "nacos": true,
	"jmx-console": true, "invoker": true, "shell.php": true, "wso.php": true, "c99.php": true, "r57.php": true, "config.php": true,
	"configuration.php": true, "settings.php": true, "database.yml": true, "docker-compose.yml": true, "db.sql": true, "dump.sql": true,
	"backup.sql": true, "backup.zip": true, "backup.tar.gz": true}
var wafProbeEnds = []string{".sql", ".sql.gz", ".sql.zip", ".bak", ".old", ".orig", ".swp", "~", ".asp", ".aspx", ".jsp", ".jspx",
	".cgi", ".pl", ".env", "/.git/config", ".pem", ".key", ".pfx", ".p12", ".ini", ".log", ".yml", ".yaml", ".conf", ".tgz", ".7z", ".rar"}

type secEvent struct {
	IP      string `json:"ip"`
	Kind    string `json:"kind"`
	Rule    string `json:"rule"`
	Action  string `json:"action"`
	Method  string `json:"method"`
	Path    string `json:"path"`
	Detail  string `json:"detail"`
	UA      string `json:"ua"`
	Country string `json:"country"`
	Hits    int    `json:"hits"`
}

var (
	secMu   sync.Mutex
	secAgg  = map[string]*secEvent{}
	wafCnt  = map[string]*[3]int64{}       // ip -> 404s, refused API calls, window end (secMu)
	wafMiss = map[string]map[string]bool{} // ip -> missing pages already counted in the window (secMu)
)

func (s Settings) wafOn(kind string) bool {
	switch kind {
	case "sqli":
		return s.WafSQLi
	case "xss":
		return s.WafXSS
	case "traversal":
		return s.WafTraversal
	case "cmd":
		return s.WafCmd
	}
	return false
}

func wafTrusted(ip string, s Settings) bool {
	return ip == "127.0.0.1" || ip == "::1" || ipIn(ip, s.WafTrusted)
}

// stream URLs carry the line's username / password and HLS tokens: never written to the security log
func wafPath(r *http.Request) string {
	out := maskPath(r.URL.Path)
	if r.URL.RawQuery != "" {
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			return secClip(out+"?(unreadable query)", 300)
		}
		for k := range q {
			switch strings.ToLower(k) {
			case "password", "pass", "pwd", "token", "key", "auth", "signature":
				q.Set(k, "***")
			}
		}
		out += "?" + q.Encode()
	}
	return secClip(out, 300)
}

func secClip(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return '?'
		}
		return r
	}, s)
	if len(s) > n {
		return s[:n]
	}
	return s
}

func secReport(e secEvent) {
	k := e.IP + "|" + e.Kind + "|" + e.Action
	secMu.Lock()
	defer secMu.Unlock()
	if x := secAgg[k]; x != nil {
		x.Hits++
		return
	}
	if len(secAgg) >= 2000 {
		return
	}
	e.Hits = 1
	secAgg[k] = &e
}

// every 3 s the events go to the panel (which logs them, and bans the IP on every server)
func secFlusher() {
	for range time.Tick(3 * time.Second) {
		secMu.Lock()
		batch := make([]*secEvent, 0, len(secAgg))
		for _, e := range secAgg {
			batch = append(batch, e)
		}
		secAgg = map[string]*secEvent{}
		now := time.Now().Unix()
		for ip, c := range wafCnt {
			if c[2] < now {
				delete(wafCnt, ip)
				delete(wafMiss, ip)
			}
		}
		secMu.Unlock()
		wafPrune(now)
		if len(batch) > 0 {
			panelPost("/internal/security", map[string]any{"events": batch}, nil)
		}
	}
}

// first offence: a short block (waf_ban_minutes); a permanent ban is never shortened
func wafBan(ip, why string, s Settings) {
	repMu.Lock()
	if bans[ip] < permBan {
		bans[ip] = time.Now().Unix() + 60*int64(max(1, s.WafBanMinutes))
	}
	banWhy[ip] = why
	repMu.Unlock()
}

// permBan: banned until an admin unbans the IP
const permBan = int64(1) << 62

func banUntil(now, ttl, least int64) int64 {
	if ttl < 0 {
		return permBan
	}
	return now + max(ttl, least)
}

type banTrack struct {
	seen   map[string]bool
	atk    int
	logins []int64
}

var banTr = map[string]*banTrack{} // ip -> what it tried while temporarily blocked (secMu)

// a block after a brute force or an attack: new logins tried while blocked count towards a permanent ban
// (not after wrong logins repeated by an app, page scans, refused sessions or an admin's ban)
var loginEsc = map[string]bool{"bruteforce": true, "ssh": true, "sqli": true, "xss": true, "traversal": true, "cmd": true, "scanner": true, "probe": true}

// a blocked IP that keeps going is banned for good: waf_perm_attacks new attacks, or waf_perm_logins new logins within 30 s
// (a person retyping a password is slower). Only what it had not tried yet counts: an app retrying the same request
// or the same wrong password never turns the short block into a permanent ban.
func wafEscalate(r *http.Request, ip string, s Settings) bool {
	repMu.RLock()
	exp, why := bans[ip], banWhy[ip]
	repMu.RUnlock()
	if exp >= permBan {
		return false
	}
	if kind, rule, detail := wafInspect(r, s); kind != "" {
		isNew, perm := wafStrike(ip, wafAttackID(r, kind, rule, detail), true, s)
		switch {
		case perm:
			wafPermBan(ip)
			wafEvent(r, ip, kind, rule, detail, "permanent")
		case isNew:
			wafEvent(r, ip, kind, rule, detail, "blocked")
		}
		return isNew
	}
	id := wafLogin(r)
	if id == "" || !loginEsc[why] {
		return false
	}
	if _, perm := wafStrike(ip, id, false, s); perm {
		wafPermBan(ip)
		wafEvent(r, ip, "bruteforce", "kept trying logins while blocked", strconv.Itoa(s.WafPermLogins)+" different logins within 30 s while blocked", "permanent")
		return true
	}
	return false
}

func wafStrike(ip, id string, atk bool, s Settings) (isNew, perm bool) {
	now := time.Now().Unix()
	secMu.Lock()
	defer secMu.Unlock()
	t := banTr[ip]
	if t == nil {
		if len(banTr) >= 20000 {
			return false, false
		}
		t = &banTrack{seen: map[string]bool{}}
		banTr[ip] = t
	}
	if t.seen[id] {
		return false, false
	}
	if len(t.seen) < 512 {
		t.seen[id] = true
	}
	if atk {
		t.atk++
		return true, s.WafPermAttacks > 0 && t.atk >= s.WafPermAttacks
	}
	n := 0
	for _, x := range t.logins {
		if x > now-30 {
			t.logins[n] = x
			n++
		}
	}
	t.logins = append(t.logins[:n], now)
	return true, s.WafPermLogins > 0 && len(t.logins) >= s.WafPermLogins
}

// the request that got the IP blocked: retried as is, it is not a new attack
func wafSeen(ip, id string) {
	secMu.Lock()
	banTr[ip] = &banTrack{seen: map[string]bool{id: true}}
	secMu.Unlock()
}

func wafPermBan(ip string) {
	repMu.Lock()
	bans[ip] = permBan
	repMu.Unlock()
	wafForget(ip)
}

func wafForget(ip string) {
	secMu.Lock()
	delete(banTr, ip)
	secMu.Unlock()
}

// trackers of blocks that ended (expired or unbanned)
func wafPrune(now int64) {
	secMu.Lock()
	ips := make([]string, 0, len(banTr))
	for ip := range banTr {
		ips = append(ips, ip)
	}
	secMu.Unlock()
	if len(ips) == 0 {
		return
	}
	repMu.RLock()
	dead := ips[:0]
	for _, ip := range ips {
		if bans[ip] <= now {
			dead = append(dead, ip)
		}
	}
	repMu.RUnlock()
	secMu.Lock()
	for _, ip := range dead {
		delete(banTr, ip)
	}
	secMu.Unlock()
}

func wafAttackID(r *http.Request, kind, rule, detail string) string {
	return wafHash(kind + "\x00" + rule + "\x00" + detail + "\x00" + r.URL.Path)
}

// the login a request carries, hashed (never kept): an app's username + password (query, form or stream URL) or a box's MAC
func wafLogin(r *http.Request) string {
	p := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if i := wafPassSeg(p); i > 0 && p[0] != "hls" && p[0] != "hlsd" && p[0] != "tsarc" && p[0] != "relay" && p[0] != "streaming" {
		if wafValidLine(p[i-1], p[i]) {
			return ""
		}
		return wafHash(p[i-1] + "\x00" + p[i])
	}
	if r.Method == http.MethodPost && r.Body != nil {
		r.Body = io.NopCloser(io.LimitReader(r.Body, 64<<10))
	}
	r.ParseForm()
	u, pw, mac := r.Form.Get("username"), r.Form.Get("password"), r.Form.Get("mac")
	switch {
	case u != "" || pw != "":
		if wafValidLine(u, pw) {
			return ""
		}
		return wafHash(u + "\x00" + pw)
	case mac != "":
		if loginCheck("mac", strings.ToLower(mac), "") {
			return ""
		}
		return wafHash("mac\x00" + strings.ToLower(mac))
	}
	if c, err := r.Cookie("mac"); err == nil && c.Value != "" {
		m := strings.ToLower(qUnescape(c.Value))
		if loginCheck("mac", m, "") {
			return ""
		}
		return wafHash("mac\x00" + m)
	}
	return ""
}

// a customer's valid line behind a blocked IP (many customers share one: mobile operators, hotels) is not a guess
func wafValidLine(u, pw string) bool {
	if u == "" || pw == "" {
		return false
	}
	s := cfg()
	repMu.RLock()
	if rep == nil {
		repMu.RUnlock()
		return loginCheck("line", u, pw)
	}
	defer repMu.RUnlock()
	lid := rep.byUser[u]
	if !s.CaseSensitive {
		lid = rep.byLower[strings.ToLower(u)]
	}
	l := rep.Lines[lid]
	return l != nil && subtle.ConstantTimeCompare([]byte(l.P), []byte(pw)) == 1
}

// main server (no local copy) and boxes: the panel says whether the login is real; kept 60 s. Panel unreachable: not counted.
var (
	loginCheck = panelLoginOK
	loginMu    sync.Mutex
	loginKnown = map[string][2]int64{} // hash -> {1 real / 0 not, expiry}
)

func panelLoginOK(kind, a, b string) bool {
	k := wafHash(kind + "\x00" + a + "\x00" + b)
	now := time.Now().Unix()
	loginMu.Lock()
	e, ok := loginKnown[k]
	loginMu.Unlock()
	if ok && e[1] > now {
		return e[0] == 1
	}
	var res struct {
		OK bool `json:"ok"`
	}
	if err := panelPost("/internal/login_ok", map[string]string{"kind": kind, "u": a, "p": b}, &res); err != nil {
		return true
	}
	v := int64(0)
	if res.OK {
		v = 1
	}
	loginMu.Lock()
	if len(loginKnown) > 20000 {
		loginKnown = map[string][2]int64{}
	}
	loginKnown[k] = [2]int64{v, now + 60}
	loginMu.Unlock()
	return res.OK
}

// images, styles, scripts, fonts and crawler files: apps and browsers ask for missing ones all the time
func wafStatic(path string) bool {
	low := strings.ToLower(path)
	if strings.HasSuffix(low, "/robots.txt") || strings.HasSuffix(low, "/sitemap.xml") || strings.Contains(low, "apple-touch-icon") {
		return true
	}
	switch strings.ToLower(filepath.Ext(low)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".bmp", ".avif", ".css", ".js", ".map", ".woff", ".woff2", ".ttf", ".otf", ".eot":
		return true
	}
	return false
}

func wafHash(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:12])
}

func wafEvent(r *http.Request, ip, kind, rule, detail, action string) {
	cc, _ := geo(ip)
	secReport(secEvent{IP: ip, Kind: kind, Rule: rule, Action: action, Method: r.Method, Path: wafPath(r), Detail: secClip(detail, 200),
		UA: secClip(r.UserAgent(), 200), Country: cc})
}

// wafStop: true when the request was refused (banned IP or attack in block mode)
func wafStop(w http.ResponseWriter, r *http.Request, ip string) bool {
	s := cfg()
	if !s.WafEnabled || wafTrusted(ip, s) {
		return false
	}
	// an IP an admin signed in from is never blocked (a false alarm cannot lock the owner out), only logged
	block := s.WafMode != "log" && !ipIn(ip, s.WafSoft)
	if block && isBanned(ip) && !strings.HasPrefix(r.URL.Path, acmePrefix) {
		if !wafEscalate(r, ip, s) {
			wafEvent(r, ip, "banned_ip", "request refused", "", "blocked")
		}
		http.Error(w, "forbidden", http.StatusForbidden)
		return true
	}
	kind, rule, detail := wafInspect(r, s)
	if kind == "" {
		return false
	}
	if !block {
		wafEvent(r, ip, kind, rule, detail, "logged")
		return false
	}
	wafBan(ip, kind, s)
	wafSeen(ip, wafAttackID(r, kind, rule, detail))
	wafEvent(r, ip, kind, rule, detail, "banned")
	http.Error(w, "forbidden", http.StatusForbidden)
	return true
}

func wafInspect(r *http.Request, s Settings) (kind, rule, detail string) {
	ua := r.UserAgent()
	if s.WafScanners {
		l := strings.ToLower(ua)
		for _, t := range wafTools {
			if strings.Contains(l, t) {
				return "scanner", t, ua
			}
		}
	}
	for _, h := range []string{ua, r.Referer()} {
		if h == "" {
			continue
		}
		for _, ru := range wafRules {
			if (ru.rule == "log4shell" || ru.rule == "shellshock" || ru.rule == "union select" || ru.rule == "html tag" || ru.rule == "event handler") && s.wafOn(ru.kind) {
				if m := ru.re.FindString(h); m != "" {
					return ru.kind, ru.rule, m
				}
			}
		}
	}
	// log4shell / shellshock hide in any header (X-Api-Version, X-Forwarded-For, Cookie...) and never appear in real traffic
	for name, vs := range r.Header {
		if name == "User-Agent" || name == "Referer" {
			continue
		}
		for _, v := range vs {
			for _, ru := range wafRules {
				if (ru.rule == "log4shell" || ru.rule == "shellshock") && s.wafOn(ru.kind) {
					if m := ru.re.FindString(v); m != "" {
						return ru.kind, ru.rule, name + ": " + m
					}
				}
			}
		}
	}
	p := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	switch {
	case p[0] == "hls" || p[0] == "hlsd" || p[0] == "tsarc":
		return // segment URLs: a token the engine checks itself
	}
	if s.WafProbes && !wafStreamURL(p) {
		low := strings.ToLower(r.URL.Path)
		if wafProbeDirs[strings.ToLower(p[0])] {
			return "probe", "/" + p[0], r.URL.Path
		}
		for _, e := range wafProbeEnds {
			if strings.HasSuffix(low, e) && p[0] != "api" {
				return "probe", e, r.URL.Path
			}
		}
	}
	// line passwords may hold any character: never checked (nor logged)
	vals := []string{r.URL.Path}
	if i := wafPassSeg(p); i > 0 {
		pp := append([]string(nil), p...)
		pp[i] = "x"
		vals[0] = "/" + strings.Join(pp, "/")
	}
	if q, err := url.ParseQuery(r.URL.RawQuery); err == nil {
		for k, vs := range q {
			vals = append(vals, k)
			if !strings.EqualFold(k, "password") {
				vals = append(vals, vs...)
			}
		}
	} else {
		// broken escapes (%zz) or ';' make the strict parser give up: read it leniently (';' stays in the value), never skip it
		for _, part := range strings.Split(r.URL.RawQuery, "&") {
			k, v, _ := strings.Cut(part, "=")
			k = lenientUnescape(k)
			vals = append(vals, k)
			if !strings.EqualFold(k, "password") {
				vals = append(vals, lenientUnescape(v))
			}
		}
	}
	vals = append(vals, loginFields(r)...)
	// signed-in admin API: folder pickers legitimately send ".." in their parameters (the URL itself is still checked)
	authAPI := p[0] == "api" && r.Header.Get("Authorization") != ""
	for n, v := range vals {
		for i, x := range []string{v, qUnescape(v)} {
			if i == 1 && x == v {
				break
			}
			for _, ru := range wafRules {
				if s.wafOn(ru.kind) && !(authAPI && n > 0 && ru.kind == "traversal") {
					if m := ru.re.FindString(x); m != "" {
						return ru.kind, ru.rule, m
					}
				}
			}
		}
	}
	return
}

// %XX sequences decoded, broken ones kept as typed
func lenientUnescape(v string) string {
	b := make([]byte, 0, len(v))
	for i := 0; i < len(v); i++ {
		switch c := v[i]; {
		case c == '+':
			b = append(b, ' ')
		case c == '%' && i+2 < len(v) && ishex(v[i+1]) && ishex(v[i+2]):
			n, _ := strconv.ParseUint(v[i+1:i+3], 16, 8)
			b = append(b, byte(n))
			i += 2
		default:
			b = append(b, c)
		}
	}
	return string(b)
}

func ishex(c byte) bool { return '0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F' }

func qUnescape(v string) string {
	if u, err := url.QueryUnescape(v); err == nil {
		return u
	}
	return v
}

// index of the password in /live/u/p/id, /movie/u/p/id, /timeshift/u/p/... and the short /u/p/id form
func wafPassSeg(p []string) int {
	switch {
	case len(p) >= 4 && streamPath[p[0]]:
		return 2
	case len(p) == 3 && wafStreamURL(p):
		return 1
	}
	return 0
}

func wafStreamURL(p []string) bool {
	return streamPath[p[0]] || len(p) == 3 && !reserved[p[0]] && isNum(strings.TrimSuffix(strings.TrimSuffix(p[2], ".ts"), ".m3u8"))
}

// the line's password hidden in stream paths; /probe/<base64 path> (XUI.one servers probing a source) is decoded first
func maskPath(path string) string {
	p := strings.Split(strings.Trim(path, "/"), "/")
	switch {
	case len(p) >= 2 && p[0] == "probe":
		if d := unb64(p[1]); strings.HasPrefix(d, "/") && !strings.HasPrefix(d, "/probe/") {
			return secClip("/probe/["+maskPath(d)+"]", 300)
		}
		return "/probe/***"
	case len(p) >= 3 && (p[0] == "live" || p[0] == "movie" || p[0] == "series" || p[0] == "timeshift" || p[0] == "subtitle"):
		p[2] = "***"
	case len(p) >= 2 && (p[0] == "hls" || p[0] == "hlsd" || p[0] == "tsarc"):
		p[1] = "***"
	case len(p) == 3 && !reserved[p[0]]:
		p[1] = "***"
	}
	return "/" + strings.Join(p, "/")
}

func unb64(v string) string {
	for _, e := range []*base64.Encoding{base64.StdEncoding, base64.URLEncoding, base64.RawStdEncoding, base64.RawURLEncoding} {
		if b, err := e.DecodeString(v); err == nil && utf8.Valid(b) {
			return string(b)
		}
	}
	return ""
}

// panel login: the username and access code are checked (never the password, which may hold any character)
func loginFields(r *http.Request) []string {
	if r.Method != http.MethodPost || r.URL.Path != "/api/auth/login" || r.Body == nil {
		return nil
	}
	b, _ := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	r.Body.Close()
	r.Body = io.NopCloser(bytes.NewReader(b))
	var f struct {
		User string `json:"username"`
		Code any    `json:"access_code"`
	}
	if json.Unmarshal(b, &f) != nil {
		return nil
	}
	out := []string{f.User}
	if c, ok := f.Code.(string); ok {
		out = append(out, c)
	}
	return out
}

// wafAfter counts what scanners leave behind: missing pages and refused API calls (forged or stolen sessions)
func wafAfter(w *outWriter, r *http.Request, ip string, p []string) {
	s := cfg()
	if !s.WafEnabled || s.WafMode == "log" || wafTrusted(ip, s) || ipIn(ip, s.WafSoft) {
		return
	}
	code := w.code
	slot := -1
	switch {
	case code == http.StatusNotFound && s.Waf404Limit > 0 && p[0] != "hls" && p[0] != "hlsd" && p[0] != "tsarc" && p[0] != "probe" && !wafStreamURL(p) && !wafStatic(r.URL.Path):
		// panel pages only: a missing channel (a restreamer retrying a removed one), a missing logo or the /probe/ calls of a
		// restreamer's XUI.one server are not a scan
		slot = 0
	case s.WafDeniedLimit > 0 && (code == http.StatusUnauthorized && p[0] == "api" ||
		(code == http.StatusUnauthorized || code == http.StatusForbidden) && p[0] == "internal"):
		// forged or stolen sessions and internal keys; a signed-in admin lacking a permission (403) is never counted
		slot = 1
	}
	if slot < 0 {
		return
	}
	now := time.Now().Unix()
	secMu.Lock()
	c := wafCnt[ip]
	if c == nil || c[2] < now {
		c = &[3]int64{0, 0, now + 60}
		wafCnt[ip] = c
		delete(wafMiss, ip)
	}
	if slot == 0 {
		// only different missing pages count: the same one asked again (an app retrying) is not a scan
		m := wafMiss[ip]
		if m == nil {
			m = map[string]bool{}
			wafMiss[ip] = m
		}
		if m[r.URL.Path] {
			secMu.Unlock()
			return
		}
		if len(m) < 512 {
			m[r.URL.Path] = true
		}
	}
	c[slot]++
	over := slot == 0 && c[0] == int64(s.Waf404Limit) || slot == 1 && c[1] == int64(s.WafDeniedLimit)
	secMu.Unlock()
	if !over {
		return
	}
	if slot == 0 {
		wafBan(ip, "flood404", s)
	} else {
		wafBan(ip, "denied", s)
	}
	if slot == 0 {
		wafEvent(r, ip, "flood404", "missing pages", "too many missing pages within 60 s", "banned")
	} else {
		wafEvent(r, ip, "denied", "refused API calls", "too many refused panel API or internal calls within 60 s", "banned")
	}
}
