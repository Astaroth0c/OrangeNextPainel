package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// tokens: short-lived tokens like a provider's signed addresses
type tokens struct {
	mu  sync.Mutex
	exp map[string]time.Time
	n   atomic.Int64
}

func newTokens() *tokens { return &tokens{exp: map[string]time.Time{}} }

func (k *tokens) issue(ttl time.Duration) string {
	tok := "k" + strconv.FormatInt(k.n.Add(1), 10)
	k.mu.Lock()
	k.exp[tok] = time.Now().Add(ttl)
	k.mu.Unlock()
	return tok
}

func (k *tokens) ok(tok string) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	exp, known := k.exp[tok]
	return known && time.Now().Before(exp)
}

// gapMeter: the longest wait between two segments served
type gapMeter struct {
	mu   sync.Mutex
	last time.Time
	max  time.Duration
	n    int
}

func (g *gapMeter) hit() {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	if !g.last.IsZero() && now.Sub(g.last) > g.max {
		g.max = now.Sub(g.last)
	}
	g.last = now
	g.n++
}

func (g *gapMeter) reset() {
	g.mu.Lock()
	g.last, g.max, g.n = time.Now(), 0, 0
	g.mu.Unlock()
}

// get: the longest gap so far, counting the one still open
func (g *gapMeter) get() (time.Duration, int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return max(g.max, time.Since(g.last)), g.n
}

// liveTS: 1 s MPEG-TS segments numbered by the clock, the last 4 in the playlist
func liveTS(name, query string) string { return liveTSFrom(name, query, 0) }

// liveTSFrom: the same, its media sequence moved back by shift (a packager that restarted its numbering)
func liveTSFrom(name, query string, shift int64) string {
	now := time.Now().Unix()
	var b strings.Builder
	fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:%d\n", now-3-shift)
	for n := now - 3; n <= now; n++ {
		fmt.Fprintf(&b, "#EXTINF:1.0,\n%s%d.ts%s\n", name, n, query)
	}
	return b.String()
}

func liveSeg(p string, audio bool) []byte {
	i := strings.LastIndexAny(p, "va")
	n, _ := strconv.ParseInt(strings.TrimSuffix(p[i+1:], ".ts"), 10, 64)
	if audio {
		return audioSeg(0x100, 0x101, (n%100000)*90000, 47)
	}
	return videoSeg(0x100, 0x101, (n%100000)*90000, 30)
}

func waitOnline(t *testing.T, h *Hub, within time.Duration) {
	t.Helper()
	for end := time.Now().Add(within); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		if h.lastData.Load() > 0 && h.status() == "online" {
			return
		}
	}
	h.mu.Lock()
	e := h.lastErr
	h.mu.Unlock()
	t.Fatalf("channel %d not playing after %s (%s)", h.id, within, e)
}

// runFor: the channel keeps playing for d; its segments never wait more than 4 s
func runFor(t *testing.T, h *Hub, g *gapMeter, d time.Duration) {
	t.Helper()
	g.reset()
	time.Sleep(d)
	gap, n := g.get()
	h.mu.Lock()
	e := h.lastErr
	h.mu.Unlock()
	if gap > 4*time.Second || h.status() != "online" {
		t.Fatalf("segments stopped for %s while the token was renewed (%d served, status %s, last error %q)", gap.Round(time.Second), n, h.status(), e)
	}
	t.Logf("%d segments in %s, longest wait %s", n, d, gap.Round(10*time.Millisecond))
}

// a script (hls.php?id_stream=57) redirecting to a master playlist whose address carries a token valid 4 s:
// the variant refused once it expires, the script is asked again instead of stalling the channel
func TestHLSScriptRedirectTokenRenewed(t *testing.T) {
	testSettings(t, func(s *Settings) { s.StallTimeout = 15 })
	tk := newTokens()
	var script atomic.Int64
	var g gapMeter
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/hls.php" {
			script.Add(1)
			http.Redirect(w, r, srv.URL+"/t/"+tk.issue(4*time.Second)+"/master.m3u8", http.StatusFound)
			return
		}
		rest, ok := strings.CutPrefix(r.URL.Path, "/t/")
		tok, p, _ := strings.Cut(rest, "/")
		if !ok || !tk.ok(tok) {
			http.Error(w, "token expired", http.StatusUnauthorized)
			return
		}
		switch p {
		case "master.m3u8":
			io.WriteString(w, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\nv.m3u8\n")
		case "v.m3u8":
			io.WriteString(w, liveTS("v", ""))
		default:
			g.hit()
			w.Write(liveSeg(p, false))
		}
	}))
	defer srv.Close()
	const id = 994921
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/hls.php?id_stream=57"}, Enabled: true})
	t.Cleanup(func() { stopHub(id, true) })
	waitOnline(t, h, 15*time.Second)
	s0 := script.Load()
	runFor(t, h, &g, 14*time.Second)
	if script.Load() == s0 {
		t.Fatal("the script was never asked again for a fresh token")
	}
}

// a master at a fixed address whose variant carries a token valid 4 s (?tok=): the master is read again for a fresh one
func TestHLSMasterVariantTokenRenewed(t *testing.T) {
	testSettings(t, func(s *Settings) { s.StallTimeout = 15 })
	tk := newTokens()
	var masters atomic.Int64
	var g gapMeter
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/live/master.m3u8" {
			masters.Add(1)
			io.WriteString(w, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\nv.m3u8?tok="+tk.issue(4*time.Second)+"\n")
			return
		}
		tok := r.URL.Query().Get("tok")
		if !tk.ok(tok) {
			http.Error(w, "token expired", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/live/v.m3u8" {
			io.WriteString(w, liveTS("v", "?tok="+tok))
			return
		}
		g.hit()
		w.Write(liveSeg(r.URL.Path, false))
	}))
	defer srv.Close()
	const id = 994922
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/live/master.m3u8"}, Enabled: true})
	t.Cleanup(func() { stopHub(id, true) })
	waitOnline(t, h, 15*time.Second)
	m0 := masters.Load()
	runFor(t, h, &g, 14*time.Second)
	if masters.Load() == m0 {
		t.Fatal("the master was never read again for a fresh variant token")
	}
}

// the sound in a separate rendition whose address expires (4 s) while the video's does not: the sound gets a fresh
// address from the master instead of going silent for good
func TestHLSSeparateAudioTokenRenewed(t *testing.T) {
	testSettings(t, func(s *Settings) { s.StallTimeout = 15 })
	tk := newTokens()
	var ga gapMeter
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/live/master.m3u8":
			io.WriteString(w, "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"FRA\",DEFAULT=YES,URI=\"a.m3u8?tok="+tk.issue(4*time.Second)+"\"\n"+
				"#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n")
			return
		case "/live/v.m3u8":
			io.WriteString(w, liveTS("v", ""))
			return
		}
		if strings.Contains(r.URL.Path, "/v") {
			w.Write(liveSeg(r.URL.Path, false))
			return
		}
		tok := r.URL.Query().Get("tok")
		if !tk.ok(tok) {
			http.Error(w, "token expired", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/live/a.m3u8" {
			io.WriteString(w, liveTS("a", "?tok="+tok))
			return
		}
		ga.hit()
		w.Write(liveSeg(r.URL.Path, true))
	}))
	defer srv.Close()
	const id = 994923
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/live/master.m3u8"}, Enabled: true})
	t.Cleanup(func() { stopHub(id, true) })
	waitOnline(t, h, 15*time.Second)
	ga.reset()
	time.Sleep(14 * time.Second)
	if gap, n := ga.get(); gap > 4*time.Second || h.status() != "online" {
		t.Fatalf("the sound stopped for %s when its token expired (%d audio segments, status %s)", gap.Round(time.Second), n, h.status())
	} else {
		t.Logf("%d audio segments in 14 s, longest wait %s", n, gap.Round(10*time.Millisecond))
	}
}

// a provider giving a session cookie with the master and refusing the rest without it (CDN token in a cookie): kept
// and sent back like players do
func TestHLSSessionCookieKept(t *testing.T) {
	var g gapMeter
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/live/master.m3u8" {
			http.SetCookie(w, &http.Cookie{Name: "hdntl", Value: "sess42", Path: "/"})
			io.WriteString(w, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\nv.m3u8\n")
			return
		}
		if ck, err := r.Cookie("hdntl"); err != nil || ck.Value != "sess42" {
			http.Error(w, "no session", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/live/v.m3u8" {
			io.WriteString(w, liveTS("v", ""))
			return
		}
		g.hit()
		w.Write(liveSeg(r.URL.Path, false))
	}))
	defer srv.Close()
	const id = 994924
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/live/master.m3u8"}, Enabled: true, Headers: "Referer: http://example.test/"})
	t.Cleanup(func() { stopHub(id, true) })
	waitOnline(t, h, 15*time.Second)
	runFor(t, h, &g, 5*time.Second)
}

// fMP4 HLS whose init segment address changes (a token per refresh, or two addresses taking turns like an ad break):
// the same init is not taken for a new one (no muxer restart: continuity kept) and going back to an earlier address plays
func TestHLSInitAddressChanges(t *testing.T) {
	for i, tc := range []struct {
		name string
		mapQ func(refresh, n int64) string
	}{
		{"token per refresh", func(refresh, n int64) string { return "tok=" + strconv.FormatInt(refresh, 10) }},
		{"two addresses taking turns", func(refresh, n int64) string { return "k=" + strconv.FormatInt(n/2%2, 10) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			o := newCencOrigin(t, 1500)
			var refresh atomic.Int64
			var g gapMeter
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/hls/v.m3u8" {
					if strings.HasSuffix(r.URL.Path, ".m4s") {
						g.hit()
					}
					o.serve(w, r)
					return
				}
				k := refresh.Add(1)
				edge := o.edge()
				var b strings.Builder
				fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:%d\n", edge-4)
				b.WriteString("#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI=\"data:text/plain;base64,AAAA\",KEYFORMAT=\"org.w3.clearkey\"\n")
				last := ""
				for n := edge - 4; n < edge; n++ {
					if m := "/live/v/init.mp4?" + tc.mapQ(k, n); m != last {
						fmt.Fprintf(&b, "#EXT-X-MAP:URI=\"%s\"\n", m)
						last = m
					}
					fmt.Fprintf(&b, "#EXTINF:1.92,\n/live/v/%d.m4s\n", n*o.v.d)
				}
				io.WriteString(w, b.String())
			}))
			defer srv.Close()
			id := int64(994925 + i)
			h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/hls/v.m3u8"}, Enabled: true, DRMKeys: cencKID + ":" + cencKey})
			t.Cleanup(func() { stopHub(id, true) })
			waitOnline(t, h, 20*time.Second)
			runFor(t, h, &g, 12*time.Second)
			h.rmu.RLock()
			b := append([]byte{}, h.buf[:min(h.w, int64(ringSize))]...)
			if h.w > int64(ringSize) {
				k := h.w % int64(ringSize)
				b = append(append([]byte{}, h.buf[k:ringSize]...), h.buf[:k]...)
			}
			h.rmu.RUnlock()
			if jumps := ccJumps(b); jumps > 0 {
				t.Fatalf("the muxer restarted %d times (continuity counters jumped) while the init stayed the same", jumps)
			}
		})
	}
}

// ccJumps: TS packets whose continuity counter does not follow the previous one of their PID
func ccJumps(b []byte) int {
	if i := indexSync(b); i > 0 {
		b = b[i:]
	}
	last := map[uint16]byte{}
	jumps := 0
	for i := 0; i+tsPkt <= len(b); i += tsPkt {
		p := b[i : i+tsPkt]
		if p[0] != 0x47 || p[3]&0x10 == 0 {
			continue
		}
		pid, cc := tsPID(p), p[3]&0x0f
		if prev, ok := last[pid]; ok && cc != (prev+1)&0x0f && cc != prev {
			jumps++
		}
		last[pid] = cc
	}
	return jumps
}

// the packager of the sound restarts its numbering (media sequence far back): the sound carries on from its live edge
func TestHLSSeparateAudioNumberingRestart(t *testing.T) {
	testSettings(t, func(s *Settings) { s.StallTimeout = 15 })
	start := time.Now()
	var ga gapMeter
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/live/master.m3u8":
			io.WriteString(w, "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"FRA\",DEFAULT=YES,URI=\"a.m3u8\"\n"+
				"#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n")
		case "/live/v.m3u8":
			io.WriteString(w, liveTS("v", ""))
		case "/live/a.m3u8":
			shift := int64(0)
			if time.Since(start) > 8*time.Second {
				shift = 1000000
			}
			io.WriteString(w, liveTSFrom("a", "", shift))
		default:
			audio := strings.Contains(r.URL.Path, "/a")
			if audio {
				ga.hit()
			}
			w.Write(liveSeg(r.URL.Path, audio))
		}
	}))
	defer srv.Close()
	const id = 994927
	h := getHub(id, Content{ID: id, Sources: []string{srv.URL + "/live/master.m3u8"}, Enabled: true})
	t.Cleanup(func() { stopHub(id, true) })
	waitOnline(t, h, 15*time.Second)
	ga.reset()
	time.Sleep(14 * time.Second)
	if gap, n := ga.get(); gap > 4*time.Second || h.status() != "online" {
		t.Fatalf("the sound stopped for %s after its numbering restarted (%d audio segments, status %s)", gap.Round(time.Second), n, h.status())
	}
}
