package storage

import (
	"errors"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAgentUpgradeWorkflowEvidence(t *testing.T) {
	s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
	ctx := t.Context()
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	p := agentwire.UpgradePoll{ContainerID: strings.Repeat("a", 64), Version: "1.0.0", InstallMode: "external-compose", WorkflowURL: "https://code.example/team/agent/actions"}
	now := time.Now()
	if _, err = s.PollAgentUpgrade(ctx, "edge", gen, "session", p, now); err != nil {
		t.Fatal(err)
	}
	bad := p
	bad.WorkflowURL += "?token=secret"
	if _, err = s.PollAgentUpgrade(ctx, "edge", gen, "session", bad, now); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	bad = p
	bad.InstallMode = "docker"
	if _, err = s.PollAgentUpgrade(ctx, "edge", gen, "session", bad, now); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	stored, _, err := s.AgentUpgradeStatus(ctx, admin, "edge", gen, "")
	if err != nil || stored == nil || stored.WorkflowURL != p.WorkflowURL {
		t.Fatalf("expected verified workflow URL in stored evidence: %v %v", stored, err)
	}
}
