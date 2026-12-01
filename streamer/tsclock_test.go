package main

import (
	"encoding/binary"
	"testing"
)

// edit lists are applied as ffmpeg does: the first media edit's start less the empty edits before it, none when absurd
func TestElstShift(t *testing.T) {
	v0 := func(entries ...[2]int64) []byte {
		b := make([]byte, 8)
		binary.BigEndian.PutUint32(b[4:], uint32(len(entries)))
		for _, e := range entries {
			b = binary.BigEndian.AppendUint32(b, uint32(e[0]))
			b = binary.BigEndian.AppendUint32(b, uint32(int32(e[1])))
			b = binary.BigEndian.AppendUint32(b, 1<<16)
		}
		return b
	}
	v1 := make([]byte, 8, 28)
	v1[0] = 1
	binary.BigEndian.PutUint32(v1[4:], 1)
	v1 = binary.BigEndian.AppendUint64(v1, 0)
	v1 = binary.BigEndian.AppendUint64(v1, 2048)
	v1 = binary.BigEndian.AppendUint32(v1, 1<<16)
	for _, c := range []struct {
		name string
		el   []byte
		want int64
	}{
		{"audio priming", v0([2]int64{0, 1024}), 1024},
		{"version 1", v1, 2048},
		{"empty edit first (a delay)", v0([2]int64{500, -1}, [2]int64{0, 1024}), 1024 - 500*48000/1000},
		{"only an empty edit", v0([2]int64{500, -1}), 0},
		{"a live stamp, not an offset", v0([2]int64{0, 48000 * 3600}), 0},
		{"none", nil, 0},
	} {
		if got := elstShift(c.el, 1000, 48000); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}
}

// the muxer: PCR 0.7 s behind the video decode time, a negative composition offset moves decode times back (PTS
// untouched, PTS >= DTS), an edit list offset moves all the track's timestamps
func TestTSMuxClockAndComposition(t *testing.T) {
	vt := &mp4Track{id: 1, kind: "vide", codec: "avc", timescale: 90000}
	at := &mp4Track{id: 2, kind: "soun", codec: "aac", timescale: 48000, asc: []byte{0x11, 0x90}, elst: 1024}
	m := newTSMux([]*mp4Track{vt, at})
	vs, as := m.streams[0], m.streams[1]
	const t0 = 900000
	var ss []muxSample
	for i := int64(0); i < 4; i++ {
		ss = append(ss, muxSample{st: vs, dts: t0 + i*3000, pts: t0 + i*3000 - 3000, data: []byte{0, 0, 0, 1, 0x65}, key: i == 0})
		ss = append(ss, muxSample{st: as, dts: t0 + i*1920, pts: t0 + i*1920, data: []byte{0xFF, 0xF1, 0x50, 0x80, 0x01, 0x7F, 0xFC, 0x21}})
	}
	m.write(ss)
	out := m.take()
	ts := func(b []byte) int64 {
		return int64(b[0]>>1&7)<<30 | int64(b[1])<<22 | int64(b[2]>>1)<<15 | int64(b[3])<<7 | int64(b[4]>>1)
	}
	var vPTS, vDTS, aPTS []int64
	var pcr []int64
	for i := 0; i+188 <= len(out); i += 188 {
		pk := out[i : i+188]
		pid := uint16(pk[1]&0x1f)<<8 | uint16(pk[2])
		o := 4
		if pk[3]&0x20 != 0 {
			if pk[4] >= 7 && pk[5]&0x10 != 0 {
				pcr = append(pcr, int64(pk[6])<<25|int64(pk[7])<<17|int64(pk[8])<<9|int64(pk[9])<<1|int64(pk[10]>>7))
			}
			o += 1 + int(pk[4])
		}
		if pk[1]&0x40 == 0 || o+14 > 188 || pk[o] != 0 || pk[o+1] != 0 || pk[o+2] != 1 {
			continue
		}
		h := pk[o:]
		p, d := ts(h[9:]), ts(h[9:])
		if h[7]&0x40 != 0 {
			d = ts(h[14:])
		}
		switch pid {
		case vs.pid:
			vPTS, vDTS = append(vPTS, p), append(vDTS, d)
		case as.pid:
			aPTS = append(aPTS, p)
		}
	}
	if len(vPTS) != 4 || len(aPTS) == 0 || len(pcr) != 4 {
		t.Fatalf("video PES %d, audio PES %d, PCRs %d", len(vPTS), len(aPTS), len(pcr))
	}
	for i := range vPTS {
		if want := int64(t0 + i*3000 - 3000); vPTS[i] != want {
			t.Errorf("video PTS %d = %d, want %d (its presentation time untouched)", i, vPTS[i], want)
		}
		if vDTS[i] > vPTS[i] {
			t.Errorf("video DTS %d after its PTS %d", vDTS[i], vPTS[i])
		}
		if i > 0 && vDTS[i] <= vDTS[i-1] {
			t.Errorf("video DTS going back: %d after %d", vDTS[i], vDTS[i-1])
		}
		if pcr[i] != vDTS[i]-pcrDelay {
			t.Errorf("PCR %d, want DTS - 0.7 s (%d)", pcr[i], vDTS[i]-pcrDelay)
		}
	}
	if aPTS[0] != t0-1920 {
		t.Errorf("audio PTS %d, want %d (its edit list: 1024 samples earlier)", aPTS[0], t0-1920)
	}
	if len(aPTS) != 4 {
		t.Errorf("%d audio PES for 4 frames, want one each (sent next to the picture of their time)", len(aPTS))
	}
	for i := 1; i < len(aPTS); i++ {
		if aPTS[i]-aPTS[i-1] != 1920 {
			t.Errorf("audio PES %d at +%d, want +1920", i, aPTS[i]-aPTS[i-1])
		}
	}
}
