package main

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

func testHub() *Hub {
	setMu.Lock()
	set.StallTimeout, set.HLSSegment = 10, 4
	setMu.Unlock()
	return &Hub{id: 1, buf: make([]byte, ringSize), notify: make(chan struct{}), seg: newSegmenter(), prober: newProber()}
}

// NP_TEST_ITEMS=/tmp/cc/a.mkv,/tmp/cc/b.mp4 NP_TEST_OUT=/tmp/cc/out.ts go test -run TestPlaylist
func TestPlaylist(t *testing.T) {
	items := os.Getenv("NP_TEST_ITEMS")
	if items == "" {
		t.Skip("no NP_TEST_ITEMS")
	}
	realtime = false
	h := testHub()
	c := Content{ID: 1, Type: "created", Sources: strings.Split(items, ",")}
	// one pass through the list (pullPlaylist loops forever)
	var prev *tsMuxer
	var ver byte
	out := int64(900000)
	pc := &pacer{t0: time.Now(), o0: out}
	for i, src := range c.Sources {
		end, err := h.playItem(context.Background(), src, &c, &prev, &ver, out, pc, func() {})
		t.Logf("item %d %s: start %.2fs end %.2fs err=%v", i+1, src, float64(out)/90000, float64(end)/90000, err)
		if end > out {
			out = end + 18000
		}
	}
	t.Logf("bytes=%d info=%+v", h.w, h.prober.get())
	n := min(h.w, int64(ringSize))
	os.WriteFile(os.Getenv("NP_TEST_OUT"), h.buf[:n], 0644)
}

// NP_TEST_AUDIO=/tmp/cc/r.mp3 NP_TEST_CODEC=mp3 NP_TEST_OUT=/tmp/cc/radio.ts go test -run TestAudio
func TestAudio(t *testing.T) {
	f, err := os.Open(os.Getenv("NP_TEST_AUDIO"))
	if err != nil {
		t.Skip("no NP_TEST_AUDIO")
	}
	h := testHub()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	t.Logf("ended: %v bytes=%d", h.pullAudio(ctx, cancel, f, os.Getenv("NP_TEST_CODEC"), func() {}), h.w)
	t.Logf("info=%+v", h.prober.get())
	os.WriteFile(os.Getenv("NP_TEST_OUT"), h.buf[:h.w], 0644)
}

func TestVTT(t *testing.T) {
	b, err := os.ReadFile("/tmp/cc/s.srt")
	if err != nil {
		t.Skip()
	}
	t.Logf("\n%s", toVTT(b))
}
