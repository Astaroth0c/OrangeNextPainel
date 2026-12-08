package main

import (
	"sync"
	"sync/atomic"
	"time"
)

// Latency profiles (Settings > latency_profile). "" (default) keeps dash_buffer_s / client_prebuffer_s as set: the
// buffer is downloaded ahead and played as far behind live. "auto": each DASH channel gets one of the three when its pull starts (a start or a
// reconnect, never in the middle of a stream: going further back would stall the viewers, coming closer would skip
// media), from its buffer health: one step up after a CRITICAL in the last 30 min, one step down after 30 min
// without a WARNING.
type latProfile struct {
	Name                 string
	Delay, Prebuf, Ahead int // seconds
}

var latProfiles = map[string]latProfile{
	"stability": {"stability", 60, 10, 60},
	"balanced":  {"balanced", 36, 8, 36},
	"low":       {"low", 20, 6, 20},
}

var autoLevels = [...]string{"low", "balanced", "stability"}

const autoWindow = 30 * time.Minute

// applyProfile (settings ingestion): a named profile sets the delay, prebuffer and read-ahead of every channel;
// auto keeps the widest window (per channel the pull picks its level); custom: the DASH buffer is both
func applyProfile(s *Settings) {
	if lp, ok := latProfiles[s.LatencyProfile]; ok {
		s.DashDelay, s.Prebuffer, s.AheadS = lp.Delay, lp.Prebuf, lp.Ahead
	} else if s.LatencyProfile == "auto" {
		s.DashDelay, s.Prebuffer, s.AheadS = 60, 8, 60
	} else {
		s.LatencyProfile = ""
		s.DashDelay, s.AheadS = s.DashBuffer, s.DashBuffer
	}
}

// aheadWin: read-ahead of the settings (profile) or the default
func aheadWin() time.Duration {
	if a := cfg().AheadS; a > 0 {
		return time.Duration(a) * time.Second
	}
	return readAhead
}

type autoHist struct {
	mu          sync.Mutex   // serialises picks (a pull start: rare)
	level       atomic.Int32 // index in autoLevels
	badAt, okAt atomic.Int64 // last CRITICAL (unix), start of the run without WARNING (unix)
	picked      atomic.Int64 // when the level was last picked (unix)
}

var autoH sync.Map // channel id -> *autoHist

func autoFor(id int64) *autoHist {
	if a, ok := autoH.Load(id); ok {
		return a.(*autoHist)
	}
	a := &autoHist{}
	a.level.Store(1)
	a.okAt.Store(time.Now().Unix())
	v, _ := autoH.LoadOrStore(id, a)
	return v.(*autoHist)
}

// pick (pull start): the channel's level now
func (a *autoHist) pick(now time.Time) latProfile {
	a.mu.Lock()
	defer a.mu.Unlock()
	l, t := a.level.Load(), now.Unix()
	switch {
	case a.badAt.Load() > a.picked.Load() && t-a.badAt.Load() < int64(autoWindow/time.Second):
		l = min(l+1, int32(len(autoLevels)-1)) // trouble since the last pick: further back
	case bhMode() != "off" && t-a.okAt.Load() >= int64(autoWindow/time.Second):
		l = max(l-1, 0)
		a.okAt.Store(t)
	}
	a.level.Store(l)
	a.picked.Store(t)
	return latProfiles[autoLevels[l]]
}

// note (each health measurement): CRITICAL and worse marks trouble, WARNING restarts the clean run
func (a *autoHist) note(st bhState, now time.Time) {
	if st >= bhCritical {
		a.badAt.Store(now.Unix())
	}
	if st >= bhWarning {
		a.okAt.Store(now.Unix())
	}
}

// latencyFor (pull start): delay, prebuffer and read-ahead of this channel
func latencyFor(id int64) latProfile {
	if cfg().LatencyProfile == "auto" {
		return autoFor(id).pick(time.Now())
	}
	return latProfile{Name: cfg().LatencyProfile, Delay: dashDelay(), Prebuf: cfg().Prebuffer, Ahead: int(aheadWin() / time.Second)}
}
