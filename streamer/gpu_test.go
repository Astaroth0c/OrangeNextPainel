package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	go264 "github.com/oops1/go.264"
)

// no GPU here: nothing offered, and the probe's own check passes a good encoder (the CPU one stands in for it)
func TestGPUProbe(t *testing.T) {
	if g := probeGPU(); g.Enc != "" || g.NVDEC {
		t.Fatalf("probe without a GPU = %+v", g)
	}
	src := probeClip(320, 240, 30)
	enc, err := go264.NewEncoder(go264.EncoderConfig{Width: 320, Height: 240, FPSNum: 25, FPSDen: 1, GOPSize: 25, QP: 24, ForceSoftware: true})
	if err != nil {
		t.Fatal(err)
	}
	var stream []byte
	for _, f := range src {
		b, _ := enc.Encode(f)
		stream = append(stream, b...)
	}
	b, _ := enc.Flush()
	stream = append(stream, b...)
	if n, db := comparePics(decodeAll(&cpuDecoder{}, [][]byte{stream}), src, 320, 240); n != 30 || db < 35 {
		t.Fatalf("check of a good encoder: %d pictures, %.1f dB", n, db)
	}
	if n, db := comparePics(decodeAll(&cpuDecoder{}, [][]byte{stream}), probeClip(320, 240, 30)[5:], 320, 240); db > 25 {
		t.Fatalf("pictures out of step must fail the check: %d at %.1f dB", n, db)
	}
}

// a channel set to use the GPU on a server without one: the worker uses the CPU and says so
func TestTranscodeGPUFallsBackToCPU(t *testing.T) {
	src, _, _ := synthTS(t, 30)
	var out bytes.Buffer
	if err := runLogo(logoJob{HWEnc: true, HWDec: true}, bytes.NewReader(src), &out, func(map[string]any) {}); err != nil {
		t.Fatal(err)
	}
	if out.Len() == 0 {
		t.Fatal("no output")
	}
	if enc, dec := gpuFor("auto"); enc || dec {
		t.Fatal("no GPU state here")
	}
}

// a library logo comes from the panel by its SHA-256, checked
func TestLogoLib(t *testing.T) {
	img := testLogoImg(t)
	good := fmt.Sprintf("%x", sha256.Sum256(img))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/logo_lib/"+good || r.URL.Path == "/api/logo_lib/"+fmt.Sprintf("%064d", 7) {
			w.Write(img)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	u := srv.URL
	panelBase.Store(&u)
	defer panelBase.Store(nil)
	if b, err := logoLib(context.Background(), good); err != nil || !bytes.Equal(b, img) {
		t.Fatalf("library logo: %v", err)
	}
	if _, err := logoLib(context.Background(), fmt.Sprintf("%064d", 7)); err == nil {
		t.Fatal("a logo whose SHA-256 differs must be refused")
	}
	if _, err := logoLib(context.Background(), "../etc"); err == nil {
		t.Fatal("bad reference accepted")
	}
}
