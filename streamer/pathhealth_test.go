package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// a forward proxy answering after `delay` (a WARP proxy that is slow or not)
func fwdProxy(t *testing.T, delay time.Duration, hits *atomic.Int32) string {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		select {
		case <-time.After(delay):
		case <-r.Context().Done():
			return
		}
		out, _ := http.NewRequestWithContext(r.Context(), r.Method, r.URL.String(), nil)
		resp, err := http.DefaultTransport.RoundTrip(out)
		if err != nil {
			w.WriteHeader(502)
			return
		}
		defer resp.Body.Close()
		w.WriteHeader(resp.StatusCode)
		io.Copy(w, resp.Body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func groupSession(src, own string, alts ...string) *dashSession {
	d := newDashSession(src+"/live.mpd", Content{ID: 7, DRMKeys: ckKeys, Proxy: own})
	d.alts = func() []string { return alts }
	return d
}

// a path late or broken 3 times in a row is set aside 5 min; a success in between starts the count again
func TestPathExclusion(t *testing.T) {
	s := pathOf("http://exclusion-test:1")
	s.fail()
	s.fail()
	s.ok(time.Second)
	if s.fail() || s.excluded() {
		t.Fatal("set aside although a success came in between")
	}
	s.fail()
	if !s.fail() || !s.excluded() {
		t.Fatal("not set aside after 3 in a row")
	}
	s.mu.Lock()
	s.out = time.Now().Add(-time.Second)
	s.mu.Unlock()
	if s.excluded() {
		t.Fatal("still set aside after its 5 min")
	}
}

// the duplicate of a late segment goes by another proxy of the group; after 3 such segments the slow proxy is set aside
// and the channel's segments go by the others (no restart, no request to the slow one any more)
func TestHedgeByAnotherProxy(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("seg")) }))
	defer src.Close()
	var slowHits, fastHits atomic.Int32
	slow := fwdProxy(t, 3*time.Second, &slowHits)
	fast := fwdProxy(t, 0, &fastHits)
	d := groupSession(src.URL, slow, fast)
	for i := 0; i < 3; i++ {
		t0 := time.Now()
		b, err := d.hedged(context.Background(), src.URL+"/1.m4s", "", 10*time.Second, 50*time.Millisecond, nil)
		if err != nil || string(b) != "seg" || time.Since(t0) > time.Second {
			t.Fatalf("segment %d: %q %v after %v", i, b, err, time.Since(t0))
		}
	}
	if slowHits.Load() != 3 || fastHits.Load() != 3 || !pathOf(slow).excluded() {
		t.Fatalf("slow proxy %d requests, fast %d, set aside %v", slowHits.Load(), fastHits.Load(), pathOf(slow).excluded())
	}
	if p := d.primaryPath(); p != fast {
		t.Fatalf("primary path %q, want the fast proxy", p)
	}
	b, err := d.hedged(context.Background(), src.URL+"/2.m4s", "", 10*time.Second, 50*time.Millisecond, nil)
	if err != nil || string(b) != "seg" || slowHits.Load() != 3 {
		t.Fatalf("set aside proxy still asked: %d (%q %v)", slowHits.Load(), b, err)
	}
	if h := d.st.hedged.Load(); h != 3 {
		t.Fatalf("%d duplicates, want 3 (none once the slow proxy is set aside)", h)
	}
}

// a source that refuses another exit (address-bound links: 403 by another proxy) keeps its own proxy only
func TestAltRefused(t *testing.T) {
	var own, other atomic.Int32
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Via") == "other" {
			w.WriteHeader(403)
			return
		}
		w.Write([]byte("seg"))
	}))
	defer src.Close()
	ownP := fwdProxy(t, 400*time.Millisecond, &own)
	otherSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		other.Add(1)
		out, _ := http.NewRequestWithContext(r.Context(), r.Method, r.URL.String(), nil)
		out.Header.Set("X-Via", "other")
		resp, err := http.DefaultTransport.RoundTrip(out)
		if err != nil {
			w.WriteHeader(502)
			return
		}
		defer resp.Body.Close()
		w.WriteHeader(resp.StatusCode)
	}))
	defer otherSrv.Close()
	d := groupSession(src.URL, ownP, otherSrv.URL)
	b, err := d.hedged(context.Background(), src.URL+"/1.m4s", "", 10*time.Second, 50*time.Millisecond, nil)
	if err != nil || string(b) != "seg" || other.Load() != 1 || !d.altRefused.Load() {
		t.Fatalf("%q %v, other asked %d, refused %v", b, err, other.Load(), d.altRefused.Load())
	}
	if ps := d.pathsOf(); len(ps) != 1 || ps[0] != ownP {
		t.Fatalf("paths after refusal: %v", ps)
	}
	if pathOf(otherSrv.URL).excluded() {
		t.Fatal("a refusal of the source counted against the proxy")
	}
}

// no group: the duplicate goes by the channel's own proxy, as before
func TestHedgeNoGroup(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("seg")) }))
	defer src.Close()
	var hits atomic.Int32
	own := fwdProxy(t, 0, &hits)
	d := newDashSession(src.URL+"/live.mpd", Content{ID: 8, Proxy: own})
	if p := d.hedgePath(d.primaryPath()); p != own {
		t.Fatalf("hedge path %q, want own %q", p, own)
	}
}
