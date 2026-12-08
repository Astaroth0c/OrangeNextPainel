package main

import (
	"fmt"
	"testing"
	"time"
)

// Custom profile: the DASH buffer is downloaded ahead and played as far behind live, so a source that sends nothing
// for less than the buffer never reaches the viewers; a buffer shorter than the outage freezes the picture
func TestDashBufferRidesOutStall(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	for _, c := range []struct {
		buffer int
		frozen bool
	}{{45, false}, {12, true}} {
		t.Run(fmt.Sprintf("buffer%d", c.buffer), func(t *testing.T) {
			testSettings(t, func(s *Settings) {
				s.LatencyProfile, s.DashBuffer, s.Prebuffer, s.StallTimeout = "", c.buffer, 4, 15
				applyProfile(s)
			})
			o := newCencOrigin(t, 1500)
			h := perfChannel(t, o, 9500+int64(c.buffer))
			waitPlaying(t, h, 20*time.Second)
			for end := time.Now().Add(30 * time.Second); time.Now().Before(end); time.Sleep(250 * time.Millisecond) {
				if h.health().readyMs.Load() >= int64(c.buffer-8)*1000 {
					break
				}
			}
			lp := h.lat.Load()
			behind := float64(o.edge())*cencSegS - float64(h.dashPos.Load())/90000
			ready := float64(h.health().readyMs.Load()) / 1000
			if lp.Delay != c.buffer || lp.Ahead != c.buffer || behind < float64(c.buffer)-6 || behind > float64(c.buffer)+3 {
				t.Fatalf("profile %+v, %.1f s behind the edge, want %d", *lp, behind, c.buffer)
			}
			if ready < float64(c.buffer)-8 {
				t.Fatalf("%.1f s ready before the outage, want about %d", ready, c.buffer)
			}
			fails := h.fails.Load()
			from, to := time.Now(), time.Now().Add(25*time.Second)
			o.setHooks(func(string, int64) time.Duration {
				if now := time.Now(); now.Before(to) {
					return to.Sub(now)
				}
				return 0
			}, nil)
			var frozen time.Duration
			last, since := h.dashPos.Load(), time.Now()
			for time.Now().Before(to.Add(10 * time.Second)) {
				time.Sleep(100 * time.Millisecond)
				if p := h.dashPos.Load(); p != last {
					last, since = p, time.Now()
				}
				frozen = max(frozen, time.Since(since))
			}
			t.Logf("buffer %d s: %.1f s behind, %.1f s ready, 25 s outage from %s: picture frozen %.1f s at most, %d failures",
				c.buffer, behind, ready, from.Format("15:04:05"), frozen.Seconds(), h.fails.Load()-fails)
			switch {
			case !c.frozen && (frozen > 4*time.Second || h.fails.Load() != fails):
				t.Fatalf("a %d s buffer did not ride out a 25 s outage: frozen %.1f s, %d failures", c.buffer, frozen.Seconds(), h.fails.Load()-fails)
			case c.frozen && frozen < 8*time.Second:
				t.Fatalf("a %d s buffer hid a 25 s outage (frozen %.1f s): the test does not see outages", c.buffer, frozen.Seconds())
			}
		})
	}
}

// an outage longer than the buffer + the stall timeout but shorter than the buffer's wait: the channel keeps its session
// and its position on the last picture (no restart: no new manifest / init / keys) and plays on from where it stopped
func TestDashKeepsSessionThroughOutage(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	testSettings(t, func(s *Settings) {
		s.LatencyProfile, s.DashBuffer, s.Prebuffer, s.StallTimeout = "", 30, 4, 15
		applyProfile(s)
	})
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 9601)
	ds := waitPlaying(t, h, 20*time.Second)
	for end := time.Now().Add(30 * time.Second); time.Now().Before(end) && h.health().readyMs.Load() < 22000; time.Sleep(250 * time.Millisecond) {
	}
	fails, reb := h.fails.Load(), ds.st.rebuffered.Load()
	to := time.Now().Add(50 * time.Second)
	o.setHooks(func(string, int64) time.Duration {
		if now := time.Now(); now.Before(to) {
			return to.Sub(now)
		}
		return 0
	}, nil)
	last, since := h.dashPos.Load(), time.Now()
	var resumed time.Duration
	for time.Now().Before(to.Add(15 * time.Second)) {
		time.Sleep(100 * time.Millisecond)
		if p := h.dashPos.Load(); p != last {
			if time.Since(since) > 5*time.Second && resumed == 0 && time.Now().After(to) {
				resumed = time.Since(to)
			}
			last, since = p, time.Now()
		}
	}
	t.Logf("50 s outage, 30 s buffer: %d failures, %d rebuffers, same session %v, picture back %.1f s after the source",
		h.fails.Load()-fails, ds.st.rebuffered.Load()-reb, h.dash.Load() == ds, resumed.Seconds())
	if h.fails.Load() != fails || h.dash.Load() != ds || ds.st.rebuffered.Load() == reb || resumed == 0 || resumed > 4*time.Second {
		t.Fatalf("restarted or late: %d failures, same session %v, back after %v", h.fails.Load()-fails, h.dash.Load() == ds, resumed)
	}
}
