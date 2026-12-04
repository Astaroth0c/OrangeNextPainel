package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProxyPlaylistRewrite(t *testing.T) {
	up := &upstream{base: "http://10.0.0.5:25461", prefix: "/abc"}
	in := "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"http://10.0.0.5:25461/key/1\"\n#EXT-X-MEDIA:TYPE=AUDIO,URI=\"/hlsd/t/a.m3u8\"\n#EXTINF:4.0,\n/hls/tok/1.ts\r\nrel/2.ts\nhttp://10.0.0.5:25461/hls/x.ts\nhttp://other.example/x.ts\n"
	want := "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"/abc/key/1\"\n#EXT-X-MEDIA:TYPE=AUDIO,URI=\"/abc/hlsd/t/a.m3u8\"\n#EXTINF:4.0,\n/abc/hls/tok/1.ts\r\nrel/2.ts\n/abc/hls/x.ts\nhttp://other.example/x.ts\n"
	if got := string(up.playlist([]byte(in))); got != want {
		t.Fatalf("playlist rewrite:\n%s\nwant:\n%s", got, want)
	}
}

func proxyMsg(t *testing.T, v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestProxyForward(t *testing.T) {
	movie := bytes.Repeat([]byte("0123456789"), 10000)
	parent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Got-Viewer", r.Header.Get("X-Np-Viewer"))
		w.Header().Set("X-Got-Path", r.URL.RequestURI())
		switch r.URL.Path {
		case "/live/u/p/1.ts":
			w.Header().Set("Content-Type", "video/mp2t")
			for i := 0; i < 5; i++ {
				w.Write(bytes.Repeat([]byte{0x47}, 188*10))
				http.NewResponseController(w).Flush()
				time.Sleep(20 * time.Millisecond)
			}
		case "/live/u/p/1.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			io.WriteString(w, "#EXTM3U\n#EXTINF:4,\n/hls/t/1.ts\n")
		case "/movie/u/p/1.mkv":
			http.ServeContent(w, r, "1.mkv", time.Time{}, bytes.NewReader(movie))
		case "/r":
			http.Redirect(w, r, "/live/u/p/1.ts?x=1", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer parent.Close()
	old := isProxy
	isProxy = true
	defer func() { isProxy = old; setProxies(proxyMsg(t, map[string]any{})) }()
	setProxies(proxyMsg(t, map[string]any{"routes": []map[string]string{{"seg": "s1", "url": parent.URL}}}))
	px := httptest.NewServer(http.HandlerFunc(serveProxy))
	defer px.Close()
	cl := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	get := func(path string, h map[string]string) (*http.Response, []byte) {
		req, _ := http.NewRequest("GET", px.URL+path, nil)
		for k, v := range h {
			req.Header.Set(k, v)
		}
		res, err := cl.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res, b
	}
	res, b := get("/s1/live/u/p/1.ts", map[string]string{"X-Np-Viewer": "1.2.3.4"})
	if res.StatusCode != 200 || len(b) != 5*1880 || res.Header.Get("X-Got-Path") != "/live/u/p/1.ts" || res.Header.Get("X-Got-Viewer") != "127.0.0.1" {
		t.Fatalf("live: %d, %d bytes, path %q, viewer %q", res.StatusCode, len(b), res.Header.Get("X-Got-Path"), res.Header.Get("X-Got-Viewer"))
	}
	res, b = get("/s1/live/u/p/1.m3u8", nil)
	if !strings.Contains(string(b), "\n/s1/hls/t/1.ts\n") || res.ContentLength != int64(len(b)) {
		t.Fatalf("playlist not kept on the proxy: %q", b)
	}
	res, b = get("/s1/movie/u/p/1.mkv", map[string]string{"Range": "bytes=1000-1999"})
	if res.StatusCode != 206 || len(b) != 1000 || res.Header.Get("Content-Range") != "bytes 1000-1999/100000" || !bytes.Equal(b, movie[1000:2000]) {
		t.Fatalf("range: %d %q %d bytes", res.StatusCode, res.Header.Get("Content-Range"), len(b))
	}
	res, _ = get("/s1/r", nil)
	if res.StatusCode != 302 || res.Header.Get("Location") != "/s1/live/u/p/1.ts?x=1" {
		t.Fatalf("redirect: %d %q", res.StatusCode, res.Header.Get("Location"))
	}
	if res, _ = get("/nope/live/u/p/1.ts", nil); res.StatusCode != 404 {
		t.Fatalf("unknown route: %d", res.StatusCode)
	}
	parent.Close()
	if res, _ = get("/s1/live/u/p/1.ts", nil); res.StatusCode != 502 {
		t.Fatalf("parent down: %d", res.StatusCode)
	}
}

func TestClientIPTrustsOnlyProxies(t *testing.T) {
	defer setProxies(proxyMsg(t, map[string]any{}))
	setProxies(proxyMsg(t, map[string]any{"list": []map[string]any{{"id": 7, "ip": "10.9.9.9", "parents": []int64{nodeID}}, {"id": 8, "ip": "10.8.8.8", "parents": []int64{nodeID + 1}}}, "hide": true}))
	req := func(peer string) *http.Request {
		r := httptest.NewRequest("GET", "/live/u/p/1.ts", nil)
		r.RemoteAddr = peer + ":5000"
		r.Header.Set("X-Np-Viewer", "203.0.113.7")
		return r
	}
	if ip, via := clientIP(req("10.9.9.9")), viaOf(req("10.9.9.9")); ip != "203.0.113.7" || via != 7 {
		t.Fatalf("own proxy: %s via %d", ip, via)
	}
	if ip, via := clientIP(req("10.8.8.8")), viaOf(req("10.8.8.8")); ip != "10.8.8.8" || via != 0 {
		t.Fatalf("proxy of another server: %s via %d", ip, via)
	}
	if ip, via := clientIP(req("198.51.100.1")), viaOf(req("198.51.100.1")); ip != "198.51.100.1" || via != 0 {
		t.Fatalf("direct viewer forging the header: %s via %d", ip, via)
	}
	if !hideSelf.Load() {
		t.Fatal("hide flag not applied")
	}
}

func TestAntiBlockHidesOnlyTheRegionsCountries(t *testing.T) {
	old := ccOf
	ccOf = func(ip string) string { return map[string]string{"81.2.69.1": "GB", "2.2.2.2": "FR"}[ip] }
	defer func() { ccOf = old; setProxies(proxyMsg(t, map[string]any{})) }()
	setProxies(proxyMsg(t, map[string]any{"hide": true}))
	if !hiddenFor("2.2.2.2") || !hiddenFor("81.2.69.1") {
		t.Fatal("enable proxy: every country is handed out by the panel")
	}
	setProxies(proxyMsg(t, map[string]any{"hide": false, "hide_cc": []string{"gb", "ES"}}))
	if !hiddenFor("81.2.69.1") || hiddenFor("2.2.2.2") || hiddenFor("127.0.0.1") {
		t.Fatal("regions: only GB / ES are handed out by the panel")
	}
	setProxies(proxyMsg(t, map[string]any{}))
	if hiddenFor("81.2.69.1") {
		t.Fatal("no region, no enable proxy: served here")
	}
}

func relaySign(payload string) string {
	p := base64.RawURLEncoding.EncodeToString([]byte(payload))
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte("np relay:" + p))
	return p + "." + hex.EncodeToString(m.Sum(nil))[:32]
}

func TestRelayToken(t *testing.T) {
	now := time.Now()
	exp := strconv.FormatInt(now.Unix()+60, 10)
	good := relaySign(exp + "|4|81.2.69.1")
	if h, ok := relayToken(good, now); !ok || h.ip != "81.2.69.1" || h.id != 4 {
		t.Fatalf("good token: %+v %v", h, ok)
	}
	bad := []string{
		relaySign(strconv.FormatInt(now.Unix()-1, 10) + "|4|81.2.69.1"), // expired
		relaySign(exp + "|4|not-an-ip"),
		relaySign(exp + "|0|81.2.69.1"),
		strings.Replace(good, ".", "x.", 1),                                                       // payload changed
		good[:len(good)-1] + map[bool]string{true: "1", false: "0"}[strings.HasSuffix(good, "0")], // signature changed
		"garbage",
	}
	for i, b := range bad {
		if _, ok := relayToken(b, now); ok {
			t.Fatalf("bad token %d accepted", i)
		}
	}
	r := httptest.NewRequest("GET", "/np-r/"+good+"/live/u/p/1.ts", nil)
	r.RemoteAddr = "198.51.100.9:4000"
	w := httptest.NewRecorder()
	r2, _, ok := relayIn(w, r)
	if !ok || r2.URL.Path != "/live/u/p/1.ts" || clientIP(r2) != "81.2.69.1" || viaOf(r2) != -4 {
		t.Fatalf("relayed request: ok=%v path=%s ip=%s via=%d", ok, r2.URL.Path, clientIP(r2), viaOf(r2))
	}
	w = httptest.NewRecorder()
	if _, _, ok := relayIn(w, httptest.NewRequest("GET", "/np-r/"+bad[0]+"/live/u/p/1.ts", nil)); ok || w.Code != 403 {
		t.Fatalf("expired token: %d", w.Code)
	}
	w = httptest.NewRecorder()
	if _, _, ok := relayIn(w, httptest.NewRequest("GET", "/np-r/ping", nil)); ok || w.Body.String() != fmt.Sprintf("np-relay-ok:%d", nodeID) {
		t.Fatal("ping")
	}
	// a viewer cannot fake the relay context with a header
	r = httptest.NewRequest("GET", "/live/u/p/1.ts", nil)
	r.RemoteAddr = "198.51.100.9:4000"
	r.Header.Set("X-Np-Viewer", "81.2.69.1")
	if clientIP(r) != "198.51.100.9" || viaOf(r) != 0 {
		t.Fatal("direct request must keep its own address")
	}
}

// tiny SOCKS5 server (no login, CONNECT only) counting its connections
func socks5Server(t *testing.T, hits *atomic.Int64) net.Listener {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				b := make([]byte, 262)
				if _, err := io.ReadFull(c, b[:2]); err != nil {
					return
				}
				io.ReadFull(c, b[:b[1]])
				c.Write([]byte{5, 0})
				if _, err := io.ReadFull(c, b[:4]); err != nil {
					return
				}
				var host string
				switch b[3] {
				case 1:
					io.ReadFull(c, b[:4])
					host = net.IP(b[:4]).String()
				case 3:
					io.ReadFull(c, b[:1])
					n := int(b[0])
					io.ReadFull(c, b[:n])
					host = string(b[:n])
				default:
					return
				}
				io.ReadFull(c, b[:2])
				port := int(b[0])<<8 | int(b[1])
				up, err := net.Dial("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
				if err != nil {
					c.Write([]byte{5, 5, 0, 1, 0, 0, 0, 0, 0, 0})
					return
				}
				defer up.Close()
				hits.Add(1)
				c.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
				go io.Copy(up, c)
				io.Copy(c, up)
			}(c)
		}
	}()
	return ln
}

func TestProxyExitThroughSocks5(t *testing.T) {
	parent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "from parent "+r.URL.Path) }))
	defer parent.Close()
	var hits atomic.Int64
	sk := socks5Server(t, &hits)
	defer sk.Close()
	old := isProxy
	isProxy = true
	defer func() { isProxy = old; setProxies(proxyMsg(t, map[string]any{})) }()
	routes := []map[string]string{{"seg": "s1", "url": parent.URL}}
	px := httptest.NewServer(http.HandlerFunc(serveProxy))
	defer px.Close()
	get := func() string {
		res, err := http.Get(px.URL + "/s1/live/u/p/1.ts")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return string(b)
	}
	setProxies(proxyMsg(t, map[string]any{"routes": routes, "exit": "socks5://" + sk.Addr().String()}))
	if got := get(); got != "from parent /live/u/p/1.ts" || hits.Load() == 0 {
		t.Fatalf("through socks5: %q, %d connection(s)", got, hits.Load())
	}
	n := hits.Load()
	setProxies(proxyMsg(t, map[string]any{"routes": routes}))
	proxyTransport.CloseIdleConnections()
	if got := get(); got != "from parent /live/u/p/1.ts" || hits.Load() != n {
		t.Fatalf("exit removed: %q, socks5 still used", got)
	}
	setProxies(proxyMsg(t, map[string]any{"routes": routes, "exit": "ftp://nope"}))
	if got := get(); got != "from parent /live/u/p/1.ts" {
		t.Fatalf("bad exit falls back to straight: %q", got)
	}
}
