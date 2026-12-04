// Gateway (proxy role) between viewers and load balancers: the main server sends a viewer to /t/<token>/<path>, a token it
// signs with Ed25519 (this gateway, the server, the line, an expiry); the gateway only checks it (it cannot make one), then
// forwards to that server over TLS 1.3 (the encrypted link: each side pinned by its certificate). A load balancer behind
// gateways accepts its edge ports only from the cluster (nftables).
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"log"
	"net"
	"net/http"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var gwPub atomic.Pointer[ed25519.PublicKey]

func setGatewayKey(b64 string) {
	k, err := base64.RawURLEncoding.DecodeString(b64)
	if err != nil || len(k) != ed25519.PublicKeySize {
		return
	}
	pk := ed25519.PublicKey(k)
	gwPub.Store(&pk)
}

type gwTok struct{ gw, lb, line, exp int64 }

// <base64url("v1|gateway|server|line|expiry")>.<base64url(ed25519 signature)>
func gatewayToken(t string, now time.Time) (gwTok, bool) {
	pk := gwPub.Load()
	p, s, ok := strings.Cut(t, ".")
	if pk == nil || !ok {
		return gwTok{}, false
	}
	raw, e1 := base64.RawURLEncoding.DecodeString(p)
	sig, e2 := base64.RawURLEncoding.DecodeString(s)
	if e1 != nil || e2 != nil || !ed25519.Verify(*pk, raw, sig) {
		return gwTok{}, false
	}
	f := strings.Split(string(raw), "|")
	if len(f) != 5 || f[0] != "v1" {
		return gwTok{}, false
	}
	var n [4]int64
	for i := range n {
		v, err := strconv.ParseInt(f[i+1], 10, 64)
		if err != nil {
			return gwTok{}, false
		}
		n[i] = v
	}
	t2 := gwTok{n[0], n[1], n[2], n[3]}
	if t2.gw != nodeID || t2.exp < now.Unix() {
		return gwTok{}, false
	}
	return t2, true
}

type prefixKey struct{}

// the route prefix the viewer used (the token's, else the route segment): playlists and redirects keep it
func (up *upstream) prefixFor(r *http.Request) string {
	if p, ok := r.Context().Value(prefixKey{}).(string); ok {
		return p
	}
	return up.prefix
}

func withPrefix(r *http.Request, p string) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), prefixKey{}, p))
}

// an address of another server of the cluster (a load balancer sending the viewer on): through this gateway too
func otherRoute(u string) string {
	proxyMu.RLock()
	defer proxyMu.RUnlock()
	for _, up := range routes {
		if strings.HasPrefix(u, up.base+"/") {
			return up.prefix + strings.TrimPrefix(u, up.base)
		}
		if up.plain != "" && strings.HasPrefix(u, up.plain+"/") {
			return up.prefix + strings.TrimPrefix(u, up.plain)
		}
	}
	return ""
}

var mpdRoot = regexp.MustCompile(`(<BaseURL>|(?:media|initialization|sourceURL|href)=")/`)

// DASH manifest: absolute addresses of the server and root paths get the route prefix
func (up *upstream) mpd(b []byte, prefix string) []byte {
	s := strings.ReplaceAll(string(b), up.base+"/", prefix+"/")
	if up.plain != "" {
		s = strings.ReplaceAll(s, up.plain+"/", prefix+"/")
	}
	return []byte(mpdRoot.ReplaceAllString(s, "${1}"+prefix+"/"))
}

// a gateway is trusted for the viewer's address only from its IP and, once it has a link certificate, over TLS with it
func gatewayOf(r *http.Request) int64 {
	peer, _, _ := net.SplitHostPort(r.RemoteAddr)
	proxyMu.RLock()
	p, ok := proxyByIP[peer]
	proxyMu.RUnlock()
	if !ok || !slices.Contains(p.Parents, nodeID) {
		return 0
	}
	if p.FP != "" && !samePin(linkFP(r), p.FP) {
		return 0
	}
	return p.ID
}

// ---------------------------------------------------------------- edge firewall of a hidden load balancer

const edgeTable = "nexpanel_edge"

var (
	edgeMu  sync.Mutex
	edgeSig string
)

// allow: the cluster's addresses; empty = no filter (table removed). Never on the main server (viewers' entry).
func applyEdgeFirewall(allow []string, ports []int) {
	if nodeID == 1 || isProxy || len(ports) == 0 {
		allow = nil
	}
	var v4, v6 []string
	for _, a := range allow {
		if ip := net.ParseIP(a); ip != nil {
			if ip.To4() != nil {
				v4 = append(v4, ip.String())
			} else {
				v6 = append(v6, ip.String())
			}
		}
	}
	slices.Sort(v4)
	slices.Sort(v6)
	ps := make([]string, 0, len(ports))
	for _, p := range ports {
		if p > 0 {
			ps = append(ps, strconv.Itoa(p))
		}
	}
	sum := sha256.Sum256([]byte(strings.Join(v4, ",") + "|" + strings.Join(v6, ",") + "|" + strings.Join(ps, ",")))
	sig := fmt.Sprintf("%x", sum[:8])
	edgeMu.Lock()
	defer edgeMu.Unlock()
	if sig == edgeSig {
		return
	}
	if _, err := exec.LookPath("nft"); err != nil {
		return
	}
	var err error
	if len(v4)+len(v6) == 0 || len(ps) == 0 {
		err = nft(fmt.Sprintf("table inet %[1]s\ndelete table inet %[1]s\n", edgeTable))
	} else {
		set6 := ""
		if len(v6) > 0 {
			set6 = " elements = { " + strings.Join(v6, ", ") + " }"
		}
		err = nft(fmt.Sprintf(`table inet %[1]s
delete table inet %[1]s
table inet %[1]s {
	set ok4 { type ipv4_addr; elements = { %[2]s } }
	set ok6 { type ipv6_addr;%[3]s }
	chain input {
		type filter hook input priority -4; policy accept;
		iif lo accept
		tcp dport { %[4]s } ip saddr @ok4 accept
		tcp dport { %[4]s } ip6 saddr @ok6 accept
		tcp dport { %[4]s } tcp flags & (syn | ack) == syn reject with tcp reset
	}
}
`, edgeTable, strings.Join(append(slices.Clone(v4), "127.0.0.1"), ", "), set6, strings.Join(ps, ", ")))
	}
	if err != nil {
		log.Printf("edge firewall: %v", err)
		return
	}
	edgeSig = sig
	if len(v4)+len(v6) > 0 {
		log.Printf("edge firewall: ports %s only from the cluster (%d addresses): viewers come through the gateways", strings.Join(ps, ","), len(v4)+len(v6))
	} else {
		log.Printf("edge firewall: off")
	}
}
