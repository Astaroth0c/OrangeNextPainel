package main

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Synthetic ClearKey DASH live origin for tests and measurements: a short clear clip made once with ffmpeg (test
// machine only, never in the product), encrypted here like a ClearKey packager (cenc / AES-CTR, IVs in senc: ffmpeg
// writes none in fragments), cut in 1.92 s fragments and replayed in a loop with increasing decode times, published
// in real time like a live packager (SegmentTimeline, $Time$).

const (
	cencKID   = "0123456789abcdef0123456789abcdef"
	cencKey   = "00112233445566778899aabbccddeeff"
	cencSegS  = 1.92
	cencVTS   = 12800
	cencATS   = 48000
	cencFrags = 6
)

type cencTrack struct {
	init   []byte
	frags  [][]byte
	d      int64 // fragment duration (timescale)
	ts     int64
	dtsOff int64 // decode times this far before the segment times (B-frames: the key frame shown at the segment's time)
}

var (
	cencOnce sync.Once
	cencV    = map[int]*cencTrack{}
	cencA    *cencTrack
	cencE    *cencTrack // E-AC-3 (a second audio track, like Canadian ClearKey channels)
	cencErr  error
	cencMu   sync.Mutex
)

// cencFixture: the encrypted video (kbps) and audio tracks, made once per bitrate
func cencFixture(t testing.TB, kbps int) (*cencTrack, *cencTrack) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("no ffmpeg")
	}
	cencMu.Lock()
	defer cencMu.Unlock()
	dir := filepath.Join(os.TempDir(), "np_cenc_fixture")
	os.MkdirAll(dir, 0o755)
	run := func(out string, args ...string) []byte {
		if b, err := os.ReadFile(out); err == nil && len(b) > 0 {
			return b
		}
		cmd := exec.Command("ffmpeg", append([]string{"-v", "error", "-y"}, append(args, out)...)...)
		if o, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg: %v %s", err, o)
		}
		b, _ := os.ReadFile(out)
		return b
	}
	dur := fmt.Sprintf("%.2f", cencSegS*cencFrags)
	if cencV[kbps] == nil {
		b := run(filepath.Join(dir, fmt.Sprintf("vc%d.mp4", kbps)), []string{"-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-t", dur,
			"-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0",
			"-b:v", fmt.Sprintf("%dk", kbps), "-maxrate", fmt.Sprintf("%dk", kbps), "-bufsize", fmt.Sprintf("%dk", kbps),
			"-f", "mp4", "-movflags", "+frag_keyframe+empty_moov+default_base_moof"}...)
		cencV[kbps] = cencWrap(splitFrag(t, b, cencVTS), true)
	}
	if cencA == nil {
		b := run(filepath.Join(dir, "ac.mp4"), []string{"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", dur,
			"-c:a", "aac", "-b:a", "96k", "-ac", "2", "-f", "mp4", "-frag_duration", "1920000", "-movflags", "+empty_moov+default_base_moof"}...)
		cencA = cencWrap(splitFrag(t, b, cencATS), false)
	}
	if cencE == nil {
		b := run(filepath.Join(dir, "ec.mp4"), []string{"-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000", "-t", dur,
			"-c:a", "eac3", "-b:a", "192k", "-ac", "2", "-f", "mp4", "-frag_duration", "1920000", "-movflags", "+empty_moov+delay_moov+default_base_moof"}...)
		cencE = cencWrap(splitFrag(t, b, cencATS), false)
	}
	return cencV[kbps], cencA
}

func splitFrag(t testing.TB, b []byte, ts int64) *cencTrack {
	tr := &cencTrack{ts: ts, d: int64(cencSegS * float64(ts))}
	for off := 0; off+8 <= len(b); {
		size := int(binary.BigEndian.Uint32(b[off:]))
		if size < 8 || off+size > len(b) {
			break // truncated fixture (a failed ffmpeg run): checked below
		}
		typ := string(b[off+4 : off+8])
		switch typ {
		case "ftyp", "moov":
			tr.init = append(tr.init, b[off:off+size]...)
		case "moof":
			tr.frags = append(tr.frags, append([]byte(nil), b[off:off+size]...))
		case "mdat":
			last := len(tr.frags) - 1
			tr.frags[last] = append(tr.frags[last], b[off:off+size]...)
		}
		off += size
	}
	if len(tr.frags) < cencFrags-1 {
		t.Fatalf("fixture: %d fragments", len(tr.frags))
	}
	tr.frags = tr.frags[:cencFrags-1] // the last one may be short
	return tr
}

// frag: fragment n of the endless live stream (decode time patched in tfdt)
func (c *cencTrack) frag(n int64) []byte {
	b := append([]byte(nil), c.frags[n%int64(len(c.frags))]...)
	var walk func(p []byte)
	walk = func(p []byte) {
		for off := 0; off+8 <= len(p); {
			size := int(binary.BigEndian.Uint32(p[off:]))
			if size < 8 || off+size > len(p) {
				return
			}
			switch string(p[off+4 : off+8]) {
			case "moof", "traf":
				walk(p[off+8 : off+size])
			case "tfdt":
				if p[off+8] == 1 {
					binary.BigEndian.PutUint64(p[off+12:], uint64(n*c.d-c.dtsOff))
				} else {
					binary.BigEndian.PutUint32(p[off+12:], uint32(n*c.d-c.dtsOff))
				}
			}
			off += size
		}
	}
	walk(b)
	return b
}

// cencOrigin: the live origin; hooks may delay or refuse a segment (rep "v" / "a", segment number)
type cencOrigin struct {
	srv   *httptest.Server
	ast   time.Time
	v, a  *cencTrack
	e     *cencTrack // E-AC-3 track, when withEC3
	noAAC bool       // the AAC track is not listed (E-AC-3 only)
	hi    bool       // a second video quality "w" (1080p) is listed, served with the same media
	// ladder: video qualities with their own media (their own size), listed instead of "v" / "w"
	ladder []*ladderRep
	hooks  atomic.Pointer[originHooks]
	hits   atomic.Int64
	bytes  atomic.Int64
}

type ladderRep struct {
	id   string
	kbps int
	w, h int
	tr   *cencTrack
}

// originHooks: delay or refuse a segment (rep "v" / "a", segment number); set with setHooks while it serves
type originHooks struct {
	delay func(rep string, n int64) time.Duration
	fail  func(rep string, n int64) int
}

func (o *cencOrigin) setHooks(delay func(string, int64) time.Duration, fail func(string, int64) int) {
	o.hooks.Store(&originHooks{delay, fail})
}

func newCencOrigin(t testing.TB, kbps int) *cencOrigin {
	v, a := cencFixture(t, kbps)
	o := &cencOrigin{ast: time.Now().Add(-10 * time.Minute).Truncate(time.Second), v: v, a: a}
	o.srv = httptest.NewServer(http.HandlerFunc(o.serve))
	t.Cleanup(o.srv.Close)
	return o
}

func (o *cencOrigin) url() string { return o.srv.URL + "/live/manifest.mpd" }

// edge: segments fully published now (numbers < edge)
func (o *cencOrigin) edge() int64 { return int64(time.Since(o.ast).Seconds() / cencSegS) }

func (o *cencOrigin) serve(w http.ResponseWriter, r *http.Request) {
	o.hits.Add(1)
	p := strings.TrimPrefix(r.URL.Path, "/live/")
	if p == "manifest.mpd" {
		w.Header().Set("Content-Type", "application/dash+xml")
		w.Write([]byte(o.mpd()))
		return
	}
	rep, name, _ := strings.Cut(p, "/")
	tr := o.v
	switch {
	case rep == "a":
		tr = o.a
	case rep == "e" && o.e != nil:
		tr = o.e
	case rep == "w" && o.hi:
	case o.ladderTrack(rep) != nil:
		tr = o.ladderTrack(rep)
	case rep != "v":
		http.NotFound(w, r)
		return
	}
	if name == "init.mp4" {
		w.Write(tr.init)
		return
	}
	tm, err := strconv.ParseInt(strings.TrimSuffix(name, ".m4s"), 10, 64)
	if err != nil || tm%tr.d != 0 {
		http.NotFound(w, r)
		return
	}
	n := tm / tr.d
	if n >= o.edge() {
		http.NotFound(w, r)
		return
	}
	hk := o.hooks.Load()
	if hk != nil && hk.fail != nil {
		if code := hk.fail(rep, n); code != 0 {
			http.Error(w, "refused", code)
			return
		}
	}
	if hk != nil && hk.delay != nil {
		if d := hk.delay(rep, n); d > 0 {
			select {
			case <-time.After(d):
			case <-r.Context().Done():
				return
			}
		}
	}
	b := tr.frag(n)
	o.bytes.Add(int64(len(b)))
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Write(b)
}

func (o *cencOrigin) mpd() string {
	edge := o.edge()
	first := max(edge-62, 0) // ~2 min window
	kid := cencKID[:8] + "-" + cencKID[8:12] + "-" + cencKID[12:16] + "-" + cencKID[16:20] + "-" + cencKID[20:]
	cp := `<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc" cenc:default_KID="` + kid + `"/>`
	tl := func(tr *cencTrack) string {
		return fmt.Sprintf(`<SegmentTimeline><S t="%d" d="%d" r="%d"/></SegmentTimeline>`, first*tr.d, tr.d, edge-first-1)
	}
	var b strings.Builder
	fmt.Fprintf(&b, `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="dynamic" profiles="urn:mpeg:dash:profile:isoff-live:2011"
 availabilityStartTime="%s" publishTime="%s" minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT120S" minBufferTime="PT2S" suggestedPresentationDelay="PT6S">
<Period id="p0" start="PT0S">
<AdaptationSet id="1" contentType="video" mimeType="video/mp4" segmentAlignment="true" startWithSAP="1">%s
<SegmentTemplate timescale="%d" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Time$.m4s">%s</SegmentTemplate>
%s
</AdaptationSet>
%s`, o.ast.UTC().Format("2006-01-02T15:04:05Z"), time.Now().UTC().Format("2006-01-02T15:04:05Z"), cp, o.v.ts, tl(o.v), o.videoReps(), o.aacSet(cp, tl(o.a)))
	if o.e != nil {
		fmt.Fprintf(&b, `<AdaptationSet id="3" contentType="audio" mimeType="audio/mp4" lang="fr" segmentAlignment="true">%s
<SegmentTemplate timescale="%d" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Time$.m4s">%s</SegmentTemplate>
<Representation id="e" bandwidth="192000" codecs="ec-3" audioSamplingRate="48000"/>
</AdaptationSet>
`, cp, o.e.ts, tl(o.e))
	}
	b.WriteString("</Period>\n</MPD>")
	return b.String()
}

// withEC3: the origin also lists an E-AC-3 audio track (French)
func (o *cencOrigin) withEC3() *cencOrigin {
	o.e = cencE
	return o
}

// NP_CENC_SERVE=127.0.0.1:18990 [NP_CENC_EC3=1] go test -run TestCencOriginServe -timeout 0: the origin for manual and
// browser checks (http://addr/live/manifest.mpd, key cencKID:cencKey), until killed
func TestCencOriginServe(t *testing.T) {
	addr := os.Getenv("NP_CENC_SERVE")
	if addr == "" {
		t.Skip("NP_CENC_SERVE not set")
	}
	o := newCencOrigin(t, 2000)
	if os.Getenv("NP_CENC_EC3") != "" {
		o.withEC3()
	}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(o.serve))
	l, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	srv.Listener = l
	srv.Start()
	t.Logf("origin on http://%s/live/manifest.mpd keys %s:%s", addr, cencKID, cencKey)
	select {}
}

func (o *cencOrigin) ladderTrack(id string) *cencTrack {
	for _, r := range o.ladder {
		if r.id == id {
			return r.tr
		}
	}
	return nil
}

func (o *cencOrigin) videoReps() string {
	if len(o.ladder) == 0 {
		return `<Representation id="v" bandwidth="3000000" codecs="avc1.42c01f" width="1280" height="720" frameRate="25"/>` + o.hiRep()
	}
	var b strings.Builder
	for i, r := range o.ladder {
		if i > 0 {
			b.WriteString("\n")
		}
		fmt.Fprintf(&b, `<Representation id="%s" bandwidth="%d" codecs="avc1.42c01f" width="%d" height="%d" frameRate="25"/>`, r.id, r.kbps*1000, r.w, r.h)
	}
	return b.String()
}

func (o *cencOrigin) hiRep() string {
	if !o.hi {
		return ""
	}
	return "\n" + `<Representation id="w" bandwidth="6000000" codecs="avc1.42c01f" width="1920" height="1080" frameRate="25"/>`
}

func (o *cencOrigin) aacSet(cp, tl string) string {
	if o.noAAC {
		return ""
	}
	return fmt.Sprintf(`<AdaptationSet id="2" contentType="audio" mimeType="audio/mp4" lang="en" segmentAlignment="true">%s
<SegmentTemplate timescale="%d" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Time$.m4s">%s</SegmentTemplate>
<Representation id="a" bandwidth="96000" codecs="mp4a.40.2" audioSamplingRate="48000"/>
</AdaptationSet>
`, cp, o.a.ts, tl)
}

func mp4Box(typ string, payload ...[]byte) []byte {
	n := 8
	for _, p := range payload {
		n += len(p)
	}
	b := make([]byte, 8, n)
	binary.BigEndian.PutUint32(b, uint32(n))
	copy(b[4:], typ)
	for _, p := range payload {
		b = append(b, p...)
	}
	return b
}

// mp4Edit: b with the box at path replaced by fn(box), the sizes of its parents fixed
func mp4Edit(b []byte, path []string, fn func([]byte) []byte) []byte {
	var out []byte
	for off := 0; off+8 <= len(b); {
		size := int(binary.BigEndian.Uint32(b[off:]))
		box := b[off : off+size]
		if string(box[4:8]) == path[0] {
			if len(path) == 1 {
				box = fn(box)
			} else {
				box = mp4Box(path[0], mp4Edit(box[8:], path[1:], fn))
			}
		}
		out = append(out, box...)
		off += size
	}
	return out
}

// cencWrap: the clear track encrypted like a ClearKey packager: encv / enca + sinf (cenc, KID) in the init, a senc
// with an 8-byte IV per sample in each fragment; H.264 in subsamples (NAL lengths, headers and the start of slices
// clear), audio whole
func cencWrap(tr *cencTrack, video bool) *cencTrack {
	key, _ := hex.DecodeString(cencKey)
	kid, _ := hex.DecodeString(cencKID)
	blk, _ := aes.NewCipher(key)
	tr.init = mp4Edit(tr.init, []string{"moov", "trak", "mdia", "minf", "stbl", "stsd"}, func(stsd []byte) []byte {
		ent := stsd[16:]
		esz := int(binary.BigEndian.Uint32(ent))
		typ := "enca"
		if video {
			typ = "encv"
		}
		sinf := mp4Box("sinf", mp4Box("frma", ent[4:8]), mp4Box("schm", []byte{0, 0, 0, 0, 'c', 'e', 'n', 'c', 0, 1, 0, 0}),
			mp4Box("schi", mp4Box("tenc", append([]byte{0, 0, 0, 0, 0, 0, 1, 8}, kid...))))
		return mp4Box("stsd", stsd[8:16], mp4Box(typ, ent[8:esz], sinf), ent[esz:])
	})
	for i, f := range tr.frags {
		tr.frags[i] = encFrag(blk, f, video, i)
	}
	return tr
}

func encFrag(blk cipher.Block, f []byte, video bool, n int) []byte {
	g := append([]byte(nil), f...)
	u32 := func(o int) int { return int(binary.BigEndian.Uint32(g[o:])) }
	kids := func(start, end int) map[string]int {
		m := map[string]int{}
		for o := start; o+8 <= end; o += u32(o) {
			m[string(g[o+4:o+8])] = o
		}
		return m
	}
	moofSz := u32(0)
	traf := kids(8, moofSz)["traf"]
	tk := kids(traf+8, traf+u32(traf))
	tfhd, trun := tk["tfhd"], tk["trun"]
	tff, defSize, p := u32(tfhd+8)&0xffffff, 0, tfhd+16
	for _, x := range []struct{ f, n int }{{1, 8}, {2, 4}, {8, 4}} {
		if tff&x.f != 0 {
			p += x.n
		}
	}
	if tff&0x10 != 0 {
		defSize = u32(p)
	}
	fl, cnt := u32(trun+8)&0xffffff, u32(trun+12)
	p = trun + 16
	offPos := p
	p += 4 // data_offset (ffmpeg: always)
	if fl&4 != 0 {
		p += 4
	}
	pos := u32(offPos)
	var senc []byte
	for i := 0; i < cnt; i++ {
		if fl&0x100 != 0 {
			p += 4
		}
		sz := defSize
		if fl&0x200 != 0 {
			sz = u32(p)
			p += 4
		}
		for _, x := range []int{0x400, 0x800} {
			if fl&x != 0 {
				p += 4
			}
		}
		iv := make([]byte, 16)
		binary.BigEndian.PutUint64(iv, uint64(n)<<20|uint64(i)+1)
		s := g[pos : pos+sz]
		senc = append(senc, iv[:8]...)
		var subs []subSample
		if video {
			subs = nalSubs(s)
			senc = binary.BigEndian.AppendUint16(senc, uint16(len(subs)))
			for _, x := range subs {
				senc = binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint16(senc, uint16(x.clear)), x.protected)
			}
		}
		decryptCTR(blk, iv, s, subs) // AES-CTR: the same XOR encrypts
		pos += sz
	}
	flags := byte(0)
	if video {
		flags = 2
	}
	box := mp4Box("senc", []byte{0, 0, 0, flags}, binary.BigEndian.AppendUint32(nil, uint32(cnt)), senc)
	binary.BigEndian.PutUint32(g[offPos:], uint32(u32(offPos)+len(box)))
	end := traf + u32(traf)
	return append(mp4Box("moof", g[8:traf], mp4Box("traf", g[traf+8:end], box), g[end:moofSz]), g[moofSz:]...)
}

// nalSubs: one subsample per NAL unit; slices encrypted after their first 16 bytes (16-byte blocks), the rest clear
func nalSubs(s []byte) []subSample {
	var subs []subSample
	for o := 0; o+5 <= len(s); {
		l := int(binary.BigEndian.Uint32(s[o:]))
		end := min(o+4+l, len(s))
		prot := 0
		if t := s[o+4] & 0x1f; t >= 1 && t <= 5 && l > 48 {
			prot = (l - 16) &^ 15
		}
		clr := end - o - prot
		for ; clr > 0xffff; clr -= 0xffff {
			subs = append(subs, subSample{clear: 0xffff})
		}
		subs = append(subs, subSample{clear: uint32(clr), protected: uint32(prot)})
		o = end
	}
	return subs
}
