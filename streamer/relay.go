package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// server tree: a child server pulls the channel from this server at /relay/{id}/{child}/{token}.ts
// token = hex(HMAC-SHA256(this server's key, "relay:{id}:{child}")), computed by the panel
func serveRelay(w http.ResponseWriter, r *http.Request, idS, childS, tokS string) {
	id, err := strconv.ParseInt(idS, 10, 64)
	child, err2 := strconv.ParseInt(childS, 10, 64)
	if err != nil || err2 != nil {
		http.NotFound(w, r)
		return
	}
	mac := hmac.New(sha256.New, []byte(key))
	fmt.Fprintf(mac, "relay:%d:%d", id, child)
	if !hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(strings.TrimSuffix(tokS, ".ts"))) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	// a child server with an encrypted link pulls the channel only through it (its own certificate), once this server
	// has its own certificate to answer on the link
	if pin := cfg().LinkPins[childS]; pin != "" && linkState().cert != nil && !samePin(linkFP(r), pin) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	c, err := streamCfg(id)
	if err != nil || !c.Enabled || !onNode(c) || c.halted() {
		http.Error(w, "channel not on this server", http.StatusNotFound)
		return
	}
	h := getHub(id, c)
	h.lastUse.Store(time.Now().Unix())
	h.viewers.Add(1)
	h.relays.Add(1)
	defer func() { h.viewers.Add(-1); h.relays.Add(-1) }()
	w.Header().Set("Content-Type", "video/mp2t")
	w.Header().Set("Cache-Control", "no-store")
	if !waitFirst(r, h, nil) {
		if h.hardDown() {
			http.Error(w, "stream down: the source refuses", http.StatusNotFound)
			return
		}
		http.Error(w, "stream unavailable", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(200)
	pumpTS(w, r, h, nil, &tsHand{relay: true})
}
