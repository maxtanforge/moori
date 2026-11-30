package main

import (
	"bytes"
	"context"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgentCredentialCommands(t *testing.T) {
	ctx := context.Background()
	db := filepath.Join(t.TempDir(), "control.db")
	var out, diagnostics bytes.Buffer
	if err := agentCredentialCommand(ctx, "issue-agent-credential", []string{"-db", db, "-agent", "node-1"}, &out, &diagnostics); err != nil {
		t.Fatal(err)
	}
	token := strings.TrimSpace(out.String())
	if !nodeidentity.ValidInvitation(token) {
		t.Fatal("missing credential")
	}
	token = strings.Split(token, ".")[2]
	s, err := storage.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cert, err := s.BindAgentCertificate(ctx, token, []byte("node public key"), []byte("node certificate"))
	if err != nil {
		t.Fatal(err)
	}
	id, generation, err := s.AuthenticateAgentCertificate(ctx, cert)
	if err != nil || id != "node-1" || generation != 1 {
		t.Fatalf("credential identity: %s %d %v", id, generation, err)
	}
	if err := agentCredentialCommand(ctx, "revoke-agent-credential", []string{"-db", db, "-agent", "node-1"}, &out, &diagnostics); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AuthenticateAgentCertificate(ctx, cert); err == nil {
		t.Fatal("revoked credential accepted")
	}
}
