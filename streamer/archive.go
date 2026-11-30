package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

// Timeshift recording: every finished HLS segment (keyframe aligned, starts with PAT/PMT) is appended
// to one file per minute: <dir>/<stream>/<YYYY-MM-DD>/<HH-MM>.ts (UTC). Each stream dir keeps its retention in ".days".
var (
	archiveDir = envOr("NP_ARCHIVE_DIR", "/var/lib/nexpanel/archive")
	arcPaused  atomic.Bool
	arcUsed    atomic.Value
	arcBytes   atomic.Int64
)

type arcSeg struct {
	buf *segBuf
	t   time.Time
}

type archiver struct {
	id   int64
	days atomic.Int32
	ch   chan arcSeg
	done chan struct{}
}

func (h *Hub) stopArchive() {
	if a := h.arc.Swap(nil); a != nil {
		close(a.done)
	}
}

// setArchive follows the channel settings; timeshift turned off marks the stream's recordings for deletion (.days = 0)
func (h *Hub) setArchive(days int) {
	if draining.Load() { // the new engine records
		h.stopArchive()
		return
	}
	if days <= 0 {
		h.stopArchive()
		p := filepath.Join(archiveDir, strconv.FormatInt(h.id, 10), ".days")
		if _, err := os.Stat(p); err == nil {
			os.WriteFile(p, []byte("0"), 0640)
		}
		return
	}
	if a := h.arc.Load(); a != nil {
		if int(a.days.Swap(int32(days))) != days {
			a.writeDays()
		}
		return
	}
	a := &archiver{id: h.id, ch: make(chan arcSeg, 256), done: make(chan struct{})}
	a.days.Store(int32(days))
	a.writeDays()
	if h.arc.CompareAndSwap(nil, a) {
		go a.run()
	}
}

func (h *Hub) archiveSeg(seg *segBuf, start time.Time) {
	if a := h.arc.Load(); a != nil && !arcPaused.Load() {
		seg.ref()
		select {
		case a.ch <- arcSeg{seg, start}:
		default:
			seg.unref()
		}
	}
}

func (a *archiver) dir() string { return filepath.Join(archiveDir, strconv.FormatInt(a.id, 10)) }

func (a *archiver) writeDays() {
	os.MkdirAll(a.dir(), 0750)
	os.WriteFile(filepath.Join(a.dir(), ".days"), []byte(strconv.Itoa(int(a.days.Load()))), 0640)
}

func (a *archiver) run() {
	var f *os.File
	var cur int64 = -1
	defer func() {
		if f != nil {
			f.Close()
		}
	}()
	for {
		select {
		case <-a.done:
			return
		case s := <-a.ch:
			f, cur = a.write(f, cur, s)
			s.buf.unref()
		}
	}
}

// write appends one segment to the file of its minute
func (a *archiver) write(f *os.File, cur int64, s arcSeg) (*os.File, int64) {
	if arcPaused.Load() {
		if f != nil {
			f.Close()
		}
		return nil, -1
	}
	if m := s.t.Unix() / 60; f == nil || m != cur {
		if f != nil {
			f.Close()
			f = nil
		}
		p := arcPath(a.id, m)
		os.MkdirAll(filepath.Dir(p), 0750)
		nf, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0640)
		if err != nil {
			return nil, -1
		}
		f, cur = nf, m
	}
	f.Write(s.buf.b)
	return f, cur
}

func arcPath(id, minute int64) string {
	t := time.Unix(minute*60, 0).UTC()
	return filepath.Join(archiveDir, strconv.FormatInt(id, 10), t.Format("2006-01-02"), t.Format("15-04")+".ts")
}

func archivingHubs() []int64 {
	hubsMu.RLock()
	defer hubsMu.RUnlock()
	var ids []int64
	for id, h := range hubs {
		if h.arc.Load() != nil {
			ids = append(ids, id)
		}
	}
	return ids
}

// archiveLoop: disk guard every 30 s, retention clean-up every 10 min
func archiveLoop() {
	arcUsed.Store(0.0)
	for i := 0; ; i++ {
		checkDisk()
		if i%20 == 0 {
			pruneArchive()
		}
		arcSessJanitor()
		time.Sleep(30 * time.Second)
	}
}

func checkDisk() {
	os.MkdirAll(archiveDir, 0750)
	var st syscall.Statfs_t
	if syscall.Statfs(archiveDir, &st) != nil || st.Blocks == 0 {
		return
	}
	total, free := st.Blocks*uint64(st.Bsize), st.Bavail*uint64(st.Bsize)
	pct := 100 * float64(total-free) / float64(total)
	arcUsed.Store(float64(int(pct*10)) / 10)
	lim := float64(cfg().ArchiveStopPct)
	switch {
	case !arcPaused.Load() && pct >= lim:
		arcPaused.Store(true)
		for _, id := range archivingHubs() {
			streamEvent(id, "error", fmt.Sprintf("timeshift recording stopped: disk %.0f%% full (limit %.0f%%). Free some space, recording resumes by itself.", pct, lim))
		}
	case arcPaused.Load() && pct < lim-2:
		arcPaused.Store(false)
		for _, id := range archivingHubs() {
			streamEvent(id, "info", fmt.Sprintf("timeshift recording resumed (disk %.0f%% full)", pct))
		}
	}
}

// pruneArchive deletes recordings older than each stream's retention and sums what is kept
func pruneArchive() {
	streams, _ := os.ReadDir(archiveDir)
	var kept int64
	active := map[string]bool{}
	for _, id := range archivingHubs() {
		active[strconv.FormatInt(id, 10)] = true
	}
	for _, s := range streams {
		if !s.IsDir() {
			continue
		}
		sdir := filepath.Join(archiveDir, s.Name())
		b, _ := os.ReadFile(filepath.Join(sdir, ".days"))
		days, err := strconv.Atoi(strings.TrimSpace(string(b)))
		if err != nil || days < 0 {
			days = 1 // unknown retention: never keep forever
		}
		if days == 0 {
			if !active[s.Name()] {
				os.RemoveAll(sdir) // timeshift turned off: its recordings go
			}
			continue
		}
		cutoff := time.Now().Add(-time.Duration(days) * 24 * time.Hour)
		dates, _ := os.ReadDir(sdir)
		left := 0
		for _, d := range dates {
			if !d.IsDir() {
				continue
			}
			ddir := filepath.Join(sdir, d.Name())
			files, _ := os.ReadDir(ddir)
			n := 0
			for _, f := range files {
				t, err := time.ParseInLocation("2006-01-02 15-04.ts", d.Name()+" "+f.Name(), time.UTC)
				if err == nil && t.Add(time.Minute).Before(cutoff) {
					os.Remove(filepath.Join(ddir, f.Name()))
					continue
				}
				if fi, e := f.Info(); err != nil && e == nil && fi.ModTime().Before(cutoff) {
					os.Remove(filepath.Join(ddir, f.Name())) // stray / partial file
					continue
				}
				if fi, err := f.Info(); err == nil {
					kept += fi.Size()
				}
				n++
			}
			if n == 0 {
				os.Remove(ddir)
			} else {
				left++
			}
		}
		if left == 0 && !active[s.Name()] {
			os.RemoveAll(sdir)
		}
	}
	arcBytes.Store(kept)
}

func archiveStats() map[string]any {
	return map[string]any{"used_pct": arcUsed.Load(), "paused": arcPaused.Load(), "bytes": arcBytes.Load(),
		"recording": len(archivingHubs()), "limit_pct": cfg().ArchiveStopPct}
}
