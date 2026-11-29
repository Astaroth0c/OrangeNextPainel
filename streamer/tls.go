package main

import (
	"crypto/tls"
	"log"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

var (
	tlsCert atomic.Pointer[tls.Certificate]
	tlsMod  atomic.Int64
	tlsOnce sync.Once
)

func tlsConfig(srv *http.Server) {
	srv.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return tlsCert.Load(), nil }}
}

// loadCert reads the certificate again when the file changed (renewals are picked up without restart)
func loadCert() bool {
	certF, keyF := tlsFiles()
	st, err := os.Stat(certF)
	if err != nil {
		return false
	}
	if st.ModTime().UnixNano() == tlsMod.Load() && tlsCert.Load() != nil {
		return true
	}
	c, err := tls.LoadX509KeyPair(certF, keyF)
	if err != nil {
		log.Printf("tls: %v", err)
		return tlsCert.Load() != nil
	}
	tlsCert.Store(&c)
	tlsMod.Store(st.ModTime().UnixNano())
	return true
}

// startTLS opens the HTTPS port once a certificate exists (checked now, then every 30 s)
func startTLS() {
	if loadCert() {
		edgeTLS.start()
	}
	tlsOnce.Do(func() {
		go func() {
			for range time.Tick(30 * time.Second) {
				if loadCert() {
					edgeTLS.start()
				}
			}
		}()
	})
}
