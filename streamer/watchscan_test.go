package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// a file dated in the future (2098, kept by a copy) is settled; one changed just now is still being copied
func TestScanFutureDateNotWriting(t *testing.T) {
	d := t.TempDir()
	for name, mt := range map[string]time.Time{"future.mkv": time.Date(2098, 1, 1, 0, 0, 0, 0, time.UTC), "new.mkv": time.Now(), "old.mkv": time.Now().Add(-time.Hour)} {
		p := filepath.Join(d, name)
		os.WriteFile(p, []byte("x"), 0o644)
		os.Chtimes(p, mt, mt)
	}
	w := httptest.NewRecorder()
	handleScan(w, httptest.NewRequest("POST", "/scan", strings.NewReader(`{"path":"`+d+`"}`)))
	var r struct {
		Files []scanFile `json:"files"`
	}
	json.Unmarshal(w.Body.Bytes(), &r)
	got := map[string]bool{}
	for _, f := range r.Files {
		got[filepath.Base(f.Path)] = f.Writing
	}
	if len(got) != 3 || got["future.mkv"] || !got["new.mkv"] || got["old.mkv"] {
		t.Fatalf("writing flags: %v", got)
	}
}

// a file the engine may not read says so (the panel tells the admin to give read access), and is read again once allowed
func TestSniffPermissionDenied(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads every file")
	}
	p := filepath.Join(t.TempDir(), "locked.mkv")
	os.WriteFile(p, fakeMKV("matroska", 720, 100), 0o600)
	os.Chmod(p, 0)
	if s := sniffCached(p); s.State != "unreadable" || s.Error != "denied" {
		t.Fatalf("no read permission: %+v", s)
	}
	os.Chmod(p, 0o644)
	if s := sniffCached(p); s.State != "ok" || s.Container != "mkv" {
		t.Fatalf("readable after the chmod (same date): %+v", s)
	}
}
