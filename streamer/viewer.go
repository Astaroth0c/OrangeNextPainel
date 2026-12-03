package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

// a module's channel (source module://ID/path): the module's program on this server makes the stream for each viewer and
// is told who is watching (X-Np-Viewer); the line's connection rules apply as for any channel
var viewerClient = &http.Client{Transport: &http.Transport{Proxy: nil, ResponseHeaderTimeout: 45 * time.Second, DisableCompression: true}}

func serveViewer(w http.ResponseWriter, r *http.Request, res *AuthResult, user string, isHLS bool) {
	// the panel gives only the module's own address on this server; anything else is refused
	if !strings.HasPrefix(res.Content.Viewer, "http://127.0.0.1:") {
		http.Error(w, "stream unavailable", http.StatusServiceUnavailable)
		return
	}
	// one stream per viewer: an HLS request plays the same channel as MPEG-TS
	if isHLS {
		u := strings.TrimSuffix(r.URL.Path, ".m3u8") + ".ts"
		if r.URL.RawQuery != "" {
			u += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, u, http.StatusFound)
		return
	}
	c := acquire(res, 3*time.Second)
	defer c.release()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go func() {
		select {
		case <-c.kill:
			cancel()
		case <-ctx.Done():
		}
	}()
	req, _ := http.NewRequestWithContext(ctx, "GET", res.Content.Viewer, nil)
	who, _ := json.Marshal(map[string]any{"username": user, "line_id": res.LineID, "channel_id": res.Content.ID, "ip": clientIP(r)})
	req.Header.Set("X-Np-Module-Secret", res.Content.ViewerKey)
	req.Header.Set("X-Np-Viewer", string(who))
	resp, err := viewerClient.Do(req)
	if err != nil {
		http.Error(w, "stream unavailable", http.StatusServiceUnavailable)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		http.Error(w, "stream unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "video/mp2t")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "close")
	w.WriteHeader(http.StatusOK)
	o := out(w, liveIdle, c.kill)
	buf := getBuf(188 * 700)
	defer putBuf(buf)
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := o.Write(buf[:n]); werr != nil {
				return
			}
		}
		if err != nil {
			return
		}
	}
}
