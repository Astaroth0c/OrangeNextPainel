package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// like XC VM per stream: a playing channel shows its RAM (TS ring + HLS segments) and its CPU (% of one core)
func TestChannelUsageInStats(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	src := httptest.NewServer(http.HandlerFunc(tsSource(t)))
	defer src.Close()
	h := getHub(990501, Content{Sources: []string{src.URL + "/live/u/p/1.ts"}, Enabled: true, AlwaysOn: true})
	defer stopHub(990501, true)
	var st map[string]any
	var mem map[string]int64
	var cpu map[string]float64
	// measured every 5 s: the first sample may come before the source plays (busy machine)
	for t0 := time.Now(); time.Since(t0) < 20*time.Second; time.Sleep(time.Second) {
		st = h.stats(0)
		mem, _ = st["mem"].(map[string]int64)
		cpu, _ = st["cpu"].(map[string]float64)
		if cpu["out"] > 0 && time.Since(t0) > 6*time.Second {
			break
		}
	}
	if mem["total"] <= 0 || mem["ring"] <= 0 {
		t.Fatalf("RAM of the channel: %v", mem)
	}
	if cpu == nil || cpu["total"] <= 0 || cpu["total"] > 100 || cpu["out"] <= 0 {
		t.Fatalf("CPU of the channel: %v", cpu)
	}
	t.Logf("RAM %v, CPU %v (status %v)", mem, cpu, st["status"])
}
