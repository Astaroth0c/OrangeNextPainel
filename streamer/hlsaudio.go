package main

// HLS sources whose sound is a separate rendition (#EXT-X-MEDIA TYPE=AUDIO with a URI, video variants without
// audio, like TVA): the audio playlist is followed beside the video one and its TS packets are merged into the
// video segments by timestamp, under a PMT that lists both tracks (what ffmpeg does when it reads the master).

import (
	"context"
	"encoding/binary"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const tsPkt = 188

// hlsAudioURI: the audio rendition of the chosen variant's AUDIO group, the default one first and the
// described-video track last; "" when the variant carries its own sound
func hlsAudioURI(master, base, variant string) string {
	lines := strings.Split(master, "\n")
	group := ""
	for i, l := range lines {
		if !strings.HasPrefix(l, "#EXT-X-STREAM-INF") {
			continue
		}
		for k := i + 1; k < len(lines); k++ {
			if u := strings.TrimSpace(lines[k]); u != "" && !strings.HasPrefix(u, "#") {
				if resolve(base, u) == variant {
					group = hlsAttr(l, "AUDIO")
				}
				break
			}
		}
		if group != "" {
			break
		}
	}
	if group == "" {
		return ""
	}
	best, score := "", -100
	for _, l := range lines {
		l = strings.TrimSpace(l)
		if !strings.HasPrefix(l, "#EXT-X-MEDIA:") || hlsAttr(l, "TYPE") != "AUDIO" || hlsAttr(l, "GROUP-ID") != group {
			continue
		}
		u := hlsAttr(l, "URI")
		if u == "" {
			continue
		}
		s := 0
		if hlsAttr(l, "DEFAULT") == "YES" {
			s += 2
		}
		if strings.Contains(hlsAttr(l, "CHARACTERISTICS"), "describes-video") {
			s -= 4
		}
		if s > score {
			best, score = resolve(base, u), s
		}
	}
	return best
}

func tsPID(p []byte) uint16 { return uint16(p[1]&0x1f)<<8 | uint16(p[2]) }

// pesTime: the DTS of the PES that starts in this packet, else its PTS (90 kHz)
func pesTime(p []byte) (int64, bool) {
	i := 4
	if p[3]>>4&2 != 0 {
		i += 1 + int(p[4])
	}
	if p[3]>>4&1 == 0 || i+14 > len(p) {
		return 0, false
	}
	pl := p[i:]
	if pl[0] != 0 || pl[1] != 0 || pl[2] != 1 {
		return 0, false
	}
	ts := func(b []byte) int64 {
		return int64(b[0]>>1&7)<<30 | int64(b[1])<<22 | int64(b[2]>>1)<<15 | int64(b[3])<<7 | int64(b[4]>>1)
	}
	switch f := pl[7] >> 6; {
	case f == 3 && len(pl) >= 19:
		return ts(pl[14:19]), true
	case f&2 != 0:
		return ts(pl[9:14]), true
	}
	return 0, false
}

// tsDiff: a - b on the 33-bit PES clock (wraps every 26.5 h)
func tsDiff(a, b int64) int64 {
	d := (a - b) & (1<<33 - 1)
	if d >= 1<<32 {
		d -= 1 << 33
	}
	return d
}

// psiSection: the PSI section that starts in this packet, nil when it does not fit in it
func psiSection(p []byte) []byte {
	if p[1]&0x40 == 0 {
		return nil
	}
	i := 4
	if p[3]>>4&2 != 0 {
		i += 1 + int(p[4])
	}
	if i >= tsPkt {
		return nil
	}
	i += 1 + int(p[i])
	if i+3 > tsPkt {
		return nil
	}
	n := 3 + (int(p[i+1]&0x0f)<<8 | int(p[i+2]))
	if i+n > tsPkt {
		return nil
	}
	return p[i : i+n]
}

func patPMT(sec []byte) (uint16, bool) {
	if len(sec) < 12 || sec[0] != 0 {
		return 0, false
	}
	for j := 8; j+4 <= len(sec)-4; j += 4 {
		if prog := int(sec[j])<<8 | int(sec[j+1]); prog != 0 {
			return uint16(sec[j+2]&0x1f)<<8 | uint16(sec[j+3]), true
		}
	}
	return 0, false
}

type pmtES struct {
	stype byte
	pid   uint16
	info  []byte
}

func pmtStreams(sec []byte) (pcr uint16, es []pmtES, ok bool) {
	if len(sec) < 16 || sec[0] != 2 {
		return 0, nil, false
	}
	pcr = uint16(sec[8]&0x1f)<<8 | uint16(sec[9])
	j := 12 + (int(sec[10]&0x0f)<<8 | int(sec[11]))
	for j+5 <= len(sec)-4 {
		n := int(sec[j+3]&0x0f)<<8 | int(sec[j+4])
		if j+5+n > len(sec)-4 {
			return pcr, es, false
		}
		es = append(es, pmtES{sec[j], uint16(sec[j+1]&0x1f)<<8 | uint16(sec[j+2]), append([]byte{}, sec[j+5:j+5+n]...)})
		j += 5 + n
	}
	return pcr, es, true
}

func (s pmtES) audio() bool {
	switch s.stype {
	case 0x03, 0x04, 0x0f, 0x11, 0x81, 0x87:
		return true
	case 0x06: // DVB AC-3 / E-AC-3 / AAC descriptors
		for i := 0; i+2 <= len(s.info); i += 2 + int(s.info[i+1]) {
			if t := s.info[i]; t == 0x6a || t == 0x7a || t == 0x7c {
				return true
			}
		}
	}
	return false
}

func (s pmtES) video() bool {
	switch s.stype {
	case 0x01, 0x02, 0x10, 0x1b, 0x24:
		return true
	}
	return false
}

// tsUnit: one PES of the audio stream (its time and its TS packets)
type tsUnit struct {
	t    int64
	pkts []byte
}

type sepAudio struct {
	mu      sync.Mutex
	uri     string        // its playlist (a fresh address from renew when refused)
	renew   func() string // the master read again: the sound's address now
	lastAdd time.Time     // when sound last came
	units   []tsUnit
	es      pmtES // the audio stream as its own segments describe it
	known   chan struct{}
	once    sync.Once
	stop    context.CancelFunc
	ended   atomic.Bool
	out     uint16 // its PID in the output
	off     bool   // the video segments carry their own sound: nothing merged
	waited  bool
	lagging bool
}

// newSepAudio starts following the audio playlist; it ends with ctx (or when the video turns out to have sound)
func newSepAudio(ctx context.Context, get func(string) ([]byte, string, error), src string, renew func() string) *sepAudio {
	actx, stop := context.WithCancel(ctx)
	a := &sepAudio{uri: src, renew: renew, known: make(chan struct{}), stop: stop}
	go func() {
		defer a.ended.Store(true)
		a.follow(actx, get)
	}()
	return a
}

func (a *sepAudio) src() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.uri
}

func (a *sepAudio) setURI(u string) {
	a.mu.Lock()
	a.uri = u
	a.mu.Unlock()
}

// silentFor: how long no sound came while it is followed (0 before the first)
func (a *sepAudio) silentFor() time.Duration {
	if a.off || a.ended.Load() {
		return 0
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.lastAdd.IsZero() {
		return 0
	}
	return time.Since(a.lastAdd)
}

// follow reads the audio playlist; a playlist or segment that fails is asked again on the next turn, a refused
// playlist (its token expired) gets a fresh address from the master
func (a *sepAudio) follow(ctx context.Context, get func(string) ([]byte, string, error)) {
	keys := map[string][]byte{}
	var last int64 = -1
	var renewed time.Time
	for ctx.Err() == nil {
		target := 2
		pl, final, err := getRetry(ctx, get, a.src())
		if err != nil && hardErr(err) && a.renew != nil && ctx.Err() == nil && time.Since(renewed) > 2*time.Second {
			renewed = time.Now()
			if u := a.renew(); u != "" {
				a.setURI(u)
				pl, final, err = getRetry(ctx, get, u)
			}
		}
		if err == nil {
			seq, segs, t := parseMedia(string(pl), final)
			target = t
			if last >= 0 && len(segs) > 0 && seq+int64(len(segs)) < last-int64(len(segs)) {
				last = -1 // the provider restarted its numbering (like the video): carry on from its live edge
			}
			// one segment more than the video starts with, so the sound covers its first picture
			if last < 0 && len(segs) > 4 {
				seq += int64(len(segs) - 4)
				segs = segs[len(segs)-4:]
			}
			for i, s := range segs {
				n := seq + int64(i)
				if n <= last || ctx.Err() != nil {
					continue
				}
				last = n
				if s.mapURI != "" || s.method != "" && s.method != "NONE" && s.method != "AES-128" {
					return // fMP4 or sample-encrypted audio: not merged
				}
				data, _, err := getRetry(ctx, get, s.uri)
				if err != nil {
					continue
				}
				if s.method == "AES-128" {
					key, ok := keys[s.keyURI]
					if !ok {
						if key, _, err = getRetry(ctx, get, s.keyURI); err != nil || len(key) != 16 {
							continue
						}
						if len(keys) >= 32 {
							clear(keys)
						}
						keys[s.keyURI] = key
					}
					if data, err = aes128(data, key, s.iv, n); err != nil {
						continue
					}
				}
				a.add(alignTS(data))
			}
		}
		sleepCtx(ctx, time.Duration(max(1, target/3))*time.Second)
	}
}

// add splits an audio segment into PES units; one minute is kept at most
func (a *sepAudio) add(b []byte) {
	pmt := uint16(0xffff)
	var es pmtES
	var cur *tsUnit
	var units []tsUnit
	for i := 0; i+tsPkt <= len(b); i += tsPkt {
		p := b[i : i+tsPkt]
		if p[0] != 0x47 {
			continue
		}
		switch pid := tsPID(p); {
		case pid == 0:
			if sec := psiSection(p); sec != nil {
				if v, ok := patPMT(sec); ok {
					pmt = v
				}
			}
		case pid == pmt:
			if sec := psiSection(p); sec != nil && es.pid == 0 {
				if _, ss, ok := pmtStreams(sec); ok {
					for _, s := range ss {
						if s.audio() {
							es = s
							break
						}
					}
				}
			}
		case es.pid != 0 && pid == es.pid:
			if p[1]&0x40 != 0 {
				if t, ok := pesTime(p); ok {
					if cur != nil {
						units = append(units, *cur)
					}
					cur = &tsUnit{t: t}
				}
			}
			if cur != nil {
				cur.pkts = append(cur.pkts, p...)
			}
		}
	}
	if cur != nil {
		units = append(units, *cur)
	}
	if es.pid == 0 || len(units) == 0 {
		return
	}
	a.mu.Lock()
	a.es, a.lastAdd = es, time.Now()
	a.units = append(a.units, units...)
	newest, k := a.units[len(a.units)-1].t, 0
	for k < len(a.units) && tsDiff(newest, a.units[k].t) > 60*90000 {
		k++
	}
	a.units = a.units[k:]
	a.mu.Unlock()
	a.once.Do(func() { close(a.known) })
}

// merge puts the buffered audio into one video TS segment: before each video PES, the audio PES that start no
// later; the PMT gets the audio stream (version + 1, so players read it again)
func (a *sepAudio) merge(ctx context.Context, v []byte) []byte {
	if a.off {
		return v
	}
	if !a.waited {
		a.waited = true
		select {
		case <-a.known:
		case <-ctx.Done():
		case <-time.After(8 * time.Second):
		}
	}
	pmt, vpid := uint16(0xffff), uint16(0)
	used := map[uint16]bool{0: true, 0x11: true, 0x1fff: true}
	var lastT int64
	seen := false
	for i := 0; i+tsPkt <= len(v); i += tsPkt {
		p := v[i : i+tsPkt]
		pid := tsPID(p)
		used[pid] = true
		switch {
		case pid == 0:
			if sec := psiSection(p); sec != nil {
				if x, ok := patPMT(sec); ok {
					pmt = x
				}
			}
		case pid == pmt && vpid == 0:
			if sec := psiSection(p); sec != nil {
				if pcr, ss, ok := pmtStreams(sec); ok {
					used[pcr] = true
					for _, s := range ss {
						used[s.pid] = true
						if s.audio() {
							a.off = true
							a.stop()
							return v
						}
						if vpid == 0 && s.video() {
							vpid = s.pid
						}
					}
				}
			}
		case pid == vpid && p[1]&0x40 != 0:
			if t, ok := pesTime(p); ok {
				lastT, seen = t, true
			}
		}
	}
	if vpid == 0 || !seen {
		return v
	}
	// the sound of this segment is usually published with it: wait for it (shortly when it keeps lagging)
	wait := 10 * time.Second
	if a.lagging {
		wait = 500 * time.Millisecond
	}
	for deadline := time.Now().Add(wait); ; {
		a.mu.Lock()
		ok := len(a.units) > 0 && tsDiff(a.units[len(a.units)-1].t, lastT) >= 0
		a.mu.Unlock()
		if ok {
			a.lagging = false
			break
		}
		if time.Now().After(deadline) || ctx.Err() != nil || a.ended.Load() {
			a.lagging = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.es.pid == 0 {
		return v
	}
	if a.out == 0 || used[a.out] {
		for a.out = a.es.pid; used[a.out] && a.out < 0x1ffe; a.out++ {
		}
	}
	out := make([]byte, 0, len(v)+len(v)/8)
	for i := 0; i+tsPkt <= len(v); i += tsPkt {
		p := v[i : i+tsPkt]
		switch pid := tsPID(p); {
		case pid == pmt && p[1]&0x40 != 0:
			if q := a.pmtWithAudio(p); q != nil {
				out = append(out, q...)
				continue
			}
		case pid == vpid && p[1]&0x40 != 0:
			if t, ok := pesTime(p); ok {
				out = a.audioUntil(out, t)
			}
		}
		out = append(out, p...)
	}
	return out
}

// audioUntil appends the audio PES that start no later than t (those more than 2 s older are stale: dropped)
func (a *sepAudio) audioUntil(out []byte, t int64) []byte {
	k := 0
	for ; k < len(a.units); k++ {
		u := a.units[k]
		if tsDiff(u.t, t) > 0 {
			break
		}
		if tsDiff(t, u.t) > 2*90000 {
			continue
		}
		for j := 0; j+tsPkt <= len(u.pkts); j += tsPkt {
			q := u.pkts[j : j+tsPkt]
			out = append(out, q[0], q[1]&0xe0|byte(a.out>>8)&0x1f, byte(a.out))
			out = append(out, q[3:]...)
		}
	}
	a.units = a.units[k:]
	return out
}

// pmtWithAudio: the video's PMT packet with the audio stream added; nil when it cannot be rewritten in place
func (a *sepAudio) pmtWithAudio(p []byte) []byte {
	sec := psiSection(p)
	if sec == nil {
		return nil
	}
	_, ss, ok := pmtStreams(sec)
	if !ok {
		return nil
	}
	for _, s := range ss {
		if s.pid == a.out {
			return nil
		}
	}
	i := 4
	if p[3]>>4&2 != 0 {
		i += 1 + int(p[4])
	}
	start := i + 1 + int(p[i])
	body := append([]byte{}, sec[:len(sec)-4]...)
	body = append(body, a.es.stype, 0xe0|byte(a.out>>8), byte(a.out), 0xf0|byte(len(a.es.info)>>8), byte(len(a.es.info)))
	body = append(body, a.es.info...)
	n := len(body) + 4 - 3
	body[1], body[2] = body[1]&0xf0|byte(n>>8), byte(n)
	body[5] = body[5]&0xc1 | (body[5]>>1+1)&0x1f<<1
	body = binary.BigEndian.AppendUint32(body, crc32mpeg(body))
	if start+len(body) > tsPkt {
		return nil
	}
	q := make([]byte, tsPkt)
	copy(q, p[:start])
	copy(q[start:], body)
	for k := start + len(body); k < tsPkt; k++ {
		q[k] = 0xff
	}
	return q
}
