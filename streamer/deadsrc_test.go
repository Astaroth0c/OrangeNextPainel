package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// LB10: 24/7 channels whose provider answers an empty page (or 404) were asked every few seconds for ever, each round
// logged (30 000 alerts a day). Now the empty page is a refusal, a down channel is asked less and less often, and a
// viewer arriving still makes an attempt at once (it plays as soon as a source works again)
func TestDeadSourcesBackOff(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	if !hardErr(errEmpty) || failKind(errEmpty) != "gone" || hardErr(errors.New("source ended")) {
		t.Fatal("an empty page is a refusal (the channel is gone at the provider), not a stream that ended")
	}
	testSettings(t, func(st *Settings) { st.ReconnTries, st.ReconnDelay, st.DownRetry = 3, 1, 0 })
	var hits, hitsB atomic.Int32
	var good atomic.Bool
	ts := tsSource(t)
	empty := func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if good.Load() {
			ts(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=UTF-8") // what the dead provider answers: 200, no body
	}
	a := httptest.NewServer(http.HandlerFunc(empty))
	defer a.Close()
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hitsB.Add(1); http.NotFound(w, r) }))
	defer b.Close()
	h := getHub(990401, Content{Sources: []string{b.URL + "/x/channel.ts", a.URL + "/live/u/p/1.ts"}, Enabled: true, AlwaysOn: true})
	defer stopHub(990401, true)
	time.Sleep(25 * time.Second)
	n, nb := hits.Load(), hitsB.Load()
	h.mu.Lock()
	last, kind := h.lastErr, h.lastKind
	h.mu.Unlock()
	// before: 3 attempts on the empty source, 1 s apart, for ever (26 requests in 25 s); now each refusal moves on at
	// once, every source asked once a round, rounds 2, 4, 8, 16 s apart
	if n > 6 || n < 2 || nb > 6 {
		t.Fatalf("%d requests to the empty source, %d to the 404 one in 25 s, want a few", n, nb)
	}
	if kind != "gone" || last == "" {
		t.Fatalf("an empty page must read as the channel being gone at the provider: %q %q", last, kind)
	}
	t.Logf("%d + %d requests in 25 s; last: %s", n, nb, last)
	good.Store(true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" || d > 5*time.Second {
		t.Fatalf("a viewer arriving must get the channel once its source works again: %q after %s", resp.Header.Get("X-Live"), d)
	}
	t.Logf("viewer playing %s after the source came back", d.Round(10*time.Millisecond))
}

// a dead first source (empty page) with a working backup: the backup plays at once and the channel stays on it (the
// empty page is never taken for the first source being back)
func TestDeadSourceSwitchesToBackup(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	testSettings(t, func(st *Settings) { st.ReconnTries, st.ReconnDelay, st.DownRetry, st.PrimaryCheck = 3, 1, 0, 10 })
	var hitsA atomic.Int32
	a := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitsA.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=UTF-8")
	}))
	defer a.Close()
	bk := httptest.NewServer(http.HandlerFunc(tsSource(t)))
	defer bk.Close()
	h := getHub(990402, Content{Sources: []string{a.URL + "/live/u/p/1.ts", bk.URL + "/backup/2.ts"}, Enabled: true, AlwaysOn: true})
	defer stopHub(990402, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" || d > 5*time.Second {
		t.Fatalf("the backup must play at once: %q after %s", resp.Header.Get("X-Live"), d)
	}
	time.Sleep(25 * time.Second)
	h.mu.Lock()
	idx := h.srcIdx
	h.mu.Unlock()
	if idx != 1 {
		t.Fatalf("the channel left the working backup for the dead first source (source %d)", idx+1)
	}
	t.Logf("backup playing %s after start, still on it 25 s later; dead source asked %d times", d.Round(10*time.Millisecond), hitsA.Load())
}
