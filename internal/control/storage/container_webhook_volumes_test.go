package storage

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWebhookVolumeAuthorityRequiresExplicitCurrentInstance(t *testing.T) {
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
	env, err := s.CreateCIPipelineTarget(ctx, admin, CIPipelineTarget{Project: "app", Target: "production", Node: LocalExecutorID, Generation: 1, Container: "web", Repository: "reg.example"})
	must(err)
	binding := ContainerWebhookBinding{Node: env.Node, Generation: 1, Container: env.Container, Repository: env.Repository, Project: env.Project, Target: env.Target}
	withInstance := func(value string) ContainerWebhookBinding {
		b := binding
		raw, err := json.Marshal(map[string]string{"instance_id": value})
		must(err)
		must(json.Unmarshal(raw, &b))
		return b
	}
	if _, err = s.CreateContainerWebhook(ctx, admin, withInstance(strings.Repeat("1", 32))); !errors.Is(err, ErrConflict) {
		t.Fatalf("accepted stale environment instance: %v", err)
	}
	for _, change := range []func(*ContainerWebhookBinding){func(b *ContainerWebhookBinding) { b.Project = "different" }, func(b *ContainerWebhookBinding) { b.Target = "other" }, func(b *ContainerWebhookBinding) { b.Container = "other" }} {
		b := withInstance(env.InstanceID)
		change(&b)
		if _, err = s.CreateContainerWebhook(ctx, admin, b); !errors.Is(err, ErrConflict) {
			t.Fatalf("accepted mismatched scope: %v", err)
		}
	}
	resolve := func(access ContainerWebhookAccess) string {
		t.Helper()
		b, _, err := findContainerWebhook(ctx, s.db, access.ID, access.Token)
		must(err)
		return b.operation(b.probeImage()).CIVolumeOwner
	}
	must(s.SetVolumeGrant(ctx, admin, env.Node, env.Generation, "assets", VolumeGrant{Project: env.Project, Target: env.Target, InstanceID: env.InstanceID, Mode: "ro"}, false))
	checkQueued := func(access ContainerWebhookAccess, owner string) {
		t.Helper()
		op, err := s.QueueContainerWebhook(ctx, access.ID, access.Token, "run", env.Repository+"/app@sha256:"+strings.Repeat("d", 64), now)
		must(err)
		var gotOwner, grant string
		must(s.db.QueryRowContext(ctx, "SELECT coalesce(json_extract(request,'$.ci_volume_owner'),''),coalesce(json_extract(request,'$.ci_volume_grants.assets'),'') FROM node_operations WHERE id=?", op.ID).Scan(&gotOwner, &grant))
		if gotOwner != owner || (grant == "ro") != (owner != "") {
			t.Fatal("incorrect queued webhook volume permissions")
		}
		_, err = s.db.ExecContext(ctx, "UPDATE node_operations SET state='succeeded',result='{}' WHERE id=?", op.ID)
		must(err)
	}
	legacy, err := s.CreateContainerWebhook(ctx, admin, binding)
	must(err)
	if resolve(legacy) != "" {
		t.Fatal("registry metadata authorized a legacy webhook")
	}
	checkQueued(legacy, "")
	must(s.RevokeContainerWebhook(ctx, admin, legacy.ID))
	hook, err := s.CreateContainerWebhook(ctx, admin, withInstance(env.InstanceID))
	must(err)
	if resolve(hook) != env.InstanceID {
		t.Fatal("explicit binding was not retained")
	}
	assertCurrent := func(expected bool) {
		t.Helper()
		page, err := s.ListContainerWebhooks(ctx, admin, "")
		must(err)
		if len(page.Items) != 1 {
			t.Fatal("missing hook")
		}
		data, err := json.Marshal(page.Items[0])
		must(err)
		var details struct {
			Instance string `json:"instance_id"`
			Current  bool   `json:"environment_current"`
		}
		must(json.Unmarshal(data, &details))
		if details.Instance != env.InstanceID || details.Current != expected {
			t.Fatal("incorrect webhook environment state", details.Current)
		}
	}
	checkQueued(hook, env.InstanceID)
	assertCurrent(true)
	_, err = s.db.ExecContext(ctx, "UPDATE targets SET instance_id=? WHERE id=?", strings.Repeat("2", 32), env.Target)
	must(err)
	assertCurrent(false)
	_, err = s.QueueContainerWebhook(ctx, hook.ID, hook.Token, "stale", env.Repository+"/app@sha256:"+strings.Repeat("d", 64), now)
	if !errors.Is(err, ErrAccessDenied) {
		t.Fatalf("stale bound hook admitted: %v", err)
	}
}
