package main

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// Field check of the DASH engine on a real source, without the panel:
// NP_FIELD_MPD=<url> NP_FIELD_KEYS=<kid:key,...> NP_FIELD_SECS=600 NP_FIELD_ADDR=127.0.0.1:18990 [NP_FIELD_UA=..] go test -run TestDashField
// the TS output is served at http://NP_FIELD_ADDR/live.ts (watch it with stream_probe.py); the engine stats are logged every 30 s
func TestDashField(t *testing.T) {
	src := os.Getenv("NP_FIELD_MPD")
	if src == "" {
		t.Skip("no NP_FIELD_MPD")
	}
	secs, _ := strconv.Atoi(os.Getenv("NP_FIELD_SECS"))
	h := testHub()
	testSettings(t, func(s *Settings) {
		s.StallTimeout, s.Prebuffer = 15, 10 // prod defaults (testHub uses short ones)
		if d, err := strconv.Atoi(os.Getenv("NP_FIELD_DELAY")); err == nil {
			s.DashDelay = d
		}
	})
	c := Content{ID: 1, Sources: []string{src}, DRMKeys: os.Getenv("NP_FIELD_KEYS"), UserAgent: os.Getenv("NP_FIELD_UA"), Enabled: true}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(secs)*time.Second)
	defer cancel()
	go http.ListenAndServe(os.Getenv("NP_FIELD_ADDR"), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.rmu.RLock()
		off := h.w - h.w%188
		h.rmu.RUnlock()
		w.Header().Set("Content-Type", "video/mp2t")
		for r.Context().Err() == nil {
			h.rmu.RLock()
			end := h.w
			var b []byte
			for off < end {
				i := off % int64(ringSize)
				n := min(end-off, int64(ringSize)-i)
				b = append(b, h.buf[i:i+n]...)
				off += n
			}
			h.rmu.RUnlock()
			if len(b) > 0 {
				if _, err := w.Write(b); err != nil {
					return
				}
				w.(http.Flusher).Flush()
			}
			time.Sleep(50 * time.Millisecond)
		}
	}))
	chk := &tsCheck{t0: time.Now()}
	go func() {
		var off int64
		for n := 0; ctx.Err() == nil; n++ {
			time.Sleep(100 * time.Millisecond)
			h.rmu.RLock()
			end := h.w
			var b []byte
			for off < end {
				i := off % int64(ringSize)
				k := min(end-off, int64(ringSize)-i)
				b = append(b, h.buf[i:i+k]...)
				off += k
			}
			h.rmu.RUnlock()
			chk.feed(b, time.Now())
			if n%300 == 299 {
				st := map[string]any{}
				if ds := h.dash.Load(); ds != nil {
					st = ds.stats()
				}
				j, _ := json.Marshal(st)
				t.Logf("%s %s engine=%s", time.Now().Format("15:04:05"), chk.summary(), j)
			}
		}
	}()
	for ctx.Err() == nil {
		start := time.Now()
		err := h.pull(ctx, src, &c, func() { t.Logf("%s data flowing", time.Now().Format("15:04:05")) })
		if ctx.Err() != nil {
			break
		}
		t.Logf("%s pull ended after %s: %v (reconnecting)", time.Now().Format("15:04:05"), time.Since(start).Round(time.Second), err)
		time.Sleep(time.Second)
	}
	t.Logf("done, bytes=%d tracks=%v", h.w, h.tracks.Load())
	t.Logf("FINAL %s %s", os.Getenv("NP_FIELD_ID"), chk.summary())
}

// tsCheck watches the TS output like a player would: continuity counters, video DTS / audio PTS going back or
// jumping, audio holes, and a player buffer (plays after 2 s of media, stalls when empty, resumes at 2 s)
type tsCheck struct {
	t0                    time.Time
	rest                  []byte
	cc                    map[uint16]int
	pes                   map[uint16][]byte
	ccErr, vBack, vJump   int
	aBack, aHole          int
	lastV, lastA, aDur    int64
	media, played, stallS float64
	playing, started      bool
	stalls                int
	lastWall              time.Time
	events                []string
	vFrames, aFrames      int
	maxSync               float64
}

func (c *tsCheck) event(w time.Time, f string, a ...any) {
	if len(c.events) < 40 {
		c.events = append(c.events, fmt.Sprintf("%.0fs ", w.Sub(c.t0).Seconds())+fmt.Sprintf(f, a...))
	}
}

func (c *tsCheck) feed(b []byte, now time.Time) {
	if c.cc == nil {
		c.cc, c.pes, c.lastV, c.lastA = map[uint16]int{}, map[uint16][]byte{}, -1, -1
	}
	// player clock
	if !c.lastWall.IsZero() && c.playing {
		c.played += now.Sub(c.lastWall).Seconds()
		if c.played >= c.media {
			c.played, c.playing = c.media, false
			c.stalls++
			c.event(now, "stall")
		}
	} else if !c.lastWall.IsZero() && c.started {
		c.stallS += now.Sub(c.lastWall).Seconds()
	}
	c.lastWall = now
	b = append(c.rest, b...)
	i := 0
	for ; i+188 <= len(b); i += 188 {
		c.packet(b[i:i+188], now)
	}
	c.rest = append([]byte{}, b[i:]...)
	if !c.playing && c.media-c.played >= 2 {
		c.playing, c.started = true, true
	}
}

func (c *tsCheck) packet(pk []byte, now time.Time) {
	if pk[0] != 0x47 {
		return
	}
	pid := uint16(pk[1]&0x1f)<<8 | uint16(pk[2])
	afc := pk[3] >> 4 & 3
	if afc&1 == 0 {
		return
	}
	if last, ok := c.cc[pid]; ok && int(pk[3]&15) != (last+1)&15 {
		c.ccErr++
		c.event(now, "cc pid %d", pid)
	}
	c.cc[pid] = int(pk[3] & 15)
	if pid != 0x100 && pid != 0x101 {
		return
	}
	off := 4
	if afc&2 != 0 {
		off += 1 + int(pk[4])
	}
	if pk[1]&0x40 != 0 {
		c.pesDone(pid, now)
	}
	if off < 188 {
		c.pes[pid] = append(c.pes[pid], pk[off:]...)
	}
}

func (c *tsCheck) pesDone(pid uint16, now time.Time) {
	p := c.pes[pid]
	c.pes[pid] = nil
	if len(p) < 14 || p[0] != 0 || p[1] != 0 || p[2] != 1 {
		return
	}
	ts := func(i int) int64 {
		return int64(p[i]>>1&7)<<30 | int64(p[i+1])<<22 | int64(p[i+2]>>1)<<15 | int64(p[i+3])<<7 | int64(p[i+4]>>1)
	}
	pts, dts := ts(9), ts(9)
	if p[7]&0x40 != 0 {
		dts = ts(14)
	}
	if pid == 0x100 {
		c.vFrames++
		if c.lastV >= 0 {
			d := dts - c.lastV
			switch {
			case d <= 0:
				c.vBack++
				c.event(now, "video back %.3fs", float64(d)/90000)
			case d > 90000:
				c.vJump++
				c.event(now, "video hole %.3fs", float64(d)/90000)
				c.media += float64(d) / 90000
			default:
				c.media += float64(d) / 90000
			}
		}
		c.lastV = dts
		if c.lastA >= 0 {
			c.maxSync = max(c.maxSync, abs(float64(c.lastA-c.lastV)/90000))
		}
		return
	}
	data := p[9+int(p[8]):]
	for i, k := 0, int64(0); i+7 <= len(data) && data[i] == 0xFF; k++ {
		rate := []int64{96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350, 48000, 48000, 48000}[data[i+2]>>2&15]
		dur := 1024 * 90000 / rate
		t := pts + k*dur
		if c.lastA >= 0 {
			switch d := t - c.lastA; {
			case d < -dur/2:
				c.aBack++
				c.event(now, "audio back %.3fs", float64(d)/90000)
			case d > dur*3/2:
				c.aHole++
				c.event(now, "audio hole %.3fs", float64(d-dur)/90000)
			}
		}
		c.lastA = t
		c.aFrames++
		n := int(data[i+3]&3)<<11 | int(data[i+4])<<3 | int(data[i+5])>>5
		if n < 7 {
			break
		}
		i += n
	}
}

func abs(f float64) float64 { return max(f, -f) }

func (c *tsCheck) summary() string {
	wall := c.lastWall.Sub(c.t0).Seconds()
	j, _ := json.Marshal(map[string]any{"watched_s": int(wall), "media_s": int(c.media), "video_frames": c.vFrames, "audio_frames": c.aFrames,
		"stalls": c.stalls, "stall_s": int(c.stallS), "buffer_s": fmt.Sprintf("%.1f", c.media-c.played), "cc_errors": c.ccErr,
		"video_back": c.vBack, "video_holes": c.vJump, "audio_back": c.aBack, "audio_holes": c.aHole, "max_av_gap_s": fmt.Sprintf("%.2f", c.maxSync), "events": c.events})
	return string(j)
}

// NP_WATCH_URL=<ts url> NP_WATCH_SECS=600 go test -run TestTSWatch : the same player-like check on any TS stream
func TestTSWatch(t *testing.T) {
	u := os.Getenv("NP_WATCH_URL")
	if u == "" {
		t.Skip("no NP_WATCH_URL")
	}
	secs, _ := strconv.Atoi(os.Getenv("NP_WATCH_SECS"))
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(secs)*time.Second)
	defer cancel()
	chk := &tsCheck{t0: time.Now()}
	buf := make([]byte, 64<<10)
	for ctx.Err() == nil {
		req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
		req.Header.Set("User-Agent", "VLC/3.0.21 LibVLC/3.0.21")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			chk.event(time.Now(), "connect: %v", shortErr(err))
			time.Sleep(time.Second)
			continue
		}
		last := time.Now()
		for ctx.Err() == nil {
			n, err := resp.Body.Read(buf)
			chk.feed(buf[:n], time.Now())
			if time.Since(last) > 30*time.Second {
				last = time.Now()
				t.Logf("%s %s", time.Now().Format("15:04:05"), chk.summary())
			}
			if err != nil {
				chk.event(time.Now(), "read: %v", shortErr(err))
				break
			}
		}
		resp.Body.Close()
	}
	t.Logf("FINAL %s %s", os.Getenv("NP_FIELD_ID"), chk.summary())
}

// NP_FIELD_MPD=<url> go test -run TestDashInitProbe : asks the init segments of every period a few times (status, time; no URL)
func TestDashInitProbe(t *testing.T) {
	src := os.Getenv("NP_FIELD_MPD")
	if src == "" {
		t.Skip("no NP_FIELD_MPD")
	}
	ds := newDashSession(src, Content{Sources: []string{src}})
	if err := ds.refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	for pi := max(0, len(ds.periods)-4); pi < len(ds.periods); pi++ {
		p := ds.periods[pi]
		for _, r := range p.reps {
			if r.kind != "video" || r != selVideo(p.reps, "") {
				continue
			}
			if f := os.Getenv("NP_FIELD_URLS"); f != "" && len(r.segs) > 0 { // the URLs for a probe from another host (kept in a file, never logged)
				fh, _ := os.OpenFile(f, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
				fmt.Fprintf(fh, "%d %.1f %s\n%d %.1f %s\n", pi+1, p.end-p.start, r.initU(), pi+1, p.end-p.start, r.segURL(r.segs[len(r.segs)-1]))
				fh.Close()
				continue
			}
			if n := len(r.segs); n > 0 {
				b, err := ds.fetch(context.Background(), client(""), r.segURL(r.segs[n-1]), "", nil)
				t.Logf("period %d/%d newest segment: %d bytes err=%v", pi+1, len(ds.periods), len(b), err)
			}
			for try := 0; try < 2; try++ {
				t0 := time.Now()
				b, err := ds.fetch(context.Background(), client(""), r.initU(), r.initRng, nil)
				h2, err2 := ds.fetch(context.Background(), hedgeClient(""), r.initU(), r.initRng, nil)
				t.Logf("period %d/%d start=%.1f segs=%d init try %d: %d bytes err=%v (%s) | fresh conn: %d bytes err=%v", pi+1, len(ds.periods), p.start, len(r.segs), try, len(b), err, time.Since(t0).Round(time.Millisecond), len(h2), err2)
				time.Sleep(time.Second)
			}
		}
	}
}

// NP_FIELD_MPD=<url> go test -run TestDashGapProbe : during an SSAI break, are the programme's own segments (the
// broadcast under the ad) still on the content server? (numbers / times between the programme before and after)
func TestDashGapProbe(t *testing.T) {
	src := os.Getenv("NP_FIELD_MPD")
	if src == "" {
		t.Skip("no NP_FIELD_MPD")
	}
	ds := newDashSession(src, Content{Sources: []string{src}})
	if err := ds.refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	seen := map[string]*dashRep{}
	var prev *dashRep
	for pi, p := range ds.periods {
		r := selVideo(p.reps, "")
		if r == nil || len(r.segs) == 0 {
			continue
		}
		before := seen[r.initU()]
		seen[r.initU()] = r
		if before != nil && prev != nil && prev.initU() != r.initU() && strings.Contains(r.segURL(r.segs[0]), "/out/") {
			prev = before
			a, b := prev.segs[len(prev.segs)-1], r.segs[0]
			d := a.d
			gap := float64(b.t-(a.t+a.d)) / float64(r.ts)
			codes := map[string]int{}
			for k := int64(1); a.t+k*d < b.t && k < 200; k++ {
				s := dashSeg{t: a.t + k*d, d: d, num: a.num + k}
				_, err := ds.fetchOnce(context.Background(), client(""), r.segURL(s), "")
				st := "200"
				if err != nil {
					st = shortErr(err).Error()
				}
				codes[st]++
			}
			t.Logf("programme resumes at period %d/%d: gap %.1f s (numbers %d..%d) under the break; the content server answers %v", pi+1, len(ds.periods), gap, a.num+1, b.num-1, codes)
		}
		prev = r
	}
}

// NP_FIELD_MPD=<url> go test -run TestDashFillProbe : the programme under the newest refused-looking ad break, as
// the engine would play it: computed time of each piece vs the real time of its first sample
func TestDashFillProbe(t *testing.T) {
	src := os.Getenv("NP_FIELD_MPD")
	if src == "" {
		t.Skip("no NP_FIELD_MPD")
	}
	ds := newDashSession(src, Content{Sources: []string{src}, DRMKeys: os.Getenv("NP_FIELD_KEYS")})
	if err := ds.refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	vs := slot{kind: "video"}
	l := ds.line(vs)
	var ad *dashRep
	for i := len(l) - 1; i >= 0 && ad == nil; i-- {
		if adBreak(l, i) {
			ad = l[i].rep
		}
	}
	if ad == nil {
		t.Skip("no ad break listed")
	}
	t.Logf("ad break at %.1f s (%.1f s long): marked %v", ad.pstart, ad.pend-ad.pstart, ds.markRefused(ad))
	n := 0
	for _, pc := range ds.line(vs) {
		if !pc.fill || n >= 4 {
			continue
		}
		n++
		tr, ss, err := ds.samples(context.Background(), pc.rep, pc.seg)
		if err != nil {
			t.Logf("fill piece %.2f-%.2f num %d t %d: %v", float64(pc.start)/90000, float64(pc.end)/90000, pc.seg.num, pc.seg.t, err)
			continue
		}
		first := pc.rep.sample90(tr, ss[0].dts)
		t.Logf("fill piece %.2f-%.2f num %d t %d (rep ts %d, track ts %d): first sample at %.2f s (tfdt %d), %d samples, off by %.2f s",
			float64(pc.start)/90000, float64(pc.end)/90000, pc.seg.num, pc.seg.t, pc.rep.ts, tr.timescale, float64(first)/90000, ss[0].dts, len(ss), float64(first-pc.start)/90000)
	}
	for i, pc := range l {
		if i > 0 && l[i-1].rep.pstart != pc.rep.pstart && !adBreak(l, i) {
			tr, ss, err := ds.samples(context.Background(), pc.rep, pc.seg)
			if err == nil {
				t.Logf("programme piece %.2f (num %d t %d): first sample at %.2f s", float64(pc.start)/90000, pc.seg.num, pc.seg.t, float64(pc.rep.sample90(tr, ss[0].dts))/90000)
			}
		}
	}
}

// TestDashSyncProbe: the edit lists of a real source's init segments and where its audio and video frames sit on the
// timeline at the same moment (lip sync as the source defines it)
func TestDashSyncProbe(t *testing.T) {
	src := os.Getenv("NP_FIELD_MPD")
	if src == "" {
		t.Skip("no NP_FIELD_MPD")
	}
	ctx := context.Background()
	ds := newDashSession(src, Content{Sources: []string{src}, DRMKeys: os.Getenv("NP_FIELD_KEYS")})
	if err := ds.refresh(ctx); err != nil {
		t.Fatal(err)
	}
	for pi := len(ds.periods) - 1; pi >= 0; pi-- {
		p := ds.periods[pi]
		v := selVideo(p.reps, "")
		as := selAudio(p.reps, nil)
		if v == nil || len(as) == 0 || len(v.segs) < 4 {
			continue
		}
		for i, r := range hlsAudio(p.reps) {
			t.Logf("period %d audio #%d id=%s lang=%s role=%s label=%q codecs=%s bw=%d ts=%d pto=%d selected=%v", pi+1, i, r.id, r.lang, r.role, r.label, r.codecs, r.bw, r.ts, r.pto, len(as) > 0 && r == as[0])
		}
		for _, r := range append([]*dashRep{v}, as...) {
			b, err := ds.fetchOnce(ctx, client(""), r.initU(), r.initRng)
			if err != nil {
				t.Logf("%s init: %v", r.kind, err)
				continue
			}
			boxes(child(b, "moov"), func(typ string, tk []byte, _ int) error {
				if typ != "trak" {
					return nil
				}
				ts := uint32(0)
				if mdhd := child(tk, "mdia", "mdhd"); len(mdhd) >= 24 {
					ts = u32(mdhd, map[bool]int{true: 20, false: 12}[mdhd[0] == 1])
				}
				el := child(tk, "edts", "elst")
				desc := "none"
				if len(el) >= 8 {
					n := int(u32(el, 4))
					desc = fmt.Sprintf("v%d entries=%d", el[0], n)
					for i, o := 0, 8; i < n && i < 4; i++ {
						if el[0] == 1 && o+20 <= len(el) {
							desc += fmt.Sprintf(" [dur=%d media_time=%d]", binary.BigEndian.Uint64(el[o:]), int64(binary.BigEndian.Uint64(el[o+8:])))
							o += 20
						} else if o+12 <= len(el) {
							desc += fmt.Sprintf(" [dur=%d media_time=%d]", u32(el, o), int32(u32(el, o+4)))
							o += 12
						}
					}
				}
				t.Logf("period %d %s rep ts=%d pto=%d | track ts=%d elst %s", pi+1, r.kind, r.ts, r.pto, ts, desc)
				return nil
			})
		}
		at := v.at90(v.segs[len(v.segs)-3].t)
		vs := v.segs[len(v.segs)-3]
		tr, ss, err := ds.samples(ctx, v, vs)
		if err != nil || len(ss) == 0 {
			t.Fatalf("video segment: %v", err)
		}
		minPts := int64(math.MaxInt64)
		for _, s := range ss {
			minPts = min(minPts, v.sample90(tr, s.dts+int64(s.cto)))
		}
		t.Logf("video seg MPD t=%.3f s | first dts %.3f s, first shown (dts+cto) %.3f s, cto0=%d ticks, %d frames", float64(at)/90000,
			float64(v.sample90(tr, ss[0].dts))/90000, float64(minPts)/90000, ss[0].cto, len(ss))
		for _, a := range as {
			for _, sg := range a.segs {
				if a.at90(sg.t) <= at && a.at90(sg.t+sg.d) > at {
					atr, ass, err := ds.samples(ctx, a, sg)
					if err != nil || len(ass) == 0 {
						t.Logf("audio %s: %v", a.lang, err)
						break
					}
					t.Logf("audio %s seg MPD t=%.3f s | first frame %.3f s (%d frames) | audio-vs-video MPD %.3f s, media %.3f s", a.lang, float64(a.at90(sg.t))/90000,
						float64(a.sample90(atr, ass[0].dts))/90000, len(ass), float64(a.at90(sg.t)-at)/90000, float64(a.sample90(atr, ass[0].dts)-v.sample90(tr, ss[0].dts))/90000)
				}
			}
		}
		return
	}
	t.Fatal("no content period with video and audio")
}

// lip sync checks: every frame of an output (video: its biggest NAL, audio: its AAC frame) is found again in the
// source by a hash of its content; output time minus source time must be the same offset for audio and video
type syncKey [8]byte

type syncSet struct {
	mu                     sync.Mutex
	outV, outA, srcV, srcA map[syncKey]int64
	under                  map[syncKey]bool // frames of the programme under an ad break (not listed: read past a period's end)
}

const tsWrap = int64(1) << 33

func newSyncSet() *syncSet {
	return &syncSet{outV: map[syncKey]int64{}, outA: map[syncKey]int64{}, srcV: map[syncKey]int64{}, srcA: map[syncKey]int64{}, under: map[syncKey]bool{}}
}

func syncHash(b []byte) (k syncKey) { s := sha1.Sum(b); copy(k[:], s[:]); return }

func biggestNAL(nals [][]byte) []byte {
	var b []byte
	for _, n := range nals {
		if len(n) > len(b) {
			b = n
		}
	}
	return b
}

// pes: one output PES (video PID 0x100, audio otherwise)
func (y *syncSet) pes(video bool, p []byte) {
	if len(p) < 14 || p[0] != 0 || p[1] != 0 || p[2] != 1 {
		return
	}
	pts := int64(p[9]>>1&7)<<30 | int64(p[10])<<22 | int64(p[11]>>1)<<15 | int64(p[12])<<7 | int64(p[13]>>1)
	data := p[9+int(p[8]):]
	y.mu.Lock()
	defer y.mu.Unlock()
	if video {
		var nals [][]byte
		for _, n := range bytes.Split(data, []byte{0, 0, 1}) {
			nals = append(nals, bytes.TrimRight(n, "\x00"))
		}
		if b := biggestNAL(nals); len(b) > 64 {
			y.outV[syncHash(b)] = pts
		}
		return
	}
	for i, k := 0, int64(0); i+7 <= len(data) && data[i] == 0xFF; k++ {
		n := int(data[i+3]&3)<<11 | int(data[i+4])<<3 | int(data[i+5])>>5
		hl := 7
		if data[i+1]&1 == 0 {
			hl = 9
		}
		if n < hl || i+n > len(data) {
			break
		}
		rate := []int64{96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350, 48000, 48000, 48000}[data[i+2]>>2&15]
		y.outA[syncHash(data[i+hl:i+n])] = (pts + k*1024*90000/rate) % tsWrap
		i += n
	}
}

// source: every listed segment of the last `window` seconds, and the programme going on under the ad breaks
func (y *syncSet) source(ctx context.Context, ds *dashSession, window float64, seen map[string]bool) {
	if err := ds.refresh(ctx); err != nil {
		return
	}
	edge := int64(0)
	for _, p := range ds.periods {
		for _, r := range p.reps {
			if n := len(r.segs); n > 0 {
				edge = max(edge, r.at90(r.segs[n-1].t))
			}
		}
	}
	for pi := range ds.periods {
		p := ds.periods[pi]
		v, as := selVideo(p.reps, ""), selAudio(p.reps, nil)
		reps := as
		if v != nil {
			reps = append([]*dashRep{v}, as...)
		}
		for _, r := range reps {
			segs := append([]dashSeg(nil), r.segs...)
			listed := len(segs)
			if n := len(segs); n > 0 && pi < len(ds.periods)-1 && !math.IsInf(r.pend, 1) && r.mediaTpl != "" {
				for k, l := int64(1), segs[n-1]; k <= int64((ds.periods[pi+1].end-ds.periods[pi+1].start)/max(float64(l.d)/float64(r.ts), 0.5))+2 && k < 90; k++ {
					segs = append(segs, dashSeg{t: l.t + k*l.d, d: l.d, num: l.num + k})
				}
			}
			for si, sg := range segs {
				u := r.segURL(sg)
				if seen[u] || r.at90(sg.t) < edge-int64(window*90000) {
					continue
				}
				seen[u] = true
				tr, ss, err := ds.samples(ctx, r, sg)
				if err != nil {
					continue
				}
				y.mu.Lock()
				for _, s := range ss {
					if r.kind == "video" {
						var nals [][]byte
						for d := s.data; len(d) > tr.nalLen; {
							n := 0
							for _, x := range d[:tr.nalLen] {
								n = n<<8 | int(x)
							}
							if n <= 0 || tr.nalLen+n > len(d) {
								break
							}
							nals = append(nals, d[tr.nalLen:tr.nalLen+n])
							d = d[tr.nalLen+n:]
						}
						if b := biggestNAL(nals); len(b) > 64 {
							y.srcV[syncHash(b)] = r.sample90(tr, s.dts+int64(s.cto)) % tsWrap
							y.under[syncHash(b)] = si >= listed
						}
					} else if r == as[0] {
						y.srcA[syncHash(s.data)] = r.sample90(tr, s.dts) % tsWrap
						y.under[syncHash(s.data)] = si >= listed
					}
				}
				y.mu.Unlock()
			}
		}
	}
}

func (y *syncSet) report(t *testing.T, id string) {
	y.mu.Lock()
	defer y.mu.Unlock()
	type pt struct {
		at, d int64
		under bool
	}
	match := func(out, src map[syncKey]int64) (r []pt) {
		for k, o := range out {
			if s, ok := src[k]; ok {
				d := ((o-s)%tsWrap + tsWrap) % tsWrap
				if d > tsWrap/2 {
					d -= tsWrap
				}
				r = append(r, pt{s, d, y.under[k]})
			}
		}
		sort.Slice(r, func(i, j int) bool { return r[i].at < r[j].at })
		return
	}
	mv, ma := match(y.outV, y.srcV), match(y.outA, y.srcA)
	t.Logf("frames out: video %d audio %d | source: video %d audio %d | matched: video %d audio %d", len(y.outV), len(y.outA), len(y.srcV), len(y.srcA), len(mv), len(ma))
	if len(mv) == 0 || len(ma) == 0 {
		t.Fatal("nothing matched")
	}
	// lip sync error of an audio frame: its offset minus the offset of the video shown at that moment
	e := func(a pt) float64 {
		k := sort.Search(len(mv), func(k int) bool { return mv[k].at > a.at }) - 1
		return float64(a.d-mv[max(k, 0)].d) / 90
	}
	var errs []float64
	worst, worstUnder, bad := 0.0, 0.0, 0
	nUnder, vUnder := 0, 0
	for _, v := range mv {
		if v.under {
			vUnder++
		}
	}
	for _, a := range ma {
		x := e(a)
		errs = append(errs, x)
		if abs(x) > abs(worst) {
			worst = x
		}
		if abs(x) > 45 {
			bad++
		}
		if a.under {
			nUnder++
			if abs(x) > abs(worstUnder) {
				worstUnder = x
			}
		}
	}
	sort.Float64s(errs)
	offs := map[int64]int{}
	for _, v := range mv {
		offs[v.d/900]++
	}
	t.Logf("programme under ad breaks: matched video %d audio %d, worst lip sync error there %.1f ms", vUnder, nUnder, worstUnder)
	for i := 0; i < len(ma); {
		if abs(e(ma[i])) <= 45 {
			i++
			continue
		}
		j, w := i, 0.0
		for ; j < len(ma) && abs(e(ma[j])) > 45; j++ {
			w = max(w, abs(e(ma[j])))
		}
		t.Logf("OUT OF SYNC at source %.2f s for %.2f s (%d audio frames, up to %.0f ms, under a break: %v)", float64(ma[i].at)/90000, float64(ma[j-1].at-ma[i].at)/90000+0.021, j-i, w, ma[i].under)
		i = j
	}
	t.Logf("video offset: %d distinct (10 ms buckets) | lip sync error (audio minus video, ms): median %.1f, p5 %.1f, p95 %.1f, worst %.1f | out of sync (>45 ms): %.2f%% of audio",
		len(offs), errs[len(errs)/2], errs[len(errs)*5/100], errs[len(errs)*95/100], worst, float64(bad)*100/float64(len(errs)))
	t.Logf("SYNC %s median_ms=%.1f worst_ms=%.1f out_of_sync_pct=%.2f", id, errs[len(errs)/2], worst, float64(bad)*100/float64(len(errs)))
}

// TestDashSyncCheck: lip sync of the engine's own output on a real source (NP_FIELD_MPD, NP_FIELD_KEYS, NP_FIELD_SECS)
func TestDashSyncCheck(t *testing.T) {
	src := os.Getenv("NP_FIELD_MPD")
	if src == "" {
		t.Skip("no NP_FIELD_MPD")
	}
	secs, _ := strconv.Atoi(os.Getenv("NP_FIELD_SECS"))
	h := testHub()
	testSettings(t, func(s *Settings) { s.StallTimeout, s.Prebuffer = 15, 10 })
	c := Content{ID: 1, Sources: []string{src}, DRMKeys: os.Getenv("NP_FIELD_KEYS"), Enabled: true}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(secs)*time.Second)
	defer cancel()
	y := newSyncSet()
	go func() { // the output, as a player reads it
		var off int64
		var rest []byte
		pes := map[uint16][]byte{}
		for ctx.Err() == nil {
			time.Sleep(100 * time.Millisecond)
			h.rmu.RLock()
			end := h.w
			b := rest
			for off < end {
				i := off % int64(ringSize)
				k := min(end-off, int64(ringSize)-i)
				b = append(b, h.buf[i:i+k]...)
				off += k
			}
			h.rmu.RUnlock()
			i := 0
			for ; i+188 <= len(b); i += 188 {
				pk := b[i : i+188]
				pid := uint16(pk[1]&0x1f)<<8 | uint16(pk[2])
				if pk[0] != 0x47 || pk[3]>>4&1 == 0 || (pid != 0x100 && pid != 0x101) {
					continue
				}
				o := 4
				if pk[3]>>4&2 != 0 {
					o += 1 + int(pk[4])
				}
				if pk[1]&0x40 != 0 {
					y.pes(pid == 0x100, pes[pid])
					pes[pid] = nil
				}
				if o < 188 {
					pes[pid] = append(pes[pid], pk[o:]...)
				}
			}
			rest = append([]byte(nil), b[i:]...)
		}
	}()
	go func() { // the source, read on its own
		ds := newDashSession(src, Content{Sources: []string{src}, DRMKeys: os.Getenv("NP_FIELD_KEYS")})
		seen := map[string]bool{}
		for ctx.Err() == nil {
			y.source(ctx, ds, 120, seen)
			select {
			case <-ctx.Done():
			case <-time.After(8 * time.Second):
			}
		}
	}()
	for ctx.Err() == nil {
		h.pull(ctx, src, &c, func() {})
		time.Sleep(time.Second)
	}
	y.report(t, os.Getenv("NP_FIELD_ID"))
}

// TestDashSyncList: lip sync of another engine's output, given as a list of frame hashes ("V|A <hash hex> <pts>"
// lines in NP_SYNC_LIST), against the same source read now (NP_FIELD_MPD, NP_FIELD_KEYS)
func TestDashSyncList(t *testing.T) {
	src, list := os.Getenv("NP_FIELD_MPD"), os.Getenv("NP_SYNC_LIST")
	if src == "" || list == "" {
		t.Skip("no NP_FIELD_MPD / NP_SYNC_LIST")
	}
	b, err := os.ReadFile(list)
	if err != nil {
		t.Fatal(err)
	}
	y := newSyncSet()
	for _, l := range strings.Split(string(b), "\n") {
		f := strings.Fields(l)
		if len(f) != 3 || len(f[1]) != 16 {
			continue
		}
		var k syncKey
		if x, err := hex.DecodeString(f[1]); err == nil {
			copy(k[:], x)
		}
		pts, _ := strconv.ParseInt(f[2], 10, 64)
		if f[0] == "V" {
			y.outV[k] = pts
		} else {
			y.outA[k] = pts
		}
	}
	ds := newDashSession(src, Content{Sources: []string{src}, DRMKeys: os.Getenv("NP_FIELD_KEYS")})
	y.source(context.Background(), ds, 600, map[string]bool{})
	y.report(t, os.Getenv("NP_FIELD_ID"))
}
