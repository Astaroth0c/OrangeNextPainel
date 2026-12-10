package main

import (
	"testing"
	"time"
)

func screenConn(id, ip string, line int64, ago time.Duration) {
	connMu.Lock()
	conns[id] = &conn{id: id, line: line, kill: make(chan struct{}), started: time.Now().Add(-ago)}
	localOpen[id] = map[string]any{"ip": ip}
	connMu.Unlock()
}

func screenClean(ids ...string) {
	connMu.Lock()
	for _, id := range ids {
		delete(conns, id)
		delete(localOpen, id)
	}
	connMu.Unlock()
}

// a viewer replaced by a newer connection of its line asks the panel again when it comes back (its cached answer is
// forgotten), else both places keep playing on a one-screen line
func TestReplacedViewerAsksAgain(t *testing.T) {
	authMu.Lock()
	authCache["u|p|live|5|198.51.100.1|ts|0"] = authEntry{&AuthResult{ConnID: "scr-old"}, time.Now().Add(20 * time.Second)}
	authCache["u|p|live|5|198.51.100.2|ts|0"] = authEntry{&AuthResult{ConnID: "scr-new"}, time.Now().Add(20 * time.Second)}
	authMu.Unlock()
	closeConnsLocal([]string{"scr-old"})
	authMu.Lock()
	_, old := authCache["u|p|live|5|198.51.100.1|ts|0"]
	_, cur := authCache["u|p|live|5|198.51.100.2|ts|0"]
	delete(authCache, "u|p|live|5|198.51.100.2|ts|0")
	authMu.Unlock()
	if old || !cur {
		t.Fatalf("closed viewer's answer kept %v, other viewer's dropped %v", old, !cur)
	}
}

// One IP per line, like XC VM: the IP of the line's oldest connection is the accepted one
func TestOneIPKeepsOldest(t *testing.T) {
	l := &rLine{ID: 91, Max: 3}
	screenConn("scr-a", "198.51.100.10", 91, 10*time.Minute)
	screenConn("scr-b", "203.0.113.20", 91, time.Minute)
	defer screenClean("scr-a", "scr-b", "scr-c", "scr-d")
	if e := admitLocal(l, "scr-c", "198.51.100.10", "qa", "live", 6, "ts", "QA", true); e != nil {
		t.Fatalf("the oldest connection's IP is refused: %v", e)
	}
	if e := admitLocal(l, "scr-d", "203.0.113.20", "qa", "live", 7, "ts", "QA", true); e == nil || e.msg != "line already in use from another IP" {
		t.Fatalf("another IP than the oldest connection's is let in: %v", e)
	}
}
