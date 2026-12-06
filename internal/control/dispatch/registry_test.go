package dispatch_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/dispatch/dispatchtest"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	core "github.com/maxtanforge/moori/internal/core/registry"
	"github.com/maxtanforge/moori/internal/core/release"
	node "github.com/maxtanforge/moori/internal/node/registry"
)

func TestRegistryCredentialsRequireTrustedNodeTransport(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	admin, err := store.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	agent, generation, err := store.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.RecordAgentCapabilities(ctx, "edge", generation, nodecaps.Supported()); err != nil {
		t.Fatal(err)
	}
	if err := store.RegisterAssignedTarget(ctx, "team", "prod", "edge", generation); err != nil {
		t.Fatal(err)
	}
	key := storage.SecretKey{13}
	const image = "registry.example/team/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	item, err := store.CreateHumanRegistry(ctx, admin, key, storage.RegistryInput{Name: "Shared", Host: "registry.example", Username: "user", Password: "test-only-password"})
	if err != nil {
		t.Fatal(err)
	}
	artifact, err := release.Compile(ctx, []byte("services: {web: {image: '"+image+"'}}"), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.PublishRelease(ctx, "team", "r1", artifact); err != nil {
		t.Fatal(err)
	}
	ci, err := store.IssueServiceCredential(ctx, "ci", "team", "prod", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AdmitPublishedRelease(ctx, ci, storage.Admission{ID: "task", Project: "team", Target: "prod", Key: "one", Release: "r1"}); err != nil {
		t.Fatal(err)
	}
	offer, err := store.NextOffer(ctx, "edge", generation, time.Now(), time.Minute)
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.Handle("POST /agent/v1/executions/{execution}/registry", dispatch.CredentialRegistryEndpoint(store, key))
	mux.Handle("POST /agent/v1/operations/{operation}/registry", dispatch.CredentialRegistryOperationEndpoint(store, key))
	srv := dispatchtest.New(t, store, mux)
	client := node.NewTunnelClient(srv.Pair(t, agent))
	forged := httptest.NewRequest("POST", "/agent/v1/executions/"+offer.Execution+"/registry", nil)
	forged.Header.Set("Authorization", "Bearer "+agent)
	forged.Header.Set("X-Forwarded-Proto", "https")
	rejected := httptest.NewRecorder()
	mux.ServeHTTP(rejected, forged)
	if rejected.Code != http.StatusUnauthorized {
		t.Fatalf("raw bearer on a proxy hop: %d", rejected.Code)
	}
	defer client.Close()
	result, err := client.Fetch(ctx, offer.Execution, offer.Digest)
	if err != nil || result[image].Password != "test-only-password" {
		t.Fatalf("paired node did not receive credential: %v", err)
	}
	if _, err := client.Fetch(ctx, offer.Execution, "sha256:"+strings.Repeat("0", 64)); !errors.Is(err, core.ErrDenied) {
		t.Fatalf("different digest was not denied: %v", err)
	}
	if err := store.RecordNodeOperationCapability(ctx, "edge", generation, time.Now()); err != nil {
		t.Fatal(err)
	}
	op, err := store.QueueNodeOperation(ctx, admin, "edge", generation, nodeops.Request{Action: nodeops.RegistryVerify, RegistryID: item.ID, Image: image}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.FetchOperation(ctx, op.ID); !errors.Is(err, core.ErrDenied) {
		t.Fatal("unclaimed operation", err)
	}
	if _, _, err := store.NextNodeOperation(ctx, "edge", generation, time.Now()); err != nil {
		t.Fatal(err)
	}
	cred, err := client.FetchOperation(ctx, op.ID)
	if err != nil || cred.Password != "test-only-password" {
		t.Fatal("remote operation did not receive shared credential", err)
	}
	if err := store.SetHumanRegistryEnabled(ctx, admin, item.ID, false); err != nil {
		t.Fatal(err)
	}
	anonymous, err := client.Fetch(ctx, offer.Execution, offer.Digest)
	if err != nil || len(anonymous) != 0 {
		t.Fatalf("anonymous execution was rejected or got credentials: %v", err)
	}
}
