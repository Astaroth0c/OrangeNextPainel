package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// a slow segment is asked twice, except on ClearKey channels while Settings > dash_hedge_clearkey is off
func TestHedgeClearKeyOption(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		time.Sleep(300 * time.Millisecond)
		w.Write([]byte("segment-bytes"))
	}))
	defer srv.Close()
	on, off := true, false
	defer func() { setMu.Lock(); set.HedgeClearKey = nil; setMu.Unlock() }()
	for _, c := range []struct {
		name  string
		keys  string
		hedge *bool
		want  int32
	}{
		{"clearkey, setting absent", "00112233445566778899aabbccddeeff", nil, 1},
		{"clearkey, setting off", "00112233445566778899aabbccddeeff", &off, 1},
		{"clearkey, setting on", "00112233445566778899aabbccddeeff", &on, 2},
		{"no keys", "", nil, 2},
	} {
		setMu.Lock()
		set.HedgeClearKey = c.hedge
		setMu.Unlock()
		hits.Store(0)
		ds := newDashSession(srv.URL+"/live.mpd", Content{ID: 1, DRMKeys: c.keys})
		b, err := ds.hedged(context.Background(), srv.URL+"/1.m4s", "", 5*time.Second, 50*time.Millisecond)
		if err != nil || string(b) != "segment-bytes" {
			t.Fatalf("%s: got %q %v", c.name, b, err)
		}
		time.Sleep(400 * time.Millisecond)
		if n := hits.Load(); n != c.want {
			t.Fatalf("%s: %d requests, want %d", c.name, n, c.want)
		}
	}
}
