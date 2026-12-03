package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHandleLsAndFlatScan(t *testing.T) {
	d := t.TempDir()
	for _, f := range []string{"a.mkv", "a.fr.srt", "notes.txt", ".hidden.mkv", "sub/b.mp4"} {
		os.MkdirAll(filepath.Dir(filepath.Join(d, f)), 0o755)
		os.WriteFile(filepath.Join(d, f), []byte("x"), 0o644)
	}
	w := httptest.NewRecorder()
	handleLs(w, httptest.NewRequest("POST", "/ls", strings.NewReader(`{"path":"`+d+`"}`)))
	var ls struct {
		Parent string    `json:"parent"`
		Dirs   []lsEntry `json:"dirs"`
		Files  []lsEntry `json:"files"`
	}
	json.Unmarshal(w.Body.Bytes(), &ls)
	if len(ls.Dirs) != 1 || ls.Dirs[0].Name != "sub" || len(ls.Files) != 2 || ls.Files[0].Kind != "sub" || ls.Files[1].Kind != "video" || ls.Parent != filepath.Dir(d) {
		t.Fatalf("ls: %s", w.Body.String())
	}
	w = httptest.NewRecorder()
	handleLs(w, httptest.NewRequest("POST", "/ls", strings.NewReader(`{"path":"rel"}`)))
	if w.Code != 400 {
		t.Fatalf("relative path: %d", w.Code)
	}
	count := func(flat bool) int {
		w := httptest.NewRecorder()
		b, _ := json.Marshal(map[string]any{"path": d, "flat": flat})
		handleScan(w, httptest.NewRequest("POST", "/scan", strings.NewReader(string(b))))
		var r struct {
			Files []scanFile `json:"files"`
		}
		json.Unmarshal(w.Body.Bytes(), &r)
		return len(r.Files)
	}
	if n, m := count(true), count(false); n != 1 || m != 2 {
		t.Fatalf("flat %d, recursive %d", n, m)
	}
}
