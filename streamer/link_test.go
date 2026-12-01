package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testPair(t *testing.T, dir string) string {
	t.Helper()
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: "NexPanel link"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &k.PublicKey, k)
	if err != nil {
		t.Fatal(err)
	}
	kd, _ := x509.MarshalECPrivateKey(k)
	os.MkdirAll(dir, 0o700)
	os.WriteFile(filepath.Join(dir, "cert.pem"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	os.WriteFile(filepath.Join(dir, "key.pem"), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kd}), 0o600)
	return certFP(der)
}

type connTypeKey struct{}

// one engine's HTTP port: plain viewers and the encrypted link on the same listener
func linkServer(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, "%v|%s|%v", r.Context().Value(connTypeKey{}), linkFP(r), linkConn(r))
		}),
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return linkConnCtx(context.WithValue(ctx, connTypeKey{}, fmt.Sprintf("%T", c)), c)
		},
	}
	go srv.Serve(linkListener(ln))
	t.Cleanup(func() { srv.Close() })
	return ln.Addr().String()
}

func get(t *testing.T, c *http.Client, u string) (string, error) {
	t.Helper()
	resp, err := c.Get(u)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return string(b), nil
}

func TestLinkSamePort(t *testing.T) {
	d := t.TempDir()
	t.Setenv("NP_LINK_DIR", d)
	srvFP := testPair(t, d)
	cliDir := filepath.Join(d, "client")
	cliFP := testPair(t, cliDir)
	linkCur.Store(nil)
	addr := linkServer(t)

	// a viewer: plain HTTP, the connection stays a *net.TCPConn (handover of TS viewers needs it)
	body, err := get(t, &http.Client{Timeout: 5 * time.Second}, "http://"+addr+"/live/x")
	if err != nil || body != "*net.TCPConn||false" {
		t.Fatalf("plain viewer: %q %v", body, err)
	}

	// the other server: TLS on the same port, pinned both ways (its certificate reaches the handler)
	cc, _ := tls.LoadX509KeyPair(filepath.Join(cliDir, "cert.pem"), filepath.Join(cliDir, "key.pem"))
	cfg := pinnedTLS(srvFP)
	cfg.GetClientCertificate = func(*tls.CertificateRequestInfo) (*tls.Certificate, error) { return &cc, nil }
	lc := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: cfg}}
	body, err = get(t, lc, "https://"+addr+"/internal/settings")
	if err != nil || body != "*tls.Conn|"+cliFP+"|true" {
		t.Fatalf("link: %q %v", body, err)
	}

	// a wrong pin is refused
	bad := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: pinnedTLS(strings.Repeat("0", 64))}}
	if _, err := get(t, bad, "https://"+addr+"/"); err == nil {
		t.Fatal("wrong pin accepted")
	}

	// a TLS client that does not ask for the link (scanner, browser) gets no certificate
	scan := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	if _, err := get(t, scan, "https://"+addr+"/"); err == nil {
		t.Fatal("TLS without the link ALPN answered")
	}

	// still a plain viewer afterwards
	if body, err = get(t, &http.Client{Timeout: 5 * time.Second}, "http://"+addr+"/x"); err != nil || !strings.HasPrefix(body, "*net.TCPConn") {
		t.Fatalf("plain after TLS: %q %v", body, err)
	}
}

func TestLinkNoCertPlainOnly(t *testing.T) {
	t.Setenv("NP_LINK_DIR", t.TempDir())
	linkCur.Store(nil)
	addr := linkServer(t)
	if body, err := get(t, &http.Client{Timeout: 5 * time.Second}, "http://"+addr+"/"); err != nil || !strings.HasPrefix(body, "*net.TCPConn") {
		t.Fatalf("plain: %q %v", body, err)
	}
	lc := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: pinnedTLS(strings.Repeat("a", 64))}}
	if _, err := get(t, lc, "https://"+addr+"/"); err == nil {
		t.Fatal("TLS answered without a link certificate")
	}
}

func TestLinkClosedListener(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	l := linkListener(ln)
	done := make(chan error, 1)
	go func() { _, err := l.Accept(); done <- err }()
	l.Close()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Accept after Close returned no error")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Accept blocked after Close")
	}
}
