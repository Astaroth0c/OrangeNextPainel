package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRelayServerPrefix(t *testing.T) {
	good := testRelayToken(t, 7, "81.2.69.1")
	w := httptest.NewRecorder()
	r2, rw, ok := relayIn(w, httptest.NewRequest("GET", fmt.Sprintf("/np-r/%d/%s/live/u/p/1.m3u8", nodeID, good), nil))
	if !ok || r2.URL.Path != "/live/u/p/1.m3u8" || clientIP(r2) != "81.2.69.1" || viaOf(r2) != -7 {
		t.Fatalf("server-prefixed: ok=%v path=%s", ok, r2.URL.Path)
	}
	// HLS playlist and redirects stay on the relay
	rw.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	rw.WriteHeader(200)
	io.WriteString(rw, "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"/hls/k/key\"\n/hls/abc/1.ts\nrel/2.ts\n")
	rw.(*relayWriter).finish()
	pre := fmt.Sprintf("/np-r/%d/%s", nodeID, good)
	if b := w.Body.String(); !strings.Contains(b, pre+"/hls/abc/1.ts\n") || !strings.Contains(b, `URI="`+pre+`/hls/k/key"`) || !strings.Contains(b, "\nrel/2.ts") {
		t.Fatalf("playlist: %q", b)
	}
	w = httptest.NewRecorder()
	_, rw, _ = relayIn(w, httptest.NewRequest("GET", fmt.Sprintf("/np-r/%d/%s/movie/u/p/1.mp4", nodeID, good), nil))
	http.Redirect(rw, httptest.NewRequest("GET", "/x", nil), "/movie/u/p/2.mp4", 302)
	if l := w.Header().Get("Location"); l != pre+"/movie/u/p/2.mp4" {
		t.Fatalf("location %q", l)
	}
	// another server's number: refused here (only the main passes it on, to a known server)
	w = httptest.NewRecorder()
	if _, _, ok := relayIn(w, httptest.NewRequest("GET", fmt.Sprintf("/np-r/%d/ping", nodeID+50), nil)); ok || w.Code != http.StatusMisdirectedRequest {
		t.Fatalf("wrong server: %d", w.Code)
	}
	w = httptest.NewRecorder()
	relayIn(w, httptest.NewRequest("GET", fmt.Sprintf("/np-r/%d/ping", nodeID), nil))
	if w.Body.String() != fmt.Sprintf("np-relay-ok:%d", nodeID) {
		t.Fatalf("ping %q", w.Body.String())
	}
}

func testRelayToken(t *testing.T, id int64, ip string) string {
	t.Helper()
	return relaySign(fmt.Sprintf("%d|%d|%s", time.Now().Unix()+600, id, ip))
}

// a SOCKS5 server with BIND (like Dante), user/password login
func socksBindServer(t *testing.T, bind bool) string {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				b := make([]byte, 512)
				io.ReadFull(c, b[:2])
				io.ReadFull(c, b[:b[1]])
				c.Write([]byte{5, 2})
				io.ReadFull(c, b[:2])
				io.ReadFull(c, b[:b[1]+1])
				pl := int(b[b[1]])
				io.ReadFull(c, b[:pl])
				c.Write([]byte{1, 0})
				io.ReadFull(c, b[:10])
				if !bind || b[1] != 2 {
					c.Write([]byte{5, 7, 0, 1, 0, 0, 0, 0, 0, 0})
					return
				}
				l2, _ := net.Listen("tcp", "127.0.0.1:0")
				defer l2.Close()
				p := l2.Addr().(*net.TCPAddr).Port
				c.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, byte(p >> 8), byte(p)})
				in, err := l2.Accept()
				if err != nil {
					return
				}
				defer in.Close()
				c.Write([]byte{5, 0, 0, 1, 81, 2, 69, 9, 0x10, 0x00})
				go io.Copy(in, c)
				io.Copy(c, in)
			}(c)
		}
	}()
	return "socks5://u:p@" + ln.Addr().String()
}

func TestSocksBindTest(t *testing.T) {
	if msg, err := socksTest(socksBindServer(t, true)); err != nil || !strings.Contains(msg, "BIND works") {
		t.Fatalf("bind proxy: %v %s", err, msg)
	}
	if _, err := socksTest(socksBindServer(t, false)); err == nil || !strings.Contains(err.Error(), "does not offer BIND") {
		t.Fatalf("no-bind proxy: %v", err)
	}
	if _, err := socksTest("ftp://1.2.3.4:80"); err == nil {
		t.Fatal("ftp address accepted")
	}
}

// HTTPS relay: accepted when its port also gives incoming connections (same login), refused with what a viewer gets otherwise
func TestHTTPProxyRelay(t *testing.T) {
	mixed := strings.Replace(socksBindServer(t, true), "socks5://", "http://", 1)
	if msg, err := socksTest(mixed); err != nil || !strings.Contains(msg, "BIND works") {
		t.Fatalf("mixed proxy: %v %s", err, msg)
	}
	testBindServer()
	host, port, err := bindFor(mixed, "81.2.69.7", 3)
	if err != nil {
		t.Fatal(err)
	}
	if res, err := http.Get(fmt.Sprintf("http://%s:%d/movie/u/p/9.mkv", host, port)); err != nil {
		t.Fatal(err)
	} else if b, _ := io.ReadAll(res.Body); string(b) != "/movie/u/p/9.mkv 81.2.69.7 -3" { // the main's address, not the one the proxy reports
		t.Fatalf("served %q", b)
	}
	only := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Proxy-Authenticate", `Basic realm="proxy"`)
		w.WriteHeader(http.StatusProxyAuthRequired)
	}))
	defer only.Close()
	if _, err := socksTest(strings.Replace(only.URL, "http://", "http://u:p@", 1)); err == nil || !strings.Contains(err.Error(), "407") || !strings.Contains(err.Error(), "only opens outgoing") {
		t.Fatalf("outgoing-only proxy: %v", err)
	}
}

var bindOnce sync.Once

func testBindServer() {
	bindOnce.Do(func() {
		startBindServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, "%s %s %d", r.URL.Path, clientIP(r), viaOf(r))
		}))
	})
}

func TestSocksBindServesViewer(t *testing.T) {
	testBindServer()
	host, port, err := bindFor(socksBindServer(t, true), "81.2.69.9", 12)
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.Get(fmt.Sprintf("http://%s:%d/live/u/p/5.ts", host, port))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	if string(b) != "/live/u/p/5.ts 81.2.69.9 -12" {
		t.Fatalf("served %q", b)
	}
}

// relay forwarding everything to the main (CDN): the main passes /np-r/<server>/... on to that server, path unchanged
func TestRelayMainHub(t *testing.T) {
	lb := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "lb:"+r.URL.Path) }))
	defer lb.Close()
	old := nodeID
	nodeID = 1
	defer func() { nodeID = old; setHubs(nil) }()
	setHubs([]hubDef{{ID: 2, URL: lb.URL}})
	w := httptest.NewRecorder()
	if _, _, ok := relayIn(w, httptest.NewRequest("GET", "/np-r/2/tok/live/u/p/1.ts", nil)); ok || w.Body.String() != "lb:/np-r/2/tok/live/u/p/1.ts" {
		t.Fatalf("hub: %q", w.Body.String())
	}
	w = httptest.NewRecorder()
	if relayIn(w, httptest.NewRequest("GET", "/np-r/3/ping", nil)); w.Code != http.StatusMisdirectedRequest {
		t.Fatalf("unknown server: %d", w.Code)
	}
}
