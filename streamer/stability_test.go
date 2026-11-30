package main

import (
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Source stability: flaky providers (connections cut, 503s, slow answers) must never cut a viewer.
// NP_STAB=1 go test -run '^TestStable' -v   (NP_STAB_SECS)

type viewerReport struct {
	bytes   int64
	maxGap  time.Duration
	breaks  int
	closed  bool
	reason  string
	elapsed time.Duration
}

// watch plays the channel like a TS player for d and reports the longest wait between two reads
func watch(t *testing.T, h *Hub, d time.Duration) viewerReport {
	mux := http.NewServeMux()
	mux.HandleFunc("/ts", func(w http.ResponseWriter, r *http.Request) {
		h.viewers.Add(1)
		defer h.viewers.Add(-1)
		if !waitFirst(r, h, nil) {
			http.Error(w, "unavailable", 503)
			return
		}
		w.WriteHeader(200)
		pumpTS(w, r, h, nil, nil)
	})
	edge := httptest.NewServer(mux)
	defer edge.Close()
	var rep viewerReport
	t0 := time.Now()
	resp, err := http.Get(edge.URL + "/ts")
	if err != nil || resp.StatusCode != 200 {
		rep.closed, rep.reason = true, fmt.Sprint("start: ", err, resp)
		return rep
	}
	defer resp.Body.Close()
	buf := make([]byte, 188*100)
	var pend []byte
	last := int64(-1)
	lastRead := time.Now()
	stop := time.AfterFunc(d, func() { resp.Body.Close() })
	defer stop.Stop()
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if g := time.Since(lastRead); g > rep.maxGap {
				rep.maxGap = g
			}
			lastRead = time.Now()
			rep.bytes += int64(n)
			pend = append(pend, buf[:n]...)
			k := len(pend) / 188 * 188
			b, _ := pktNums(pend[:k], &last)
			rep.breaks += b
			pend = pend[k:]
		}
		if err != nil {
			rep.elapsed = time.Since(t0)
			if rep.elapsed < d-200*time.Millisecond {
				rep.closed, rep.reason = true, err.Error()
			}
			return rep
		}
	}
}

func stabSecs() time.Duration {
	if v, err := strconv.Atoi(getenv("NP_STAB_SECS")); err == nil {
		return time.Duration(v) * time.Second
	}
	return 45 * time.Second
}

func getenv(k string) string { return os.Getenv(k) }

// live TS provider that cuts every connection after a few seconds and sometimes refuses the reconnect
func TestStableTSSourceCuts(t *testing.T) {
	if getenv("NP_STAB") == "" {
		t.Skip("NP_STAB=1 to run")
	}
	const rate = 2000 * 1000 / 8
	gen := &tsGen{}
	var cuts, refused, conns atomic.Int64
	start := time.Now()
	var sent int64 // bytes due since start: every connection continues the same live position
	var pend []byte
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if conns.Add(1)%4 == 0 {
			refused.Add(1)
			http.Error(w, "busy", 503)
			return
		}
		w.Header().Set("Content-Type", "video/mp2t")
		fl := w.(http.Flusher)
		life := time.Duration(3000+rand.Intn(5000)) * time.Millisecond
		t0 := time.Now()
		tick := time.NewTicker(20 * time.Millisecond)
		defer tick.Stop()
		for range tick.C {
			if time.Since(t0) > life {
				cuts.Add(1)
				return
			}
			due := int64(time.Since(start).Seconds()*rate) / 188 * 188
			for int64(len(pend)) < due-sent {
				pend = append(pend, gen.second(rate)...)
			}
			if k := due - sent; k > 0 {
				if _, err := w.Write(pend[:k]); err != nil {
					return
				}
				pend, sent = pend[k:], due
			}
			fl.Flush()
		}
	}))
	defer src.Close()
	h := getHub(990101, Content{Sources: []string{src.URL + "/live.ts"}, AlwaysOn: true, Enabled: true})
	defer stopHub(990101, true)
	d := stabSecs()
	rep := watch(t, h, d)
	t.Logf("TS source: %d connections, %d cut by the provider, %d refused (503); viewer got %.1f MB in %s, longest wait %s, packet jumps %d",
		conns.Load(), cuts.Load(), refused.Load(), float64(rep.bytes)/1e6, rep.elapsed.Round(time.Second), rep.maxGap.Round(time.Millisecond), rep.breaks)
	if rep.closed {
		t.Fatalf("viewer disconnected: %s", rep.reason)
	}
	if rep.maxGap > 6*time.Second {
		t.Fatalf("viewer waited %s", rep.maxGap)
	}
}

// live HLS provider: playlist refreshes fail (503), segments fail once (500) or answer slowly
func TestStableHLSFlaky(t *testing.T) {
	if getenv("NP_STAB") == "" {
		t.Skip("NP_STAB=1 to run")
	}
	const rate = 2000 * 1000 / 8
	const segDur = 2
	probe := &tsGen{}
	probe.second(rate)
	vps := probe.n // video packets per second
	start := time.Now()
	var plFail, segFail, slow, plReq, segReq atomic.Int64
	failedOnce := map[int64]bool{}
	var fmu = make(chan struct{}, 1)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		live := int64(time.Since(start).Seconds()) / segDur
		if strings.HasSuffix(r.URL.Path, ".m3u8") {
			plReq.Add(1)
			if rand.Intn(100) < 30 {
				plFail.Add(1)
				http.Error(w, "overloaded", 503)
				return
			}
			first := max(0, live-5)
			var b strings.Builder
			fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:%d\n#EXT-X-MEDIA-SEQUENCE:%d\n", segDur, first)
			for n := first; n < live; n++ {
				fmt.Fprintf(&b, "#EXTINF:%d.0,\nseg%d.ts\n", segDur, n)
			}
			w.Write([]byte(b.String()))
			return
		}
		segReq.Add(1)
		n, _ := strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/seg"), ".ts"), 10, 64)
		fmu <- struct{}{}
		fail := !failedOnce[n] && rand.Intn(100) < 20
		if fail {
			failedOnce[n] = true
		}
		<-fmu
		if fail {
			segFail.Add(1)
			http.Error(w, "oops", 500)
			return
		}
		if rand.Intn(100) < 15 {
			slow.Add(1)
			time.Sleep(time.Duration(1500+rand.Intn(1500)) * time.Millisecond)
		}
		g := &tsGen{n: n * segDur * vps, pts: n * segDur * 90000}
		var b []byte
		for i := 0; i < segDur; i++ {
			b = append(b, g.second(rate)...)
		}
		w.Header().Set("Content-Type", "video/mp2t")
		w.Write(b)
	}))
	defer src.Close()
	for time.Since(start) < 7*time.Second {
		time.Sleep(100 * time.Millisecond)
	}
	h := getHub(990102, Content{Sources: []string{src.URL + "/live.m3u8"}, AlwaysOn: true, Enabled: true})
	defer stopHub(990102, true)
	d := stabSecs()
	rep := watch(t, h, d)
	t.Logf("HLS source: %d playlist requests (%d failed), %d segment requests (%d failed, %d slow); viewer got %.1f MB in %s, longest wait %s, packet jumps %d",
		plReq.Load(), plFail.Load(), segReq.Load(), segFail.Load(), slow.Load(), float64(rep.bytes)/1e6, rep.elapsed.Round(time.Second), rep.maxGap.Round(time.Millisecond), rep.breaks)
	if rep.closed {
		t.Fatalf("viewer disconnected: %s", rep.reason)
	}
	if rep.breaks > 0 {
		t.Fatalf("%d segments lost", rep.breaks)
	}
	if rep.maxGap > 8*time.Second {
		t.Fatalf("viewer waited %s", rep.maxGap)
	}
}
