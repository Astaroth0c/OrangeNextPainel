package main

import (
	"bytes"
	"sync"
	"testing"
	"time"
)

func setMem(limitMB int, adaptive bool) func() {
	setMu.Lock()
	old := set
	set.MemLimitMB, set.Adaptive = limitMB, adaptive
	setMu.Unlock()
	return func() {
		setMu.Lock()
		set.MemLimitMB, set.Adaptive = old.MemLimitMB, old.Adaptive
		setMu.Unlock()
	}
}

func ringHub(n int) *Hub {
	return &Hub{id: 1, buf: getRing(n), notify: make(chan struct{}), seg: newSegmenter(), prober: newProber()}
}

func ringBytes(n int, seed byte) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i/188) + seed
	}
	return b
}

// resize keeps the newest bytes at the same absolute offsets, growing and shrinking, wrapped or not
func TestRingResize(t *testing.T) {
	for _, c := range []struct{ from, to, written int }{
		{ringSize, 4 << 20, 40 << 20}, {ringSize, 4 << 20, 3 << 20}, {4 << 20, ringSize, 9 << 20}, {ringSize, 32 << 20, 50 << 20}, {2 << 20, 2 << 20, 5 << 20},
	} {
		h := ringHub(c.from)
		all := ringBytes(c.written, 7)
		for off := 0; off < len(all); off += 100 << 10 {
			h.write(all[off:min(off+100<<10, len(all))])
		}
		h.resize(c.to)
		if len(h.buf) != c.to || h.w != int64(c.written) {
			t.Fatalf("%+v: ring %d w %d", c, len(h.buf), h.w)
		}
		keep := min(c.written, c.from, c.to)
		from := int64(c.written - keep + 188*1000 + 188) // past read's slow-reader margin
		if from > h.w {
			from = int64(c.written - keep)
		}
		got := make([]byte, 0, keep)
		buf := make([]byte, 64<<10)
		for off := from; off < h.w; {
			n, next, _, _ := h.read(off, buf)
			if next-int64(n) != off {
				t.Fatalf("%+v: read jumped from %d to %d", c, off, next-int64(n))
			}
			got = append(got, buf[:n]...)
			off = next
		}
		if !bytes.Equal(got, all[from:]) {
			t.Fatalf("%+v: data differs after resize", c)
		}
		// writes after the resize land right behind
		more := ringBytes(1<<20, 99)
		h.write(more)
		n, _, _, _ := h.read(h.w-int64(len(more)), make([]byte, len(more)))
		if n != len(more) {
			t.Fatalf("%+v: %d bytes read back after resize", c, n)
		}
	}
}

// resizes while a writer and readers run (go test -race): no torn read, no panic
func TestRingResizeConcurrent(t *testing.T) {
	h := ringHub(ringSize)
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		p := ringBytes(188*100, 1)
		for {
			select {
			case <-stop:
				return
			default:
				h.write(p)
			}
		}
	}()
	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			buf := make([]byte, 32<<10)
			off := int64(0)
			for {
				select {
				case <-stop:
					return
				default:
				}
				n, next, _, _ := h.read(off, buf)
				if n%188 != 0 && next%188 == 0 && off%188 == 0 {
					t.Errorf("torn read: %d bytes", n)
					return
				}
				off = next
			}
		}()
	}
	sizes := []int{4 << 20, 2 << 20, ringSize, 32 << 20, 3 << 20}
	for i := 0; i < 200; i++ {
		h.resize(sizes[i%len(sizes)])
		time.Sleep(time.Millisecond)
	}
	close(stop)
	wg.Wait()
}

// a channel nobody reads goes to standby (small ring, short read-ahead) and comes back at once for a viewer
func TestStandbyAndWake(t *testing.T) {
	defer setMem(0, true)()
	defer setBH("observe", 60, 10)()
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 9101)
	waitPlaying(t, h, 20*time.Second)
	time.Sleep(15 * time.Second) // read-ahead fills
	ds := h.dash.Load()
	full := ds.cacheBytes.Load()
	now := time.Now()
	h.readAt.Store(now.Add(-standbyIdle - time.Second).Unix())
	h.seg.hlsAt.Store(0)
	ds.hlsAt.Store(0)
	memGovern(now)
	if !h.standby.Load() || len(h.buf) >= ringSize || h.aheadCap() != standbyAhead() {
		t.Fatalf("not in standby: standby %v ring %d cap %s", h.standby.Load(), len(h.buf), h.aheadCap())
	}
	time.Sleep(12 * time.Second) // the pull applies the cap, the sweeper drops what plays beyond it
	small := h.dash.Load().cacheBytes.Load()
	t.Logf("read-ahead %d KB -> %d KB in standby, ring %d KB, stats %v", full>>10, small>>10, len(h.buf)>>10, memInfo())
	if small >= full*3/4 {
		t.Fatalf("read-ahead not reduced in standby: %d -> %d", full, small)
	}
	// a viewer: full ring before it reads, prebuffer there, read-ahead back
	h.join()
	if h.standby.Load() || len(h.buf) < ringSize {
		t.Fatalf("join: standby %v ring %d", h.standby.Load(), len(h.buf))
	}
	off := h.startOffset(cfg().Prebuffer)
	if back := h.w - off; back <= 0 {
		t.Fatalf("no prebuffer after wake: %d bytes", back)
	}
	memGovern(time.Now())
	if h.aheadCap() != 0 {
		t.Fatalf("cap %s with a viewer", h.aheadCap())
	}
	h.leave()
}

// past the limit, channels without viewers are cut first, then the watched ones; lifted below 80 %
func TestMemPressureLevels(t *testing.T) {
	defer setBH("observe", 60, 10)()
	o := newCencOrigin(t, 1500)
	a, b := perfChannel(t, o, 9201), perfChannel(t, o, 9202)
	waitPlaying(t, a, 20*time.Second)
	waitPlaying(t, b, 20*time.Second)
	a.join() // watched
	defer a.leave()
	b.readAt.Store(time.Now().Add(-standbyIdle - time.Second).Unix())
	defer setMem(1, false)()
	memGovern(time.Now())
	if memLevel.Load() != 2 || b.aheadCap() != standbyAhead() || a.aheadCap() != readAhead/2 {
		t.Fatalf("level %d caps watched %s unwatched %s", memLevel.Load(), a.aheadCap(), b.aheadCap())
	}
	setMem(1<<20, false)
	memGovern(time.Now())
	if memLevel.Load() != 0 || a.aheadCap() != 0 || b.aheadCap() != 0 {
		t.Fatalf("not lifted: level %d caps %s %s", memLevel.Load(), a.aheadCap(), b.aheadCap())
	}
}

// defaults (production until validated): measured only, an idle channel keeps its ring and read-ahead
func TestMemDefaultsObserveOnly(t *testing.T) {
	defer setMem(0, false)()
	h := ringHub(ringSize)
	h.id = 9501
	h.bps = 3e6
	h.readAt.Store(time.Now().Add(-time.Hour).Unix())
	hubsMu.Lock()
	hubs[h.id] = h
	hubsMu.Unlock()
	defer func() { hubsMu.Lock(); delete(hubs, h.id); hubsMu.Unlock() }()
	memGovern(time.Now())
	if h.standby.Load() || len(h.buf) != ringSize || h.aheadCap() != 0 || memLevel.Load() != 0 || memTotal.Load() < ringSize {
		t.Fatalf("acted with the defaults: standby %v ring %d cap %s level %d total %d", h.standby.Load(), len(h.buf), h.aheadCap(), memLevel.Load(), memTotal.Load())
	}
}
