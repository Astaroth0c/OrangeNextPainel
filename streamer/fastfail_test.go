package main

import (
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// clear source errors (401, 403, 404, 410, refused, unknown domain): the viewer sees the offline clip within a second,
// backups are tried first, and the clip ends as soon as the channel plays again

func TestHardErrKinds(t *testing.T) {
	for _, c := range []int{401, 403, 404, 410} {
		if !hardErr(&statusErr{code: c}) || transient(&statusErr{code: c}) {
			t.Fatalf("HTTP %d should be a clear error", c)
		}
	}
	for _, c := range []int{408, 429, 500, 502, 503} {
		if hardErr(&statusErr{code: c}) {
			t.Fatalf("HTTP %d should be retried", c)
		}
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	_, err := http.Get("http://" + addr + "/live.ts")
	if err == nil || !hardErr(shortErr(err)) {
		t.Fatalf("connection refused should be a clear error: %v", err)
	}
	if !hardErr(shortErr(&net.DNSError{Err: "no such host", Name: "x.invalid", IsNotFound: true})) {
		t.Fatal("unknown domain should be a clear error")
	}
	if hardErr(shortErr(errors.New("i/o timeout"))) || hardErr(errors.New("no data (stalled)")) {
		t.Fatal("timeouts must keep the normal retries")
	}
}

func tsSource(t *testing.T) http.HandlerFunc {
	gen := &tsGen{}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp2t")
		fl := w.(http.Flusher)
		for i := 0; i < 100 && r.Context().Err() == nil; i++ {
			if _, err := w.Write(gen.second(250000)); err != nil {
				return
			}
			fl.Flush()
			time.Sleep(100 * time.Millisecond)
		}
	}
}

// viewer endpoint like /live/...ts
func liveEdge(h *Hub) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.viewers.Add(1)
		defer h.viewers.Add(-1)
		w.Header().Set("X-Live", "0")
		if !waitFirst(r, h, nil) {
			w.Header().Set("X-Live", "offline")
			if !serveVideoUntil(w, r, "offline", "ts", h.playable) {
				http.Error(w, "unavailable", 503)
			}
			return
		}
		w.Header().Set("X-Live", "live")
		w.WriteHeader(200)
		pumpTS(w, r, h, nil, nil)
	}))
}

func edgeFirst(t *testing.T, url string) (*http.Response, time.Duration) {
	t0 := time.Now()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 188)
	if _, err := io.ReadFull(resp.Body, b); err != nil || b[0] != 0x47 {
		t.Fatalf("no TS from the edge: %v", err)
	}
	return resp, time.Since(t0)
}

func TestRefusedSourceOfflineFast(t *testing.T) {
	var hits atomic.Int64
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.Error(w, "token expired", 401)
	}))
	defer src.Close()
	h := getHub(990201, Content{Sources: []string{src.URL + "/a.ts"}, Enabled: true})
	defer stopHub(990201, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "offline" || d > time.Second {
		t.Fatalf("got %q after %s, want the offline clip within 1 s", resp.Header.Get("X-Live"), d)
	}
	if st := h.status(); st != "down" {
		t.Fatalf("status %s", st)
	}
	// a second viewer on the dead channel: answered at once too
	resp, d = edgeFirst(t, edge.URL)
	resp.Body.Close()
	if d > time.Second {
		t.Fatalf("second viewer waited %s", d)
	}
	t.Logf("offline clip after %s, %d requests to the source", d, hits.Load())
}

func TestBackupAfterClearError(t *testing.T) {
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }))
	defer bad.Close()
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	refused := "http://" + ln.Addr().String() + "/x.ts"
	ln.Close()
	good := httptest.NewServer(tsSource(t))
	defer good.Close()
	h := getHub(990202, Content{Sources: []string{bad.URL + "/a.ts", refused, good.URL + "/c.ts"}, Enabled: true})
	defer stopHub(990202, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" || d > 1500*time.Millisecond {
		t.Fatalf("got %q after %s, want the third source within 1.5 s", resp.Header.Get("X-Live"), d)
	}
	t.Logf("404 + refused skipped, live from source 3 after %s", d)
}

func TestOfflineClipEndsWhenBack(t *testing.T) {
	var ok atomic.Bool
	live := tsSource(t)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ok.Load() {
			http.Error(w, "forbidden", 403)
			return
		}
		live(w, r)
	}))
	defer src.Close()
	h := getHub(990203, Content{Sources: []string{src.URL + "/a.ts"}, Enabled: true})
	defer stopHub(990203, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, _ := edgeFirst(t, edge.URL)
	if resp.Header.Get("X-Live") != "offline" {
		t.Fatal("expected the offline clip first")
	}
	time.Sleep(1500 * time.Millisecond)
	ok.Store(true)
	t0 := time.Now()
	done := make(chan error, 1)
	go func() { _, err := io.Copy(io.Discard, resp.Body); done <- err }()
	select {
	case <-done:
	case <-time.After(time.Duration(cfg().ReconnDelay)*time.Second + 3*time.Second):
		t.Fatal("the offline clip did not end after the source came back")
	}
	back := time.Since(t0)
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" {
		t.Fatalf("reconnecting viewer got %q", resp.Header.Get("X-Live"))
	}
	t.Logf("clip ended %s after the source came back, live again %s after reconnecting", back.Round(100*time.Millisecond), d.Round(10*time.Millisecond))
}

func TestDeadChannelNewViewerRetriesAtOnce(t *testing.T) {
	var ok atomic.Bool
	live := tsSource(t)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ok.Load() {
			http.Error(w, "gone", 410)
			return
		}
		live(w, r)
	}))
	defer src.Close()
	h := getHub(990204, Content{Sources: []string{src.URL + "/a.ts"}, Enabled: true})
	defer stopHub(990204, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, _ := edgeFirst(t, edge.URL)
	resp.Body.Close()
	time.Sleep(1200 * time.Millisecond)
	ok.Store(true)
	// the next attempt is up to reconnect_delay_s away: a new viewer asks at once
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	if resp.Header.Get("X-Live") != "live" || d > 1500*time.Millisecond {
		t.Fatalf("got %q after %s, want live within 1.5 s", resp.Header.Get("X-Live"), d)
	}
	t.Logf("new viewer on a channel that came back: live after %s", d.Round(10*time.Millisecond))
}

// ClearKey (DASH / HLS fMP4) channels: a refused manifest, init or segments, or a missing key, gives the offline clip at once

const testMPD = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="PT60S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-live:2011">
 <Period id="1" start="PT0S">
  <AdaptationSet mimeType="video/mp4" contentType="video" segmentAlignment="true">
   <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc" cenc:default_KID="10000000-1000-1000-1000-100000000001"/>
   <SegmentTemplate timescale="1000" duration="4000" initialization="init-$RepresentationID$.mp4" media="seg-$RepresentationID$-$Number$.m4s" startNumber="1"/>
   <Representation id="v1" bandwidth="1000000" codecs="avc1.64001f" width="1280" height="720"/>
  </AdaptationSet>
  <AdaptationSet mimeType="audio/mp4" contentType="audio" lang="fr">
   <SegmentTemplate timescale="1000" duration="4000" initialization="init-$RepresentationID$.mp4" media="seg-$RepresentationID$-$Number$.m4s" startNumber="1"/>
   <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2" audioSamplingRate="48000"/>
  </AdaptationSet>
 </Period>
</MPD>`

func offlineWithin(t *testing.T, id int64, src string, max time.Duration) {
	t.Helper()
	h := getHub(id, Content{Sources: []string{src}, Enabled: true, DRMKeys: "10000000100010001000100000000001:00112233445566778899aabbccddeeff"})
	defer stopHub(id, true)
	edge := liveEdge(h)
	defer edge.Close()
	resp, d := edgeFirst(t, edge.URL)
	resp.Body.Close()
	h.mu.Lock()
	e := h.lastErr
	h.mu.Unlock()
	if resp.Header.Get("X-Live") != "offline" || d > max {
		t.Fatalf("got %q after %s (%s), want the offline clip within %s", resp.Header.Get("X-Live"), d, e, max)
	}
	t.Logf("offline clip after %s (%s)", d.Round(time.Millisecond), e)
}

func TestClearKeyManifestRefused(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "denied", 403) }))
	defer src.Close()
	offlineWithin(t, 990301, src.URL+"/live/manifest.mpd", time.Second)
}

func TestClearKeySegmentsRefused(t *testing.T) {
	var segHits atomic.Int64
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".mpd") {
			w.Header().Set("Content-Type", "application/dash+xml")
			io.WriteString(w, testMPD)
			return
		}
		segHits.Add(1)
		http.Error(w, "token expired", 403) // manifest still answers, init and segments refused (expired CDN token)
	}))
	defer src.Close()
	offlineWithin(t, 990302, src.URL+"/live/manifest.mpd", time.Second)
	t.Logf("%d init/segment requests", segHits.Load())
}

func TestHLSSegmentsRefused(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "index.m3u8"):
			io.WriteString(w, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:100\n"+
				"#EXTINF:4.0,\ns100.ts\n#EXTINF:4.0,\ns101.ts\n#EXTINF:4.0,\ns102.ts\n#EXTINF:4.0,\ns103.ts\n")
		case strings.HasSuffix(r.URL.Path, "fmp4.m3u8"):
			io.WriteString(w, "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-MAP:URI=\"init.mp4\"\n"+
				"#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI=\"data:text/plain;base64,AAAA\",KEYFORMAT=\"org.w3.clearkey\"\n"+
				"#EXTINF:4.0,\nf7.m4s\n#EXTINF:4.0,\nf8.m4s\n")
		case strings.HasSuffix(r.URL.Path, ".m4s"):
			w.Write(make([]byte, 1024))
		default:
			http.NotFound(w, r)
		}
	}))
	defer src.Close()
	t.Run("ts segments 404", func(t *testing.T) { offlineWithin(t, 990303, src.URL+"/ch/index.m3u8", time.Second) })
	t.Run("fmp4 init 404", func(t *testing.T) { offlineWithin(t, 990304, src.URL+"/ch/fmp4.m3u8", time.Second) })
}

func TestMissingClearKeyIsClear(t *testing.T) {
	if !hardErr(errNoKey) || !hardErr(fmt.Errorf("video segment: %w", errNoKey)) || transient(errNoKey) {
		t.Fatal("a missing ClearKey must be a clear error")
	}
	if !hardErr(fmt.Errorf("manifest: %w", &statusErr{code: 404})) || !hardErr(fmt.Errorf("video segment: %w", fmt.Errorf("init: %w", &statusErr{code: 403}))) {
		t.Fatal("wrapped HTTP errors must stay clear errors")
	}
}

func TestClearKeyHLSViewerGetsOfflinePlaylist(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".mpd") {
			io.WriteString(w, testMPD)
			return
		}
		http.Error(w, "token expired", 403)
	}))
	defer src.Close()
	h := getHub(990305, Content{Sources: []string{src.URL + "/live/manifest.mpd"}, Enabled: true})
	defer stopHub(990305, true)
	edge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serveHLSPlaylist(w, r, h, &AuthResult{ConnID: "t990305", LineID: 1})
	}))
	defer edge.Close()
	t0 := time.Now()
	resp, err := http.Get(edge.URL)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if d := time.Since(t0); !strings.Contains(string(b), "/nexvideo/offline.ts") || d > time.Second {
		t.Fatalf("after %s got playlist:\n%s", d, b)
	}
	t.Logf("HLS viewer of a refused ClearKey channel: offline playlist after %s", time.Since(t0).Round(time.Millisecond))
}

func TestDrmInfoAndFailKind(t *testing.T) {
	kv, _ := hex.DecodeString("10000000100010001000100000000001")
	ka, _ := hex.DecodeString("20000000200020002000200000000002")
	var vid, aud [16]byte
	copy(vid[:], kv)
	copy(aud[:], ka)
	h := &Hub{cfg: Content{DRMKeys: "10000000100010001000100000000001:00112233445566778899aabbccddeeff\n30000000300030003000300000000003:00112233445566778899aabbccddeeff"}}
	if h.drmLocked()["keys"] != 2 {
		t.Fatal("2 keys saved")
	}
	h.noteKID(vid, trackLabel("video", ""))
	h.noteKID(aud, trackLabel("soun", "fr"))
	d := h.drmLocked()
	if d["missing"] != 1 {
		t.Fatalf("one KID without key: %v", d)
	}
	for _, k := range d["kids"].([]map[string]any) {
		want := map[string]string{"video": "ok", "audio fra": "missing"}[k["track"].(string)]
		if k["key"] != want {
			t.Fatalf("%v: got %v want %s", k["track"], k["key"], want)
		}
	}
	h.cfg.DRMKeys = "30000000300030003000300000000003:00112233445566778899aabbccddeeff"
	if d := h.drmLocked(); d["missing"] != 2 || d["kids"].([]map[string]any)[0]["key"] != "other" {
		t.Fatalf("single saved key with another KID: %v", d)
	}
	h.cfg.DRMKeys = "00112233445566778899aabbccddeeff"
	if d := h.drmLocked(); d["missing"] != 0 || d["kids"].([]map[string]any)[0]["key"] != "any" {
		t.Fatalf("key without KID: %v", d)
	}
	if (&Hub{}).drmLocked() != nil {
		t.Fatal("no ClearKey: no drm block")
	}
	for err, want := range map[error]string{&statusErr{code: 403}: "refused", fmt.Errorf("manifest: %w", &statusErr{code: 401}): "refused",
		&statusErr{code: 404}: "gone", errNoKey: "no_key", &statusErr{code: 503}: "", errors.New("no data (stalled)"): ""} {
		if got := failKind(err); got != want {
			t.Fatalf("%v: %q want %q", err, got, want)
		}
	}
}

func TestStatsReportRefusedSince(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "expired", 403) }))
	defer src.Close()
	h := getHub(990401, Content{Sources: []string{src.URL + "/live/manifest.mpd"}, Enabled: true, DRMKeys: "10000000100010001000100000000001:00112233445566778899aabbccddeeff"})
	defer stopHub(990401, true)
	time.Sleep(300 * time.Millisecond)
	s := h.stats(0)
	if s["status"] != "down" || s["fail_kind"] != "refused" || s["failing_since"] == nil || s["drm"] == nil || s["kind"] != "dash" {
		t.Fatalf("stats: %v", s)
	}
	t.Logf("status=%v kind=%v fail_kind=%v since=%v drm=%v error=%v", s["status"], s["kind"], s["fail_kind"], s["failing_since"], s["drm"], s["error"])
}
