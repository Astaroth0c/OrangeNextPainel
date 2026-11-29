package main

import (
	"runtime/debug"
	"testing"
)

func TestMemAutoLimit(t *testing.T) {
	total, avail := sysMem()
	if total <= 0 || avail <= 0 || avail > total {
		t.Fatalf("bad system memory: total %d avail %d", total, avail)
	}
	t.Setenv("NP_MEMLIMIT_MB", "auto")
	memInit()
	lim := memLimit.Load()
	if !memAuto || lim < 512<<20 || lim > total/2 || debug.SetMemoryLimit(-1) != lim {
		t.Fatalf("auto limit %d out of bounds (total %d)", lim, total)
	}
}
