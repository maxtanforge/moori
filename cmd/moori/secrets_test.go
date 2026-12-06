package main

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

func TestControlSecretKeyAutomaticallyLoadsAndPreservesVault(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db := filepath.Join(dir, "moori.db")
	path := defaultSecretKeyPath(db)
	if path != filepath.Join(dir, "moori.key") {
		t.Fatalf("default path: %s", path)
	}
	store, err := storage.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, err := controlSecretKey(ctx, store, path, false); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("explicit missing path should not be created: %v", err)
	}
	key, err := controlSecretKey(ctx, store, path, true)
	if err != nil || key == (storage.SecretKey{}) {
		t.Fatalf("automatic initialization failed: %v", err)
	}
	admin, err := store.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	entry, err := store.CreateHumanRegistry(ctx, admin, key, storage.RegistryInput{Name: "Private", Host: "registry.example", Username: "user", Password: "test-token"})
	if err != nil || !entry.HasCredential {
		t.Fatalf("saving a private registry with the automatic key failed: %v", err)
	}
	if again, err := controlSecretKey(ctx, store, path, true); err != nil || again != key {
		t.Fatalf("existing key was not reused: %v", err)
	}
	backup := filepath.Join(dir, "backup.key")
	if err := os.Rename(path, backup); err != nil {
		t.Fatal(err)
	}
	if missing, err := controlSecretKey(ctx, store, path, true); err != nil || missing != (storage.SecretKey{}) {
		t.Fatalf("missing vault key should disable credential access: %v", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("automatic startup replaced the missing original key: %v", err)
	}
	wrong := filepath.Join(dir, "wrong.key")
	if err := createSecretKey(wrong); err != nil {
		t.Fatal(err)
	}
	if _, err := controlSecretKey(ctx, store, wrong, false); !errors.Is(err, storage.ErrSecretKey) {
		t.Fatalf("wrong key was accepted: %v", err)
	}
	if restored, err := controlSecretKey(ctx, store, backup, false); err != nil || restored != key {
		t.Fatalf("explicit original key was not accepted: %v", err)
	}
}

func TestControlSecretKeyPreservesQueuedCIConfiguration(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db := filepath.Join(dir, "moori.db")
	path := defaultSecretKeyPath(db)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	store, err := storage.Open(ctx, db)
	must(err)
	t.Cleanup(func() { store.Close() })
	key, err := controlSecretKey(ctx, store, path, true)
	must(err)
	store.UseCIContainerConfigKey(key)
	now := time.Now()
	must(store.EnsureLocalExecutor(ctx))
	must(store.RecordNodeOperationCapability(ctx, storage.LocalExecutorID, 1, now))
	must(store.RegisterContainerTarget(ctx, "app", "prod", storage.LocalExecutorID, 1, "app", "registry.example", ""))
	token, err := store.IssueServiceCredential(ctx, "build", "app", "prod", now.Add(time.Hour))
	must(err)
	image := "registry.example/team/app@sha256:" + strings.Repeat("a", 64)
	mode := "production"
	config := &nodeops.ContainerReleaseConfig{Environment: map[string]*string{"MODE": &mode}}
	op, err := store.QueueCIContainerDeploymentWithConfig(ctx, token, "app", "prod", "run", image, now, config)
	must(err)

	saved := filepath.Join(dir, "saved.key")
	must(os.Rename(path, saved))
	missing, err := controlSecretKey(ctx, store, path, true)
	must(err)
	if missing != (storage.SecretKey{}) {
		t.Fatal("startup regenerated the key for a queued CI deployment")
	}
	store.UseCIContainerConfigKey(missing)
	if _, _, err := store.NextNodeOperation(ctx, storage.LocalExecutorID, 1, now); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("dispatch without the key: %v", err)
	}
	status, err := store.ReadCIContainerDeployment(ctx, token, op.ID, now)
	must(err)
	if status.State != nodeops.Queued {
		t.Fatalf("deployment did not stay queued: %s", status.State)
	}
	must(os.Rename(saved, path))
	restored, err := controlSecretKey(ctx, store, path, true)
	must(err)
	store.UseCIContainerConfigKey(restored)
	request, _, err := store.NextNodeOperation(ctx, storage.LocalExecutorID, 1, now)
	must(err)
	if request.Operation != op.ID || request.ReleaseConfig == nil || request.ReleaseConfig.Environment["MODE"] == nil ||
		*request.ReleaseConfig.Environment["MODE"] != mode {
		t.Fatal("queued configuration was unavailable after restoring the key")
	}
}
