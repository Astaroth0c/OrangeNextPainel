package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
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
	mac := hmac.New(sha256.New, []byte(curKey()))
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
	if v := r.URL.Query().Get("watch"); v != "" { // the child tells whether anyone watches the channel there
		beaconSet(id, child, v == "1")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	c, err := streamCfg(id)
	if err != nil || !c.Enabled || !onNode(c) || c.halted() {
		http.Error(w, "channel not on this server", http.StatusNotFound)
		return
	}
	h := getHub(id, c)
	h.lastUse.Store(time.Now().Unix())
	h.join()
	h.relays.Add(1)
	defer func() { h.leave(); h.relays.Add(-1) }()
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

// beacons: what each child server relaying a channel last told (anyone watching there), for "stay on the backup while
// viewers watch": a 24/7 relay nobody watches on the child does not hold the channel on its backup
type beaconKey struct{ hub, child int64 }

type beacon struct {
	watched bool
	at      time.Time
}

var (
	beaconMu    sync.Mutex
	beacons     = map[beaconKey]beacon{}
	beaconPurge time.Time
)

func beaconSet(hub, child int64, watched bool) {
	beaconMu.Lock()
	defer beaconMu.Unlock()
	now := time.Now()
	beacons[beaconKey{hub, child}] = beacon{watched, now}
	if now.Sub(beaconPurge) > time.Minute {
		beaconPurge = now
		for k, b := range beacons {
			if now.Sub(b.at) > 2*time.Minute {
				delete(beacons, k)
			}
		}
	}
}

// relayWatched: a child relaying the channel counts as watching unless it told it has nobody (its last word, < 25 s);
// a child that never told (older engine, or just connected) counts as watching
func (h *Hub) relayWatched() bool {
	n := int(h.relays.Load())
	if n <= 0 {
		return false
	}
	beaconMu.Lock()
	defer beaconMu.Unlock()
	told := 0
	for k, b := range beacons {
		if k.hub == h.id && time.Since(b.at) < 25*time.Second {
			if b.watched {
				return true
			}
			told++
		}
	}
	return told < n
}

// relayBeacon: a child pulling the channel from its parent tells it whether anyone watches here, at once when it
// changes and every 10 s; an older parent (no 204) is not asked again for this connection
func (h *Hub) relayBeacon(ctx context.Context, src string, c *Content) {
	sep := "?"
	if strings.Contains(src, "?") {
		sep = "&"
	}
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	last, at := -1, time.Time{}
	for {
		v := 0
		if h.watched() {
			v = 1
		}
		if v != last || time.Since(at) >= 10*time.Second {
			at = time.Now()
			switch beaconSend(ctx, src+sep+"watch="+strconv.Itoa(v), c) {
			case http.StatusNoContent:
				last = v
			case 0: // not reached: told again at the next round
			default:
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func beaconSend(ctx context.Context, u string, c *Content) int {
	rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := newUpstreamReq("GET", u, c)
	if err != nil {
		return 0
	}
	resp, err := chanClient(c.Proxy, c.ID).Do(req.WithContext(rctx))
	if err != nil {
		return 0
	}
	resp.Body.Close()
	return resp.StatusCode
}
