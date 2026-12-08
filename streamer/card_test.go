package main

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"os"
	"testing"
	"time"

	go264 "github.com/oops1/go.264"
)

// a 10 s live channel: 320x240 H.264 at 25 fps (keyframe each second), PCR on the video, AAC-like sound packets
func cardTestTS(t *testing.T) ([]byte, []byte) { return cardTestTSSize(t, 320, 240) }

func cardTestTSSize(t *testing.T, w, h int) ([]byte, []byte) {
	enc, err := go264.NewEncoder(go264.EncoderConfig{Width: w, Height: h, FPSNum: 25, FPSDen: 1, GOPSize: 25, RateFactor: 30,
		ForceSoftware: true, RepeatParameterSets: true, Slices: 1, MotionSearch: go264.MotionSearchZero, ModeDecision: go264.ModeDecisionFast})
	if err != nil {
		t.Fatal(err)
	}
	defer enc.Close()
	m := &tsMuxer{video: true, pcrPID: 0x100}
	v := &tsStream{pid: 0x100, typ: 0x1B, sid: 0xE0, tr: &mp4Track{kind: "vide"}}
	a := &tsStream{pid: 0x101, typ: 0x0F, sid: 0xC0, tr: &mp4Track{kind: "soun"}}
	m.streams = []*tsStream{v, a}
	yuv := make([]byte, w*h*3/2)
	var sps []byte
	n := 0
	put := func(au []byte) {
		if len(au) == 0 {
			return
		}
		if sps == nil {
			for _, nal := range nalUnits(au) {
				if len(nal) > 0 && nal[0]&0x1f == 7 {
					sps = append([]byte(nil), nal...)
				}
			}
		}
		pts := 900000 + int64(n)*3600
		ss := []muxSample{{st: v, pts: pts, dts: pts, data: au, key: hasIDR(au)}}
		for k := 0; k < 2; k++ {
			ss = append(ss, muxSample{st: a, pts: pts + int64(k)*1800, dts: pts + int64(k)*1800, data: bytes.Repeat([]byte{byte(n), byte(k)}, 90)})
		}
		m.write(ss)
		n++
	}
	for i := 0; i < 250; i++ {
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				yuv[y*w+x] = byte(x + y + i*3)
			}
		}
		for k := w * h; k < len(yuv); k++ {
			yuv[k] = 128
		}
		au, err := enc.Encode(yuv)
		if err != nil {
			t.Fatal(err)
		}
		put(au)
	}
	if au, err := enc.Flush(); err == nil {
		put(au)
	}
	return m.take(), sps
}

func redCard() *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, 1280, 720))
	for y := 0; y < 720; y++ {
		for x := 0; x < 1280; x++ {
			img.Set(x, y, color.NRGBA{255, 0, 0, 255})
		}
	}
	return img
}

type tsPES struct {
	pid  int
	ts   int64
	data []byte
}

// cardPES: the PES of a PID, payloads put back together, with their decode times
func cardPES(ts []byte, pid int) []tsPES {
	var out []tsPES
	for i := 0; i+188 <= len(ts); i += 188 {
		p := ts[i : i+188]
		if int(p[1]&0x1f)<<8|int(p[2]) != pid {
			continue
		}
		afc := p[3] >> 4 & 3
		k := 4
		if afc&2 != 0 {
			k += 1 + int(p[4])
		}
		if afc&1 == 0 {
			continue
		}
		pl := p[k:]
		if p[1]&0x40 != 0 {
			t, _ := pesTime(p)
			out = append(out, tsPES{pid: pid, ts: t, data: append([]byte(nil), pl[9+int(pl[8]):]...)})
			continue
		}
		if len(out) > 0 {
			out[len(out)-1].data = append(out[len(out)-1].data, pl...)
		}
	}
	return out
}

func TestCardReplacesOnlyThePicture(t *testing.T) {
	in, sps := cardTestTS(t)
	if cw, ch, sw, sh, err := spsSize(sps); err != nil || cw != 320 || ch != 240 || sw != 1 || sh != 1 {
		t.Fatalf("sps size %d x %d %d:%d %v", cw, ch, sw, sh, err)
	}
	if typ, pid := pmtVideo(in[188:376]); typ != 0x1B || pid != 0x100 {
		t.Fatalf("pmt video %x %x", typ, pid)
	}
	newJob := func(id int64) *cardJob {
		return &cardJob{id: id, secs: 3, img: redCard(), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	}
	j1, j2 := newJob(1), newJob(2)
	base := time.Unix(1000, 0)
	cur := base
	clock := func() time.Time { return cur }
	start := func(j *cardJob, prev *cardState) *cardState {
		n := &cardState{job: j, vpid: 0x100, now: clock, pic: j.picture(320, 240, 1, 1, int(sps[3])), last: -1, lastTS: -1}
		<-n.pic.ready
		if prev != nil {
			n.delta, n.carry, n.last = prev.delta, prev.carry, prev.last
		}
		return n
	}
	var out []byte
	var s *cardState
	got1, got2 := false, false
	for i, pk := 0, 0; i+188 <= len(in); i, pk = i+188, pk+1 {
		p := append([]byte(nil), in[i:i+188]...)
		if int(p[1]&0x1f)<<8|int(p[2]) == 0x100 && p[1]&0x40 != 0 {
			if ts, ok := pesTime(p); ok {
				cur = base.Add(time.Duration(ts-900000) * time.Second / 90000)
			}
		}
		if !got1 && cur.Sub(base) >= 1300*time.Millisecond {
			s, got1 = start(j1, nil), true
		}
		if !got2 && cur.Sub(base) >= 5500*time.Millisecond {
			if s == nil || !s.done {
				t.Fatal("first card not over at 5.5 s")
			}
			s, got2 = start(j2, s), true
		}
		if s == nil {
			out = append(out, p...)
			continue
		}
		if pk%7 == 3 { // a packet in two reads
			out = append(out, s.filter(p[:100])...)
			out = append(out, s.filter(p[100:])...)
		} else {
			out = append(out, s.filter(p)...)
		}
		if s.idle() {
			s = nil
		}
	}
	if f := os.Getenv("NP_CARD_DUMP"); f != "" {
		os.WriteFile(f, out, 0o644)
		os.WriteFile(f+".in.ts", in, 0o644)
	}
	if len(out)%188 != 0 {
		t.Fatalf("output not in packets: %d", len(out))
	}
	// the sound and the tables are untouched
	other := func(ts []byte) []byte {
		var b []byte
		for i := 0; i+188 <= len(ts); i += 188 {
			if int(ts[i+1]&0x1f)<<8|int(ts[i+2]) != 0x100 {
				b = append(b, ts[i:i+188]...)
			}
		}
		return b
	}
	if !bytes.Equal(other(in), other(out)) {
		t.Fatal("non-video packets changed")
	}
	// continuity counters: no gap on any PID, the card's packets and the channel's renumbered ones included
	prev := map[int]int{}
	for i := 0; i+188 <= len(out); i += 188 {
		p := out[i : i+188]
		if p[0] != 0x47 {
			t.Fatalf("sync lost at %d", i)
		}
		pid := int(p[1]&0x1f)<<8 | int(p[2])
		cc := int(p[3] & 15)
		if last, ok := prev[pid]; ok {
			want := last
			if p[3]&0x10 != 0 {
				want = (last + 1) & 15
			}
			if cc != want {
				t.Fatalf("pid %x packet %d: cc %d, want %d", pid, i/188, cc, want)
			}
		}
		prev[pid] = cc
	}
	// the clock: every PCR of the channel is still there, in order
	pcrs := func(ts []byte) []int64 {
		var r []int64
		for i := 0; i+188 <= len(ts); i += 188 {
			p := ts[i : i+188]
			if int(p[1]&0x1f)<<8|int(p[2]) == 0x100 && p[3]&0x20 != 0 && p[4] >= 7 && p[5]&0x10 != 0 {
				r = append(r, int64(p[6])<<25|int64(p[7])<<17|int64(p[8])<<9|int64(p[9])<<1|int64(p[10]>>7))
			}
		}
		return r
	}
	pi, po := pcrs(in), pcrs(out)
	if len(pi) == 0 || len(pi) != len(po) {
		t.Fatalf("pcr count %d -> %d", len(pi), len(po))
	}
	for k := range pi {
		if pi[k] != po[k] {
			t.Fatalf("pcr %d changed", k)
		}
	}
	// the pictures: card pictures during each card, the channel again from a keyframe, all decodable
	isCard := func(b []byte) bool {
		for _, j := range []*cardJob{j1, j2} {
			for _, p := range j.pics {
				for _, au := range p.aus {
					if bytes.Equal(au, b) {
						return true
					}
				}
			}
		}
		return false
	}
	dec := newFrameDecoder(false)
	defer dec.close()
	var runs [][2]int64
	lastTS, wasCard, cardPics, cardAUs := int64(-1), false, 0, 0
	// the decoder may give a picture late: the red ones are counted
	red := func(pics []*frame) {
		for _, f := range pics {
			y, cr := f.Y[f.StrideY*f.H/2+f.W/2], f.Cr[f.StrideC*f.H/4+f.W/4]
			if y >= 70 && y <= 95 && cr >= 225 {
				cardPics++
			}
			f.release()
		}
	}
	for _, e := range cardPES(out, 0x100) {
		if e.ts <= lastTS {
			t.Fatalf("decode time went back %d -> %d", lastTS, e.ts)
		}
		c := isCard(e.data)
		switch {
		case c && !wasCard:
			runs = append(runs, [2]int64{e.ts, 0})
		case !c && wasCard:
			runs[len(runs)-1][1] = e.ts
			if !hasIDR(e.data) {
				t.Fatalf("channel came back on a non-key picture at %d", e.ts)
			}
		}
		if c && wasCard && e.ts-lastTS < cardFrameStep {
			t.Fatalf("card pictures too close: %d", e.ts-lastTS)
		}
		pics, errs := dec.decode(e.data)
		if errs > 0 && !c {
			for _, x := range cardPES(in, 0x100) {
				if x.ts == e.ts {
					t.Logf("same bytes as the channel: %v (%d / %d)", bytes.Equal(x.data, e.data), len(x.data), len(e.data))
				}
			}
		}
		if errs > 0 {
			t.Fatalf("decode error at %d (card %v)", e.ts, c)
		}
		if c {
			cardAUs++
		}
		red(pics)
		lastTS, wasCard = e.ts, c
	}
	red(dec.flush())
	if cardAUs < 20 || cardPics < cardAUs-1 || cardPics > cardAUs {
		t.Fatalf("%d card pictures sent, %d red pictures decoded", cardAUs, cardPics)
	}
	if len(runs) != 2 {
		t.Fatalf("card runs: %v", runs)
	}
	for k, r := range runs {
		d := time.Duration(r[1]-r[0]) * time.Second / 90000
		if r[1] == 0 || d < 3*time.Second || d > 4100*time.Millisecond {
			t.Fatalf("card %d shown %v", k+1, d)
		}
	}
	for _, j := range []*cardJob{j1, j2} {
		if j.stat["shown"] != 1 || j.stat["ended"] != 1 {
			t.Fatalf("card %d stats %v", j.id, j.stat)
		}
	}
}

func TestCardKeepsItsProportions(t *testing.T) {
	img := redCard()
	// 16:9 SD (anamorphic 720x576, 64:45): the card fills the picture
	yuv := cardYUV(img, 720, 576, 64, 45)
	if yuv[0] < 70 || yuv[0] > 95 {
		t.Fatalf("anamorphic corner Y %d", yuv[0])
	}
	// 4:3 SD (16:15): bands above and below in the card's corner colour, the card in the middle
	w := 720
	yuv = cardYUV(img, w, 576, 16, 15)
	if c := yuv[288*w+360]; c < 70 || c > 95 {
		t.Fatalf("4:3 centre Y %d", c)
	}
	img.Set(0, 0, color.NRGBA{0, 0, 0, 255})
	yuv = cardYUV(img, w, 576, 16, 15)
	if yuv[10*w+360] != 16 || yuv[288*w+360] < 70 {
		t.Fatalf("4:3 band Y %d centre %d", yuv[10*w+360], yuv[288*w+360])
	}
}

// NP_CARD_SRC=channel.ts: a 5 s card from 2 s into a recorded channel, written next to it (.card.ts) for players
func TestCardRecordedChannel(t *testing.T) {
	src := os.Getenv("NP_CARD_SRC")
	if src == "" {
		t.Skip("NP_CARD_SRC not set")
	}
	in, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	pmtPID := -1
	var pmt []byte
	for i := 0; i+188 <= len(in) && pmt == nil; i += 188 {
		p := in[i : i+188]
		pid := int(p[1]&0x1f)<<8 | int(p[2])
		if pid == 0 && pmtPID < 0 {
			pmtPID = int(p[15]&0x1f)<<8 | int(p[16])
		} else if pid == pmtPID {
			pmt = p
		}
	}
	typ, vpid := pmtVideo(pmt)
	if typ != 0x1B {
		t.Fatalf("video type %x", typ)
	}
	var sps []byte
	for _, e := range cardPES(in, vpid) {
		for _, nal := range nalUnits(e.data) {
			if len(nal) > 3 && nal[0]&0x1f == 7 && sps == nil {
				sps = nal
			}
		}
	}
	cw, ch, sw, sh, err := spsSize(sps)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("channel %dx%d sar %d:%d level %d", cw, ch, sw, sh, sps[3])
	j := &cardJob{id: 9, secs: 5, img: redCard(), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	var cur, base time.Time
	s := &cardState{job: j, vpid: vpid, now: func() time.Time { return cur }, pic: j.picture(cw&^1, ch&^1, sw, sh, int(sps[3])), last: -1, lastTS: -1}
	<-s.pic.ready
	var out []byte
	first := int64(-1)
	on := false
	for i := 0; i+188 <= len(in); i += 188 {
		p := append([]byte(nil), in[i:i+188]...)
		if int(p[1]&0x1f)<<8|int(p[2]) == vpid && p[1]&0x40 != 0 {
			if ts, ok := pesTime(p); ok {
				if first < 0 {
					first, base = ts, time.Unix(1000, 0)
				}
				cur = base.Add(time.Duration(ts-first) * time.Second / 90000)
			}
		}
		if !on && !cur.IsZero() && cur.Sub(base) >= 2*time.Second {
			on = true
		}
		if on {
			out = append(out, s.filter(p)...)
		} else {
			out = append(out, p...)
		}
	}
	if j.stat["shown"] != 1 || j.stat["ended"] != 1 {
		t.Fatalf("stats %v", j.stat)
	}
	os.WriteFile(src+".card.ts", out, 0o644)
}

// HLS: the same channel cut in 1 s segments (at its keyframes), each segment filtered as the viewer asks for it
func TestCardHLSSegments(t *testing.T) {
	in, sps := cardTestTS(t)
	var segs [][]byte
	start := 0
	for i := 376; i+188 <= len(in); i += 188 {
		p := in[i : i+188]
		if int(p[1]&0x1f)<<8|int(p[2]) == 0x100 && p[1]&0x40 != 0 && videoKey(p) && i > start {
			segs = append(segs, in[start:i])
			start = i
		}
	}
	segs = append(segs, in[start:])
	if len(segs) < 8 {
		t.Fatalf("%d segments", len(segs))
	}
	j := &cardJob{id: 5, secs: 3, img: redCard(), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	base := time.Unix(1000, 0)
	var cur time.Time
	var s *cardState
	var out []byte
	for k, seg := range segs {
		cur = base.Add(time.Duration(k) * time.Second) // asked as it comes out, a second each
		if k == 2 {
			s = &cardState{job: j, vpid: 0x100, now: func() time.Time { return cur }, pic: j.picture(320, 240, 1, 1, int(sps[3])), last: -1, lastTS: -1, hls: true}
			<-s.pic.ready
		}
		if s == nil {
			out = append(out, seg...)
			continue
		}
		before := append([]byte(nil), seg...)
		// within a segment the clock moves with the pictures
		got := []byte{}
		for i := 0; i+188 <= len(seg); i += 188 {
			p := append([]byte(nil), seg[i:i+188]...)
			if int(p[1]&0x1f)<<8|int(p[2]) == 0x100 && p[1]&0x40 != 0 {
				if ts, ok := pesTime(p); ok {
					cur = base.Add(time.Duration(ts-900000) * time.Second / 90000)
				}
			}
			got = append(got, s.filter(p)...)
		}
		if !bytes.Equal(before, seg) {
			t.Fatal("the shared segment was changed")
		}
		out = append(out, got...)
		if s.done {
			s = nil
		}
	}
	if j.stat["shown"] != 1 || j.stat["ended"] != 1 {
		t.Fatalf("stats %v", j.stat)
	}
	isCard := func(b []byte) bool {
		for _, p := range j.pics {
			for _, au := range p.aus {
				if bytes.Equal(au, b) {
					return true
				}
			}
		}
		return false
	}
	var first, back int64 = -1, -1
	dec := newFrameDecoder(false)
	defer dec.close()
	for _, e := range cardPES(out, 0x100) {
		c := isCard(e.data)
		if c && first < 0 {
			first = e.ts
		}
		if !c && first >= 0 && back < 0 {
			back = e.ts
			if !hasIDR(e.data) {
				t.Fatal("channel back on a non-key picture")
			}
		}
		pics, errs := dec.decode(e.data)
		for _, f := range pics {
			f.release()
		}
		if errs > 0 {
			t.Fatalf("decode error at %d", e.ts)
		}
	}
	d := time.Duration(back-first) * time.Second / 90000
	if first != cardPES(segs[2], 0x100)[0].ts || d < 3*time.Second || d > 4100*time.Millisecond {
		t.Fatalf("card from %d for %v", first, d)
	}
}

// DASH channel in HLS: video-only segments (their own tables), the player switching to a bigger variant mid-card
func TestCardDashHLSVariants(t *testing.T) {
	cut := func(in []byte) [][]byte {
		var segs [][]byte
		var cur []byte
		for i := 0; i+188 <= len(in); i += 188 {
			p := in[i : i+188]
			pid := int(p[1]&0x1f)<<8 | int(p[2])
			if pid == 0x101 {
				continue // the sound is another rendition
			}
			if pid == 0x100 && p[1]&0x40 != 0 && videoKey(p) && len(cur) > 376*2 {
				segs = append(segs, cur)
				cur = append([]byte(nil), in[:376]...) // each segment starts with PAT and PMT
			}
			cur = append(cur, p...)
		}
		return append(segs, cur)
	}
	small, _ := cardTestTSSize(t, 320, 240)
	big, _ := cardTestTSSize(t, 640, 480)
	ss, bs := cut(small), cut(big)
	c := &conn{id: "dashviewer"}
	sess := &hlsSess{c: c}
	j := &cardJob{id: 7, secs: 3, img: redCard(), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	sizes := map[string]int{}
	cardSegs, resumedKey := 0, false
	dec := newFrameDecoder(false)
	defer dec.close()
	for k := 1; k < 9; k++ {
		seg := ss[k]
		if k >= 3 {
			seg = bs[k] // the player moved to the 640x480 variant
		}
		if k == 1 {
			c.card.Store(j)
		}
		before := append([]byte(nil), seg...)
		out := sess.cardDashSegment(seg)
		if !bytes.Equal(before, seg) {
			t.Fatal("the shared rendition was changed")
		}
		red := false
		for _, e := range cardPES(out, 0x100) {
			pics, errs := dec.decode(e.data)
			if errs > 0 {
				t.Fatalf("segment %d: decode error", k)
			}
			for _, f := range pics {
				if f.Cr[f.StrideC*f.H/4+f.W/4] >= 225 {
					red = true
					sizes[fmt.Sprintf("%dx%d", f.W, f.H)]++
				}
				f.release()
			}
		}
		if red {
			cardSegs++
		} else if cardSegs > 0 && !resumedKey {
			resumedKey = hasIDR(cardPES(out, 0x100)[0].data)
		}
		time.Sleep(time.Second) // a segment a second, as a player asks them
	}
	if j.stat["shown"] != 1 || j.stat["ended"] != 1 || cardSegs < 3 || !resumedKey {
		t.Fatalf("stats %v, %d card segments, back on a keyframe %v", j.stat, cardSegs, resumedKey)
	}
	if sizes["320x240"] == 0 || sizes["640x480"] == 0 {
		t.Fatalf("card sizes %v", sizes)
	}
}

// two players on one connection (same line, address, channel: TS and HLS) both get the card, each once
func TestCardSharedConnection(t *testing.T) {
	c := &conn{id: "shared"}
	j := &cardJob{id: 3, added: time.Now()}
	c.card.Store(j)
	var a, b int64
	if c.cardFor(&a) != j || c.cardFor(&b) != j || c.cardFor(&a) != nil || c.cardFor(&b) != nil {
		t.Fatal("each player once")
	}
	old := &cardJob{id: 4, added: time.Now().Add(-2 * cardPendTTL)}
	c.card.Store(old)
	if c.cardFor(&a) != nil {
		t.Fatal("a stale card is not shown")
	}
}
