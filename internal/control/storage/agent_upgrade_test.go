package storage

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func TestAgentUpgradeOnlyConfirmsVerifiedCandidate(t *testing.T) {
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
	err = s.RecordAgentCapabilities(ctx, "edge", gen, []string{nodecaps.AgentIdentity, nodecaps.AgentUpgradeDocker})
	if err != nil {
		t.Fatal(err)
	}
	p := agentwire.UpgradePoll{ContainerID: strings.Repeat("a", 64), Version: "0.4.2", ImageDigest: "registry.example/team/agent@sha256:" + strings.Repeat("b", 64), InstallMode: "docker"}
	now := time.Now()
	poll := func(sess string, p agentwire.UpgradePoll) agentwire.UpgradeCommand {
		t.Helper()
		cmd, err := s.PollAgentUpgrade(ctx, "edge", gen, sess, p, now)
		if err != nil {
			t.Fatal(err)
		}
		return cmd
	}
	development := p
	development.Version = "dev"
	development.ImageDigest = ""
	poll("old", development)
	install, _, err := s.AgentUpgradeStatus(ctx, admin, "edge", gen, "")
	if err != nil || install == nil || install.Version != "dev" {
		t.Fatal("development identity missing", install, err)
	}
	poll("old", p)
	image := "registry.example/team/agent@sha256:" + strings.Repeat("c", 64)
	task, err := s.StartAgentUpgrade(ctx, admin, "edge", gen, p.ContainerID, image, "0.5.0", now)
	if err != nil {
		t.Fatal(err)
	}
	if cmd := poll("old", p); cmd.Action != "start" || cmd.UpgradeID != task.ID {
		t.Fatal(cmd)
	}
	if planned, err := s.PlannedAgentRestart(ctx, "edge", gen, now); err != nil || !planned {
		t.Fatal(planned, err)
	}
	if planned, err := s.PlannedAgentRestart(ctx, "edge", gen, now.Add(11*time.Minute)); err != nil || planned {
		t.Fatal("expired restart window", planned, err)
	}
	p.UpgradeID = task.ID
	p.Phase = "verifying"
	p.CandidateID = strings.Repeat("d", 64)
	if cmd := poll("old", p); cmd.Action == "ready" {
		t.Fatal("accepted original")
	}
	p.ContainerID = p.CandidateID
	p.Version = "0.5.0"
	p.ImageDigest = image
	if cmd := poll("new", p); cmd.Action != "ready" {
		t.Fatal(cmd)
	}
	p.Decision = "commit"
	p.Phase = "committed"
	if cmd := poll("new", p); cmd.Action != "ack" {
		t.Fatal(cmd)
	}
	if cmd := poll("new", p); cmd.Action != "ack" {
		t.Fatal("lost ack", cmd)
	}
	_, committed, err := s.AgentUpgradeStatus(ctx, admin, "edge", gen, task.ID)
	if err != nil || len(committed.History) != 4 || committed.History[0].State != "waiting" || committed.History[3].State != "committed" {
		t.Fatal("lost upgrade history", committed, err)
	}
	if _, err := s.StartAgentUpgrade(ctx, admin, "edge", gen, p.ContainerID, image, "0.5.0", now); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}

	// A lost start command and an expired window require an explicit recovery decision.
	next := "registry.example/team/agent@sha256:" + strings.Repeat("e", 64)
	task, err = s.StartAgentUpgrade(ctx, admin, "edge", gen, p.ContainerID, next, "0.6.0", now)
	if err != nil {
		t.Fatal(err)
	}
	p.UpgradeID = ""
	p.Phase = ""
	p.Decision = ""
	if cmd := poll("new", p); cmd.Action != "start" {
		t.Fatal(cmd)
	}
	now = now.Add(11 * time.Minute)
	if cmd := poll("new", p); cmd.Action != "" {
		t.Fatal(cmd)
	}
	if err = s.ResolveAgentUpgrade(ctx, admin, "edge", gen, task.ID, p.ContainerID, p.Version, p.ImageDigest, now.Add(2*time.Minute)); !errors.Is(err, ErrConflict) {
		t.Fatal("accepted stale evidence", err)
	}
	if err = s.ResolveAgentUpgrade(ctx, admin, "edge", gen, task.ID, p.ContainerID, p.Version, p.ImageDigest, now); err != nil {
		t.Fatal(err)
	}
	_, got, err := s.AgentUpgradeStatus(ctx, admin, "edge", gen, task.ID)
	if err != nil || got.State != "resolved" {
		t.Fatal(got, err)
	}

	// Restoring a snapshot can resurrect an already dispatched command. Retire
	// installation evidence and keep the task fenced until manual reconciliation.
	pending, err := s.StartAgentUpgrade(ctx, admin, "edge", gen, p.ContainerID, next, "0.6.0", now)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.enterRecovery(ctx); err != nil {
		t.Fatal(err)
	}
	restored, err := readAgentUpgrade(ctx, s.db, "edge", gen, pending.ID)
	if err != nil || restored.State != "manual" {
		t.Fatal("unfenced restored command", restored.State, err)
	}
	var installs int
	if err = s.db.QueryRowContext(ctx, "SELECT count(*) FROM agent_installations").Scan(&installs); err != nil || installs != 0 {
		t.Fatal("backup evidence reused", installs, err)
	}
	if cmd, err := s.PollAgentUpgrade(ctx, "edge", gen, "stale", p, now); err == nil || cmd.Action != "" {
		t.Fatal("revoked peer received a command", cmd, err)
	}
}
