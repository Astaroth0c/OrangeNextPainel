package main

import (
	"context"
	"os"
	"testing"
	"time"
)

// NP_TEST_MPD=<url> NP_TEST_KEYS=<kid:key> NP_TEST_OUT=/tmp/x.ts go test -run TestDashPull
func TestDashPull(t *testing.T) {
	src := os.Getenv("NP_TEST_MPD")
	if src == "" {
		t.Skip("no NP_TEST_MPD")
	}
	h := &Hub{id: 1, buf: make([]byte, ringSize), notify: make(chan struct{})}
	h.seg = newSegmenter()
	c := Content{ID: 1, Sources: []string{src}, DRMKeys: os.Getenv("NP_TEST_KEYS")}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- h.pull(ctx, src, &c, func() { t.Log("data flowing") }) }()
	time.Sleep(20 * time.Second)
	if ds := h.dash.Load(); ds != nil {
		for _, r := range ds.snapshot() {
			t.Logf("rep %s %s %s %dx%d bw=%d lang=%s segs=%d", r.key, r.kind, r.codecs, r.width, r.height, r.bw, r.lang, len(r.segs))
		}
	}
	err := <-done
	t.Logf("pull ended: %v, bytes=%d tracks=%v", err, h.w, h.tracks.Load())
	n := min(h.w, int64(ringSize))
	os.WriteFile(os.Getenv("NP_TEST_OUT"), h.buf[:n], 0644)
}
