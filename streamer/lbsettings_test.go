package main

import (
	"encoding/json"
	"slices"
	"testing"
	"time"
)

func TestOfflineAdmission(t *testing.T) {
	defer panelSeen.Store(time.Now().Unix())
	wsUp.Store(false)
	panelSeen.Store(time.Now().Add(-2 * time.Hour).Unix())
	for _, c := range []struct {
		mode  string
		hours int
		want  bool
	}{{"local", 0, false}, {"", 0, false}, {"allow", 0, false}, {"deny", 0, true}, {"local", 1, true}, {"local", 3, false}} {
		if got := offlineRefused(Settings{OfflineAdmission: c.mode, PartitionHours: c.hours}, "c1"); got != c.want {
			t.Fatalf("%s/%dh: got %v want %v", c.mode, c.hours, got, c.want)
		}
	}
	connMu.Lock()
	localOpen["c1"] = map[string]any{}
	connMu.Unlock()
	if offlineRefused(Settings{OfflineAdmission: "deny"}, "c1") {
		t.Fatal("a viewer already watching here keeps playing")
	}
	connMu.Lock()
	delete(localOpen, "c1")
	connMu.Unlock()
	panelSeen.Store(time.Now().Add(-10 * time.Second).Unix())
	if offlineRefused(Settings{OfflineAdmission: "deny"}, "c1") {
		t.Fatal("10 s of silence is not an unreachable main server")
	}
	wsUp.Store(true)
	panelSeen.Store(time.Now().Add(-2 * time.Hour).Unix())
	if offlineRefused(Settings{OfflineAdmission: "deny"}, "c1") {
		t.Fatal("link up: main reachable")
	}
	wsUp.Store(false)
}

func TestHeartbeatEvery(t *testing.T) {
	setMu.Lock()
	old := set
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	for in, want := range map[int]time.Duration{0: 10 * time.Second, 2: 2 * time.Second, 10: 10 * time.Second, 11: 10 * time.Second} {
		setMu.Lock()
		set.HeartbeatS = in
		setMu.Unlock()
		if got := hbEvery(); got != want {
			t.Fatalf("%d: got %v want %v", in, got, want)
		}
	}
}

func TestApplyLBSettings(t *testing.T) {
	setMu.Lock()
	old := set
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	var s Settings
	if err := json.Unmarshal([]byte(`{"ssl_off_nodes":[1,3],"lb_heartbeat_s":2,"lb_offline_admission":"deny","lb_partition_tolerance_h":6}`), &s); err != nil {
		t.Fatal(err)
	}
	applySettings(s)
	c := cfg()
	if !slices.Equal(c.SSLOff, []int64{1, 3}) || c.HeartbeatS != 2 || c.OfflineAdmission != "deny" || c.PartitionHours != 6 {
		t.Fatalf("not applied: %+v %d %q %d", c.SSLOff, c.HeartbeatS, c.OfflineAdmission, c.PartitionHours)
	}
}
