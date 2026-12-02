package main

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestNetGuardDest(t *testing.T) {
	t.Setenv("NP_CTRL_ADDR", "127.0.0.1:25777")
	for _, c := range []struct {
		ip   string
		port int
		want bool
	}{
		{"169.254.169.254", 80, true}, {"fe80::1", 80, true}, {"100.100.100.200", 80, true}, {"fd00:ec2::254", 80, true},
		{"127.0.0.1", 5432, true}, {"127.0.0.1", 6390, true}, {"127.0.0.1", 25500, true}, {"::1", 25501, true}, {"0.0.0.0", 6379, true},
		{"127.0.0.1", 25777, true}, {"::ffff:127.0.0.1", 5432, true},
		{"127.0.0.1", 18081, false}, {"127.0.0.1", 8098, false}, {"192.168.1.20", 8080, false}, {"10.0.0.5", 5432, false},
		{"8.8.8.8", 443, false}, {"203.0.113.9", 25461, false},
	} {
		if got := blockedDest(net.ParseIP(c.ip), c.port); got != c.want {
			t.Errorf("%s:%d blocked=%v want %v", c.ip, c.port, got, c.want)
		}
	}
}

// the source client really refuses a private service of this server, and still reaches an ordinary local source
func TestNetGuardClient(t *testing.T) {
	ok := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) }))
	defer ok.Close()
	if r, err := client("").Get(ok.URL); err != nil || r.StatusCode != 200 {
		t.Fatalf("ordinary local source refused: %v", err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, p, _ := net.SplitHostPort(ln.Addr().String())
	n, _ := strconv.Atoi(p)
	privatePorts[n] = true
	defer delete(privatePorts, n)
	if _, err := client("").Get("http://127.0.0.1:" + p + "/"); err == nil || !strings.Contains(err.Error(), "private service") {
		t.Fatalf("private service reached: %v", err)
	}
}
