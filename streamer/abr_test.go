package main

import (
	"encoding/xml"
	"math"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestAbrPieces(t *testing.T) {
	var b bwEst
	if _, ok := b.estimate(); ok {
		t.Fatal("no estimate before 128 KB")
	}
	b.sample(8000, time.Second) // under 16 KB: ignored (Shaka)
	for i := 0; i < 4; i++ {
		b.sample(1_000_000, time.Second)
	}
	if e, ok := b.estimate(); !ok || e < 7.9e6 || e > 8.1e6 {
		t.Fatalf("1 MB per second = 8 Mb/s, got %.0f %v", e, ok)
	}
	b.sample(250_000, time.Second) // a slow one pulls the fast average down first, the lower one wins
	if e, _ := b.estimate(); e > 7.5e6 {
		t.Fatalf("estimate %.0f after a 2 Mb/s sample", e)
	}
	for _, c := range []struct {
		s string
		f float64
	}{{"25", 25}, {"30000/1001", 29.97}, {"1/2", 0.5}, {"", 0}, {"x", 0}} {
		if f := parseFPS(c.s); f < c.f-0.01 || f > c.f+0.01 {
			t.Fatalf("parseFPS(%q) = %v", c.s, f)
		}
	}
	reps := []*dashRep{{key: "0/a", kind: "video", codecs: "avc1.64001f", bw: 3e6, height: 720},
		{key: "0/b", kind: "video", codecs: "avc1.64002a", bw: 6e6, height: 1080},
		{key: "0/c", kind: "video", codecs: "avc1.42e00d", bw: 6e5, height: 180},
		{key: "1/d", kind: "video", codecs: "hvc1.1.6.L120", bw: 2e6, height: 1080}}
	l := ladderOf(reps, reps[0])
	if len(l) != 2 || l[0] != reps[2] || l[1] != reps[0] {
		t.Fatalf("ladder under 720p of set 0: %v", l)
	}
	if levelIn(l, "") != 1 || levelIn(l, "180") != 0 {
		t.Fatal("levels")
	}
	// trick play (fast forward pictures) is never a quality, unless it is the only video
	tmpl := `<SegmentTemplate timescale="90000" media="$Number$.m4s" initialization="i.mp4" duration="180000"/>`
	for _, c := range []struct {
		as   string
		want int
	}{
		{`<AdaptationSet mimeType="video/mp4" frameRate="50">` + tmpl + `<Representation id="v" bandwidth="5000000" height="1080" codecs="avc1.64002a"/></AdaptationSet>` +
			`<AdaptationSet mimeType="video/mp4" frameRate="1/2">` + tmpl + `<Representation id="t" bandwidth="900000" height="1080" codecs="avc1.64002a"/></AdaptationSet>` +
			`<AdaptationSet mimeType="video/mp4"><EssentialProperty schemeIdUri="http://dashif.org/guidelines/trickmode" value="1"/>` + tmpl + `<Representation id="t2" bandwidth="800000" height="720" codecs="avc1.64001f"/></AdaptationSet>`, 1},
		{`<AdaptationSet mimeType="video/mp4" frameRate="1/2">` + tmpl + `<Representation id="t" bandwidth="900000" height="1080" codecs="avc1.64002a"/></AdaptationSet>`, 1},
	} {
		var p mpdPeriod
		if err := xml.Unmarshal([]byte(`<Period>`+c.as+`</Period>`), &p); err != nil {
			t.Fatal(err)
		}
		got := hlsVideo(periodReps(&p, "http://x/", 0, math.Inf(1), time.Unix(0, 0), time.Unix(60, 0), false, 60))
		if len(got) != c.want || strings.Contains(c.as, `id="v"`) && got[0].id != "v" {
			t.Fatalf("videos %v", got)
		}
	}
}

// adaptive quality on a ClearKey DASH channel: its 1080p fails, the buffer empties, it goes on in 720p from the first
// segment not downloaded yet (what was downloaded plays), the picture never stops; once 1080p works again it comes back
func TestAdaptiveQuality(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	testSettings(t, func(s *Settings) {
		s.LatencyProfile, s.DashBuffer, s.Prebuffer, s.StallTimeout = "", 20, 4, 15
		applyProfile(s)
	})
	ui, uu := abrInterval, abrUpAfter
	abrInterval, abrUpAfter = 3*time.Second, 20*time.Second
	t.Cleanup(func() { abrInterval, abrUpAfter = ui, uu })
	o := newCencOrigin(t, 1500)
	o.hi = true
	var hi, lo atomic.Int64
	serve := o.srv.Config.Handler
	o.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".m4s") {
			switch {
			case strings.HasPrefix(r.URL.Path, "/live/w/"):
				hi.Add(1)
			case strings.HasPrefix(r.URL.Path, "/live/v/"):
				lo.Add(1)
			}
		}
		serve.ServeHTTP(w, r)
	})
	h := perfChannel(t, o, 9821)
	h.mu.Lock()
	h.cfg.Tracks.Adaptive = true
	h.mu.Unlock()
	ds := waitPlaying(t, h, 20*time.Second)
	var most time.Duration
	last, since := h.dashPos.Load(), time.Now()
	watch := func(d time.Duration, done func() bool) bool {
		for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
			if p := h.dashPos.Load(); p != last {
				last, since = p, time.Now()
			}
			most = max(most, time.Since(since))
			if done != nil && done() {
				return true
			}
		}
		return false
	}
	watch(30*time.Second, func() bool { return h.health().readyMs.Load() >= 16000 })
	if lo.Load() != 0 {
		t.Fatalf("720p asked while 1080p works: %d", lo.Load())
	}
	o.setHooks(nil, func(rep string, n int64) int {
		if rep == "w" {
			return 503
		}
		return 0
	})
	t0 := time.Now()

	if !watch(40*time.Second, func() bool { return ds.abrSwitches.Load() >= 1 }) {
		t.Fatalf("no step down while 1080p fails (buffer %d ms)", h.health().readyMs.Load())
	}
	down := time.Since(t0)
	l := ds.line(slot{kind: "video"})
	i := nextPiece(l, h.dashPos.Load())
	var mixed [2]int
	for _, pc := range l[i:min(len(l), i+12)] {
		if pc.rep.id == "w" {
			mixed[0]++
		} else {
			mixed[1]++
		}
	}
	watch(15*time.Second, nil)
	if lo.Load() == 0 || ds.abrSwitches.Load() != 1 {
		t.Fatalf("stepped down but %d segments asked in 720p, %d switches while 1080p still fails", lo.Load(), ds.abrSwitches.Load())
	}
	o.setHooks(nil, nil)
	hi0 := hi.Load()
	if !watch(60*time.Second, func() bool { return ds.abrSwitches.Load() >= 2 && hi.Load() > hi0 }) {
		t.Fatalf("not back to 1080p (%d switches)", ds.abrSwitches.Load())
	}
	watch(5*time.Second, nil)
	t.Logf("down after %v (ahead after the switch: %d in 1080p kept, %d in 720p), 720p segments %d, switches %d, longest pause %v, rebuffered %d, stats %v",
		down.Round(100*time.Millisecond), mixed[0], mixed[1], lo.Load(), ds.abrSwitches.Load(), most.Round(10*time.Millisecond), ds.st.rebuffered.Load(), ds.abrStats())
	if most > 2500*time.Millisecond || ds.st.rebuffered.Load() != 0 || mixed[1] == 0 {
		t.Fatal("the picture stopped, or the switch did not keep the order of the timeline")
	}
}

// adaptive quality stays put on what players also ride out: one slow segment with a healthy buffer; a source with one
// quality has nothing to adapt; with the option off a failing quality is never left
func TestAdaptiveHoldsSteady(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	testSettings(t, func(s *Settings) {
		s.LatencyProfile, s.DashBuffer, s.Prebuffer, s.StallTimeout = "", 20, 4, 15
		applyProfile(s)
	})
	ui := abrInterval
	abrInterval = 2 * time.Second
	t.Cleanup(func() { abrInterval = ui })
	run := func(id int64, hiQ, adaptive bool, hook func(rep string, n int64) int, delay func(rep string, n int64) time.Duration) (*Hub, *dashSession, *atomic.Int64) {
		o := newCencOrigin(t, 1500)
		o.hi = hiQ
		var lo atomic.Int64
		serve := o.srv.Config.Handler
		o.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if hiQ && strings.HasPrefix(r.URL.Path, "/live/v/") && strings.HasSuffix(r.URL.Path, ".m4s") {
				lo.Add(1)
			}
			serve.ServeHTTP(w, r)
		})
		h := perfChannel(t, o, id)
		h.mu.Lock()
		h.cfg.Tracks.Adaptive = adaptive
		h.mu.Unlock()
		ds := waitPlaying(t, h, 20*time.Second)
		for end := time.Now().Add(30 * time.Second); time.Now().Before(end) && h.health().readyMs.Load() < 16000; {
			time.Sleep(100 * time.Millisecond)
		}
		var once atomic.Bool
		o.setHooks(func(rep string, n int64) time.Duration {
			if delay != nil && once.CompareAndSwap(false, true) {
				return delay(rep, n)
			}
			return 0
		}, hook)
		time.Sleep(14 * time.Second)
		return h, ds, &lo
	}
	h, ds, lo := run(9822, true, true, nil, func(string, int64) time.Duration { return 6 * time.Second })
	if ds.abrSwitches.Load() != 0 || lo.Load() != 0 {
		t.Fatalf("one slow segment with %d ms ready: %d switches, %d segments in 720p", h.health().readyMs.Load(), ds.abrSwitches.Load(), lo.Load())
	}
	fail := func(rep string, n int64) int {
		if rep == "v" || rep == "w" {
			return 503
		}
		return 0
	}
	_, ds, _ = run(9823, false, true, fail, nil)
	if ds.abrSwitches.Load() != 0 || ds.abrStats() != nil {
		t.Fatalf("one quality: %d switches, stats %v", ds.abrSwitches.Load(), ds.abrStats())
	}
	_, ds, lo = run(9824, true, false, fail, nil)
	if ds.abrSwitches.Load() != 0 || lo.Load() != 0 {
		t.Fatalf("option off: %d switches, %d segments in 720p", ds.abrSwitches.Load(), lo.Load())
	}
}

// frame rate: down from 60 fps keeps 60 fps when a quality with it fits (and keeps 2/3 of the height), up never lowers it
func TestAbrFrameRate(t *testing.T) {
	q := func(h int, fps, mbps float64) *dashRep { return &dashRep{height: h, fps: fps, bw: int(mbps * 1e6)} }
	none := func(*dashRep) bool { return false }
	mb := func(m float64) float64 { return m * 1e6 }
	type c struct {
		name  string
		l     []*dashRep
		k     int
		est   float64
		known bool
		down  int
	}
	telus := []*dashRep{q(180, 29.97, 0.6), q(480, 29.97, 2.1), q(720, 29.97, 3.7), q(1080, 59.94, 5.3)}
	sports := []*dashRep{q(360, 30, 1), q(720, 30, 3), q(720, 60, 4.5), q(1080, 60, 6)}
	low60 := []*dashRep{q(540, 60, 2.5), q(720, 30, 3), q(1080, 60, 6)}
	tiny60 := []*dashRep{q(360, 60, 1), q(720, 30, 3), q(1080, 60, 6)}
	for _, x := range []c{
		{"telus no 60 fps under 1080p", telus, 3, mb(4.5), true, 2},
		{"telus nothing fits", telus, 3, mb(0.3), true, 0},
		{"sports 720p60 fits", sports, 3, mb(5), true, 2},
		{"sports unknown bandwidth", sports, 3, 0, false, 2},
		{"sports only 30 fps fits", sports, 3, mb(3.5), true, 1},
		{"540p60 before 720p30", low60, 2, 0, false, 0},
		{"360p60 is too small for 720p30", tiny60, 2, 0, false, 1},
		{"from 30 fps: plain step", sports, 1, 0, false, 0},
	} {
		if got := stepDown(x.l, x.k, x.est, x.known); got != x.down {
			t.Errorf("%s: down to %d, want %d", x.name, got, x.down)
		}
	}
	for _, x := range []struct {
		name  string
		l     []*dashRep
		k     int
		est   float64
		known bool
		fail  func(*dashRep) bool
		up    int
	}{
		{"540p60 skips 720p30", low60, 0, mb(10), true, none, 2},
		{"540p60 stays rather than 720p30", low60, 0, mb(5), true, none, -1},
		{"720p30 up to 720p60", sports, 1, mb(6), true, none, 2},
		{"unknown: one step keeping the rate", low60, 0, 0, false, none, 2},
		{"a failing quality is skipped", sports, 1, mb(10), true, func(r *dashRep) bool { return r == sports[2] }, 3},
	} {
		if got := stepUp(x.l, x.k, x.est, x.known, x.fail); got != x.up {
			t.Errorf("%s: up to %d, want %d", x.name, got, x.up)
		}
	}
}
