package storage

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

func TestVolumeGrantsFollowEnvironmentPlacement(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	must(err)
	_, err = s.CreateHumanUser(ctx, "viewer", "initial password")
	must(err)
	viewer, err := s.LoginHuman(ctx, "viewer", "initial password", time.Hour)
	must(err)
	must(s.EnsureLocalExecutor(ctx))
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	must(err)
	env, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "alpha", Target: "prod", Kind: "compose", Node: "edge", Generation: gen})
	must(err)
	grant := VolumeGrant{Project: env.Project, Target: env.Target, InstanceID: env.InstanceID}
	if _, err = s.ListVolumeGrants(ctx, viewer, "edge", gen, "shared"); !errors.Is(err, ErrAccessDenied) {
		t.Fatalf("viewer list: %v", err)
	}
	if err = s.SetVolumeGrant(ctx, viewer, "edge", gen, "shared", grant, false); !errors.Is(err, ErrAccessDenied) {
		t.Fatalf("viewer grant: %v", err)
	}
	must(s.SetVolumeGrant(ctx, admin, "edge", gen, "shared", grant, false))
	if err = s.SetVolumeGrant(ctx, viewer, "edge", gen, "shared", grant, true); !errors.Is(err, ErrAccessDenied) {
		t.Fatalf("viewer revoke: %v", err)
	}
	effective := func(project, target, node string, generation int64, want string) {
		t.Helper()
		tx, err := s.db.BeginTx(ctx, nil)
		must(err)
		defer tx.Rollback()
		got, err := effectiveVolumeGrants(ctx, tx, project, target, node, generation)
		must(err)
		if got["shared"] != want {
			t.Fatalf("wrong effective permission for %s/%s", project, target)
		}
	}
	effective("alpha", "prod", "edge", gen, "ro")
	effective("beta", "prod", "edge", gen, "")
	effective("alpha", "prod", "edge", gen+1, "")
	effective("alpha", "stage", "edge", gen, "")
	must(s.AssignTarget(ctx, "prod", LocalExecutorID, 1))
	effective("alpha", "prod", "edge", gen, "")
	must(s.AssignTarget(ctx, "prod", "edge", gen))
	effective("alpha", "prod", "edge", gen, "")
	must(s.SetVolumeGrant(ctx, admin, "edge", gen, "shared", grant, false))
	_, _, err = s.IssueAgentCredential(ctx, "edge", time.Hour)
	must(err)
	effective("alpha", "prod", "edge", gen, "")
}

func TestDeletingVolumeClearsItsGrants(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	must(err)
	must(s.EnsureLocalExecutor(ctx))
	must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, time.Now()))
	env, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "prod", Kind: "compose", Node: LocalExecutorID, Generation: 1})
	must(err)
	grant := VolumeGrant{Project: "app", Target: "prod", InstanceID: env.InstanceID}
	for _, name := range []string{"shared", "retained"} {
		must(s.SetVolumeGrant(ctx, admin, LocalExecutorID, 1, name, grant, false))
	}
	op, err := s.QueueNodeOperation(ctx, admin, LocalExecutorID, 1, nodeops.Request{Action: nodeops.VolumeDelete, Target: "shared"}, time.Now())
	must(err)
	_, _, err = s.NextNodeOperation(ctx, LocalExecutorID, 1, time.Now())
	must(err)
	must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Succeeded, "", &nodeops.Result{}, time.Now()))
	for name, want := range map[string]int{"shared": 0, "retained": 1} {
		grants, err := s.ListVolumeGrants(ctx, admin, LocalExecutorID, 1, name)
		must(err)
		if len(grants) != want {
			t.Errorf("%s: got %d grants; want %d", name, len(grants), want)
		}
	}
}
