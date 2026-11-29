package main

import (
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// clear source errors (401, 403, 404, 410, refused, unknown domain): the viewer sees the offline clip within a second,
// backups are tried first, and the clip ends as soon as the channel plays again

func TestHardErrKinds(t *testing.T) {
	for _, c := range []int{401, 403, 404, 410} {
		if !hardErr(&statusErr{code: c}) || transient(&statusErr{code: c}) {
			t.Fatalf("HTTP %d should be a clear error", c)
		}
	}
	for _, c := range []int{408, 429, 500, 502, 503} {
		if hardErr(&statusErr{code: c}) {
			t.Fatalf("HTTP %d should be retried", c)
		}
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	_, err := http.Get("http://" + addr + "/live.ts")
	if err == nil || !hardErr(shortErr(err)) {
		t.Fatalf("connection refused should be a clear error: %v", err)
	}
	if !hardErr(shortErr(&net.DNSError{Err: "no such host", Name: "x.invalid", IsNotFound: true})) {
		t.Fatal("unknown domain should be a clear error")
	}
	if hardErr(shortErr(errors.New("i/o timeout"))) || hardErr(errors.New("no data (stalled)")) {
		t.Fatal("timeouts must keep the normal retries")
	}
}

func tsSource(t *testing.T) http.HandlerFunc {
	gen := &tsGen{}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp2t")
		fl := w.(http.Flusher)
		for i := 0; i < 100 && r.Context().Err() == nil; i++ {
			if _, err := w.Write(gen.second(250000)); err != nil {
				return
			}
			fl.Flush()
			time.Sleep(100 * time.Millisecond)
		}
	}
}

// viewer endpoint like /live/...ts
func liveEdge(h *Hub) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.viewers.Add(1)
		defer h.viewers.Add(-1)
		w.Header().Set("X-Live", "0")
		if !waitFirst(r, h, nil) {
			w.Header().Set("X-Live", "offline")
			if !serveVideoUntil(w, r, "offline", "ts", h.playable) {
				http.Error(w, "unavailable", 503)
			}
			return
		}
		w.Header().Set("X-Live", "live")
		w.WriteHeader(200)
		pumpTS(w, r, h, nil)
	}))
}

func edgeFirst(t *testing.T, url string) (*http.Response, time.Duration) {
	t0 := time.Now()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 188)
	if _, err := io.ReadFull(resp.Body, b); err != nil || b[0] != 0x47 {
		t.Fatalf("no TS from the edge: %v", err)
	}
	return resp, time.Since(t0)
}

func TestRefusedSourceOfflineFast(t *testing.T) {
	var hits atomic.Int64
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.Error(w, "token expired", 401)
	}))
	defer src.Close()
	h := getHub(990201, Content{Sources: []string{src.URL + "/a.ts"}, Enabled: true})
	defer stopHub(990201, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "offline" || d > time.Second {
		t.Fatalf("got %q after %s, want the offline clip within 1 s", resp.Header.Get("X-Live"), d)
	}
	if st := h.status(); st != "down" {
		t.Fatalf("status %s", st)
	}
	// a second viewer on the dead channel: answered at once too
	resp, d = edgeFirst(t, edge.URL)
	resp.Body.Close()
	if d > time.Second {
		t.Fatalf("second viewer waited %s", d)
	}
	t.Logf("offline clip after %s, %d requests to the source", d, hits.Load())
}

func TestBackupAfterClearError(t *testing.T) {
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }))
	defer bad.Close()
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	refused := "http://" + ln.Addr().String() + "/x.ts"
	ln.Close()
	good := httptest.NewServer(tsSource(t))
	defer good.Close()
	h := getHub(990202, Content{Sources: []string{bad.URL + "/a.ts", refused, good.URL + "/c.ts"}, Enabled: true})
	defer stopHub(990202, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" || d > 1500*time.Millisecond {
		t.Fatalf("got %q after %s, want the third source within 1.5 s", resp.Header.Get("X-Live"), d)
	}
	t.Logf("404 + refused skipped, live from source 3 after %s", d)
}

func TestOfflineClipEndsWhenBack(t *testing.T) {
	var ok atomic.Bool
	live := tsSource(t)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ok.Load() {
			http.Error(w, "forbidden", 403)
			return
		}
		live(w, r)
	}))
	defer src.Close()
	h := getHub(990203, Content{Sources: []string{src.URL + "/a.ts"}, Enabled: true})
	defer stopHub(990203, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, _ := edgeFirst(t, edge.URL)
	if resp.Header.Get("X-Live") != "offline" {
		t.Fatal("expected the offline clip first")
	}
	time.Sleep(1500 * time.Millisecond)
	ok.Store(true)
	t0 := time.Now()
	done := make(chan error, 1)
	go func() { _, err := io.Copy(io.Discard, resp.Body); done <- err }()
	select {
	case <-done:
	case <-time.After(time.Duration(cfg().ReconnDelay)*time.Second + 3*time.Second):
		t.Fatal("the offline clip did not end after the source came back")
	}
	back := time.Since(t0)
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" {
		t.Fatalf("reconnecting viewer got %q", resp.Header.Get("X-Live"))
	}
	t.Logf("clip ended %s after the source came back, live again %s after reconnecting", back.Round(100*time.Millisecond), d.Round(10*time.Millisecond))
}

func TestDeadChannelNewViewerRetriesAtOnce(t *testing.T) {
	var ok atomic.Bool
	live := tsSource(t)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ok.Load() {
			http.Error(w, "gone", 410)
			return
		}
		live(w, r)
	}))
	defer src.Close()
	h := getHub(990204, Content{Sources: []string{src.URL + "/a.ts"}, Enabled: true})
	defer stopHub(990204, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, _ := edgeFirst(t, edge.URL)
	resp.Body.Close()
	time.Sleep(1200 * time.Millisecond)
	ok.Store(true)
	// the next attempt is up to reconnect_delay_s away: a new viewer asks at once
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" || d > 1500*time.Millisecond {
		t.Fatalf("got %q after %s, want live within 1.5 s", resp.Header.Get("X-Live"), d)
	}
	t.Logf("new viewer on a channel that came back: live after %s", d.Round(10*time.Millisecond))
}
