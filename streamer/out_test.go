package main

import (
	"encoding/binary"
	"io"
	"net"
	"os"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// synthetic live TS: PAT/PMT + one video PID, a keyframe (RAI + PTS) every second, each packet numbered
type tsGen struct {
	n, pts int64
	cc     int
}

func (g *tsGen) pkt(pid int, pusi, rai bool, pts int64) []byte {
	p := make([]byte, 188)
	p[0], p[1], p[2] = 0x47, byte(pid>>8)&0x1f, byte(pid)
	if pusi {
		p[1] |= 0x40
	}
	i := 4
	if rai {
		p[3], p[4], p[5], i = 0x30|byte(g.cc&15), 1, 0x40, 6
	} else {
		p[3] = 0x10 | byte(g.cc&15)
	}
	g.cc++
	if pid == 0 {
		copy(p[4:], []byte{0, 0, 0xB0, 13, 0, 1, 0xC1, 0, 0, 0, 1, 0xF0, 0, 0, 0, 0, 0})
		return p
	}
	if pts >= 0 {
		copy(p[i:], []byte{0, 0, 1, 0xE0, 0, 0, 0x80, 0x80, 5,
			byte(0x21 | (pts>>29)&0x0E), byte(pts >> 22), byte((pts>>14)&0xFE | 1), byte(pts >> 7), byte((pts<<1)&0xFE | 1)})
		i += 14
	}
	if pid == 0x100 {
		binary.BigEndian.PutUint64(p[180:], uint64(g.n)) // running packet number, checked by the viewers
		g.n++
	}
	return p
}

// next returns about one second of stream at rate bytes/s
func (g *tsGen) second(rate int) []byte {
	var b []byte
	b = append(b, g.pkt(0, true, false, -1)...)
	b = append(b, g.pkt(0x1000, true, false, -1)...)
	b = append(b, g.pkt(0x100, true, true, g.pts)...)
	for len(b) < rate {
		b = append(b, g.pkt(0x100, false, false, -1)...)
	}
	g.pts += 90000
	return b
}

// pktNums checks a TS chunk: aligned packets, video packet numbers following each other (returns breaks)
func pktNums(b []byte, last *int64) (breaks int, bad bool) {
	if len(b)%188 != 0 {
		return 0, true
	}
	for i := 0; i < len(b); i += 188 {
		p := b[i : i+188]
		if p[0] != 0x47 {
			return breaks, true
		}
		if pid := int(p[1]&0x1f)<<8 | int(p[2]); pid != 0x100 {
			continue
		}
		n := int64(binary.BigEndian.Uint64(p[180:]))
		if *last >= 0 && n != *last+1 {
			breaks++
		}
		*last = n
	}
	return breaks, false
}

func TestOutWriterDropsStuckViewer(t *testing.T) {
	old := liveIdle
	liveIdle = 2 * time.Second
	defer func() { liveIdle = old }()
	done := make(chan time.Duration, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		o := out(w, liveIdle, nil)
		b := make([]byte, 64<<10)
		for {
			if _, err := o.Write(b); err != nil {
				done <- time.Since(start)
				return
			}
		}
	}))
	defer srv.Close()
	c, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.Write([]byte("GET / HTTP/1.1\r\nHost: x\r\n\r\n")) // never reads
	select {
	case d := <-done:
		t.Logf("stuck viewer dropped after %v", d.Round(100*time.Millisecond))
	case <-time.After(20 * time.Second):
		t.Fatal("stuck viewer still connected after 20 s")
	}
}

func TestOutWriterKeepsSlowViewer(t *testing.T) {
	old := liveIdle
	liveIdle = 4 * time.Second
	defer func() { liveIdle = old }()
	var sent atomic.Int64
	fail := make(chan error, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := out(w, liveIdle, nil)
		b := make([]byte, 16<<10)
		for sent.Load() < 6<<20 {
			n, err := o.Write(b)
			sent.Add(int64(n))
			if err != nil {
				fail <- err
				return
			}
		}
	}))
	defer srv.Close()
	resp, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	// a slow phone: 600 KB/s for ~10 s, more than twice the limit in total but always moving
	buf := make([]byte, 60<<10)
	var got int64
	for got < 6<<20 {
		n, err := io.ReadFull(resp.Body, buf)
		got += int64(n)
		if err != nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	select {
	case err := <-fail:
		t.Fatalf("slow but moving viewer was dropped: %v (got %d)", err, got)
	default:
	}
	if got < 6<<20 {
		t.Fatalf("got %d bytes", got)
	}
}

func TestOutWriterSendfile(t *testing.T) {
	f, err := osCreateTemp(t, 3<<20)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		st, _ := f.Stat()
		f.Seek(0, 0)
		http.ServeContent(out(w, vodIdle, nil), r, "a.mp4", st.ModTime(), f)
	}))
	defer srv.Close()
	req, _ := http.NewRequest("GET", srv.URL, nil)
	req.Header.Set("Range", "bytes=1000-2097151")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 206 || len(b) != 2097152-1000 || b[0] != byte(1000%251) || b[len(b)-1] != byte(2097151%251) {
		t.Fatalf("range: %d len %d", resp.StatusCode, len(b))
	}
}

// segments handed to HLS viewers keep their content while newer segments reuse the memory of old ones
func TestSegmentReuseKeepsContent(t *testing.T) {
	s := newSegmenter()
	g := &tsGen{}
	var mu sync.Mutex
	var base int64
	stop := make(chan struct{})
	var wg sync.WaitGroup
	var bad, checked atomic.Int64
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				s.mu.Lock()
				var seqs []int64
				for _, x := range s.segs {
					seqs = append(seqs, x.seq)
				}
				s.mu.Unlock()
				for _, q := range seqs {
					sb := s.get(q)
					if sb == nil {
						continue
					}
					cp := append([]byte(nil), sb.b...)
					time.Sleep(time.Millisecond) // a slow send while the source goes on
					if string(cp) != string(sb.b) {
						bad.Add(1)
					}
					last := int64(-1)
					if br, b := pktNums(sb.b, &last); br > 0 || b {
						bad.Add(1)
					}
					checked.Add(1)
					sb.unref()
				}
			}
		}()
	}
	old := set.HLSSegment
	setMu.Lock()
	set.HLSSegment = 1
	setMu.Unlock()
	defer func() { setMu.Lock(); set.HLSSegment = old; setMu.Unlock() }()
	for i := 0; i < 300; i++ {
		b := g.second(200 << 10)
		mu.Lock()
		s.feed(b, base)
		base += int64(len(b))
		mu.Unlock()
	}
	close(stop)
	wg.Wait()
	if bad.Load() > 0 || checked.Load() == 0 {
		t.Fatalf("segments checked %d, damaged %d", checked.Load(), bad.Load())
	}
	t.Logf("segments checked %d, damaged 0, segment buffers reused %d", checked.Load(), segReused.Load())
}

func osCreateTemp(t *testing.T, n int) (*os.File, error) {
	f, err := os.CreateTemp(t.TempDir(), "vod")
	if err != nil {
		return nil, err
	}
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i % 251)
	}
	_, err = f.Write(b)
	return f, err
}
