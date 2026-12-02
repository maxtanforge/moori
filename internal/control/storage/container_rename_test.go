package storage

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

func TestRenameContainerBindings(t *testing.T) {
	for _, scenario := range []string{"late success", "name only", "empty edit", "retention", "restore queued", "confirmed failure", "manual recovery", "destination bound", "release queued", "release uncertain"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			now := time.Now()
			const host = "registry.example"
			image := host + "/team/app@sha256:" + strings.Repeat("a", 64)
			must(s.EnsureLocalExecutor(ctx))
			must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, now))
			session, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
			must(err)
			before, err := s.CreateCIPipelineTarget(ctx, session, CIPipelineTarget{Project: "project", Target: "prod", Kind: "container", Node: LocalExecutorID, Generation: 1, Container: "old", Repository: host})
			must(err)
			token, err := s.IssueServiceCredential(ctx, "ci", "project", "prod", now.Add(time.Hour))
			must(err)
			binding := ContainerWebhookBinding{Node: LocalExecutorID, Generation: 1, Container: "old", Repository: host}
			hook, err := s.CreateContainerWebhook(ctx, session, binding)
			must(err)
			req := nodeops.Request{Action: nodeops.ContainerRename, Target: strings.Repeat("a", 64), ExpectedName: "old", Name: "new"}
			if scenario == "destination bound" {
				binding.Container = "new"
				_, err = s.CreateContainerWebhook(ctx, session, binding)
				must(err)
				_, err = s.QueueNodeOperation(ctx, session, LocalExecutorID, 1, req, now)
				if !errors.Is(err, ErrConflict) {
					t.Fatalf("destination conflict: %v", err)
				}
				return
			}
			if strings.HasPrefix(scenario, "release ") {
				release, err := s.QueueCIContainerDeployment(ctx, token, "project", "prod", "release", image, now)
				must(err)
				if scenario == "release uncertain" {
					_, _, err = s.NextNodeOperation(ctx, LocalExecutorID, 1, now)
					must(err)
					must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, release.ID, nodeops.Uncertain, "interrupted", nil, now))
				}
				_, err = s.QueueNodeOperation(ctx, session, LocalExecutorID, 1, req, now)
				if !errors.Is(err, ErrTargetBusy) {
					t.Fatalf("busy release: %v", err)
				}
				return
			}
			if scenario == "empty edit" {
				req.Edit = &nodeops.ContainerEdit{}
			}
			if scenario == "late success" {
				req.Edit = &nodeops.ContainerEdit{Image: "private.example/web:latest"}
			}
			op, err := s.QueueNodeOperation(ctx, session, LocalExecutorID, 1, req, now)
			must(err)
			_, err = s.QueueCIContainerDeployment(ctx, token, "project", "prod", "release", image, now)
			if !errors.Is(err, ErrTargetBusy) {
				t.Fatalf("pending rename allowed CI: %v", err)
			}
			binding.Container = "new"
			_, err = s.CreateContainerWebhook(ctx, session, binding)
			if !errors.Is(err, ErrTargetBusy) {
				t.Fatalf("destination webhook: %v", err)
			}
			if scenario == "restore queued" {
				must(s.enterRecovery(ctx))
				var state string
				must(s.db.QueryRow("SELECT state FROM node_operations WHERE id=?", op.ID).Scan(&state))
				if state != "uncertain" {
					t.Fatalf("restore released a possibly claimed rename: %s", state)
				}
				return
			}
			_, _, err = s.NextNodeOperation(ctx, LocalExecutorID, 1, now)
			must(err)
			want := "new"
			switch scenario {
			case "retention":
				// An operation on another node can run retention before this node polls again.
				now = now.Add(31 * 24 * time.Hour)
				must(s.BindAgent(ctx, "other", 1, [32]byte{1}))
				must(s.RecordNodeOperationCapability(ctx, "other", 1, now))
				_, err = s.QueueNodeOperation(ctx, session, "other", 1, nodeops.Request{Action: nodeops.VolumeCreate, Name: "data"}, now)
				must(err)
				must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, now))
				_, err = s.QueueContainerWebhook(ctx, hook.ID, hook.Token, "after-prune", image, now)
				if !errors.Is(err, ErrTargetBusy) {
					t.Fatalf("retention discarded a live binding reservation: %v", err)
				}
				return
			case "name only", "empty edit":
				if err := s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Succeeded, "", nil, now); !errors.Is(err, ErrInvalid) {
					t.Fatalf("nil success receipt: %v", err)
				}
				// Other generations keep their independent name bindings.
				_, err = s.db.Exec("INSERT INTO container_webhooks(id,token_hash,actor,agent,generation,name,repository,project,target,registry_id) VALUES('earlier',zeroblob(32),'admin','@local',2,'old',?,'','','')", host)
				must(err)
				wrong := &nodeops.Result{Container: &nodeops.Container{FullID: strings.Repeat("b", 64), Name: req.Name}}
				if err := s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Succeeded, "", wrong, now); !errors.Is(err, ErrInvalid) {
					t.Fatalf("accepted unrelated container: %v", err)
				}
				good := &nodeops.Result{Container: &nodeops.Container{FullID: req.Target, Name: req.Name}}
				must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Succeeded, "", good, now))
				var old string
				must(s.db.QueryRow("SELECT name FROM container_webhooks WHERE id='earlier'").Scan(&old))
				if old != "old" {
					t.Fatalf("other generation was renamed to %q", old)
				}
			case "late success":
				now = now.Add(req.Action.Timeout() + time.Minute)
				must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, now))
				_, err = s.QueueContainerWebhook(ctx, hook.ID, hook.Token, "hook", image, now)
				if !errors.Is(err, ErrTargetBusy) {
					t.Fatalf("lost receipt allowed webhook: %v", err)
				}
				_, err = s.GetNodeOperation(ctx, session, LocalExecutorID, op.ID, now)
				must(err)
				var raw string
				must(s.db.QueryRow("SELECT request FROM node_operations WHERE id=?", op.ID).Scan(&raw))
				if strings.Contains(raw, "private.example") {
					t.Fatal("retained private edit")
				}
				good := &nodeops.Result{Container: &nodeops.Container{FullID: strings.Repeat("b", 64), Name: "new", Image: "registry.example/team/web:latest"}}
				if err := s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Succeeded, "", &nodeops.Result{}, now); !errors.Is(err, ErrInvalid) {
					t.Fatalf("invalid receipt: %v", err)
				}
				must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Succeeded, "", good, now))
			case "manual recovery":
				must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Uncertain, "interrupted", nil, now))
				next := before
				next.Container = "new"
				_, err = s.UpdateCIBinding(ctx, session, before, next, BindingDecision{Hooks: map[string]string{hook.ID: "revoke"}})
				must(err)
				hook, err = s.CreateContainerWebhook(ctx, session, binding)
				must(err)
			case "confirmed failure":
				want = "old"
				must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, op.ID, nodeops.Failed, "name in use", nil, now))
			}
			page, err := s.PageContainerDeploymentRuns(ctx, session, LocalExecutorID, 1, want, "", "", 10)
			must(err)
			if scenario == "late success" {
				if len(page.Items) != 1 || page.Items[0].ID != op.ID || page.Items[0].Image != "registry.example/team/web:latest" {
					t.Fatalf("missing replacement history: %+v", page)
				}
			} else if len(page.Items) != 0 {
				t.Fatalf("unexpected deployment history: %+v", page)
			}
			for _, kind := range []string{"ci", "hook"} {
				var delivery nodeops.Operation
				if kind == "ci" {
					delivery, err = s.QueueCIContainerDeployment(ctx, token, "project", "prod", "release", image, now)
				} else {
					delivery, err = s.QueueContainerWebhook(ctx, hook.ID, hook.Token, "hook", image, now)
				}
				must(err)
				job, _, err := s.NextNodeOperation(ctx, LocalExecutorID, 1, now)
				must(err)
				if job.Operation != delivery.ID || job.Name != want {
					t.Fatalf("%s delivered to %+v, want %s", kind, job, want)
				}
				must(s.CompleteNodeOperation(ctx, LocalExecutorID, 1, job.Operation, nodeops.Succeeded, "", &nodeops.Result{}, now))
			}
		})
	}
}
