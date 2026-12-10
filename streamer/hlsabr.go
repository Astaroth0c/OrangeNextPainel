package main

import (
	"cmp"
	"errors"
	"fmt"
	"log"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Adaptive quality for HLS sources: a master with several video qualities (a NexPanel channel giving restreamers
// every quality among them), with the rules of abr.go on what an HLS pull measures: the bandwidth of each segment
// download (one at a time), how far behind the live edge the downloads are (segments listed, not downloaded yet) and
// downloads slower than the segments last. A change goes on with the next segment number in the other quality's
// playlist (the qualities of an HLS master are numbered alike, the way players switch).

// errAbandon: a segment download given up for a lower quality (hlsABR.abandon)
var errAbandon = errors.New("abandoned for a lower quality")

type hlsABR struct {
	h        *Hub
	mu       sync.Mutex
	vars     []hlsVariant // lowest first: the top one's video codec, up to it
	l        []*dashRep   // the same qualities for stepDown / stepUp (bw, height, fps)
	k        int          // playing
	bw       bwEst
	at       time.Time
	fell     bool
	caught   bool // the downloads reached the live edge once (the 3 segments of the start are no lag)
	slow     int  // downloads in a row slower than their segment lasts
	fail     map[string]time.Time
	off      bool    // another quality is numbered differently: nothing switches on this source
	used     float64 // the bandwidth the last decision went by (bit/s, 0: none measured)
	switches atomic.Int64
}

func videoCodec(codecs string) string {
	for _, c := range strings.Split(codecs, ",") {
		if c = strings.TrimSpace(c); c != "" && supportedVideo(c) {
			return codecFam(c)
		}
	}
	return ""
}

// newHLSABR: the ladder of master up to top (the variant the channel's quality picks); nil when it has one quality
func newHLSABR(h *Hub, master, base, top string) *hlsABR {
	vs := hlsVariants(master, base)
	i := slices.IndexFunc(vs, func(v hlsVariant) bool { return v.uri == top })
	if i < 0 || vs[i].bw <= 0 {
		return nil
	}
	fam := videoCodec(vs[i].codecs)
	seen := map[string]bool{}
	var l []hlsVariant
	for _, v := range vs {
		if v.bw > 0 && v.bw <= vs[i].bw && !seen[v.uri] && (fam == "" || videoCodec(v.codecs) == "" || videoCodec(v.codecs) == fam) {
			seen[v.uri] = true
			l = append(l, v)
		}
	}
	if len(l) < 2 {
		return nil
	}
	slices.SortStableFunc(l, func(a, b hlsVariant) int { return cmp.Compare(a.bw, b.bw) })
	a := &hlsABR{h: h, vars: l, k: len(l) - 1, fail: map[string]time.Time{}}
	for _, v := range l {
		a.l = append(a.l, &dashRep{key: v.uri, kind: "video", bw: v.bw, width: v.w, height: v.h, fps: v.fps})
	}
	return a
}

func (a *hlsABR) uri() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.vars[a.k].uri
}

// reload: the quality playing in a fresh master (its addresses can carry a new token); top: what the channel's
// quality picks in it
func (a *hlsABR) reload(master, base, top string) string {
	n := newHLSABR(a.h, master, base, top)
	a.mu.Lock()
	defer a.mu.Unlock()
	if n == nil || len(n.vars) != len(a.vars) {
		return a.vars[a.k].uri // another ladder: the old addresses until it settles
	}
	a.vars, a.l = n.vars, n.l
	return a.vars[a.k].uri
}

func (a *hlsABR) failedLately(r *dashRep) bool { return time.Since(a.fail[r.key]) < abrFailFor }

// next runs after each segment (n bytes in took, its first byte after wait, lasting dur; failed: refused or lost)
// with pending segments listed after it: the quality to go to, -1 to stay
func (a *hlsABR) next(n int, wait, took, dur time.Duration, pending int, failed bool) int {
	on := a.h.adaptiveOn() // before a.mu: the hub's stats take h.mu then a.mu
	a.mu.Lock()
	defer a.mu.Unlock()
	if failed {
		a.fail[a.vars[a.k].uri] = time.Now()
	} else {
		a.bw.sampleWait(n, wait, took-wait) // one at a time: the wait for the first byte apart (hls.js)
	}
	if pending <= 1 {
		a.caught = true
	}
	if !failed && dur > 0 && took > dur {
		a.slow++
	} else if !failed {
		a.slow = 0
	}
	top := len(a.l) - 1
	if a.off {
		return -1
	}
	if !on {
		if a.k != top {
			return top // the option was turned off: back to the channel's own quality
		}
		return -1
	}
	now := time.Now()
	if a.at.IsZero() {
		a.at = now
	}
	since := now.Sub(a.at)
	if since < abrInterval && (!a.fell || since < 2*time.Second || pending < 3) {
		return -1 // right after going down, only downloads still far behind go down again at once
	}
	est, known := a.bw.estimate()
	measured := est
	est = a.bw.usable(est, dur) // what is left once each segment waited for its server
	k, want := a.k, a.k
	lag := a.caught && pending >= 2 || a.slow >= 2
	switch {
	case k > 0 && (lag || a.failedLately(a.l[k])) && (!known || float64(a.l[k].bw) > abrDown*est || a.failedLately(a.l[k])):
		want = stepDown(a.l, k, est, known) // behind the live edge and the connection (or this quality) is the cause
	case k < top && a.caught && pending <= 1 && a.slow == 0 && since >= abrUpAfter:
		up, _ := a.bw.upEstimate(abrUpAfter)
		if j := stepUp(a.l, k, a.bw.usable(up, dur), known, a.failedLately); j > k {
			want, measured = j, up
		}
	}
	if want == k {
		return -1
	}
	if a.used = 0; known {
		a.used = measured
	}
	return want
}

// abandon: the segment downloading (n of total bytes, total -1 unknown, after el, bytes coming for flow) would take
// far longer than it lasts (dur): the quality to download it again in at once, -1 to let it finish (dash.js
// AbandonRequestsRule)
func (a *hlsABR) abandon(n int, total int64, el, flow, dur time.Duration) int {
	if el < time.Second || dur <= 0 || n < 16000 {
		return -1
	}
	on := a.h.adaptiveOn()
	a.mu.Lock()
	defer a.mu.Unlock()
	if !on || a.off || a.k == 0 {
		return -1
	}
	size := float64(total)
	if total <= 0 {
		size = float64(a.l[a.k].bw) * dur.Seconds() / 8 // what its BANDWIDTH says
	}
	rate := float64(n) * 8 / max(flow, 250*time.Millisecond).Seconds()
	if el.Seconds()+max(size-float64(n), 0)*8/rate < 1.5*dur.Seconds() {
		return -1
	}
	a.bw.sample(n, flow)
	if j := stepDown(a.l, a.k, a.bw.usable(rate, dur), true); j < a.k {
		a.used = rate
		return j
	}
	return -1
}

// switched: quality j plays from now on (its playlist goes on with the next number)
func (a *hlsABR) switched(j, pending int) {
	a.mu.Lock()
	from := a.l[a.k]
	a.fell = j < a.k
	a.k, a.at, a.slow = j, time.Now(), 0
	used := a.used
	a.mu.Unlock()
	a.switches.Add(1)
	m := fmt.Sprintf("adaptive quality: %s -> %s (%d segments waiting", qLabel(from), qLabel(a.l[j]), pending)
	if used > 0 {
		m += fmt.Sprintf(", %.1f Mb/s measured", used/1e6)
	}
	m += ")"
	log.Printf("stream %d: %s", a.h.id, m)
	streamEvent(a.h.id, "info", m)
}

// misaligned: quality j's playlist does not list the next number: its qualities are not numbered alike, so nothing
// switches on this source (a jump or a repeat would show)
func (a *hlsABR) misaligned(j int) {
	a.mu.Lock()
	a.off = true
	a.mu.Unlock()
	streamEvent(a.h.id, "warning", fmt.Sprintf("adaptive quality: the %s playlist of this source is numbered differently, the quality stays", qLabel(a.l[j])))
}

// stats: on, the channel's option (h.mu held by the caller)
func (a *hlsABR) stats(on bool) map[string]any {
	if !on {
		return nil
	}
	a.mu.Lock()
	m := map[string]any{"switches": a.switches.Load(), "playing": qLabel(a.l[a.k])}
	a.mu.Unlock()
	if e, ok := a.bw.estimate(); ok {
		m["estimate_kbps"] = int64(e / 1000)
	}
	m["wait_ms"] = a.bw.waitPerSeg().Milliseconds()
	return m
}

// carry / resume: a reconnect to the same source within 2 minutes starts at the quality and bandwidth it had
func (a *hlsABR) carry(src string) abrCarry {
	e, ok := a.bw.estimate()
	if !ok || !a.h.adaptiveOn() {
		return abrCarry{}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return abrCarry{q: strconv.Itoa(a.l[a.k].bw), bw: e, wait: a.bw.waitPerSeg(), at: time.Now(), src: src}
}

func (a *hlsABR) resume(c abrCarry, src string) {
	bw, err := strconv.Atoi(c.q)
	if c.src != src || err != nil || time.Since(c.at) > 2*time.Minute || !a.h.adaptiveOn() {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.bw.seed(c.bw, c.wait)
	for j := len(a.l) - 1; j >= 0; j-- {
		if a.l[j].bw <= bw || j == 0 {
			a.k = j
			return
		}
	}
}
