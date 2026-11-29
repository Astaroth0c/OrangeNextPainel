package main

import (
	"strings"
	"testing"
)

func TestTrackSelection(t *testing.T) {
	reps := []*dashRep{
		{key: "0/v1", kind: "video", codecs: "avc1.64001f", height: 720, bw: 3000000},
		{key: "0/v2", kind: "video", codecs: "avc1.640028", height: 1080, bw: 6000000},
		{key: "0/v3", kind: "video", codecs: "avc1.4d401e", height: 480, bw: 1200000},
		{key: "1/a1", kind: "audio", codecs: "mp4a.40.2", lang: "fr", bw: 128000},
		{key: "1/a2", kind: "audio", codecs: "mp4a.40.2", lang: "fr", bw: 96000},
		{key: "2/a3", kind: "audio", codecs: "ec-3", lang: "en", bw: 384000},
		{key: "3/a4", kind: "audio", codecs: "mp4a.40.2", lang: "fr", role: "description", bw: 96000},
		{key: "4/t1", kind: "text", codecs: "wvtt", lang: "fr"},
		{key: "5/t2", kind: "text", codecs: "stpp", lang: "en"},
	}
	keys := func(r []*dashRep) (s []string) {
		for _, x := range r {
			s = append(s, x.key)
		}
		return
	}
	// defaults: best quality, first audio track, every subtitle offered; "-" = none
	got := keys(pickTS(reps, trackSel{}))
	if len(got) != 2 || got[0] != "0/v2" || got[1] != "1/a1" {
		t.Fatalf("default %v", got)
	}
	if n := len(selSubs(reps, nil)); n != 2 {
		t.Fatalf("subs by default %d", n)
	}
	if n := len(selSubs(reps, []string{"-"})); n != 0 {
		t.Fatalf("subs off %d", n)
	}
	if ids := audioIDs(hlsAudio(reps)); ids[0] != "fr:aac:" || ids[1] != "en:eac3:" || ids[2] != "fr:aac:description" {
		t.Fatalf("audio ids %v", ids)
	}
	got = keys(pickTS(reps, trackSel{Video: "720", Audio: []string{"en:eac3:", "fr:aac:description"}}))
	if len(got) != 3 || got[0] != "0/v1" || got[1] != "2/a3" || got[2] != "3/a4" {
		t.Fatalf("chosen %v", got)
	}
	// a height that no longer exists: closest lower one
	if v := selVideo(reps, "900"); v == nil || v.key != "0/v1" {
		t.Fatalf("closest lower %v", v)
	}
	if v := selVideo(reps, "360"); v == nil || v.key != "0/v3" {
		t.Fatalf("lowest above %v", v)
	}
	// audio ids that vanished: first track
	if a := selAudio(reps, []string{"de:aac:"}); len(a) != 1 || a[0].key != "1/a1" {
		t.Fatalf("fallback audio %v", keys(a))
	}
	if s := keys(selSubs(reps, []string{"en:"})); len(s) != 1 || s[0] != "5/t2" {
		t.Fatalf("subs %v", s)
	}
	ds := &dashSession{reps: reps, c: Content{Tracks: trackSel{Video: "1080", Subs: []string{"fr:"}}}}
	for k, want := range map[string]bool{"0/v2": true, "0/v1": false, "1/a1": true, "2/a3": false, "4/t1": true, "5/t2": false} {
		if ds.allowed(ds.rep(k)) != want {
			t.Fatalf("allowed %s != %v", k, want)
		}
	}
	// same height twice: ids carry the bitrate
	if ids := qualityIDs([]quality{{1080, 6000000}, {1080, 4500000}, {720, 3000000}}); ids[0] != "1080@6000" || ids[1] != "1080@4500" || ids[2] != "720" {
		t.Fatalf("quality ids %v", ids)
	}
	if i := pickQuality([]quality{{1080, 6000000}, {1080, 4500000}}, "1080"); i != 0 {
		t.Fatalf("height only %d", i)
	}
}

func TestHLSVariantAndTracks(t *testing.T) {
	pl := "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS=\"avc1.640028,mp4a.40.2\"\nhi.m3u8\n" +
		"#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720\nmid.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n"
	if u := pickVariant(pl, "http://x/master.m3u8", ""); u != "http://x/hi.m3u8" {
		t.Fatalf("best %s", u)
	}
	if u := pickVariant(pl, "http://x/master.m3u8", "720"); u != "http://x/mid.m3u8" {
		t.Fatalf("720 %s", u)
	}
	m := map[uint32]*mp4Track{1: {id: 1, kind: "vide", codec: "avc"}, 2: {id: 2, kind: "soun", codec: "aac", lang: "fra"}, 3: {id: 3, kind: "soun", codec: "eac3", lang: "eng"}}
	if s := selTracks(m, trackSel{}); len(s) != 2 || s[1].id != 2 {
		t.Fatalf("default fMP4 %v", s)
	}
	if s := selTracks(m, trackSel{Audio: []string{"eng:eac3:"}}); len(s) != 2 || s[1].id != 3 {
		t.Fatalf("chosen fMP4 %v", s)
	}
}

func TestTrackRules(t *testing.T) {
	reps := []*dashRep{
		{key: "0/v", kind: "video", codecs: "avc1", height: 1080, bw: 6000000},
		{key: "1/a", kind: "audio", codecs: "ec-3", lang: "fr", bw: 192000},
		{key: "2/a", kind: "audio", codecs: "mp4a.40.2", lang: "fr", bw: 128000},
		{key: "3/a", kind: "audio", codecs: "mp4a.40.2", lang: "fr", role: "description", bw: 96000},
		{key: "4/a", kind: "audio", codecs: "mp4a.40.2", lang: "en", bw: 128000},
		{key: "5/t", kind: "text", codecs: "wvtt", lang: "fr"},
		{key: "6/t", kind: "text", codecs: "wvtt", lang: "en"},
	}
	keys := func(r []*dashRep) (s []string) {
		for _, x := range r {
			s = append(s, x.key)
		}
		return
	}
	cases := []struct {
		want []string
		exp  string
	}{
		{[]string{"*:aac:"}, "2/a 4/a"},
		{[]string{"fra:aac:"}, "2/a"},
		{[]string{"fra:*:*"}, "1/a 2/a 3/a"},
		{[]string{"*:*:*"}, "1/a 2/a 3/a 4/a"},
		{[]string{"deu:*:"}, "1/a"},
	}
	for _, c := range cases {
		if got := strings.Join(keys(selAudio(reps, c.want)), " "); got != c.exp {
			t.Fatalf("%v -> %s want %s", c.want, got, c.exp)
		}
	}
	if got := strings.Join(keys(selSubs(reps, []string{"fre:*", "fra:*"})), " "); got != "5/t" {
		t.Fatalf("subs fra %s", got)
	}
	if got := strings.Join(keys(selSubs(reps, []string{"*:*"})), " "); got != "5/t 6/t" {
		t.Fatalf("subs all %s", got)
	}
}
