package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// a segment whose deadline passes while it waits for a place of its channel is dropped, never downloaded late
func TestDownloadQueuedPastDeadline(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1); w.Write([]byte("x")) }))
	defer srv.Close()
	ds := newDashSession(srv.URL+"/live.mpd", Content{ID: 1})
	for i := 0; i < cap(ds.slots); i++ {
		ds.slots <- struct{}{}
	}
	t0 := time.Now()
	_, err := ds.download(context.Background(), srv.URL+"/1.m4s", "", time.Now().Add(150*time.Millisecond), time.Second, &segEntry{done: make(chan struct{})})
	if !errors.Is(err, errQueuedLate) || time.Since(t0) > time.Second || hits.Load() != 0 {
		t.Fatalf("err %v after %v, %d requests", err, time.Since(t0), hits.Load())
	}
}

// a segment waiting before its next try gives its place of the server back
func TestDownloadRetryFreesServerSlot(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		c, _, _ := w.(http.Hijacker).Hijack()
		c.Close() // network trouble: asked again after a pause
	}))
	defer srv.Close()
	ds := newDashSession(srv.URL+"/live.mpd", Content{ID: 1})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		ds.download(ctx, srv.URL+"/1.m4s", "", time.Now().Add(10*time.Second), time.Second, &segEntry{done: make(chan struct{})})
		close(done)
	}()
	for hits.Load() == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(100 * time.Millisecond)
	if n := len(segSlots); n != 0 {
		t.Fatalf("%d server places held during the pause before the next try", n)
	}
	cancel()
	<-done
	if n := len(segSlots); n != 0 {
		t.Fatalf("%d server places left after the end", n)
	}
}
