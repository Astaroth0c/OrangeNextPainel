package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// an API call (POST form) sent to a load balancer's address is sent on to the panel with its method and body
func TestLBRedirectKeepsPost(t *testing.T) {
	prevLB, prevBase := isLB, panelBase.Load()
	u := "http://panel.example"
	isLB = true
	panelBase.Store(&u)
	defer func() { isLB = prevLB; panelBase.Store(prevBase) }()
	h := edge(http.NotFoundHandler())
	for _, c := range []struct {
		method string
		code   int
	}{{"POST", http.StatusTemporaryRedirect}, {"GET", http.StatusFound}} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(c.method, "/trial_api?action=info", strings.NewReader("api_key=k")))
		if rec.Code != c.code || rec.Header().Get("Location") != u+"/trial_api?action=info" {
			t.Fatalf("%s: %d %q", c.method, rec.Code, rec.Header().Get("Location"))
		}
	}
}
