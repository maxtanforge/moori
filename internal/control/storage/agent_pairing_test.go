package storage

import (
	"bytes"
	"path/filepath"
	"testing"
	"time"
)

func TestPairingChecksEnrollmentExpiryRecoveryReissueAndRevocation(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	key, cert := []byte("key"), []byte("first-cert")
	issue := func() string {
		token, _, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	token := issue()
	if _, err := s.db.Exec("UPDATE agent_credentials SET enrollment_until_ms=0"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.BindAgentCertificate(ctx, token, key, cert); err == nil {
		t.Fatal("expired ticket accepted")
	}
	token = issue()
	returned, err := s.BindAgentCertificate(ctx, token, key, cert)
	if err != nil || !bytes.Equal(returned, cert) {
		t.Fatal(err)
	}
	if err := s.enterRecovery(ctx); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AuthenticateAgentCertificate(ctx, cert); err == nil {
		t.Fatal("restored certificate accepted")
	}
	token = issue()
	renewed := []byte("renewed-cert")
	if _, err = s.BindAgentCertificate(ctx, token, key, renewed); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.AuthenticateAgentCertificate(ctx, cert); err == nil {
		t.Fatal("old certificate accepted after same-key recovery")
	}
	if _, _, err = s.AuthenticateAgentCertificate(ctx, renewed); err != nil {
		t.Fatal(err)
	}
	if err = s.RevokeAgentCredential(ctx, "edge"); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.AuthenticateAgentCertificate(ctx, renewed); err == nil {
		t.Fatal("revoked node authenticated")
	}
	if _, err = s.BindAgentCertificate(ctx, token, key, renewed); err == nil {
		t.Fatal("revoked enrollment reply replayed")
	}
}
