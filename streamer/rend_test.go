package main

import (
	"context"
	"net/http/httptest"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// newest piece of a rendition the HLS playlist lists, after `after`
func newestPiece(t *testing.T, h *Hub, ds *dashSession, sl slot, after int64) piece {
	t.Helper()
	end := time.Now().Add(15 * time.Second)
	for time.Now().Before(end) {
		l := ds.line(sl)
		lim := h.dashPos.Load()
		if i := sort.Search(len(l), func(i int) bool { return l[i].end > lim+90 }) - 1; i >= 0 && l[i].start > after {
			return l[i]
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("no new piece")
	return piece{}
}

// many viewers asking the same new HLS segment: one conversion, one decryption for the whole server (TS output included)
func TestRenditionOnce(t *testing.T) {
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 992001)
	ds := waitPlaying(t, h, 40*time.Second)
	var last int64
	for round := 0; round < 3; round++ {
		sl := ds.hlsSlots()[round%2]
		pc := newestPiece(t, h, ds, sl, last)
		last = pc.start
		c0, d0 := wConversions.Load(), wDecrypts.Load()
		var wg sync.WaitGroup
		var bad atomic.Int32
		var first []byte
		var mu sync.Mutex
		gate := make(chan struct{})
		for v := 0; v < 48; v++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-gate
				b, err := ds.rendition(httptest.NewRequest("GET", "/x", nil), pc)
				mu.Lock()
				defer mu.Unlock()
				if err != nil || len(b) == 0 || first != nil && &first[0] != &b[0] {
					bad.Add(1)
				}
				if first == nil && len(b) > 0 {
					first = b
				}
			}()
		}
		close(gate)
		wg.Wait()
		if bad.Load() > 0 {
			t.Fatalf("%d viewers got an error or another copy", bad.Load())
		}
		if c := wConversions.Load() - c0; c != 1 {
			t.Fatalf("%s: %d conversions for one segment", sl.key(), c)
		}
		if d := wDecrypts.Load() - d0; d > 0 {
			t.Fatalf("%s: decrypted %d more times (the TS output already did it)", sl.key(), d)
		}
		if first[0] != 0x47 {
			t.Fatalf("not TS")
		}
	}
}

// a viewer leaving does not stop the conversion the others wait for; an error reaches every waiter and is answered
// from memory for rendFailTTL (no new download), then asked again
func TestRenditionWaitersAndErrors(t *testing.T) {
	testSettings(t, func(s *Settings) { s.DashDelay = 60 }) // 60 s behind, 30 s read ahead: the newest segments are not downloaded ahead
	o := newCencOrigin(t, 1500)
	var refuse, slow atomic.Int64
	refuse.Store(-1)
	slow.Store(-1)
	o.setHooks(func(rep string, k int64) time.Duration {
		if k == slow.Load() {
			return 1500 * time.Millisecond
		}
		return 0
	}, func(rep string, n int64) int {
		if n == refuse.Load() {
			return 404
		}
		return 0
	})
	h := perfChannel(t, o, 992002)
	ds := waitPlaying(t, h, 40*time.Second)
	sl := ds.hlsSlots()[0]

	// a piece far ahead of the TS output, not downloaded yet: slow at the origin
	l := ds.line(sl)
	pc := l[len(l)-2]
	slow.Store(int64(float64(pc.start)/90000/cencSegS + 0.5))
	c0 := wConversions.Load()
	gone, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	var got [2][]byte
	var errs [2]error
	wg.Add(2)
	go func() { // first viewer: it leaves at once
		defer wg.Done()
		got[0], errs[0] = ds.rendition(httptest.NewRequest("GET", "/x", nil).WithContext(gone), pc)
	}()
	time.Sleep(100 * time.Millisecond)
	cancel()
	go func() {
		defer wg.Done()
		got[1], errs[1] = ds.rendition(httptest.NewRequest("GET", "/x", nil), pc)
	}()
	wg.Wait()
	if errs[1] != nil || len(got[1]) == 0 || wConversions.Load()-c0 != 1 {
		t.Fatalf("waiter: %v, %d bytes, %d conversions", errs[1], len(got[1]), wConversions.Load()-c0)
	}

	// a segment the origin refuses (not played yet: refused once, no retry)
	pc = l[len(l)-1]
	refuse.Store(int64(float64(pc.start)/90000/cencSegS + 0.5))
	hits0 := o.hits.Load()
	c0 = wConversions.Load()
	var failed atomic.Int32
	gate := make(chan struct{})
	for v := 0; v < 16; v++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-gate
			if _, err := ds.rendition(httptest.NewRequest("GET", "/x", nil), pc); err != nil {
				failed.Add(1)
			}
		}()
	}
	close(gate)
	wg.Wait()
	if failed.Load() != 16 || wConversions.Load()-c0 != 1 {
		t.Fatalf("%d of 16 got the error, %d conversions", failed.Load(), wConversions.Load()-c0)
	}
	if _, err := ds.rendition(httptest.NewRequest("GET", "/x", nil), pc); err == nil || wConversions.Load()-c0 != 1 {
		t.Fatalf("within %s: %v, %d conversions", rendFailTTL, err, wConversions.Load()-c0)
	}
	t.Logf("origin requests for the refused segment: %d", o.hits.Load()-hits0)
	time.Sleep(rendFailTTL + 100*time.Millisecond)
	ds.rendition(httptest.NewRequest("GET", "/x", nil), pc)
	if wConversions.Load()-c0 != 2 {
		t.Fatalf("after %s: %d conversions, want a new try", rendFailTTL, wConversions.Load()-c0)
	}
}

// HLS retention: a played segment stays while a playlist lists it (+ what players may still ask), even past usedKeep
func TestHLSRetention(t *testing.T) {
	d := newDashSession("http://x/live.mpd", Content{ID: 5})
	sweep := func() {
		d.mu.Lock()
		d.sweepLocked(time.Now())
		d.mu.Unlock()
	}
	cached(d, "old", 1000, 40*time.Second, 0)
	cached(d, "older", 1000, 80*time.Second, 0)
	d.rend["r-old"] = &rendEntry{done: make(chan struct{}), at: time.Now().Add(-40 * time.Second), data: make([]byte, 10)}
	d.rend["r-older"] = &rendEntry{done: make(chan struct{}), at: time.Now().Add(-80 * time.Second), data: make([]byte, 10)}
	close(d.rend["r-old"].done)
	close(d.rend["r-older"].done)
	d.rendN.Store(20)
	// a 30 x 2 s playlist served just now: 60 s listed + 2 target durations + 5 s
	d.hlsWin.Store(69000)
	d.hlsAt.Store(time.Now().UnixMilli())
	sweep()
	if d.cache["old"] == nil || d.cache["older"] != nil || d.rend["r-old"] == nil || d.rend["r-older"] != nil {
		t.Fatalf("listed kept / unlisted gone: old %v older %v r-old %v r-older %v", d.cache["old"] != nil, d.cache["older"] != nil, d.rend["r-old"] != nil, d.rend["r-older"] != nil)
	}
	// a conversion being sent is never removed
	d.rend["r-old"].refs.Add(1)
	d.hlsAt.Store(time.Now().Add(-time.Minute).UnixMilli()) // no HLS viewer any more
	sweep()
	if d.cache["old"] != nil || d.rend["r-old"] == nil || d.rendN.Load() != 10 {
		t.Fatalf("no HLS: played segment kept %v, rendition in use kept %v, %d bytes", d.cache["old"] != nil, d.rend["r-old"] != nil, d.rendN.Load())
	}
	d.rend["r-old"].refs.Add(-1)
	sweep()
	if len(d.rend) != 0 || d.rendN.Load() != 0 {
		t.Fatalf("%d renditions, %d bytes left", len(d.rend), d.rendN.Load())
	}
}

// in-place decryption happens once: a second reader gets the same clear samples (an IDR picture), never decrypted twice
func TestDecryptOnceInPlace(t *testing.T) {
	v, _ := cencFixture(t, 1500)
	tracks, err := parseInit(v.init)
	if err != nil {
		t.Fatal(err)
	}
	ks := parseKeys(cencKID + ":" + cencKey)
	e := &segEntry{data: v.frag(7), done: make(chan struct{})}
	close(e.done)
	d0 := wDecrypts.Load()
	tr, ss, err := e.decode(tracks, ks)
	if err != nil || len(ss) == 0 {
		t.Fatal(err)
	}
	idr := func(b []byte) bool { // first NAL units of the first sample: an IDR slice (type 5) among them
		for p := 0; p+5 <= len(b); {
			n := int(b[p])<<24 | int(b[p+1])<<16 | int(b[p+2])<<8 | int(b[p+3])
			if b[p+4]&0x1f == 5 {
				return true
			}
			p += 4 + n
		}
		return false
	}
	if !idr(ss[0].data) {
		t.Fatal("first sample is not a clear IDR picture")
	}
	_, ss2, _ := e.decode(tracks, ks)
	if &ss2[0] != &ss[0] || !idr(ss2[0].data) || wDecrypts.Load()-d0 != 1 || tr.enc == nil {
		t.Fatalf("second reader: same samples %v, clear %v, decrypts %d", &ss2[0] == &ss[0], idr(ss2[0].data), wDecrypts.Load()-d0)
	}
	// without the key: an error and nothing written (decrypted later once the key is there)
	e2 := &segEntry{data: v.frag(8), done: make(chan struct{})}
	before := append([]byte(nil), e2.data...)
	if _, _, err := e2.decode(tracks, parseKeys("")); err == nil || string(before) != string(e2.data) {
		t.Fatalf("no key: %v, data changed %v", err, string(before) != string(e2.data))
	}
	if _, ss3, err := e2.decode(tracks, ks); err != nil || !idr(ss3[0].data) {
		t.Fatalf("key known later: %v", err)
	}
}
