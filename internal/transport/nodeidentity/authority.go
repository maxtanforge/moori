// Package nodeidentity authenticates the two ends of the inner TLS channel.
package nodeidentity

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/maxtanforge/moori/internal/core/agenttoken"
)

const serverName = "moori.internal"
const bootstrapName = "moori-bootstrap"
const EnrollPath = "/v1/enroll"
const maxMessage = 16 << 10

var errIdentity = errors.New("invalid node identity")
var errEnrollment = errors.New("node enrollment refused")

type Authority struct {
	root   *x509.Certificate
	key    ed25519.PrivateKey
	server tls.Certificate
}

func template(name string, lifetime time.Duration) (*x509.Certificate, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	return &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: name}, NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(lifetime), KeyUsage: x509.KeyUsageDigitalSignature}, nil
}

type authorityFile struct{ Seed, Root []byte }

func newAuthorityFile() ([]byte, error) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	t, err := template("Moori service authority", 20*365*24*time.Hour)
	if err != nil {
		return nil, err
	}
	t.IsCA = true
	t.BasicConstraintsValid = true
	t.MaxPathLenZero = true
	t.KeyUsage = x509.KeyUsageCertSign
	der, err := x509.CreateCertificate(rand.Reader, t, t, pub, key)
	if err != nil {
		return nil, err
	}
	return json.Marshal(authorityFile{key.Seed(), der})
}

func LoadAuthority(path string) (*Authority, error) {
	data, err := readOrCreate(path, newAuthorityFile)
	if err != nil {
		return nil, err
	}
	var f authorityFile
	if json.Unmarshal(data, &f) != nil || len(f.Seed) != ed25519.SeedSize {
		return nil, errIdentity
	}
	root, err := x509.ParseCertificate(f.Root)
	if err != nil || !root.IsCA || root.CheckSignatureFrom(root) != nil {
		return nil, errIdentity
	}
	key := ed25519.NewKeyFromSeed(f.Seed)
	if !key.Public().(ed25519.PublicKey).Equal(root.PublicKey) {
		return nil, errIdentity
	}
	pub, serverKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	// A process can remain online for the lifetime of this authority.
	t, err := template(serverName, time.Until(root.NotAfter))
	if err != nil {
		return nil, err
	}
	t.DNSNames = []string{serverName}
	t.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
	der, err := x509.CreateCertificate(rand.Reader, t, root, pub, key)
	if err != nil {
		return nil, err
	}
	return &Authority{root, key, tls.Certificate{Certificate: [][]byte{der}, PrivateKey: serverKey}}, nil
}

func roots(ca *x509.Certificate) *x509.CertPool {
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	return pool
}

func (a *Authority) TLSConfig() *tls.Config {
	pool := roots(a.root)
	return &tls.Config{
		MinVersion:             tls.VersionTLS13,
		Certificates:           []tls.Certificate{a.server},
		ClientAuth:             tls.RequireAnyClientCert,
		SessionTicketsDisabled: true,
		VerifyConnection: func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) != 1 {
				return errIdentity
			}
			c := s.PeerCertificates[0]
			if isBootstrap(c) {
				return nil
			}
			_, err := c.Verify(x509.VerifyOptions{Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}})
			return err
		},
	}
}

func isBootstrap(c *x509.Certificate) bool {
	_, ok := c.PublicKey.(ed25519.PublicKey)
	now := time.Now()
	return ok && !c.IsCA && c.Subject.CommonName == bootstrapName && bytes.Equal(c.RawSubject, c.RawIssuer) && !now.Before(c.NotBefore) && now.Before(c.NotAfter) && c.CheckSignature(c.SignatureAlgorithm, c.RawTBSCertificate, c.Signature) == nil
}

func (a *Authority) Invitation(token string) string {
	return "moori1." + base64.RawURLEncoding.EncodeToString(a.root.Raw) + "." + token
}

func parseInvitation(value string) (*x509.Certificate, string, error) {
	if len(value) > maxMessage {
		return nil, "", errIdentity
	}
	fields := strings.Split(value, ".")
	if len(fields) != 3 || fields[0] != "moori1" || !agenttoken.Valid(fields[2]) {
		return nil, "", errIdentity
	}
	der, err := base64.RawURLEncoding.Strict().DecodeString(fields[1])
	if err != nil || base64.RawURLEncoding.EncodeToString(der) != fields[1] {
		return nil, "", errIdentity
	}
	ca, err := x509.ParseCertificate(der)
	if err != nil || !ca.IsCA || ca.CheckSignatureFrom(ca) != nil {
		return nil, "", errIdentity
	}
	return ca, fields[2], nil
}

func ValidInvitation(value string) bool { _, _, err := parseInvitation(value); return err == nil }

type enrollmentStore interface {
	BindAgentCertificate(ctx context.Context, token string, spki, proposed []byte) ([]byte, error)
}

type enrollmentRequest struct {
	Token string
	CSR   []byte
}

// Enroll maps an authorization denial from the store to a permanent refusal.
// Operational store failures can be retried using the original node key.
func (a *Authority) Enroll(store enrollmentStore, denied error) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.TLS == nil || len(r.TLS.PeerCertificates) != 1 || !isBootstrap(r.TLS.PeerCertificates[0]) {
			http.Error(w, "enrollment refused", http.StatusForbidden)
			return
		}
		controller := http.NewResponseController(w)
		_ = controller.SetReadDeadline(time.Now().Add(15 * time.Second))
		defer controller.SetReadDeadline(time.Time{})
		var in enrollmentRequest
		payload, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxMessage))
		if err != nil || json.Unmarshal(payload, &in) != nil || !agenttoken.Valid(in.Token) {
			http.Error(w, "invalid enrollment request", http.StatusBadRequest)
			return
		}
		csr, err := x509.ParseCertificateRequest(in.CSR)
		if err != nil || !bytes.Equal(csr.RawSubjectPublicKeyInfo, r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo) || csr.CheckSignature() != nil {
			http.Error(w, "enrollment refused", http.StatusForbidden)
			return
		}
		t, err := template("Moori node", time.Until(a.root.NotAfter))
		if err != nil {
			http.Error(w, "enrollment unavailable", 500)
			return
		}
		t.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
		der, err := x509.CreateCertificate(rand.Reader, t, a.root, csr.PublicKey, a.key)
		if err != nil {
			http.Error(w, "enrollment unavailable", 500)
			return
		}
		der, err = store.BindAgentCertificate(r.Context(), in.Token, csr.RawSubjectPublicKeyInfo, der)
		if err != nil {
			if errors.Is(err, denied) {
				http.Error(w, "enrollment refused", http.StatusForbidden)
			} else {
				http.Error(w, "enrollment unavailable", http.StatusServiceUnavailable)
			}
			return
		}
		w.Header().Set("Content-Type", "application/pkix-cert")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(der)
	})
}
