package storage

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/pipeline"
)

func TestAgentContainerGuardAtAdmissionAndClaim(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := s.InitializeAdmin(ctx, "admin", "strong-password", time.Hour)
	must(err)
	node := "edge"
	_, gen, err := s.IssueAgentCredential(ctx, node, time.Hour)
	must(err)
	must(s.RecordNodeOperationCapability(ctx, node, gen, time.Now()))
	id := strings.Repeat("b", 64)
	req := nodeops.Request{Action: nodeops.ContainerStop, Target: id}
	must(s.RecordAgentCapabilities(ctx, node, gen, []string{"container.stop/1", "container.release/1", "container.create/1", "container.declare/1", "compose.remove/1", "control/1"}))
	op, err := s.QueueNodeOperation(ctx, admin, node, gen, req, time.Now())
	must(err)
	_, err = s.db.Exec("INSERT INTO agent_installations VALUES(?,?,?,?,?)", node, gen, `{"container_id":"`+id+`","container_name":"agent","compose_project":"infra"}`, "session", time.Now().UnixMilli())
	must(err)
	_, _, err = s.NextNodeOperation(ctx, node, gen, time.Now())
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("claimed protected stop", err)
	}
	var state string
	must(s.db.QueryRow("SELECT state FROM node_operations WHERE id=?", op.ID).Scan(&state))
	if state != "failed" {
		t.Fatal(state)
	}
	if _, err = s.QueueNodeOperation(ctx, admin, node, gen, req, time.Now()); !errors.Is(err, ErrAccessDenied) {
		t.Fatal("allowed agent stop", err)
	}
	if _, err = s.QueueNodeOperation(ctx, admin, node, gen, nodeops.Request{Action: nodeops.ComposeRemove, Target: "infra"}, time.Now()); !errors.Is(err, ErrAccessDenied) {
		t.Fatal("allowed infra compose removal", err)
	}

	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "build", pipeline.NodeGrant{Node: node, Generation: gen}, false))
	d := CIDeclaration{Project: "app", Target: "prod", Node: node, Kind: "container", Container: "agent", Repository: "registry.example", Image: "registry.example/team/app@sha256:" + strings.Repeat("d", 64), Source: "git/123", RunNumber: 1}
	if _, err = s.DeclareCI(ctx, token, "run", d); !errors.Is(err, ErrAccessDenied) {
		t.Fatal("allowed app to claim the Agent's name", err)
	}
	var exists bool
	must(s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM targets WHERE id=?)", d.Target).Scan(&exists))
	if exists {
		t.Fatal("failed declaration reserved a target")
	}
}
