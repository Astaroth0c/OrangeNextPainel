package main

import (
	"cmp"
	"context"
	"fmt"
	"log"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// Adaptive quality (channel option, DASH with several video qualities), aligned on the players:
//   - bandwidth estimate: Shaka's (two EWMAs weighted by download time, half-lives 2 s / 5 s, the lower one wins,
//     trusted after 128 KB; samples under 16 KB ignored), fed by the video segments downloaded
//   - choice: Shaka SimpleAbrManager (a quality fits when its bitrate is at most 0.95 x the estimate to stay, 0.85 x to
//     go up), at least 8 s between two changes (switchInterval); never up to a lower frame rate (hls.js), and down
//     from 60 fps to a quality keeping 60 fps first when the source has one that fits (stepDown)
//   - buffer rules (ExoPlayer AdaptiveTrackSelection, dash.js InsufficientBufferRule): down only while the buffer
//     empties under half its target, up only with a full healthy buffer, a minute after the last change, never to a
//     quality whose downloads failed in that minute (ExoPlayer excludes a failing track for 60 s)
//   - like every player, what is already downloaded (or downloading) plays as it is: the new quality starts with the
//     first segment not asked yet, on the same session, clock and audio; only the adaptation set of the channel's own
//     quality is used (no codec change), never above that quality
const (
	abrDown = 0.95
	abrUp   = 0.85
)

var abrInterval, abrUpAfter = 8 * time.Second, time.Minute

type ewma struct{ alpha, est, total float64 }

func newEwma(halfLife float64) ewma { return ewma{alpha: math.Exp(math.Log(0.5) / halfLife)} }

func (e *ewma) add(w, v float64) {
	a := math.Pow(e.alpha, w)
	e.est = v*(1-a) + a*e.est
	e.total += w
}

func (e *ewma) get() float64 { return e.est / (1 - math.Pow(e.alpha, e.total)) }

type bwEst struct {
	mu         sync.Mutex
	fast, slow ewma
	bytes      int64
}

func (b *bwEst) sample(n int, took time.Duration) {
	if n < 16000 || took <= 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.fast.alpha == 0 {
		b.fast, b.slow = newEwma(2), newEwma(5)
	}
	w, v := took.Seconds(), float64(n)*8/took.Seconds()
	b.fast.add(w, v)
	b.slow.add(w, v)
	b.bytes += int64(n)
}

// estimate in bit/s (false until 128 KB were measured)
func (b *bwEst) estimate() (float64, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.bytes < 128000 {
		return 0, false
	}
	return min(b.fast.get(), b.slow.get()), true
}

// qStep: from that time on (90 kHz) the video plays in quality q ("" = the channel's own quality)
type qStep struct {
	q    string
	from int64
}

// ladderOf: the qualities of top's adaptation set up to top, lowest first
func ladderOf(reps []*dashRep, top *dashRep) []*dashRep {
	set, _, _ := strings.Cut(top.key, "/")
	var l []*dashRep
	for _, r := range hlsVideo(reps) {
		if s, _, _ := strings.Cut(r.key, "/"); s == set && r.bw <= top.bw {
			l = append(l, r)
		}
	}
	slices.SortStableFunc(l, func(a, b *dashRep) int { return cmp.Compare(a.bw, b.bw) })
	return l
}

// ladderLocked (d.mu held): the ladder without the qualities whose picture cannot be decrypted (players drop the
// variants without a usable key); their init is asked once, in the background
func (d *dashSession) ladderLocked(reps []*dashRep, top *dashRep) []*dashRep {
	l := ladderOf(reps, top)
	if d.keys.empty() {
		return l
	}
	return slices.DeleteFunc(l, func(r *dashRep) bool { return r != top && !d.usableLocked(r) })
}

func (d *dashSession) usableLocked(r *dashRep) bool {
	e, ok := d.inits[r.initKey()]
	if !ok {
		go func() {
			ctx, cancel := context.WithCancel(d.ctx)
			cancel() // starts the download only
			d.initTracks(ctx, r)
		}()
		return false
	}
	select {
	case <-e.done:
	default:
		return false
	}
	if e.err != nil {
		return false
	}
	for _, tr := range e.tracks {
		if tr.enc != nil && d.keys.key(tr.enc.kid) == nil {
			return false
		}
	}
	return true
}

// failedLately: a download of this quality failed within abrUpAfter (ExoPlayer excludes a failing track for 60 s)
func (d *dashSession) failedLately(r *dashRep) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return time.Since(d.vfail[r.key]) < abrUpAfter
}

func (d *dashSession) hasSteps() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.steps) > 0
}

func levelIn(l []*dashRep, q string) int {
	if q == "" {
		return len(l) - 1
	}
	return max(pickQuality(dashQualities(l), q), 0)
}

func levelID(l []*dashRep, k int) string { return qualityIDs(dashQualities(l))[k] }

// levelAtLocked (d.mu held): the quality asked for the media at t
func (d *dashSession) levelAtLocked(t int64) string {
	q := ""
	for _, s := range d.steps {
		if s.from > t {
			break
		}
		q = s.q
	}
	return q
}

// segAt: the segment of r starting at t (90 kHz, within half a millisecond)
func (r *dashRep) segAt(t int64) (dashSeg, bool) {
	i := sort.Search(len(r.segs), func(i int) bool { return r.at90(r.segs[i].t) >= t-45 })
	if i < len(r.segs) && r.at90(r.segs[i].t) <= t+45 {
		return r.segs[i], true
	}
	return dashSeg{}, false
}

// mixLocked (d.mu held): the representation and segment of ladder l to play at the time of sg (top's), after the
// quality steps
func (d *dashSession) mixLocked(l []*dashRep, top *dashRep, sg dashSeg) (*dashRep, dashSeg) {
	t := top.at90(sg.t)
	q := d.levelAtLocked(t)
	if q == "" {
		return top, sg
	}
	if r := l[levelIn(l, q)]; r != top {
		if s, ok := r.segAt(t); ok {
			return r, s
		}
	}
	return top, sg
}

// stepTo: quality q from `from` on; a later step already planned gives way
func (d *dashSession) stepTo(q string, from int64) {
	d.mu.Lock()
	for len(d.steps) > 0 && d.steps[len(d.steps)-1].from >= from {
		d.steps = d.steps[:len(d.steps)-1]
	}
	d.steps = append(d.steps, qStep{q, from})
	clear(d.lines)
	d.mu.Unlock()
}

// firstNotReady: start of the first lead segment from i on not downloaded (nor downloading, unless abandon): where a
// new quality starts
func (d *dashSession) firstNotReady(lead []piece, i int, abandon bool) int64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.firstNotReadyLocked(lead, i, abandon)
}

func (d *dashSession) firstNotReadyLocked(lead []piece, i int, abandon bool) int64 {
	if i >= len(lead) {
		return lead[len(lead)-1].end
	}
	for n := i; n < len(lead); n++ {
		if st, _, _ := d.readyLocked(lead[n]); st == segPending || st == segFailed || abandon && st == segInflight {
			return lead[n].start
		}
	}
	return lead[len(lead)-1].end
}

// abrNow (d.mu not held): the ladder of the period at pc (qualities it can decrypt), the level of new downloads, the
// level playing at pc, how many qualities the source has
func (d *dashSession) abrNow(pc piece) ([]*dashRep, int, int, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range d.periods {
		if p.start != pc.rep.pstart {
			continue
		}
		top := selVideo(p.reps, d.video())
		if top == nil {
			return nil, 0, 0, 0
		}
		l := d.ladderLocked(p.reps, top)
		next := ""
		if n := len(d.steps); n > 0 {
			next = d.steps[n-1].q
		}
		play := slices.Index(l, pc.rep)
		if play < 0 {
			play = levelIn(l, d.levelAtLocked(pc.start))
		}
		// the steps behind the playhead are history
		for len(d.steps) > 1 && d.steps[1].from <= pc.start {
			d.steps = d.steps[1:]
		}
		if len(d.steps) == 1 && d.steps[0].q == "" && d.steps[0].from <= pc.start {
			d.steps = nil // back on the channel's own quality for good
		}
		return l, levelIn(l, next), play, len(ladderOf(p.reps, top))
	}
	return nil, 0, 0, 0
}

func qLabel(r *dashRep) string {
	s := fmt.Sprintf("%dp", r.height)
	if r.fps > 0 {
		s += fmt.Sprintf("%.0f", r.fps)
	}
	return s
}

// adapt runs as each lead piece leaves (after the buffer health measure)
func (p *dashPull) adapt(lead []piece, pc piece, st bhState, win time.Duration) {
	ds := p.ds
	i := nextPiece(lead, pc.start)
	if i >= len(lead) || p.o == nil || p.o.paceWall.IsZero() {
		return
	}
	on := p.h.adaptiveOn()
	if !on && !ds.hasSteps() {
		ds.abrOn.Store(false)
		return
	}
	l, k, play, all := ds.abrNow(lead[i])
	ds.abrOn.Store(on && all > 1)
	if len(l) > 0 {
		ds.abrPlay.Store(qLabel(l[min(play, len(l)-1)]))
	}
	if !on {
		if k != len(l)-1 && len(l) > 0 { // the option was turned off: back to the channel's own quality
			ds.stepTo("", ds.firstNotReady(lead, i, false))
		}
		return
	}
	if len(l) < 2 {
		if all < 2 && !p.abrOne {
			p.abrOne = true
			streamEvent(p.h.id, "info", "adaptive quality: this source has one video quality, nothing to adapt")
		}
		return // or the other qualities' keys are not known (yet)
	}
	now := time.Now()
	if p.abrAt.IsZero() {
		p.abrAt = now
	}
	if now.Sub(p.abrAt) < abrInterval {
		return
	}
	hl := p.h.health()
	ready := time.Duration(hl.readyMs.Load()) * time.Millisecond
	full := min(win, time.Duration(hl.listedMs.Load())*time.Millisecond)
	if full <= 0 {
		return
	}
	sd := time.Duration(pc.end-pc.start) * time.Second / 90000
	est, known := ds.bw.estimate()
	want := k
	switch {
	case k > 0 && ready < full/2 && (st == bhWarning || st == bhCritical || hl.tauX100.Load() < 90):
		want = stepDown(l, k, est, known) // the buffer empties
	case k < len(l)-1 && st == bhHealthy && ready >= full-2*sd && now.Sub(p.abrAt) >= abrUpAfter:
		if j := stepUp(l, k, est, known, ds.failedLately); j > k {
			want = j
		}
	}
	if want == k {
		return
	}
	q := ""
	if want < len(l)-1 {
		q = levelID(l, want)
	}
	// down: what is downloading in the quality that cannot keep up is not waited for (dash.js AbandonRequestsRule)
	ds.stepTo(q, ds.firstNotReady(lead, i, want < k))
	p.abrAt = now
	ds.abrSwitches.Add(1)
	m := fmt.Sprintf("adaptive quality: %s -> %s (buffer %.0f s of %.0f s", qLabel(l[k]), qLabel(l[want]), ready.Seconds(), full.Seconds())
	if known {
		m += fmt.Sprintf(", %.1f Mb/s measured", est/1e6)
	}
	m += ")"
	log.Printf("stream %d: %s", p.h.id, m)
	streamEvent(p.h.id, "info", m)
}

// highFPS: 48 frames/s or more (50, 59.94, 60)
func highFPS(r *dashRep) bool { return r.fps >= 48 }

// lowerFPS: r's frame rate is clearly under cur's (both known)
func lowerFPS(cur, r *dashRep) bool { return cur.fps > 0 && r.fps > 0 && r.fps < cur.fps*0.9 }

// stepDown: the quality to go down to from l[k]: the best one under it the measured bandwidth carries (one step at
// least, the lowest when none does). From a high frame rate, a quality keeping it comes first when one fits and keeps
// 2/3 of the height of the other choice (1080p60 -> 720p60 or 540p60 before 720p30, never 360p60 before 720p30)
func stepDown(l []*dashRep, k int, est float64, known bool) int {
	fits := func(j int) bool { return !known || float64(l[j].bw) <= abrDown*est }
	best, keep := 0, -1
	for j := k - 1; j >= 0; j-- {
		if fits(j) {
			best = j
			break
		}
	}
	for j := k - 1; j >= 0 && highFPS(l[k]); j-- {
		if fits(j) && (highFPS(l[j]) || l[j].fps == 0) {
			keep = j
			break
		}
	}
	if keep >= 0 && keep != best && 3*l[keep].height >= 2*l[best].height {
		return keep
	}
	return best
}

// stepUp: the quality to go up to from l[k] (-1: none): the best one above it the measured bandwidth carries (one
// step without a measure), never one whose downloads failed lately (ExoPlayer track exclusion) nor one of a lower
// frame rate (hls.js findBestLevel)
func stepUp(l []*dashRep, k int, est float64, known bool, failed func(*dashRep) bool) int {
	up := -1
	for j := k + 1; j < len(l); j++ {
		if lowerFPS(l[k], l[j]) || failed(l[j]) {
			continue
		}
		if known && abrUp*est < float64(l[j].bw) {
			break // the ones above cost more still
		}
		up = j
		if !known {
			break
		}
	}
	return up
}

func (h *Hub) adaptiveOn() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cfg.Tracks.Adaptive
}

func (d *dashSession) abrStats() map[string]any {
	if !d.abrOn.Load() {
		return nil
	}
	m := map[string]any{"switches": d.abrSwitches.Load(), "playing": d.abrPlay.Load()}
	if e, ok := d.bw.estimate(); ok {
		m["estimate_kbps"] = int64(e / 1000)
	}
	return m
}
