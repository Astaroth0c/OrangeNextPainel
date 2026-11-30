package main

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHTTPURL(t *testing.T) {
	edgeHTTP.mu.Lock()
	edgeHTTP.port = 25461
	edgeHTTP.mu.Unlock()
	for host, want := range map[string]string{
		"tv.example.com:25463": "http://tv.example.com:25461/live/u/p/1.ts?x=1",
		"tv.example.com":       "http://tv.example.com:25461/live/u/p/1.ts?x=1",
		"[2001:db8::1]:25463":  "http://[2001:db8::1]:25461/live/u/p/1.ts?x=1",
	} {
		r := httptest.NewRequest("GET", "https://"+host+"/live/u/p/1.ts?x=1", nil)
		r.Host = host
		if got := httpURL(r); got != want {
			t.Fatalf("%s: got %s want %s", host, got, want)
		}
	}
}

func TestSSLOffRedirect(t *testing.T) {
	edgeHTTP.mu.Lock()
	edgeHTTP.port = 25461
	edgeHTTP.mu.Unlock()
	setMu.Lock()
	old := set
	set.SSLOff = []int64{nodeID}
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	h := edge(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	r := httptest.NewRequest("GET", "https://tv.example.com:25463/player_api.php?username=a", nil)
	r.TLS = &tls.ConnectionState{}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusFound || w.Header().Get("Location") != "http://tv.example.com:25461/player_api.php?username=a" {
		t.Fatalf("got %d %q", w.Code, w.Header().Get("Location"))
	}
	setMu.Lock()
	set.SSLOff = nil
	setMu.Unlock()
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code == http.StatusFound {
		t.Fatalf("SSL on: no redirect expected")
	}
}
