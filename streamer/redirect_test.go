package main

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// lbOrigin: a Telus-like CDN. The manifest URL is a load balancer that answers every request with a 302 to one of
// n edge hosts in turn (production: the edge changes on 88 % of refreshes); the edges serve the same live origin
// with relative segment URLs. Optional: a shared pipe of limited capacity (a congested WARP tunnel) and a latency.
type lbOrigin struct {
	o       *cencOrigin
	lb      *httptest.Server
	edges   []*httptest.Server
	turn    atomic.Int64
	lbHits  atomic.Int64
	conns   atomic.Int64 // TCP connections opened to the edges
	segReqs atomic.Int64
	segByte atomic.Int64
	mu      sync.Mutex
	seen    map[string]int // segment path -> requests (every edge)
	pipe    *pipeLimit
	rtt     time.Duration
	mpdEdge atomic.Int64 // the edge that served the last manifest
	down    atomic.Int64 // 1 + the edge that answers 503 to everything (0: none)
}

func newLBOrigin(t testing.TB, kbps, edges int) *lbOrigin {
	l := &lbOrigin{o: newCencOrigin(t, kbps), seen: map[string]int{}, pipe: &pipeLimit{}}
	for i := 0; i < edges; i++ {
		e := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { l.edge(i, w, r) }))
		e.Config.ConnState = func(_ net.Conn, s http.ConnState) {
			if s == http.StateNew {
				l.conns.Add(1)
			}
		}
		e.Start()
		t.Cleanup(e.Close)
		l.edges = append(l.edges, e)
	}
	l.lb = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		l.lbHits.Add(1)
		i := int(l.turn.Add(1)) % len(l.edges)
		if int64(i+1) == l.down.Load() {
			i = (i + 1) % len(l.edges)
		}
		e := l.edges[i]
		http.Redirect(w, r, e.URL+r.URL.RequestURI(), http.StatusFound)
	}))
	t.Cleanup(l.lb.Close)
	return l
}

func (l *lbOrigin) url() string { return l.lb.URL + "/live/manifest.mpd" }

func (l *lbOrigin) edge(i int, w http.ResponseWriter, r *http.Request) {
	if l.rtt > 0 {
		time.Sleep(l.rtt)
	}
	if int64(i+1) == l.down.Load() {
		http.Error(w, "edge down", http.StatusServiceUnavailable)
		return
	}
	if strings.HasSuffix(r.URL.Path, ".mpd") {
		l.mpdEdge.Store(int64(i))
	}
	if strings.HasSuffix(r.URL.Path, ".m4s") {
		l.segReqs.Add(1)
		l.mu.Lock()
		l.seen[r.URL.Path]++
		l.mu.Unlock()
	}
	l.o.serve(&pipeWriter{ResponseWriter: w, p: l.pipe, n: &l.segByte}, r)
}

// redundancy: segment requests / distinct segments asked
func (l *lbOrigin) redundancy() float64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return float64(l.segReqs.Load()) / float64(max(len(l.seen), 1))
}

// pipeLimit: every edge shares one pipe of bytesPerS (0 = unlimited), like the tunnel all of a proxy's channels use
type pipeLimit struct {
	mu        sync.Mutex
	bytesPerS atomic.Int64
	free      time.Time
}

func (p *pipeLimit) take(n int) {
	bps := p.bytesPerS.Load()
	if bps <= 0 {
		return
	}
	p.mu.Lock()
	now := time.Now()
	if p.free.Before(now) {
		p.free = now
	}
	p.free = p.free.Add(time.Duration(float64(n) / float64(bps) * float64(time.Second)))
	until := p.free
	p.mu.Unlock()
	time.Sleep(time.Until(until))
}

type pipeWriter struct {
	http.ResponseWriter
	p *pipeLimit
	n *atomic.Int64
}

func (w *pipeWriter) Write(b []byte) (int, error) {
	done := 0
	for len(b) > 0 {
		k := min(len(b), 32<<10)
		w.p.take(k)
		m, err := w.ResponseWriter.Write(b[:k])
		done += m
		w.n.Add(int64(m))
		if err != nil {
			return done, err
		}
		b = b[k:]
	}
	return done, nil
}

// A/B measurement (not run by default): NP_PERF=1 go test -run TestPerfEdgeRedirect -v -timeout 10m
// normal network, then a tunnel limited to 1.6x the channel's bitrate after the read-ahead filled
func TestPerfEdgeRedirect(t *testing.T) {
	perfOn(t)
	for _, edges := range []int{1, 3} {
		for _, congested := range []bool{false, true} {
			name := fmt.Sprintf("edges=%d congested=%v", edges, congested)
			t.Run(name, func(t *testing.T) { edgeRun(t, edges, congested, false) })
		}
	}
	t.Run("edges=3 edge_down", func(t *testing.T) { edgeRun(t, 3, false, true) })
}

func edgeRun(t *testing.T, edges int, congested, down bool) {
	defer setBH("observe", 60, 10)()
	const kbps = 3000
	l := newLBOrigin(t, kbps, edges)
	l.rtt = 30 * time.Millisecond
	id := 994000 + int64(edges)*10 + map[bool]int64{false: 0, true: 1}[congested] + map[bool]int64{false: 0, true: 5}[down]
	h := getHub(id, Content{ID: id, Sources: []string{l.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey})
	t.Cleanup(func() { stopHub(id, true) })
	ds := waitPlaying(t, h, 60*time.Second)
	time.Sleep(15 * time.Second) // the read-ahead fills
	if congested {
		l.pipe.bytesPerS.Store(int64(kbps * 1000 / 8 * 16 / 10 * 105 / 100)) // 1.6x the media bitrate (+5 % for audio)
	}
	if down {
		l.down.Store(l.mpdEdge.Load() + 1) // the edge the channel uses stops answering
	}
	r0, b0, c0, lb0, sk0 := l.segReqs.Load(), l.segByte.Load(), l.conns.Load(), l.lbHits.Load(), ds.stats()["skipped"].(int64)
	t0 := time.Now()
	minReady, sum, n, risk := 1e9, 0.0, 0, 0
	for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
		rd := h.health().stats()["ready_s"].(float64)
		minReady, sum, n = min(minReady, rd), sum+rd, n+1
		if h.health().get() >= bhWarning {
			risk++
		}
	}
	el := time.Since(t0).Seconds()
	media := float64(kbps) * 1000 / 8 * el // bytes of video the output needed meanwhile (about)
	perfLog(t, "edge_redirect", "edges", edges, "congested", congested, "edge_down", down,
		"seg_requests_per_s", fmt.Sprintf("%.2f", float64(l.segReqs.Load()-r0)/el),
		"redundancy", fmt.Sprintf("%.2f", l.redundancy()),
		"download_vs_bitrate", fmt.Sprintf("%.2f", float64(l.segByte.Load()-b0)/media),
		"new_edge_conns", l.conns.Load()-c0, "lb_redirects", l.lbHits.Load()-lb0,
		"ready_min_s", fmt.Sprintf("%.1f", minReady), "ready_avg_s", fmt.Sprintf("%.1f", sum/float64(n)),
		"at_risk_pct", 100*risk/n, "skipped", ds.stats()["skipped"].(int64)-sk0, "evicted", ds.stats()["evicted"], "cache_MB", ds.cacheBytes.Load()>>20)
	l.pipe.bytesPerS.Store(0)
}

// a load balancer sending each manifest request to another edge: the channel stays on the edge it was sent to (no
// segment downloaded twice); that edge stops answering: back to the load balancer, nothing downloaded again, no skip
func TestDashEdgeRedirectSticky(t *testing.T) {
	defer setBH("observe", 30, 6)()
	l := newLBOrigin(t, 1500, 3)
	const id = 994901
	h := getHub(id, Content{ID: id, Sources: []string{l.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey})
	t.Cleanup(func() { stopHub(id, true) })
	ds := waitPlaying(t, h, 40*time.Second)
	time.Sleep(10 * time.Second)
	lb0 := l.lbHits.Load()
	time.Sleep(12 * time.Second)
	if n := l.lbHits.Load() - lb0; n != 0 {
		t.Fatalf("manifest asked %d times at the load balancer: not kept on its edge", n)
	}
	if r := l.redundancy(); r > 1.05 {
		t.Fatalf("segments downloaded %.2f times each", r)
	}
	l.down.Store(l.mpdEdge.Load() + 1)
	minReady := 1e9
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(250 * time.Millisecond) {
		minReady = min(minReady, h.health().stats()["ready_s"].(float64))
	}
	if l.lbHits.Load() == lb0 {
		t.Fatal("never went back to the load balancer")
	}
	st := ds.stats()
	if r := l.redundancy(); r > 1.05 || st["skipped"].(int64) > 0 || minReady < 6 {
		t.Fatalf("after the edge went down: redundancy %.2f, skipped %v, ready min %.1f s", r, st["skipped"], minReady)
	}
	t.Logf("redundancy %.2f, ready min %.1f s, lb %d, %v", l.redundancy(), minReady, l.lbHits.Load(), st)
}
