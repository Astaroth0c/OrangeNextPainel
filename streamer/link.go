// Encrypted link between the main server and its load balancers: TLS 1.3 on the server's own HTTP port (a viewer's
// request never starts with a TLS handshake byte, so viewers keep the same plain port), each side known by the SHA-256
// of the other's certificate. The panel writes the files over SSH at install / update: cert.pem, key.pem, main.pin.
package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// a link client names itself with this TLS server name (an upgrade to the websocket clears the ALPN list) or this ALPN
const (
	linkSNI   = "np-link.invalid"
	linkALPN  = "np-link"
	linkProxy = "nplink:" // client(): a relay over the link, pinned to this certificate
)

type linkFiles struct {
	cert *tls.Certificate
	pin  string // load balancer: the main server's certificate
	at   time.Time
}

var (
	linkCur  atomic.Pointer[linkFiles]
	linkMu   sync.Mutex
	linkTrMu sync.Mutex
	linkTrs  = map[string]*http.Transport{}
)

func linkDir() string {
	if d := os.Getenv("NP_LINK_DIR"); d != "" {
		return d
	}
	return filepath.Join(filepath.Dir(replicaFile()), "link")
}

// linkState: the files of the link, read again every 10 s (an update adds them while the engine runs)
func linkState() *linkFiles {
	if l := linkCur.Load(); l != nil && time.Since(l.at) < 10*time.Second {
		return l
	}
	linkMu.Lock()
	defer linkMu.Unlock()
	prev := linkCur.Load()
	if prev != nil && time.Since(prev.at) < 10*time.Second {
		return prev
	}
	l := &linkFiles{at: time.Now()}
	d := linkDir()
	if c, err := tls.LoadX509KeyPair(filepath.Join(d, "cert.pem"), filepath.Join(d, "key.pem")); err == nil {
		l.cert = &c
	} else if prev != nil {
		l.cert = prev.cert
	}
	if b, err := os.ReadFile(filepath.Join(d, "main.pin")); err == nil {
		l.pin = strings.TrimSpace(string(b))
	} else if prev != nil {
		l.pin = prev.pin
	}
	if prev != nil && (prev.cert == nil) != (l.cert == nil) {
		log.Printf("encrypted link: certificate %s", map[bool]string{true: "loaded", false: "missing"}[l.cert != nil])
	}
	linkCur.Store(l)
	return l
}

// lbLink: this load balancer talks to the main server over the encrypted link
func lbLink() bool {
	if nodeID == 1 {
		return false
	}
	l := linkState()
	return l.cert != nil && len(l.pin) == 64
}

func certFP(der []byte) string {
	s := sha256.Sum256(der)
	return hex.EncodeToString(s[:])
}

func samePin(a, b string) bool {
	return len(a) == 64 && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

type linkConnKey struct{}

// linkConnCtx marks the requests that arrived over the encrypted link (HTTP port)
func linkConnCtx(ctx context.Context, c net.Conn) context.Context {
	if _, ok := c.(*tls.Conn); ok {
		return context.WithValue(ctx, linkConnKey{}, true)
	}
	return ctx
}

func linkConn(r *http.Request) bool { return r.TLS != nil && r.Context().Value(linkConnKey{}) != nil }

// linkFP: the certificate of the server on the other side of an encrypted link request ("" otherwise)
func linkFP(r *http.Request) string {
	if !linkConn(r) || len(r.TLS.PeerCertificates) == 0 {
		return ""
	}
	return certFP(r.TLS.PeerCertificates[0].Raw)
}

func ownLinkCert(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
	if c := linkState().cert; c != nil {
		return c, nil
	}
	return &tls.Certificate{}, nil
}

// pinnedTLS: the only server certificate accepted is the pinned one (self-signed, no authority involved)
func pinnedTLS(pin string) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // checked just below against the pinned fingerprint
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			if len(raw) == 0 || !samePin(certFP(raw[0]), pin) {
				return errors.New("encrypted link: unknown server certificate")
			}
			return nil
		},
		GetClientCertificate: ownLinkCert,
		ServerName:           linkSNI,
		NextProtos:           []string{linkALPN, "http/1.1"},
	}
}

func linkTransport(pin string) *http.Transport {
	linkTrMu.Lock()
	defer linkTrMu.Unlock()
	if t, ok := linkTrs[pin]; ok {
		return t
	}
	t := &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}).DialContext,
		TLSClientConfig:       pinnedTLS(pin),
		TLSHandshakeTimeout:   10 * time.Second,
		MaxIdleConnsPerHost:   64,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		DisableCompression:    true,
	}
	linkTrs[pin] = t
	return t
}

// panelLinkAddr: the main server's address for this engine's own requests (over the link once it is set up)
func panelLinkAddr() string {
	if lbLink() {
		return strings.Replace(panelAddr(), "http://", "https://", 1)
	}
	return panelAddr()
}

func panelHTTP(c *http.Client) *http.Client {
	if !lbLink() {
		return c
	}
	return &http.Client{Transport: linkTransport(linkState().pin), Timeout: c.Timeout}
}

// TLS of the link, only for a client that asks for it (anyone else gets no certificate at all)
var linkSrvTLS = &tls.Config{
	MinVersion: tls.VersionTLS13,
	GetConfigForClient: func(h *tls.ClientHelloInfo) (*tls.Config, error) {
		c := linkState().cert
		if c == nil || h.ServerName != linkSNI && !slices.Contains(h.SupportedProtos, linkALPN) {
			return nil, errors.New("not a link client")
		}
		return &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{*c}, ClientAuth: tls.RequestClientCert,
			NextProtos: []string{"http/1.1"}}, nil
	},
}

// quietLog: the HTTP port's server log without the TLS attempts of Internet scanners (refused, nothing to report)
type quietLog struct{}

func (quietLog) Write(b []byte) (int, error) {
	if !strings.Contains(string(b), "TLS handshake error") {
		os.Stderr.Write(b)
	}
	return len(b), nil
}

// linkLn: the HTTP port's listener; a connection that starts with a TLS handshake is the encrypted link, every other one
// stays the plain *net.TCPConn it was (viewers handed to a new engine on an update keep working)
type linkLn struct {
	net.Listener
	conns chan net.Conn
	done  chan struct{}
	err   error
}

func linkListener(ln net.Listener) net.Listener {
	l := &linkLn{Listener: ln, conns: make(chan net.Conn), done: make(chan struct{})}
	go l.loop()
	return l
}

func (l *linkLn) loop() {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				l.err = err
				close(l.done)
				return
			}
			time.Sleep(50 * time.Millisecond)
			continue
		}
		go l.sort(c)
	}
}

func (l *linkLn) sort(c net.Conn) {
	if tlsHello(c) {
		c = tls.Server(c, linkSrvTLS)
	}
	select {
	case l.conns <- c:
	case <-l.done:
		c.Close()
	}
}

func (l *linkLn) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.done:
		return nil, l.err
	}
}

// tlsHello looks at the first byte of a new connection without reading it: 0x16 starts a TLS handshake
func tlsHello(c net.Conn) bool {
	tc, ok := c.(*net.TCPConn)
	if !ok {
		return false
	}
	rc, err := tc.SyscallConn()
	if err != nil {
		return false
	}
	tc.SetReadDeadline(time.Now().Add(10 * time.Second))
	defer tc.SetReadDeadline(time.Time{})
	var b [1]byte
	var n int
	var rerr error
	err = rc.Read(func(fd uintptr) bool {
		n, _, rerr = syscall.Recvfrom(int(fd), b[:], syscall.MSG_PEEK)
		return rerr != syscall.EAGAIN
	})
	return err == nil && rerr == nil && n == 1 && b[0] == 0x16
}
