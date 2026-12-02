package main

// security checkup (panel > Security center): which sensitive ports this server listens on for every network,
// and with "host", which of them answer at that address (so each server can be looked at from another one)

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

func handleSecProbe(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Host  string `json:"host"`
		Ports []int  `json:"ports"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil || len(q.Ports) > 32 {
		http.Error(w, "bad request", 400)
		return
	}
	want := map[int]bool{}
	for _, p := range q.Ports {
		want[p] = true
	}
	seen := map[int]bool{}
	for _, f := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		if b, err := os.ReadFile(f); err == nil {
			publicListen(string(b), want, seen)
		}
	}
	open := []int{}
	if net.ParseIP(q.Host) != nil { // an address only, never a name
		open = dialable(q.Host, q.Ports)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"listen": sortedPorts(seen), "open": open})
}

// /proc/net/tcp*: sockets in LISTEN (0A) on a wanted port, bound to anything but loopback
func publicListen(data string, want, seen map[int]bool) {
	for _, ln := range strings.Split(data, "\n") {
		fs := strings.Fields(ln)
		if len(fs) < 4 || fs[3] != "0A" {
			continue
		}
		addr, port, ok := strings.Cut(fs[1], ":")
		p, err := strconv.ParseUint(port, 16, 16)
		if !ok || err != nil || !want[int(p)] || loopbackHex(addr) {
			continue
		}
		seen[int(p)] = true
	}
}

// 127.x.x.x is stored little-endian ("0100007F"), ::1 and ::ffff:127.x.x.x as 32 hex digits
func loopbackHex(a string) bool {
	a = strings.ToUpper(a)
	switch len(a) {
	case 8:
		return strings.HasSuffix(a, "7F")
	case 32:
		return a == "00000000000000000000000001000000" || (strings.HasPrefix(a, "0000000000000000FFFF0000") && strings.HasSuffix(a, "7F"))
	}
	return false
}

func dialable(host string, ports []int) []int {
	var mu sync.Mutex
	var wg sync.WaitGroup
	seen := map[int]bool{}
	for _, p := range ports {
		if p < 1 || p > 65535 {
			continue
		}
		wg.Add(1)
		go func(p int) {
			defer wg.Done()
			if c, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(p)), 3*time.Second); err == nil {
				c.Close()
				mu.Lock()
				seen[p] = true
				mu.Unlock()
			}
		}(p)
	}
	wg.Wait()
	return sortedPorts(seen)
}

func sortedPorts(m map[int]bool) []int {
	out := []int{}
	for p := range m {
		out = append(out, p)
	}
	sort.Ints(out)
	return out
}
