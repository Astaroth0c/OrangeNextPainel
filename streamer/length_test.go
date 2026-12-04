package main

import (
	"context"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// created channel: the length written in an MP4 / MKV is read when the item opens, so "next in N min" shows on the first loop
func TestItemLength(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("no ffmpeg")
	}
	dir := t.TempDir()
	for _, ext := range []string{"mp4", "mkv"} {
		f := filepath.Join(dir, "a."+ext)
		cmd := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25", "-f", "lavfi", "-i", "sine=frequency=440",
			"-t", "7", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-y", f)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg %s: %v %s", ext, err, out)
		}
		fh, _ := os.Open(f)
		st, _ := fh.Stat()
		d, err := openDemux("."+ext, fh, st.Size(), fh)
		if err != nil {
			t.Fatalf("%s: %v", ext, err)
		}
		l, ok := d.(interface{ length() float64 })
		if !ok || math.Abs(l.length()-7) > 0.5 {
			t.Fatalf("%s: length %v, want ~7 s", ext, l)
		}
		d.close()

		// published on the hub while it plays, unless a measured length is already known
		realtime = false
		h := testHub()
		h.now = &nowPlaying{index: 1, total: 1, start: time.Now()}
		c := Content{ID: 1, Type: "created", Sources: []string{f}}
		var prev *tsMuxer
		var ver byte
		pc := &pacer{t0: time.Now(), o0: 900000}
		h.playItem(context.Background(), f, &c, &prev, &ver, 900000, pc, func() {})
		if math.Abs(h.now.dur-7) > 0.5 {
			t.Fatalf("%s: hub duration %v, want ~7", ext, h.now.dur)
		}
		h.now = &nowPlaying{dur: 9.9, measured: true}
		h.playItem(context.Background(), f, &c, &prev, &ver, 900000, pc, func() {})
		if h.now.dur != 9.9 {
			t.Fatalf("%s: measured length replaced: %v", ext, h.now.dur)
		}
	}
}
