package main

import (
	"encoding/xml"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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
		{"telus no 60 fps under 1080p", telus, 3, mb(5), true, 2},
		{"3 Mb/s: 480p", telus, 3, mb(3), true, 1},
		{"3 Mb/s from 720p: 480p", telus, 2, mb(3), true, 1},
		{"telus nothing fits", telus, 3, mb(0.3), true, 0},
		{"sports 720p60 fits", sports, 3, mb(6), true, 2},
		{"sports unknown bandwidth", sports, 3, 0, false, 2},
		{"sports only 30 fps fits", sports, 3, mb(4), true, 1},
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

// the estimate is the connection's speed even when several downloads share it (each only gets its share), and
// stays the download's own speed when they run one at a time; a short burst does not make the up estimate jump
func TestBwEstShared(t *testing.T) {
	now := time.Unix(1000, 0)
	b := &bwEst{clock: func() time.Time { return now }}
	at := func(ms int) { now = time.Unix(1000, 0).Add(time.Duration(ms) * time.Millisecond) }
	// 4 at once on a 3 Mb/s connection: each 375 KB segment takes 4 s, they end 1 s apart (a new one starts each time)
	for i := 0; i < 4; i++ {
		b.begin()
	}
	ms := 0
	for i := 0; i < 40; i++ {
		ms += 1000
		at(ms)
		b.add(375000)
		b.end()
		b.begin()
	}
	e, ok := b.estimate()
	if !ok || e < 2.7e6 || e > 3.3e6 {
		t.Fatalf("shared 3 Mb/s measured %.2f Mb/s", e/1e6)
	}
	// one at a time, 1 s each, 1 s apart: 3 Mb/s while it runs, the idle time between does not count
	c := &bwEst{clock: func() time.Time { return now }}
	for i := 0; i < 20; i++ {
		ms += 1000
		at(ms)
		c.begin()
		ms += 1000
		at(ms)
		c.add(375000)
		c.end()
	}
	if e, _ := c.estimate(); e < 2.9e6 || e > 3.1e6 {
		t.Fatalf("alone 3 Mb/s measured %.2f Mb/s", e/1e6)
	}
	// then 3 s of bursts at 30 Mb/s: the estimate follows, going up still sees the 3 Mb/s of the last minute
	for i := 0; i < 3; i++ {
		ms += 1000
		at(ms)
		c.begin()
		ms += 100
		at(ms)
		c.add(375000)
		c.end()
	}
	e2, _ := c.estimate()
	up, _ := c.upEstimate(time.Minute)
	if up >= e2 || up > 3.3e6 {
		t.Fatalf("burst: estimate %.1f, up estimate %.1f Mb/s", e2/1e6, up/1e6)
	}
	// 10 Mb/s held (2 min): going up sees it once the last minute had it all along
	for i := 0; i < 120; i++ {
		ms += 700
		at(ms)
		c.begin()
		ms += 300
		at(ms)
		c.add(375000)
		c.end()
	}
	if up, _ := c.upEstimate(time.Minute); up < 9e6 || up > 11e6 {
		t.Fatalf("held 10 Mb/s: up estimate %.1f Mb/s", up/1e6)
	}
	// a minute at 20 Mb/s, then the connection falls to 3 Mb/s: the estimate shows it within 4 s
	f := &bwEst{clock: func() time.Time { return now }}
	for i := 0; i < 60; i++ {
		ms += 850
		at(ms)
		f.begin()
		ms += 150
		at(ms)
		f.add(375000)
		f.end()
	}
	f.begin()
	for i := 0; i < 24; i++ {
		ms += 170
		at(ms)
		f.add(64000)
	}
	if e, _ := f.estimate(); e > 3.6e6 {
		t.Fatalf("fell to 3 Mb/s: estimate still %.1f Mb/s 4 s later", e/1e6)
	}
}

// shared link: the source's connection limited for everything the channel downloads at once (like a slow proxy)
type linkLimit struct {
	mu   sync.Mutex
	kbps atomic.Int64 // 0: no limit
	next time.Time
}

func (l *linkLimit) write(w http.ResponseWriter, b []byte) {
	f, _ := w.(http.Flusher)
	for len(b) > 0 {
		n := min(len(b), 8192)
		if r := l.kbps.Load(); r > 0 {
			l.mu.Lock()
			now := time.Now()
			if l.next.Before(now.Add(-100 * time.Millisecond)) {
				l.next = now.Add(-100 * time.Millisecond) // at most 0.1 s of burst after a pause
			}
			l.next = l.next.Add(time.Duration(float64(n*8) / float64(r*1000) * float64(time.Second)))
			wait := time.Until(l.next)
			l.mu.Unlock()
			if wait > 0 {
				time.Sleep(wait)
			}
		}
		if _, err := w.Write(b[:n]); err != nil {
			return
		}
		if f != nil {
			f.Flush()
		}
		b = b[n:]
	}
}

// on a 3 Mb/s connection the channel settles on the best quality it carries (540p at 1.5 Mb/s), not the lowest: the
// engine downloads several segments at once and measures their sum; at 0.9 Mb/s it goes lower; with the connection
// back (20 Mb/s) it goes up again. The picture never stops
func TestAdaptiveSharedLink(t *testing.T) {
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
	o := newCencOrigin(t, 4000)
	lo, _ := cencFixture(t, 400)
	mid, _ := cencFixture(t, 1500)
	o.ladder = []*ladderRep{{"l", 400, 640, 360, lo}, {"m", 1500, 960, 540, mid}, {"h", 4000, 1280, 720, o.v}}
	var link linkLimit
	serve := o.srv.Config.Handler
	o.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, ".m4s") {
			serve.ServeHTTP(w, r)
			return
		}
		rec := httptest.NewRecorder()
		serve.ServeHTTP(rec, r)
		time.Sleep(20 * time.Millisecond) // the time to answer over the internet
		for k, v := range rec.Header() {
			w.Header()[k] = v
		}
		w.WriteHeader(rec.Code)
		link.write(w, rec.Body.Bytes())
	})
	link.kbps.Store(20000) // a good connection: downloads take real time, like over the internet
	h := perfChannel(t, o, 9831)
	h.mu.Lock()
	h.cfg.Tracks.Adaptive = true
	h.mu.Unlock()
	ds := waitPlaying(t, h, 30*time.Second)
	var most time.Duration
	last, since := h.dashPos.Load(), time.Now()
	seen := map[string]bool{}
	watch := func(d time.Duration, done func() bool) bool {
		for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			if p := h.dashPos.Load(); p != last {
				last, since = p, time.Now()
			}
			most = max(most, time.Since(since))
			if q, _ := ds.abrPlay.Load().(string); q != "" {
				seen[q] = true
			}
			if done != nil && done() {
				return true
			}
		}
		return false
	}
	playing := func() string { q, _ := ds.abrPlay.Load().(string); return q }
	watch(25*time.Second, func() bool { return h.health().readyMs.Load() >= 16000 })
	if p := playing(); p != "720p25" {
		t.Fatalf("not on the top quality at 20 Mb/s: %s", p)
	}
	t.Logf("20 Mb/s: %v", ds.abrStats())
	link.kbps.Store(3000)
	if !watch(60*time.Second, func() bool { return playing() == "540p25" }) {
		t.Fatalf("3 Mb/s: playing %s (estimate %v)", playing(), ds.abrStats())
	}
	watch(30*time.Second, nil)
	if p := playing(); p != "540p25" || seen["360p25"] {
		t.Fatalf("3 Mb/s: went to %s (360p seen: %v), stats %v", p, seen["360p25"], ds.abrStats())
	}
	t.Logf("3 Mb/s: %v", ds.abrStats())
	link.kbps.Store(900)
	if !watch(60*time.Second, func() bool { return playing() == "360p25" }) {
		t.Fatalf("0.9 Mb/s: playing %s, stats %v", playing(), ds.abrStats())
	}
	link.kbps.Store(20000)
	if !watch(120*time.Second, func() bool { return playing() == "720p25" }) {
		t.Fatalf("no limit again: playing %s, stats %v", playing(), ds.abrStats())
	}
	t.Logf("switches %d, longest pause %v, rebuffered %d, stats %v", ds.abrSwitches.Load(), most.Round(10*time.Millisecond), ds.st.rebuffered.Load(), ds.abrStats())
	if most > 2500*time.Millisecond || ds.st.rebuffered.Load() != 0 {
		t.Fatal("the picture stopped")
	}
}

// a reconnect to the same source within 2 minutes starts at the quality and bandwidth the last connection had
func TestAbrResume(t *testing.T) {
	old := newDashSession("http://x/a.mpd", Content{})
	if c := old.carry(); !c.at.IsZero() {
		t.Fatalf("nothing measured: carried %+v", c)
	}
	old.bw.seed(2.9e6)
	old.stepTo("480p", 0)
	c := old.carry()
	ds := newDashSession("http://x/a.mpd", Content{})
	ds.resume(c)
	e, ok := ds.bw.estimate()
	if !ok || e < 2.8e6 || e > 3e6 || len(ds.steps) != 1 || ds.steps[0].q != "480p" {
		t.Fatalf("resumed: estimate %.2f Mb/s (%v), steps %+v", e/1e6, ok, ds.steps)
	}
	c.at = time.Now().Add(-3 * time.Minute)
	ds = newDashSession("http://x/a.mpd", Content{})
	ds.resume(c)
	if _, ok := ds.bw.estimate(); ok || len(ds.steps) != 0 {
		t.Fatalf("3 minutes later: still resumed (%v, %+v)", ok, ds.steps)
	}
}
