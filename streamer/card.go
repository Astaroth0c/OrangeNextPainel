package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"net/http"
	"sort"
	"sync"
	"time"

	go264 "github.com/oops1/go.264"
)

// Announcement cards (admin > Announcement cards): chosen viewers of a live TS channel see a picture instead of the
// channel's picture for a few seconds, then the channel's own picture again at its next keyframe (live edge: the
// viewer never fell behind). Only the video track changes: the sound, the clock (PCR), the other tracks and the
// connection go on as they are, and nothing is encoded per viewer (one picture per card and picture size).

const (
	cardFrameStep = 18000            // a card picture every 0.2 s of the channel's own clock (90 kHz)
	cardMaxExtra  = 20 * time.Second // after its time the card waits for a keyframe of the channel at most this long
	cardPendTTL   = time.Minute      // a card a viewer did not pick up by then is dropped
)

type cardJob struct {
	id    int64
	secs  int
	img   *image.NRGBA
	added time.Time
	mu    sync.Mutex
	pics  map[string]*cardPic
	stat  map[string]int
	cache *cardJob            // a renewal card: its pictures are shared by every viewer (renewal.go)
	start time.Time           // not before
	lead  time.Duration       // a renewal card: this much of the channel on the viewer's screen first (its clock)
	draw  func() *image.NRGBA // no img kept (a renewal card made ahead): drawn again for a new size
}

type cardPic struct {
	ready chan struct{}
	aus   [][]byte
	err   error
}

var (
	cardMu   sync.Mutex
	cardJobs = map[int64]*cardJob{}
)

func (j *cardJob) count(k string) {
	j.mu.Lock()
	j.stat[k]++
	j.mu.Unlock()
}

func (j *cardJob) counted(k string) int {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.stat[k]
}

// POST /card {id, secs, title, body, style, brand, conns}: the card (drawn here, cardtext.go) for these connections
func handleCard(w http.ResponseWriter, r *http.Request) {
	var req struct {
		cardText
		ID    int64    `json:"id"`
		Secs  int      `json:"secs"`
		Conns []string `json:"conns"`
		Rs    bool     `json:"restreamers"` // restreamer lines get it too (Announcement Cards > Exclusions)
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil || req.ID <= 0 {
		http.Error(w, `{"error":"bad request"}`, 400)
		return
	}
	j := &cardJob{id: req.ID, secs: min(max(req.Secs, 3), 60), img: renderCard(req.cardText), added: time.Now(), pics: map[string]*cardPic{}, stat: map[string]int{}}
	cardMu.Lock()
	for id, o := range cardJobs {
		if time.Since(o.added) > time.Hour {
			delete(cardJobs, id)
		}
	}
	cardJobs[j.id] = j
	cardMu.Unlock()
	queued, missing := 0, 0
	connMu.Lock()
	for _, id := range req.Conns {
		c := conns[id]
		switch {
		case c == nil || c.killed || c.moved:
			missing++
		case c.rs && !req.Rs:
			j.stat["restreamer"]++
		default:
			c.card.Store(j)
			queued++
		}
	}
	connMu.Unlock()
	j.mu.Lock()
	j.stat["queued"] += queued
	j.stat["gone"] += missing
	j.mu.Unlock()
	writeJSON(w, map[string]any{"queued": queued, "gone": missing})
}

// cardJanitor: nothing piles up on the engine: a card's pictures go once its viewers had their time, its counts (Status)
// an hour after it was sent
func cardJanitor() {
	for range time.Tick(30 * time.Second) {
		cardSweep()
	}
}

func cardSweep() {
	cardMu.Lock()
	defer cardMu.Unlock()
	for id, j := range cardJobs {
		age := time.Since(j.added)
		switch {
		case age > time.Hour:
			delete(cardJobs, id)
		case age > cardPendTTL+time.Duration(j.secs)*time.Second+cardMaxExtra+15*time.Second:
			j.mu.Lock()
			j.img, j.pics = nil, nil
			j.mu.Unlock()
		}
	}
}

// POST /card_status {id}: what became of a card on this engine
func handleCardStatus(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID int64 `json:"id"`
	}
	json.NewDecoder(r.Body).Decode(&req)
	cardMu.Lock()
	j := cardJobs[req.ID]
	cardMu.Unlock()
	out := map[string]int{}
	if j != nil {
		j.mu.Lock()
		for k, v := range j.stat {
			out[k] = v
		}
		j.mu.Unlock()
	}
	writeJSON(w, out)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

// ---- per viewer ----

// cardState replaces the video of one viewer's TS while the card shows, then renumbers the video packets
// (continuity counter) so the channel's picture follows the card's packets without a gap
type cardState struct {
	job     *cardJob
	vpid    int
	now     func() time.Time
	pic     *cardPic
	aus     [][]byte
	on      bool // replacing the channel's picture
	until   time.Time
	last    int   // last continuity counter sent on the video PID (-1: none yet)
	lastTS  int64 // channel time of the last card picture
	frame   int
	delta   byte // after the card: added to the channel's video counters
	done    bool // card over (renumbering may go on)
	carry   []byte
	out     []byte
	started bool
	hls     bool // HLS viewer: segment by segment, no renumbering after the card (each segment stands alone)
	picKey  string
	lead    int64 // a renewal card: 90 kHz of the channel first, from the viewer's first picture (firstTS)
	firstTS int64
	untilTS int64 // a renewal card ends on the channel's clock (what the viewer sees, prebuffer included)
}

// newCardState: nil when this channel cannot show a card (the reason is counted)
func newCardState(h *Hub, j *cardJob) *cardState {
	pmt, vpid := h.seg.layout()
	return cardStateFor(j, pmt, vpid, func(v int) []byte { return channelSPS(h, v) })
}

// cardStateFor: the card on the video of this PMT (vpid: the video PID seen, -1 unknown), sps finds its SPS
func cardStateFor(j *cardJob, pmt []byte, vpid int, sps func(int) []byte) *cardState {
	if time.Since(j.added) > cardPendTTL {
		j.count("gone")
		return nil
	}
	typ, vid := pmtVideo(pmt)
	if vid >= 0 {
		vpid = vid
	}
	switch {
	case vpid < 0 || typ == 0:
		j.count("no_video")
		return nil
	case typ != 0x1B:
		j.count("not_h264")
		return nil
	}
	s := &cardState{job: j, vpid: vpid, now: time.Now, last: -1, lastTS: -1, lead: int64(j.lead / time.Millisecond * 90), firstTS: -1, untilTS: -1}
	if !s.fit(sps(vpid)) {
		return nil
	}
	return s
}

// fit: the card's picture for this SPS (size, sample aspect, level); false (reason counted) when it cannot be read
func (s *cardState) fit(sps []byte) bool {
	if sps == nil {
		s.job.count("no_keyframe")
		return false
	}
	cw, ch, sarW, sarH, err := spsSize(sps)
	if err != nil || cw < 64 || ch < 64 {
		s.job.count("unknown_size")
		return false
	}
	k := fmt.Sprintf("%dx%d@%d:%d/%d", cw&^1, ch&^1, sarW, sarH, sps[3])
	if k != s.picKey {
		s.picKey, s.pic, s.aus = k, s.job.picture(cw&^1, ch&^1, sarW, sarH, int(sps[3])), nil
	}
	return true
}

// ready: waits (at most d) for the card's picture of this size
func (s *cardState) ready(d time.Duration) {
	if s.pic == nil || s.aus != nil {
		return
	}
	select {
	case <-s.pic.ready:
	case <-time.After(d):
	}
}

// filter: the viewer's bytes with the card in place of the channel's picture (whole packets; a partial one waits)
func (s *cardState) filter(p []byte) []byte {
	if s.aus == nil && s.pic != nil {
		select {
		case <-s.pic.ready:
			if s.pic.err != nil || len(s.pic.aus) == 0 {
				s.job.count("encode_failed")
				s.done, s.pic = true, nil
			} else {
				s.aus = s.pic.aus
			}
		default:
		}
	}
	if s.idle() {
		return p
	}
	if len(s.carry) > 0 {
		s.carry = append(s.carry, p...)
		p = s.carry
	}
	s.out = s.out[:0]
	i := 0
	for ; i+188 <= len(p); i += 188 {
		pkt := p[i : i+188]
		if pkt[0] != 0x47 || int(pkt[1]&0x1f)<<8|int(pkt[2]) != s.vpid {
			s.out = append(s.out, pkt...)
			continue
		}
		s.video(pkt)
	}
	s.carry = append(s.carry[:0], p[i:]...)
	return s.out
}

func (s *cardState) video(pkt []byte) {
	if s.delta != 0 {
		pkt[3] = pkt[3]&0xf0 | (pkt[3]+s.delta)&0x0f
	}
	pusi := pkt[1]&0x40 != 0
	afc := pkt[3] >> 4 & 3
	cc := int(pkt[3] & 0x0f)
	if s.done {
		if afc&1 != 0 {
			s.last = cc
		}
		s.out = append(s.out, pkt...)
		return
	}
	if !s.on {
		if !pusi || !s.leadDone(pkt) || s.aus == nil {
			if afc&1 != 0 {
				s.last = cc
			}
			s.out = append(s.out, pkt...)
			return
		}
		if s.last < 0 { // the card's first packet takes the counter of the channel's packet it replaces
			s.last = (cc - 1) & 0x0f
		}
		// the card starts on a picture boundary of the channel
		s.on, s.until, s.started = true, s.now().Add(time.Duration(s.job.secs)*time.Second), true
		if ts, ok := pesTime(pkt); ok && s.lead > 0 {
			s.untilTS = ts + int64(s.job.secs)*90000
		}
		s.job.count("shown")
	}
	if pusi && s.over(pkt) && (videoKey(pkt) || s.now().After(s.until.Add(cardMaxExtra))) {
		// back to the channel at its keyframe: its counters continue the card's
		s.done = true
		if s.hls {
			s.out = append(s.out, pkt...)
			s.job.count("ended")
			return
		}
		d := byte(s.last+1-cc) & 0x0f
		s.delta = (s.delta + d) & 0x0f
		pkt[3] = pkt[3]&0xf0 | (pkt[3]+d)&0x0f
		s.out = append(s.out, pkt...)
		s.job.count("ended")
		return
	}
	if pusi {
		if ts, ok := pesTime(pkt); ok && (s.lastTS < 0 || ts-s.lastTS >= cardFrameStep || ts < s.lastTS-90000) {
			s.lastTS = ts
			s.emit(s.aus[s.frame%len(s.aus)], ts)
			s.frame++
		}
	}
	// the channel's packet goes; its clock (PCR) stays, alone in its packet
	if afc&2 != 0 && pkt[4] >= 7 && pkt[5]&0x10 != 0 {
		var b [188]byte
		b[0], b[1], b[2] = 0x47, pkt[1]&0x1f, pkt[2]
		b[3] = 0x20 | byte(max(s.last, 0))&0x0f
		b[4], b[5] = 183, 0x10
		copy(b[6:12], pkt[6:12])
		for k := 12; k < 188; k++ {
			b[k] = 0xff
		}
		s.out = append(s.out, b[:]...)
	}
}

// emit: one card picture as a PES on the channel's video PID (a keyframe each time, so any player starts on it)
func (s *cardState) emit(au []byte, ts int64) {
	hdr := [14]byte{0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5}
	putTS(hdr[9:], 2, ts)
	data := append(hdr[:], au...)
	first := true
	for len(data) > 0 {
		var b [188]byte
		b[0] = 0x47
		b[1] = byte(s.vpid>>8) & 0x1f
		if first {
			b[1] |= 0x40
		}
		b[2] = byte(s.vpid)
		s.last = (s.last + 1) & 0x0f
		room := 184
		af := 0
		if first {
			af = 2
		}
		if len(data) < room-af {
			af = room - len(data)
		}
		b[3] = 0x10 | byte(s.last)
		n := 4
		if af > 0 {
			b[3] |= 0x20
			b[4] = byte(af - 1)
			n = 5
			if af > 1 {
				if first {
					b[5] = 0x40 // random access
				}
				for k := 6; k < 4+af; k++ {
					b[k] = 0xff
				}
			}
			n = 4 + af
		}
		c := copy(b[n:], data)
		data = data[c:]
		s.out = append(s.out, b[:]...)
		first = false
	}
}

// videoKey: this video packet starts a keyframe (random access flag, or an SPS / IDR in its first bytes)
func videoKey(pkt []byte) bool {
	afc := pkt[3] >> 4 & 3
	i := 4
	if afc&2 != 0 {
		if pkt[4] > 0 && pkt[5]&0x40 != 0 {
			return true
		}
		i += 1 + int(pkt[4])
	}
	if afc&1 == 0 || i+9 > len(pkt) {
		return false
	}
	pl := pkt[i:]
	if pl[0] != 0 || pl[1] != 0 || pl[2] != 1 {
		return false
	}
	es := pl[min(len(pl), 9+int(pl[8])):]
	for k := 0; k+3 < len(es); k++ {
		if es[k] == 0 && es[k+1] == 0 && es[k+2] == 1 {
			if t := es[k+3] & 0x1f; t == 5 || t == 7 {
				return true
			}
			k += 2
		}
	}
	return false
}

// ---- the channel's layout ----

func (s *Segmenter) layout() ([]byte, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]byte(nil), s.pmt...), s.vidPID
}

// pmtVideo: stream type and PID of the first video track of the PMT packet (0, -1: none)
func pmtVideo(pkt []byte) (byte, int) {
	if len(pkt) != 188 {
		return 0, -1
	}
	afc := pkt[3] >> 4 & 3
	i := 4
	if afc&2 != 0 {
		i += 1 + int(pkt[4])
	}
	if i >= 188 {
		return 0, -1
	}
	i += 1 + int(pkt[i])
	if i+12 > 188 || pkt[i] != 2 {
		return 0, -1
	}
	end := min(188, i+3+(int(pkt[i+1]&0x0f)<<8|int(pkt[i+2]))-4)
	j := i + 12 + (int(pkt[i+10]&0x0f)<<8 | int(pkt[i+11]))
	for j+5 <= end {
		typ := pkt[j]
		pid := int(pkt[j+1]&0x1f)<<8 | int(pkt[j+2])
		switch typ {
		case 0x1B, 0x24, 0x01, 0x02, 0x10:
			return typ, pid
		}
		j += 5 + (int(pkt[j+3]&0x0f)<<8 | int(pkt[j+4]))
	}
	return 0, -1
}

// channelSPS: the SPS of the channel's last keyframe in the ring
func channelSPS(h *Hub, vpid int) []byte {
	off := h.seg.lastKeyOff()
	if off <= 0 {
		return nil
	}
	buf := make([]byte, 188*3000)
	n, _, _, _ := h.read(off, buf)
	return spsIn(buf[:n], vpid)
}

// spsIn: the SPS of the first picture of this PID in these TS bytes
func spsIn(buf []byte, vpid int) []byte {
	var es []byte
	in := false
	for i := 0; i+188 <= len(buf); i += 188 {
		pkt := buf[i : i+188]
		if pkt[0] != 0x47 || int(pkt[1]&0x1f)<<8|int(pkt[2]) != vpid {
			continue
		}
		afc := pkt[3] >> 4 & 3
		k := 4
		if afc&2 != 0 {
			k += 1 + int(pkt[4])
		}
		if afc&1 == 0 || k >= 188 {
			continue
		}
		pl := pkt[k:]
		if pkt[1]&0x40 != 0 {
			if in {
				break
			}
			if len(pl) < 9 || pl[0] != 0 || pl[1] != 0 || pl[2] != 1 || 9+int(pl[8]) > len(pl) {
				continue
			}
			in, pl = true, pl[9+int(pl[8]):]
		}
		if in {
			es = append(es, pl...)
		}
	}
	for _, nal := range nalUnits(es) {
		if len(nal) > 3 && nal[0]&0x1f == 7 {
			return nal
		}
	}
	return nil
}

// tsLayout: the PMT packet and the video PID of TS bytes that carry their own tables (an HLS segment)
func tsLayout(b []byte) ([]byte, int) {
	pmtPID := -1
	for i := 0; i+188 <= len(b); i += 188 {
		p := b[i : i+188]
		if p[0] != 0x47 || p[1]&0x40 == 0 {
			continue
		}
		pid := int(p[1]&0x1f)<<8 | int(p[2])
		if pid == 0 && pmtPID < 0 {
			k := 4
			if p[3]&0x20 != 0 {
				k += 1 + int(p[4])
			}
			if k < 180 {
				k += 1 + int(p[k]) // pointer field
				if k+12 <= 188 {
					pmtPID = int(p[k+10]&0x1f)<<8 | int(p[k+11])
				}
			}
		} else if pid == pmtPID {
			return p, -1
		}
	}
	return nil, -1
}

var sarTable = [][2]int{{0, 0}, {1, 1}, {12, 11}, {10, 11}, {16, 11}, {40, 33}, {24, 11}, {20, 11}, {32, 11}, {80, 33}, {18, 11},
	{15, 11}, {64, 33}, {160, 99}, {4, 3}, {3, 2}, {2, 1}}

// spsSize: the picture size and sample aspect ratio of an H.264 SPS NAL unit (header byte included)
func spsSize(nal []byte) (w, h, sarW, sarH int, err error) {
	r := &bitReader{b: unescape(nal[1:])}
	prof := r.u(8)
	r.u(16)
	r.ue()
	chroma := uint64(1)
	switch prof {
	case 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135:
		if chroma = r.ue(); chroma == 3 {
			r.u(1)
		}
		r.ue()
		r.ue()
		r.u(1)
		if r.u(1) == 1 {
			n := 8
			if chroma == 3 {
				n = 12
			}
			for i := 0; i < n; i++ {
				if r.u(1) == 1 {
					size, last, next := 16, int64(8), int64(8)
					if i >= 6 {
						size = 64
					}
					for k := 0; k < size; k++ {
						if next != 0 {
							next = (last + r.se() + 256) % 256
						}
						if next != 0 {
							last = next
						}
					}
				}
			}
		}
	}
	r.ue()
	switch r.ue() {
	case 0:
		r.ue()
	case 1:
		r.u(1)
		r.se()
		r.se()
		for n := r.ue(); n > 0 && n < 256; n-- {
			r.se()
		}
	}
	r.ue()
	r.u(1)
	wmb, hmu := int(r.ue())+1, int(r.ue())+1
	fmo := int(r.u(1))
	if fmo == 0 {
		r.u(1)
	}
	r.u(1)
	w, h = wmb*16, (2-fmo)*hmu*16
	if r.u(1) == 1 {
		cx, cy := 2, 2*(2-fmo)
		switch chroma {
		case 0, 3:
			cx, cy = 1, 2-fmo
		case 2:
			cy = 2 - fmo
		}
		l, rt, t, b := int(r.ue()), int(r.ue()), int(r.ue()), int(r.ue())
		w -= (l + rt) * cx
		h -= (t + b) * cy
	}
	sarW, sarH = 1, 1
	if r.u(1) == 1 && r.u(1) == 1 {
		switch idc := int(r.u(8)); {
		case idc == 255:
			sarW, sarH = int(r.u(16)), int(r.u(16))
		case idc > 0 && idc < len(sarTable):
			sarW, sarH = sarTable[idc][0], sarTable[idc][1]
		}
	}
	if sarW <= 0 || sarH <= 0 {
		sarW, sarH = 1, 1
	}
	if r.pos > len(r.b)*8 || w <= 0 || h <= 0 {
		return 0, 0, 0, 0, errors.New("bad SPS")
	}
	return w, h, sarW, sarH, nil
}

// ---- the card's picture for one size ----

func (j *cardJob) picture(w, h, sarW, sarH, level int) *cardPic {
	if j.cache != nil {
		return j.cache.picture(w, h, sarW, sarH, level)
	}
	k := fmt.Sprintf("%dx%d@%d:%d/%d", w, h, sarW, sarH, level)
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.pics == nil { // the card's time is over (cardJanitor)
		p := &cardPic{ready: make(chan struct{}), err: errors.New("card over")}
		close(p.ready)
		return p
	}
	if p := j.pics[k]; p != nil {
		return p
	}
	b := j.encoded(w, h, sarW, sarH)
	p := &cardPic{ready: make(chan struct{})}
	j.pics[k] = p
	go func() {
		defer close(p.ready)
		<-b.ready
		p.aus, p.err = withLevel(b.aus, level), b.err
	}()
	return p
}

// encoded: the card encoded once for this size, whatever the channel's level (j.mu held)
func (j *cardJob) encoded(w, h, sarW, sarH int) *cardPic {
	k := fmt.Sprintf("%dx%d@%d:%d", w, h, sarW, sarH)
	if p := j.pics[k]; p != nil {
		return p
	}
	p := &cardPic{ready: make(chan struct{})}
	j.pics[k] = p
	img, redraw := j.img, j.draw
	noteCardSize(w, h, sarW, sarH)
	go func() {
		defer close(p.ready)
		if img == nil && redraw != nil {
			img = redraw()
		}
		p.aus, p.err = encodeCard(img, w, h, sarW, sarH, 0)
	}()
	return p
}

// the channel sizes the cards were shown on lately (the renewal cards are encoded ahead for them, renewal.go)
var (
	cardSizesMu sync.Mutex
	cardSizes   = map[[4]int]time.Time{}
)

func noteCardSize(w, h, sarW, sarH int) {
	cardSizesMu.Lock()
	cardSizes[[4]int{w, h, sarW, sarH}] = time.Now()
	cardSizesMu.Unlock()
}

// cardSizesInUse: full HD and HD, and the other sizes seen within a week (8 at most)
func cardSizesInUse() [][4]int {
	out := [][4]int{{1920, 1080, 1, 1}, {1280, 720, 1, 1}}
	cardSizesMu.Lock()
	defer cardSizesMu.Unlock()
	type seen struct {
		z [4]int
		t time.Time
	}
	var more []seen
	for z, t := range cardSizes {
		if time.Since(t) > 7*24*time.Hour {
			delete(cardSizes, z)
		} else if z != out[0] && z != out[1] {
			more = append(more, seen{z, t})
		}
	}
	sort.Slice(more, func(a, b int) bool { return more[a].t.After(more[b].t) })
	for _, m := range more[:min(len(more), 6)] {
		out = append(out, m.z)
	}
	return out
}

// withLevel: the card's access units saying at least this level in their SPS (a copy when it changes), so decoders
// keep the channel's picture buffer when the channel comes back
func withLevel(aus [][]byte, level int) [][]byte {
	var out [][]byte
	for i, au := range aus {
		for k := 0; k+6 < len(au); k++ {
			if au[k] == 0 && au[k+1] == 0 && au[k+2] == 1 && au[k+3]&0x1f == 7 && int(au[k+6]) < level {
				if out == nil {
					out = append([][]byte(nil), aus...)
				}
				if &out[i][0] == &au[0] {
					out[i] = append([]byte(nil), au...)
				}
				out[i][k+6] = byte(level)
			}
		}
	}
	if out == nil {
		return aus
	}
	return out
}

// encodeCard: two keyframes of the card (shown in turn) for a w x h picture, the card kept in its proportions with
// its corner colour around it; its SPS says at least this level (withLevel)
func encodeCard(img *image.NRGBA, w, h, sarW, sarH, level int) ([][]byte, error) {
	yuv := cardYUV(img, w, h, sarW, sarH)
	enc, err := go264.NewEncoder(go264.EncoderConfig{Width: w, Height: h, FPSNum: 90000, FPSDen: cardFrameStep, GOPSize: 1, RateFactor: 20,
		ForceSoftware: true, RepeatParameterSets: true, Slices: 1, MotionSearch: go264.MotionSearchZero, ModeDecision: go264.ModeDecisionFast})
	if err != nil {
		return nil, err
	}
	defer enc.Close()
	var aus [][]byte
	add := func(b []byte) {
		if len(b) == 0 || !hasIDR(b) {
			return
		}
		aus = append(aus, append([]byte{0, 0, 0, 1, 9, 0x10}, b...))
	}
	enc.ForceKeyFrame()
	b, err := enc.Encode(yuv)
	if err != nil {
		return nil, err
	}
	add(b)
	if b, err := enc.Flush(); err == nil {
		add(b)
	}
	if len(aus) == 0 {
		return nil, errors.New("no picture encoded")
	}
	// two keyframes that follow each other need different idr_pic_id (the encoder always writes 0, and channels
	// mostly 0 / 1): the card's pictures take 3 and 4 in turn
	a, err3 := withIDRPicID(aus[0], 3)
	b4, err4 := withIDRPicID(aus[0], 4)
	if err3 != nil || err4 != nil {
		return nil, errors.New("card picture header unreadable")
	}
	return withLevel([][]byte{a, b4}, level), nil
}

// withIDRPicID: the access unit with this idr_pic_id in its IDR slices, the bits after it moved along (CAVLC
// pictures: nothing in the slice is byte aligned)
func withIDRPicID(au []byte, id int) ([]byte, error) {
	fnBits := -1
	var out []byte
	for _, nal := range nalUnits(au) {
		if len(nal) == 0 {
			continue
		}
		out = append(out, 0, 0, 0, 1)
		switch nal[0] & 0x1f {
		case 7:
			r := &bitReader{b: unescape(nal[1:])}
			switch r.u(8) {
			case 66, 77, 88:
			default:
				return nil, errors.New("profile")
			}
			r.u(16)
			r.ue()
			fnBits = int(r.ue()) + 4
		case 5:
			if fnBits < 0 {
				return nil, errors.New("no SPS")
			}
			rb := unescape(nal[1:])
			r := &bitReader{b: rb}
			r.ue()
			r.ue()
			r.ue()
			r.u(fnBits)
			from := r.pos
			r.ue()
			to := r.pos
			stop := len(rb)*8 - 1
			for stop >= 0 && rb[stop/8]>>(7-stop%8)&1 == 0 {
				stop--
			}
			if stop < to {
				return nil, errors.New("slice")
			}
			var w bitWriter
			w.copy(rb, 0, from)
			w.ue(id)
			w.copy(rb, to, stop)
			w.bit(1)
			for w.n%8 != 0 {
				w.bit(0)
			}
			out = append(out, nal[0])
			out = append(out, escapeRBSP(w.b)...)
			continue
		}
		out = append(out, nal...)
	}
	return out, nil
}

type bitWriter struct {
	b []byte
	n int
}

func (w *bitWriter) bit(v byte) {
	if w.n%8 == 0 {
		w.b = append(w.b, 0)
	}
	w.b[len(w.b)-1] |= (v & 1) << (7 - w.n%8)
	w.n++
}

func (w *bitWriter) copy(src []byte, from, to int) {
	for i := from; i < to; i++ {
		w.bit(src[i/8] >> (7 - i%8))
	}
}

func (w *bitWriter) ue(v int) {
	v++
	z := 0
	for x := v; x > 1; x >>= 1 {
		z++
	}
	for i := 0; i < z; i++ {
		w.bit(0)
	}
	for i := z; i >= 0; i-- {
		w.bit(byte(v >> i))
	}
}

// escapeRBSP: emulation prevention bytes put back
func escapeRBSP(b []byte) []byte {
	out := make([]byte, 0, len(b)+len(b)/64)
	zeros := 0
	for _, c := range b {
		if zeros >= 2 && c <= 3 {
			out = append(out, 3)
			zeros = 0
		}
		out = append(out, c)
		if c == 0 {
			zeros++
		} else {
			zeros = 0
		}
	}
	return out
}

// cardYUV: the card scaled into the picture (I420), sample aspect ratio taken into account
func cardYUV(img *image.NRGBA, w, h, sarW, sarH int) []byte {
	iw, ih := img.Rect.Dx(), img.Rect.Dy()
	// the card's box in picture samples: as wide as possible, its own proportions on the screen
	dispW := float64(w) * float64(sarW) / float64(sarH)
	bw, bh := dispW, dispW*float64(ih)/float64(iw)
	if bh > float64(h) {
		bh, bw = float64(h), float64(h)*float64(iw)/float64(ih)
	}
	bwS := int(bw * float64(sarH) / float64(sarW))
	bhS := int(bh)
	x0, y0 := (w-bwS)/2, (h-bhS)/2
	hd := h >= 720
	conv := func(r, g, b float64) (byte, byte, byte) {
		var y, u, v float64
		if hd {
			y = 16 + 0.1826*r + 0.6142*g + 0.0620*b
			u = 128 - 0.1006*r - 0.3386*g + 0.4392*b
			v = 128 + 0.4392*r - 0.3989*g - 0.0403*b
		} else {
			y = 16 + 0.2568*r + 0.5041*g + 0.0979*b
			u = 128 - 0.1482*r - 0.2910*g + 0.4392*b
			v = 128 + 0.4392*r - 0.3678*g - 0.0714*b
		}
		return clamp8(y), clamp8(u), clamp8(v)
	}
	bg := img.Pix[0:4]
	bgY, bgU, bgV := conv(float64(bg[0]), float64(bg[1]), float64(bg[2]))
	out := make([]byte, w*h*3/2)
	yp, up, vp := out[:w*h], out[w*h:w*h+w*h/4], out[w*h+w*h/4:]
	sample := func(x, y int) (float64, float64, float64) {
		fx := (float64(x-x0) + 0.5) * float64(iw) / float64(bwS)
		fy := (float64(y-y0) + 0.5) * float64(ih) / float64(bhS)
		sx, sy := min(max(int(fx), 0), iw-1), min(max(int(fy), 0), ih-1)
		o := sy*img.Stride + sx*4
		p := img.Pix[o : o+4]
		a := float64(p[3]) / 255
		return float64(p[0])*a + float64(bg[0])*(1-a), float64(p[1])*a + float64(bg[1])*(1-a), float64(p[2])*a + float64(bg[2])*(1-a)
	}
	inside := func(x, y int) bool { return x >= x0 && x < x0+bwS && y >= y0 && y < y0+bhS }
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if inside(x, y) {
				r, g, b := sample(x, y)
				yp[y*w+x], _, _ = conv(r, g, b)
			} else {
				yp[y*w+x] = bgY
			}
		}
	}
	for y := 0; y < h/2; y++ {
		for x := 0; x < w/2; x++ {
			if inside(2*x, 2*y) {
				r, g, b := sample(2*x, 2*y)
				_, up[y*w/2+x], vp[y*w/2+x] = conv(r, g, b)
			} else {
				up[y*w/2+x], vp[y*w/2+x] = bgU, bgV
			}
		}
	}
	return out
}

func clamp8(v float64) byte {
	switch {
	case v < 0:
		return 0
	case v > 255:
		return 255
	}
	return byte(v + 0.5)
}

// cardSegment: an HLS segment for this viewer, with the card in place of the picture while it shows
func (s *hlsSess) cardSegment(h *Hub, b []byte) []byte {
	return s.cardHLS(b, func(j *cardJob) *cardState { return newCardState(h, j) }, nil)
}

// cardDashSegment: a video segment of a DASH channel's HLS rendition (its own tables; variants differ in size)
func (s *hlsSess) cardDashSegment(b []byte) []byte {
	mk := func(j *cardJob) *cardState {
		pmt, vpid := tsLayout(b)
		return cardStateFor(j, pmt, vpid, func(v int) []byte { return spsIn(b, v) })
	}
	refit := func(cs *cardState) {
		if pmt, _ := tsLayout(b); pmt != nil {
			if _, v := pmtVideo(pmt); v >= 0 {
				cs.vpid = v
			}
		}
		if sps := spsIn(b, cs.vpid); sps != nil {
			cs.fit(sps)
		}
	}
	return s.cardHLS(b, mk, refit)
}

func (s *hlsSess) cardHLS(b []byte, mk func(*cardJob) *cardState, refit func(*cardState)) []byte {
	s.cardMu.Lock()
	defer s.cardMu.Unlock()
	if j := s.c.cardFor(&s.cardSeen); j != nil {
		if s.card != nil {
			j.count("busy")
		} else if s.card = mk(j); s.card != nil {
			s.card.hls = true
		}
	} else if s.card != nil && refit != nil {
		refit(s.card)
	}
	if s.card == nil {
		return b
	}
	s.card.ready(2 * time.Second) // a segment can wait for the picture: the card starts on it
	out := append([]byte(nil), s.card.filter(append([]byte(nil), b...))...)
	if s.card.done {
		s.card = nil
	}
	return out
}

// leadDone: a renewal card waits until the viewer had s.lead of the channel, on its clock from his first picture
func (s *cardState) leadDone(pkt []byte) bool {
	if s.lead <= 0 {
		return true
	}
	ts, ok := pesTime(pkt)
	switch {
	case !ok:
		return false
	case s.firstTS < 0 || ts < s.firstTS-90000:
		s.firstTS = ts
		return false
	case ts-s.firstTS > 60*90000: // the channel's clock jumped
		return true
	}
	return ts-s.firstTS >= s.lead
}

// over: the card had its seconds (a renewal card: on the channel's clock, as the viewer sees it)
func (s *cardState) over(pkt []byte) bool {
	if s.untilTS <= 0 || s.now().After(s.until.Add(cardMaxExtra)) {
		return s.now().After(s.until)
	}
	ts, ok := pesTime(pkt)
	return ok && (ts >= s.untilTS || ts < s.untilTS-int64(s.job.secs+30)*90000)
}

// idle: nothing left to change in this viewer's bytes
func (s *cardState) idle() bool { return s.done && s.delta == 0 && len(s.carry) == 0 }

// next: another card for a viewer whose video counters are already renumbered (the renumbering goes on)
func (s *cardState) next(h *Hub, j *cardJob) *cardState {
	n := newCardState(h, j)
	if n == nil || s == nil {
		return n
	}
	if !s.done {
		j.count("busy")
		return s
	}
	n.delta, n.carry, n.last = s.delta, s.carry, s.last
	return n
}

// cardFor: the card on this connection that this viewer (a TS pump, an HLS session) has not had yet: every player
// sharing the connection (same line, address and channel) gets it once, while it is fresh
func (c *conn) cardFor(seen *int64) *cardJob {
	if c == nil {
		return nil
	}
	j := c.card.Load()
	if j == nil || j.id == *seen || time.Since(j.added) > cardPendTTL || time.Now().Before(j.start) {
		return nil
	}
	*seen = j.id
	return j
}
