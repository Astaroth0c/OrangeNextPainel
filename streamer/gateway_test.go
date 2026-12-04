package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func signGw(t *testing.T, priv ed25519.PrivateKey, payload string) string {
	t.Helper()
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(payload)))
}

func TestGatewayTokenAndRoute(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	setGatewayKey(base64.RawURLEncoding.EncodeToString(pub))
	defer gwPub.Store(nil)
	exp := time.Now().Unix() + 600
	good := signGw(t, priv, fmt.Sprintf("v1|%d|7|42|%d", nodeID, exp))
	if g, ok := gatewayToken(good, time.Now()); !ok || g.lb != 7 || g.line != 42 {
		t.Fatalf("good token refused: %+v", g)
	}
	_, other, _ := ed25519.GenerateKey(nil)
	for name, tok := range map[string]string{
		"other gateway": signGw(t, priv, fmt.Sprintf("v1|%d|7|42|%d", nodeID+9, exp)),
		"expired":       signGw(t, priv, fmt.Sprintf("v1|%d|7|42|%d", nodeID, time.Now().Unix()-1)),
		"forged":        signGw(t, other, fmt.Sprintf("v1|%d|7|42|%d", nodeID, exp)),
		"changed":       base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf("v1|%d|8|42|%d", nodeID, exp))) + good[strings.Index(good, "."):],
	} {
		if _, ok := gatewayToken(tok, time.Now()); ok {
			t.Fatalf("%s token accepted", name)
		}
	}
	// the load balancer behind: HLS playlist, DASH manifest, redirect to another server of the cluster
	lb := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, ".m3u8"):
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			io.WriteString(w, "#EXTM3U\n/hls/s/1.ts\n")
		case strings.HasSuffix(r.URL.Path, ".mpd"):
			w.Header().Set("Content-Type", "application/dash+xml")
			io.WriteString(w, `<MPD><BaseURL>/dash/s/</BaseURL><SegmentTemplate media="/dash/s/$Number$.m4s"/></MPD>`)
		case strings.HasSuffix(r.URL.Path, ".mp4"):
			http.Redirect(w, r, "http://203.0.113.9:8080/movie/u/p/2.mp4", http.StatusFound)
		default:
			io.WriteString(w, "ts "+r.URL.Path+" "+r.Header.Get("X-Np-Viewer"))
		}
	}))
	defer lb.Close()
	up, _ := newUpstream("seg7", lb.URL, proxyTransport)
	up2, _ := newUpstream("seg9", "http://203.0.113.9:8080", proxyTransport)
	proxyMu.Lock()
	routes = map[string]*upstream{"seg7": up, "seg9": up2}
	routesByLB = map[int64]*upstream{7: up}
	proxyMu.Unlock()
	defer func() {
		proxyMu.Lock()
		routes, routesByLB = map[string]*upstream{}, map[int64]*upstream{}
		proxyMu.Unlock()
	}()
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		serveProxy(w, httptest.NewRequest("GET", path, nil))
		return w
	}
	pre := "/t/" + good
	if w := get(pre + "/live/u/p/1.ts"); !strings.HasPrefix(w.Body.String(), "ts /live/u/p/1.ts 192.0.2.1") {
		t.Fatalf("ts: %d %q", w.Code, w.Body.String())
	}
	if w := get(pre + "/live/u/p/1.m3u8"); !strings.Contains(w.Body.String(), pre+"/hls/s/1.ts") {
		t.Fatalf("playlist: %q", w.Body.String())
	}
	if w := get(pre + "/live/u/p/1.mpd"); !strings.Contains(w.Body.String(), "<BaseURL>"+pre+"/dash/s/") || !strings.Contains(w.Body.String(), `media="`+pre+`/dash/s/`) {
		t.Fatalf("mpd: %q", w.Body.String())
	}
	if w := get(pre + "/movie/u/p/1.mp4"); w.Header().Get("Location") != "/seg9/movie/u/p/2.mp4" {
		t.Fatalf("other server leaked: %q", w.Header().Get("Location"))
	}
	if w := get("/t/bad.token/live/u/p/1.ts"); w.Code != http.StatusForbidden {
		t.Fatalf("bad token: %d", w.Code)
	}
}

func TestGatewayNeedsItsCertificate(t *testing.T) {
	proxyMu.Lock()
	old := proxyByIP
	proxyByIP = map[string]proxyNode{"192.0.2.1": {ID: 5, Parents: []int64{nodeID}, FP: strings.Repeat("a", 64)}}
	proxyMu.Unlock()
	defer func() { proxyMu.Lock(); proxyByIP = old; proxyMu.Unlock() }()
	r := httptest.NewRequest("GET", "/live/u/p/1.ts", nil)
	r.Header.Set("X-Np-Viewer", "81.2.69.1")
	if gatewayOf(r) != 0 || clientIP(r) != "192.0.2.1" {
		t.Fatal("plain request trusted from a gateway that has a certificate")
	}
	proxyMu.Lock()
	proxyByIP = map[string]proxyNode{"192.0.2.1": {ID: 5, Parents: []int64{nodeID}}}
	proxyMu.Unlock()
	if gatewayOf(r) != 5 || clientIP(r) != "81.2.69.1" {
		t.Fatal("gateway without certificate (older install) not trusted by its IP")
	}
}
