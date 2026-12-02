package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/acme"
)

// Let's Encrypt for a load balancer's own name (an sslip.io address or the owner's domain), HTTP-01 challenge:
// written into the web root of a web server already on port 80 (XC_VM's nginx) or answered by the engine on :80.

type sslState struct {
	Domain  string `json:"domain"`
	Port    string `json:"port"`
	Status  string `json:"status"`
	Expires string `json:"expires,omitempty"`
}

var xcWebroot = "/home/xc_vm/certbot-webroot"

var (
	sslMu    sync.Mutex
	sslCur   sslState
	sslBusy  atomic.Bool
	domainRe = regexp.MustCompile(`^([a-z0-9-]{1,63}\.)+[a-z]{2,63}$`)
)

func tlsFiles() (string, string) {
	if isLB {
		return envOr("NP_TLS_CERT", "/var/lib/nexlb/tls/cert.pem"), envOr("NP_TLS_KEY", "/var/lib/nexlb/tls/key.pem")
	}
	return envOr("NP_TLS_CERT", "/etc/nexpanel/tls/cert.pem"), envOr("NP_TLS_KEY", "/etc/nexpanel/tls/key.pem")
}

func sslFile(name string) string { c, _ := tlsFiles(); return filepath.Join(filepath.Dir(c), name) }

func sslGet() sslState { sslMu.Lock(); defer sslMu.Unlock(); return sslCur }

func sslSet(s sslState) {
	sslMu.Lock()
	sslCur = s
	sslMu.Unlock()
	if b, err := json.Marshal(s); err == nil {
		_ = os.MkdirAll(filepath.Dir(sslFile("acme.json")), 0o750)
		_ = os.WriteFile(sslFile("acme.json"), b, 0o600)
	}
}

// sslInit (LB only): restore the saved name, serve HTTPS when a certificate exists, renew 30 days before expiry
func sslInit() {
	if !isLB {
		return
	}
	if b, err := os.ReadFile(sslFile("acme.json")); err == nil {
		var s sslState
		if json.Unmarshal(b, &s) == nil {
			sslMu.Lock()
			sslCur = s
			sslMu.Unlock()
		}
	}
	go func() {
		for {
			s := sslGet()
			if s.Domain != "" && !sslBusy.Load() {
				if exp, err := certExpiry(); err == nil {
					if s.Status != "active" || s.Expires == "" {
						s.Status, s.Expires = "active", exp.UTC().Format(time.RFC3339)
						sslSet(s)
					}
					if time.Until(exp) < 30*24*time.Hour {
						runIssue(s.Domain, s.Port, false)
					}
				}
			}
			time.Sleep(12 * time.Hour)
		}
	}()
}

func certExpiry() (time.Time, error) {
	c, _ := tlsFiles()
	b, err := os.ReadFile(c)
	if err != nil {
		return time.Time{}, err
	}
	blk, _ := pem.Decode(b)
	if blk == nil {
		return time.Time{}, errors.New("bad certificate file")
	}
	x, err := x509.ParseCertificate(blk.Bytes)
	if err != nil {
		return time.Time{}, err
	}
	return x.NotAfter, nil
}

// POST /ssl {"domain": "...", "port": "25463", "test": false} from the panel
func handleSSL(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Domain string `json:"domain"`
		Port   any    `json:"port"`
		Test   bool   `json:"test"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&b)
	d := strings.ToLower(strings.TrimSpace(b.Domain))
	port := strings.Trim(fmt.Sprint(b.Port), `" `)
	switch {
	case !isLB:
		http.Error(w, `{"error":"the main server uses its own certificate tool"}`, 400)
	case !domainRe.MatchString(d):
		http.Error(w, `{"error":"invalid domain"}`, 400)
	case sslBusy.Load():
		http.Error(w, `{"error":"a certificate request is already running"}`, 409)
	default:
		go runIssue(d, port, b.Test)
		w.Write([]byte(`{"ok":true}`))
	}
}

func runIssue(domain, port string, test bool) {
	if !sslBusy.CompareAndSwap(false, true) {
		return
	}
	defer sslBusy.Store(false)
	prev := sslGet()
	st := "issuing"
	if test {
		st = "testing"
	}
	sslSet(sslState{Domain: domain, Port: port, Status: st, Expires: prev.Expires})
	exp, err := issueCert(domain, test)
	cur := sslState{Domain: domain, Port: port}
	switch {
	case err != nil:
		log.Printf("ssl %s: %v", domain, err)
		cur.Status = "failed: " + err.Error()
		if prev.Domain == domain {
			cur.Expires = prev.Expires
		}
	case test:
		cur.Status, cur.Expires = "Validation OK - ready to issue", prev.Expires
		if prev.Domain != domain {
			cur.Expires = ""
		}
	default:
		cur.Status, cur.Expires = "active", exp.UTC().Format(time.RFC3339)
		log.Printf("ssl %s: certificate valid until %s", domain, cur.Expires)
		startTLS()
	}
	sslSet(cur)
}

func accountKey() (*ecdsa.PrivateKey, error) {
	p := sslFile("account.key")
	if b, err := os.ReadFile(p); err == nil {
		if blk, _ := pem.Decode(b); blk != nil {
			return x509.ParseECPrivateKey(blk.Bytes)
		}
	}
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, _ := x509.MarshalECPrivateKey(k)
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return nil, err
	}
	return k, os.WriteFile(p, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0o600)
}

func issueCert(domain string, test bool) (time.Time, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	key, err := accountKey()
	if err != nil {
		return time.Time{}, err
	}
	dir := acme.LetsEncryptURL
	if test {
		dir = "https://acme-staging-v02.api.letsencrypt.org/directory"
	}
	cl := &acme.Client{Key: key, DirectoryURL: dir, UserAgent: "NexPanel/" + engineVersion}
	if _, err := cl.Register(ctx, &acme.Account{}, acme.AcceptTOS); err != nil && !errors.Is(err, acme.ErrAccountAlreadyExists) {
		return time.Time{}, fmt.Errorf("Let's Encrypt account: %v", err)
	}
	order, err := cl.AuthorizeOrder(ctx, acme.DomainIDs(domain))
	if err != nil {
		return time.Time{}, err
	}
	for _, u := range order.AuthzURLs {
		z, err := cl.GetAuthorization(ctx, u)
		if err != nil {
			return time.Time{}, err
		}
		if z.Status == acme.StatusValid {
			continue
		}
		var ch *acme.Challenge
		for _, c := range z.Challenges {
			if c.Type == "http-01" {
				ch = c
			}
		}
		if ch == nil {
			return time.Time{}, errors.New("Let's Encrypt offered no HTTP validation")
		}
		body, err := cl.HTTP01ChallengeResponse(ch.Token)
		if err != nil {
			return time.Time{}, err
		}
		stop, err := serveChallenge(cl.HTTP01ChallengePath(ch.Token), ch.Token, body)
		if err != nil {
			return time.Time{}, err
		}
		defer stop()
		if err := selfCheck(domain, cl.HTTP01ChallengePath(ch.Token), body); err != nil {
			return time.Time{}, err
		}
		if _, err := cl.Accept(ctx, ch); err != nil {
			return time.Time{}, err
		}
		if _, err := cl.WaitAuthorization(ctx, z.URI); err != nil {
			return time.Time{}, fmt.Errorf("validation failed: %v", err)
		}
	}
	if order, err = cl.WaitOrder(ctx, order.URI); err != nil {
		return time.Time{}, err
	}
	ck, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return time.Time{}, err
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{Subject: pkix.Name{CommonName: domain}, DNSNames: []string{domain}}, ck)
	if err != nil {
		return time.Time{}, err
	}
	ders, _, err := cl.CreateOrderCert(ctx, order.FinalizeURL, csr, true)
	if err != nil {
		return time.Time{}, err
	}
	leaf, err := x509.ParseCertificate(ders[0])
	if err != nil {
		return time.Time{}, err
	}
	if test {
		return leaf.NotAfter, nil
	}
	var chain []byte
	for _, d := range ders {
		chain = append(chain, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: d})...)
	}
	kd, _ := x509.MarshalECPrivateKey(ck)
	certF, keyF := tlsFiles()
	if err := writeAtomic(keyF, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kd}), 0o600); err != nil {
		return time.Time{}, err
	}
	return leaf.NotAfter, writeAtomic(certF, chain, 0o644)
}

func writeAtomic(p string, b []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return err
	}
	if err := os.WriteFile(p+".new", b, mode); err != nil {
		return err
	}
	return os.Rename(p+".new", p)
}

// challengeRoot: folder served on port 80 by the certificate tool (main) or by XC VM's web server while it still owns port 80;
// "" = this engine answers itself (XC VM's folder is left over on a former XC VM load balancer)
func challengeRoot(port int) string {
	if root := os.Getenv("NP_ACME_WEBROOT"); root != "" {
		return root
	}
	if port != 80 {
		if fi, err := os.Stat(xcWebroot + "/.well-known/acme-challenge"); err == nil && fi.IsDir() {
			return xcWebroot
		}
	}
	return ""
}

// serveChallenge publishes the answer: file in an existing port-80 web root, or a temporary listener on :80
func serveChallenge(path, token, body string) (func(), error) {
	_, port, _ := edgeHTTP.state()
	if root := challengeRoot(port); root != "" {
		f := filepath.Join(root, ".well-known", "acme-challenge", token)
		if err := os.WriteFile(f, []byte(body), 0o644); err != nil {
			return nil, fmt.Errorf("cannot write the validation file: %v", err)
		}
		return func() { os.Remove(f) }, nil
	}
	if port == 80 {
		acmeTokens.Store(path, body)
		return func() { acmeTokens.Delete(path) }, nil
	}
	ln, err := net.Listen("tcp", ":80")
	if err != nil {
		return nil, errors.New("port 80 is used by another program on this server")
	}
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(body))
	})}
	go srv.Serve(ln)
	return func() { srv.Close() }, nil
}

// selfCheck: the domain must reach this server on port 80 before asking Let's Encrypt (failed attempts are rate limited)
func selfCheck(domain, path, body string) error {
	c := &http.Client{Timeout: 15 * time.Second}
	resp, err := c.Get("http://" + domain + path)
	if err != nil {
		return fmt.Errorf("%s does not answer on port 80 (check the DNS record and the firewall)", domain)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != 200 || strings.TrimSpace(string(b)) != body {
		return fmt.Errorf("%s does not point to this server (validation file not found, HTTP %d)", domain, resp.StatusCode)
	}
	return nil
}
