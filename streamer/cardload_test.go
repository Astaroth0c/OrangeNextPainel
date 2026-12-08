package main

import (
	"fmt"
	"os"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// load measures (NP_CARD_LOAD=1 only): what a card costs with many viewers at once, and renewal cards made ahead
// for many resellers. Nothing is sent anywhere: viewers are simulated in memory.

func cpuNow() time.Duration {
	var ru syscall.Rusage
	syscall.Getrusage(syscall.RUSAGE_SELF, &ru)
	return time.Duration(ru.Utime.Nano() + ru.Stime.Nano())
}

type memPeak struct {
	stop atomic.Bool
	peak atomic.Uint64
	wg   sync.WaitGroup
}

func watchMem() *memPeak {
	m := &memPeak{}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		var ms runtime.MemStats
		for !m.stop.Load() {
			runtime.ReadMemStats(&ms)
			if ms.HeapInuse > m.peak.Load() {
				m.peak.Store(ms.HeapInuse)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}()
	return m
}

func (m *memPeak) end() uint64 { m.stop.Store(true); m.wg.Wait(); return m.peak.Load() }

func heapNow() uint64 {
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return ms.HeapInuse
}

const mb = 1 << 20

func TestCardLoadViewers(t *testing.T) {
	if os.Getenv("NP_CARD_LOAD") == "" {
		t.Skip("NP_CARD_LOAD not set")
	}
	n, _ := strconv.Atoi(os.Getenv("NP_CARD_VIEWERS"))
	if n <= 0 {
		n = 10000
	}
	in, sps := cardTestTSSize(t, 1920, 1080)
	secs := 10.0 // the test channel's length (250 frames at 25 fps)
	j := &cardJob{id: 1, secs: 5, img: renderRenewal(testRenewDef(t), 3), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	c0 := cpuNow()
	p := j.picture(1920, 1080, 1, 1, int(sps[3]))
	<-p.ready
	enc := cpuNow() - c0
	auBytes := 0
	for _, au := range p.aus {
		auBytes += len(au)
	}
	run := func(card bool) (cpu, wall time.Duration, peak, kept, out uint64) {
		states := make([]*cardState, n)
		base := heapNow()
		mp := watchMem()
		var outB atomic.Uint64
		c0, w0 := cpuNow(), time.Now()
		var wg sync.WaitGroup
		work := make(chan int, n)
		for v := 0; v < n; v++ {
			work <- v
		}
		close(work)
		for w := 0; w < runtime.GOMAXPROCS(0); w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				buf := make([]byte, 188)
				for v := range work {
					var s *cardState
					var cur time.Time
					var got uint64
					for i := 0; i+188 <= len(in); i += 188 {
						copy(buf, in[i:i+188])
						if int(buf[1]&0x1f)<<8|int(buf[2]) == 0x100 && buf[1]&0x40 != 0 {
							if ts, ok := pesTime(buf); ok {
								cur = time.Unix(1000, 0).Add(time.Duration(ts-900000) * time.Second / 90000)
							}
						}
						if card && s == nil && cur.Sub(time.Unix(1000, 0)) >= 1300*time.Millisecond {
							now := cur
							s = &cardState{job: j, vpid: 0x100, now: func() time.Time { return now }, pic: p, last: -1, lastTS: -1}
							s.now = func() time.Time { return cur }
						}
						if s == nil {
							got += 188
							continue
						}
						got += uint64(len(s.filter(buf)))
					}
					states[v] = s // kept as a connection keeps it
					outB.Add(got)
				}
			}()
		}
		wg.Wait()
		cpu, wall = cpuNow()-c0, time.Since(w0)
		peak = mp.end() - min(base, mp.peak.Load())
		kept = heapNow() - min(base, heapNow())
		runtime.KeepAlive(states)
		return cpu, wall, peak, kept, outB.Load()
	}
	bc, bw, _, _, bo := run(false)
	cc, cw, cp, ck, co := run(true)
	rate := float64(len(in)*8) / secs / 1e6
	extra := cc - bc
	t.Logf("channel 1080p test stream %.2f Mb/s, card encoded once: %v CPU, %d KB (%d pictures)", rate, enc.Round(time.Millisecond), auBytes/1024, len(p.aus))
	t.Logf("%d viewers x %.0f s of channel, card 5 s: no card %v CPU (%v wall), with card %v CPU (%v wall)", n, secs, bc.Round(time.Millisecond), bw.Round(time.Millisecond), cc.Round(time.Millisecond), cw.Round(time.Millisecond))
	t.Logf("the card adds %v CPU = %.2f cores during its 5 s for %d viewers (%.3f ms per viewer)", extra.Round(time.Millisecond), extra.Seconds()/5, n, float64(extra.Microseconds())/1000/float64(n))
	t.Logf("memory: peak %d MB more while sending, %d MB still kept by the %d viewers after the card (%.1f KB each)", cp/mb, ck/mb, n, float64(ck)/1024/float64(n))
	t.Logf("sent: %d MB without card, %d MB with card", bo/mb, co/mb)
}

func TestCardLoadMadeAhead(t *testing.T) {
	if os.Getenv("NP_CARD_LOAD") == "" {
		t.Skip("NP_CARD_LOAD not set")
	}
	k, _ := strconv.Atoi(os.Getenv("NP_CARD_RESELLERS"))
	if k <= 0 {
		k = 20
	}
	cardSizesMu.Lock()
	cardSizes = map[[4]int]time.Time{}
	cardSizesMu.Unlock()
	vers := map[string]int64{}
	for o := 1; o <= k; o++ {
		d := testRenewDef(t)
		d.Title = fmt.Sprintf("Renew with shop %d", o)
		d.Ver = int64(100 + o)
		renewMu.Lock()
		renewDefs[int64(1000+o)] = d
		renewMu.Unlock()
		vers[strconv.Itoa(1000+o)] = d.Ver
	}
	setMu.Lock()
	old := set
	set.ExpDays, set.RenewVer = 7, vers
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock(); renewSweep() }()
	base := heapNow()
	mp := watchMem()
	c0, w0 := cpuNow(), time.Now()
	renewPrepare()
	cpu, wall := cpuNow()-c0, time.Since(w0)
	peak := mp.end() - min(base, mp.peak.Load())
	kept := heapNow() - min(base, heapNow())
	t.Logf("%d reseller cards x 7 days x 2 sizes: %v CPU, %v wall, peak +%d MB, kept %d MB (%.2f MB per card)", k, cpu.Round(time.Millisecond), wall.Round(time.Millisecond), peak/mb, kept/mb, float64(kept)/mb/float64(k))
	t.Logf("so 1000 cards: about %v of CPU and %d MB kept on each server", (cpu * time.Duration(1000) / time.Duration(k)).Round(time.Second), kept*1000/uint64(k)/mb)
}

// HLS viewers: each segment of the card is made for each viewer
func TestCardLoadHLS(t *testing.T) {
	if os.Getenv("NP_CARD_LOAD") == "" {
		t.Skip("NP_CARD_LOAD not set")
	}
	n, _ := strconv.Atoi(os.Getenv("NP_CARD_VIEWERS"))
	if n <= 0 {
		n = 10000
	}
	in, sps := cardTestTSSize(t, 1920, 1080)
	// 2 s segments (the test channel has a keyframe each second)
	var segs [][]byte
	var cur []byte
	var t0 int64 = -1
	for i := 0; i+188 <= len(in); i += 188 {
		p := in[i : i+188]
		if int(p[1]&0x1f)<<8|int(p[2]) == 0x100 && p[1]&0x40 != 0 && videoKey(p) {
			if ts, ok := pesTime(p); ok {
				if t0 >= 0 && ts-t0 >= 2*90000 {
					segs, cur, t0 = append(segs, cur), nil, ts
				} else if t0 < 0 {
					t0 = ts
				}
			}
		}
		cur = append(cur, p...)
	}
	segs = append(segs, cur)
	j := &cardJob{id: 2, secs: 5, img: renderRenewal(testRenewDef(t), 3), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	p := j.picture(1920, 1080, 1, 1, int(sps[3]))
	<-p.ready
	sess := make([]*hlsSess, n)
	for v := range sess {
		sess[v] = &hlsSess{}
	}
	base := heapNow()
	mp := watchMem()
	c0, w0 := cpuNow(), time.Now()
	var midKept uint64
	for k, b := range segs {
		var wg sync.WaitGroup
		work := make(chan int, n)
		for v := 0; v < n; v++ {
			work <- v
		}
		close(work)
		for w := 0; w < runtime.GOMAXPROCS(0); w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for v := range work {
					s := sess[v]
					if k == 0 {
						s.card = &cardState{job: j, vpid: 0x100, now: time.Now, pic: p, last: -1, lastTS: -1, hls: true}
					}
					if s.card == nil {
						continue
					}
					out := append([]byte(nil), s.card.filter(append([]byte(nil), b...))...)
					_ = out
					if s.card.done {
						s.card = nil
					}
				}
			}()
		}
		wg.Wait()
		if k == 0 {
			midKept = heapNow() - min(base, heapNow())
		}
	}
	cpu, wall := cpuNow()-c0, time.Since(w0)
	peak := mp.end() - min(base, mp.peak.Load())
	t.Logf("HLS: %d viewers, %d segments of about %d KB: %v CPU (%v wall), peak +%d MB, kept during the card %d MB (%.0f KB each)", n, len(segs), len(segs[0])/1024, cpu.Round(time.Millisecond), wall.Round(time.Millisecond), peak/mb, midKept/mb, float64(midKept)/1024/float64(n))
}

// many different cards wanted at once (an engine restart with renewal cards not made yet)
func TestCardLoadBurst(t *testing.T) {
	if os.Getenv("NP_CARD_LOAD") == "" {
		t.Skip("NP_CARD_LOAD not set")
	}
	k := 64
	img := renderRenewal(testRenewDef(t), 3)
	base := heapNow()
	mp := watchMem()
	c0, w0 := cpuNow(), time.Now()
	var ps []*cardPic
	for i := 0; i < k; i++ {
		j := &cardJob{id: int64(10 + i), secs: 5, img: img, added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
		ps = append(ps, j.picture(1920, 1080, 1, 1, 40))
	}
	for _, p := range ps {
		<-p.ready
	}
	cpu, wall := cpuNow()-c0, time.Since(w0)
	t.Logf("burst: %d different 1080p cards at once: %v CPU in %v = %.1f cores busy (of %d), peak +%d MB", k, cpu.Round(time.Millisecond), wall.Round(time.Millisecond), cpu.Seconds()/wall.Seconds(), runtime.NumCPU(), (mp.end()-min(base, mp.peak.Load()))/mb)
}
