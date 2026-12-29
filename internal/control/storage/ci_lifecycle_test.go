package storage

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/pipeline"
)

func TestCITargetDeleteDoesNotDeleteOrReauthorizeToken(t *testing.T) {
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
	token, err := s.IssueCIPipelineToken(ctx, admin, "pipeline", 24)
	must(err)
	old, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "prod", Node: LocalExecutorID, Generation: 1, Container: "web", Repository: "nginx"})
	must(err)
	other, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "stage", Node: LocalExecutorID, Generation: 1, Container: "worker", Repository: "nginx"})
	must(err)
	queue := func(b CIPipelineTarget, key string) error {
		_, err := s.QueueCIContainerDeployment(ctx, token, b.Project, b.Target, key, b.Repository+"/library/nginx@sha256:"+strings.Repeat("a", 64), time.Now())
		return err
	}
	if err := queue(old, "ungranted"); !errors.Is(err, ErrForbidden) {
		t.Fatal(err)
	}
	for _, b := range []CIPipelineTarget{old, other} {
		must(s.SetCIGrant(ctx, admin, "pipeline", pipeline.TargetGrant{Project: b.Project, Target: b.Target}, false))
	}
	must(queue(old, "first"))
	var busy *BindingBusyError
	if err := s.DeleteCITarget(ctx, admin, old, BindingDecision{}); !errors.As(err, &busy) || len(busy.Jobs) != 1 {
		t.Fatal(err)
	}
	op := busy.Jobs[0]
	_, err = s.db.Exec("UPDATE node_operations SET state='uncertain' WHERE id=?", op)
	must(err)
	hook, err := s.CreateContainerWebhook(ctx, admin, old.binding())
	must(err)
	var impact *BindingImpact
	if err := s.DeleteCITarget(ctx, admin, old, BindingDecision{}); !errors.As(err, &impact) || len(impact.Uncertain) != 1 || impact.Uncertain[0] != op || len(impact.Hooks) != 1 || impact.Hooks[0] != hook.ID {
		t.Fatal(err, impact)
	}
	decision := BindingDecision{Checked: []string{op}, Hooks: map[string]string{hook.ID: "keep"}, Note: "verified the running image on the original node"}
	must(s.DeleteCITarget(ctx, admin, old, decision))
	var count int
	must(s.db.QueryRow("SELECT count(*) FROM node_operations WHERE id=?", op).Scan(&count))
	if count != 0 {
		t.Fatal("deleted environment still has a run")
	}
	hooks, err := s.ListContainerWebhooks(ctx, admin, "")
	must(err)
	if hooks.TotalPages != 1 || len(hooks.Items) != 1 || hooks.Items[0].ID != hook.ID {
		t.Fatal(hooks)
	}
	fresh, err := s.CreateCIPipelineTarget(ctx, admin, old)
	must(err)
	if fresh.InstanceID == old.InstanceID {
		t.Fatal("environment instance reused")
	}
	if err = s.DeleteCITarget(ctx, admin, old, decision); !errors.Is(err, ErrConflict) {
		t.Fatal("stale confirmation", err)
	}
	staleGrant := pipeline.TargetGrant{Project: old.Project, Target: old.Target, InstanceID: old.InstanceID}
	for _, remove := range []bool{false, true} {
		if err := s.SetCIGrant(ctx, admin, "pipeline", staleGrant, remove); !errors.Is(err, ErrConflict) {
			t.Fatalf("stale grant remove=%v: %v", remove, err)
		}
	}
	if _, err := s.IssueCIPipelineToken(ctx, admin, "stale-issuer", 24, staleGrant); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale grant on issue: %v", err)
	}
	if err = queue(fresh, "after-recreate"); !errors.Is(err, ErrForbidden) {
		t.Fatal("inherited old grant", err)
	}
	must(queue(other, "still-authorized"))
	tokens, err := s.PageCIPipelineTokens(ctx, admin, "", "")
	must(err)
	if tokens.TotalPages != 1 || len(tokens.Items) != 1 || tokens.Items[0].Revoked || len(tokens.Items[0].Grants) != 1 || tokens.Items[0].Grants[0].Target != other.Target {
		t.Fatal(tokens)
	}
	for _, tc := range []struct {
		target string
		want   int
	}{{other.Target, 1}, {fresh.Target, 0}} {
		page, err := s.PageCIPipelineTokens(ctx, admin, tc.target, "pipeline")
		must(err)
		if page.TotalPages != tc.want || len(page.Items) != 0 {
			t.Fatalf("token total for %s past final cursor: %+v", tc.target, page)
		}
	}
}

func TestDeleteComposeEnvironmentAfterCancel(t *testing.T) {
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
	env, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Kind: "compose", Project: "app", Target: "prod", Node: LocalExecutorID, Generation: 1})
	must(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "pipeline", 24, pipeline.TargetGrant{Project: "app", Target: "prod", AllowPublish: true})
	must(err)
	_, err = s.PublishForService(ctx, token, Publication{Project: "app", Target: "prod", ID: "v1", Compose: "services: {web: {image: nginx:build}}", Images: map[string]string{"web": "docker.io/library/nginx@sha256:" + strings.Repeat("a", 64)}})
	must(err)
	id, err := s.AdmitPublishedRelease(ctx, token, Admission{ID: "job", Project: "app", Target: "prod", Release: "v1", Key: "run"})
	must(err)
	var busy *BindingBusyError
	if err = s.DeleteCITarget(ctx, admin, env, BindingDecision{}); !errors.As(err, &busy) {
		t.Fatal(err)
	}
	must(s.SetCIGrant(ctx, admin, "pipeline", pipeline.TargetGrant{Project: "app", Target: "prod", AllowPublish: false}, true))
	must(s.SetCIGrant(ctx, admin, "pipeline", pipeline.TargetGrant{Project: "app", Target: "prod", AllowPublish: true}, false))
	record, err := s.ReadServiceDeployment(ctx, token, id)
	must(err)
	if record.State != "canceled" {
		t.Fatal("regrant revived a queued job", record)
	}
	must(s.DeleteCITarget(ctx, admin, env, BindingDecision{}))
	for _, query := range []string{"SELECT count(*) FROM deployments WHERE target='prod'", "SELECT count(*) FROM target_releases WHERE target='prod'", "SELECT count(*) FROM snapshots WHERE deployment_id='job'", "SELECT count(*) FROM deployment_audit WHERE deployment_id='job'"} {
		var count int
		must(s.db.QueryRow(query).Scan(&count))
		if count != 0 {
			t.Fatal(query, count)
		}
	}
}

func TestCLIContainerAssignmentAndDriftRepair(t *testing.T) {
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
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	must(err)
	env, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "prod", Node: LocalExecutorID, Generation: 1, Container: "web", Repository: "nginx"})
	must(err)
	hook, err := s.CreateContainerWebhook(ctx, admin, env.binding())
	must(err)
	var impact *BindingImpact
	err = s.ReassignTarget(ctx, env.Project, env.Target, "edge", gen)
	if !errors.As(err, &impact) || len(impact.Hooks) != 1 {
		t.Fatal("CLI skipped webhook review", err)
	}
	next := env
	next.Node, next.Generation = "edge", gen
	_, err = s.UpdateCIBinding(ctx, admin, env, next, BindingDecision{Hooks: map[string]string{hook.ID: "revoke"}})
	must(err)
	hooks, err := s.ListContainerWebhooks(ctx, admin, "")
	must(err)
	if hooks.TotalPages != 0 || len(hooks.Items) != 0 {
		t.Fatal(hooks)
	}
	must(s.ReassignTarget(ctx, env.Project, env.Target, LocalExecutorID, 1))
	local, err := s.FindCIContainerTarget(ctx, admin, LocalExecutorID, "web", 1)
	must(err)
	if local.AssignmentMismatch || local.Node != LocalExecutorID {
		t.Fatal(local)
	}
	_, err = s.db.Exec("UPDATE target_assignments SET agent=?,generation=? WHERE target=?", "edge", gen, env.Target)
	must(err)
	drift, err := s.FindCIContainerTarget(ctx, admin, LocalExecutorID, "web", 1)
	must(err)
	if !drift.AssignmentMismatch || drift.AssignedNode != "edge" {
		t.Fatal(drift)
	}
	repaired, err := s.UpdateCIBinding(ctx, admin, drift, local, BindingDecision{})
	must(err)
	actual, _, err := s.ReadHumanTargetAgent(ctx, admin, env.Project, env.Target)
	must(err)
	if repaired.AssignmentMismatch || actual != LocalExecutorID {
		t.Fatal(repaired, actual)
	}
}

func TestDeleteRevokedTokenPreservesDeploymentHistory(t *testing.T) {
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
	now := time.Now()
	must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, now))
	binding, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "prod", Node: LocalExecutorID, Generation: 1, Container: "web", Repository: "nginx"})
	must(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24, pipeline.TargetGrant{Project: binding.Project, Target: binding.Target})
	must(err)
	image := binding.Repository + "/library/nginx@sha256:" + strings.Repeat("a", 64)
	run, err := s.QueueCIContainerDeployment(ctx, token, binding.Project, binding.Target, "delivery", image, now)
	must(err)
	must(s.RevokeCIPipelineToken(ctx, admin, "build"))
	must(s.DeleteCIPipelineToken(ctx, admin, "build"))
	must(s.DeleteCIPipelineToken(ctx, admin, "build"))
	runs, err := s.PageCIPipelineRuns(ctx, admin, binding.Target, "", 20)
	must(err)
	if len(runs.Items) != 1 || runs.Items[0].ID != run.ID || runs.Items[0].CredentialID != "build" || runs.Items[0].State != "failed" {
		t.Fatalf("deployment history changed on token deletion: %+v", runs.Items)
	}
	hash, err := credentialHash(token)
	must(err)
	var oldHash, audit int
	must(s.db.QueryRowContext(ctx, "SELECT count(*) FROM service_credentials WHERE token_hash=?", hash[:]).Scan(&oldHash))
	must(s.db.QueryRowContext(ctx, "SELECT count(*) FROM project_audit WHERE subject='build' AND action='ci_credential.deleted'").Scan(&audit))
	if oldHash != 0 || audit != 1 {
		t.Fatalf("stored old hash=%d, delete audits=%d", oldHash, audit)
	}
	page, err := s.PageCIPipelineTokens(ctx, admin, binding.Target, "")
	must(err)
	if len(page.Items) != 0 || page.TotalPages != 0 {
		t.Fatalf("deleted token remains in environment list: %+v", page)
	}
}
