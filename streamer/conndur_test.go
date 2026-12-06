package main

import (
	"encoding/json"
	"testing"
	"time"
)

// a viewer moved to the new engine on an update keeps the time it connected (Live connections duration)
func TestHandoverKeepsStart(t *testing.T) {
	l := &rLine{ID: 77, Max: 2}
	if e := admitLocal(l, "dur-c1", "198.51.100.7", "qa", "live", 5, "ts", "QA", false); e != nil {
		t.Fatalf("admit: %v", e)
	}
	connMu.Lock()
	o := localOpen["dur-c1"]
	connMu.Unlock()
	st, ok := o["started"].(int64)
	if !ok || time.Now().Unix()-st > 2 {
		t.Fatalf("the open tells the panel when the viewer connected: %v", o["started"])
	}
	past := time.Now().Add(-90 * time.Minute)
	c := &conn{id: "dur-c1", line: 77, kill: make(chan struct{}), started: past}
	connMu.Lock()
	conns[c.id] = c
	o["started"] = past.Unix()
	connMu.Unlock()
	b, _ := json.Marshal(connState(c)) // what the old engine hands over
	connMu.Lock()
	delete(conns, c.id)
	delete(localOpen, c.id)
	connMu.Unlock()
	var s connSt
	if err := json.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	n := adoptConn(s, false)
	connMu.Lock()
	o2 := localOpen["dur-c1"]
	connMu.Unlock()
	out, _ := json.Marshal(o2) // what the new engine tells the panel again
	var m map[string]any
	json.Unmarshal(out, &m)
	if int64(m["started"].(float64)) != past.Unix() || !n.started.Equal(time.Unix(past.Unix(), 0)) {
		t.Fatalf("start lost on the handover: open %v, conn %v, want %d", m["started"], n.started.Unix(), past.Unix())
	}
	// handed over by an engine that did not tell the start in its open
	delete(s.Open, "started")
	connMu.Lock()
	delete(conns, c.id)
	delete(localOpen, c.id)
	connMu.Unlock()
	adoptConn(s, false)
	connMu.Lock()
	got := localOpen["dur-c1"]["started"]
	delete(conns, c.id)
	delete(localOpen, c.id)
	connMu.Unlock()
	if got != past.Unix() {
		t.Fatalf("an older engine's viewer keeps its start too: %v", got)
	}
}
