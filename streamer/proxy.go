// Proxy servers (like XUI / XC_VM): a small VPS in front of the main server or load balancers. Viewers of a server with
// "enable proxy" are sent to one of its proxies; the proxy forwards /<segment>/<path> to the parent the segment names.
package main

import (
	"bytes"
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
	routes      = map[string]*upstream{}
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
		Hide   bool `json:"hide"`
		Routes []struct {
			Seg string `json:"seg"`
			URL string `json:"url"`
		} `json:"routes"`
		Ports *struct {
			HTTP  int `json:"http"`
			HTTPS int `json:"https"`
		} `json:"ports"`
		Panel string `json:"panel"`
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
	if !isProxy {
		return
	}
	next := map[string]*upstream{}
	for _, r := range v.Routes {
		if u, ok := routes[r.Seg]; ok && u.base == r.URL {
			next[r.Seg] = u
		} else if u, err := newUpstream(r.Seg, r.URL); err == nil {
			next[r.Seg] = u
		}
	}
	routes = next
	log.Printf("proxy routes: %d parent(s)", len(next))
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

func viaOf(r *http.Request) int64 {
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

func newUpstream(seg, base string) (*upstream, error) {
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
		Transport:      proxyTransport,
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
