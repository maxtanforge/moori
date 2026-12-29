package storage

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/deployment"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/pipeline"
)

func TestFirstExternalVolumeRequiresGrantBeforeDispatch(t *testing.T) {
	for _, kind := range []string{"container", "compose"} {
		t.Run(kind, func(t *testing.T) {
			ctx := t.Context()
			s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			must(s.EnsureLocalExecutor(ctx))
			admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
			must(err)
			token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
			must(err)
			must(s.SetCINodeGrant(ctx, admin, "build", pipeline.NodeGrant{Node: LocalExecutorID, Generation: 1}, false))
			must(s.RecordNodeOperationCapability(ctx, LocalExecutorID, 1, time.Now()))
			image := "registry.example/team/app@sha256:" + strings.Repeat("1", 64)
			d := CIDeclaration{Project: "app", Target: "prod", Kind: kind, Node: LocalExecutorID, Source: "git/repo", RunNumber: 1}
			if kind == "container" {
				volumes := []string{"shared:/data:ro"}
				d.Container = "app"
				d.Image = image
				d.Repository = "registry.example"
				d.Runtime = &nodeops.ContainerEdit{ExternalVolumes: &volumes}
			} else {
				d.Compose = "services: {app: {image: '" + image + "', volumes: ['shared:/data:ro']}}\nvolumes: {shared: {external: true, name: shared}}"
			}
			_, err = s.DeclareCI(ctx, token, "run1", d)
			if !errors.Is(err, ErrAccessDenied) {
				t.Fatalf("missing grant should prevent launch: %v", err)
			}
			var instance string
			must(s.db.QueryRow("SELECT instance_id FROM targets WHERE project='app' AND id='prod'").Scan(&instance))
			var jobs int
			must(s.db.QueryRow("SELECT (SELECT count(*) FROM deployments)+(SELECT count(*) FROM node_operations)").Scan(&jobs))
			if jobs != 0 {
				t.Fatalf("created %d jobs before authorization", jobs)
			}
			grant := VolumeGrant{Project: "app", Target: "prod", InstanceID: instance}
			must(s.SetVolumeGrant(ctx, admin, LocalExecutorID, 1, "shared", grant, false))
			_, err = s.DeclareCI(ctx, token, "run1", d)
			must(err)
			must(s.SetVolumeGrant(ctx, admin, LocalExecutorID, 1, "shared", grant, true))
			if kind == "container" {
				_, _, err = s.NextNodeOperation(ctx, LocalExecutorID, 1, time.Now())
			} else {
				_, err = s.NextOffer(ctx, LocalExecutorID, 1, time.Now(), time.Minute)
			}
			if !errors.Is(err, sql.ErrNoRows) {
				t.Fatalf("revoked permission dispatched: %v", err)
			}
		})
	}
}

func TestComposeUpdateRequiresOnlyPreviouslyMaterializedKeys(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.EnsureLocalExecutor(ctx))
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	must(err)
	token, err := s.IssueCIPipelineToken(ctx, admin, "build", 24)
	must(err)
	must(s.SetCINodeGrant(ctx, admin, "build", pipeline.NodeGrant{Node: LocalExecutorID, Generation: 1}, false))
	image := "registry.example/team/app@sha256:" + strings.Repeat("a", 64)
	d := CIDeclaration{Project: "app", Target: "prod", Kind: "compose", Node: LocalExecutorID, Source: "git/repo", RunNumber: 1}
	d.Compose = "services: {app: {image: '" + image + "', volumes: ['data:/data']}}\nvolumes: {data: {}}"
	first, err := s.DeclareCI(ctx, token, "r1", d)
	must(err)
	offer, err := s.NextOffer(ctx, LocalExecutorID, 1, time.Now(), time.Minute)
	must(err)
	if offer.ID != first.ID {
		t.Fatal(offer.ID)
	}
	for i, state := range []deployment.State{deployment.Executing, deployment.Verifying, deployment.Succeeded} {
		must(s.ApplyEvent(ctx, Event{ID: string(state), Execution: offer.Execution, Agent: offer.Agent, Generation: offer.Generation, Sequence: int64(i + 1), State: state}))
	}
	d.RunNumber = 2
	d.Compose = "services: {app: {image: '" + image + "', volumes: ['data:/data','cache:/cache']}}\nvolumes: {data: {}, cache: {}}"
	second, err := s.DeclareCI(ctx, token, "r2", d)
	must(err)
	offer, err = s.NextOffer(ctx, LocalExecutorID, 1, time.Now(), time.Minute)
	must(err)
	if offer.ID != second.ID {
		t.Fatal(offer.ID)
	}
	var snap struct {
		Owner string   `json:"volume_owner"`
		Keys  []string `json:"existing_volume_keys"`
	}
	must(json.Unmarshal([]byte(offer.Document), &snap))
	if len(snap.Owner) != 32 || len(snap.Keys) != 1 || snap.Keys[0] != "data" {
		t.Fatalf("wrong existing private volume keys: %#v", snap)
	}
}
