package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// a source URL that is a script (meg.php?id_stream=57) redirecting to a DASH manifest with a short-lived token:
// once the token expires, the session asks the script again for a fresh one instead of dropping the source (401)
func TestDashScriptRedirectTokenRenewed(t *testing.T) {
	o := newCencOrigin(t, 1500)
	var mu sync.Mutex
	toks := map[string]time.Time{}
	var scriptHits, refused, n atomic.Int64
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/meg.php" {
			scriptHits.Add(1)
			tok := "k" + strings.Repeat("x", int(n.Add(1)%3)) + time.Now().Format("150405.000")
			mu.Lock()
			toks[tok] = time.Now().Add(5 * time.Second)
			mu.Unlock()
			http.Redirect(w, r, srv.URL+"/t/"+tok+"/live/manifest.mpd", http.StatusFound)
			return
		}
		rest, ok := strings.CutPrefix(r.URL.Path, "/t/")
		tok, p, _ := strings.Cut(rest, "/")
		mu.Lock()
		exp, known := toks[tok]
		mu.Unlock()
		if !ok || !known || time.Now().After(exp) {
			refused.Add(1)
			http.Error(w, "token expired", http.StatusUnauthorized)
			return
		}
		r.URL.Path = "/" + p
		o.serve(w, r)
	}))
	defer srv.Close()
	const id = 994911
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/meg.php?id_stream=57"}, Enabled: true, DRMKeys: cencKID + ":" + cencKey})
	t.Cleanup(func() { stopHub(id, true) })
	waitPlaying(t, h, 40*time.Second)
	ds0, hits0 := h.dash.Load(), scriptHits.Load()
	time.Sleep(20 * time.Second) // 4 tokens expire
	if ds := h.dash.Load(); ds != ds0 || h.status() != "online" {
		t.Fatalf("the source dropped when its token expired (status %s, %d answers refused)", h.status(), refused.Load())
	}
	if scriptHits.Load() == hits0 {
		t.Fatalf("the script was never asked again for a fresh token (%d expired-token answers, %d served, ds %v)", refused.Load(), o.hits.Load(), ds0.stats())
	}
	st := ds0.stats()
	if st["skipped"].(int64) > 0 {
		t.Fatalf("segments skipped while the token was renewed: %v", st)
	}
	t.Logf("same session for 20 s, script asked %d more times for a fresh token, %d expired-token answers, %v", scriptHits.Load()-hits0, refused.Load(), st)
}

// an MPD naming its next address (<Location>, DASH 5.4): refreshed there like dash.js / Shaka / ExoPlayer, and at the
// source's address again once that one refuses
func TestDashMPDLocation(t *testing.T) {
	o := newCencOrigin(t, 1500)
	var src, loc atomic.Int64
	var refuse atomic.Bool
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dir, p, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
		if p == "manifest.mpd" {
			if dir == "src" {
				src.Add(1)
			} else if loc.Add(1); refuse.Load() {
				http.Error(w, "moved on", http.StatusGone)
				return
			}
			w.Header().Set("Content-Type", "application/dash+xml")
			io.WriteString(w, strings.Replace(o.mpd(), "<Period", "<Location>"+srv.URL+"/loc/manifest.mpd</Location>\n<Period", 1))
			return
		}
		r.URL.Path = "/live/" + p
		o.serve(w, r)
	}))
	defer srv.Close()
	const id = 994912
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/src/manifest.mpd"}, Enabled: true, DRMKeys: cencKID + ":" + cencKey})
	t.Cleanup(func() { stopHub(id, true) })
	ds0 := waitPlaying(t, h, 40*time.Second)
	s0, l0 := src.Load(), loc.Load()
	time.Sleep(14 * time.Second) // a refresh every 6 s (60 s behind the live edge)
	if loc.Load()-l0 < 2 || src.Load() != s0 {
		t.Fatalf("refreshes not asked at the MPD's Location (%d there, %d at the source)", loc.Load()-l0, src.Load()-s0)
	}
	refuse.Store(true)
	s1 := src.Load()
	time.Sleep(14 * time.Second)
	if src.Load() == s1 || h.dash.Load() != ds0 || h.status() != "online" {
		t.Fatalf("Location refused: source asked %d times, same session %v, status %s", src.Load()-s1, h.dash.Load() == ds0, h.status())
	}
	if st := ds0.stats(); st["skipped"].(int64) > 0 {
		t.Fatalf("segments skipped: %v", st)
	}
}
