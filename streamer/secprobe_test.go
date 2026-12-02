package main

import (
	"net"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

func TestSecProbeListen(t *testing.T) {
	tcp := `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000   113        0 1 1
   1: 00000000:18EB 00000000:0000 0A 00000000:00000000 00:00000000 00000000   999        0 2 1
   2: 0100007F:6365 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 3 1
   3: 0E01A8C0:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4 1
   4: 00000000:1538 0100007F:9C40 01 00000000:00000000 00:00000000 00000000     0        0 5 1
   5: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 6 1`
	tcp6 := `  sl  local_address                         remote_address                        st
   0: 00000000000000000000000001000000:18EB 00000000000000000000000000000000:0000 0A
   1: 00000000000000000000000000000000:1111 00000000000000000000000000000000:0000 0A
   2: 0000000000000000FFFF00000100007F:0CEA 00000000000000000000000000000000:0000 0A`
	want := map[int]bool{5432: true, 6379: true, 25445: true, 3306: true, 4369: true}
	seen := map[int]bool{}
	publicListen(tcp, want, seen)
	publicListen(tcp6, want, seen)
	// 5432 only on loopback (its other line is a connection, not a listen), 25445 loopback, 6379 all interfaces,
	// 3306 on a private address, 4369 on every IPv6 address, 22 not asked for
	if got := sortedPorts(seen); !reflect.DeepEqual(got, []int{3306, 4369, 6379}) {
		t.Fatalf("listen = %v", got)
	}
}

func TestSecProbeDial(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	open, _ := strconv.Atoi(ln.Addr().String()[strings.LastIndex(ln.Addr().String(), ":")+1:])
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	cp, _ := strconv.Atoi(closed.Addr().String()[strings.LastIndex(closed.Addr().String(), ":")+1:])
	closed.Close()
	if got := dialable("127.0.0.1", []int{open, cp, 0, 70000}); !reflect.DeepEqual(got, []int{open}) {
		t.Fatalf("open = %v, want [%d]", got, open)
	}
	// names are refused (no lookups, no use as a relay towards a host name)
	w := httptest.NewRecorder()
	handleSecProbe(w, httptest.NewRequest("POST", "/sec_probe", strings.NewReader(`{"host":"localhost","ports":[`+strconv.Itoa(open)+`]}`)))
	if !strings.Contains(w.Body.String(), `"open":[]`) {
		t.Fatalf("host name dialed: %s", w.Body.String())
	}
	w = httptest.NewRecorder()
	handleSecProbe(w, httptest.NewRequest("POST", "/sec_probe", strings.NewReader(`{"ports":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33]}`)))
	if w.Code != 400 {
		t.Fatalf("too many ports accepted: %d", w.Code)
	}
}
