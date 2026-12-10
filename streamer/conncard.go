package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Status videos > Too many connections: the admin's card instead of the video when he wants (shown exactly where
// XC VM shows its "connected" video). Like the video, one card for everybody: made ahead once per text where viewers
// are (renewTick; the main of a cluster makes none, its refused viewers are sent to a load balancer), a 10 s still
// clip with silent sound played like the video (TS loop, HLS, movies once).

type connCardDef struct {
	On    bool   `json:"on"`
	Title string `json:"title"`
	Body  string `json:"body"`
	Style string `json:"style"`
}

const connCardSecs = 10

var (
	connCardMu  sync.Mutex
	connCardKey string
	connCardC   *clip
)

// serveStatus: the status clip of a refused viewer, the card for too many connections when the admin chose it
func serveStatus(w http.ResponseWriter, r *http.Request, kind, fmtx string) bool {
	if kind == "connections" && cfg().ConnCard.On && statusVideo(kind) != nil {
		if c, key := connCard(); c != nil {
			return serveClip(w, r, kind, c, "/nexvideo/connections.ts?c="+key, fmtx, nil)
		}
	}
	return serveVideo(w, r, kind, fmtx)
}

// connCard: the card of the admin's current words, made once (now if it was not made ahead)
func connCard() (*clip, string) {
	s := cfg()
	t := cardText{Title: s.ConnCard.Title, Body: s.ConnCard.Body, Style: s.ConnCard.Style, Brand: s.Brand}
	b, _ := json.Marshal(t)
	sum := sha256.Sum256(b)
	key := hex.EncodeToString(sum[:8])
	connCardMu.Lock()
	defer connCardMu.Unlock()
	if connCardC == nil || connCardKey != key {
		c, err := cardClip(t)
		if err != nil {
			return nil, ""
		}
		connCardKey, connCardC = key, c
	}
	return connCardC, connCardKey
}

// connCardTick (each minute, and when the settings change): made ahead on a server with viewers, dropped elsewhere
func connCardTick() {
	if !cfg().ConnCard.On || connCount() == 0 {
		connCardMu.Lock()
		connCardKey, connCardC = "", nil
		connCardMu.Unlock()
		return
	}
	connCard()
}

// cardClip: the card as a 1280x720 H.264 still (a keyframe every 0.2 s) with silent AAC, connCardSecs long
func cardClip(t cardText) (*clip, error) {
	aus, err := encodeCard(renderCard(t), cardW, cardH, 1, 1, 31)
	if err != nil {
		return nil, err
	}
	m := newTSMux([]*mp4Track{{kind: "vide", codec: "avc", raw: true}, {kind: "soun", codec: "aac", raw: true, asc: []byte{0x11, 0x90}}})
	v, a := m.streams[0], m.streams[1]
	const t0 = 90000 // the PCR runs pcrDelay behind: never below 0
	var ss []muxSample
	for i := 0; i < connCardSecs*90000/cardFrameStep; i++ {
		ts := t0 + int64(i)*cardFrameStep
		ss = append(ss, muxSample{st: v, pts: ts, dts: ts, data: aus[i%len(aus)], key: true})
	}
	sil, _ := silence(a, t0, t0+connCardSecs*90000)
	m.write(append(ss, sil...))
	data := m.take()
	return &clip{data: data, dur: tsDuration(data)}, nil
}

// GET /nexstatus/<payload>.<mac>.<ts|m3u8|vod>: a viewer the main refused for too many connections, sent here by it (the
// main never plays status videos or cards when it has load balancers); signed by the main with this server's key
func serveNexStatus(w http.ResponseWriter, r *http.Request, name string) {
	parts := strings.Split(name, ".")
	if len(parts) != 3 {
		http.NotFound(w, r)
		return
	}
	mac := hmac.New(sha256.New, []byte(curKey()))
	mac.Write([]byte(parts[0]))
	want, err := hex.DecodeString(parts[1])
	raw, err2 := base64.RawURLEncoding.DecodeString(parts[0])
	var p struct {
		K string `json:"k"`
		E int64  `json:"e"`
	}
	if err != nil || err2 != nil || curKey() == "" || !hmac.Equal(mac.Sum(nil), want) || json.Unmarshal(raw, &p) != nil ||
		p.K != "connections" || p.E < time.Now().Unix() {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	fmtx := parts[2]
	if fmtx != "ts" && fmtx != "m3u8" && fmtx != "vod" {
		http.NotFound(w, r)
		return
	}
	if !serveStatus(w, r, p.K, fmtx) {
		http.Error(w, "line already in use from another IP", http.StatusForbidden)
	}
}
