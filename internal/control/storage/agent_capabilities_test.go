package storage

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

func TestNodeCapabilityPreflightAndRecheck(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err := s.CreateHumanUser(ctx, "admin", "test password")
	must(err)
	must(s.SetPlatformAdmin(ctx, "admin", true))
	session, err := s.LoginHuman(ctx, "admin", "test password", time.Hour)
	must(err)
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	must(err)
	now := time.Now()
	must(s.RecordNodeOperationCapability(ctx, "edge", gen, now))
	req := nodeops.Request{Action: nodeops.VolumeCreate, Name: "data"}
	for _, caps := range [][]string{nil, {nodecaps.Control, "volume.create/2"}} {
		must(s.RecordAgentCapabilities(ctx, "edge", gen, caps))
		if _, err := s.QueueNodeOperation(ctx, session, "edge", gen, req, now); !errors.Is(err, nodecaps.ErrIncompatible) {
			t.Fatalf("wrong admission error: %v", err)
		}
	}
	must(s.RecordAgentCapabilities(ctx, "edge", gen, []string{nodecaps.Control, nodecaps.Operation(req.Action)}))
	_, err = s.QueueNodeOperation(ctx, session, "edge", gen, req, now)
	must(err)
	must(s.RecordAgentCapabilities(ctx, "edge", gen, []string{nodecaps.Control}))
	if _, _, err = s.NextNodeOperation(ctx, "edge", gen, now); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("delivered incompatible queued work: %v", err)
	}
}

func TestDeploymentPreflightAndDowngradedAgent(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
	_, generation, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.RegisterAssignedTarget(ctx, "project", "target", "edge", generation); err != nil {
		t.Fatal(err)
	}
	snap := testSnapshot(t, s, "v1")
	admission := Admission{ID: "deploy", Project: "project", Caller: "ci", Key: "request", Target: "target", Release: "release"}
	if _, err = s.AdmitSnapshot(ctx, admission, snap); !errors.Is(err, nodecaps.ErrIncompatible) {
		t.Fatalf("missing deployment capability: %v", err)
	}
	if err = s.RecordAgentCapabilities(ctx, "edge", generation, []string{nodecaps.Control, nodecaps.Deployment, nodecaps.NamedVolumes}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.AdmitSnapshot(ctx, admission, snap); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordAgentCapabilities(ctx, "edge", generation, []string{nodecaps.Control}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.NextOffer(ctx, "edge", generation, time.Now(), time.Minute); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("sent incompatible deployment: %v", err)
	}
	var state, reason string
	if err = s.db.QueryRow("SELECT state,last_reason FROM deployments WHERE id='deploy'").Scan(&state, &reason); err != nil || state != "failed" || !strings.Contains(reason, nodecaps.Deployment) {
		t.Fatalf("downgraded admission: %s %q %v", state, reason, err)
	}
	// Queue two releases, only the first needs the capability dropped on reconnect.
	if err = s.RecordAgentCapabilities(ctx, "edge", generation, nodecaps.Supported()); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"secret-release", "ordinary"} {
		admission.ID, admission.Key = id, id
		if _, err = s.AdmitSnapshot(ctx, admission, snap); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = s.db.Exec(`UPDATE snapshots SET document=json_set(document,'$.secrets',json('{"key":"v1"}')) WHERE deployment_id='secret-release'`); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordAgentCapabilities(ctx, "edge", generation, []string{nodecaps.Control, nodecaps.Deployment, nodecaps.NamedVolumes}); err != nil {
		t.Fatal(err)
	}
	offer, err := s.NextOffer(ctx, "edge", generation, time.Now(), time.Minute)
	if err != nil || offer.ID != "ordinary" {
		t.Fatalf("compatible work blocked: %s %v", offer.ID, err)
	}
	if err = s.db.QueryRow("SELECT state,last_reason FROM deployments WHERE id='secret-release'").Scan(&state, &reason); err != nil || state != "failed" || !strings.Contains(reason, nodecaps.Secrets) {
		t.Fatalf("secret capability change: %s %q %v", state, reason, err)
	}
}

func TestNamedVolumePolicyRequiresUpdatedExecutionNode(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "policy.db"))
	session, err := s.InitializeAdmin(ctx, "admin", "test password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	req := nodeops.Request{Action: nodeops.ContainerReplace, Target: strings.Repeat("a", 64), Edit: &nodeops.ContainerEdit{}}
	if err = s.RecordNodeOperationCapability(ctx, "edge", gen, now); err != nil {
		t.Fatal(err)
	}
	old := []string{nodecaps.Control, nodecaps.Operation(req.Action)}
	if err = s.RecordAgentCapabilities(ctx, "edge", gen, old); err != nil {
		t.Fatal(err)
	}
	if _, err = s.QueueNodeOperation(ctx, session, "edge", gen, req, now); !errors.Is(err, nodecaps.ErrIncompatible) {
		t.Fatalf("old executor accepted container replacement: %v", err)
	}
	if err = s.RecordAgentCapabilities(ctx, "edge", gen, nodecaps.Supported()); err != nil {
		t.Fatal(err)
	}
	if _, err = s.QueueNodeOperation(ctx, session, "edge", gen, req, now); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordAgentCapabilities(ctx, "edge", gen, old); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.NextNodeOperation(ctx, "edge", gen, now); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("downgraded worker received replacement: %v", err)
	}
}
