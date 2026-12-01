package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

// a viewer cannot pass itself off as another address, country, load balancer or the engine to the panel
func TestPanelRelayNoSpoof(t *testing.T) {
	got := make(chan http.Header, 2)
	panel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r.Header.Clone()
	}))
	defer panel.Close()
	pu, _ := url.Parse(panel.URL)
	edge := httptest.NewServer(panelProxy(pu))
	defer edge.Close()
	forged := map[string]string{
		"X-Real-IP": "203.0.113.9", "X-Np-Viewer": "203.0.113.9", "CF-Connecting-IP": "203.0.113.9",
		"X-Np-Cc": "XX", "X-Np-Asn": "64500", "X-Np-Net": "res",
		"X-Np-Key": "forged", "X-Np-Link-Fp": "forged",
	}
	for _, path := range []string{"/api/admin/users", "/internal/stream_event"} {
		req, _ := http.NewRequest("GET", edge.URL+path, nil)
		for k, v := range forged {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		h := <-got
		if ip := h.Get("X-Real-IP"); ip != "127.0.0.1" {
			t.Errorf("%s: X-Real-IP %q reached the panel, want the socket address", path, ip)
		}
		if h.Get("X-Np-Cc") == "XX" || h.Get("X-Np-Asn") == "64500" || h.Get("X-Np-Net") == "res" {
			t.Errorf("%s: forged country / network reached the panel: %v", path, h)
		}
		if h.Get("X-Np-Link-Fp") != "" {
			t.Errorf("%s: forged link certificate reached the panel", path)
		}
		if path != "/internal/stream_event" && h.Get("X-Np-Key") != "" {
			t.Errorf("%s: internal key header reached a public route", path)
		}
	}
}
