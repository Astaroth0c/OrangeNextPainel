package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// Load test: one live channel, thousands of simulated players in a separate process (the CPU measured here is the
// engine's only). NP_LOAD=1 go test -run '^TestLoad$' -v   (NP_LOAD_TS, NP_LOAD_HLS, NP_LOAD_STUCK, NP_LOAD_SECS, NP_LOAD_KBPS)

func envN(k string, d int) int {
	if v, err := strconv.Atoi(os.Getenv(k)); err == nil {
		return v
	}
	return d
}

type loadResult struct {
	TS, HLS, Stuck                  int
	TSBytes, HLSBytes               int64
	MinKbps, AvgKbps                float64
	Breaks, Bad, Errors             int64
	HLSSegs, HLSBad                 int64
	StartMs50, StartMs95, StartMsMx int64
}

func segBytes(h *Hub, seq int64) ([]byte, func()) {
	sb := h.seg.get(seq)
	if sb == nil {
		return nil, nil
	}
	return sb.b, sb.unref
}

func TestLoad(t *testing.T) {
	if os.Getenv("NP_LOAD") == "" {
		t.Skip("NP_LOAD=1 to run")
	}
	kbps := envN("NP_LOAD_KBPS", 4000)
	secs := envN("NP_LOAD_SECS", 60)
	liveIdle = 5 * time.Second
	// source: live TS paced in 1316-byte writes like most providers
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp2t")
		g := &tsGen{}
		fl := w.(http.Flusher)
		tick := time.NewTicker(10 * time.Millisecond)
		defer tick.Stop()
		start := time.Now()
		var pend []byte
		var sent int
		for range tick.C {
			due := int(time.Since(start).Seconds()*float64(kbps)*1000/8) / 1316 * 1316
			for len(pend) < due-sent {
				pend = append(pend, g.second(kbps*1000/8)...)
			}
			for ; sent+1316 <= due; sent += 1316 {
				if _, err := w.Write(pend[:1316]); err != nil {
					return
				}
				pend = pend[1316:]
			}
			fl.Flush()
		}
	}))
	defer src.Close()
	h := getHub(990001, Content{Sources: []string{src.URL + "/live.ts"}, AlwaysOn: true, Enabled: true})
	defer stopHub(990001, true)
	var active, stuckActive atomic.Int64
	mux := http.NewServeMux()
	mux.HandleFunc("/ts", func(w http.ResponseWriter, r *http.Request) {
		active.Add(1)
		defer active.Add(-1)
		if r.URL.Query().Get("stuck") != "" {
			stuckActive.Add(1)
			defer stuckActive.Add(-1)
		}
		h.viewers.Add(1)
		defer h.viewers.Add(-1)
		w.Header().Set("Content-Type", "video/mp2t")
		if !waitFirst(r, h, nil) {
			http.Error(w, "unavailable", 503)
			return
		}
		w.WriteHeader(200)
		pumpTS(w, r, h, nil, nil)
	})
	mux.HandleFunc("/pl", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(h.seg.playlist("/seg/"))) })
	mux.HandleFunc("/seg/", func(w http.ResponseWriter, r *http.Request) {
		seq, _ := strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/seg/"), ".ts"), 10, 64)
		b, release := segBytes(h, seq)
		if b == nil {
			http.NotFound(w, r)
			return
		}
		defer release()
		w.Header().Set("Content-Length", strconv.Itoa(len(b)))
		out(w, liveIdle, nil).Write(b)
	})
	edge := httptest.NewUnstartedServer(mux)
	edge.Config.IdleTimeout = 120 * time.Second
	edge.Start()
	defer edge.Close()
	for h.seg.count() < 3 {
		time.Sleep(200 * time.Millisecond)
	}
	runtime.GC()
	var ms0 runtime.MemStats
	runtime.ReadMemStats(&ms0)
	reused0 := segReused.Load()
	cmd := exec.Command(os.Args[0], "-test.run", "^TestLoadClients$", "-test.v")
	cmd.Env = append(os.Environ(), "NP_LOAD_URL="+edge.URL)
	var stdout strings.Builder
	cmd.Stdout = &stdout
	cmd.Stderr = os.Stderr
	var ru0, ru1 syscall.Rusage
	syscall.Getrusage(syscall.RUSAGE_SELF, &ru0)
	t0 := time.Now()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var peakG int
	var peakHeap, peakSys uint64
	var maxStuck int64
	stopS := make(chan struct{})
	var swg sync.WaitGroup
	swg.Add(1)
	go func() {
		defer swg.Done()
		for {
			select {
			case <-stopS:
				return
			case <-time.After(2 * time.Second):
			}
			var ms runtime.MemStats
			runtime.ReadMemStats(&ms)
			peakG = max(peakG, runtime.NumGoroutine())
			peakHeap = max(peakHeap, ms.HeapInuse)
			peakSys = max(peakSys, ms.Sys)
			maxStuck = max(maxStuck, stuckActive.Load())
		}
	}()
	err := cmd.Wait()
	wall := time.Since(t0)
	syscall.Getrusage(syscall.RUSAGE_SELF, &ru1)
	close(stopS)
	swg.Wait()
	var ms1 runtime.MemStats
	runtime.ReadMemStats(&ms1)
	if err != nil {
		t.Fatalf("clients: %v\n%s", err, stdout.String())
	}
	var res loadResult
	for _, l := range strings.Split(stdout.String(), "\n") {
		if j, ok := strings.CutPrefix(strings.TrimSpace(l), "RESULT "); ok {
			json.Unmarshal([]byte(j), &res)
		}
	}
	cpu := time.Duration(ru1.Utime.Nano() - ru0.Utime.Nano() + ru1.Stime.Nano() - ru0.Stime.Nano())
	total := float64(res.TSBytes+res.HLSBytes) * 8 / wall.Seconds() / 1e9
	time.Sleep(liveIdle + 2*time.Second)
	t.Logf("channel %d kb/s, %d s: %d TS players + %d HLS players + %d stuck players (never read)", kbps, secs, res.TS, res.HLS, res.Stuck)
	t.Logf("delivered %.2f Gb/s; TS per player min %.0f / avg %.0f kb/s; start p50 %d ms, p95 %d ms, max %d ms", total, res.MinKbps, res.AvgKbps, res.StartMs50, res.StartMs95, res.StartMsMx)
	t.Logf("TS packet breaks %d, damaged %d, errors %d; HLS segments %d, damaged %d", res.Breaks, res.Bad, res.Errors, res.HLSSegs, res.HLSBad)
	t.Logf("engine CPU %.2f cores (%.3f ms per player per second); goroutines peak %d; heap in use peak %d MB; Go memory peak %d MB",
		cpu.Seconds()/wall.Seconds(), cpu.Seconds()*1000/wall.Seconds()/float64(max(1, res.TS+res.HLS)), peakG, peakHeap>>20, peakSys>>20)
	t.Logf("allocated %d MB in %d GCs; segment buffers reused %d; stuck players peak %d, still served after the limit %d; handlers left %d",
		(ms1.TotalAlloc-ms0.TotalAlloc)>>20, ms1.NumGC-ms0.NumGC, segReused.Load()-reused0, maxStuck, stuckActive.Load(), active.Load())
	if res.Bad > 0 || res.HLSBad > 0 || stuckActive.Load() > 0 {
		t.Fatal("damaged data or stuck players not dropped")
	}
}

// the simulated players (child process)
func TestLoadClients(t *testing.T) {
	base := os.Getenv("NP_LOAD_URL")
	if base == "" {
		t.Skip("started by TestLoad")
	}
	nTS, nHLS, nStuck := envN("NP_LOAD_TS", 2000), envN("NP_LOAD_HLS", 300), envN("NP_LOAD_STUCK", 100)
	until := time.Now().Add(time.Duration(envN("NP_LOAD_SECS", 60)) * time.Second)
	// this container has ~1000 local ports per source address: spread players over 127.0.0.2-17
	var cls [16]*http.Client
	var dialers [16]*net.Dialer
	for i := range cls {
		dialers[i] = &net.Dialer{LocalAddr: &net.TCPAddr{IP: net.IPv4(127, 0, 0, byte(i+2))}}
		cls[i] = &http.Client{Transport: &http.Transport{DialContext: dialers[i].DialContext, MaxIdleConnsPerHost: 4096, DisableCompression: true}}
	}
	var wg sync.WaitGroup
	var tsBytes, hlsBytes, breaks, bad, errs, hlsSegs, hlsBad atomic.Int64
	rates := make([]float64, nTS)
	starts := make([]int64, nTS)
	for i := 0; i < nTS; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			time.Sleep(time.Duration(i%500) * 4 * time.Millisecond) // players arrive over ~2 s
			t0 := time.Now()
			resp, err := cls[i%16].Get(base + "/ts")
			if err != nil {
				if errs.Add(1) < 3 {
					fmt.Fprintln(os.Stderr, "ts get:", err)
				}
				return
			}
			defer resp.Body.Close()
			br := bufio.NewReaderSize(resp.Body, 64<<10)
			buf := make([]byte, 188*350)
			last := int64(-1)
			var got int64
			var first time.Time
			for time.Now().Before(until) {
				n, err := io.ReadFull(br, buf)
				if n > 0 && first.IsZero() {
					first = time.Now()
					starts[i] = time.Since(t0).Milliseconds()
				}
				got += int64(n)
				if n == len(buf) {
					b, x := pktNums(buf, &last)
					breaks.Add(int64(b))
					if x {
						bad.Add(1)
					}
				}
				if err != nil {
					if errs.Add(1) < 3 {
						fmt.Fprintln(os.Stderr, "ts read:", err)
					}
					break
				}
			}
			tsBytes.Add(got)
			if !first.IsZero() {
				rates[i] = float64(got) * 8 / time.Since(first).Seconds() / 1000
			}
		}(i)
	}
	for i := 0; i < nHLS; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			time.Sleep(time.Duration(i%300) * 7 * time.Millisecond)
			seen := map[string]bool{}
			for time.Now().Before(until) {
				resp, err := cls[i%16].Get(base + "/pl")
				if err != nil {
					if errs.Add(1) < 3 {
						fmt.Fprintln(os.Stderr, "playlist:", err)
					}
					time.Sleep(time.Second)
					continue
				}
				pl, _ := io.ReadAll(resp.Body)
				resp.Body.Close()
				var segs []string
				for _, l := range strings.Split(string(pl), "\n") {
					if strings.HasPrefix(l, "/seg/") && !seen[l] {
						segs = append(segs, l)
					}
				}
				if len(seen) == 0 && len(segs) > 3 {
					segs = segs[len(segs)-3:]
				}
				for _, u := range segs {
					seen[u] = true
					resp, err := cls[i%16].Get(base + u)
					if err != nil {
						if errs.Add(1) < 3 {
							fmt.Fprintln(os.Stderr, "segment:", err)
						}
						continue
					}
					b, _ := io.ReadAll(resp.Body)
					resp.Body.Close()
					if resp.StatusCode != 200 {
						continue
					}
					hlsBytes.Add(int64(len(b)))
					hlsSegs.Add(1)
					last := int64(-1)
					if br, x := pktNums(b, &last); br > 0 || x {
						hlsBad.Add(1)
					}
				}
				time.Sleep(2 * time.Second)
			}
		}(i)
	}
	var conns []net.Conn
	addr := strings.TrimPrefix(base, "http://")
	for i := 0; i < nStuck; i++ {
		c, err := dialers[i%16].Dial("tcp", addr)
		if err != nil {
			errs.Add(1)
			continue
		}
		fmt.Fprintf(c, "GET /ts?stuck=1 HTTP/1.1\r\nHost: x\r\n\r\n")
		conns = append(conns, c)
	}
	wg.Wait()
	for _, c := range conns {
		c.Close()
	}
	sort.Float64s(rates)
	var sum float64
	n := 0
	for _, r := range rates {
		if r > 0 {
			sum += r
			n++
		}
	}
	sort.Slice(starts, func(a, b int) bool { return starts[a] < starts[b] })
	res := loadResult{TS: nTS, HLS: nHLS, Stuck: nStuck, TSBytes: tsBytes.Load(), HLSBytes: hlsBytes.Load(), Breaks: breaks.Load(), Bad: bad.Load(),
		Errors: errs.Load(), HLSSegs: hlsSegs.Load(), HLSBad: hlsBad.Load()}
	if n > 0 {
		res.MinKbps, res.AvgKbps = rates[len(rates)-n], sum/float64(n)
	}
	if len(starts) > 0 {
		res.StartMs50, res.StartMs95, res.StartMsMx = starts[len(starts)/2], starts[len(starts)*95/100], starts[len(starts)-1]
	}
	j, _ := json.Marshal(res)
	fmt.Println("RESULT " + string(j))
}
