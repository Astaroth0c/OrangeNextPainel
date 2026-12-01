package main

import (
	"bytes"
	"math/rand"
	"testing"
)

func (m *tsMuxer) oldPes(st *tsStream, pts, dts int64, data []byte, key bool) {
	hlen := 5
	flags := byte(0x80)
	if dts != pts {
		hlen, flags = 10, 0xC0
	}
	h := make([]byte, 9+hlen)
	h[2], h[3] = 1, st.sid
	if n := 3 + hlen + len(data); n <= 0xFFFF && st.tr.kind != "vide" {
		h[4], h[5] = byte(n>>8), byte(n)
	}
	h[6], h[7], h[8] = 0x84, flags, byte(hlen)
	if hlen == 10 {
		putTS(h[9:], 3, pts)
		putTS(h[14:], 1, dts)
	} else {
		putTS(h[9:], 2, pts)
	}
	payload := append(h, data...)
	first := true
	for len(payload) > 0 {
		var af []byte
		if first && (st.pid == m.pcrPID || key) {
			fl := byte(0)
			if key {
				fl |= 0x40
			}
			af = []byte{0, fl}
			if st.pid == m.pcrPID {
				af[1] |= 0x10
				b := (dts - pcrDelay) & 0x1FFFFFFFF
				af = append(af, byte(b>>25), byte(b>>17), byte(b>>9), byte(b>>1), byte(b&1)<<7|0x7E, 0)
			}
		}
		room := 184 - len(af)
		n := min(room, len(payload))
		if n < room {
			if af == nil {
				af = []byte{0}
				if room-n == 1 {
					af = []byte{0}
				} else {
					af = []byte{0, 0}
				}
			}
			for len(af)+n < 184 {
				af = append(af, 0xFF)
			}
		}
		p := make([]byte, 4, 188)
		p[0] = 0x47
		p[1] = byte(st.pid >> 8)
		if first {
			p[1] |= 0x40
		}
		p[2] = byte(st.pid)
		afc := byte(0x10)
		if af != nil {
			afc = 0x30
			af[0] = byte(len(af) - 1)
		}
		p[3] = afc | st.cc&15
		st.cc++
		p = append(p, af...)
		p = append(p, payload[:n]...)
		m.out = append(m.out, p...)
		payload = payload[n:]
		first = false
	}
}

func TestPesSameAsBefore(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	for i := 0; i < 3000; i++ {
		kind := "vide"
		if i%3 == 0 {
			kind = "soun"
		}
		data := make([]byte, r.Intn(5000))
		r.Read(data)
		pts := r.Int63n(1 << 33)
		dts := pts
		if i%2 == 0 {
			dts -= r.Int63n(9000)
		}
		key := i%5 == 0
		mk := func() (*tsMuxer, *tsStream) {
			st := &tsStream{pid: 0x100, sid: 0xE0, tr: &mp4Track{kind: kind}, cc: byte(i)}
			m := &tsMuxer{pcrPID: 0x100}
			if i%4 == 0 {
				m.pcrPID = 0x101
			}
			return m, st
		}
		a, sa := mk()
		b, sb := mk()
		a.oldPes(sa, pts, dts, data, key)
		b.pes(sb, pts, dts, data, key)
		if !bytes.Equal(a.out, b.out) || sa.cc != sb.cc {
			t.Fatalf("case %d differs (len %d vs %d)", i, len(a.out), len(b.out))
		}
	}
}
