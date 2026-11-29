package main

import (
	"encoding/json"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync/atomic"
)

// admin blocks (IP / range, app, network, country) checked at the edge before any client request
type blockSet struct {
	ips  map[netip.Addr]bool
	nets []netip.Prefix
	uas  []string
	asns map[uint]bool
	ccs  map[string]bool
}

var blockList atomic.Pointer[blockSet]

func setBlocks(raw json.RawMessage) {
	var rows []struct {
		K string `json:"k"`
		V string `json:"v"`
	}
	json.Unmarshal(raw, &rows)
	b := &blockSet{ips: map[netip.Addr]bool{}, asns: map[uint]bool{}, ccs: map[string]bool{}}
	for _, r := range rows {
		switch r.K {
		case "ip":
			if p, err := netip.ParsePrefix(r.V); err == nil {
				b.nets = append(b.nets, p.Masked())
			} else if a, err := netip.ParseAddr(r.V); err == nil {
				b.ips[a.Unmap()] = true
			}
		case "ua":
			b.uas = append(b.uas, strings.ToLower(r.V))
		case "asn":
			if n, err := strconv.ParseUint(strings.TrimPrefix(strings.ToUpper(r.V), "AS"), 10, 32); err == nil {
				b.asns[uint(n)] = true
			}
		case "country":
			b.ccs[strings.ToUpper(r.V)] = true
		}
	}
	blockList.Store(b)
}

func blocked(r *http.Request) bool {
	b := blockList.Load()
	if b == nil {
		return false
	}
	ip := clientIP(r)
	a, err := netip.ParseAddr(ip)
	if err == nil {
		a = a.Unmap()
		if b.ips[a] {
			return true
		}
		for _, p := range b.nets {
			if p.Contains(a) {
				return true
			}
		}
	}
	if len(b.uas) > 0 {
		ua := strings.ToLower(r.UserAgent())
		for _, u := range b.uas {
			if strings.Contains(ua, u) {
				return true
			}
		}
	}
	if len(b.asns) > 0 || len(b.ccs) > 0 {
		cc, asn := geo(ip)
		return b.ccs[cc] || b.asns[asn]
	}
	return false
}
