package main

// sources, provider downloads and probes go wherever an admin points them (private or local sources included),
// except to this server's private services (database, Valkey, panel, engine control) and the cloud metadata address

import (
	"errors"
	"net"
	"os"
	"strconv"
	"sync"
	"syscall"
	"time"
)

var errPrivateDest = errors.New("address refused: a private service of this server or the cloud metadata address")

var privatePorts = map[int]bool{5432: true, 6379: true, 6390: true, 3306: true, 27017: true, 4369: true, 25500: true, 25501: true, 25599: true}

var (
	metaIPs = []net.IP{net.ParseIP("100.100.100.200"), net.ParseIP("fd00:ec2::254")}
	ownMu   sync.Mutex
	ownIPs  []net.IP
	ownAt   time.Time
)

// net.Dialer.Control: runs on the resolved address, so redirects and DNS answers are checked too
func guardDial(_, address string, _ syscall.RawConn) error {
	host, ps, err := net.SplitHostPort(address)
	if err != nil {
		return nil
	}
	port, _ := strconv.Atoi(ps)
	if ip := net.ParseIP(host); ip != nil && blockedDest(ip, port) {
		return errPrivateDest
	}
	return nil
}

func blockedDest(ip net.IP, port int) bool {
	if v4 := ip.To4(); v4 != nil {
		ip = v4
	}
	if ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	for _, m := range metaIPs {
		if ip.Equal(m) {
			return true
		}
	}
	if !privatePorts[port] && port != ctrlPortNum() {
		return false
	}
	return ip.IsLoopback() || ip.IsUnspecified() || isOwnIP(ip)
}

func ctrlPortNum() int {
	_, p, _ := net.SplitHostPort(os.Getenv("NP_CTRL_ADDR"))
	n, _ := strconv.Atoi(p)
	return n
}

func isOwnIP(ip net.IP) bool {
	ownMu.Lock()
	defer ownMu.Unlock()
	if time.Since(ownAt) > 5*time.Minute {
		ownIPs, ownAt = nil, time.Now()
		if as, err := net.InterfaceAddrs(); err == nil {
			for _, a := range as {
				if n, ok := a.(*net.IPNet); ok {
					ownIPs = append(ownIPs, n.IP)
				}
			}
		}
	}
	for _, o := range ownIPs {
		if o.Equal(ip) {
			return true
		}
	}
	return false
}
