package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// a TS source that keeps playing for a minute (tsSource ends after 10 s)
func longTS() http.HandlerFunc {
	gen := &tsGen{}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp2t")
		for i := 0; i < 600 && r.Context().Err() == nil; i++ {
			if _, err := w.Write(gen.second(250000)); err != nil {
				return
			}
			w.(http.Flusher).Flush()
			time.Sleep(100 * time.Millisecond)
		}
	}
}

func srcIdxWithin(h *Hub, want int, d time.Duration) (int, time.Duration) {
	t0 := time.Now()
	for {
		h.mu.Lock()
		i, on := h.srcIdx, h.lastErr == ""
		h.mu.Unlock()
		if i == want && on && time.Now().Unix()-h.lastData.Load() <= 2 || time.Since(t0) > d {
			return i, time.Since(t0)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// Settings > "Stay on the backup while viewers watch": source 1 working again is used only once nobody watches
func TestBackupStayWhileWatched(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	for _, on := range []bool{true, false} {
		testSettings(t, func(st *Settings) {
			st.ReconnTries, st.ReconnDelay, st.DownRetry, st.PrimaryCheck, st.PriorityBackup = 3, 1, 0, 10, true
			st.BackupStay = nil // default: on
			if !on {
				st.BackupStay = new(bool)
			}
		})
		var good atomic.Bool
		ts1, ts2 := longTS(), longTS()
		a := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !good.Load() {
				http.NotFound(w, r)
				return
			}
			ts1(w, r)
		}))
		b := httptest.NewServer(ts2)
		id := int64(990410)
		if !on {
			id++
		}
		h := getHub(id, Content{ID: id, Sources: []string{a.URL + "/live/1.ts", b.URL + "/backup/1.ts"}, Enabled: true, AlwaysOn: true})
		edge := liveEdge(h)
		resp, _ := edgeFirst(t, edge.URL)
		go io.Copy(io.Discard, resp.Body)
		if i, d := srcIdxWithin(h, 1, 10*time.Second); i != 1 {
			t.Fatalf("on=%v: the backup does not play (source %d after %s)", on, i+1, d)
		}
		good.Store(true)
		if on {
			if i, _ := srcIdxWithin(h, 0, 25*time.Second); i != 1 {
				t.Fatalf("source 1 came back: the channel left the backup under its viewer (source %d)", i+1)
			}
			resp.Body.Close()
			i, d := srcIdxWithin(h, 0, 20*time.Second)
			if i != 0 {
				t.Fatalf("nobody watches any more: back to source 1 expected, still on source %d after %s", i+1, d)
			}
			t.Logf("on: stayed on the backup 25 s with a viewer, back to source 1 %s after the viewer left", d.Round(time.Second))
		} else {
			i, d := srcIdxWithin(h, 0, 20*time.Second)
			resp.Body.Close()
			if i != 0 {
				t.Fatalf("off: back to source 1 expected while watched, still on source %d after %s", i+1, d)
			}
			t.Logf("off: back to source 1 %s after it came back, viewer watching", d.Round(time.Second))
		}
		stopHub(id, true)
		edge.Close()
		a.Close()
		b.Close()
	}
}

// a child server relaying the channel counts as a viewer only while it tells someone watches there
func TestBackupStayRelayBeacon(t *testing.T) {
	var got []string
	var mu sync.Mutex
	parent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = append(got, r.URL.Query().Get("watch"))
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer parent.Close()
	child := &Hub{id: 990420}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go child.relayBeacon(ctx, parent.URL+"/relay/990420/2/tok.ts", &Content{ID: 990420})
	time.Sleep(500 * time.Millisecond)
	child.viewers.Add(1) // a viewer on the child
	time.Sleep(2500 * time.Millisecond)
	child.viewers.Add(-1)
	time.Sleep(2500 * time.Millisecond)
	mu.Lock()
	seq := strings.Join(got, ",")
	mu.Unlock()
	if seq != "0,1,0" {
		t.Fatalf("the child tells its viewers when they change: %q, want 0,1,0", seq)
	}
	// the parent side
	p := &Hub{id: 990421}
	p.viewers.Add(1)
	p.relays.Add(1) // one child relaying, nothing told yet: watching
	if !p.watched() {
		t.Fatal("a child that never told (older engine) must count as watching")
	}
	beaconSet(990421, 2, false)
	if p.watched() {
		t.Fatal("a child telling nobody watches there must not hold the channel on its backup")
	}
	beaconSet(990421, 2, true)
	if !p.watched() {
		t.Fatal("a child with viewers must count as watching")
	}
	beaconSet(990421, 2, false)
	p.relays.Add(1)
	p.viewers.Add(1) // a second child, silent
	if !p.watched() {
		t.Fatal("a second child that never told must count as watching")
	}
	t.Logf("child told %s; parent: silent child = watching, told 0 = not, told 1 = watching", seq)
	// an older parent (no 204) is told once, not every 2 s
	var old atomic.Int32
	op := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { old.Add(1); w.WriteHeader(200) }))
	defer op.Close()
	go child.relayBeacon(ctx, op.URL+"/relay/990420/2/tok.ts", &Content{ID: 990420})
	time.Sleep(4500 * time.Millisecond)
	if old.Load() != 1 {
		t.Fatalf("an older parent was asked %d times", old.Load())
	}
}
