package main

import (
	"bytes"
	"testing"

	"github.com/gen2brain/h264/avc"
	go264 "github.com/oops1/go.264"
)

// synthSwitchTS: a channel whose quality changes at a keyframe like adaptive quality does (320x240 at 50 fps, then
// 160x120 at 25 fps), timestamps continuous, one TS
func synthSwitchTS(t *testing.T) []byte {
	vt := &mp4Track{kind: "vide", codec: "avc", raw: true}
	at := &mp4Track{kind: "soun", codec: "aac", raw: true}
	m := newTSMux([]*mp4Track{vt, at})
	var ss []muxSample
	pts := int64(90000)
	for _, q := range []struct{ w, h, fps, n int }{{320, 240, 50, 100}, {160, 120, 25, 50}} {
		enc, err := go264.NewEncoder(go264.EncoderConfig{Width: q.w, Height: q.h, FPSNum: q.fps, FPSDen: 1, GOPSize: q.fps, QP: 26, ForceSoftware: true, MotionSearch: go264.MotionSearchZero})
		if err != nil {
			t.Fatal(err)
		}
		yuv := make([]byte, q.w*q.h*3/2)
		for f := 0; f < q.n; f++ {
			for y := 0; y < q.h; y++ {
				for x := 0; x < q.w; x++ {
					yuv[y*q.w+x] = byte(40 + (x+f*4)%160)
				}
			}
			for i := q.w * q.h; i < len(yuv); i++ {
				yuv[i] = 128
			}
			b, err := enc.Encode(yuv)
			if err != nil || len(b) == 0 {
				t.Fatalf("encode: %v (%d bytes)", err, len(b))
			}
			ss = append(ss, muxSample{st: m.stream(vt), pts: pts, dts: pts, data: b, key: hasIDR(b)})
			pts += int64(90000 / q.fps)
		}
		enc.Close()
	}
	for a := int64(90000); a < pts; a += 1920 {
		ss = append(ss, muxSample{st: m.stream(at), pts: a, dts: a, data: append([]byte{0xFF, 0xF1, 0x50, 0x80, 0x02, 0x1F, 0xFC}, make([]byte, 9)...)})
	}
	m.write(ss)
	return m.take()
}

// the transcode follows a quality change of its source (adaptive quality): new size and frame rate taken at the
// keyframe, the pictures' times kept, no picture lost, the output decodes in both sizes
func TestTranscodeQualitySwitch(t *testing.T) {
	var out bytes.Buffer
	if err := runLogo(logoJob{Quality: "eco"}, bytes.NewReader(synthSwitchTS(t)), &out, func(map[string]any) {}); err != nil {
		t.Fatal(err)
	}
	var vids []testPES
	for _, p := range splitPES(out.Bytes()) {
		if p.pid == 0x100 {
			vids = append(vids, p)
		}
	}
	if len(vids) < 145 {
		t.Fatalf("video frames out = %d, want 150", len(vids))
	}
	for i := 1; i < len(vids); i++ {
		want := int64(1800)
		if vids[i].pts > 90000+100*1800 {
			want = 3600
		}
		if d := vids[i].pts - vids[i-1].pts; d != want {
			t.Fatalf("picture %d (pts %d): step %d, want %d", i, vids[i].pts, d, want)
		}
	}
	var d avc.Decoder
	var au []byte
	for _, v := range vids {
		au = append(au, v.data...)
	}
	sizes := map[int]int{}
	for _, nal := range avc.SplitAnnexB(au) {
		ps, _ := d.DecodeNAL(nal)
		for _, p := range ps {
			sizes[p.CropW]++
			p.Release()
		}
	}
	for _, p := range d.Flush() {
		sizes[p.CropW]++
		p.Release()
	}
	if sizes[320] < 95 || sizes[160] < 45 {
		t.Fatalf("decoded pictures by width %v, want ~100 at 320 then ~50 at 160", sizes)
	}
}
