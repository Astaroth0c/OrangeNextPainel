// Anti-block relays without a server to choose: an HTTP(S) relay (Nginx, Caddy, CDN) is given /np-r/<server>/<token>/<path>;
// the server named answers it, and the main server passes it on to that server when the relay forwards everything to the
// main (CDN). A SOCKS5 relay delivers through BIND: the proxy opens a port, the viewer is sent there and the connection the
// proxy passes back is served here like any viewer.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	lbHubMu sync.RWMutex
	lbHubs  = map[int64]*httputil.ReverseProxy{}
)

type hubDef struct {
	ID  int64  `json:"id"`
	URL string `json:"url"`
}

// main server only: where each load balancer answers, for relays that forward everything to the main
func setHubs(l []hubDef) {
	m := map[int64]*httputil.ReverseProxy{}
	for _, h := range l {
		u, err := url.Parse(h.URL)
		if err != nil || u.Host == "" {
			continue
		}
		m[h.ID] = &httputil.ReverseProxy{
			Rewrite: func(pr *httputil.ProxyRequest) {
				pr.SetURL(u)
				pr.Out.Header.Del("X-Np-Key")
				pr.Out.Header.Del("X-Np-Viewer")
			},
			FlushInterval: -1,
			Transport:     proxyTransport,
			BufferPool:    proxyBufs{},
			ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
				if r.Context().Err() == nil {
					http.Error(w, "server unavailable", http.StatusBadGateway)
				}
			},
		}
	}
	lbHubMu.Lock()
	lbHubs = m
	lbHubMu.Unlock()
}

func lbHub(id int64) *httputil.ReverseProxy {
	lbHubMu.RLock()
	defer lbHubMu.RUnlock()
	return lbHubs[id]
}

// /np-r/[<server>/]<token>/<path>: the viewer's address comes from the token the panel signed, the request then goes on as
// /<path>; /np-r/[<server>/]ping answers the panel's check through the relay with this server's number
func relayIn(w http.ResponseWriter, r *http.Request) (*http.Request, http.ResponseWriter, bool) {
	rest := strings.TrimPrefix(r.URL.Path, "/np-r/")
	prefix := "/np-r/"
	if first, after, _ := strings.Cut(rest, "/"); first != "" {
		if sid, err := strconv.ParseInt(first, 10, 64); err == nil {
			if sid != nodeID {
				if hub := lbHub(sid); hub != nil && nodeID == 1 {
					proxyActive.Add(1)
					defer proxyActive.Add(-1)
					hub.ServeHTTP(&proxyWriter{ResponseWriter: w, rc: http.NewResponseController(w)}, r)
				} else {
					http.Error(w, "this relay does not lead to that server", http.StatusMisdirectedRequest)
				}
				return r, w, false
			}
			prefix += first + "/"
			rest = after
		}
	}
	tok, path, _ := strings.Cut(rest, "/")
	if tok == "ping" && path == "" {
		fmt.Fprintf(w, "np-relay-ok:%d", nodeID)
		return r, w, false
	}
	h, ok := relayToken(tok, time.Now())
	if !ok || path == "" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return r, w, false
	}
	r = r.WithContext(context.WithValue(r.Context(), relayKey{}, h))
	r.URL.Path, r.URL.RawPath = "/"+path, ""
	return r, &relayWriter{ResponseWriter: w, prefix: prefix + tok}, true
}

// keeps the viewer on the relay: redirects and HLS playlist entries of this server get the relay prefix
type relayWriter struct {
	http.ResponseWriter
	prefix string
	wrote  bool
	code   int
	buf    *bytes.Buffer
}

func (w *relayWriter) WriteHeader(c int) {
	if w.wrote {
		return
	}
	w.wrote = true
	h := w.Header()
	if loc := h.Get("Location"); strings.HasPrefix(loc, "/") && !strings.HasPrefix(loc, "//") {
		h.Set("Location", w.prefix+loc)
	}
	if strings.Contains(strings.ToLower(h.Get("Content-Type")), "mpegurl") {
		w.buf, w.code = new(bytes.Buffer), c
		return
	}
	w.ResponseWriter.WriteHeader(c)
}

func (w *relayWriter) Write(b []byte) (int, error) {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	if w.buf != nil {
		return w.buf.Write(b)
	}
	return w.ResponseWriter.Write(b)
}

func (w *relayWriter) FlushError() error {
	if w.buf != nil {
		return nil
	}
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *relayWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *relayWriter) finish() {
	if w.buf == nil {
		return
	}
	b := (&upstream{base: "\x00", prefix: w.prefix}).playlist(w.buf.Bytes())
	w.buf = nil
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.ResponseWriter.WriteHeader(w.code)
	w.ResponseWriter.Write(b)
}

// ---------------------------------------------------------------- SOCKS5 BIND

type chanLn struct{ ch chan net.Conn }

func (l *chanLn) Accept() (net.Conn, error) { return <-l.ch, nil }
func (l *chanLn) Close() error              { return nil }
func (l *chanLn) Addr() net.Addr            { return &net.TCPAddr{} }

var bindLn = &chanLn{ch: make(chan net.Conn, 512)}

type bindConn struct {
	net.Conn
	peer net.Addr
	hit  relayHit
}

func (c *bindConn) RemoteAddr() net.Addr { return c.peer }

// viewers passed back by SOCKS5 proxies are served by the same routes as the edge port
func startBindServer(h http.Handler) {
	s := newEdgeServer(h)
	s.ConnContext = func(ctx context.Context, c net.Conn) context.Context {
		if b, ok := c.(*bindConn); ok {
			return context.WithValue(ctx, relayKey{}, b.hit)
		}
		return ctx
	}
	go s.Serve(bindLn)
}

var socksErrs = map[byte]string{1: "general failure", 2: "not allowed by the proxy's rules", 3: "network unreachable", 4: "host unreachable",
	5: "connection refused", 6: "timed out", 7: "this proxy does not offer BIND (incoming connections)", 8: "address type not supported"}

func socksOpen(raw string) (net.Conn, *url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || (u.Scheme != "socks5" && u.Scheme != "socks5h" && !httpProxy(u)) {
		return nil, nil, errors.New("not a socks5:// or http(s):// host:port address")
	}
	c, err := net.DialTimeout("tcp", u.Host, 8*time.Second)
	if err != nil {
		return nil, nil, fmt.Errorf("cannot connect to the proxy (%v)", err)
	}
	dl := 10 * time.Second
	if httpProxy(u) {
		dl = 4 * time.Second // an HTTP-only port waits for a request line
	}
	c.SetDeadline(time.Now().Add(dl))
	user, pass := "", ""
	if u.User != nil {
		user = u.User.Username()
		pass, _ = u.User.Password()
	}
	m := []byte{5, 1, 0}
	if user != "" {
		m = []byte{5, 2, 2, 0}
	}
	rep := make([]byte, 2)
	if _, err = c.Write(m); err == nil {
		_, err = io.ReadFull(c, rep)
	}
	switch {
	case err != nil || rep[0] != 5:
		c.Close()
		return nil, nil, errors.New("this address does not answer as a SOCKS5 proxy")
	case rep[1] == 2:
		a := append(append(append([]byte{1, byte(len(user))}, user...), byte(len(pass))), pass...)
		if _, err = c.Write(a); err == nil {
			_, err = io.ReadFull(c, rep)
		}
		if err != nil || rep[1] != 0 {
			c.Close()
			return nil, nil, errors.New("the proxy refused the user name / password")
		}
	case rep[1] != 0:
		c.Close()
		return nil, nil, errors.New("the proxy wants a login: socks5://user:password@host:port")
	}
	return c, u, nil
}

func socksReply(c net.Conn) (string, int, error) {
	h := make([]byte, 4)
	if _, err := io.ReadFull(c, h); err != nil {
		return "", 0, errors.New("the proxy closed the connection")
	}
	if h[1] != 0 {
		if m, ok := socksErrs[h[1]]; ok {
			return "", 0, errors.New(m)
		}
		return "", 0, fmt.Errorf("refused (code %d)", h[1])
	}
	var host string
	switch h[3] {
	case 1, 4:
		a := make([]byte, map[byte]int{1: 4, 4: 16}[h[3]])
		if _, err := io.ReadFull(c, a); err != nil {
			return "", 0, err
		}
		host = net.IP(a).String()
	case 3:
		n := make([]byte, 1)
		if _, err := io.ReadFull(c, n); err != nil {
			return "", 0, err
		}
		a := make([]byte, int(n[0]))
		if _, err := io.ReadFull(c, a); err != nil {
			return "", 0, err
		}
		host = string(a)
	default:
		return "", 0, errors.New("unknown address type in the proxy's answer")
	}
	p := make([]byte, 2)
	if _, err := io.ReadFull(c, p); err != nil {
		return "", 0, err
	}
	return host, int(p[0])<<8 | int(p[1]), nil
}

// asks the proxy for a port the viewer will connect to; returns where the viewer must go
func socksBind(c net.Conn, u *url.URL, viewer net.IP) (string, int, error) {
	ip := viewer.To4()
	if ip == nil {
		ip = net.IPv4zero.To4()
	}
	if _, err := c.Write(append(append([]byte{5, 2, 0, 1}, ip...), 0, 0)); err != nil {
		return "", 0, err
	}
	host, port, err := socksReply(c)
	if err != nil {
		return "", 0, err
	}
	if a := net.ParseIP(host); a == nil || a.IsUnspecified() || a.IsLoopback() || a.IsPrivate() {
		host = u.Hostname()
	}
	return host, port, nil
}

func bindFor(raw, viewer string, relay int64) (string, int, error) {
	c, u, err := socksOpen(raw)
	if err != nil {
		return "", 0, err
	}
	host, port, err := socksBind(c, u, net.ParseIP(viewer))
	if err != nil {
		c.Close()
		return "", 0, err
	}
	c.SetDeadline(time.Now().Add(30 * time.Second))
	go func() {
		ph, pp, err := socksReply(c)
		if err != nil {
			c.Close()
			return
		}
		c.SetDeadline(time.Time{})
		// the main saw the viewer's real address; the proxy's report only when the main gave none
		vip := viewer
		if a := net.ParseIP(ph); net.ParseIP(viewer) == nil && a != nil && !a.IsUnspecified() {
			vip = a.String()
		}
		bindLn.ch <- &bindConn{Conn: c, peer: &net.TCPAddr{IP: net.ParseIP(vip), Port: pp}, hit: relayHit{ip: vip, id: relay}}
	}()
	return host, port, nil
}

// an HTTP(S) proxy relay takes viewers only if its port also gives incoming connections (SOCKS5 BIND, same login)
func httpProxy(u *url.URL) bool { return u.Scheme == "http" || u.Scheme == "https" }

// the panel's check when a relay is added (and every 2 minutes), from each load balancer: an HTTP(S) proxy that cannot
// take incoming connections is refused with what a viewer sent to it would get
func socksTest(raw string) (string, error) {
	msg, err := bindTest(raw)
	if u, _ := url.Parse(strings.TrimSpace(raw)); err != nil && u != nil && httpProxy(u) {
		return "", fmt.Errorf("it only opens outgoing connections: a viewer sent to it gets %s, and this port gives no incoming connection (SOCKS5 BIND: %v)", viewerProbe(u), err)
	}
	return msg, err
}

// what an IPTV app gets when it is sent straight to the proxy (no proxy login: apps cannot give one)
func viewerProbe(u *url.URL) string {
	d := &net.Dialer{Timeout: 6 * time.Second}
	var c net.Conn
	var err error
	if u.Scheme == "https" {
		c, err = tls.DialWithDialer(d, "tcp", u.Host, &tls.Config{InsecureSkipVerify: true, ServerName: u.Hostname()})
	} else {
		c, err = d.Dial("tcp", u.Host)
	}
	if err != nil {
		return "no connection"
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(6 * time.Second))
	fmt.Fprintf(c, "GET /live/u/p/1.ts HTTP/1.1\r\nHost: %s\r\nUser-Agent: VLC/3.0.20\r\nConnection: close\r\n\r\n", u.Host)
	l, _ := bufio.NewReader(c).ReadString('\n')
	if l = strings.TrimSpace(l); l == "" {
		return "no answer"
	}
	return fmt.Sprintf("%q", l)
}

// BIND, connect to the port it opened, exchange bytes
func bindTest(raw string) (string, error) {
	c, u, err := socksOpen(raw)
	if err != nil {
		return "", err
	}
	defer c.Close()
	host, port, err := socksBind(c, u, net.IPv4zero)
	if err != nil {
		return "", err
	}
	in, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(port)), 8*time.Second)
	if err != nil {
		return "", fmt.Errorf("the proxy opened port %d but it cannot be reached from outside", port)
	}
	defer in.Close()
	if _, _, err = socksReply(c); err != nil {
		return "", fmt.Errorf("the proxy did not pass the connection back (%v)", err)
	}
	in.SetDeadline(time.Now().Add(5 * time.Second))
	in.Write([]byte("np-socks-test"))
	got := make([]byte, 13)
	if _, err = io.ReadFull(c, got); err != nil || string(got) != "np-socks-test" {
		return "", errors.New("the proxy passed the connection but no data came through")
	}
	return fmt.Sprintf("BIND works: viewers connect to %s", host), nil
}

func handleSocksBind(w http.ResponseWriter, r *http.Request) {
	var b struct {
		URL   string `json:"url"`
		IP    string `json:"ip"`
		Relay int64  `json:"relay"`
	}
	json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&b)
	w.Header().Set("Content-Type", "application/json")
	host, port, err := bindFor(b.URL, b.IP, b.Relay)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"host": host, "port": port})
}

func handleSocksTest(w http.ResponseWriter, r *http.Request) {
	var b struct {
		URL string `json:"url"`
	}
	json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&b)
	msg, err := socksTest(b.URL)
	if err != nil {
		msg = err.Error()
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"ok": err == nil, "msg": msg})
}
