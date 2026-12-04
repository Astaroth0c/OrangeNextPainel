package main

import (
	"context"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"runtime"
	"sort"
	"strconv"
	"sync"
	"testing"
	"time"
)

// Measurements (not run by default): NP_PERF=1 go test -run TestPerf -v -timeout 30m
// Each prints one "PERF" line per metric, compared before/after the Phase 2 changes.

func perfOn(t *testing.T) {
	if os.Getenv("NP_PERF") == "" {
		t.Skip("NP_PERF not set")
	}
}

func perfLog(t *testing.T, name string, kv ...any) {
	s := "PERF " + name
	for i := 0; i+1 < len(kv); i += 2 {
		s += fmt.Sprintf(" %v=%v", kv[i], kv[i+1])
	}
	t.Log(s)
}

func perfChannel(t *testing.T, o *cencOrigin, id int64) *Hub {
	h := getHub(id, Content{ID: id, Sources: []string{o.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey})
	t.Cleanup(func() { stopHub(id, true) })
	return h
}

// waitPlaying: the channel's TS output is flowing
func waitPlaying(t *testing.T, h *Hub, within time.Duration) *dashSession {
	t.Helper()
	end := time.Now().Add(within)
	for time.Now().Before(end) {
		if ds := h.dash.Load(); ds != nil && h.dashPos.Load() > 0 {
			return ds
		}
		time.Sleep(100 * time.Millisecond)
	}
	h.mu.Lock()
	e := h.lastErr
	h.mu.Unlock()
	t.Fatalf("channel %d not playing after %s (%s)", h.id, within, e)
	return nil
}

func heapLive() uint64 {
	runtime.GC()
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapAlloc
}

func allocated() uint64 {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.TotalAlloc
}

// 64 HLS viewers ask the newest segment of each rendition at the same moment
func TestPerfRenditionFanout(t *testing.T) {
	perfOn(t)
	o := newCencOrigin(t, 3000)
	h := perfChannel(t, o, 991001)
	ds := waitPlaying(t, h, 40*time.Second)
	const viewers, rounds = 64, 6
	var lat []time.Duration
	conv0, dec0, hit0, alloc0 := wConversions.Load(), wDecrypts.Load(), wRendHits.Load(), allocated()
	pieces, errs := 0, 0
	last := map[string]int64{}
	for r := 0; r < rounds; r++ {
		for _, sl := range ds.hlsSlots() {
			// the newest piece HLS players can get (what serveDashMedia lists last), not asked before
			var pc piece
			for {
				l := ds.line(sl)
				lim := h.dashPos.Load()
				i := sort.Search(len(l), func(i int) bool { return l[i].end > lim+90 }) - 1
				if i >= 0 && l[i].start > last[sl.key()] {
					pc = l[i]
					break
				}
				time.Sleep(50 * time.Millisecond)
			}
			last[sl.key()] = pc.start
			pieces++
			var wg sync.WaitGroup
			var mu sync.Mutex
			gate := make(chan struct{})
			for v := 0; v < viewers; v++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-gate
					t0 := time.Now()
					req := httptest.NewRequest("GET", "/hlsd/x", nil)
					_, err := ds.rendition(req, pc)
					mu.Lock()
					lat = append(lat, time.Since(t0))
					if err != nil {
						errs++
					}
					mu.Unlock()
				}()
			}
			close(gate)
			wg.Wait()
		}
	}
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	perfLog(t, "rendition_fanout", "viewers", viewers, "pieces", pieces, "errors", errs,
		"conversions_per_piece", fmt.Sprintf("%.2f", float64(wConversions.Load()-conv0)/float64(pieces)),
		"decrypts_per_piece", fmt.Sprintf("%.2f", float64(wDecrypts.Load()-dec0)/float64(pieces)),
		"cache_hits", wRendHits.Load()-hit0,
		"alloc_MB_per_piece", fmt.Sprintf("%.1f", float64(allocated()-alloc0)/float64(pieces)/(1<<20)),
		"p50_ms", lat[len(lat)/2].Milliseconds(), "max_ms", lat[len(lat)-1].Milliseconds())
}

// K channels playing for a while: RAM per channel (logical accounting and Go heap)
func TestPerfChannelMemory(t *testing.T) {
	perfOn(t)
	k, _ := strconv.Atoi(os.Getenv("NP_PERF_CHANNELS"))
	k = max(k, 6)
	run, _ := time.ParseDuration(os.Getenv("NP_PERF_RUN"))
	run = max(run, 75*time.Second)
	base := heapLive()
	o := newCencOrigin(t, 3000)
	var hs []*Hub
	for i := 0; i < k; i++ {
		hs = append(hs, perfChannel(t, o, 991100+int64(i)))
	}
	for _, h := range hs {
		waitPlaying(t, h, 60*time.Second)
	}
	// half the channels have an HLS viewer polling the newest video segment
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for i, h := range hs {
		if i%2 == 1 {
			go hlsPoller(ctx, h)
		}
	}
	time.Sleep(run)
	var ring, hls, cache, rend int64
	for _, h := range hs {
		st := h.stats(0)
		m := st["mem"].(map[string]int64)
		ring, hls, cache, rend = ring+m["ring"], hls+m["hls"], cache+m["dash_cache"], rend+m["rend"]
	}
	live := heapLive()
	mb := func(v int64) string { return fmt.Sprintf("%.1f", float64(v)/float64(k)/(1<<20)) }
	perfLog(t, "channel_memory", "channels", k, "run_s", int(run.Seconds()), "ring_MB", mb(ring), "hls_MB", mb(hls), "dash_cache_MB", mb(cache), "rend_MB", mb(rend),
		"logical_MB", mb(ring+hls+cache+rend), "heap_live_MB_per_channel", fmt.Sprintf("%.1f", float64(live-base)/float64(k)/(1<<20)),
		"goroutines", runtime.NumGoroutine())
}

func hlsPoller(ctx context.Context, h *Hub) {
	var last int64
	for ctx.Err() == nil {
		ds := h.dash.Load()
		if ds == nil {
			time.Sleep(time.Second)
			continue
		}
		sl := ds.hlsSlots()[0]
		serveDashMedia(httptest.NewRecorder(), h, sl, ds) // the player reads the playlist, then its newest segment
		l := ds.line(sl)
		lim := h.dashPos.Load()
		i := sort.Search(len(l), func(i int) bool { return l[i].end > lim+90 }) - 1
		if i >= 0 && l[i].start > last {
			last = l[i].start
			ds.rendition(httptest.NewRequest("GET", "/x", nil).WithContext(ctx), l[i])
		}
		time.Sleep(500 * time.Millisecond)
	}
}

// N TS viewers reading one channel like pumpTS (into io.Discard): engine RAM per viewer and goroutines
func TestPerfTSViewers(t *testing.T) {
	perfOn(t)
	n, _ := strconv.Atoi(os.Getenv("NP_PERF_VIEWERS"))
	n = max(n, 1000)
	o := newCencOrigin(t, 3000)
	h := perfChannel(t, o, 991200)
	waitPlaying(t, h, 40*time.Second)
	time.Sleep(3 * time.Second)
	base, g0 := heapLive(), runtime.NumGoroutine()
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	var bytes, jumps sync.Map
	for v := 0; v < n; v++ {
		wg.Add(1)
		go func(v int) {
			defer wg.Done()
			h.viewers.Add(1)
			defer h.leave()
			buf := getBuf(188 * 700)
			defer putBuf(buf)
			off := h.startOffset(cfg().Prebuffer)
			var got int64
			for ctx.Err() == nil {
				k, next, wait, stopped := h.read(off, buf)
				if stopped {
					return
				}
				if k == 0 {
					select {
					case <-wait:
					case <-ctx.Done():
					}
					continue
				}
				if next-int64(k) != off {
					jumps.Store(v, true)
				}
				io.Discard.Write(buf[:k])
				got += int64(k)
				off = next
			}
			bytes.Store(v, got)
		}(v)
	}
	time.Sleep(15 * time.Second)
	live, g1 := heapLive(), runtime.NumGoroutine()
	cancel()
	wg.Wait()
	var total int64
	bytes.Range(func(_, v any) bool { total += v.(int64); return true })
	nj := 0
	jumps.Range(func(_, _ any) bool { nj++; return true })
	perfLog(t, "ts_viewers", "viewers", n, "heap_KB_per_viewer", fmt.Sprintf("%.1f", float64(live-base)/float64(n)/1024),
		"goroutines_per_viewer", fmt.Sprintf("%.2f", float64(g1-g0)/float64(n)), "MB_delivered", total>>20, "viewers_resynced", nj)
}

// latency: how far behind the source's live edge the TS output runs, and where a new viewer starts
func TestPerfLatency(t *testing.T) {
	perfOn(t)
	o := newCencOrigin(t, 3000)
	h := perfChannel(t, o, 991300)
	waitPlaying(t, h, 40*time.Second)
	time.Sleep(20 * time.Second)
	edge := float64(o.edge()) * cencSegS // media time of the live edge (s)
	head := float64(h.dashPos.Load()) / 90000
	view := head - float64(cfg().Prebuffer)
	perfLog(t, "latency", "profile", latencyName(), "edge_to_head_s", fmt.Sprintf("%.1f", edge-head), "edge_to_viewer_start_s", fmt.Sprintf("%.1f", edge-view))
}

func latencyName() string { return fmt.Sprintf("delay%d_prebuf%d", cfg().DashDelay, cfg().Prebuffer) }

// each latency profile on a jittery source (every 5th segment 2.5 s late, longer than a segment): startup, end-to-end
// latency, media ready ahead (min / avg), segments skipped
func TestPerfProfiles(t *testing.T) {
	perfOn(t)
	run, _ := time.ParseDuration(os.Getenv("NP_PERF_RUN"))
	run = max(run, 40*time.Second)
	for i, name := range []string{"custom", "stability", "balanced", "low"} {
		setMu.Lock()
		old := set
		set.LatencyProfile, set.BufferHealth = name, os.Getenv("NP_PERF_BH")
		applyProfile(&set)
		setMu.Unlock()
		o := newCencOrigin(t, 3000)
		lateMs, _ := strconv.Atoi(os.Getenv("NP_PERF_LATE_MS"))
		every, _ := strconv.Atoi(os.Getenv("NP_PERF_LATE_EVERY"))
		lateMs, every = max(lateMs, 2500), max(every, 1)
		if os.Getenv("NP_PERF_LATE_EVERY") == "" {
			every = 5
		}
		o.setHooks(func(rep string, n int64) time.Duration {
			if n%int64(every) == 0 {
				return time.Duration(lateMs) * time.Millisecond
			}
			return 0
		}, nil)
		t0 := time.Now()
		h := perfChannel(t, o, 991400+int64(i))
		ds := waitPlaying(t, h, 60*time.Second)
		startup := time.Since(t0)
		time.Sleep(10 * time.Second) // the read-ahead fills: steady state from here
		minReady, sum, n, risk := 1e9, 0.0, 0, 0
		end := time.Now().Add(run)
		for time.Now().Before(end) {
			r := h.health().stats()["ready_s"].(float64)
			minReady, sum, n = min(minReady, r), sum+r, n+1
			if h.health().get() >= bhWarning {
				risk++
			}
			time.Sleep(500 * time.Millisecond)
		}
		edge := float64(o.edge()) * cencSegS
		head := float64(h.dashPos.Load()) / 90000
		perfLog(t, "profile", "name", name, "startup_s", fmt.Sprintf("%.1f", startup.Seconds()), "edge_to_head_s", fmt.Sprintf("%.1f", edge-head),
			"edge_to_viewer_start_s", fmt.Sprintf("%.1f", edge-head+float64(cfg().Prebuffer)), "ready_min_s", fmt.Sprintf("%.1f", minReady),
			"ready_avg_s", fmt.Sprintf("%.1f", sum/float64(n)), "at_risk_pct", 100*risk/n, "skipped", ds.stats()["skipped"], "hedged", ds.stats()["hedged"],
			"state", h.health().get(), "cache_MB", ds.cacheBytes.Load()>>20)
		stopHub(h.id, true)
		setMu.Lock()
		set = old
		setMu.Unlock()
	}
}
