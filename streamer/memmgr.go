package main

import (
	"sync"
	"sync/atomic"
	"time"
)

// Memory manager: every running channel's RAM is accounted (TS ring, HLS segments, DASH read-ahead, HLS renditions).
// Settings > mem_adaptive (off by default): channels nobody reads go to a low-memory standby (small ring, short
// read-ahead) and come back at once when a viewer arrives, a watched channel's ring follows its bitrate. Settings >
// stream_mem_limit_mb (0 = none): past it the read-ahead of channels without viewers is cut first, then the others'.
// It runs in the janitor's 1 s tick: no goroutine, no lock on the streaming paths (per-channel atomics, summed once a
// second).

const (
	ringMin     = 2 << 20
	ringMax     = 64 << 20
	ringActiveS = 24 // seconds of TS a channel being watched keeps (at least ringSize)
	standbyIdle = 2 * time.Minute
)

var (
	memTotal   atomic.Int64 // RAM of the channels (last tick)
	memLimitB  atomic.Int64 // the limit applied (bytes)
	memLevel   atomic.Int32 // 0 normal, 1 above 90 % (channels without viewers cut), 2 above 100 % (all cut)
	memStandby atomic.Int32 // channels in standby
	ringPools  sync.Map     // size -> *sync.Pool (rings of the sizes in use)
)

func getRing(n int) []byte {
	if n == ringSize {
		return *(ringPool.Get().(*[]byte))
	}
	p, _ := ringPools.LoadOrStore(n, &sync.Pool{New: func() any { b := make([]byte, n); return &b }})
	return *(p.(*sync.Pool).Get().(*[]byte))
}

func putRing(b []byte) {
	if len(b) == ringSize {
		ringPool.Put(&b)
		return
	}
	if p, ok := ringPools.Load(len(b)); ok {
		p.(*sync.Pool).Put(&b)
	}
}

func adaptiveOn() bool { return cfg().Adaptive }

// ringFor: ring size for `sec` seconds of this channel's bitrate, in MB steps
func ringFor(bps float64, sec float64, lo, hi int) int {
	n := int(bps / 8 * sec)
	n = (n + 1<<20 - 1) &^ (1<<20 - 1)
	return min(max(n, lo), hi)
}

// resize (any time): the ring gets n bytes, keeping the newest data at the same absolute offsets; readers further
// behind than the new size resync like any slow reader
func (h *Hub) resize(n int) {
	h.rmu.Lock()
	defer h.rmu.Unlock()
	if h.stopped || n == len(h.buf) || n <= 0 {
		return
	}
	old, nb := h.buf, getRing(n)
	keep := min(h.w, int64(len(old)), int64(n))
	for off := h.w - keep; off < h.w; {
		so, do := off%int64(len(old)), off%int64(n)
		k := min(h.w-off, int64(len(old))-so, int64(n)-do)
		copy(nb[do:do+k], old[so:so+k])
		off += k
	}
	h.buf = nb
	putRing(old)
}

// join: a viewer reads the ring now; a channel in standby gets its full ring back first
func (h *Hub) join() {
	h.viewers.Add(1)
	h.readAt.Store(time.Now().Unix())
	if h.standby.Load() {
		h.wakeFromStandby()
	}
}

func (h *Hub) wakeFromStandby() {
	h.standby.Store(false)
	h.mu.Lock()
	bps := h.bps
	h.mu.Unlock()
	h.resize(max(ringSize, ringFor(bps, ringActiveS, ringSize, ringMax)))
	memStandby.Add(-1)
}

// grow: a watched channel whose bitrate needs more than the default ring gets ringActiveS seconds (up to ringMax)
func (h *Hub) grow() {
	h.mu.Lock()
	bps := h.bps
	h.mu.Unlock()
	want := ringFor(bps, ringActiveS, ringSize, ringMax)
	h.rmu.RLock()
	n := len(h.buf)
	h.rmu.RUnlock()
	if want >= n+4<<20 {
		h.resize(want)
	}
}

// idle: nobody reads this channel (TS ring, HLS, relays, recordings) for standbyIdle
func (h *Hub) idle(now time.Time) bool {
	if h.viewers.Load() > 0 || now.Unix()-h.readAt.Load() < int64(standbyIdle/time.Second) || h.recCount() > 0 {
		return false
	}
	if ds := h.dash.Load(); ds != nil && now.UnixMilli()-ds.hlsAt.Load() < standbyIdle.Milliseconds() {
		return false
	}
	return now.Unix()-h.seg.hlsAt.Load() >= int64(standbyIdle/time.Second)
}

// memNow: the channel's RAM now
func (h *Hub) memNow() int64 {
	h.rmu.RLock()
	n := int64(len(h.buf))
	h.rmu.RUnlock()
	n += h.seg.bytes()
	if ds := h.dash.Load(); ds != nil {
		n += ds.cacheBytes.Load() + ds.rendN.Load()
	}
	return n
}

// aheadCap: the read-ahead this channel may use now (0: no cap): standby or memory pressure
func (h *Hub) aheadCap() time.Duration { return time.Duration(h.capMs.Load()) * time.Millisecond }

// standbyAhead: read-ahead of a channel nobody watches: what a new viewer's prebuffer needs, plus a margin
func standbyAhead() time.Duration { return time.Duration(max(cfg().Prebuffer, 2)+6) * time.Second }

// memGovern (janitor tick): accounting, standby in and out, limit
func memGovern(now time.Time) {
	hubsMu.RLock()
	hs := make([]*Hub, 0, len(hubs))
	for _, h := range hubs {
		hs = append(hs, h)
	}
	hubsMu.RUnlock()
	var total int64
	standby := adaptiveOn()
	for _, h := range hs {
		if standby && !h.standby.Load() && h.idle(now) {
			h.standby.Store(true)
			memStandby.Add(1)
			h.mu.Lock()
			bps := h.bps
			h.mu.Unlock()
			if bps > 0 {
				h.resize(ringFor(bps, float64(max(cfg().Prebuffer, 2)+6), ringMin, ringSize))
			}
		} else if h.standby.Load() && (!standby || !h.idle(now)) {
			h.wakeFromStandby()
		} else if standby && h.viewers.Load() > 0 {
			h.grow()
		}
		total += h.memNow()
	}
	memTotal.Store(total)
	limit := int64(cfg().MemLimitMB) << 20
	memLimitB.Store(limit)
	lvl := memLevel.Load()
	switch {
	case limit <= 0:
		lvl = 0
	case total > limit:
		lvl = 2
	case total > limit*9/10:
		lvl = max(lvl, 1)
	case total < limit*8/10:
		lvl = 0
	}
	memLevel.Store(lvl)
	for _, h := range hs {
		var c time.Duration
		watched := !h.standby.Load() && !h.idle(now)
		switch {
		case h.standby.Load(), lvl >= 1 && !watched:
			c = standbyAhead()
		case lvl >= 2:
			c = aheadWin() / 2
		}
		h.capMs.Store(c.Milliseconds())
	}
}

func memInfo() map[string]any {
	return map[string]any{"streams": memTotal.Load(), "streams_limit": memLimitB.Load(), "pressure": memLevel.Load(), "standby": memStandby.Load()}
}
