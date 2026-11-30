package main

import (
	"bufio"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Cloudflare edge ranges (refreshed daily from cloudflare.com/ips)
var cfDefault = []string{"173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
	"190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14",
	"172.64.0.0/13", "131.0.72.0/22", "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32",
	"2a06:98c0::/29", "2c0f:f248::/32"}

var cfNets atomic.Pointer[[]*net.IPNet]

func parseNets(list []string) []*net.IPNet {
	out := []*net.IPNet{}
	for _, c := range list {
		if _, n, err := net.ParseCIDR(strings.TrimSpace(c)); err == nil {
			out = append(out, n)
		}
	}
	return out
}

func cfLoop() {
	n := parseNets(cfDefault)
	cfNets.Store(&n)
	for {
		var list []string
		for _, u := range []string{"https://www.cloudflare.com/ips-v4", "https://www.cloudflare.com/ips-v6"} {
			if resp, err := panelClient.Get(u); err == nil {
				sc := bufio.NewScanner(resp.Body)
				for sc.Scan() {
					list = append(list, sc.Text())
				}
				resp.Body.Close()
			}
		}
		if p := parseNets(list); len(p) > 10 {
			cfNets.Store(&p)
		}
		time.Sleep(24 * time.Hour)
	}
}

func fromCloudflare(ip string) bool {
	a := net.ParseIP(ip)
	if a == nil {
		return false
	}
	for _, n := range *cfNets.Load() {
		if n.Contains(a) {
			return true
		}
	}
	return false
}

// clientIP: real viewer address (CF-Connecting-IP only when the request really comes from Cloudflare)
func clientIP(r *http.Request) string {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if v := r.Header.Get("X-Np-Viewer"); v != "" && net.ParseIP(v) != nil && proxyVia(ip) > 0 {
		return v
	}
	if cfg().Cloudflare {
		if v := r.Header.Get("CF-Connecting-IP"); v != "" && fromCloudflare(ip) {
			return v
		}
	}
	return ip
}

// simple per-IP request limiter for stream/API endpoints
type floodEntry struct {
	n     int
	reset time.Time
}

var (
	floodMu   sync.Mutex
	floodHits = map[string]*floodEntry{}
)

func excluded(ip, list string) bool {
	for _, x := range strings.FieldsFunc(list, func(r rune) bool { return r == ',' || r == '\n' || r == ' ' || r == ';' }) {
		if x == ip {
			return true
		}
	}
	return false
}

// IPs a restreamer line played from in the last hour: no anti-flood limit for them (Settings > Restreamers)
var (
	rsMu  sync.Mutex
	rsIPs = map[string]time.Time{}
)

func noteRestreamer(ip string) {
	rsMu.Lock()
	defer rsMu.Unlock()
	now := time.Now()
	if len(rsIPs) > 5000 {
		for k, t := range rsIPs {
			if now.After(t) {
				delete(rsIPs, k)
			}
		}
	}
	rsIPs[ip] = now.Add(time.Hour)
}

func restreamerIP(ip string) bool {
	rsMu.Lock()
	defer rsMu.Unlock()
	t, ok := rsIPs[ip]
	return ok && time.Now().Before(t)
}

func floodOK(ip string) bool {
	s := cfg()
	if s.FloodLimit <= 0 || excluded(ip, s.FloodExclude) || s.RsNoFlood && restreamerIP(ip) {
		return true
	}
	now := time.Now()
	floodMu.Lock()
	defer floodMu.Unlock()
	e := floodHits[ip]
	if e == nil || now.After(e.reset) {
		e = &floodEntry{reset: now.Add(time.Duration(max(1, s.FloodSeconds)) * time.Second)}
		floodHits[ip] = e
	}
	e.n++
	return e.n <= s.FloodLimit
}

func floodJanitor() {
	for range time.Tick(time.Minute) {
		now := time.Now()
		floodMu.Lock()
		for k, e := range floodHits {
			if now.After(e.reset) {
				delete(floodHits, k)
			}
		}
		floodMu.Unlock()
	}
}
