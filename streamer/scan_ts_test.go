package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// an MPEG-TS source is scanned with empty lists, never null: the Map tab went blank on null (GitHub #9)
func TestScanTSSourceLists(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(bytes.Repeat([]byte{0x47, 0x1f, 0xff, 0x10}, 47*20))
	}))
	defer src.Close()
	b, _ := json.Marshal(map[string]any{"sources": []string{src.URL + "/live.ts"}})
	rec := httptest.NewRecorder()
	handleTracks(rec, httptest.NewRequest("POST", "/tracks", bytes.NewReader(b)))
	out := rec.Body.String()
	var r map[string]any
	if err := json.Unmarshal([]byte(out), &r); err != nil || r["ok"] != true || r["kind"] != "ts" {
		t.Fatalf("scan: %s", out)
	}
	for _, k := range []string{"video", "audio", "subs"} {
		if _, ok := r[k].([]any); !ok || strings.Contains(out, `"`+k+`":null`) {
			t.Fatalf("%s is not a list: %s", k, out)
		}
	}
}
