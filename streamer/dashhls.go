package main

import (
	"encoding/hex"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// HLS output for DASH channels: the quality, audio tracks and subtitles chosen by the admin (Map tab); the viewer's app switches between those.
// Master -> /hlsd/<token>/<rendition>.m3u8 -> /hlsd/<token>/<rendition>/<num>_<time>.ts|.vtt (converted on request, cached)

func codecName(c string) string {
	switch c {
	case "avc":
		return "H.264"
	case "hevc":
		return "H.265"
	case "aac":
		return "AAC"
	case "ac3":
		return "AC-3"
	case "eac3":
		return "E-AC-3"
	case "mp3":
		return "MP3"
	}
	return strings.ToUpper(c)
}

func (h *Hub) setTracks(trs []*mp4Track, subs int) {
	var parts []string
	for _, t := range trs {
		n := codecName(t.codec)
		if t.kind == "vide" && t.width > 0 {
			n += fmt.Sprintf(" %dx%d", t.width, t.height)
		} else if t.lang != "" {
			n += " " + t.lang
		}
		parts = append(parts, n)
	}
	if subs > 0 {
		parts = append(parts, fmt.Sprintf("%d subtitles in HLS", subs))
	}
	h.tracks.Store(strings.Join(parts, " · "))
}

func supportedVideo(c string) bool {
	c = strings.ToLower(c)
	return c == "" || strings.HasPrefix(c, "avc") || strings.HasPrefix(c, "hvc") || strings.HasPrefix(c, "hev")
}

func supportedAudio(c string) bool {
	c = strings.ToLower(c)
	return c == "" || strings.HasPrefix(c, "mp4a") || strings.HasPrefix(c, "ac-3") || strings.HasPrefix(c, "ec-3") || strings.HasPrefix(c, "mp3")
}

func hlsVideo(reps []*dashRep) []*dashRep {
	var v []*dashRep
	for _, r := range reps {
		if r.kind == "video" && supportedVideo(r.codecs) {
			v = append(v, r)
		}
	}
	return v
}

// one rendition per adaptation set (its best bitrate)
func perSet(reps []*dashRep, kind string, ok func(string) bool) []*dashRep {
	best := map[string]*dashRep{}
	var order []string
	for _, r := range reps {
		if r.kind != kind || !ok(r.codecs) {
			continue
		}
		set := strings.SplitN(r.key, "/", 2)[0]
		if b, seen := best[set]; !seen || r.bw > b.bw {
			if !seen {
				order = append(order, set)
			}
			best[set] = r
		}
	}
	var out []*dashRep
	for _, k := range order {
		out = append(out, best[k])
	}
	return out
}

func hlsAudio(reps []*dashRep) []*dashRep { return perSet(reps, "audio", supportedAudio) }
func hlsText(reps []*dashRep) []*dashRep {
	return perSet(reps, "text", func(c string) bool {
		c = strings.ToLower(c)
		return c == "" || strings.HasPrefix(c, "wvtt") || strings.HasPrefix(c, "stpp") || strings.HasPrefix(c, "ttml")
	})
}

func renditionName(r *dashRep, i int) string {
	n := firstNonEmpty(r.label, r.lang)
	if n == "" {
		n = fmt.Sprintf("Track %d", i+1)
	}
	if r.kind == "audio" && strings.HasPrefix(strings.ToLower(r.codecs), "ec-3") {
		n += " (Dolby)"
	}
	switch r.role {
	case "caption":
		n += " (CC)"
	case "description":
		n += " (AD)"
	case "commentary":
		n += " (commentary)"
	}
	return strings.ReplaceAll(n, `"`, "'")
}

func rid(r *dashRep) string { return hex.EncodeToString([]byte(r.key)) }

func serveDashMaster(w http.ResponseWriter, tok string, ds *dashSession) {
	reps := ds.snapshot()
	s := ds.c.Tracks
	var vids []*dashRep
	if v := selVideo(reps, s.Video); v != nil {
		vids = append(vids, v)
	}
	auds, subs := selAudio(reps, s.Audio), selSubs(reps, s.Subs)
	var b strings.Builder
	b.WriteString("#EXTM3U\n#EXT-X-VERSION:4\n#EXT-X-INDEPENDENT-SEGMENTS\n")
	maxA := 0
	var acodecs []string
	seen := map[string]bool{}
	used := map[string]int{}
	name := func(r *dashRep, i int) string { // NAME must be unique in each group
		n := renditionName(r, i)
		k := r.kind + "|" + n
		used[k]++
		if used[k] > 1 {
			n = fmt.Sprintf("%s %d", n, used[k])
		}
		return n
	}
	for i, a := range auds {
		def := "NO"
		if i == 0 {
			def = "YES"
		}
		lang := ""
		if a.lang != "" {
			lang = fmt.Sprintf(`,LANGUAGE="%s"`, a.lang)
		}
		fmt.Fprintf(&b, "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"%s\"%s,DEFAULT=%s,AUTOSELECT=YES,URI=\"/hlsd/%s/%s.m3u8\"\n", name(a, i), lang, def, tok, rid(a))
		maxA = max(maxA, a.bw)
		if c := a.codecs; c != "" && !seen[c] {
			seen[c] = true
			acodecs = append(acodecs, c)
		}
	}
	for i, s := range subs {
		lang := ""
		if s.lang != "" {
			lang = fmt.Sprintf(`,LANGUAGE="%s"`, s.lang)
		}
		fmt.Fprintf(&b, "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"sub\",NAME=\"%s\"%s,DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI=\"/hlsd/%s/%s.m3u8\"\n", name(s, i), lang, tok, rid(s))
	}
	for _, v := range vids {
		attrs := fmt.Sprintf("BANDWIDTH=%d", v.bw+maxA)
		if v.width > 0 {
			attrs += fmt.Sprintf(",RESOLUTION=%dx%d", v.width, v.height)
		}
		if v.codecs != "" {
			attrs += fmt.Sprintf(`,CODECS="%s"`, strings.Join(append([]string{v.codecs}, acodecs...), ","))
		}
		if len(auds) > 0 {
			attrs += `,AUDIO="aud"`
		}
		if len(subs) > 0 {
			attrs += `,SUBTITLES="sub"`
		}
		fmt.Fprintf(&b, "#EXT-X-STREAM-INF:%s\n/hlsd/%s/%s.m3u8\n", attrs, tok, rid(v))
	}
	if len(vids) == 0 && len(auds) > 0 {
		fmt.Fprintf(&b, "#EXT-X-STREAM-INF:BANDWIDTH=%d\n/hlsd/%s/%s.m3u8\n", auds[0].bw, tok, rid(auds[0]))
	}
	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Write([]byte(b.String()))
}

func dashSessFor(tok string) (*hlsSess, *Hub, *dashSession) {
	hlsMu.Lock()
	s := hlsByTok[tok]
	if s != nil {
		s.last = time.Now()
	}
	hlsMu.Unlock()
	if s == nil || connKilled(s.c.id) {
		return nil, nil, nil
	}
	s.c.touch()
	h := findHub(s.hub)
	if h == nil {
		return s, nil, nil
	}
	h.lastUse.Store(time.Now().Unix())
	return s, h, h.dash.Load()
}

// /hlsd/<tok>/<rid>.m3u8  and  /hlsd/<tok>/<rid>/<num>_<t>.ts|.vtt
func serveDashHLS(w http.ResponseWriter, r *http.Request, p []string) {
	s, _, ds := dashSessFor(p[1])
	toPeer := (s == nil || s.peer) && peerAlive.Load() && !fromPeer(r)
	if ds == nil {
		if toPeer {
			proxyToPeer(w, r)
			return
		}
		http.NotFound(w, r)
		return
	}
	key, err := hex.DecodeString(strings.TrimSuffix(p[2], ".m3u8"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	rep := ds.rep(string(key))
	if rep == nil || !ds.allowed(rep) {
		if toPeer {
			proxyToPeer(w, r)
			return
		}
		http.NotFound(w, r)
		return
	}
	if len(p) == 3 {
		serveDashMedia(w, rep, ds)
		return
	}
	name := p[3]
	ext := ".ts"
	if strings.HasSuffix(name, ".vtt") {
		ext = ".vtt"
	}
	numS, tS, ok := strings.Cut(strings.TrimSuffix(name, ext), "_")
	num, e1 := strconv.ParseInt(numS, 10, 64)
	t, e2 := strconv.ParseInt(tS, 10, 64)
	if !ok || e1 != nil || e2 != nil {
		http.NotFound(w, r)
		return
	}
	data, err := ds.rendition(r, rep, dashSeg{t: t, num: num})
	if err != nil && toPeer {
		proxyToPeer(w, r)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	if ext == ".vtt" {
		w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	} else {
		w.Header().Set("Content-Type", "video/mp2t")
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Access-Control-Allow-Origin", "*")
	out(w, liveIdle, nil).Write(data)
}

func serveDashMedia(w http.ResponseWriter, rep *dashRep, ds *dashSession) {
	segs := rep.segs
	live := ds.live
	if live {
		if n := max(cfg().HLSList, 6); len(segs) > n {
			segs = segs[len(segs)-n:]
		}
	}
	maxd := 1.0
	for _, s := range segs {
		maxd = math.Max(maxd, float64(s.d)/float64(rep.ts))
	}
	ext := ".ts"
	if rep.kind == "text" {
		ext = ".vtt"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:%d\n", int(math.Ceil(maxd)))
	if len(segs) > 0 {
		fmt.Fprintf(&b, "#EXT-X-MEDIA-SEQUENCE:%d\n", segs[0].num)
	}
	if !live {
		b.WriteString("#EXT-X-PLAYLIST-TYPE:VOD\n")
	}
	for _, s := range segs {
		fmt.Fprintf(&b, "#EXTINF:%.3f,\n%s/%d_%d%s\n", float64(s.d)/float64(rep.ts), rid(rep), s.num, s.t, ext)
	}
	if !live {
		b.WriteString("#EXT-X-ENDLIST\n")
	}
	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Write([]byte(b.String()))
}

var (
	rendMu    sync.Mutex
	rendCache = map[string]rendEntry{}
)

type rendEntry struct {
	data []byte
	at   time.Time
}

// rendition converts one DASH segment to a single-track TS (video or audio) or a WebVTT file; cached 60 s
func (d *dashSession) rendition(r *http.Request, rep *dashRep, s dashSeg) ([]byte, error) {
	k := d.url + "|" + rep.key + "@" + strconv.FormatInt(s.t, 10)
	rendMu.Lock()
	if e, ok := rendCache[k]; ok {
		rendMu.Unlock()
		return e.data, nil
	}
	rendMu.Unlock()
	tr, ss, err := d.samples(r.Context(), rep, s)
	if err != nil {
		return nil, err
	}
	off := int64(math.Round(rep.pstart*90000)) - to90k(rep.pto, rep.ts)
	var out []byte
	if rep.kind == "text" {
		out = buildVTT(tr, ss, to90k(s.t, rep.ts)+off, float64(s.t)/float64(max(rep.ts, 1)))
	} else {
		if !tsSupported(tr.codec) {
			return nil, fmt.Errorf("codec %s cannot be carried in MPEG-TS", tr.codec)
		}
		m := newTSMux([]*mp4Track{tr})
		m.psi()
		m.write(appendSamples(nil, m, rep, tr, ss))
		out = m.take()
	}
	rendMu.Lock()
	for kk, e := range rendCache {
		if time.Since(e.at) > 60*time.Second {
			delete(rendCache, kk)
		}
	}
	rendCache[k] = rendEntry{out, time.Now()}
	rendMu.Unlock()
	return out, nil
}

func vttTime(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	ms := int64(math.Round(sec * 1000))
	return fmt.Sprintf("%02d:%02d:%02d.%03d", ms/3600000, ms/60000%60, ms/1000%60, ms%1000)
}

var (
	ttmlP    = regexp.MustCompile(`(?s)<(?:tt:)?p\b([^>]*)>(.*?)</(?:tt:)?p>`)
	ttmlAttr = regexp.MustCompile(`\b(begin|end)="([^"]+)"`)
	ttmlBr   = regexp.MustCompile(`<(?:tt:)?br\s*/?>`)
	ttmlTag  = regexp.MustCompile(`<[^>]+>`)
	ttmlTick = regexp.MustCompile(`tickRate="(\d+)"`)
)

func ttmlTime(v string, tick float64) (float64, bool) {
	v = strings.TrimSpace(v)
	switch {
	case strings.HasSuffix(v, "ms"):
		f, err := strconv.ParseFloat(strings.TrimSuffix(v, "ms"), 64)
		return f / 1000, err == nil
	case strings.HasSuffix(v, "t"):
		f, err := strconv.ParseFloat(strings.TrimSuffix(v, "t"), 64)
		return f / tick, err == nil
	case strings.HasSuffix(v, "s"):
		f, err := strconv.ParseFloat(strings.TrimSuffix(v, "s"), 64)
		return f, err == nil
	}
	parts := strings.Split(v, ":")
	if len(parts) < 3 {
		return 0, false
	}
	hh, _ := strconv.ParseFloat(parts[0], 64)
	mm, _ := strconv.ParseFloat(parts[1], 64)
	ss, _ := strconv.ParseFloat(parts[2], 64)
	t := hh*3600 + mm*60 + ss
	if len(parts) == 4 {
		ff, _ := strconv.ParseFloat(parts[3], 64)
		t += ff / 25
	}
	return t, true
}

// buildVTT: WebVTT for one segment, cue times relative to the segment start; X-TIMESTAMP-MAP aligns it with the TS video
func buildVTT(tr *mp4Track, ss []mp4Sample, start90 int64, segStart float64) []byte {
	var b strings.Builder
	fmt.Fprintf(&b, "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:%d,LOCAL:00:00:00.000\n\n", start90&0x1FFFFFFFF)
	if len(ss) == 0 {
		return []byte(b.String())
	}
	ts := float64(tr.timescale)
	for _, s := range ss {
		st, en := float64(s.dts)/ts-segStart, float64(s.dts+int64(s.dur))/ts-segStart
		switch tr.codec {
		case "wvtt":
			boxes(s.data, func(t string, p []byte, _ int) error {
				if t != "vttc" {
					return nil
				}
				text, sett := string(child(p, "payl")), string(child(p, "sttg"))
				if strings.TrimSpace(text) != "" {
					fmt.Fprintf(&b, "%s --> %s %s\n%s\n\n", vttTime(st), vttTime(en), sett, text)
				}
				return nil
			})
		case "stpp":
			doc := string(s.data)
			tick := 10000000.0
			if m := ttmlTick.FindStringSubmatch(doc); m != nil {
				tick, _ = strconv.ParseFloat(m[1], 64)
			}
			for _, m := range ttmlP.FindAllStringSubmatch(doc, -1) {
				var bt, et float64
				okB, okE := false, false
				for _, a := range ttmlAttr.FindAllStringSubmatch(m[1], -1) {
					if a[1] == "begin" {
						bt, okB = ttmlTime(a[2], tick)
					} else {
						et, okE = ttmlTime(a[2], tick)
					}
				}
				if !okB || !okE {
					continue
				}
				text := strings.TrimSpace(ttmlTag.ReplaceAllString(ttmlBr.ReplaceAllString(m[2], "\n"), ""))
				if text == "" {
					continue
				}
				// TTML times are on the media timeline (or relative to the sample when small)
				if bt < segStart-1 {
					bt, et = bt+float64(s.dts)/ts, et+float64(s.dts)/ts
				}
				fmt.Fprintf(&b, "%s --> %s\n%s\n\n", vttTime(bt-segStart), vttTime(et-segStart), text)
			}
		}
	}
	return []byte(b.String())
}
