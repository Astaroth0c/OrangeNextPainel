package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	go264 "github.com/oops1/go.264"
)

// GPU for the transcode (beta): NVIDIA NVENC / Intel Quick Sync (VA-API) encoders come with go.264, the NVDEC decoder
// with nvdec_linux.go, all called from Go (no ffmpeg, no cgo) in nexstream-gpu, a build of this engine that may load
// the GPU driver libraries (the engine itself stays static). On a server with a GPU device the engine asks
// nexstream-gpu once to test each one for real; only what passed is used, the CPU otherwise.

const gpuProbeArg = "-np-gpu-probe"

type gpuInfo struct {
	Devices []string `json:"devices,omitempty"` // nvidia | dri
	Enc     string   `json:"enc,omitempty"`     // nvenc | vaapi: a tested GPU encoder
	NVDEC   bool     `json:"nvdec,omitempty"`   // tested GPU decoder
	Err     string   `json:"error,omitempty"`
}

var gpuState atomic.Pointer[gpuInfo]

func gpuDevices() []string {
	var d []string
	if _, err := os.Stat("/dev/nvidia0"); err == nil {
		d = append(d, "nvidia")
	}
	if m, _ := filepath.Glob("/dev/dri/renderD*"); len(m) > 0 {
		d = append(d, "dri")
	}
	return d
}

func gpuBin() string {
	self, err := os.Executable()
	if err != nil {
		return ""
	}
	return filepath.Join(filepath.Dir(self), "nexstream-gpu")
}

// gpuInit: at start, only on a server with a GPU device; tried again every 30 min while nothing passed (the GPU
// transcoder or the driver installed later)
func gpuInit() {
	for {
		g := gpuTest()
		if g == nil {
			return
		}
		gpuState.Store(g)
		if g.Enc != "" || g.NVDEC {
			return
		}
		time.Sleep(30 * time.Minute)
	}
}

func gpuTest() (g *gpuInfo) {
	dev := gpuDevices()
	if len(dev) == 0 {
		return nil
	}
	g = &gpuInfo{Devices: dev}
	bin := gpuBin()
	if _, err := os.Stat(bin); err != nil {
		g.Err = "a GPU is present but the GPU transcoder (nexstream-gpu) is not installed on this server"
		return g
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, gpuProbeArg).Output()
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	var r gpuInfo
	if err != nil || json.Unmarshal([]byte(lines[len(lines)-1]), &r) != nil {
		g.Err = fmt.Sprintf("GPU test did not finish (%v)", shortErr(err))
		return g
	}
	r.Devices = dev
	return &r
}

// gpuFor: what a channel's transcode may use on this server
func gpuFor(hw string) (enc, dec bool) {
	g := gpuState.Load()
	if hw == "cpu" || g == nil {
		return false, false
	}
	return g.Enc != "", g.NVDEC
}

func gpuProbeMain() {
	json.NewEncoder(os.Stdout).Encode(probeGPU())
}

func probeGPU() gpuInfo {
	const w, h = 320, 240
	var g gpuInfo
	src := probeClip(w, h, 30)
	if enc, err := go264.NewEncoder(go264.EncoderConfig{Width: w, Height: h, FPSNum: 25, FPSDen: 1, GOPSize: 25, BitrateKbps: 1500}); err == nil {
		if b := enc.Backend(); b != "cpu" {
			var stream []byte
			for _, f := range src {
				out, err := enc.Encode(f)
				if err != nil {
					stream = nil
					break
				}
				stream = append(stream, out...)
			}
			if tail, err := enc.Flush(); err == nil {
				stream = append(stream, tail...)
			}
			pics := decodeAll(&cpuDecoder{}, [][]byte{stream})
			if n, db := comparePics(pics, src, w, h); n >= 25 && db > 28 {
				g.Enc = b
			} else {
				g.Err = fmt.Sprintf("%s encoder gave %d pictures at %.1f dB", b, n, db)
			}
		}
		enc.Close()
	}
	if d, ok := newNVDEC(); ok {
		g.NVDEC = probeNVDEC(d, src, w, h)
	}
	return g
}

// probeNVDEC: our own stream (with B-frames) must come out of the GPU as the same pictures as from our decoder
func probeNVDEC(d frameDecoder, src [][]byte, w, h int) bool {
	defer d.close()
	enc, err := go264.NewEncoder(go264.EncoderConfig{Width: w, Height: h, FPSNum: 25, FPSDen: 1, GOPSize: 25, QP: 24, BFrames: 2, ForceSoftware: true})
	if err != nil {
		return false
	}
	var aus [][]byte
	for _, f := range src {
		if b, err := enc.Encode(f); err == nil && len(b) > 0 {
			aus = append(aus, b)
		}
	}
	if b, err := enc.Flush(); err == nil && len(b) > 0 {
		aus = append(aus, b)
	}
	enc.Close()
	gpu := decodeAll(d, aus)
	ref := decodeAll(&cpuDecoder{}, aus)
	refY := make([][]byte, len(ref))
	for i, p := range ref {
		refY[i] = p.Y
	}
	n, db := comparePics(gpu, refY, w, h)
	return n == len(ref) && n >= 25 && db >= 45
}

func decodeAll(d frameDecoder, aus [][]byte) []*frame {
	var out []*frame
	for _, au := range aus {
		pics, _ := d.decode(au)
		out = append(out, copyPics(pics)...)
	}
	return append(out, copyPics(d.flush())...)
}

// copyPics: the visible luma of each picture, kept after the decoder reuses its memory
func copyPics(ps []*frame) []*frame {
	out := make([]*frame, 0, len(ps))
	for _, p := range ps {
		y := make([]byte, 0, p.W*p.H)
		for j := 0; j < p.H; j++ {
			o := (p.Y0+j)*p.StrideY + p.X0
			y = append(y, p.Y[o:o+p.W]...)
		}
		out = append(out, &frame{Y: y, W: p.W, H: p.H, StrideY: p.W})
		p.release()
	}
	return out
}

// comparePics: how many pictures of the expected size, and their mean luma PSNR against the reference pictures
func comparePics(pics []*frame, ref [][]byte, w, h int) (int, float64) {
	n, sum := 0, 0.0
	for i, p := range pics {
		if i >= len(ref) || p.W != w || p.H != h {
			break
		}
		var se float64
		for k := 0; k < w*h; k++ {
			d := float64(p.Y[k]) - float64(ref[i][k])
			se += d * d
		}
		if se == 0 {
			sum += 99
		} else {
			sum += 10 * math.Log10(255*255/(se/float64(w*h)))
		}
		n++
	}
	if n == 0 {
		return 0, 0
	}
	return n, sum / float64(n)
}

// probeClip: smooth moving pictures (I420) any encoder keeps well
func probeClip(w, h, n int) [][]byte {
	out := make([][]byte, n)
	for i := range out {
		f := make([]byte, w*h*3/2)
		bx, by := 20+4*i, 40+2*i
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				v := 40 + (x+y+3*i)%160
				if x >= bx && x < bx+48 && y >= by && y < by+48 {
					v = 220
				}
				f[y*w+x] = byte(v)
			}
		}
		cb, cr := f[w*h:w*h+w*h/4], f[w*h+w*h/4:]
		for y := 0; y < h/2; y++ {
			for x := 0; x < w/2; x++ {
				cb[y*w/2+x], cr[y*w/2+x] = byte(96+x/3), byte(160-y/3)
			}
		}
		out[i] = f
	}
	return out
}
