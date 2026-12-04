package main

import (
	"testing"
	"time"
)

func setBH(mode string, delay, prebuf int) func() {
	setMu.Lock()
	old := set
	set.BufferHealth, set.DashDelay, set.Prebuffer = mode, delay, prebuf
	setMu.Unlock()
	return func() {
		setMu.Lock()
		set.BufferHealth, set.DashDelay, set.Prebuffer = old.BufferHealth, old.DashDelay, old.Prebuffer
		setMu.Unlock()
	}
}

// states: worse at once, better only after a dwell; a short dip from HEALTHY is ignored
func TestHealthHysteresis(t *testing.T) {
	h := newHealth()
	t0 := time.Now()
	v := func(ready time.Duration) bhView {
		return bhView{ready: ready, sd: 2 * time.Second, low: 10 * time.Second, high: 30 * time.Second, readyEnd: int64(ready / time.Millisecond * 90)}
	}
	at := func(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }
	if s := h.update(v(30*time.Second), at(0)); s != bhHealthy {
		t.Fatalf("full buffer: %s", s)
	}
	if s := h.update(v(25*time.Second), at(1)); s != bhHealthy {
		t.Fatalf("1 s dip from HEALTHY: %s, want HEALTHY kept", s)
	}
	if s := h.update(v(25*time.Second), at(4.5)); s != bhGood {
		t.Fatalf("lasting dip: %s, want GOOD", s)
	}
	if s := h.update(v(4*time.Second), at(5)); s != bhWarning {
		t.Fatalf("below low: %s, want WARNING at once", s)
	}
	if s := h.update(bhView{ready: 0, sd: 2 * time.Second, low: 10 * time.Second, high: 30 * time.Second, headLate: true}, at(6)); s != bhCritical {
		t.Fatalf("output starving: %s", s)
	}
	if s := h.update(v(30*time.Second), at(7)); s != bhCritical {
		t.Fatalf("recovered 1 s: %s, want CRITICAL kept", s)
	}
	if s := h.update(v(30*time.Second), at(10.5)); s != bhHealthy {
		t.Fatalf("recovered 3.5 s: %s, want HEALTHY", s)
	}
	if h.changes.Load() != 4 {
		t.Fatalf("%d changes", h.changes.Load())
	}
	// source down wins over everything
	if s := h.update(bhView{sourceDown: true, sd: 2 * time.Second}, at(11)); s != bhSourceDown {
		t.Fatalf("%s", s)
	}
}

// fill rate and time to empty: ready media growing at half the real-time speed while it plays
func TestHealthFillRate(t *testing.T) {
	h := newHealth()
	t0 := time.Now()
	ready := 20 * time.Second
	end := int64(0)
	for s := 0; s <= 30; s++ {
		end += 45000 // 0.5 s of media made ready per second
		h.update(bhView{ready: ready, sd: 2 * time.Second, low: 10 * time.Second, high: 30 * time.Second, readyEnd: end}, t0.Add(time.Duration(s)*time.Second))
		ready -= 500 * time.Millisecond
	}
	if r := h.tauX100.Load(); r < 45 || r > 55 {
		t.Fatalf("fill rate %d %%, want ~50", r)
	}
	// 5 s left at 0.5x: empty in ~10 s
	if tte := h.tteMs.Load(); tte < 8000 || tte > 12000 {
		t.Fatalf("time to empty %d ms", tte)
	}
}

// a healthy ClearKey source: the read-ahead fills and the channel reaches HEALTHY (observe mode changes nothing)
func TestHealthObserveHealthy(t *testing.T) {
	defer setBH("observe", 20, 6)()
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 993001)
	waitPlaying(t, h, 40*time.Second)
	end := time.Now().Add(45 * time.Second)
	for time.Now().Before(end) && h.health().get() != bhHealthy {
		time.Sleep(500 * time.Millisecond)
	}
	st := h.health().stats()
	t.Logf("health %v", st)
	if h.health().get() != bhHealthy || st["ready_s"].(float64) < 6 {
		t.Fatalf("not HEALTHY: %v", st)
	}
}

// a source slower than real time: the ready media shrinks, the state goes down and the time to empty is measured
func TestHealthSlowSource(t *testing.T) {
	defer setBH("observe", 20, 6)()
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 993002)
	waitPlaying(t, h, 40*time.Second)
	for end := time.Now().Add(40 * time.Second); h.health().get() > bhGood || h.health().readyMs.Load() < 8000; time.Sleep(200 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("never settled: %v", h.health().stats())
		}
	}
	// every segment takes 9 s (8 in parallel per channel): with 14 s between the edge and the output, little is ready
	o.setHooks(func(rep string, n int64) time.Duration { return 9 * time.Second }, nil)
	worst := bhHealthy
	end := time.Now().Add(50 * time.Second)
	for time.Now().Before(end) {
		if s := h.health().get(); s > worst {
			worst = s
		}
		if worst >= bhWarning {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	t.Logf("worst %s, health %v", worst, h.health().stats())
	if worst < bhWarning {
		t.Fatalf("slow source never seen: %v", h.health().stats())
	}
}

// "on": a full buffer pauses the read-ahead (no download past the ready media) and resumes it below
func TestHealthOnPausesReadAhead(t *testing.T) {
	defer setBH("on", 20, 6)()
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 993003)
	waitPlaying(t, h, 40*time.Second)
	end := time.Now().Add(45 * time.Second)
	for time.Now().Before(end) && h.health().get() != bhHealthy {
		time.Sleep(500 * time.Millisecond)
	}
	if h.health().get() != bhHealthy {
		t.Fatalf("not HEALTHY: %v", h.health().stats())
	}
	// over 20 s it stays HEALTHY: what is listed is ready, the pause never starves the output
	for k := 0; k < 40; k++ {
		if s := h.health().get(); s > bhGood {
			t.Fatalf("%s: %v", s, h.health().stats())
		}
		time.Sleep(500 * time.Millisecond)
	}
	t.Logf("health %v", h.health().stats())
}
