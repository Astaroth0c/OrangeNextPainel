package main

import (
	"io"
	"net/http"
	"sync"
	"time"
)

// Viewer output: every write must make progress within its idle limit (like nginx send_timeout), never a cap on the
// whole transfer (2 h movie, 24/7 TS). A player that stopped reading is dropped and its goroutine and socket freed.
var (
	liveIdle = 30 * time.Second // live TS / HLS / DASH segments, relays, catch-up, status videos
	vodIdle  = 20 * time.Minute // movies and episodes: a paused player keeps its connection (XC_VM nginx send_timeout 20m)
	apiIdle  = 60 * time.Second // playlists, API, panel pages
)

const writeChunk = 256 << 10

type outWriter struct {
	http.ResponseWriter
	rc    *http.ResponseController
	idle  time.Duration
	kill  <-chan struct{}
	count bool
	at    time.Time
	code  int // first status sent (0 = 200 by default), read by the security counters
}

func (o *outWriter) WriteHeader(c int) {
	if o.code == 0 {
		o.code = c
	}
	o.ResponseWriter.WriteHeader(c)
}

// out returns the writer of this request (made by the edge) with the idle limit and kill channel of the handler;
// count = bytes reported as viewer traffic
func out(w http.ResponseWriter, idle time.Duration, kill <-chan struct{}) *outWriter {
	o, ok := w.(*outWriter)
	if !ok {
		o = &outWriter{ResponseWriter: w, rc: http.NewResponseController(w)}
	}
	o.idle, o.kill, o.count, o.at = idle, kill, true, time.Time{}
	o.arm()
	return o
}

// re-armed at most once a second: the limit stays within 1 s of idle and most writes skip the timer update
func (o *outWriter) arm() {
	now := time.Now()
	if !o.at.IsZero() && now.Sub(o.at) < time.Second {
		return
	}
	o.at = now
	o.rc.SetWriteDeadline(now.Add(o.idle))
}

func (o *outWriter) killed() bool {
	select {
	case <-o.kill:
		return true
	default:
		return false
	}
}

func (o *outWriter) add(n int64) {
	if o.count {
		bytesOut.Add(n)
	}
}

func (o *outWriter) Write(p []byte) (int, error) {
	n := 0
	for len(p) > 0 {
		if o.killed() {
			return n, errKilled
		}
		c := min(len(p), writeChunk)
		o.arm()
		k, err := o.ResponseWriter.Write(p[:c])
		n += k
		o.add(int64(k))
		if err != nil {
			return n, err
		}
		p = p[c:]
	}
	return n, nil
}

// ReadFrom keeps sendfile for local files (movies, catch-up minutes), 1 MB at a time so the limit is re-armed
func (o *outWriter) ReadFrom(src io.Reader) (int64, error) {
	rf, ok := o.ResponseWriter.(io.ReaderFrom)
	if !ok {
		b := getBuf(writeChunk)
		defer putBuf(b)
		return io.CopyBuffer(struct{ io.Writer }{o}, src, b)
	}
	remain := int64(-1)
	lr, isLR := src.(*io.LimitedReader)
	if isLR {
		src, remain = lr.R, lr.N
	}
	var total int64
	for remain < 0 || total < remain {
		if o.killed() {
			return total, errKilled
		}
		step := int64(1 << 20)
		if remain >= 0 {
			step = min(step, remain-total)
		}
		o.arm()
		n, err := rf.ReadFrom(io.LimitReader(src, step))
		total += n
		o.add(n)
		if isLR {
			lr.N = remain - total
		}
		if err != nil || n < step {
			return total, err
		}
	}
	return total, nil
}

func (o *outWriter) Flush() {
	o.arm()
	o.rc.Flush()
}

func (o *outWriter) Unwrap() http.ResponseWriter { return o.ResponseWriter }

// reusable copy buffers (viewer pumps, VOD proxy), by size
var bufPools sync.Map

func getBuf(n int) []byte {
	p, _ := bufPools.LoadOrStore(n, &sync.Pool{New: func() any { b := make([]byte, n); return &b }})
	return *(p.(*sync.Pool).Get().(*[]byte))
}

func putBuf(b []byte) {
	if p, ok := bufPools.Load(cap(b)); ok {
		b = b[:cap(b)]
		p.(*sync.Pool).Put(&b)
	}
}
