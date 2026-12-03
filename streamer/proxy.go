// Proxy servers (like XUI / XC_VM): a small VPS in front of the main server or load balancers. Viewers of a server with
// "enable proxy", or of an anti-block region (Proxies > Regions), are sent to a proxy; the proxy forwards /<segment>/<path> to
// the server the segment names. An HTTP(S) relay of a region (Nginx, CDN) forwards /np-r/<token>/<path> to its server as is:
// the token, signed by the panel, gives the viewer's address.
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var (
	isProxy     = os.Getenv("NP_ROLE") == "proxy"
	proxyMu     sync.RWMutex
	proxyByIP   = map[string]proxyNode{}
	hideSelf    atomic.Bool
	hideCC      = map[string]bool{} // anti-block regions turned on: their viewers are handed out by the panel
	ccOf        = viewerCC
	routes      = map[string]*upstream{}
	proxyExit   string // SOCKS5 / HTTP proxy this VPS proxy reaches the servers through ("" = straight)
	proxyActive atomic.Int64
)

type proxyNode struct {
	ID      int64
	Parents []int64
}

type upstream struct {
	base   string
	prefix string
	rp     *httputil.ReverseProxy
}

// proxies message from the panel: every proxy (trusted for the viewer IP header), whether this server hides behind
// its proxies, and on a proxy its routes to the parents
func setProxies(raw json.RawMessage) {
	var v struct {
		List []struct {
			ID      int64   `json:"id"`
			IP      string  `json:"ip"`
			Parents []int64 `json:"parents"`
		} `json:"list"`
		Hide   bool     `json:"hide"`
		HideCC []string `json:"hide_cc"`
		Routes []struct {
			Seg string `json:"seg"`
			URL string `json:"url"`
		} `json:"routes"`
		Ports *struct {
			HTTP  int `json:"http"`
			HTTPS int `json:"https"`
		} `json:"ports"`
		Panel string `json:"panel"`
		Exit  string `json:"exit"`
	}
	if json.Unmarshal(raw, &v) != nil {
		return
	}
	if v.Ports != nil {
		go applyPorts(v.Ports.HTTP, v.Ports.HTTPS)
	}
	movePanel(v.Panel)
	m := map[string]proxyNode{}
	for _, p := range v.List {
		m[p.IP] = proxyNode{p.ID, p.Parents}
	}
	proxyMu.Lock()
	defer proxyMu.Unlock()
	proxyByIP = m
	hideSelf.Store(v.Hide)
	hideCC = map[string]bool{}
	for _, c := range v.HideCC {
		hideCC[strings.ToUpper(c)] = true
	}
	if !isProxy {
		return
	}
	next := map[string]*upstream{}
	same := v.Exit == proxyExit
	proxyExit = v.Exit
	tr := exitTransport(v.Exit)
	for _, r := range v.Routes {
		if u, ok := routes[r.Seg]; ok && u.base == r.URL && same {
			next[r.Seg] = u
		} else if u, err := newUpstream(r.Seg, r.URL, tr); err == nil {
			next[r.Seg] = u
		}
	}
	routes = next
	log.Printf("proxy routes: %d server(s)%s", len(next), map[bool]string{true: ", through the exit proxy", false: ""}[v.Exit != ""])
}

// the panel hands this viewer out (enable proxy: everyone; an anti-block region turned on: its countries); the others
// are served here from the local copy
func hiddenFor(ip string) bool {
	if hideSelf.Load() {
		return true
	}
	proxyMu.RLock()
	n := len(hideCC)
	proxyMu.RUnlock()
	if n == 0 {
		return false
	}
	cc := strings.ToUpper(ccOf(ip))
	proxyMu.RLock()
	defer proxyMu.RUnlock()
	return hideCC[cc]
}

type relayKey struct{}

type relayHit struct {
	ip string
	id int64
}

// /np-r/<token>/<path> from an HTTP(S) relay: the viewer's address comes from the token the panel signed, the request
// then goes on as /<path>. /np-r/ping answers the panel's health check through the relay
func relayIn(w http.ResponseWriter, r *http.Request) (*http.Request, bool) {
	tok, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/np-r/"), "/")
	if tok == "ping" && rest == "" {
		w.Write([]byte("np-relay-ok"))
		return r, false
	}
	h, ok := relayToken(tok, time.Now())
	if !ok || rest == "" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return r, false
	}
	r = r.WithContext(context.WithValue(r.Context(), relayKey{}, h))
	r.URL.Path, r.URL.RawPath = "/"+rest, ""
	return r, true
}

// <base64url(expiry|relay id|viewer ip)>.<hmac>, signed with this server's key
func relayToken(tok string, now time.Time) (relayHit, bool) {
	p, mac, ok := strings.Cut(tok, ".")
	if !ok {
		return relayHit{}, false
	}
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte("np relay:" + p))
	if !hmac.Equal([]byte(mac), []byte(hex.EncodeToString(m.Sum(nil))[:32])) {
		return relayHit{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(p)
	if err != nil {
		return relayHit{}, false
	}
	f := strings.SplitN(string(raw), "|", 3)
	if len(f) != 3 {
		return relayHit{}, false
	}
	exp, e1 := strconv.ParseInt(f[0], 10, 64)
	id, e2 := strconv.ParseInt(f[1], 10, 64)
	if e1 != nil || e2 != nil || id <= 0 || exp < now.Unix() || net.ParseIP(f[2]) == nil {
		return relayHit{}, false
	}
	return relayHit{f[2], id}, true
}

// proxy a request came through (0 = the viewer connected directly)
func proxyVia(peer string) int64 {
	proxyMu.RLock()
	p, ok := proxyByIP[peer]
	proxyMu.RUnlock()
	if ok && slices.Contains(p.Parents, nodeID) {
		return p.ID
	}
	return 0
}

// a relay is told to the panel as -id (a proxy as its id)
func viaOf(r *http.Request) int64 {
	if h, ok := r.Context().Value(relayKey{}).(relayHit); ok {
		return -h.id
	}
	peer, _, _ := net.SplitHostPort(r.RemoteAddr)
	return proxyVia(peer)
}

var proxyTransport = &http.Transport{
	DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	MaxIdleConns:          4096,
	MaxIdleConnsPerHost:   2048,
	IdleConnTimeout:       90 * time.Second,
	ResponseHeaderTimeout: 60 * time.Second,
	DisableCompression:    true,
	ReadBufferSize:        64 << 10,
	WriteBufferSize:       16 << 10,
}

// the servers reached through a SOCKS5 / HTTP proxy (socks5:// or http:// URL); a bad one: straight
func exitTransport(exit string) *http.Transport {
	if exit == "" {
		return proxyTransport
	}
	u, err := url.Parse(exit)
	if err != nil || (u.Scheme != "socks5" && u.Scheme != "socks5h" && u.Scheme != "http" && u.Scheme != "https") {
		log.Printf("exit proxy ignored: not a socks5:// or http:// address")
		return proxyTransport
	}
	tr := proxyTransport.Clone()
	tr.Proxy = http.ProxyURL(u)
	return tr
}

func newUpstream(seg, base string, tr *http.Transport) (*upstream, error) {
	u, err := url.Parse(base)
	if err != nil {
		return nil, err
	}
	up := &upstream{base: strings.TrimRight(base, "/"), prefix: "/" + seg}
	up.rp = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(u)
			pr.Out.Header.Set("X-Np-Viewer", clientIP(pr.In))
			pr.Out.Header.Del("X-Np-Key")
		},
		FlushInterval:  -1,
		Transport:      tr,
		BufferPool:     proxyBufs{},
		ModifyResponse: up.fixResponse,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() == nil {
				http.Error(w, "server unavailable", http.StatusBadGateway)
			}
		},
	}
	return up, nil
}

// keep the viewer on the proxy: redirects and playlist entries that point to the parent get the route prefix
func (up *upstream) fixResponse(res *http.Response) error {
	if loc := res.Header.Get("Location"); loc != "" {
		res.Header.Set("Location", up.ref(loc))
	}
	ct := strings.ToLower(res.Header.Get("Content-Type"))
	if !strings.Contains(ct, "mpegurl") && !strings.HasSuffix(res.Request.URL.Path, ".m3u8") {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	res.Body.Close()
	if err != nil {
		return err
	}
	b = up.playlist(b)
	res.Body = io.NopCloser(bytes.NewReader(b))
	res.ContentLength = int64(len(b))
	res.Header.Set("Content-Length", strconv.Itoa(len(b)))
	return nil
}

func (up *upstream) ref(u string) string {
	switch {
	case strings.HasPrefix(u, "//"):
		return u
	case strings.HasPrefix(u, "/"):
		return up.prefix + u
	case strings.HasPrefix(u, up.base+"/"):
		return up.prefix + strings.TrimPrefix(u, up.base)
	}
	return u
}

var uriAttr = regexp.MustCompile(`URI="([^"]*)"`)

func (up *upstream) playlist(b []byte) []byte {
	lines := strings.Split(string(b), "\n")
	for i, l := range lines {
		t := strings.TrimRight(l, "\r")
		switch {
		case t == "":
		case strings.HasPrefix(t, "#"):
			if strings.Contains(t, `URI="`) {
				lines[i] = uriAttr.ReplaceAllStringFunc(l, func(m string) string { return `URI="` + up.ref(m[5:len(m)-1]) + `"` })
			}
		default:
			lines[i] = up.ref(t) + l[len(t):]
		}
	}
	return []byte(strings.Join(lines, "\n"))
}

type proxyBufs struct{}

var proxyBufPool = sync.Pool{New: func() any { return make([]byte, 64<<10) }}

func (proxyBufs) Get() []byte  { return proxyBufPool.Get().([]byte) }
func (proxyBufs) Put(b []byte) { proxyBufPool.Put(b) } //nolint:staticcheck

// counts the bytes sent and drops a viewer that stops reading
type proxyWriter struct {
	http.ResponseWriter
	rc *http.ResponseController
}

func (w *proxyWriter) Write(b []byte) (int, error) {
	w.rc.SetWriteDeadline(time.Now().Add(30 * time.Second))
	n, err := w.ResponseWriter.Write(b)
	bytesOut.Add(int64(n))
	return n, err
}

func (w *proxyWriter) FlushError() error           { return w.rc.Flush() }
func (w *proxyWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func serveProxy(w http.ResponseWriter, r *http.Request) {
	seg, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	proxyMu.RLock()
	up := routes[seg]
	proxyMu.RUnlock()
	if up == nil || rest == "" {
		http.NotFound(w, r)
		return
	}
	ip := clientIP(r)
	if wafStop(w, r, ip) {
		return
	}
	if isBanned(ip) || blocked(r) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if !floodOK(ip) {
		http.Error(w, "too many requests", http.StatusTooManyRequests)
		return
	}
	proxyActive.Add(1)
	defer proxyActive.Add(-1)
	r.URL.Path, r.URL.RawPath = "/"+rest, ""
	up.rp.ServeHTTP(&proxyWriter{ResponseWriter: w, rc: http.NewResponseController(w)}, r)
}

// proxy role: no channels, no local copy; only the link to the panel (routes, bans, heartbeats) and the forwarding
func runProxy() {
	outMbps.Store(0.0)
	loadSettings()
	go settingsLoop()
	go syncLoop()
	go heartbeatLoop()
	go rateLoop()
	go cfLoop()
	go floodJanitor()
	go secFlusher()
	edgeHTTP.name = "proxy"
	initEdge(http.HandlerFunc(serveProxy))
	serveEdge()
}
