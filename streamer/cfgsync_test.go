package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// a load balancer that missed the panel's reload (edit made while it reconnected) applies the edit from its local copy
func TestMissedReloadAppliedFromCopy(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	testSettings(t, func(st *Settings) { st.ReconnTries, st.ReconnDelay = 3, 1 })
	cfgCheckDelay = time.Second
	defer func() { cfgCheckDelay = 15 * time.Second }()
	var hits [5]atomic.Int32
	srcs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := int(r.URL.Path[len(r.URL.Path)-4] - '0') // /src/N.ts
		hits[n].Add(1)
		longTS()(w, r)
	}))
	defer srcs.Close()
	src := func(n int) string { return srcs.URL + "/src/" + string(rune('0'+n)) + ".ts" }
	id := int64(990430)
	mk := func(n int) Content {
		return Content{ID: id, Name: "copy test", Sources: []string{src(n)}, ServerIDs: []int64{nodeID}, Enabled: true, AlwaysOn: true, Type: "live"}
	}
	var pmu sync.Mutex
	pcfg := mk(1)
	panel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pmu.Lock()
		defer pmu.Unlock()
		if strings.HasSuffix(r.URL.Path, "/internal/stream/990430") {
			if pcfg.ID == 0 {
				w.Write([]byte("null"))
				return
			}
			json.NewEncoder(w).Encode(pcfg)
			return
		}
		w.Write([]byte("{}"))
	}))
	defer panel.Close()
	prevBase := panelBase.Load()
	u := panel.URL
	panelBase.Store(&u)
	defer panelBase.Store(prevBase)
	repMu.Lock()
	prevRep := rep
	rep = newReplica()
	c1 := mk(1)
	rep.Streams[id] = &c1
	repMu.Unlock()
	defer func() { repMu.Lock(); rep = prevRep; repMu.Unlock() }()
	setPanel := func(c Content) { pmu.Lock(); pcfg = c; pmu.Unlock() }
	rows := func(c Content) []byte {
		b, _ := json.Marshal(map[string]any{"t": "rows", "k": "streams", "rows": []Content{c}})
		return b
	}
	pulling := func(n int, d time.Duration) bool {
		for t0 := time.Now(); time.Since(t0) < d; time.Sleep(200 * time.Millisecond) {
			if h := findHub(id); h != nil && hits[n].Load() > 0 && h.status() == "online" {
				h.mu.Lock()
				ok := h.cfg.Sources[0] == src(n)
				h.mu.Unlock()
				if ok {
					return true
				}
			}
		}
		return false
	}
	getHub(id, mk(1))
	defer stopHub(id, true)
	if !pulling(1, 10*time.Second) {
		t.Fatal("the channel does not play")
	}
	// 1) edited while the LB was unreachable: the copy changes, no reload comes
	setPanel(mk(2))
	handleMsg(rows(mk(2)))
	if !pulling(2, 8*time.Second) {
		t.Fatal("a missed reload: the channel still plays its old source")
	}
	t.Log("missed reload: the new source plays")
	// 2) the reload came with "Restart on edit" off: the change waits for the next restart, no restart from the copy
	setPanel(mk(3))
	handleMsg(rows(mk(3)))
	reloadStream(id, "never")
	time.Sleep(4 * time.Second)
	if hits[3].Load() != 0 {
		t.Fatal(`"Restart on edit" off: the copy check restarted the channel`)
	}
	t.Log(`reload with "Restart on edit" off: no restart from the copy`)
	// 3) a full copy after a reconnect, with an edit made meanwhile
	setPanel(mk(4))
	c4 := mk(4)
	for _, m := range [][]byte{[]byte(`{"t":"snap","seq":5}`), rows(c4), []byte(`{"t":"snap_end"}`)} {
		handleMsg(m)
	}
	if !pulling(4, 8*time.Second) {
		t.Fatal("a full copy after a reconnect: the channel still plays its old source")
	}
	t.Log("full copy after a reconnect: the new source plays")
	// 4) deleted meanwhile: a full copy without it stops it
	setPanel(Content{})
	for _, m := range [][]byte{[]byte(`{"t":"snap","seq":6}`), []byte(`{"t":"snap_end"}`)} {
		handleMsg(m)
	}
	for t0 := time.Now(); findHub(id) != nil && time.Since(t0) < 6*time.Second; time.Sleep(200 * time.Millisecond) {
	}
	if findHub(id) != nil {
		t.Fatal("a channel deleted while the LB was unreachable keeps running")
	}
	t.Log("deleted meanwhile: stopped")
}
