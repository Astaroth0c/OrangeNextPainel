package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gen2brain/h264/avc"
	go264 "github.com/oops1/go.264"
)

type testPES struct {
	pid  int
	pts  int64
	data []byte
}

// splitPES: the PES of a TS (any PID but the tables), in order
func splitPES(ts []byte) []testPES {
	var out []testPES
	cur := map[int]*testPES{}
	for i := 0; i+188 <= len(ts); i += 188 {
		pkt := ts[i : i+188]
		pid := int(pkt[1]&0x1f)<<8 | int(pkt[2])
		if pid == 0 || pid == 0x1000 || pid == 0x1fff {
			continue
		}
		afc := pkt[3] >> 4 & 3
		j := 4
		if afc&2 != 0 {
			j += 1 + int(pkt[4])
		}
		if afc&1 == 0 || j >= 188 {
			continue
		}
		pl := pkt[j:]
		if pkt[1]&0x40 != 0 {
			if c := cur[pid]; c != nil {
				out = append(out, *c)
			}
			hl := 9 + int(pl[8])
			cur[pid] = &testPES{pid: pid, pts: readTS33(pl[9:]), data: append([]byte{}, pl[hl:]...)}
		} else if c := cur[pid]; c != nil {
			c.data = append(c.data, pl...)
		}
	}
	for _, c := range cur {
		out = append(out, *c)
	}
	return out
}

func testLogoImg(t *testing.T) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, 64, 32))
	for y := 0; y < 32; y++ {
		for x := 0; x < 64; x++ {
			img.Set(x, y, color.NRGBA{255, 255, 255, 255})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// synthTS: 3 s of 320x240 moving grey picture at 25 fps (B frames: decode order differs from display order) and one
// sound track, muxed like a provider's TS
func synthTS(t *testing.T, frames int) ([]byte, []int64, []int64) {
	const w, h = 320, 240
	enc, err := go264.NewEncoder(go264.EncoderConfig{Width: w, Height: h, FPSNum: 25, FPSDen: 1, GOPSize: 25, QP: 26, BFrames: 2, ForceSoftware: true, MotionSearch: go264.MotionSearchZero})
	if err != nil {
		t.Fatal(err)
	}
	vt := &mp4Track{kind: "vide", codec: "avc", raw: true}
	at := &mp4Track{kind: "soun", codec: "aac", raw: true, lang: "fra"}
	m := newTSMux([]*mp4Track{vt, at})
	base := int64(8589934592 - 90000) // the 33-bit clock wraps one second in
	yuv := make([]byte, w*h*3/2)
	var coded [][]byte
	var vpts, apts []int64
	var ss []muxSample
	for f := 0; f < frames; f++ {
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				yuv[y*w+x] = byte(40 + (x+f*4)%160)
			}
		}
		for i := w * h; i < len(yuv); i++ {
			yuv[i] = 128
		}
		b, err := enc.Encode(yuv)
		if err != nil {
			t.Fatal(err)
		}
		if len(b) > 0 {
			coded = append(coded, b)
		}
	}
	if b, _ := enc.Flush(); len(b) > 0 {
		coded = append(coded, b)
	}
	// one access unit per picture (the encoder hands several at once with B frames), then decode order -> display
	// order from the slice headers (picture order count), like a real B-frame source
	var sps *avc.SPS
	var pps *avc.PPS
	type au struct {
		b   []byte
		poc int
		idr bool
	}
	var aus []au
	var lead []byte
	for _, n := range avc.SplitAnnexB(bytes.Join(coded, nil)) {
		raw := append([]byte{0, 0, 0, 1}, n.Raw...)
		switch n.Type {
		case avc.NALSPS:
			sps, _ = avc.ParseSPS(n.RBSP)
		case avc.NALPPS:
			pps, _ = avc.ParsePPS(n.RBSP, sps)
		}
		if n.Type != avc.NALSliceIDR && n.Type != avc.NALSlice {
			lead = append(lead, raw...)
			continue
		}
		sh, err := avc.ParseSliceHeader(n.RBSP, n, sps, pps)
		if err != nil {
			t.Fatal(err)
		}
		if sh.FirstMbInSlice == 0 || len(aus) == 0 {
			aus = append(aus, au{poc: int(sh.PicOrderCntLsb), idr: n.Type == avc.NALSliceIDR})
		}
		aus[len(aus)-1].b = append(append(aus[len(aus)-1].b, lead...), raw...)
		lead = nil
	}
	gop := 0
	for i, a := range aus {
		if a.idr {
			gop = i
		}
		pts := base + 7200 + int64(gop+a.poc/2)*3600
		vpts = append(vpts, pts)
		ss = append(ss, muxSample{st: m.stream(vt), pts: pts, dts: base + int64(i)*3600, data: a.b, key: a.idr})
	}
	for i := 0; i < frames*3600/5760; i++ {
		pts := base + int64(i)*5760
		apts = append(apts, pts)
		ss = append(ss, muxSample{st: m.stream(at), pts: pts, dts: pts, data: append([]byte{0xFF, 0xF1, 0x50, 0x80, 0x02, 0x1F, 0xFC}, make([]byte, 9)...)})
	}
	m.write(ss)
	return m.take(), vpts, apts
}

func TestLogoWorker(t *testing.T) {
	src, _, apts := synthTS(t, 75)
	var out bytes.Buffer
	var stats []map[string]any
	err := runLogo(logoJob{Img: testLogoImg(t), Pos: "tr", Size: 20, Opacity: 100}, bytes.NewReader(src), &out, func(m map[string]any) { stats = append(stats, m) })
	if err != nil {
		t.Fatal(err)
	}
	var vids, auds []testPES
	for _, p := range splitPES(out.Bytes()) {
		switch p.pid {
		case 0x100:
			vids = append(vids, p)
		case 0x101:
			auds = append(auds, p)
		}
	}
	if len(vids) < 70 {
		t.Fatalf("video frames out = %d, want ~75", len(vids))
	}
	for i := 1; i < len(vids); i++ {
		if d := (vids[i].pts - vids[i-1].pts) & (1<<33 - 1); d != 3600 {
			t.Fatalf("picture %d: step %d, want 3600 (display order, wrap kept)", i, d)
		}
	}
	got := map[int64]bool{}
	for _, a := range auds {
		got[a.pts] = true
	}
	kept := 0
	for _, p := range apts {
		if got[p&(1<<33-1)] {
			kept++
		}
	}
	if kept < len(apts)-30 || len(auds) > len(apts) {
		t.Fatalf("sound frames kept %d of %d (out %d)", kept, len(apts), len(auds))
	}
	// the output decodes and carries the logo (white box, top right) over the grey picture
	var d avc.Decoder
	var au []byte
	for _, v := range vids {
		au = append(au, v.data...)
	}
	n, logoY, picY := 0, 0, 0
	check := func(ps []*avc.Picture) {
		for _, p := range ps {
			if n == 40 {
				logoY = int(p.Y[(240*4/100+10)*p.StrideY+320-320*3/100-10])
				picY = int(p.Y[200*p.StrideY+40])
			}
			n++
			p.Release()
		}
	}
	for _, nal := range avc.SplitAnnexB(au) {
		ps, _ := d.DecodeNAL(nal)
		check(ps)
	}
	check(d.Flush())
	if n < 70 {
		t.Fatalf("decoded %d pictures from the output", n)
	}
	if logoY < 220 || picY > 210 {
		t.Fatalf("logo luma %d (want ~235), picture luma %d", logoY, picY)
	}
}

// a picture above the height limit is made smaller (CPU) and still carries the logo
func TestLogoScalesTallPicture(t *testing.T) {
	src, _, _ := synthTS(t, 30)
	var out bytes.Buffer
	if err := runLogo(logoJob{Img: testLogoImg(t), Pos: "tr", Size: 20, Opacity: 100, MaxH: 120}, bytes.NewReader(src), &out, func(map[string]any) {}); err != nil {
		t.Fatal(err)
	}
	var au []byte
	for _, p := range splitPES(out.Bytes()) {
		if p.pid == 0x100 {
			au = append(au, p.data...)
		}
	}
	var d avc.Decoder
	n := 0
	check := func(ps []*avc.Picture) {
		for _, p := range ps {
			w, h := p.CropW, p.CropH
			if w <= 0 {
				w, h = p.Width, p.Height
			}
			if w != 160 || h != 120 {
				t.Fatalf("picture %dx%d, want 160x120", w, h)
			}
			if n == 20 {
				if l, g := int(p.Y[18*p.StrideY+147]), int(p.Y[100*p.StrideY+20]); l < 220 || g > 210 {
					t.Fatalf("logo luma %d (want ~235), picture luma %d", l, g)
				}
			}
			n++
			p.Release()
		}
	}
	for _, nal := range avc.SplitAnnexB(au) {
		ps, _ := d.DecodeNAL(nal)
		check(ps)
	}
	check(d.Flush())
	if n < 25 {
		t.Fatalf("decoded %d pictures from the output", n)
	}
}

// the scaler keeps a flat picture flat and a ramp a ramp
func TestLogoScaler(t *testing.T) {
	const sw, sh, dw, dh = 1920, 1080, 1024, 576
	p := &avc.Picture{Width: sw, Height: sh, StrideY: sw, StrideC: sw / 2, Y: make([]byte, sw*sh), Cb: make([]byte, sw*sh/4), Cr: make([]byte, sw*sh/4)}
	for y := 0; y < sh; y++ {
		for x := 0; x < sw; x++ {
			p.Y[y*sw+x] = byte(x * 255 / (sw - 1))
		}
	}
	for i := range p.Cb {
		p.Cb[i], p.Cr[i] = 90, 200
	}
	dst := make([]byte, dw*dh*3/2)
	newLogoScaler(sw, sh, dw, dh).scale(dst, p, 0, 0)
	for _, x := range []int{0, 100, 512, 900, 1023} {
		want := (x*sw/dw + sw/dw/2) * 255 / (sw - 1)
		if got := int(dst[300*dw+x]); got < want-3 || got > want+3 {
			t.Fatalf("luma at x=%d: %d, want ~%d", x, got, want)
		}
	}
	if dst[dw*dh+5] != 90 || dst[dw*dh+dw*dh/4+5] != 200 {
		t.Fatalf("chroma %d %d", dst[dw*dh+5], dst[dw*dh+dw*dh/4+5])
	}
}

// transcode without a logo, frame rate lowered (25 -> at most 12 fps), economy quality: no logo drawn, sound kept
func TestTranscodeNoLogoFPS(t *testing.T) {
	src, _, apts := synthTS(t, 75)
	var out bytes.Buffer
	if err := runLogo(logoJob{FPS: 12, Quality: "eco"}, bytes.NewReader(src), &out, func(map[string]any) {}); err != nil {
		t.Fatal(err)
	}
	var vids []testPES
	auds := 0
	for _, p := range splitPES(out.Bytes()) {
		switch p.pid {
		case 0x100:
			vids = append(vids, p)
		case 0x101:
			auds++
		}
	}
	if len(vids) < 33 || len(vids) > 38 {
		t.Fatalf("video frames out = %d, want ~36 of 75 (at most 12 fps)", len(vids))
	}
	for i := 1; i < len(vids); i++ {
		if d := (vids[i].pts - vids[i-1].pts) & (1<<33 - 1); d != 7200 && d != 10800 {
			t.Fatalf("picture %d: step %d, want 7200 or 10800", i, d)
		}
	}
	if auds < len(apts)-30 {
		t.Fatalf("sound frames out = %d of %d", auds, len(apts))
	}
	var d avc.Decoder
	var au []byte
	for _, v := range vids {
		au = append(au, v.data...)
	}
	n, spot := 0, 0
	for _, nal := range avc.SplitAnnexB(au) {
		ps, _ := d.DecodeNAL(nal)
		for _, p := range ps {
			if n == 10 {
				spot = int(p.Y[(240*4/100+10)*p.StrideY+320-320*3/100-10])
			}
			n++
			p.Release()
		}
	}
	if n < 30 || spot > 210 {
		t.Fatalf("decoded %d pictures, luma where a logo would be %d (want the grey picture)", n, spot)
	}
}

// a real channel (local check only: NP_LOGO_SAMPLE=/path/file.ts), speed and output checked with ffprobe when present
func TestLogoRealSample(t *testing.T) {
	p := os.Getenv("NP_LOGO_SAMPLE")
	if p == "" {
		t.Skip("NP_LOGO_SAMPLE not set")
	}
	src, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	img := testLogoImg(t)
	if f := os.Getenv("NP_LOGO_IMG"); f != "" {
		img, _ = os.ReadFile(f)
	}
	var out bytes.Buffer
	var fps []float64
	t0 := time.Now()
	err = runLogo(logoJob{Img: img, Pos: "tr", Size: 10, Opacity: 85}, bytes.NewReader(src), &out, func(m map[string]any) {
		if f, ok := m["fps"].(float64); ok {
			fps = append(fps, f)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Float64s(fps)
	t.Logf("in %d bytes -> out %d bytes in %s, fps samples %v", len(src), out.Len(), time.Since(t0), fps)
	if o := os.Getenv("NP_LOGO_OUT"); o != "" {
		os.WriteFile(o, out.Bytes(), 0o644)
		if _, err := exec.LookPath("ffprobe"); err == nil {
			b, _ := exec.Command("ffprobe", "-v", "error", "-show_entries", "stream=codec_name,width,height,r_frame_rate:format=duration", "-of", "compact", o).CombinedOutput()
			t.Logf("ffprobe: %s", b)
		}
	}
}

// the test binary plays the logo worker when the engine side starts it as a child
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == logoWorkerArg {
		logoWorkerMain()
		return
	}
	os.Exit(m.Run())
}

// engine side: the channel's TS goes through a real child process and comes back with the logo; the source keeps
// reaching the viewers until the first logo picture is back
func TestLogoPipe(t *testing.T) {
	setMu.Lock()
	set.LogoCPUStop = 101
	setMu.Unlock()
	img := testLogoImg(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write(img) }))
	defer srv.Close()
	h := &Hub{id: 990001, buf: make([]byte, 8<<20), notify: make(chan struct{}), seg: newSegmenter(), prober: newProber()}
	h.setOverlay(overlayCfg{URL: srv.URL + "/logo.png", Pos: "tr", Size: 20, Opacity: 100})
	defer func() {
		p := h.logo.Swap(nil)
		p.close()
	}()
	src, _, _ := synthTS(t, 75)
	deadline := time.Now().Add(10 * time.Second)
	for !func() bool { p := h.logo.Load(); p.mu.Lock(); defer p.mu.Unlock(); return p.on }() {
		if time.Now().After(deadline) {
			t.Fatalf("worker not started: %v", h.logo.Load().info())
		}
		time.Sleep(20 * time.Millisecond)
	}
	for i := 0; i < len(src); i += 188 * 7 {
		h.feed(src[i:min(i+188*7, len(src))])
	}
	deadline = time.Now().Add(30 * time.Second)
	for h.logo.Load().info()["state"] != "on" {
		if time.Now().After(deadline) {
			t.Fatalf("no logo picture back: %v", h.logo.Load().info())
		}
		time.Sleep(50 * time.Millisecond)
	}
	time.Sleep(time.Second)
	h.rmu.RLock()
	ring := append([]byte{}, h.buf[:h.w]...)
	h.rmu.RUnlock()
	var vids []testPES
	for _, p := range splitPES(ring) {
		if p.pid == 0x100 {
			vids = append(vids, p)
		}
	}
	last := -1
	for i, v := range vids {
		if hasIDR(v.data) {
			last = i
		}
	}
	if last < 0 {
		t.Fatal("no keyframe in the ring")
	}
	var d avc.Decoder
	logoY := -1
	for _, v := range vids[last:] {
		for _, nal := range avc.SplitAnnexB(v.data) {
			ps, _ := d.DecodeNAL(nal)
			for _, p := range ps {
				logoY = int(p.Y[(240*4/100+10)*p.StrideY+320-320*3/100-10])
				p.Release()
			}
		}
	}
	for _, p := range d.Flush() {
		logoY = int(p.Y[(240*4/100+10)*p.StrideY+320-320*3/100-10])
		p.Release()
	}
	if logoY < 220 {
		t.Fatalf("last picture of the ring has no logo (luma %d), info %v", logoY, h.logo.Load().info())
	}
	t.Logf("info %v", h.logo.Load().info())
}

// an image the worker cannot read: the logo goes off and the channel keeps playing as it comes
func TestLogoPipeFallsBack(t *testing.T) {
	setMu.Lock()
	set.LogoCPUStop = 101
	setMu.Unlock()
	img := testLogoImg(t)[:45] // the header reads, the picture does not
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/missing.png" {
			http.NotFound(w, r)
			return
		}
		w.Write(img)
	}))
	defer srv.Close()
	h := &Hub{id: 990002, buf: make([]byte, 8<<20), notify: make(chan struct{}), seg: newSegmenter(), prober: newProber()}
	h.setOverlay(overlayCfg{URL: srv.URL + "/missing.png"})
	deadline := time.Now().Add(10 * time.Second)
	for h.logo.Load().info()["state"] != "error" {
		if time.Now().After(deadline) {
			t.Fatalf("state %v", h.logo.Load().info())
		}
		time.Sleep(20 * time.Millisecond)
	}
	h.feed(make([]byte, 188))
	if h.w != 188 {
		t.Fatalf("logo unreachable: the source must still reach the viewers (ring %d)", h.w)
	}
	h.setOverlay(overlayCfg{URL: srv.URL + "/logo.png"})
	src, _, _ := synthTS(t, 30)
	deadline = time.Now().Add(20 * time.Second)
	for h.logo.Load().info()["state"] != "off" {
		if time.Now().After(deadline) {
			t.Fatalf("state %v", h.logo.Load().info())
		}
		h.feed(src[:188*50])
		time.Sleep(50 * time.Millisecond)
	}
	if m, _ := h.logo.Load().info()["message"].(string); !strings.Contains(m, "unreadable") {
		t.Fatalf("message %q", m)
	}
	w := h.w
	h.feed(src[:188*10])
	if h.w != w+188*10 {
		t.Fatal("logo off: the source must reach the viewers")
	}
	h.setOverlay(overlayCfg{})
	if h.logo.Load() != nil {
		t.Fatal("logo not removed")
	}
}

// the panel's overlay object reaches the channel config; anything else means no logo, never a refused config
func TestOverlayConfig(t *testing.T) {
	var c Content
	if err := json.Unmarshal([]byte(`{"id":1,"overlay":{"url":"https://x/l.png","pos":"bl","size":12,"opacity":70}}`), &c); err != nil || c.Overlay != (overlayCfg{URL: "https://x/l.png", Pos: "bl", Size: 12, Opacity: 70}) {
		t.Fatalf("%v %+v", err, c.Overlay)
	}
	for _, j := range []string{`{"id":1,"overlay":"{}"}`, `{"id":1,"overlay":null}`, `{"id":1}`} {
		c = Content{}
		if err := json.Unmarshal([]byte(j), &c); err != nil || c.ID != 1 || c.Overlay.URL != "" {
			t.Fatalf("%s: %v %+v", j, err, c)
		}
	}
}
