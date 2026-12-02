package main

import (
	"bufio"
	"encoding/json"
	"net/url"
	"os"
	"testing"
)

// false-positive check on real data (run on a server, data never printed): NP_WAF_CORPUS = JSON lines
// {"t":"line","id":1,"u":"user","p":"pass"} or {"t":"ua","v":"agent"}; every real line and player must pass untouched
func TestWafCorpus(t *testing.T) {
	path := os.Getenv("NP_WAF_CORPUS")
	if path == "" {
		t.Skip("NP_WAF_CORPUS not set")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	s := wafTestSettings()
	var lines, uas, bad int
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var e struct {
			T, U, P, V string
			ID         int64
		}
		if json.Unmarshal(sc.Bytes(), &e) != nil {
			continue
		}
		switch e.T {
		case "line":
			lines++
			u, p, qu, qp := url.PathEscape(e.U), url.PathEscape(e.P), url.QueryEscape(e.U), url.QueryEscape(e.P)
			for name, target := range map[string]string{
				"live": "/live/" + u + "/" + p + "/1.ts", "short": "/" + u + "/" + p + "/1.ts", "movie": "/movie/" + u + "/" + p + "/1.mkv",
				"api": "/player_api.php?username=" + qu + "&password=" + qp + "&action=get_live_streams",
				"m3u": "/get.php?username=" + qu + "&password=" + qp + "&type=m3u_plus&output=ts", "epg": "/xmltv.php?username=" + qu + "&password=" + qp,
			} {
				if kind, rule, _ := wafInspect(wafReq("GET", target, "IPTVSmartersPro", nil, ""), s); kind != "" {
					bad++
					t.Errorf("line #%d (%s URL): flagged %s / %s", e.ID, name, kind, rule)
				}
			}
		case "ua":
			uas++
			if kind, rule, m := wafInspect(wafReq("GET", "/player_api.php?username=x&password=y", e.V, nil, ""), s); kind != "" {
				bad++
				t.Errorf("player %q: flagged %s / %s on %q", e.V, kind, rule, m)
			}
		}
	}
	t.Logf("checked %d real lines (6 URL kinds each) and %d real players: %d flagged", lines, uas, bad)
}
