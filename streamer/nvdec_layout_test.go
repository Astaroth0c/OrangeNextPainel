//go:build npgpu && linux && (amd64 || arm64)

package main

import (
	"testing"
	"unsafe"
)

// the NVIDIA structures as the driver reads them (Video Codec SDK 12, 64-bit Linux)
func TestNVDECLayout(t *testing.T) {
	var pp cuvidParserParams
	var f cuvidFormat
	var ci cuvidCreateInfo
	var cp cuMemcpy2D
	for _, c := range []struct {
		name      string
		got, want uintptr
	}{
		{"parser params size", unsafe.Sizeof(pp), 136},
		{"parser user", unsafe.Offsetof(pp.user), 40},
		{"parser sequence callback", unsafe.Offsetof(pp.seq), 48},
		{"parser display callback", unsafe.Offsetof(pp.display), 64},
		{"parser ext info", unsafe.Offsetof(pp.ext), 128},
		{"packet size", unsafe.Sizeof(cuvidPacket{}), 32},
		{"format coded width", unsafe.Offsetof(f.codedW), 16},
		{"format display area", unsafe.Offsetof(f.left), 24},
		{"format chroma", unsafe.Offsetof(f.chroma), 40},
		{"format size", unsafe.Sizeof(f), 64},
		{"display info size", unsafe.Sizeof(cuvidDispInfo{}), 24},
		{"create codec", unsafe.Offsetof(ci.codec), 24},
		{"create display area", unsafe.Offsetof(ci.dLeft), 80},
		{"create output format", unsafe.Offsetof(ci.outFormat), 88},
		{"create target width", unsafe.Offsetof(ci.targetW), 96},
		{"create lock", unsafe.Offsetof(ci.lock), 120},
		{"create size", unsafe.Sizeof(ci), 176},
		{"memcpy dst host", unsafe.Offsetof(cp.dstHost), 80},
		{"memcpy size", unsafe.Sizeof(cp), 128},
	} {
		if c.got != c.want {
			t.Errorf("%s = %d, want %d", c.name, c.got, c.want)
		}
	}
}

// without the NVIDIA driver the GPU decoder is simply not offered
func TestNVDECAbsent(t *testing.T) {
	if d, ok := newNVDEC(); ok {
		d.close()
		t.Skip("an NVIDIA GPU is present")
	}
}
