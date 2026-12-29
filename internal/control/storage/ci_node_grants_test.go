package storage

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/pipeline"
)

func TestCINodeGrantScopeAndRevocation(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	check(err)
	check(s.EnsureLocalExecutor(ctx))
	check(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, time.Now()))
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	check(err)
	_, err = s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "live", Node: LocalExecutorID, Generation: 1, Container: "web", Repository: "registry.test"})
	check(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "pipeline", 1, pipeline.TargetGrant{Project: "app", Target: "live"})
	check(err)
	if _, _, err = requireCINodeGrant(ctx, s.db, token, LocalExecutorID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("target grant expanded: %v", err)
	}
	check(s.SetCIGrant(ctx, admin, "pipeline", pipeline.TargetGrant{Project: "app", Target: "live"}, true))
	local := pipeline.NodeGrant{Node: LocalExecutorID, Generation: 1}
	check(s.SetCINodeGrant(ctx, admin, "pipeline", local, false))
	check(s.SetCINodeGrant(ctx, admin, "pipeline", pipeline.NodeGrant{Node: "edge", Generation: gen}, false))
	image := "registry.test/app@sha256:" + strings.Repeat("a", 64)
	op, err := s.QueueCIContainerDeployment(ctx, token, "app", "live", "first", image, time.Now())
	check(err)
	check(s.SetCINodeGrant(ctx, admin, "pipeline", local, true))
	if _, err = s.ReadCIContainerDeployment(ctx, token, op.ID, time.Now()); err == nil {
		t.Fatal("revoked read")
	}
	check(s.SetCINodeGrant(ctx, admin, "pipeline", local, false))
	replay, err := s.QueueCIContainerDeployment(ctx, token, "app", "live", "first", image, time.Now())
	check(err)
	if replay.State != "failed" || replay.ID != op.ID {
		t.Fatalf("regrant revived queued work: %+v", replay)
	}
	claimed, err := s.QueueCIContainerDeployment(ctx, token, "app", "live", "next", image, time.Now())
	check(err)
	command, _, err := s.NextNodeOperation(ctx, LocalExecutorID, 1, time.Now())
	check(err)
	if command.Operation != claimed.ID {
		t.Fatal("wrong claim", command.Operation)
	}
	check(s.SetCINodeGrant(ctx, admin, "pipeline", local, true))
	check(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, claimed.ID, nodeops.Succeeded, "", &nodeops.Result{Image: image}, time.Now()))
	var state string
	check(s.db.QueryRow("SELECT state FROM node_operations WHERE id=?", claimed.ID).Scan(&state))
	if state != "succeeded" {
		t.Fatal("revocation discarded claimed receipt", state)
	}

	_, _, err = requireCINodeGrant(ctx, s.db, token, "edge")
	check(err)
	_, _, err = s.IssueAgentCredential(ctx, "edge", time.Hour)
	check(err)
	if _, _, err = requireCINodeGrant(ctx, s.db, token, "edge"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("generation reused old grant: %v", err)
	}
}

func TestCIComposeNodeRevocationBeforeClaim(t *testing.T) {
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
	_, err = s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "stage", Node: LocalExecutorID, Generation: 1, Kind: "compose"})
	must(err)
	node := pipeline.NodeGrant{Node: LocalExecutorID, Generation: 1}
	token, err := s.IssuePipelineToken(ctx, admin, pipeline.IssueCommand{ID: "compose", TTLHours: 24, NodeGrants: []pipeline.NodeGrant{node}})
	must(err)
	_, err = s.PublishForService(ctx, token, Publication{Project: "app", Target: "stage", ID: "r1", Compose: "services: {web: {image: nginx:build}}", Images: map[string]string{"web": "docker.io/library/nginx@sha256:" + strings.Repeat("a", 64)}})
	must(err)
	id, err := s.AdmitPublishedRelease(ctx, token, Admission{ID: "run", Project: "app", Target: "stage", Release: "r1", Key: "first"})
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "compose", node, true))
	if _, err = s.ReadServiceDeployment(ctx, token, id); err == nil {
		t.Fatal("revoked read")
	}
	if _, err = s.RequestServiceCancel(ctx, token, id); err == nil {
		t.Fatal("revoked cancellation")
	}
	must(s.SetCINodeGrant(ctx, admin, "compose", node, false))
	item, err := s.ReadServiceDeployment(ctx, token, id)
	must(err)
	if item.State != "failed" || !strings.Contains(item.Error, "authorization") {
		t.Fatalf("revocation missing: %+v", item)
	}
	_, generation, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	must(err)
	must(s.AssignTarget(ctx, "stage", "edge", generation))
	_, err = s.ReadServiceDeployment(ctx, token, id)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "compose", node, true))
	must(s.SetCINodeGrant(ctx, admin, "compose", pipeline.NodeGrant{Node: "edge", Generation: generation}, false))
	if _, err = s.ReadServiceDeployment(ctx, token, id); err == nil {
		t.Fatal("new placement could read a deployment authorized only on the old node")
	}

}
