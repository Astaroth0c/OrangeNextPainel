package main

import "testing"

func TestXCAccountPathsAreNotStreams(t *testing.T) {
	for _, p := range [][]string{{"epg", "user", "12345"}, {"playlist", "user", "12345"}, {"player_api", "user", "12345"}} {
		if !reserved[p[0]] {
			t.Fatalf("/%s/U/P must not be read as a /U/P/id stream", p[0])
		}
		if !floodPath(p) || !floodPath(append(p, "gz")) {
			t.Fatalf("/%s must keep the request limits of the other app APIs", p[0])
		}
	}
	if !floodPath([]string{"user", "pass", "10"}) || reserved["user"] {
		t.Fatal("short /U/P/id streams must keep working")
	}
}
