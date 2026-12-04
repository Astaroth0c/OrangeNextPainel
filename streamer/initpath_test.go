package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func initServer(t *testing.T, delay time.Duration, code int, hits *atomic.Int32) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		select {
		case <-time.After(delay):
		case <-r.Context().Done():
			return
		}
		if code != 200 {
			w.WriteHeader(code)
			return
		}
		w.Write(testInit(true, 90000, testSPS))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func initSession(u string) (*dashSession, *dashRep) {
	d := newDashSession(u+"/live.mpd", Content{ID: 31})
	d.ctx = context.Background()
	return d, &dashRep{key: "0/v", kind: "video", base: u + "/init.mp4"}
}

// a segment that cannot wait any more stops waiting for its init; the download goes on and the next segment gets it
// (before: the caller's deadline was kept as the init's error and every segment of the next 3 s was skipped)
func TestInitNotPoisonedByCaller(t *testing.T) {
	var hits atomic.Int32
	srv := initServer(t, 300*time.Millisecond, 200, &hits)
	d, r := initSession(srv.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := d.initTracks(ctx, r); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("impatient caller: %v", err)
	}
	tr, err := d.initTracks(context.Background(), r)
	if err != nil || len(tr) == 0 {
		t.Fatalf("next caller: %v %v", tr, err)
	}
	if hits.Load() != 1 {
		t.Fatalf("init asked %d times, want once", hits.Load())
	}
}

// a slow or broken network never makes an init dead (it is asked again in full); a refusal twice in a row does
func TestInitDeadOnlyWhenRefused(t *testing.T) {
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, _, _ := w.(http.Hijacker).Hijack()
		c.Close()
	}))
	defer broken.Close()
	d, r := initSession(broken.URL)
	for i := 0; i < 3; i++ {
		e := &initEntry{done: make(chan struct{})}
		d.loadInit(e, r, 300*time.Millisecond)
		if e.err == nil || errors.Is(e.err, errDead) || e.fails != 0 {
			t.Fatalf("network failure %d: %v (fails %d)", i, e.err, e.fails)
		}
	}
	var hits atomic.Int32
	srv := initServer(t, 0, 404, &hits)
	d, r = initSession(srv.URL)
	e := &initEntry{done: make(chan struct{})}
	d.loadInit(e, r, time.Second)
	if errors.Is(e.err, errDead) || e.fails != 1 {
		t.Fatalf("first refusal: %v (fails %d)", e.err, e.fails)
	}
	e2 := &initEntry{done: make(chan struct{}), fails: e.fails}
	d.loadInit(e2, r, time.Second)
	if !errors.Is(e2.err, errDead) {
		t.Fatalf("second refusal not dead: %v", e2.err)
	}
}

// the inits of a connection are kept for the next one to the same source (only those downloaded fine)
func TestGoodInitsKept(t *testing.T) {
	var hits atomic.Int32
	srv := initServer(t, 0, 200, &hits)
	d, r := initSession(srv.URL)
	if _, err := d.initTracks(context.Background(), r); err != nil {
		t.Fatal(err)
	}
	bad := &dashRep{key: "0/x", kind: "video", base: srv.URL + "/missing.mp4"}
	d.inits[bad.initKey()] = &initEntry{done: make(chan struct{}), err: errors.New("refused")}
	close(d.inits[bad.initKey()].done)
	g := d.goodInits()
	if len(g) != 1 || g[r.initKey()] == nil {
		t.Fatalf("kept %d inits", len(g))
	}
	d2, _ := initSession(srv.URL)
	for k, v := range g {
		d2.inits[k] = v
	}
	if _, err := d2.initTracks(context.Background(), r); err != nil || hits.Load() != 1 {
		t.Fatalf("after reconnect: %v, init asked %d times", err, hits.Load())
	}
}

// a request broken on its proxy is asked again by another proxy of the group (base URL failover)
func TestRetryByAnotherProxy(t *testing.T) {
	setSwitch(t, true)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("seg")) }))
	defer src.Close()
	var ownHits, altHits atomic.Int32
	own := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ownHits.Add(1)
		c, _, _ := w.(http.Hijacker).Hijack()
		c.Close()
	}))
	defer own.Close()
	alt := fwdProxy(t, 0, &altHits)
	d := groupSession(src.URL, own.URL, alt)
	d.ctx = context.Background()
	e := &segEntry{done: make(chan struct{}), at: time.Now(), urgent: make(chan struct{})}
	e.need.Store(time.Now().Add(time.Hour).UnixNano())
	b, err := d.download(context.Background(), src.URL+"/1.m4s", "", time.Now().Add(10*time.Second), 5*time.Second, e)
	if err != nil || string(b) != "seg" {
		t.Fatalf("%q %v", b, err)
	}
	if ownHits.Load() != 1 || altHits.Load() != 1 {
		t.Fatalf("own proxy asked %d times, other %d (want 1 and 1)", ownHits.Load(), altHits.Load())
	}
}
