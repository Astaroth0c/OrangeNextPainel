package main

import "github.com/gen2brain/h264/avc"

// frame: one decoded picture (I420) and its visible part, from the CPU decoder or the GPU one
type frame struct {
	Y, Cb, Cr        []byte
	StrideY, StrideC int
	X0, Y0, W, H     int
	chroma, depth    int
	free             func()
}

func (f *frame) release() {
	if f.free != nil {
		f.free()
	}
}

// frameDecoder: an access unit in, its pictures out in display order (and how many parts it could not read)
type frameDecoder interface {
	decode(au []byte) ([]*frame, int)
	flush() []*frame
	name() string
	close()
}

// newFrameDecoder: the GPU decoder when this server's engine tested it, else the pure Go one
func newFrameDecoder(gpu bool) frameDecoder {
	if gpu {
		if d, ok := newNVDEC(); ok {
			return d
		}
	}
	return &cpuDecoder{}
}

type cpuDecoder struct{ d avc.Decoder }

func (c *cpuDecoder) decode(au []byte) ([]*frame, int) {
	var out []*frame
	errs := 0
	for _, nal := range avc.SplitAnnexB(au) {
		pics, err := c.d.DecodeNAL(nal)
		for _, p := range pics {
			out = append(out, avcFrame(p))
		}
		if err != nil {
			errs++
		}
	}
	return out, errs
}

func (c *cpuDecoder) flush() []*frame {
	var out []*frame
	for _, p := range c.d.Flush() {
		out = append(out, avcFrame(p))
	}
	return out
}

func (c *cpuDecoder) name() string { return "cpu" }
func (c *cpuDecoder) close()       {}

func avcFrame(p *avc.Picture) *frame {
	x0, y0, w, h := p.CropX, p.CropY, p.CropW, p.CropH
	if w <= 0 || h <= 0 {
		x0, y0, w, h = 0, 0, p.Width, p.Height
	}
	return &frame{Y: p.Y, Cb: p.Cb, Cr: p.Cr, StrideY: p.StrideY, StrideC: p.StrideC, X0: x0 &^ 1, Y0: y0 &^ 1, W: w &^ 1, H: h &^ 1,
		chroma: int(p.ChromaFormat), depth: int(p.BitDepth), free: p.Release}
}

// hwKbps: the GPU encoder's bitrate for a picture height and the channel's quality
func hwKbps(h int, quality string) int {
	kb := 5500
	switch {
	case h <= 360:
		kb = 900
	case h <= 480:
		kb = 1400
	case h <= 576:
		kb = 1800
	case h <= 720:
		kb = 3000
	}
	switch quality {
	case "eco":
		kb = kb * 2 / 3
	case "high":
		kb = kb * 3 / 2
	}
	return kb
}
