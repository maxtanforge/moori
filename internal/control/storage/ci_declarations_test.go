package storage

import (
	"errors"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCIDeclarationAdmissionAndReplay(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "ci.db"))
	if err := s.EnsureLocalExecutor(ctx); err != nil {
		t.Fatal(err)
	}
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
	if err != nil {
		t.Fatal(err)
	}
	req := CIDeclaration{Project: "app", Target: "production", Node: LocalExecutorID, Kind: "compose", Source: "https://ci.example/repo/123", RunNumber: 2, Compose: "services: {web: {image: nginx:build}}", Images: map[string]string{"web": "docker.io/library/nginx@sha256:" + strings.Repeat("1", 64)}}
	if _, err = s.DeclareCI(ctx, token, "key", req); err == nil {
		t.Fatal("missing node grant")
	}
	if err = s.SetCINodeGrant(ctx, admin, "build", CINodeGrant{Node: LocalExecutorID, Generation: 1}, false); err != nil {
		t.Fatal(err)
	}
	a, err := s.DeclareCI(ctx, token, "key", req)
	if err != nil || a.Revision != 1 || a.ID == "" {
		t.Fatal(a, err)
	}
	replay, err := s.DeclareCI(ctx, token, "key", req)
	if err != nil || a.ID != replay.ID {
		t.Fatal(replay, err)
	}
	req.RunNumber = 1
	if _, err = s.DeclareCI(ctx, token, "key-two", req); !errors.Is(err, ErrConflict) {
		t.Fatal("stale release", err)
	}
	req.Target = "preview"
	req.Source = "https://other.example/repo/123"
	if _, err = s.DeclareCI(ctx, token, "key", req); !errors.Is(err, ErrConflict) {
		t.Fatal("project ownership", err)
	}
	_, err = s.db.Exec("UPDATE deployments SET state='succeeded' WHERE id=?", a.ID)
	if err != nil {
		t.Fatal(err)
	}
	rollback, err := s.RequestRollback(ctx, RollbackRequest{ID: "rollback-job", Source: a.ID, Key: "rollback", Operator: "admin", Note: "operator rollback"})
	if err != nil {
		t.Fatal(err)
	}
	req.Target = "production"
	req.Source = "https://ci.example/repo/123"
	req.RunNumber = 10
	var stale *CIDeclarationConflict
	if _, err = s.DeclareCI(ctx, token, "late-job", req); !errors.As(err, &stale) || stale.Revision != 2 || stale.Operation != rollback {
		t.Fatal("late run overwrote rollback", err)
	}
	req.ExpectedRevision = &stale.Revision
	if _, err = s.DeclareCI(ctx, token, "acknowledged", req); err != nil {
		t.Fatal(err)
	}

}

func TestCIDeclaredContainerFirstCreationAndUpdate(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "db")
	s := openTestStore(t, path)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.EnsureLocalExecutor(ctx))
	// No recent heartbeat: first deployment is retained while the executor is offline.
	s.UseCIContainerConfigKey(SecretKey{1})
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	must(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "build", CINodeGrant{Node: LocalExecutorID, Generation: 1}, false))
	d := CIDeclaration{Project: "app", Target: "production", Kind: "container", Node: LocalExecutorID, Source: "https://git.example/123", RunNumber: 1, Container: "web", Repository: "registry.example", Image: "registry.example/team/app@sha256:" + strings.Repeat("1", 64)}
	first, err := s.DeclareCI(ctx, token, "run1", d)
	must(err)
	must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, time.Now()))
	req, _, err := s.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.Action != nodeops.ContainerCreate || !req.CIDeclaration || req.Operation != first.ID {
		t.Fatalf("create request %+v", req)
	}
	_, err = s.RunningNodeOperation(ctx, d.Node, 1, first.ID, time.Now())
	must(err)
	id := strings.Repeat("f", 64)
	must(s.CompleteNodeOperation(ctx, d.Node, 1, first.ID, nodeops.Succeeded, "", &nodeops.Result{Container: &nodeops.Container{Name: "web", FullID: id}}, time.Now()))
	d.RunNumber = 2
	if _, err := s.QueueCIContainerDeployment(ctx, token, d.Project, d.Target, "unsafe", d.Image, time.Now()); !errors.Is(err, ErrConflict) {
		t.Fatal("legacy endpoint", err)
	}
	mode := "production-test-secret"
	d.Environment = map[string]*string{"MODE": &mode}
	d.Labels = map[string]*string{"obsolete": nil}
	update, err := s.DeclareCI(ctx, token, "run2", d)
	must(err)
	var saved []byte
	must(s.db.QueryRowContext(ctx, "SELECT request FROM node_operations WHERE id=?", update.ID).Scan(&saved))
	if strings.Contains(string(saved), mode) {
		t.Fatal("stored configuration in plaintext")
	}
	// A restarted control process can open the queued config using the same vault key.
	s = openTestStore(t, path)
	s.UseCIContainerConfigKey(SecretKey{1})
	req, _, err = s.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.Action != nodeops.ContainerRelease || req.Container != id || req.ReleaseConfig == nil ||
		req.ReleaseConfig.Environment["MODE"] == nil || *req.ReleaseConfig.Environment["MODE"] != mode {
		t.Fatal("release did not dispatch explicit configuration")
	}
	owned := map[string]string{"environment.MODE": strings.Repeat("a", 64), "labels.obsolete": strings.Repeat("b", 64)}
	must(s.CompleteNodeOperation(ctx, d.Node, 1, update.ID, nodeops.Succeeded, "", &nodeops.Result{
		Container: &nodeops.Container{Name: "web", FullID: id}, CIRuntime: owned,
	}, time.Now()))
	d.RunNumber = 3
	d.Environment = nil
	d.Labels = nil
	_, err = s.DeclareCI(ctx, token, "run3", d)
	must(err)
	req, _, err = s.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.ReleaseConfig != nil || req.CIRuntime["environment.MODE"] != owned["environment.MODE"] || req.CIRuntime["labels.obsolete"] != owned["labels.obsolete"] {
		t.Fatal("configuration baseline was not preserved")
	}
	// Two applications/environments managed by the same credential may use the same external delivery key.
	preview := d
	preview.Target = "preview"
	preview.Container = "worker"
	preview.RunNumber = 1
	other, err := s.DeclareCI(ctx, token, "run1", preview)
	must(err)
	if other.ID == first.ID || other.Revision != 1 {
		t.Fatal("cross-target delivery collision", other)
	}
	replay, err := s.DeclareCI(ctx, token, "run1", preview)
	must(err)
	if other.ID != replay.ID {
		t.Fatal(replay)
	}

	_, err = s.CancelCIContainerDeployment(ctx, token, other.ID, time.Now())
	must(err)
	_, gen, err := s.IssueAgentCredential(ctx, "next-node", time.Hour)
	must(err)
	before, err := s.FindCIContainerTarget(ctx, admin, preview.Node, preview.Container, 1)
	must(err)
	next := before
	next.Node = "next-node"
	next.Generation = gen
	_, err = s.UpdateCIBinding(ctx, admin, before, next, BindingDecision{})
	must(err)
	historical, err := s.ReadCIContainerDeployment(ctx, token, other.ID, time.Now())
	must(err)
	if historical.Agent != preview.Node || historical.State != nodeops.Failed {
		t.Fatal(historical)
	}

}

func TestCIDeclarationConcurrentReplayAndRebind(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.EnsureLocalExecutor(ctx))
	admin, err := s.InitializeAdmin(ctx, "admin", "strong-password", time.Hour)
	must(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "build", CINodeGrant{Node: LocalExecutorID, Generation: 1}, false))
	d := CIDeclaration{Project: "app", Target: "prod", Kind: "compose", Node: LocalExecutorID, Source: "https://git.example/123", RunNumber: 1, Compose: "services: {web: {image: registry.test/app@sha256:" + strings.Repeat("3", 64) + "}}", RunURL: "https://git.example/123/actions/1", Commit: strings.Repeat("a", 40)}
	type result struct {
		r   CIDeclarationReceipt
		err error
	}
	results := make(chan result, 6)
	for range 6 {
		go func() { r, e := s.DeclareCI(ctx, token, "job", d); results <- result{r, e} }()
	}
	first := <-results
	must(first.err)
	for range 5 {
		r := <-results
		must(r.err)
		if first.r.ID != r.r.ID {
			t.Fatal("split admission", r, first)
		}
	}
	history, err := s.PageCIPipelineRuns(ctx, admin, d.Target, "", 10)
	must(err)
	if len(history.Items) != 1 || history.Items[0].Images["web"] == "" || history.Items[0].RunURL != d.RunURL || history.Items[0].Commit != d.Commit || history.Items[0].Revision != 1 {
		t.Fatal(history)
	}
	// A terminal deployment has released the target and permits a deliberate placement change.
	_, err = s.db.Exec("UPDATE deployments SET state='failed' WHERE id=?", first.r.ID)
	must(err)
	_, generation, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	must(err)
	must(s.RecordAgentCapabilities(ctx, "edge", generation, nodecaps.Supported()))
	must(s.SetCINodeGrant(ctx, admin, "build", CINodeGrant{Node: "edge", Generation: generation}, false))
	var instance string
	must(s.db.QueryRow("SELECT instance_id FROM targets WHERE id=?", d.Target).Scan(&instance))
	next := d
	next.Node = "edge"
	next.RunNumber = 2
	next.ExpectedRevision = &first.r.Revision
	next.RebindFrom = &CIPreviousBinding{Node: LocalExecutorID, Generation: 1, InstanceID: instance}
	next.RebindFrom.InstanceID = "incorrect"
	if _, err = s.DeclareCI(ctx, token, "second", next); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	next.RebindFrom.InstanceID = instance
	rebound, err := s.DeclareCI(ctx, token, "second", next)
	must(err)
	if rebound.Revision != 2 {
		t.Fatal(rebound)
	}
	old, err := s.DeclareCI(ctx, token, "job", d)
	must(err)
	if old.ID != first.r.ID || old.State != "failed" {
		t.Fatal(old)
	}
}

func TestCIDeclarationRequiresExplicitBoundAdoption(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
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
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 1)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "build", CINodeGrant{Node: LocalExecutorID, Generation: 1}, false))
	original := strings.Repeat("f", 64)
	_, err = s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "prod", Kind: "container", Node: LocalExecutorID, Generation: 1, Container: "web", Repository: "registry.example", MigrationContainerID: original})
	must(err)
	d := CIDeclaration{Project: "app", Target: "prod", Node: LocalExecutorID, Kind: "container", Container: "web", Repository: "registry.example", Image: "registry.example/team/app@sha256:" + strings.Repeat("d", 64), Source: "git/123", RunNumber: 1}
	if _, err := s.DeclareCI(ctx, token, "run", d); !errors.Is(err, ErrConflict) {
		t.Fatal("implicit adoption", err)
	}
	d.AdoptContainerID = strings.Repeat("0", 64)
	if _, err := s.DeclareCI(ctx, token, "run", d); !errors.Is(err, ErrConflict) {
		t.Fatal("wrong identity", err)
	}
	d.AdoptContainerID = original
	op, err := s.DeclareCI(ctx, token, "run", d)
	must(err)
	req, _, err := s.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.Container != original {
		t.Fatal(req)
	}
	newID := strings.Repeat("e", 64)
	must(s.CompleteNodeOperation(ctx, d.Node, 1, op.ID, nodeops.Succeeded, "", &nodeops.Result{Container: &nodeops.Container{Name: "web", FullID: newID}}, time.Now()))
	d.RunNumber++
	_, err = s.DeclareCI(ctx, token, "next", d)
	must(err)
	req, _, err = s.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.Container != newID {
		t.Fatal("adoption should follow owned replacement", req)
	}
}
