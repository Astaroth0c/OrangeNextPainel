package main

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

func box(typ string, payload ...[]byte) []byte {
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

func tkhd(height int) []byte {
	p := make([]byte, 84)
	binary.BigEndian.PutUint32(p[76:], uint32(height*16/9)<<16)
	binary.BigEndian.PutUint32(p[80:], uint32(height)<<16)
	return box("tkhd", p)
}

func ebml(id []byte, payload ...[]byte) []byte {
	n := 0
	for _, p := range payload {
		n += len(p)
	}
	b := append([]byte{}, id...)
	b = append(b, 0x01, 0, 0, 0, 0, 0, 0, 0) // 8-byte size
	binary.BigEndian.PutUint32(b[len(id)+4:], uint32(n))
	for _, p := range payload {
		b = append(b, p...)
	}
	return b
}

func fakeMKV(doctype string, height int, extra int) []byte {
	hdr := ebml([]byte{0x1A, 0x45, 0xDF, 0xA3}, ebml([]byte{0x42, 0x82}, []byte(doctype)))
	ph := ebml([]byte{0xBA}, []byte{byte(height >> 8), byte(height)})
	tracks := ebml([]byte{0x16, 0x54, 0xAE, 0x6B}, ebml([]byte{0xAE}, ebml([]byte{0xD7}, []byte{1}), ebml([]byte{0xE0}, ph)))
	cluster := ebml([]byte{0x1F, 0x43, 0xB6, 0x75}, make([]byte, extra))
	return append(hdr, ebml([]byte{0x18, 0x53, 0x80, 0x67}, tracks, cluster)...)
}

func TestSniffContainers(t *testing.T) {
	dir := t.TempDir()
	mp4 := append(box("ftyp", []byte("isom\x00\x00\x02\x00isomiso2")), box("moov", box("mvhd", make([]byte, 100)), box("trak", tkhd(720)), box("trak", make([]byte, 0)))...)
	mp4 = append(mp4, box("mdat", make([]byte, 5000))...)
	mov := append(box("ftyp", []byte("qt  \x00\x00\x02\x00qt  ")), mp4[len(box("ftyp", []byte("isom\x00\x00\x02\x00isomiso2"))):]...)
	noMoov := append(box("ftyp", []byte("isom\x00\x00\x02\x00isom")), box("mdat", make([]byte, 3000))...)
	m4v := append(box("ftyp", []byte("M4V \x00\x00\x00\x01M4V ")), mp4[len(box("ftyp", []byte("isom\x00\x00\x02\x00isomiso2"))):]...)
	avi := append([]byte("RIFF\x00\x00\x00\x00AVI LIST"), make([]byte, 200)...)
	binary.LittleEndian.PutUint32(avi[4:], uint32(len(avi)-8))
	ts := make([]byte, 188*4)
	for i := 0; i < len(ts); i += 188 {
		ts[i] = 0x47
	}
	mkv := fakeMKV("matroska", 1080, 4000)
	cases := []struct {
		name, file string
		data       []byte
		want       mediaSniff
	}{
		{"mp4 named mkv", "a.mkv", mp4, mediaSniff{"mp4", "ok", 720, ""}},
		{"mp4 cut in its data", "b.mp4", mp4[:len(mp4)-1000], mediaSniff{"mp4", "incomplete", 720, ""}},
		{"mp4 without index", "c.mp4", noMoov, mediaSniff{"mp4", "incomplete", 0, ""}},
		{"quicktime", "d.mp4", mov, mediaSniff{"mov", "ok", 720, ""}},
		{"m4v", "e.mp4", m4v, mediaSniff{"m4v", "ok", 720, ""}},
		{"mkv named mp4", "f.mp4", mkv, mediaSniff{"mkv", "ok", 1080, ""}},
		{"mkv cut", "g.mkv", mkv[:len(mkv)-2000], mediaSniff{"mkv", "incomplete", 1080, ""}},
		{"webm", "h.mkv", fakeMKV("webm", 480, 100), mediaSniff{"webm", "ok", 480, ""}},
		{"avi", "i.avi", avi, mediaSniff{"avi", "ok", 0, ""}},
		{"avi cut", "j.avi", avi[:100], mediaSniff{"avi", "incomplete", 0, ""}},
		{"ts named mp4", "k.mp4", ts, mediaSniff{"ts", "ok", 0, ""}},
		{"error page", "l.mkv", []byte("<html><body>404 Not Found</body></html>"), mediaSniff{"", "unreadable", 0, ""}},
		{"zeros", "m.mkv", make([]byte, 4096), mediaSniff{"", "unreadable", 0, ""}},
	}
	for _, c := range cases {
		p := filepath.Join(dir, c.file)
		if err := os.WriteFile(p, c.data, 0o644); err != nil {
			t.Fatal(err)
		}
		if got := sniffFile(p); got != c.want {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}
