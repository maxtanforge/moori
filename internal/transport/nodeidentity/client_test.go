package nodeidentity

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFirstStartRequiresInvitation(t *testing.T) {
	dir := t.TempDir()
	_, err := LoadClient(dir, "")
	if err == nil || !strings.Contains(err.Error(), "MOORI_AGENT_TOKEN") || !strings.Contains(err.Error(), "-credential-file") {
		t.Fatalf("missing first-start instructions: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-certificate.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = LoadClient(dir, ""); err == nil || strings.Contains(err.Error(), "MOORI_AGENT_TOKEN") {
		t.Fatalf("expected a distinct persisted identity error, got %v", err)
	}
}

func TestBootstrapConfigRenewsCertificateWithPersistentKey(t *testing.T) {
	a, err := LoadAuthority(filepath.Join(t.TempDir(), "ca"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := LoadClient(t.TempDir(), a.Invitation(strings.Repeat("A", 43)))
	if err != nil {
		t.Fatal(err)
	}
	cfg := c.TLSConfig()
	tmpl, err := template(bootstrapName, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, c.key.Public(), c.key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	c.cert = tls.Certificate{Certificate: [][]byte{der}, PrivateKey: c.key, Leaf: leaf}
	if cfg.GetClientCertificate == nil {
		t.Fatal("existing transport cannot refresh its bootstrap certificate")
	}
	renewed, err := cfg.GetClientCertificate(&tls.CertificateRequestInfo{})
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := x509.ParseCertificate(renewed.Certificate[0])
	if err != nil || !isBootstrap(fresh) || !fresh.NotAfter.After(leaf.NotAfter) || !fresh.PublicKey.(ed25519.PublicKey).Equal(c.key.Public()) {
		t.Fatalf("expected a fresh bootstrap certificate for the same key: %v", err)
	}
	next, err := cfg.GetClientCertificate(&tls.CertificateRequestInfo{})
	if err != nil || !bytes.Equal(next.Certificate[0], fresh.Raw) {
		t.Fatalf("fresh bootstrap certificate was not reused: %v", err)
	}
}
