package dispatch_test

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/dispatch/dispatchtest"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/deployment"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/release"
	"github.com/maxtanforge/moori/internal/node/executor"
	"github.com/maxtanforge/moori/internal/node/ledger"
	"github.com/maxtanforge/moori/internal/node/secrets"
	"github.com/maxtanforge/moori/internal/node/session"
	"github.com/maxtanforge/moori/internal/platform/execlog"
)

func TestAgentCredentialGatewaySecretDelivery(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	dir := t.TempDir()
	control, err := storage.Open(ctx, filepath.Join(dir, "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer control.Close()
	agentToken, _, err := control.IssueAgentCredential(ctx, "agent", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := control.RecordAgentCapabilities(ctx, "agent", 1, nodecaps.Supported()); err != nil {
		t.Fatal(err)
	}
	if err := control.RegisterAssignedTarget(ctx, "project", "target", "agent", 1); err != nil {
		t.Fatal(err)
	}
	key := storage.SecretKey{42}
	const value = "test-only-versioned-secret"
	if err := control.PutSecret(ctx, key, "project", "target", "PASSWORD", "v1", []byte(value)); err != nil {
		t.Fatal(err)
	}
	if err := control.SetTargetSecrets(ctx, "project", "target", "cfg1", storage.SecretBindings{
		Secrets: map[string]string{"PASSWORD": "v1"}, Services: map[string][]string{"web": {"PASSWORD"}},
	}); err != nil {
		t.Fatal(err)
	}
	artifact, err := release.Compile(ctx, []byte("services: {web: {image: 'nginx@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}}"), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := control.PublishRelease(ctx, "project", "r1", artifact); err != nil {
		t.Fatal(err)
	}
	token, err := control.IssueServiceCredential(ctx, "ci", "project", "target", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	id, err := control.AdmitPublishedRelease(ctx, token, storage.Admission{ID: "deploy", Project: "project", Target: "target", Release: "r1", Key: "pipeline"})
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.Handle("GET /agent/v1/connect", dispatch.Endpoint(ctx, control, dispatch.EndpointOptions{}))
	mux.Handle("POST /agent/v1/executions/{execution}/secrets", dispatch.CredentialSecretEndpoint(control, key))
	srv := dispatchtest.New(t, control, mux)
	dial := srv.Pair(t, agentToken)
	fetch := secrets.NewTunnelClient(dial)
	unauth := httptest.NewRecorder()
	dispatch.RequirePairedNode(control, mux).ServeHTTP(unauth, httptest.NewRequest("POST", "/agent/v1/executions/deploy/secrets", nil))
	if unauth.Code != http.StatusUnauthorized {
		t.Fatal("anonymous secret fetch accepted")
	}
	defer fetch.Close()
	book, err := ledger.Open(ctx, filepath.Join(dir, "agent.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	logs, err := execlog.Open(filepath.Join(dir, "logs"), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	staged := make(chan string, 1)
	runner := executor.Runner{Ledger: book, Logs: logs, FetchSecrets: fetch.Fetch,
		SecretRoot: filepath.Join(dir, "staged"), SecretBudget: 1 << 20, Apply: func(_ context.Context, p executor.Plan) error {
			if p.Output != nil || strings.Contains(p.Compose, value) {
				t.Error("secret exposed to Compose arguments or diagnostics")
				return errors.New("invalid execution plan")
			}
			var plan struct {
				Secrets map[string]struct {
					File string `json:"file"`
				} `json:"secrets"`
			}
			if err := json.Unmarshal([]byte(p.Compose), &plan); err != nil {
				return err
			}
			path := plan.Secrets["PASSWORD"].File
			if data, err := os.ReadFile(path); err != nil || string(data) != value {
				return errors.New("secret mount source unavailable")
			}
			staged <- path
			return nil
		},
	}

	{
		otherToken, _, e := control.IssueAgentCredential(ctx, "other-agent", time.Hour)
		if e != nil {
			t.Fatal(e)
		}
		other := secrets.NewTunnelClient(srv.Pair(t, otherToken))
		defer other.Close()
		runner.FetchSecrets = func(ctx context.Context, execution, digest string) (map[string][]byte, error) {
			if _, e := other.Fetch(ctx, execution, digest); !errors.Is(e, secrets.ErrDenied) {
				t.Errorf("cross-agent secret access: %v", e)
				return nil, errors.New("cross-agent access accepted")
			}
			if _, e := fetch.Fetch(ctx, execution, "sha256:"+strings.Repeat("b", 64)); !errors.Is(e, secrets.ErrDenied) {
				t.Errorf("wrong snapshot accepted: %v", e)
				return nil, errors.New("wrong snapshot accepted")
			}
			return fetch.Fetch(ctx, execution, digest)
		}
	}
	client := session.Client{Session: session.Session{Ledger: book}, Execute: runner.RunAccepted, Interval: 20 * time.Millisecond,
		Dial: dial.Control}
	done := make(chan error, 1)
	go func() { done <- client.Run(ctx) }()
	defer func() { cancel(); <-done }()
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			t.Fatal("secret-enabled deployment did not complete")
		case <-tick.C:
			view, err := control.Get(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			if view.State != deployment.Succeeded {
				continue
			}
			entry, err := book.Get(ctx, view.Execution)
			if err != nil || strings.Contains(entry.Document, value) {
				t.Fatalf("secret was persisted to the ledger: %v", err)
			}
			select {
			case path := <-staged:
				if _, err := os.Stat(path); err != nil {
					t.Fatalf("active mount was removed after success: %v", err)
				}
			default:
				t.Fatal("completed deployment did not stage a mount")
			}
			return
		}
	}
}

func TestPairedCertificateLookupFailures(t *testing.T) {
	ctx := t.Context()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	h := dispatch.RequirePairedNode(db, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("failed lookup reached handler") }))
	check := func(want int) {
		t.Helper()
		req := httptest.NewRequest("GET", "/agent/v1/connect", nil)
		req.TLS = &tls.ConnectionState{PeerCertificates: []*x509.Certificate{{Raw: []byte("unbound")}}}
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != want {
			t.Errorf("lookup returned HTTP %d, want %d", res.Code, want)
		}
	}
	check(http.StatusUnauthorized)
	db.Close()
	check(http.StatusServiceUnavailable)
}

func TestPairedTunnelRejectsClassChange(t *testing.T) {
	ctx := t.Context()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	token, _, err := db.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	srv := dispatchtest.New(t, db, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	dial := srv.Pair(t, token)
	origin := dial.Endpoint()
	client := dial.HTTP(5*time.Second, 5*time.Second)
	defer client.CloseIdleConnections()
	for _, tc := range []struct {
		path string
		want int
	}{
		{"/data", http.StatusNoContent}, {"/agent/v1/connect", http.StatusForbidden},
	} {
		res, err := client.Get(origin.String() + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != tc.want {
			t.Fatalf("%s returned %d, want %d", tc.path, res.StatusCode, tc.want)
		}
	}
}
