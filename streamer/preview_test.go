package main

import (
	"context"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"
)

func masterOf(ds *dashSession, browser bool) string {
	rec := httptest.NewRecorder()
	serveDashMaster(rec, "tok", ds, browser, false)
	return rec.Body.String()
}

// the panel's preview (a web browser) of ClearKey channels: hls.js refuses a quality whose CODECS has one codec the
// browser cannot play (E-AC-3 / AC-3), so the preview master lists only browser audio; apps keep the chosen tracks
func TestPreviewMasterBrowserAudio(t *testing.T) {
	o := newCencOrigin(t, 1500).withEC3()
	// both tracks chosen (Map tab): apps get both, the preview only AAC
	h := getHub(9601, Content{ID: 9601, Sources: []string{o.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey,
		Tracks: trackSel{Audio: []string{"en:aac:", "fr:eac3:"}}})
	t.Cleanup(func() { stopHub(9601, true) })
	ds := waitPlaying(t, h, 30*time.Second)
	app, pv := masterOf(ds, false), masterOf(ds, true)
	if strings.Count(app, "TYPE=AUDIO") != 2 || !strings.Contains(app, "ec-3") {
		t.Fatalf("apps lost a track:\n%s", app)
	}
	if strings.Count(pv, "TYPE=AUDIO") != 1 || strings.Contains(pv, "ec-3") || !strings.Contains(pv, `CODECS="avc1.42c01f,mp4a.40.2"`) {
		t.Fatalf("preview master:\n%s", pv)
	}
	// only E-AC-3 chosen: apps get E-AC-3, the preview the manifest's AAC track, which plays
	h2 := getHub(9602, Content{ID: 9602, Sources: []string{o.url()}, Enabled: true, DRMKeys: cencKID + ":" + cencKey,
		Tracks: trackSel{Audio: []string{"fr:eac3:"}}})
	t.Cleanup(func() { stopHub(9602, true) })
	ds2 := waitPlaying(t, h2, 30*time.Second)
	app, pv = masterOf(ds2, false), masterOf(ds2, true)
	t.Logf("E-AC-3 output, app master:\n%s\npreview master:\n%s", app, pv)
	if strings.Count(app, "TYPE=AUDIO") != 1 || !strings.Contains(app, "ec-3") || strings.Contains(app, "mp4a") {
		t.Fatalf("app master:\n%s", app)
	}
	if strings.Count(pv, "TYPE=AUDIO") != 1 || strings.Contains(pv, "ec-3") || !strings.Contains(pv, "mp4a.40.2") {
		t.Fatalf("preview master:\n%s", pv)
	}
	// its rendition is served and converted (AAC in TS)
	uri := pv[strings.Index(pv, `URI="`)+5:]
	uri = uri[:strings.Index(uri, `"`)]
	rid := strings.TrimSuffix(uri[strings.LastIndex(uri, "/")+1:], ".m3u8")
	sl, ok := ds2.slotFor(rid, false)
	if !ok {
		t.Fatalf("preview audio rendition %s not served", rid)
	}
	l := ds2.line(sl)
	lim := h2.dashPos.Load()
	k := sort.Search(len(l), func(i int) bool { return l[i].end > lim+90 }) - 1
	data, err := ds2.rendition(context.Background(), l[k])
	if err != nil || len(data) < 188*10 || data[0] != 0x47 {
		t.Fatalf("preview audio segment: %d bytes, %v", len(data), err)
	}
	// E-AC-3 only in the manifest: the preview is video only (no AUDIO group), apps unchanged
	o2 := newCencOrigin(t, 1500).withEC3()
	o2.noAAC = true
	ds3 := waitPlaying(t, perfChannel(t, o2, 9603), 30*time.Second)
	if pv := masterOf(ds3, true); strings.Contains(pv, "TYPE=AUDIO") || strings.Contains(pv, `AUDIO="aud"`) || strings.Contains(pv, "ec-3") || !strings.Contains(pv, "#EXT-X-STREAM-INF") {
		t.Fatalf("preview with no browser audio:\n%s", pv)
	}
	if app := masterOf(ds3, false); !strings.Contains(app, "ec-3") {
		t.Fatalf("apps lost E-AC-3:\n%s", app)
	}
}

func TestBrowserAudio(t *testing.T) {
	for c, want := range map[string]bool{"mp4a.40.2": true, "mp4a.40.5": true, "": true, "opus": true, "ec-3": false, "ac-3": false, "ac-4.02.01.01": false, "EC-3": false} {
		if browserAudio(c) != want {
			t.Fatalf("%q: %v", c, !want)
		}
	}
}
