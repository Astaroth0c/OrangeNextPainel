package main

import (
	"sync/atomic"
	"testing"
	"time"
)

// per-source proxy: a source set to direct never uses the channel's proxy; a source with its own proxy (and backups) uses
// them only while it is played; nil = the channel's
func TestSrcCfgPaths(t *testing.T) {
	c := Content{Sources: []string{"a", "b", "c"}, Proxy: "http://ch", ProxyAlts: []string{"http://ch2"},
		SourcePaths: []*SrcPath{{Proxy: ""}, {Proxy: "http://ro", Alts: []string{"http://es"}}}}
	if s := c.srcCfg("a"); s.Proxy != "" || len(s.ProxyAlts) != 0 || s.SourcePaths != nil {
		t.Fatalf("direct source: %+v", s)
	}
	if s := c.srcCfg("b"); s.Proxy != "http://ro" || len(s.ProxyAlts) != 1 || s.ProxyAlts[0] != "http://es" {
		t.Fatalf("own proxy: %q %v", s.Proxy, s.ProxyAlts)
	}
	if s := c.srcCfg("c"); s.Proxy != "http://ch" || s.ProxyAlts[0] != "http://ch2" {
		t.Fatalf("channel default: %q %v", s.Proxy, s.ProxyAlts)
	}
	one := c.srcCfg("b")
	one.Sources = []string{"b"}
	if s := one.srcCfg("b"); s.Proxy != "http://ro" {
		t.Fatalf("applied twice: %q", s.Proxy)
	}
	d := c
	d.SourcePaths = []*SrcPath{{Proxy: ""}, {Proxy: "http://other"}}
	if !cfgDiffers(c, d) {
		t.Fatal("a source's proxy changed without a restart")
	}
	e := c
	e.SourcePaths = []*SrcPath{{Proxy: ""}, {Proxy: "http://ro", Alts: []string{"http://x"}}}
	if cfgDiffers(c, e) {
		t.Fatal("new backups restarted the channel")
	}
}

// source 1 direct while the channel's proxy is dead: it plays and the proxy is never asked
func TestSourceDirectDespiteChannelProxy(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	o := newCencOrigin(t, 1500)
	dead := deadProxy(t)
	id := int64(9711)
	h := getHub(id, Content{ID: id, Sources: []string{o.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey, Proxy: dead,
		SourcePaths: []*SrcPath{{Proxy: ""}}})
	t.Cleanup(func() { stopHub(id, true) })
	waitPlaying(t, h, 15*time.Second)
}

// source 1 fails, source 2 goes by its own proxy (the channel has none); source 1 never touches that proxy
func TestBackupSourceByItsProxy(t *testing.T) {
	if testing.Short() {
		t.Skip("real time")
	}
	setFailover(t, true)
	o := newCencOrigin(t, 1500)
	var hits atomic.Int32
	px := fwdProxy(t, 0, &hits)
	id := int64(9712)
	h := getHub(id, Content{ID: id, Sources: []string{"http://127.0.0.1:9/down.mpd", o.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey,
		SourcePaths: []*SrcPath{nil, {Proxy: deadProxy(t), Alts: []string{px}}}})
	t.Cleanup(func() { stopHub(id, true) })
	waitPlaying(t, h, 25*time.Second)
	if hits.Load() == 0 {
		t.Fatal("source 2 did not go by its group's proxy")
	}
	h.mu.Lock()
	idx := h.srcIdx
	h.mu.Unlock()
	if idx != 1 {
		t.Fatalf("playing source %d", idx+1)
	}
}
