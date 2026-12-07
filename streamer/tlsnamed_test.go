package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writePair(t *testing.T, dir, cn string) {
	t.Helper()
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: cn}, DNSNames: []string{cn},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(90 * 24 * time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &k.PublicKey, k)
	if err != nil {
		t.Fatal(err)
	}
	kd, _ := x509.MarshalECPrivateKey(k)
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(filepath.Join(dir, "key.pem"), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kd}), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "cert.pem"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644)
}

func served(t *testing.T, name string) string {
	t.Helper()
	c, err := pickCert(&tls.ClientHelloInfo{ServerName: name})
	if err != nil {
		return "error"
	}
	x, _ := x509.ParseCertificate(c.Certificate[0])
	return x.Subject.CommonName
}

// a domain with a certificate of its own is served by name, any other name gets the server's certificate
func TestNamedCerts(t *testing.T) {
	d := t.TempDir()
	t.Setenv("NP_TLS_CERT", filepath.Join(d, "cert.pem"))
	t.Setenv("NP_TLS_KEY", filepath.Join(d, "key.pem"))
	tlsCert.Store(nil)
	tlsMod.Store(0)
	tlsNamed.Store(nil)
	if loadCert() {
		t.Fatal("no certificate yet: HTTPS must stay closed")
	}
	writePair(t, filepath.Join(d, "domains", "b.example.com"), "b.example.com")
	if !loadCert() || served(t, "b.example.com") != "b.example.com" || served(t, "other.example.com") != "b.example.com" {
		t.Fatal("a domain certificate alone must open HTTPS and be served")
	}
	writePair(t, d, "main.example.com")
	writePair(t, filepath.Join(d, "domains", "a.example.com"), "a.example.com")
	_ = os.MkdirAll(filepath.Join(d, "domains", "not a name"), 0o755)
	if !loadCert() {
		t.Fatal("certificates not loaded")
	}
	for name, want := range map[string]string{"a.example.com": "a.example.com", "A.Example.com.": "a.example.com", "b.example.com": "b.example.com",
		"main.example.com": "main.example.com", "": "main.example.com", "unknown.example.org": "main.example.com"} {
		if got := served(t, name); got != want {
			t.Fatalf("%q: served %s, want %s", name, got, want)
		}
	}
	// renewed: a new file is read again; removed: no longer served
	time.Sleep(10 * time.Millisecond)
	writePair(t, filepath.Join(d, "domains", "a.example.com"), "a.example.com")
	before := (*tlsNamed.Load())["a.example.com"].cert
	loadCert()
	if (*tlsNamed.Load())["a.example.com"].cert == before {
		t.Fatal("renewed certificate not reloaded")
	}
	_ = os.RemoveAll(filepath.Join(d, "domains", "b.example.com"))
	loadCert()
	if served(t, "b.example.com") != "main.example.com" {
		t.Fatal("removed domain certificate still served")
	}
	// a broken renewal keeps the certificate already served
	_ = os.WriteFile(filepath.Join(d, "domains", "a.example.com", "cert.pem"), []byte("broken"), 0o644)
	loadCert()
	if served(t, "a.example.com") != "a.example.com" {
		t.Fatal("broken file dropped the working certificate")
	}
}
