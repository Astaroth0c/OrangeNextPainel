package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// delayFixture: a video quality with its own frame rate and B-frames (decode delay), its decode times put before the
// segment times like a DASH packager does (each segment's key frame shown at the segment's time, in every quality)
func delayFixture(t testing.TB, name, size string, rate int, x264 string, kbps int) *cencTrack {
	cencFixture(t, 400) // the sound and the shared fixture directory
	cencMu.Lock()
	defer cencMu.Unlock()
	out := filepath.Join(os.TempDir(), "np_cenc_fixture", name+".mp4")
	b, err := os.ReadFile(out)
	if err != nil || len(b) == 0 {
		g := fmt.Sprint(int(cencSegS * float64(rate)))
		cmd := exec.Command("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", fmt.Sprintf("testsrc2=size=%s:rate=%d", size, rate),
			"-t", fmt.Sprintf("%.2f", cencSegS*cencFrags), "-c:v", "libx264", "-preset", "veryfast", "-x264-params", x264,
			"-g", g, "-keyint_min", g, "-sc_threshold", "0", "-b:v", fmt.Sprintf("%dk", kbps), "-use_editlist", "0",
			"-f", "mp4", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", out)
		if o, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg: %v %s", err, o)
		}
		b, _ = os.ReadFile(out)
	}
	tr := splitFrag(t, b, cencVTS)
	tracks, err := parseInit(tr.init)
	if err != nil {
		t.Fatal(err)
	}
	ss, err := parseFragment(tr.frags[0], tracks)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range ss {
		if len(s) > 0 {
			tr.dtsOff = int64(s[0].cto)
		}
	}
	return cencWrap(tr, true)
}

type outFrame struct {
	pts, dts int64
	key      bool
	sps      string
}

// tsFrames: the video frames (PID 0x100) and audio PES times (0x101) of a hub's output
func tsFrames(b []byte) (v []outFrame, a []int64) {
	pes := map[uint16][]byte{}
	done := func(pid uint16) {
		p := pes[pid]
		pes[pid] = nil
		if len(p) < 14 || p[0] != 0 || p[1] != 0 || p[2] != 1 || p[7]&0x80 == 0 {
			return
		}
		ts := func(i int) int64 {
			return int64(p[i]>>1&7)<<30 | int64(p[i+1])<<22 | int64(p[i+2]>>1)<<15 | int64(p[i+3])<<7 | int64(p[i+4]>>1)
		}
		pts, dts := ts(9), ts(9)
		if p[7]&0x40 != 0 {
			dts = ts(14)
		}
		if pid == 0x101 {
			a = append(a, pts)
			return
		}
		f := outFrame{pts: pts, dts: dts}
		for _, n := range bytes.Split(p[9+int(p[8]):], []byte{0, 0, 1}) {
			if len(n) == 0 {
				continue
			}
			switch n[0] & 31 {
			case 5:
				f.key = true
			case 7:
				f.sps = string(bytes.TrimRight(n, "\x00"))
			}
		}
		v = append(v, f)
	}
	for i := 0; i+188 <= len(b); i += 188 {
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
			done(pid)
		}
		if o < 188 {
			pes[pid] = append(pes[pid], pk[o:]...)
		}
	}
	return
}

// adaptive quality switching between qualities of other frame rates and decode delays (B-frames): the picture goes
// on without a hole (no segment lost), decode times keep going up, and the picture stays with the sound
func TestSwitchDecodeDelay(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	hi := delayFixture(t, "d50bf1", "1280x720", 50, "bframes=1:b-pyramid=none", 3000)
	lo := delayFixture(t, "d25bf3", "640x360", 25, "bframes=3:b-pyramid=normal", 500)
	t.Logf("decode delay: 720p50 %d ticks, 360p25 %d ticks (timescale %d)", hi.dtsOff, lo.dtsOff, cencVTS)
	if hi.dtsOff >= lo.dtsOff {
		t.Fatalf("fixture: the low quality must decode further ahead (%d vs %d)", lo.dtsOff, hi.dtsOff)
	}
	o := newCencOrigin(t, 3000)
	o.ladder = []*ladderRep{{"l", 500, 640, 360, lo}, {"h", 3000, 1280, 720, hi}}
	h := perfChannel(t, o, 9861)
	h.mu.Lock()
	h.cfg.Tracks.Adaptive = true // the steps below stay (the option off takes the channel back to its quality)
	h.mu.Unlock()
	h.join()
	defer h.leave()
	ds := waitPlaying(t, h, 30*time.Second)
	h.rmu.RLock()
	from0 := h.w
	h.rmu.RUnlock()
	ids := qualityIDs(dashQualities(hlsVideo(ds.refPeriod())))
	var qLo string
	for i, r := range hlsVideo(ds.refPeriod()) {
		if r.height == 360 {
			qLo = ids[i]
		}
	}
	read := func() []byte {
		h.rmu.RLock()
		defer h.rmu.RUnlock()
		var b []byte
		for off := max(from0, h.w-int64(ringSize)+188*1024); off < h.w; {
			i := off % int64(ringSize)
			k := min(h.w-off, int64(ringSize)-i)
			b = append(b, h.buf[i:i+k]...)
			off += k
		}
		return b
	}
	sizes := func(v []outFrame) (n int) {
		last := ""
		for _, f := range v {
			if f.sps != "" && f.sps != last {
				n, last = n+1, f.sps
			}
		}
		return
	}
	wait := func(want int) {
		for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
			if v, _ := tsFrames(read()); sizes(v) >= want {
				time.Sleep(4 * time.Second)
				return
			}
		}
		v, _ := tsFrames(read())
		keys, spss := 0, 0
		for _, f := range v {
			if f.key {
				keys++
			}
			if f.sps != "" {
				spss++
			}
		}
		hs := map[int]int{}
		for _, pc := range ds.line(slot{kind: "video"}) {
			hs[pc.rep.height]++
		}
		t.Fatalf("the output never showed quality %d: %d frames, %d key, %d SPS, %d sizes; line %v, qLo %q ids %v", want, len(v), keys, spss, sizes(v), hs, qLo, ids)
	}
	time.Sleep(3 * time.Second)
	ds.stepTo(qLo, h.dashPos.Load()+3*90000)
	wait(2)
	ds.stepTo("", h.dashPos.Load()+3*90000)
	wait(3)

	v, a := tsFrames(read())
	seg := int64(cencSegS * 90000)
	var ref int64 = -1
	switches, lastSPS := 0, ""
	for i := 1; i < len(v); i++ {
		if v[i].dts <= v[i-1].dts {
			t.Errorf("decode time goes back at frame %d: %d -> %d", i, v[i-1].dts, v[i].dts)
		}
		if v[i].pts < v[i].dts {
			t.Errorf("frame %d shown before it is decoded: pts %d dts %d", i, v[i].pts, v[i].dts)
		}
		if v[i].key {
			if ref < 0 {
				ref = v[i].pts
			}
			if ph := (v[i].pts - ref) % seg; ph > 90 && ph < seg-90 {
				t.Errorf("key frame %d off the segment grid by %.1f ms (the picture left the sound)", i, float64(ph)/90)
			}
		}
		changed := v[i].sps != "" && lastSPS != "" && v[i].sps != lastSPS
		if v[i].sps != "" {
			lastSPS = v[i].sps
		}
		if changed && i > 30 {
			var oldEnd, newStart int64 = 0, 1 << 62
			for _, f := range v[max(0, i-30):i] {
				oldEnd = max(oldEnd, f.pts)
			}
			for _, f := range v[i:min(len(v), i+30)] {
				newStart = min(newStart, f.pts)
			}
			fd := v[i-1].dts - v[i-2].dts
			gap := newStart - oldEnd - fd
			t.Logf("switch at frame %d: picture gap %.1f ms (frame %.1f ms), decode %d -> %d", i, float64(gap)/90, float64(fd)/90, v[i-1].dts, v[i].dts)
			if gap > 90*25 || gap < -90*25 {
				t.Errorf("switch at frame %d: the picture jumps %.1f ms (a segment lost or shown twice)", i, float64(gap)/90)
			}
			switches++
		}
	}
	for i := 1; i < len(a); i++ {
		if d := a[i] - a[i-1]; d <= 0 || d > 90*100 {
			t.Errorf("sound jumps %.1f ms at PES %d", float64(d)/90, i)
			break
		}
	}
	if switches < 2 {
		t.Fatalf("%d quality changes seen in the output, want 2", switches)
	}
}
