package main

import (
	"context"
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// ---- a small Matroska writer: one AAC track, SimpleBlocks with laced frames (like mkvmerge writes audio) ----

func mkID(id uint32) []byte {
	switch {
	case id > 0xFFFFFF:
		return []byte{byte(id >> 24), byte(id >> 16), byte(id >> 8), byte(id)}
	case id > 0xFFFF:
		return []byte{byte(id >> 16), byte(id >> 8), byte(id)}
	case id > 0xFF:
		return []byte{byte(id >> 8), byte(id)}
	}
	return []byte{byte(id)}
}

func ebmlEl(id uint32, parts ...[]byte) []byte {
	var body []byte
	for _, p := range parts {
		body = append(body, p...)
	}
	size := make([]byte, 8)
	binary.BigEndian.PutUint64(size, uint64(len(body)))
	size[0] = 0x01 // 8-byte size
	return append(append(mkID(id), size...), body...)
}

func ebmlU(id uint32, v uint64) []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, v)
	return ebmlEl(id, b)
}

func ebmlF(id uint32, v float64) []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, math.Float64bits(v))
	return ebmlEl(id, b)
}

// laced: lacing 1 Xiph, 2 fixed, 3 EBML
func laced(frames [][]byte, lacing byte) []byte {
	out := []byte{byte(len(frames) - 1)}
	switch lacing {
	case 1:
		for _, f := range frames[:len(frames)-1] {
			n := len(f)
			for ; n >= 255; n -= 255 {
				out = append(out, 255)
			}
			out = append(out, byte(n))
		}
	case 3:
		v := uint64(len(frames[0]))
		out = append(out, 0x40|byte(v>>8), byte(v)) // 2-byte vint
		for i := 1; i < len(frames)-1; i++ {
			d := int64(len(frames[i])-len(frames[i-1])) + (1<<13 - 1) // signed 2-byte vint
			out = append(out, 0x40|byte(d>>8), byte(d))
		}
	}
	for _, f := range frames {
		out = append(out, f...)
	}
	return out
}

// lacedMKV: blocks of `per` frames (1 = no lacing) for `secs` seconds of AAC at rate
func lacedMKV(t *testing.T, rate, per int, lacing byte, secs float64) string {
	frame, _ := silentAAC([]byte{0x11, 0x90}) // AAC-LC stereo silence (the index below sets the rate)
	fi := 3
	for i, r := range aacRates {
		if r == rate {
			fi = i
		}
	}
	asc := []byte{byte(2<<3 | fi>>1), byte((fi&1)<<7 | 2<<3)}
	track := ebmlEl(0xAE, ebmlU(0xD7, 1), ebmlU(0x83, 2), ebmlEl(0x86, []byte("A_AAC")), ebmlEl(0x63A2, asc),
		ebmlEl(0xE1, ebmlF(0xB5, float64(rate)), ebmlU(0x9F, 2)))
	var clusters []byte
	total := int(secs * float64(rate) / 1024)
	for n := 0; n < total; n += per {
		k := min(per, total-n)
		fs := make([][]byte, k)
		for i := range fs {
			fs[i] = append([]byte{}, frame...)
			if lacing != 2 {
				fs[i] = append(fs[i], make([]byte, i%3)...) // different sizes (Xiph / EBML)
			}
		}
		ms := int64(n) * 1024 * 1000 / int64(rate)
		flags := byte(0x80)
		body := fs[0]
		if k > 1 {
			flags |= lacing << 1
			body = laced(fs, lacing)
		}
		block := append([]byte{0x81, 0, 0, flags}, body...) // track 1, relative time 0
		clusters = append(clusters, ebmlEl(0x1F43B675, ebmlU(0xE7, uint64(ms)), ebmlEl(0xA3, block))...)
	}
	seg := ebmlEl(0x18538067, ebmlEl(0x1549A966, ebmlU(0x2AD7B1, 1000000), ebmlF(0x4489, secs*1000)), ebmlEl(0x1654AE6B, track), clusters)
	p := filepath.Join(t.TempDir(), "laced.mkv")
	if err := os.WriteFile(p, append(ebmlEl(0x1A45DFA3, ebmlEl(0x4282, []byte("matroska"))), seg...), 0644); err != nil {
		t.Fatal(err)
	}
	return p
}

func mkvAudioPTS(t *testing.T, path string) []int64 {
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	st, _ := f.Stat()
	d, err := openDemux(".mkv", f, st.Size(), f)
	if err != nil {
		t.Fatal(err)
	}
	defer d.close()
	var pts []int64
	for {
		pk, err := d.next()
		if err != nil {
			return pts
		}
		if pk.tr.kind == "soun" {
			pts = append(pts, pk.pts)
		}
	}
}

// laced AAC frames of a Matroska block each get their own time (1024 samples apart), not the block's for all
func TestMKVLacedAudioPTS(t *testing.T) {
	for _, c := range []struct {
		name      string
		rate, per int
		lacing    byte
	}{
		{"xiph 48k", 48000, 8, 1}, {"ebml 44.1k", 44100, 8, 3}, {"fixed 48k", 48000, 8, 2}, {"no lacing 48k", 48000, 1, 0},
	} {
		pts := mkvAudioPTS(t, lacedMKV(t, c.rate, c.per, c.lacing, 3))
		if len(pts) < 100 {
			t.Fatalf("%s: %d audio frames", c.name, len(pts))
		}
		step := 1024 * 90000 / float64(c.rate)
		for i := 1; i < len(pts); i++ {
			d := float64(pts[i] - pts[i-1])
			// block times are in ms: at a block start the step may be off by the ms rounding, never 0
			if d <= 0 || d < step-91 || d > step+91 {
				t.Fatalf("%s: frame %d: PTS %d after %d (step %.0f, want %.1f)", c.name, i, pts[i], pts[i-1], d, step)
			}
		}
		t.Logf("%s: %d frames, steps of %.1f ticks", c.name, len(pts), float64(pts[len(pts)-1]-pts[0])/float64(len(pts)-1))
	}
}

// the created channel's TS output: every audio PES has its own, increasing PTS
func TestMKVLacedAudioTS(t *testing.T) {
	path := lacedMKV(t, 48000, 8, 1, 4)
	realtime = false
	defer func() { realtime = true }()
	h := testHub()
	c := Content{ID: 1, Type: "created", Sources: []string{path}}
	var prev *tsMuxer
	var ver byte
	pc := &pacer{t0: time.Now(), o0: 900000}
	if _, err := h.playItem(context.Background(), path, &c, &prev, &ver, 900000, pc, func() {}); err != nil {
		t.Logf("item ended: %v", err)
	}
	b := hubBytes(h)
	var pts []int64
	for i := 0; i+188 <= len(b); i += 188 {
		pk := b[i : i+188]
		if pk[1]&0x40 == 0 || pk[3]&0x10 == 0 {
			continue
		}
		off := 4
		if pk[3]&0x20 != 0 {
			off += 1 + int(pk[4])
		}
		p := pk[off:]
		if len(p) < 14 || p[0] != 0 || p[1] != 0 || p[2] != 1 || p[3] < 0xC0 || p[3] > 0xDF || p[7]&0x80 == 0 {
			continue
		}
		pts = append(pts, int64(p[9]>>1&7)<<30|int64(p[10])<<22|int64(p[11]>>1)<<15|int64(p[12])<<7|int64(p[13]>>1))
	}
	if len(pts) < 50 {
		t.Fatalf("%d audio PES in the output", len(pts))
	}
	dup := 0
	for i := 1; i < len(pts); i++ {
		if pts[i] <= pts[i-1] {
			dup++
		}
	}
	t.Logf("%d audio PES, first steps %v", len(pts), []int64{pts[1] - pts[0], pts[2] - pts[1], pts[8] - pts[7], pts[9] - pts[8]})
	if dup > 0 {
		t.Fatalf("%d audio PES with a PTS not after the previous one", dup)
	}
}

func TestAudioFrameSamples(t *testing.T) {
	for _, c := range []struct {
		name    string
		tr      *mp4Track
		f       []byte
		n, rate int
	}{
		{"aac 48k", &mp4Track{codec: "aac", asc: []byte{0x11, 0x90}}, nil, 1024, 48000},
		{"aac 44.1k", &mp4Track{codec: "aac", asc: []byte{0x12, 0x10}}, nil, 1024, 44100},
		{"he-aac core 24k", &mp4Track{codec: "aac", asc: []byte{0x2B, 0x10}}, nil, 1024, 24000},
		{"ac3 48k", &mp4Track{codec: "ac3"}, []byte{0x0B, 0x77, 0, 0, 0x00 | 0x14, 8 << 3}, 1536, 48000},
		{"ac3 44.1k", &mp4Track{codec: "ac3"}, []byte{0x0B, 0x77, 0, 0, 0x40 | 0x14, 8 << 3}, 1536, 44100},
		{"eac3 6 blocks", &mp4Track{codec: "eac3"}, []byte{0x0B, 0x77, 0, 0, 0x30, 16 << 3}, 1536, 48000},
		{"eac3 1 block", &mp4Track{codec: "eac3"}, []byte{0x0B, 0x77, 0, 0, 0x00, 16 << 3}, 256, 48000},
		{"mp3 44.1k", &mp4Track{codec: "mp3"}, []byte{0xFF, 0xFB, 0x90, 0x64}, 1152, 44100},
		{"unknown", &mp4Track{codec: "ac3"}, []byte{1, 2}, 0, 0},
	} {
		if n, r := audioFrameSamples(c.tr, c.f); n != c.n || r != c.rate {
			t.Fatalf("%s: %d samples at %d, want %d at %d", c.name, n, r, c.n, c.rate)
		}
	}
}
