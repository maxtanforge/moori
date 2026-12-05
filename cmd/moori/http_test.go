package main

import (
	"context"
	"crypto/tls"
	"database/sql"
	"errors"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
	"github.com/maxtanforge/moori/internal/transport/nodetunnel"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"testing"
	"time"
)

func TestFailedStartupDoesNotPruneAudit(t *testing.T) {
	ctx := t.Context()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	path := filepath.Join(t.TempDir(), "moori.db")
	store, err := storage.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, `INSERT INTO project_audit(project,action,actor,subject,detail,created_at)
 VALUES ('','test.action','test','resource','','2000-01-01 00:00:00')`); err != nil {
		t.Fatal(err)
	}
	err = serve(ctx, []string{"-db", path, "-addr", listener.Addr().String(), "-host-metrics=false", "-local-execution=off", "-log-budget=0"})
	var bind *net.OpError
	if !errors.As(err, &bind) {
		t.Fatalf("expected listener bind error, got %v", err)
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM project_audit WHERE action='test.action'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("startup failure changed audit: %d, %v", count, err)
	}
}

func TestServeHTTPWithoutCertificates(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	ctx, cancel := context.WithCancel(context.Background())
	dataDir := t.TempDir()
	t.Setenv("MOORI_DATA_DIR", dataDir)
	t.Chdir(t.TempDir())
	db := filepath.Join(dataDir, "moori.db")
	store, err := storage.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	token, _, err := store.IssueAgentCredential(ctx, "node", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		done <- serve(ctx, []string{"-addr", address, "-host-metrics=false", "-local-execution", "off"})
	}()
	defer func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(10 * time.Second):
			t.Error("server did not stop")
		}
	}()
	client := &http.Client{Transport: http.DefaultTransport.(*http.Transport).Clone(), Timeout: time.Second}
	defer client.CloseIdleConnections()
	for i := 0; i < 50; i++ {
		select {
		case err := <-done:
			done <- nil
			t.Fatalf("server refused certificate-free startup: %v", err)
		default:
		}
		response, err := client.Get("http://" + address + "/healthz")
		if err == nil {
			response.Body.Close()
			if response.StatusCode != 200 {
				t.Fatalf("health %d", response.StatusCode)
			}
			for _, path := range []string{"/api/healthz", "/api/readyz", "/api/livez"} {
				probe, err := client.Get("http://" + address + path)
				if err != nil {
					t.Fatal(err)
				}
				probe.Body.Close()
				if probe.StatusCode != http.StatusOK || probe.Header.Get("X-Trace-ID") == "" {
					t.Fatalf("probe %s: status %d, trace %q", path, probe.StatusCode, probe.Header.Get("X-Trace-ID"))
				}
			}
			for _, check := range []struct {
				method, path string
				status       int
			}{
				{"POST", "/api/v1/deployments", http.StatusUnauthorized},
				{"GET", "/api/v1/deployments/dep-test", http.StatusUnauthorized},
				{"POST", "/api/v1/deployments/dep-test/cancel", http.StatusUnauthorized},
				{"GET", "/api/v1/deployments/dep-test/logs", http.StatusUnauthorized},
				{"POST", "/api/v1/releases", http.StatusUnauthorized},
				{"PUT", "/api/v1/deployments/dep-test", http.StatusMethodNotAllowed},
			} {
				req, err := http.NewRequestWithContext(ctx, check.method, "http://"+address+check.path, nil)
				if err != nil {
					t.Fatal(err)
				}
				resp, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				resp.Body.Close()
				if resp.StatusCode != check.status || resp.Header.Get("X-Trace-ID") == "" {
					t.Fatalf("%s %s: status %d, trace %q", check.method, check.path, resp.StatusCode, resp.Header.Get("X-Trace-ID"))
				}
			}
			for _, path := range []string{"/agent/v1/connect", "/agent/v1/exec-stream", "/agent/v1/log-stream/next", "/agent/v1/operations/id/registry", "/v1/enroll"} {
				reply, err := client.Get("http://" + address + path)
				if err != nil {
					t.Fatal(err)
				}
				reply.Body.Close()
				if reply.StatusCode != http.StatusNotFound {
					t.Fatalf("public %s = %d", path, reply.StatusCode)
				}
			}
			authority, err := nodeidentity.LoadAuthority(db + ".authority")
			if err != nil {
				t.Fatal(err)
			}
			node, err := nodeidentity.LoadClient(t.TempDir(), authority.Invitation(token))
			if err != nil {
				t.Fatal(err)
			}
			target := &url.URL{Scheme: "ws", Host: address, Path: nodetunnel.Path}
			dial := func(cfg *tls.Config) agentwire.TunnelDial {
				return func(ctx context.Context) (net.Conn, error) { return nodetunnel.DialTLS(ctx, target, nil, cfg) }
			}
			bootstrap := dial(node.TLSConfig()).HTTP(5*time.Second, 5*time.Second)
			defer bootstrap.CloseIdleConnections()
			req, err := http.NewRequestWithContext(ctx, "GET", "https://moori.internal/agent/v1/log-stream/next", nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer "+token)
			unpaired, err := bootstrap.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			unpaired.Body.Close()
			if unpaired.StatusCode != http.StatusUnauthorized {
				t.Fatalf("unpaired node: %d", unpaired.StatusCode)
			}
			if err = node.Enroll(ctx, bootstrap); err != nil {
				t.Fatal(err)
			}
			// An already paired node can reconnect on the original public URL.
			target.Path = nodetunnel.LegacyPath
			channel, err := dial(node.TLSConfig()).Control(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer channel.Close()
			poll, err := agentwire.Encode(agentwire.KindPoll, struct{}{})
			if err != nil {
				t.Fatal(err)
			}
			if err := channel.Send(poll); err != nil {
				t.Fatal(err)
			}
			reply, err := channel.Receive()
			if err != nil || reply.Kind != agentwire.KindIdle {
				t.Fatalf("credential session: %v %v", reply, err)
			}
			if err := store.RevokeAgentCredential(ctx, "node"); err != nil {
				t.Fatal(err)
			}
			if err := channel.Send(poll); err == nil {
				if _, err := channel.Receive(); err == nil {
					t.Fatal("revoked credential retained live session")
				}
			}
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("HTTP server did not start")
}
