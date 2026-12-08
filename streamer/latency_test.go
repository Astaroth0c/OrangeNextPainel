package main

import (
	"testing"
	"time"
)

func TestApplyProfile(t *testing.T) {
	for _, c := range []struct {
		name                 string
		delay, prebuf, ahead int
		keep                 string
	}{
		{"", 45, 7, 45, ""}, {"custom", 45, 7, 45, ""}, {"stability", 60, 10, 60, "stability"}, {"balanced", 36, 8, 36, "balanced"},
		{"low", 20, 6, 20, "low"}, {"auto", 60, 8, 60, "auto"}, {"bogus", 45, 7, 45, ""},
	} {
		s := Settings{DashBuffer: 45, DashDelay: 99, Prebuffer: 7, LatencyProfile: c.name, AheadS: 99}
		applyProfile(&s)
		if s.DashDelay != c.delay || s.Prebuffer != c.prebuf || s.AheadS != c.ahead || s.LatencyProfile != c.keep {
			t.Fatalf("%q: delay %d prebuf %d ahead %d profile %q", c.name, s.DashDelay, s.Prebuffer, s.AheadS, s.LatencyProfile)
		}
	}
}

// auto: starts balanced; trouble since the last pick -> one step further back (up to stability); 30 min clean -> one
// step closer (down to low); a WARNING restarts the clean run
func TestAutoProfile(t *testing.T) {
	a := &autoHist{}
	a.level.Store(1)
	t0 := time.Now()
	a.okAt.Store(t0.Unix())
	at := func(m float64) time.Time { return t0.Add(time.Duration(m * float64(time.Minute))) }
	if p := a.pick(at(0)); p.Name != "balanced" {
		t.Fatalf("first pick %s", p.Name)
	}
	a.note(bhCritical, at(1))
	if p := a.pick(at(2)); p.Name != "stability" {
		t.Fatalf("after trouble %s", p.Name)
	}
	if p := a.pick(at(3)); p.Name != "stability" {
		t.Fatalf("no new trouble, not 30 min clean: %s", p.Name)
	}
	a.note(bhCritical, at(4))
	if p := a.pick(at(5)); p.Name != "stability" {
		t.Fatalf("stays at the top: %s", p.Name)
	}
	if p := a.pick(at(36)); p.Name != "balanced" {
		t.Fatalf("30 min clean: %s", p.Name)
	}
	a.note(bhWarning, at(50))
	if p := a.pick(at(70)); p.Name != "balanced" {
		t.Fatalf("warning restarted the clean run: %s", p.Name)
	}
	if p := a.pick(at(81)); p.Name != "low" {
		t.Fatalf("30 min clean again: %s", p.Name)
	}
	if p := a.pick(at(200)); p.Name != "low" {
		t.Fatalf("stays at the bottom: %s", p.Name)
	}
}

// a channel's pull takes the profile's delay: the output runs that far behind the source's live edge
func TestProfileDelayApplied(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	setMu.Lock()
	old := set
	set.LatencyProfile = "low"
	applyProfile(&set)
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 9401)
	waitPlaying(t, h, 20*time.Second)
	time.Sleep(8 * time.Second)
	behind := float64(o.edge())*cencSegS - float64(h.dashPos.Load())/90000
	lp := h.lat.Load()
	t.Logf("low profile: output %.1f s behind the edge, %+v, health %v", behind, *lp, h.health().stats())
	if lp.Name != "low" || behind > 20 || behind < 6 {
		t.Fatalf("output %.1f s behind (profile %+v)", behind, *lp)
	}
}
