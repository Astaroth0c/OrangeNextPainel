package main

import (
	"testing"
	"time"
)

// the speed is ffmpeg's: media time sent since the connection / real time since then
func TestSpeedMeter(t *testing.T) {
	var m speedMeter
	t0 := time.Now()
	up := t0.Add(-time.Minute) // connected a minute ago: past its first burst
	at := func(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }
	sp := 0.0
	for i := 0; i <= 4; i++ { // 20 s at real time
		sp = m.tick(at(float64(5*i)), int64(i)*5*90000, true, up)
	}
	if sp < 0.99 || sp > 1.01 {
		t.Fatalf("real time: %.3f", sp)
	}
	pts := int64(4 * 5 * 90000)
	for i := 5; i <= 8; i++ { // 20 s at half speed: (20 + 10) / 40
		pts += 5 * 90000 / 2
		sp = m.tick(at(float64(5*i)), pts, true, up)
	}
	if sp < 0.74 || sp > 0.76 {
		t.Fatalf("slow source: %.3f", sp)
	}
	// a jump of the source clock (forward hours, or backwards) is left out
	sp = m.tick(at(45), pts+3*3600*90000, true, up)
	if sp < 0.74 || sp > 0.76 {
		t.Fatalf("clock jump counted: %.3f", sp)
	}
	pts += 3 * 3600 * 90000
	if sp = m.tick(at(50), pts-90000*3600, true, up); sp < 0.74 || sp > 0.76 {
		t.Fatalf("backwards jump counted: %.3f", sp)
	}
	pts -= 90000 * 3600
	// across the 33-bit wrap at real time
	m = speedMeter{}
	w := int64(1<<33) - 2*90000
	for i := 0; i <= 3; i++ {
		sp = m.tick(at(float64(5*i)), (w+int64(i)*5*90000)&(1<<33-1), true, up)
	}
	if sp < 0.99 || sp > 1.01 {
		t.Fatalf("wrap: %.3f", sp)
	}
	// a new connection starts again, measured once its first burst is past
	re := at(20)
	if sp = m.tick(re, pts, true, re); sp != 0 {
		t.Fatalf("reconnect not reset: %.3f", sp)
	}
	if sp = m.tick(at(25), pts+60*90000, true, re); sp != 0 {
		t.Fatalf("the first burst of a connection counted: %.3f", sp)
	}
}

// what used to hide the speed on LB10: an HLS source whose segment comes late (no data for a moment) and sources
// sending 10-13x faster than real time (taken for clock jumps)
func TestSpeedAlwaysShown(t *testing.T) {
	t0 := time.Now()
	at := func(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }
	up := t0.Add(-time.Minute)
	var m speedMeter
	pts, sp := int64(0), 0.0
	for i := 0; i <= 12; i++ { // HLS: a 10 s segment every 10 s, one of them 14 s late (offline for a moment)
		online := i != 6
		if i%2 == 0 && i != 6 {
			pts += 10 * 90000
		}
		if i == 7 {
			pts += 10 * 90000
		}
		sp = m.tick(at(float64(5*i)), pts, online, up)
		if i == 6 && sp != 0 {
			t.Fatalf("offline: hidden, %.2f", sp)
		}
	}
	if sp < 0.9 || sp > 1.1 {
		t.Fatalf("HLS speed after a late segment: %.2f", sp)
	}
	m = speedMeter{}
	for i := 0; i <= 6; i++ { // 12x real time all along
		sp = m.tick(at(float64(5*i)), int64(i)*60*90000, true, up)
	}
	if sp < 11.9 || sp > 12.1 {
		t.Fatalf("a source 12x faster than real time: %.2f", sp)
	}
}

// a live ClearKey channel shows about 1x in its stats
func TestSpeedInStats(t *testing.T) {
	o := newCencOrigin(t, 1500)
	h := perfChannel(t, o, 995001)
	waitPlaying(t, h, 40*time.Second)
	var sp any
	for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(time.Second) {
		if sp = h.stats(0)["speed"]; sp != nil && time.Since(end.Add(-40*time.Second)) > 25*time.Second {
			break
		}
	}
	v, ok := sp.(float64)
	if !ok || v < 0.85 || v > 1.5 {
		t.Fatalf("speed %v", sp)
	}
	t.Logf("speed %.2fx", v)
}

// the bitrate of a source sending its 6 s HLS segments at once: its bitrate at every tick, never 0 between two
// segments (seen on LB10: ICI channels at 0 kb/s one tick in two); paced sources and sources without timestamps too
func TestRateMeter(t *testing.T) {
	t0 := time.Now()
	at := func(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }
	const rate = 5e6
	near := func(v float64) bool { return v > rate*0.97 && v < rate*1.03 }
	var m rateMeter
	var bytes int64
	pts := int64(-1)
	seg := 0
	for i := 0; i <= 24; i++ { // 2 min, ticks every 5 s, a segment lands every 6 s
		now := float64(5 * i)
		for float64(6*seg+1) <= now {
			bytes += 6 * rate / 8
			pts = (int64(6*seg+6)*90000 - 3600) & (1<<33 - 1)
			seg++
		}
		if v := m.tick(at(now), bytes, pts); i >= 3 && !near(v) {
			t.Fatalf("HLS bursts, tick %d: %.0f b/s", i, v)
		}
	}
	m = rateMeter{}
	for i := 0; i <= 6; i++ { // paced, no timestamps (radio, unknown stream): wall time
		if v := m.tick(at(float64(5*i)), int64(i)*5*rate/8, -1); i >= 1 && !near(v) {
			t.Fatalf("paced without timestamps, tick %d: %.0f b/s", i, v)
		}
	}
	last := int64(6) * 5 * rate / 8
	v := m.tick(at(35), last, -1)
	if !near(v) {
		t.Fatalf("a 5 s gap must keep the bitrate: %.0f", v)
	}
	if v = m.tick(at(55), last, -1); v != 0 {
		t.Fatalf("nothing received for 20 s must show 0: %.0f", v)
	}
	// a clock jump (another source) falls back to wall time
	m = rateMeter{}
	m.tick(at(0), 0, 90000)
	if v = m.tick(at(5), 5*rate/8, 90000+3*3600*90000); !near(v) {
		t.Fatalf("clock jump: %.0f", v)
	}
}
