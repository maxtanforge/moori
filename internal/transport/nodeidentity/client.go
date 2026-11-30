package nodeidentity

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type clientFile struct {
	InvitationHash    string
	Root, Certificate []byte
}

type Client struct {
	mu    sync.Mutex // protects the enrollment state and current TLS certificate
	dir   string
	token string
	state clientFile
	ca    *x509.Certificate
	key   ed25519.PrivateKey
	cert  tls.Certificate
}

func LoadClient(dir, invitation string) (*Client, error) {
	c := &Client{dir: dir}
	if dir == "" {
		return nil, errIdentity
	}
	data, err := readPrivate(filepath.Join(dir, "node-certificate.json"))
	if err == nil {
		if json.Unmarshal(data, &c.state) != nil {
			return nil, errIdentity
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	} else if invitation == "" {
		return nil, errors.New("first-time node enrollment requires an invitation in MOORI_AGENT_TOKEN or -credential-file")
	}
	if invitation != "" {
		ca, token, err := parseInvitation(invitation)
		if err != nil {
			return nil, err
		}
		hash := sha256.Sum256([]byte(invitation))
		digest := hex.EncodeToString(hash[:])
		if digest != c.state.InvitationHash {
			c.state = clientFile{InvitationHash: digest, Root: ca.Raw}
			c.token = token
		}
	}
	hash, err := hex.DecodeString(c.state.InvitationHash)
	if err != nil || len(hash) != sha256.Size {
		return nil, errIdentity
	}
	c.ca, err = x509.ParseCertificate(c.state.Root)
	if err != nil || !c.ca.IsCA || c.ca.CheckSignatureFrom(c.ca) != nil {
		return nil, errIdentity
	}
	keyPath := filepath.Join(dir, "node-key-"+hex.EncodeToString(hash))
	var seed []byte
	if len(c.state.Certificate) > 0 {
		seed, err = readPrivate(keyPath)
	} else {
		seed, err = readOrCreate(keyPath, func() ([]byte, error) {
			_, key, err := ed25519.GenerateKey(rand.Reader)
			if err != nil {
				return nil, err
			}
			return key.Seed(), nil
		})
	}
	if err != nil {
		return nil, err
	}
	if len(seed) != ed25519.SeedSize {
		return nil, errIdentity
	}
	c.key = ed25519.NewKeyFromSeed(seed)
	if len(c.state.Certificate) > 0 {
		if err := c.validate(c.state.Certificate); err != nil {
			return nil, err
		}
		c.cert = tls.Certificate{Certificate: [][]byte{c.state.Certificate}, PrivateKey: c.key}
		return c, nil
	}
	if c.token == "" {
		return nil, errIdentity
	}
	if err := c.renewBootstrap(); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *Client) renewBootstrap() error {
	t, err := template(bootstrapName, 24*time.Hour)
	if err != nil {
		return err
	}
	t.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	der, err := x509.CreateCertificate(rand.Reader, t, t, c.key.Public(), c.key)
	if err != nil {
		return err
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		return err
	}
	c.cert = tls.Certificate{Certificate: [][]byte{der}, PrivateKey: c.key, Leaf: leaf}
	return nil
}

func (c *Client) validate(der []byte) error {
	leaf, err := x509.ParseCertificate(der)
	if err != nil || leaf.IsCA || !c.key.Public().(ed25519.PublicKey).Equal(leaf.PublicKey) {
		return errIdentity
	}
	_, err = leaf.Verify(x509.VerifyOptions{Roots: roots(c.ca), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}})
	return err
}

func (c *Client) NeedsEnrollment() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.token != ""
}

func (c *Client) TLSConfig() *tls.Config {
	c.mu.Lock()
	defer c.mu.Unlock()
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, ServerName: serverName, RootCAs: roots(c.ca)}
	if c.token == "" {
		cfg.Certificates = []tls.Certificate{c.cert}
	} else {
		cfg.GetClientCertificate = c.enrollmentCertificate
	}
	return cfg
}

func (c *Client) enrollmentCertificate(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.token != "" && time.Until(c.cert.Leaf.NotAfter) <= 5*time.Minute {
		if err := c.renewBootstrap(); err != nil {
			return nil, err
		}
	}
	cert := c.cert
	return &cert, nil
}

type enrollmentStatus int

func (s enrollmentStatus) Error() string   { return fmt.Sprintf("node enrollment returned HTTP %d", s) }
func (s enrollmentStatus) Unwrap() error   { return errEnrollment }
func (s enrollmentStatus) Retryable() bool { return s >= 500 || s == 408 || s == 429 }

func retryableEnrollment(err error) bool {
	var status interface{ Retryable() bool }
	if errors.As(err, &status) {
		return status.Retryable()
	}
	var verification *tls.CertificateVerificationError
	if errors.As(err, &verification) {
		return false
	}
	var op *net.OpError
	if errors.As(err, &op) {
		return op.Op == "dial" || op.Op == "read" || op.Op == "write"
	}
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.ErrClosedPipe) || errors.Is(err, context.DeadlineExceeded)
}

// EnrollWithRetry reuses the persistent node key so a lost reply can be recovered.
func (c *Client) EnrollWithRetry(ctx context.Context, client *http.Client) error {
	for backoff := time.Second; ; backoff = min(2*backoff, 10*time.Second) {
		err := c.Enroll(ctx, client)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !retryableEnrollment(err) {
			return err
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

// Enroll uses an HTTP transport configured with this client's TLSConfig.
func (c *Client) Enroll(ctx context.Context, client *http.Client) error {
	c.mu.Lock()
	token := c.token
	c.mu.Unlock()
	if token == "" {
		return nil
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{}, c.key)
	if err != nil {
		return err
	}
	body, err := json.Marshal(enrollmentRequest{token, csr})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+serverName+EnrollPath, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	// The enrollment secret must never follow a redirect.
	single := &http.Client{Transport: client.Transport, Timeout: client.Timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := single.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return enrollmentStatus(res.StatusCode)
	}
	der, err := io.ReadAll(io.LimitReader(res.Body, maxMessage+1))
	if err != nil {
		return err
	}
	if len(der) > maxMessage {
		return errIdentity
	}
	if err = c.validate(der); err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	state := c.state
	state.Certificate = der
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	if err = publish(filepath.Join(c.dir, "node-certificate.json"), data, true); err != nil {
		return err
	}
	c.state = state
	c.cert = tls.Certificate{Certificate: [][]byte{der}, PrivateKey: c.key}
	c.token = ""
	return nil
}
