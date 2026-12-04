package main

import (
	"fmt"
	"testing"
	"time"
)

// a segment lost for good (video and audio refused): skipped without a reconnect; the TS stays valid (continuity
// counters, video time only moving forward) and the audio gap is filled with silence, as before Phase 2
func TestMissingSegmentSkip(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	defer setBH("observe", 20, 6)()
	o := newCencOrigin(t, 1500)
	lost := o.edge() + 6
	o.setHooks(nil, func(rep string, n int64) int {
		if n == lost {
			return 404
		}
		return 0
	})
	h := perfChannel(t, o, 9301)
	ds := waitPlaying(t, h, 20*time.Second)
	end := time.Now().Add(70 * time.Second)
	lostEnd := (lost + 3) * int64(cencSegS*90000)
	last := ""
	for time.Now().Before(end) && h.dashPos.Load() < lostEnd+90000*12 {
		hs := h.health().stats()
		if k := fmt.Sprint(hs["state"], hs["missing"], hs["inflight"]); k != last {
			last = k
			t.Logf("pos %.1f (lost at %.1f) %v", float64(h.dashPos.Load())/90000, float64(lost)*cencSegS, hs)
		}
		time.Sleep(200 * time.Millisecond)
	}
	if h.dashPos.Load() < lostEnd {
		t.Fatalf("output stopped before the lost segment was passed (pos %d, want %d)", h.dashPos.Load(), lostEnd)
	}
	if h.dash.Load() != ds {
		t.Fatalf("reconnected over one lost segment")
	}
	st := ds.stats()
	r := readTS(hubBytes(h))
	back := 0
	for i := 1; i < len(r.vDTS); i++ {
		if r.vDTS[i] < r.vDTS[i-1] {
			back++
		}
	}
	gap := int64(0)
	for i := 1; i < len(r.aPTS); i++ {
		gap = max(gap, r.aPTS[i]-r.aPTS[i-1])
	}
	t.Logf("skipped %v silence_ms %v cc errors %d video back %d largest audio gap %d ms health %v", st["skipped"], st["silence_ms"], r.ccErr, back, gap/90, h.health().stats())
	if st["skipped"].(int64) < 1 || r.ccErr != 0 || back != 0 {
		t.Fatalf("skipped %v, cc errors %d, video going back %d", st["skipped"], r.ccErr, back)
	}
	if gap > 90*100 {
		t.Fatalf("audio hole of %d ms not filled", gap/90)
	}
}
