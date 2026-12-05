//go:build npgpu && linux && (amd64 || arm64)

package main

import (
	"runtime"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// NVDEC (beta, not yet run on a real card): the NVIDIA driver's H.264 parser and decoder (libnvcuvid) through purego,
// pictures copied back to memory as I420. Used only after the engine's test on that server gave the same pictures as
// the pure Go decoder (gpu.go). One decoder per worker process, every call from the worker's goroutine.

type cuvidParserParams struct {
	codec           int32
	maxSurfaces     uint32
	clockRate       uint32
	errThreshold    uint32
	maxDisplayDelay uint32
	flags           uint32
	reserved1       [4]uint32
	user            uintptr
	seq             uintptr
	decode          uintptr
	display         uintptr
	opPoint         uintptr
	sei             uintptr
	reserved2       [5]uintptr
	ext             uintptr
}

type cuvidPacket struct {
	flags   uint64
	size    uint64
	payload uintptr
	ts      int64
}

type cuvidFormat struct {
	codec                    int32
	rateNum, rateDen         uint32
	progressive, depthLuma   uint8
	depthChroma, minSurfaces uint8
	codedW, codedH           uint32
	left, top, right, bottom int32
	chroma                   int32
	bitrate                  uint32
	darX, darY               int32
	signal                   [4]uint8
	seqLen                   uint32
}

type cuvidDispInfo struct {
	index, progressive, tff, rff int32
	ts                           int64
}

type cuvidCreateInfo struct {
	width, height, surfaces uint64
	codec, chroma           int32
	flags, depth, intraOnly uint64
	maxW, maxH, reserved1   uint64
	dLeft, dTop             int16
	dRight, dBottom         int16
	outFormat, deint        int32
	targetW, targetH        uint64
	outSurfaces             uint64
	lock                    uintptr
	tLeft, tTop             int16
	tRight, tBottom         int16
	histogram               uint64
	reserved2               [4]uint64
}

type cuvidProc struct {
	progressive, second, tff, unpaired int32
	rest                               [496]byte
}

type cuMemcpy2D struct {
	srcX, srcY     uintptr
	srcType        uint32
	_              uint32
	srcHost        uintptr
	srcDev         uint64
	srcArray       uintptr
	srcPitch       uintptr
	dstX, dstY     uintptr
	dstType        uint32
	_              uint32
	dstHost        uintptr
	dstDev         uint64
	dstArray       uintptr
	dstPitch       uintptr
	width, heightB uintptr
}

var nv struct {
	once                      sync.Once
	ok                        bool
	seqCB, decCB, dispCB      uintptr
	cuInit                    func(uint32) int32
	cuDeviceGet               func(*int32, int32) int32
	cuCtxCreate               func(*uintptr, uint32, int32) int32
	cuCtxDestroy, cuCtxPush   func(uintptr) int32
	cuCtxPop                  func(*uintptr) int32
	cuMemcpy2D                func(*cuMemcpy2D) int32
	createParser              func(*uintptr, *cuvidParserParams) int32
	parse                     func(uintptr, *cuvidPacket) int32
	destroyParser, destroyDec func(uintptr) int32
	createDecoder             func(*uintptr, *cuvidCreateInfo) int32
	decodePicture             func(uintptr, uintptr) int32
	mapFrame                  func(uintptr, int32, *uint64, *uint32, *cuvidProc) int32
	unmapFrame                func(uintptr, uint64) int32
}

var nvCur *nvdec // the decoder parsing now (callbacks run inside parse, on its thread)

func nvLoad() bool {
	nv.once.Do(func() {
		cu, err := purego.Dlopen("libcuda.so.1", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		cv, err := purego.Dlopen("libnvcuvid.so.1", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		ok := true
		reg := func(fn any, lib uintptr, name string) {
			if _, err := purego.Dlsym(lib, name); err != nil {
				ok = false
				return
			}
			purego.RegisterLibFunc(fn, lib, name)
		}
		reg(&nv.cuInit, cu, "cuInit")
		reg(&nv.cuDeviceGet, cu, "cuDeviceGet")
		reg(&nv.cuCtxCreate, cu, "cuCtxCreate_v2")
		reg(&nv.cuCtxDestroy, cu, "cuCtxDestroy_v2")
		reg(&nv.cuCtxPush, cu, "cuCtxPushCurrent_v2")
		reg(&nv.cuCtxPop, cu, "cuCtxPopCurrent_v2")
		reg(&nv.cuMemcpy2D, cu, "cuMemcpy2D_v2")
		reg(&nv.createParser, cv, "cuvidCreateVideoParser")
		reg(&nv.parse, cv, "cuvidParseVideoData")
		reg(&nv.destroyParser, cv, "cuvidDestroyVideoParser")
		reg(&nv.createDecoder, cv, "cuvidCreateDecoder")
		reg(&nv.destroyDec, cv, "cuvidDestroyDecoder")
		reg(&nv.decodePicture, cv, "cuvidDecodePicture")
		reg(&nv.mapFrame, cv, "cuvidMapVideoFrame64")
		reg(&nv.unmapFrame, cv, "cuvidUnmapVideoFrame64")
		if !ok || nv.cuInit(0) != 0 {
			return
		}
		nv.seqCB = purego.NewCallback(func(_, f uintptr) uintptr { return nvCur.sequence((*cuvidFormat)(cptr(f))) })
		nv.decCB = purego.NewCallback(func(_, p uintptr) uintptr { return nvCur.picture(p) })
		nv.dispCB = purego.NewCallback(func(_, p uintptr) uintptr { return nvCur.display(p) })
		nv.ok = true
	})
	return nv.ok
}

// cptr: a C pointer handed to a callback
func cptr(p uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&p)) }

type nvdec struct {
	ctx, parser, dec uintptr
	w, h, surfH      int
	codedW, codedH   uint32
	out              []*frame
	pool             [][]byte
	nv12             []byte
	bad              bool
}

func newNVDEC() (frameDecoder, bool) {
	if !nvLoad() {
		return nil, false
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	var dev int32
	d := &nvdec{}
	if nv.cuDeviceGet(&dev, 0) != 0 || nv.cuCtxCreate(&d.ctx, 0, dev) != 0 {
		return nil, false
	}
	pp := &cuvidParserParams{codec: 4, maxSurfaces: 1, clockRate: 90000, maxDisplayDelay: 1, seq: nv.seqCB, decode: nv.decCB, display: nv.dispCB}
	st := nv.createParser(&d.parser, pp)
	var old uintptr
	nv.cuCtxPop(&old)
	if st != 0 {
		nv.cuCtxDestroy(d.ctx)
		return nil, false
	}
	return d, true
}

func (d *nvdec) name() string { return "nvdec" }

func (d *nvdec) run(pkt *cuvidPacket) ([]*frame, int) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if nv.cuCtxPush(d.ctx) != 0 {
		return nil, 1
	}
	nvCur, d.out, d.bad = d, nil, false
	st := nv.parse(d.parser, pkt)
	var old uintptr
	nv.cuCtxPop(&old)
	errs := 0
	if st != 0 || d.bad {
		errs = 1
	}
	return d.out, errs
}

func (d *nvdec) decode(au []byte) ([]*frame, int) {
	if len(au) == 0 {
		return nil, 0
	}
	out, errs := d.run(&cuvidPacket{size: uint64(len(au)), payload: uintptr(unsafe.Pointer(&au[0]))})
	runtime.KeepAlive(au)
	return out, errs
}

func (d *nvdec) flush() []*frame {
	out, _ := d.run(&cuvidPacket{flags: 1}) // end of stream: the pictures still held
	return out
}

func (d *nvdec) close() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	nv.cuCtxPush(d.ctx)
	if d.parser != 0 {
		nv.destroyParser(d.parser)
	}
	if d.dec != 0 {
		nv.destroyDec(d.dec)
	}
	var old uintptr
	nv.cuCtxPop(&old)
	nv.cuCtxDestroy(d.ctx)
	d.parser, d.dec = 0, 0
}

// sequence: a new picture format; the decoder is made for it (8-bit 4:2:0 H.264 only)
func (d *nvdec) sequence(f *cuvidFormat) uintptr {
	if f.codec != 4 || f.chroma != 1 || f.depthLuma != 0 {
		d.bad = true
		return 0
	}
	surfaces := uint64(max(int(f.minSurfaces), 1) + 4)
	if d.dec != 0 && f.codedW == d.codedW && f.codedH == d.codedH {
		return uintptr(surfaces)
	}
	if d.dec != 0 {
		nv.destroyDec(d.dec)
		d.dec = 0
	}
	w, h := int(f.right-f.left)&^1, int(f.bottom-f.top)&^1
	deint := int32(2) // adaptive: an interlaced channel comes out as whole pictures
	if f.progressive != 0 {
		deint = 0
	}
	ci := &cuvidCreateInfo{width: uint64(f.codedW), height: uint64(f.codedH), surfaces: surfaces, codec: 4, chroma: 1, flags: 4,
		maxW: uint64(f.codedW), maxH: uint64(f.codedH), dLeft: int16(f.left), dTop: int16(f.top), dRight: int16(f.right), dBottom: int16(f.bottom),
		deint: deint, targetW: uint64(w), targetH: uint64(h), outSurfaces: 2}
	if nv.createDecoder(&d.dec, ci) != 0 {
		d.dec, d.bad = 0, true
		return 0
	}
	d.w, d.h, d.surfH, d.codedW, d.codedH = w, h, h, f.codedW, f.codedH
	return uintptr(surfaces)
}

func (d *nvdec) picture(p uintptr) uintptr {
	if d.dec == 0 || nv.decodePicture(d.dec, p) != 0 {
		d.bad = true
		return 0
	}
	return 1
}

// display: the next picture in display order, copied back as I420
func (d *nvdec) display(p uintptr) uintptr {
	if p == 0 || d.dec == 0 {
		return 1
	}
	info := (*cuvidDispInfo)(cptr(p))
	pp := &cuvidProc{progressive: info.progressive, tff: info.tff}
	var dev uint64
	var pitch uint32
	if nv.mapFrame(d.dec, info.index, &dev, &pitch, pp) != 0 {
		d.bad = true
		return 0
	}
	w, h := d.w, d.h
	if cap(d.nv12) < w*h*3/2 {
		d.nv12 = make([]byte, w*h*3/2)
	}
	nv12 := d.nv12[:w*h*3/2]
	cp := &cuMemcpy2D{srcType: 2, srcDev: dev, srcPitch: uintptr(pitch), dstType: 1, dstHost: uintptr(unsafe.Pointer(&nv12[0])),
		dstPitch: uintptr(w), width: uintptr(w), heightB: uintptr(h)}
	ok := nv.cuMemcpy2D(cp) == 0
	cp.srcDev, cp.dstHost, cp.heightB = dev+uint64(pitch)*uint64((d.surfH+1)&^1), uintptr(unsafe.Pointer(&nv12[w*h])), uintptr(h/2)
	ok = ok && nv.cuMemcpy2D(cp) == 0
	runtime.KeepAlive(nv12)
	nv.unmapFrame(d.dec, dev)
	if !ok {
		d.bad = true
		return 0
	}
	var buf []byte
	if n := len(d.pool); n > 0 {
		buf, d.pool = d.pool[n-1], d.pool[:n-1]
	}
	if cap(buf) < w*h*3/2 {
		buf = make([]byte, w*h*3/2)
	}
	buf = buf[:w*h*3/2]
	copy(buf, nv12[:w*h])
	cb, cr, uv := buf[w*h:w*h+w*h/4], buf[w*h+w*h/4:], nv12[w*h:]
	for i := range cb {
		cb[i], cr[i] = uv[2*i], uv[2*i+1]
	}
	d.out = append(d.out, &frame{Y: buf[:w*h], Cb: cb, Cr: cr, StrideY: w, StrideC: w / 2, W: w, H: h, chroma: 1, depth: 8,
		free: func() { d.pool = append(d.pool, buf) }})
	return 1
}
