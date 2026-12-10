package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// GitHub #11: the parent plays an HLS source with 8 s segments (its data comes 8 s apart); the child pulling it keeps
// it without a stall while the parent plays it (null packets in the gaps, dropped by the child), and stalls once the
// parent lost its source too
func TestRelayLongSegments(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	testSettings(t, func(s *Settings) { s.StallTimeout, s.ReconnDelay, s.ReconnTries, s.Prebuffer = 4, 1, 3, 1 })
	const segDur, rate = 8, 40000
	probe := &tsGen{}
	probe.second(rate)
	vps := probe.n
	start := time.Now().Add(-3 * segDur * time.Second)
	var down atomic.Bool
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down.Load() {
			http.NotFound(w, r)
			return
		}
		live := int64(time.Since(start).Seconds()) / segDur
		if strings.HasSuffix(r.URL.Path, ".m3u8") {
			var b strings.Builder
			fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:%d\n#EXT-X-MEDIA-SEQUENCE:%d\n", segDur, live-3)
			for n := live - 3; n < live; n++ {
				fmt.Fprintf(&b, "#EXTINF:%d.0,\nseg%d.ts\n", segDur, n)
			}
			w.Write([]byte(b.String()))
			return
		}
		n, _ := strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/seg"), ".ts"), 10, 64)
		g := &tsGen{n: n * segDur * vps, pts: n * segDur * 90000}
		var b []byte
		for i := 0; i < segDur; i++ {
			b = append(b, g.second(rate)...)
		}
		w.Header().Set("Content-Type", "video/mp2t")
		w.Write(b)
	}))
	defer src.Close()
	parent := getHub(990430, Content{ID: 990430, Sources: []string{src.URL + "/live.m3u8"}, Enabled: true, AlwaysOn: true})
	defer stopHub(990430, true)
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("watch") != "" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		relayOut(w, r, parent)
	}))
	defer relay.Close()
	child := getHub(990431, Content{ID: 990431, Relay: relay.URL + "/relay/990430/2/tok.ts", Enabled: true, AlwaysOn: true})
	defer stopHub(990431, true)
	edge := liveEdge(child)
	defer edge.Close()
	resp, _ := edgeFirst(t, edge.URL)
	defer resp.Body.Close()
	var nulls, pkts atomic.Int64
	go func() {
		b := make([]byte, 188)
		for {
			if _, err := io.ReadFull(resp.Body, b); err != nil {
				return
			}
			pkts.Add(1)
			if b[1]&0x1F == 0x1F && b[2] == 0xFF {
				nulls.Add(1)
			}
		}
	}()
	f0 := child.fails.Load()
	seen := map[string]bool{}
	for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		child.mu.Lock()
		if child.lastErr != "" && !seen[child.lastErr] {
			seen[child.lastErr] = true
			t.Logf("%s child: %s (parent %s, last data %ds ago)", time.Now().Format("15:04:05.0"), child.lastErr, parent.status(), time.Now().Unix()-parent.lastData.Load())
		}
		child.mu.Unlock()
		if st := child.status(); st != "online" {
			t.Fatalf("the child went %s between two 8 s segments of the parent", st)
		}
	}
	if f := child.fails.Load() - f0; f != 0 {
		child.mu.Lock()
		e := child.lastErr
		child.mu.Unlock()
		t.Fatalf("the child reconnected %d time(s) to a parent that plays (%s)", f, e)
	}
	if s := child.hlsTarget.Load(); s != segDur {
		t.Fatalf("the child was not told how far apart the parent's data comes: %d", s)
	}
	if nulls.Load() != 0 || pkts.Load() < 1000 {
		t.Fatalf("the child's viewer got %d packets, %d null ones", pkts.Load(), nulls.Load())
	}
	t.Logf("40 s, parent segments %d s apart: child online, no reconnect, viewer got %d packets (no null ones)", segDur, pkts.Load())
	// the parent loses its source: the child stalls (its stall time once the parent no longer has the channel)
	down.Store(true)
	t0 := time.Now()
	for child.fails.Load() == f0 && time.Since(t0) < 60*time.Second {
		time.Sleep(200 * time.Millisecond)
	}
	if child.fails.Load() == f0 {
		t.Fatal("the parent lost its source a minute ago: the child still waits")
	}
	t.Logf("parent source down: the child gave up after %s", time.Since(t0).Round(time.Second))
}
