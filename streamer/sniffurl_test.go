package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestSniffURL(t *testing.T) {
	mp4 := append([]byte{0, 0, 0, 0x18}, []byte("ftypisom\x00\x00\x02\x00isomiso2")...)
	mkv := []byte{0x1A, 0x45, 0xDF, 0xA3, 0xA3, 0x42, 0x86, 0x81, 0x01, 0x42, 0xF7, 0x81, 0x01, 0x42, 0xF2, 0x81, 0x04, 0x42, 0xF3, 0x81, 0x08,
		0x42, 0x82, 0x88, 'm', 'a', 't', 'r', 'o', 's', 'k', 'a', 0x42, 0x87, 0x81, 0x04, 0x42, 0x85, 0x81, 0x02,
		0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF}
	ts := bytes.Repeat(append([]byte{0x47}, make([]byte, 187)...), 4)
	files := map[string][]byte{"/a": mp4, "/b": mkv, "/c": ts, "/d": []byte("<html>not found</html>")}
	var gotRange string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotRange = r.Header.Get("Range")
		b, ok := files[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Write(b)
	}))
	defer srv.Close()
	for p, want := range map[string]string{"/a": "mp4", "/b": "mkv", "/c": "ts", "/d": "", "/missing": ""} {
		got := sniffURL(srv.URL + p)
		if got.Container != want {
			t.Errorf("%s: container %q, want %q", p, got.Container, want)
		}
		if want == "" && got.State != "unreadable" {
			t.Errorf("%s: state %q, want unreadable", p, got.State)
		}
	}
	if gotRange != "bytes=0-65535" {
		t.Errorf("range header %q", gotRange)
	}
}

func TestHandleTitles(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Fripe et Pouille (1990) [tvdbid-321112]")
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, ".titles.json"), []byte(`{"S01E01": "Le bateau", "S02E05": "La fête"}`), 0o644)
	call := func(d string) map[string]string {
		b, _ := json.Marshal(map[string]string{"dir": d})
		rec := httptest.NewRecorder()
		handleTitles(rec, httptest.NewRequest("POST", "/titles", bytes.NewReader(b)))
		var out struct {
			Titles map[string]string `json:"titles"`
		}
		json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Titles
	}
	if got := call(dir); got["S02E05"] != "La fête" || got["S01E01"] != "Le bateau" {
		t.Errorf("titles = %v", got)
	}
	if got := call("relative/dir"); len(got) != 0 {
		t.Errorf("relative dir read: %v", got)
	}
	if got := call(t.TempDir()); len(got) != 0 {
		t.Errorf("no file: %v", got)
	}
}
