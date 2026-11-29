package dispatch_test

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/transport/registrywire"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/storage"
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

	untrusted := http.NewServeMux()
	untrusted.Handle("POST /agent/v1/executions/{execution}/registry", dispatch.CredentialRegistryEndpoint(store, key))
	direct := httptest.NewServer(untrusted)
	defer direct.Close()
	endpoint := direct.URL + "/agent/v1/executions/" + offer.Execution + "/registry"
	req, err := http.NewRequest(http.MethodPost, endpoint, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+agent)
	req.Header.Set("X-Moori-Snapshot-Digest", offer.Digest)
	req.Header.Set("X-Forwarded-Proto", "https")
	resp, err := direct.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUpgradeRequired {
		t.Fatalf("untrusted forwarded proto was accepted: %d", resp.StatusCode)
	}

	trusted := http.NewServeMux()
	trusted.Handle("POST /agent/v1/executions/{execution}/registry", dispatch.CredentialRegistryEndpoint(store, key, netip.MustParsePrefix("127.0.0.1/32")))
	legacy := httptest.NewRecorder()
	req.RemoteAddr = "127.0.0.1:1234"
	trusted.ServeHTTP(legacy, req)
	if legacy.Code != http.StatusOK {
		t.Fatalf("trusted legacy gateway: %d", legacy.Code)
	}

	untrusted.Handle("POST /agent/v1/operations/{operation}/registry", dispatch.CredentialRegistryOperationEndpoint(store, key))
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS != nil || r.Header.Get("Authorization") != "" || r.Header.Get("X-Forwarded-Proto") != "" {
			t.Error("unexpected cleartext bearer, TLS, or proxy header at origin")
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil || bytes.Contains(raw, []byte(agent)) {
			t.Error("invalid request or exposed token")
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
		rec := httptest.NewRecorder()
		untrusted.ServeHTTP(rec, r)
		if rec.Code == http.StatusOK && (rec.Header().Get("Content-Type") != registrywire.MediaType || strings.Contains(rec.Body.String(), "test-only-password")) {
			t.Error("registry response was not sealed on the origin hop")
		}
		for name, values := range rec.Header() {
			for _, v := range values {
				w.Header().Add(name, v)
			}
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	}))
	defer origin.Close()
	originURL, _ := url.Parse(origin.URL)
	proxy := &httputil.ReverseProxy{Rewrite: func(req *httputil.ProxyRequest) {
		req.SetURL(originURL)
	}}
	gateway := httptest.NewTLSServer(proxy)
	defer gateway.Close()
	roots := x509.NewCertPool()
	roots.AddCert(gateway.Certificate())
	target, _ := url.Parse("wss" + strings.TrimPrefix(gateway.URL, "https"))
	client, err := node.NewCredentialClient(target, &tls.Config{RootCAs: roots}, agent)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	result, err := client.Fetch(ctx, offer.Execution, offer.Digest)
	if err != nil || result[image].Password != "test-only-password" {
		t.Fatalf("WSS gateway with no proxy configuration did not deliver credential: %v", err)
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
	plainURL, _ := url.Parse("ws" + strings.TrimPrefix(direct.URL, "http"))
	plain, err := node.NewCredentialClient(plainURL, nil, agent)
	if err != nil {
		t.Fatal(err)
	}
	defer plain.Close()
	if _, err := plain.Fetch(ctx, offer.Execution, offer.Digest); !errors.Is(err, core.ErrSecureTransport) {
		t.Fatalf("plain Agent with private registry: %v", err)
	}
	if err := store.SetHumanRegistryEnabled(ctx, admin, item.ID, false); err != nil {
		t.Fatal(err)
	}
	anonymous, err := plain.Fetch(ctx, offer.Execution, offer.Digest)
	if err != nil || len(anonymous) != 0 {
		t.Fatalf("anonymous execution was rejected or got credentials: %v", err)
	}
}
