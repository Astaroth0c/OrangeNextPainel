package main

import (
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---- MPD model ----

type mpdS struct {
	T *int64 `xml:"t,attr"`
	D int64  `xml:"d,attr"`
	R int    `xml:"r,attr"`
}

type mpdTmpl struct {
	Media          string `xml:"media,attr"`
	Initialization string `xml:"initialization,attr"`
	Timescale      string `xml:"timescale,attr"`
	StartNumber    string `xml:"startNumber,attr"`
	Duration       string `xml:"duration,attr"`
	PTO            string `xml:"presentationTimeOffset,attr"`
	Timeline       *struct {
		S []mpdS `xml:"S"`
	} `xml:"SegmentTimeline"`
}

type mpdSegBase struct {
	IndexRange string `xml:"indexRange,attr"`
	Timescale  string `xml:"timescale,attr"`
	PTO        string `xml:"presentationTimeOffset,attr"`
	Init       *struct {
		Range string `xml:"range,attr"`
	} `xml:"Initialization"`
}

type mpdRep struct {
	ID        string      `xml:"id,attr"`
	SegBase   *mpdSegBase `xml:"SegmentBase"`
	Bandwidth int         `xml:"bandwidth,attr"`
	Width     int         `xml:"width,attr"`
	Height    int         `xml:"height,attr"`
	Codecs    string      `xml:"codecs,attr"`
	MimeType  string      `xml:"mimeType,attr"`
	BaseURL   []string    `xml:"BaseURL"`
	Tmpl      *mpdTmpl    `xml:"SegmentTemplate"`
}

type mpdAS struct {
	ID          string   `xml:"id,attr"`
	ContentType string   `xml:"contentType,attr"`
	MimeType    string   `xml:"mimeType,attr"`
	Lang        string   `xml:"lang,attr"`
	Codecs      string   `xml:"codecs,attr"`
	Label       string   `xml:"label,attr"`
	BaseURL     []string `xml:"BaseURL"`
	Tmpl        *mpdTmpl `xml:"SegmentTemplate"`
	Reps        []mpdRep `xml:"Representation"`
	Roles       []struct {
		Value string `xml:"value,attr"`
	} `xml:"Role"`
	Labels []string `xml:"Label"`
}

type mpdPeriod struct {
	ID      string   `xml:"id,attr"`
	Start   string   `xml:"start,attr"`
	BaseURL []string `xml:"BaseURL"`
	Tmpl    *mpdTmpl `xml:"SegmentTemplate"`
	AS      []mpdAS  `xml:"AdaptationSet"`
}

type mpdDoc struct {
	Type      string      `xml:"type,attr"`
	AST       string      `xml:"availabilityStartTime,attr"`
	MinUpdate string      `xml:"minimumUpdatePeriod,attr"`
	Delay     string      `xml:"suggestedPresentationDelay,attr"`
	Duration  string      `xml:"mediaPresentationDuration,attr"`
	BaseURL   []string    `xml:"BaseURL"`
	Periods   []mpdPeriod `xml:"Period"`
}

var isoDur = regexp.MustCompile(`^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$`)

func parseDur(s string) float64 {
	m := isoDur.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return 0
	}
	f := func(i int) float64 { v, _ := strconv.ParseFloat(m[i], 64); return v }
	return f(1)*86400 + f(2)*3600 + f(3)*60 + f(4)
}

// ---- resolved representation + its segments ----

type dashSeg struct {
	t   int64 // rep timescale
	d   int64
	num int64
	rng string // byte range (SegmentBase / sidx)
}

func asRole(as *mpdAS) string {
	for _, r := range as.Roles {
		if r.Value != "" && r.Value != "main" {
			return r.Value
		}
	}
	return ""
}

type dashRep struct {
	key      string // "<as index>/<rep id>"
	kind     string // video | audio | text
	id       string
	bw       int
	width    int
	height   int
	codecs   string
	lang     string
	label    string
	role     string
	ts       uint32
	pto      int64
	pstart   float64 // period start (s)
	initURL  string
	mediaTpl string
	base     string
	segs     []dashSeg
	idxRange string // SegmentBase: sidx byte range, init byte range
	initRng  string
}

func atoiDef(s string, d int64) int64 {
	if v, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64); err == nil {
		return v
	}
	return d
}

func mergeTmpl(ts ...*mpdTmpl) mpdTmpl {
	var r mpdTmpl
	for _, t := range ts {
		if t == nil {
			continue
		}
		if t.Media != "" {
			r.Media = t.Media
		}
		if t.Initialization != "" {
			r.Initialization = t.Initialization
		}
		if t.Timescale != "" {
			r.Timescale = t.Timescale
		}
		if t.StartNumber != "" {
			r.StartNumber = t.StartNumber
		}
		if t.Duration != "" {
			r.Duration = t.Duration
		}
		if t.PTO != "" {
			r.PTO = t.PTO
		}
		if t.Timeline != nil {
			r.Timeline = t.Timeline
		}
	}
	return r
}

func joinBase(base string, list []string) string {
	if len(list) > 0 && strings.TrimSpace(list[0]) != "" {
		return resolve(base, strings.TrimSpace(list[0]))
	}
	return base
}

var tplVar = regexp.MustCompile(`\$(RepresentationID|Number|Time|Bandwidth)(%0(\d+)d)?\$`)

func fillTpl(t string, r *dashRep, s dashSeg) string {
	out := tplVar.ReplaceAllStringFunc(t, func(v string) string {
		m := tplVar.FindStringSubmatch(v)
		var val string
		switch m[1] {
		case "RepresentationID":
			return r.id
		case "Number":
			val = strconv.FormatInt(s.num, 10)
		case "Time":
			val = strconv.FormatInt(s.t, 10)
		case "Bandwidth":
			val = strconv.Itoa(r.bw)
		}
		if m[3] != "" {
			w, _ := strconv.Atoi(m[3])
			for len(val) < w {
				val = "0" + val
			}
		}
		return val
	})
	return strings.ReplaceAll(out, "$$", "$")
}

func (r *dashRep) segURL(s dashSeg) string {
	if r.mediaTpl == "" {
		return r.base
	}
	return resolve(r.base, fillTpl(r.mediaTpl, r, s))
}

func (r *dashRep) initU() string {
	if r.mediaTpl == "" {
		return r.base
	}
	return resolve(r.base, fillTpl(r.initURL, r, dashSeg{}))
}

// seconds on the presentation timeline
func (r *dashRep) sec(t int64) float64 { return r.pstart + float64(t-r.pto)/float64(r.ts) }

func asKind(as *mpdAS, rep *mpdRep) string {
	s := strings.ToLower(as.ContentType + " " + as.MimeType + " " + rep.MimeType)
	switch {
	case strings.Contains(s, "video"):
		return "video"
	case strings.Contains(s, "audio"):
		return "audio"
	case strings.Contains(s, "text") || strings.Contains(s, "application/mp4") || strings.Contains(s, "ttml") || strings.Contains(s, "vtt"):
		return "text"
	}
	c := strings.ToLower(rep.Codecs + as.Codecs)
	switch {
	case strings.HasPrefix(c, "avc") || strings.HasPrefix(c, "hvc") || strings.HasPrefix(c, "hev"):
		return "video"
	case strings.HasPrefix(c, "mp4a") || strings.HasPrefix(c, "ac-3") || strings.HasPrefix(c, "ec-3"):
		return "audio"
	case strings.HasPrefix(c, "wvtt") || strings.HasPrefix(c, "stpp"):
		return "text"
	}
	return ""
}

// buildReps resolves the last period of the MPD into representations with their segment lists
func buildReps(doc *mpdDoc, mpdURL string, now time.Time) ([]*dashRep, error) {
	if len(doc.Periods) == 0 {
		return nil, errors.New("MPD has no period")
	}
	p := doc.Periods[len(doc.Periods)-1]
	base := joinBase(joinBase(mpdURL, doc.BaseURL), p.BaseURL)
	ast, _ := time.Parse(time.RFC3339, strings.TrimSpace(doc.AST))
	pstart := parseDur(p.Start)
	live := doc.Type == "dynamic"
	total := parseDur(doc.Duration)
	var reps []*dashRep
	for ai := range p.AS {
		as := &p.AS[ai]
		ab := joinBase(base, as.BaseURL)
		for ri := range as.Reps {
			rp := &as.Reps[ri]
			kind := asKind(as, rp)
			if kind == "" {
				continue
			}
			t := mergeTmpl(p.Tmpl, as.Tmpl, rp.Tmpl)
			if t.Media == "" && rp.SegBase != nil && rp.SegBase.IndexRange != "" {
				r := &dashRep{key: fmt.Sprintf("%d/%s", ai, rp.ID), kind: kind, id: rp.ID, bw: rp.Bandwidth, width: rp.Width, height: rp.Height,
					codecs: firstNonEmpty(rp.Codecs, as.Codecs), lang: as.Lang, label: firstNonEmpty(as.Label, strings.Join(as.Labels, " ")), role: asRole(as),
					ts: uint32(atoiDef(rp.SegBase.Timescale, 1)), pto: atoiDef(rp.SegBase.PTO, 0), pstart: pstart, base: joinBase(ab, rp.BaseURL),
					idxRange: rp.SegBase.IndexRange}
				if rp.SegBase.Init != nil {
					r.initRng = rp.SegBase.Init.Range
				}
				reps = append(reps, r)
				continue
			}
			if t.Media == "" {
				continue
			}
			r := &dashRep{key: fmt.Sprintf("%d/%s", ai, rp.ID), kind: kind, id: rp.ID, bw: rp.Bandwidth, width: rp.Width, height: rp.Height,
				codecs: firstNonEmpty(rp.Codecs, as.Codecs), lang: as.Lang, label: firstNonEmpty(as.Label, strings.Join(as.Labels, " ")), role: asRole(as),
				ts: uint32(atoiDef(t.Timescale, 1)), pto: atoiDef(t.PTO, 0), pstart: pstart, initURL: t.Initialization, mediaTpl: t.Media,
				base: joinBase(ab, rp.BaseURL)}
			if r.ts == 0 {
				r.ts = 1
			}
			start := atoiDef(t.StartNumber, 1)
			switch {
			case t.Timeline != nil:
				var cur int64
				num := start
				for i, s := range t.Timeline.S {
					if s.T != nil {
						cur = *s.T
					}
					rep := s.R
					if rep < 0 {
						end := int64(0)
						if i+1 < len(t.Timeline.S) && t.Timeline.S[i+1].T != nil {
							end = *t.Timeline.S[i+1].T
						} else if live {
							end = r.pto + int64((now.Sub(ast).Seconds()-pstart)*float64(r.ts))
						} else {
							end = r.pto + int64((total-pstart)*float64(r.ts))
						}
						if s.D > 0 {
							rep = int((end-cur)/s.D) - 1
						}
					}
					for k := 0; k <= rep && s.D > 0; k++ {
						r.segs = append(r.segs, dashSeg{t: cur, d: s.D, num: num})
						cur += s.D
						num++
					}
				}
			default:
				d := atoiDef(t.Duration, 0)
				if d <= 0 {
					continue
				}
				segDur := float64(d) / float64(r.ts)
				var first, last int64
				if live {
					el := now.Sub(ast).Seconds() - pstart
					last = start + int64(math.Floor(el/segDur)) - 1
					first = max(start, last-int64(math.Max(30, 60/segDur)))
				} else {
					first, last = start, start+int64(math.Ceil((total-pstart)/segDur))-1
				}
				for n := first; n <= last; n++ {
					r.segs = append(r.segs, dashSeg{t: r.pto + (n-start)*d, d: d, num: n})
				}
			}
			reps = append(reps, r)
		}
	}
	return reps, nil
}

func firstNonEmpty(a ...string) string {
	for _, s := range a {
		if strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// ---- session: MPD state + init/segment cache, shared by the TS pull and the HLS output ----

type dashSession struct {
	mu      sync.Mutex
	url     string
	c       Content
	keys    *keySet
	doc     *mpdDoc
	reps    []*dashRep
	fetched time.Time
	live    bool
	inits   map[string]*initEntry
	cache   map[string]*segEntry
	sidx    map[string][]dashSeg
	onKID   func(kid [16]byte, track string)
}

type initEntry struct {
	tracks map[uint32]*mp4Track
	err    error
	done   chan struct{}
}

type segEntry struct {
	data []byte // raw media segment
	err  error
	done chan struct{}
	at   time.Time
}

func newDashSession(u string, c Content) *dashSession {
	return &dashSession{url: u, c: c, keys: parseKeys(c.DRMKeys), inits: map[string]*initEntry{}, cache: map[string]*segEntry{}, sidx: map[string][]dashSeg{}}
}

func (d *dashSession) get(ctx context.Context, u string, limit int64) ([]byte, string, error) {
	return d.getRange(ctx, u, "", limit)
}

func (d *dashSession) getRange(ctx context.Context, u, rng string, limit int64) ([]byte, string, error) {
	req, err := newUpstreamReq("GET", u, &d.c)
	if err != nil {
		return nil, "", err
	}
	if rng != "" {
		req.Header.Set("Range", "bytes="+rng)
	}
	rctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	resp, err := client(d.c.Proxy).Do(req.WithContext(rctx))
	if err != nil {
		return nil, "", shortErr(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 206 {
		return nil, "", newStatusErr(resp)
	}
	b, err := readBody(resp, limit)
	return b, resp.Request.URL.String(), err
}

// SegmentBase (on-demand profile): segments = sidx references, fetched by byte range
func (d *dashSession) loadSidx(ctx context.Context, r *dashRep) {
	k := r.base + "#" + r.idxRange
	d.mu.Lock()
	segs, ok := d.sidx[k]
	d.mu.Unlock()
	if !ok {
		b, _, err := d.getRange(ctx, r.base, r.idxRange, 4<<20)
		if err != nil {
			return
		}
		start := atoiDef(strings.SplitN(r.idxRange, "-", 2)[0], 0)
		boxes(b, func(t string, p []byte, off int) error {
			if t != "sidx" || len(p) < 28 {
				return nil
			}
			i := 12
			ts := int64(u32(p, 8))
			var ept, first int64
			if p[0] == 0 {
				ept, first = int64(u32(p, i)), int64(u32(p, i+4))
				i += 8
			} else {
				ept, first = int64(binary.BigEndian.Uint64(p[i:])), int64(binary.BigEndian.Uint64(p[i+8:]))
				i += 16
			}
			n := u16(p, i+2)
			i += 4
			pos := start + int64(off) + int64(len(p)) + 8 + first
			if len(p)+8 > 0xFFFFFFFF {
				pos += 8
			}
			t0 := ept
			for k := 0; k < n && i+12 <= len(p); k++ {
				size := int64(u32(p, i) & 0x7fffffff)
				dur := int64(u32(p, i+4))
				segs = append(segs, dashSeg{t: t0, d: dur, num: int64(k + 1), rng: fmt.Sprintf("%d-%d", pos, pos+size-1)})
				pos += size
				t0 += dur
				i += 12
			}
			if ts > 0 {
				r.ts = uint32(ts)
			}
			return nil
		})
		d.mu.Lock()
		d.sidx[k] = segs
		d.mu.Unlock()
	}
	r.segs = segs
}

func (d *dashSession) refresh(ctx context.Context) error {
	b, final, err := d.get(ctx, d.url, 16<<20)
	if err != nil {
		return fmt.Errorf("manifest: %w", err)
	}
	var doc mpdDoc
	if err := xml.Unmarshal(b, &doc); err != nil {
		return fmt.Errorf("manifest: %v", err)
	}
	reps, err := buildReps(&doc, final, time.Now())
	if err != nil {
		return err
	}
	for _, r := range reps {
		if r.idxRange != "" {
			d.loadSidx(ctx, r)
		}
	}
	d.mu.Lock()
	d.doc, d.reps, d.fetched, d.live = &doc, reps, time.Now(), doc.Type == "dynamic"
	d.mu.Unlock()
	return nil
}

func (d *dashSession) updateEvery() time.Duration {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.doc == nil {
		return 2 * time.Second
	}
	u := parseDur(d.doc.MinUpdate)
	return time.Duration(math.Min(math.Max(u, 2), 10) * float64(time.Second))
}

func (d *dashSession) snapshot() []*dashRep {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.reps
}

func (d *dashSession) rep(key string) *dashRep {
	for _, r := range d.snapshot() {
		if r.key == key {
			return r
		}
	}
	return nil
}

func (d *dashSession) initTracks(ctx context.Context, r *dashRep) (map[uint32]*mp4Track, error) {
	u := r.initU()
	d.mu.Lock()
	e, ok := d.inits[u]
	if !ok {
		e = &initEntry{done: make(chan struct{})}
		d.inits[u] = e
		d.mu.Unlock()
		b, _, err := getRetry(ctx, func(u string) ([]byte, string, error) { return d.getRange(ctx, u, r.initRng, 4<<20) }, u)
		if err == nil {
			e.tracks, err = parseInit(b)
		}
		for _, t := range e.tracks {
			if t.enc != nil && d.onKID != nil {
				d.onKID(t.enc.kid, trackLabel(r.kind, r.lang))
			}
		}
		e.err = err
		close(e.done)
		if err != nil {
			d.mu.Lock()
			delete(d.inits, u)
			d.mu.Unlock()
		}
	} else {
		d.mu.Unlock()
		<-e.done
	}
	if e.err == nil && r.kind != "text" {
		for _, t := range e.tracks {
			if t.lang == "" {
				t.lang = iso639(r.lang)
			}
		}
	}
	return e.tracks, e.err
}

// segment fetches one media segment once, even if the TS pull and HLS viewers ask at the same time
func (d *dashSession) segment(ctx context.Context, r *dashRep, s dashSeg) ([]byte, error) {
	k := r.key + "@" + strconv.FormatInt(s.t, 10)
	d.mu.Lock()
	e, ok := d.cache[k]
	if !ok {
		e = &segEntry{done: make(chan struct{}), at: time.Now()}
		d.cache[k] = e
		for kk, v := range d.cache {
			if time.Since(v.at) > 20*time.Second {
				delete(d.cache, kk)
			}
		}
		d.mu.Unlock()
		var err error
		e.data, _, err = getRetry(ctx, func(u string) ([]byte, string, error) { return d.getRange(ctx, u, s.rng, 64<<20) }, r.segURL(s))
		e.err = err
		close(e.done)
		if err != nil {
			d.mu.Lock()
			delete(d.cache, k)
			d.mu.Unlock()
		}
	} else {
		d.mu.Unlock()
		select {
		case <-e.done:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return e.data, e.err
}

// samples returns the decrypted samples of one segment with their track
func (d *dashSession) samples(ctx context.Context, r *dashRep, s dashSeg) (*mp4Track, []mp4Sample, error) {
	tracks, err := d.initTracks(ctx, r)
	if err != nil {
		return nil, nil, fmt.Errorf("init: %w", err)
	}
	raw, err := d.segment(ctx, r, s)
	if err != nil {
		return nil, nil, err
	}
	all, err := parseFragment(raw, tracks)
	if err != nil {
		return nil, nil, err
	}
	for id, ss := range all {
		tr := tracks[id]
		if err := decryptSamples(tr, d.keys, ss); err != nil {
			return nil, nil, err
		}
		return tr, ss, nil
	}
	return nil, nil, errors.New("empty segment")
}

func iso639(l string) string {
	l = strings.ToLower(strings.TrimSpace(l))
	if i := strings.IndexAny(l, "-_"); i > 0 {
		l = l[:i]
	}
	if len(l) == 3 {
		return l
	}
	m := map[string]string{"fr": "fra", "en": "eng", "es": "spa", "de": "deu", "it": "ita", "pt": "por", "ar": "ara", "nl": "nld", "ru": "rus",
		"tr": "tur", "pl": "pol", "zh": "zho", "ja": "jpn", "ko": "kor", "hi": "hin", "el": "ell", "sv": "swe", "da": "dan", "no": "nor", "fi": "fin",
		"ro": "ron", "hu": "hun", "cs": "ces", "he": "heb", "fa": "fas", "uk": "ukr", "vi": "vie", "th": "tha", "id": "ind"}
	return m[l]
}

// ---- what the TS output carries: the admin's quality + audio tracks (default: best video, first audio) ----

func pickTS(reps []*dashRep, s trackSel) []*dashRep {
	var out []*dashRep
	if v := selVideo(reps, s.Video); v != nil {
		out = append(out, v)
	}
	return append(out, selAudio(reps, s.Audio)...)
}

// ---- TS pull for the hub: chosen video + audio tracks, muxed in decode order ----

type dashTrackState struct {
	rep  *dashRep
	next int64 // next segment start (rep timescale), -1 = not started
	tr   *mp4Track
}

func (h *Hub) pullDASH(ctx context.Context, src string, c *Content, onData func()) error {
	ds := newDashSession(src, *c)
	ds.onKID = h.noteKID
	if err := ds.refresh(ctx); err != nil {
		return err
	}
	h.dash.Store(ds)
	defer h.dash.CompareAndSwap(ds, nil)
	sel := pickTS(ds.snapshot(), c.Tracks)
	if len(sel) == 0 {
		return errors.New("no playable video/audio in the manifest (H.264/H.265 + AAC/AC-3/E-AC-3/MP3)")
	}
	var mux *tsMuxer
	states := make([]*dashTrackState, len(sel))
	for i, r := range sel {
		states[i] = &dashTrackState{rep: r, next: -1}
	}
	first := true
	refused := 0
	startWall := time.Now()
	var startSec float64 = -1
	lastRefresh := time.Now()
	idle := time.Now()
	for ctx.Err() == nil {
		if time.Since(lastRefresh) >= ds.updateEvery() && ds.live {
			if err := ds.refresh(ctx); err != nil {
				if time.Since(idle) > time.Duration(cfg().StallTimeout)*time.Second {
					return err
				}
			}
			lastRefresh = time.Now()
		}
		reps := ds.snapshot()
		lead := states[0]
		lr := findRep(reps, lead.rep.key)
		if lr == nil {
			return errors.New("video representation disappeared from the manifest")
		}
		lead.rep = lr
		seg, ok := nextSeg(lr, lead.next, ds.live)
		if !ok {
			if !ds.live {
				return errors.New("source ended")
			}
			if time.Since(idle) > time.Duration(cfg().StallTimeout+10)*time.Second {
				return errors.New("no new segments (stalled)")
			}
			sleepCtx(ctx, 500*time.Millisecond)
			continue
		}
		// static manifests (VOD) are played at real speed
		if !ds.live {
			if startSec < 0 {
				startSec = lr.sec(seg.t)
			}
			wait := time.Duration((lr.sec(seg.t)-startSec)*float64(time.Second)) - time.Since(startWall) - 4*time.Second
			if wait > 0 {
				sleepCtx(ctx, wait)
			}
		}
		tr, ss, err := ds.samples(ctx, lr, seg)
		if err != nil {
			if errors.Is(err, errNoKey) {
				return err
			}
			// nothing played yet and two segments are refused (403, 404...): the channel is down, no need to wait
			if hardErr(err) {
				refused++
			}
			if first && refused >= 2 || time.Since(idle) > time.Duration(cfg().StallTimeout)*time.Second {
				return fmt.Errorf("video segment: %w", err)
			}
			lead.next = seg.t + seg.d
			continue
		}
		lead.tr = tr
		endSec := lr.sec(seg.t + seg.d)
		var batch []muxSample
		if mux == nil {
			var trs []*mp4Track
			trs = append(trs, tr)
			for _, st := range states[1:] {
				if t, err := ds.initTracks(ctx, st.rep); err == nil {
					for _, x := range t {
						st.tr = x
					}
					if st.tr != nil && tsSupported(st.tr.codec) {
						trs = append(trs, st.tr)
					}
				}
			}
			if !tsSupported(tr.codec) {
				return fmt.Errorf("video codec %s cannot be carried in MPEG-TS", tr.codec)
			}
			mux = newTSMux(trs)
			h.setTracks(trs, len(selSubs(ds.snapshot(), c.Tracks.Subs)))
		}
		batch = appendSamples(batch, mux, lr, tr, ss)
		for _, st := range states[1:] {
			ar := findRep(reps, st.rep.key)
			if ar == nil || st.tr == nil || mux.stream(st.tr) == nil {
				continue
			}
			st.rep = ar
			if st.next < 0 {
				// start the audio at the segment that contains the video start
				st.next = alignStart(ar, lr.sec(seg.t))
			}
			for {
				as, ok := nextSeg(ar, st.next, ds.live)
				if !ok || ar.sec(as.t) >= endSec {
					break
				}
				atr, ass, err := ds.samples(ctx, ar, as)
				st.next = as.t + as.d
				if err != nil {
					continue
				}
				if atr != nil {
					st.tr.asc, st.tr.lang = firstBytes(st.tr.asc, atr.asc), firstNonEmpty(st.tr.lang, atr.lang)
				}
				batch = appendSamples(batch, mux, ar, st.tr, ass)
			}
		}
		lead.next = seg.t + seg.d
		mux.write(batch)
		if out := mux.take(); len(out) > 0 {
			h.feed(out)
			mux.recycle(out)
			idle = time.Now()
			if first {
				first = false
				onData()
			}
		}
	}
	return nil
}

func firstBytes(a, b []byte) []byte {
	if len(a) > 0 {
		return a
	}
	return b
}

func findRep(reps []*dashRep, key string) *dashRep {
	for _, r := range reps {
		if r.key == key {
			return r
		}
	}
	return nil
}

// nextSeg: the segment starting at next (or, the first time, ~3 segments behind the live edge)
func nextSeg(r *dashRep, next int64, live bool) (dashSeg, bool) {
	if len(r.segs) == 0 {
		return dashSeg{}, false
	}
	if next < 0 {
		if !live {
			return r.segs[0], true
		}
		return r.segs[max(0, len(r.segs)-3)], true
	}
	i := sort.Search(len(r.segs), func(i int) bool { return r.segs[i].t+r.segs[i].d > next })
	if i >= len(r.segs) {
		return dashSeg{}, false
	}
	return r.segs[i], true
}

func alignStart(r *dashRep, sec float64) int64 {
	for _, s := range r.segs {
		if r.sec(s.t+s.d) > sec {
			return s.t
		}
	}
	if len(r.segs) > 0 {
		return r.segs[len(r.segs)-1].t
	}
	return 0
}

func appendSamples(b []muxSample, m *tsMuxer, r *dashRep, tr *mp4Track, ss []mp4Sample) []muxSample {
	st := m.stream(tr)
	if st == nil {
		return b
	}
	off := int64(math.Round(r.pstart*90000)) - to90k(r.pto, r.ts)
	for i := range ss {
		s := &ss[i]
		dts := to90k(s.dts, tr.timescale) + off
		pts := to90k(s.dts+int64(s.cto), tr.timescale) + off
		b = append(b, muxSample{st: st, pts: pts, dts: dts, data: esData(tr, s), key: s.key})
	}
	return b
}

func isDASH(src string) bool {
	u := strings.ToLower(src)
	if i := strings.IndexAny(u, "?#"); i >= 0 {
		u = u[:i]
	}
	return strings.HasSuffix(u, ".mpd") || strings.Contains(u, "/manifest(format=mpd") || strings.Contains(u, "format=mpd")
}

var _ = http.StatusOK

// readBody reads at most limit bytes, allocating once when the server sends Content-Length
func readBody(resp *http.Response, limit int64) ([]byte, error) {
	if n := resp.ContentLength; n >= 0 && n <= limit {
		b := make([]byte, n)
		_, err := io.ReadFull(resp.Body, b)
		return b, err
	}
	return io.ReadAll(io.LimitReader(resp.Body, limit))
}
