package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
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
				b, err := ds.fetchOnce(context.Background(), client(""), r.segURL(r.segs[n-1]), "")
				t.Logf("period %d/%d newest segment: %d bytes err=%v", pi+1, len(ds.periods), len(b), err)
			}
			for try := 0; try < 2; try++ {
				t0 := time.Now()
				b, err := ds.fetchOnce(context.Background(), client(""), r.initU(), r.initRng)
				h2, err2 := ds.fetchOnce(context.Background(), hedgeClient(""), r.initU(), r.initRng)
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
