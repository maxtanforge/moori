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

func TestReviewedCIReceiptAfterRebind(t *testing.T) {
	for _, scenario := range []string{"name changed", "same name", "audit pruned"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			must(s.EnsureLocalExecutor(ctx))
			must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, time.Now()))
			admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
			must(err)
			token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
			must(err)
			must(s.SetCINodeGrant(ctx, admin, "build", pipeline.NodeGrant{Node: LocalExecutorID, Generation: 1}, false))
			d := CIDeclaration{Project: "app", Target: "prod", Node: LocalExecutorID, Kind: "container", Container: "web", Repository: "registry.example", Image: "registry.example/team/app@sha256:" + strings.Repeat("d", 64), Source: "git/123", RunNumber: 1}
			first, err := s.DeclareCI(ctx, token, "run1", d)
			must(err)
			_, _, err = s.NextNodeOperation(ctx, d.Node, 1, time.Now())
			must(err)
			original := strings.Repeat("a", 64)
			must(s.CompleteNodeOperation(ctx, d.Node, 1, first.ID, nodeops.Succeeded, "", &nodeops.Result{Container: &nodeops.Container{Name: d.Container, FullID: original}}, time.Now()))
			d.RunNumber++
			timed, err := s.DeclareCI(ctx, token, "run2", d)
			must(err)
			_, deadline, err := s.NextNodeOperation(ctx, d.Node, 1, time.Now())
			must(err)
			state, err := s.GetNodeOperation(ctx, admin, d.Node, timed.ID, deadline.Add(time.Second))
			must(err)
			if state.State != nodeops.Uncertain {
				t.Fatal(state.State)
			}
			before, err := s.FindCIContainerTarget(ctx, admin, d.Node, d.Container, 1)
			must(err)
			next := before
			next.MigrationContainerID = strings.Repeat("b", 64)
			if scenario == "name changed" {
				next.Container = "another"
			}
			_, err = s.UpdateCIBinding(ctx, admin, before, next, BindingDecision{Checked: []string{timed.ID}, Note: "verified Docker"})
			must(err)
			if scenario == "audit pruned" {
				_, err = s.db.Exec("UPDATE project_audit SET created_at='2000-01-01 00:00:00' WHERE action='ci_binding.operation_reviewed'")
				must(err)
				must(s.PruneAudit(ctx, time.Now().Add(-time.Hour)))
			} else {
				must(s.CompleteNodeOperation(ctx, d.Node, 1, timed.ID, nodeops.Succeeded, "", &nodeops.Result{Container: &nodeops.Container{Name: d.Container, FullID: strings.Repeat("c", 64)}}, deadline.Add(time.Second)))
				historical, err := s.GetNodeOperation(ctx, admin, d.Node, timed.ID, deadline.Add(time.Second))
				must(err)
				if historical.State != nodeops.Succeeded {
					t.Fatal(historical.State)
				}
			}
			d.Container = next.Container
			d.RunNumber++
			_, err = s.DeclareCI(ctx, token, "run3", d)
			if errors.Is(err, ErrTargetBusy) {
				t.Fatal("reviewed receipt still blocks release")
			}
			must(err)
			req, _, err := s.NextNodeOperation(ctx, d.Node, 1, time.Now())
			must(err)
			if req.Container != next.MigrationContainerID {
				t.Fatalf("container=%q want %q", req.Container, next.MigrationContainerID)
			}
		})
	}
}

func TestLateDeclaredCreateReceiptPreservesRuntimeBaseline(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.EnsureLocalExecutor(ctx))
	must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, time.Now()))
	s.UseCIContainerConfigKey(SecretKey{1})
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	must(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "build", pipeline.NodeGrant{Node: LocalExecutorID, Generation: 1}, false))
	restart := "unless-stopped"
	secret := "release-config-test-value"
	d := CIDeclaration{Project: "app", Target: "prod", Node: LocalExecutorID, Kind: "container", Container: "web",
		Repository: "registry.example", Image: "registry.example/team/app@sha256:" + strings.Repeat("d", 64), Source: "git/123", RunNumber: 1,
		Runtime:                &nodeops.ContainerEdit{Restart: &restart},
		ContainerReleaseConfig: nodeops.ContainerReleaseConfig{Environment: map[string]*string{"MODE": &secret}}}
	first, err := s.DeclareCI(ctx, token, "run1", d)
	must(err)
	req, deadline, err := s.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.Action != nodeops.ContainerCreate || req.Operation != first.ID {
		t.Fatalf("unexpected first request: %+v", req)
	}
	late := deadline.Add(time.Second)
	op, err := s.GetNodeOperation(ctx, admin, d.Node, first.ID, late)
	must(err)
	if op.State != nodeops.Uncertain {
		t.Fatalf("state %s, want uncertain", op.State)
	}
	var redacted string
	must(s.db.QueryRowContext(ctx, "SELECT request FROM node_operations WHERE id=?", first.ID).Scan(&redacted))
	for _, private := range []string{`"edit"`, `"ci_config_ciphertext"`, restart, secret, d.Image} {
		if strings.Contains(redacted, private) {
			t.Fatalf("expired request retained private field %q", private)
		}
	}
	id := strings.Repeat("a", 64)
	result := &nodeops.Result{Container: &nodeops.Container{Name: d.Container, FullID: id}}
	if err := s.CompleteNodeOperation(ctx, d.Node, 1, first.ID, nodeops.Succeeded, "", result, late); !errors.Is(err, ErrInvalid) {
		t.Fatalf("receipt with missing fingerprints: %v", err)
	}
	result.CIRuntime = map[string]string{"restart": strings.Repeat("b", 64), "environment.MODE": strings.Repeat("c", 64)}
	must(s.CompleteNodeOperation(ctx, d.Node, 1, first.ID, nodeops.Succeeded, "", result, late))
	d.RunNumber++
	d.Runtime = nil
	d.Environment = nil
	next, err := s.DeclareCI(ctx, token, "run2", d)
	must(err)
	req, _, err = s.NextNodeOperation(ctx, d.Node, 1, late)
	must(err)
	if req.Operation != next.ID || req.Container != id || req.CIRuntime["restart"] != result.CIRuntime["restart"] ||
		req.CIRuntime["environment.MODE"] != result.CIRuntime["environment.MODE"] || len(req.CIRuntime) != len(result.CIRuntime) {
		t.Fatalf("next release used an incomplete runtime baseline: %+v", req)
	}
}
