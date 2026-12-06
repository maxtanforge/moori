package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"github.com/maxtanforge/moori/internal/core/agenttoken"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAgentCredentialLifecycle(t *testing.T) {
	ctx := context.Background()
	s, e := Open(ctx, filepath.Join(t.TempDir(), "test.db"))
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	token, g, e := s.IssueAgentCredential(ctx, "node", time.Hour)
	if e != nil || g != 1 {
		t.Fatalf("issue %d %v", g, e)
	}
	id, got, e := s.unpairedInvitationOwner(ctx, token)
	if e != nil || id != "node" || got != g {
		t.Fatalf("authenticate %s %d %v", id, got, e)
	}
	next, g, e := s.IssueAgentCredential(ctx, "node", time.Hour)
	if e != nil || g != 2 {
		t.Fatalf("rotate %d %v", g, e)
	}
	if _, _, e = s.unpairedInvitationOwner(ctx, token); !errors.Is(e, ErrForbidden) {
		t.Fatal("old credential accepted", e)
	}
	if e = s.ValidateAgent(ctx, "node", 1); e == nil {
		t.Fatal("old session accepted")
	}
	if e = s.RevokeAgentCredential(ctx, "node"); e != nil {
		t.Fatal(e)
	}
	if _, _, e = s.unpairedInvitationOwner(ctx, next); !errors.Is(e, ErrForbidden) {
		t.Fatal("revoked accepted", e)
	}
	if e = s.ValidateAgent(ctx, "node", 2); e == nil {
		t.Fatal("revoked session accepted")
	}
	expired, g, e := s.IssueAgentCredential(ctx, "node", time.Hour)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.db.Exec("UPDATE agent_credentials SET expires_ms=0 WHERE agent='node'"); e != nil {
		t.Fatal(e)
	}
	if _, _, e = s.unpairedInvitationOwner(ctx, expired); !errors.Is(e, ErrForbidden) {
		t.Fatal("expired accepted", e)
	}
	if e = s.ValidateAgent(ctx, "node", g); e == nil {
		t.Fatal("expired session accepted")
	}
}
func TestAgentCredentialRejectsNoncanonicalEncoding(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	token, _, err := s.IssueAgentCredential(ctx, "node", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	// A trailing newline is ignored by encoding/base64, but cannot be a credential.
	for _, bad := range []string{token + "\n", token + strings.Repeat("A", 1<<20)} {
		hash := sha256.Sum256([]byte(bad))
		if _, err := s.db.Exec("UPDATE agent_credentials SET token_hash=? WHERE agent='node'", hash[:]); err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.Exec("UPDATE agent_certificates SET fingerprint=? WHERE agent='node'", hash[:]); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.unpairedInvitationOwner(ctx, bad); !errors.Is(err, ErrForbidden) {
			t.Fatalf("noncanonical credential accepted: %v", err)
		}
	}
}

func (s *Store) unpairedInvitationOwner(ctx context.Context, token string) (string, int64, error) {
	if !agenttoken.Valid(token) {
		return "", 0, ErrForbidden
	}
	hash := sha256.Sum256([]byte(token))
	var agent string
	var generation int64
	err := s.db.QueryRowContext(ctx, `SELECT c.agent,c.generation FROM agent_credentials c JOIN agent_certificates a ON a.agent=c.agent AND a.generation=c.generation AND a.fingerprint=c.token_hash WHERE c.token_hash=? AND c.node_certificate IS NULL AND c.revoked=0 AND c.expires_ms>? AND c.enrollment_until_ms>?`, hash[:], time.Now().UnixMilli(), time.Now().UnixMilli()).Scan(&agent, &generation)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrForbidden
	}
	return agent, generation, err
}
