package web

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/ci"
	"github.com/maxtanforge/moori/internal/control/human"
	"github.com/maxtanforge/moori/internal/control/human/registries"
	"github.com/maxtanforge/moori/internal/control/human/stream"
	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/deployment"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/release"
	"github.com/maxtanforge/moori/internal/transport/execstream"
	"github.com/maxtanforge/moori/internal/transport/imagearchive"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
)

func TestBrowserDirectHTTP(t *testing.T) {
	testBrowserSession(t, false)
}

func TestBrowserHTTPSWithRewrittenProxyHost(t *testing.T) {
	testBrowserSession(t, true)
}

type solidFixtureTerminal struct{ *strings.Reader }

func (solidFixtureTerminal) Write(p []byte) (int, error)            { return len(p), nil }
func (solidFixtureTerminal) Close() error                           { return nil }
func (solidFixtureTerminal) Resize(context.Context, int, int) error { return nil }
func (solidFixtureTerminal) ExitCode(context.Context) int           { return 0 }

func testBrowserSession(t *testing.T, viaProxy bool) {
	t.Helper()
	browser := os.Getenv("MOORI_BROWSER_BIN")
	if browser == "" {
		t.Skip("set MOORI_BROWSER_BIN")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.EnsureLocalExecutor(ctx); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mountSolid(mux, true)
	mountConsoleAliases(mux)
	mountPublicAssets(mux)
	authority, err := nodeidentity.LoadAuthority(filepath.Join(t.TempDir(), "authority"))
	if err != nil {
		t.Fatal(err)
	}
	nodeState, err := observability.OpenNodeState(ctx, filepath.Join(t.TempDir(), "nodes.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer nodeState.Close()
	health, err := observability.Open(ctx, filepath.Join(t.TempDir(), "metrics.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer health.Close()
	containerID := strings.Repeat("c", 64)
	now := time.Now()
	usedImage, spareImage := "sha256:"+strings.Repeat("a", 64), "sha256:"+strings.Repeat("b", 64)
	bridge := strings.Repeat("d", 64)
	inventory := fmt.Appendf(nil, `{
		"generated_at":%q,"available":true,"container_count":1,
		"containers":[{"id":"test-exited","full_id":%q,"name":"test-exited","state":"exited","health":"unhealthy","image":"registry.fixture.test/team/nginx:v1","image_id":%q}],
		"images":[{"id":"used","full_id":%q,"tags":["nginx:used"],"container_count":1,"size":1500},
		          {"id":"spare","full_id":%q,"tags":["nginx:spare"],"container_count":0,"size":1000}],
		"networks":[{"name":"bridge","id":%q,"driver":"bridge","scope":"local","protected":true}],
		"compose_projects":[{"name":"stack","services":["web"]}]
	}`, now.UTC().Format(time.RFC3339Nano), containerID, usedImage, usedImage, spareImage, bridge)
	revision := strings.Repeat("a", 64)
	initialYAML := "services:\n  web:\n    image: nginx:stable\n"
	nextYAML := "services:\n  web:\n    image: nginx:alpine\n"
	archives := new(imagearchive.Relay)
	vaultKey := storage.SecretKey{1}

	if err := nodeState.RecordInventory(ctx, storage.LocalExecutorID, 1, inventory, now); err != nil {
		t.Fatal(err)
	}
	for offset, cpu := range []int{15, 24} {
		at := now.Add(time.Duration(offset-2) * time.Minute)
		sample := at.UTC().Format(time.RFC3339Nano)
		metrics := fmt.Appendf(nil, `{"available":true,"generated_at":%q,"host":{"sampled_at":%q,"hostname":"monitor-fixture","cpu_percent":%d,"memory_total_bytes":1048576,"memory_available_bytes":524288}}`, sample, sample, cpu)
		if err := health.RecordInventory(ctx, storage.LocalExecutorID, 1, metrics, at); err != nil {
			t.Fatal(err)
		}
	}
	if err := nodeState.RecordContact(ctx, storage.LocalExecutorID, 1, now); err != nil {
		t.Fatal(err)
	}
	run := func(ctx context.Context, req nodeops.Request) (nodeops.Result, error) {
		if strings.HasPrefix(string(req.Action), "container.") && req.Action != nodeops.ContainerRelease && req.Action != nodeops.ContainerCreate && req.Target != containerID {
			return nodeops.Result{}, fmt.Errorf("unexpected test target %q", req.Target)
		}
		switch req.Action {
		case nodeops.ContainerInspect:
			return nodeops.Result{Container: &nodeops.Container{FullID: containerID, Name: "test-exited", Image: "nginx", State: "exited"}}, nil
		case nodeops.ContainerEditConfig:
			return nodeops.Result{EditConfig: &nodeops.ContainerEditConfigResult{
				Environment: map[string]*string{"REDACTED": nil}, Labels: map[string]string{"app": "fixture"},
			}}, nil
		case nodeops.ContainerStart:
			return nodeops.Result{Container: &nodeops.Container{FullID: containerID, State: "running", StateObservedAt: time.Now().UTC().Format(time.RFC3339Nano)}}, nil
		case nodeops.ContainerStop:
			return nodeops.Result{Container: &nodeops.Container{FullID: containerID, State: "exited", StateObservedAt: time.Now().UTC().Format(time.RFC3339Nano)}}, nil
		case nodeops.ContainerResourcesUpdate:
			if req.Resources != nil && req.Resources.NanoCPUs != nil && *req.Resources.NanoCPUs == 500000000 {
				return nodeops.Result{Container: &nodeops.Container{
					FullID: containerID, Name: "test-exited", Image: "nginx", State: "exited", NanoCPUs: *req.Resources.NanoCPUs,
				}}, nil
			}
		case nodeops.ContainerCreate:
			if req.Name == "solid-container" && req.Edit != nil && req.Edit.Image == usedImage &&
				req.Edit.Environment["APP_MODE"] != nil && *req.Edit.Environment["APP_MODE"] == "test" {
				return nodeops.Result{Container: &nodeops.Container{
					FullID: strings.Repeat("f", 64), Name: req.Name, Image: "nginx", State: "running",
				}}, nil
			}
		case nodeops.ContainerRelease:
			return nodeops.Result{Image: req.Image}, nil
		case nodeops.ImageTagPreview, nodeops.ImageTag, nodeops.ImageUntag:
			const tag = "docker.io/library/nginx:solid"
			if req.ImageID == usedImage && req.Image == tag {
				if req.Action == nodeops.ImageTagPreview {
					return nodeops.Result{Image: tag}, nil
				}
				if req.Action == nodeops.ImageTag && req.ExpectedImageID != nil && *req.ExpectedImageID == "" {
					return nodeops.Result{ImageID: usedImage, ImageReferences: &nodeops.ImageReferences{Tags: []string{"nginx:used", tag}}}, nil
				}
				if req.Action == nodeops.ImageUntag {
					return nodeops.Result{ImageID: usedImage, ImageReferences: &nodeops.ImageReferences{Tags: []string{"nginx:used"}}}, nil
				}
			}
		case nodeops.ImageImport:
			err := archives.Receive(ctx, req.Operation, func(reader io.Reader) error {
				data, err := io.ReadAll(reader)
				if err != nil {
					return err
				}
				if string(data) != "fixture image archive" {
					return errors.New("unexpected fixture image archive")
				}
				return nil
			})
			return nodeops.Result{Images: []string{"nginx:fixture"}}, err
		case nodeops.RegistryVerify:
			if req.Image == "registry.fixture.test/team/nginx:v1" && req.RegistryID != "" {
				cred, err := store.RegistryOperation(ctx, vaultKey, storage.LocalExecutorID, 1, req.Operation, true)
				if err != nil {
					return nodeops.Result{}, err
				}
				if cred.Username == "fixture-user" && cred.Password == "fixture registry secret" {
					return nodeops.Result{Image: req.Image}, nil
				}
			}
		case nodeops.ImageDelete:
			if req.ImageID == spareImage {
				return nodeops.Result{ImageID: req.ImageID, ImageRemovedAt: time.Now().UTC().Format(time.RFC3339Nano)}, nil
			}
		case nodeops.NetworkCreate:
			if req.Name == "solid-bridge" {
				return nodeops.Result{Network: &nodeops.Network{ID: strings.Repeat("e", 64), Name: req.Name, Driver: "bridge", Scope: "local"}}, nil
			}
		case nodeops.VolumeCreate:
			if req.Name == "solid-tmpfs" && req.TmpfsSizeMiB == 32 {
				return nodeops.Result{Volume: &nodeops.Volume{Name: req.Name, Driver: "local", Scope: "local", Tmpfs: true, CapacityBytes: 32 << 20}}, nil
			}
		case nodeops.ComposeSourceRead:
			if req.Target == "stack" {
				return nodeops.Result{ComposeSource: &nodeops.ComposeSourceResult{
					Revision: revision, Files: []nodeops.ComposeSourceFile{{Path: "compose.yaml", Content: initialYAML}},
				}}, nil
			}
		case nodeops.ComposeSourcePreview, nodeops.ComposeSourceDeploy:
			if req.Target == "stack" && req.ComposeSource != nil &&
				req.ComposeSource.Path == "compose.yaml" && req.ComposeSource.Revision == revision && req.ComposeSource.Content == nextYAML {
				if req.Action == nodeops.ComposeSourcePreview {
					return nodeops.Result{ComposeSource: &nodeops.ComposeSourceResult{
						Revision: revision, Before: []string{"web"}, After: []string{"web"},
					}}, nil
				}
				if req.ForceRecreate {
					return nodeops.Result{ComposeSource: &nodeops.ComposeSourceResult{Revision: strings.Repeat("b", 64), After: []string{"web"}}}, nil
				}
			}
		case nodeops.ContainerLogs:
			if req.AllLogRuns {
				return nodeops.Result{Log: "prior-run\ncurrent-run\n"}, nil
			}
			return nodeops.Result{Log: "current-run\n"}, nil
		}
		return nodeops.Result{}, fmt.Errorf("unexpected fixture operation %q for %q", req.Action, req.Target)
	}
	human.Mount(mux, store, human.ViewOptions{AgentInvitation: authority.Invitation, LocalExecution: true, NodeState: nodeState, Health: health, RunLocalOperation: run})
	stream.MountLiveLogs(mux, store, nil, func(_ context.Context, id string, _ int, _, all bool) (io.ReadCloser, error) {
		if id != containerID {
			return nil, fmt.Errorf("unexpected test stream %q", id)
		}
		if all {
			return io.NopCloser(strings.NewReader("prior-run\ncurrent-run\n")), nil
		}
		return io.NopCloser(strings.NewReader("current-run\n")), nil
	})
	stream.MountContainerTerminal(mux, store, new(execstream.Broker), func(_ context.Context, id string, _, _ int) (execstream.Terminal, error) {
		if id != containerID {
			return nil, fmt.Errorf("unexpected terminal container %q", id)
		}
		return solidFixtureTerminal{strings.NewReader("fixture terminal output")}, nil
	})
	stream.MountImageArchives(mux, store, archives)
	registries.Mount(mux, store, vaultKey)
	mux.HandleFunc("POST /_test/solid-project-release", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		artifact, err := release.Compile(ctx, []byte("services: {web: {image: 'nginx@"+usedImage+"'}}"), nil, nil, nil)
		if err == nil {
			err = store.PublishRelease(ctx, "solid-project", "v1", artifact)
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /_test/solid-deployment-succeeded/{id}", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		execution := "fixture-" + r.PathValue("id")
		if err := store.Claim(ctx, r.PathValue("id"), execution, storage.LocalExecutorID, 1, time.Now().Add(time.Minute)); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		for index, state := range []deployment.State{deployment.Executing, deployment.Verifying, deployment.Succeeded} {
			if err := store.ApplyEvent(ctx, storage.Event{
				ID: execution + "-" + string(state), Execution: execution, Agent: storage.LocalExecutorID, Generation: 1,
				Sequence: int64(index + 1), State: state,
			}); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /_test/solid-agent-version", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		err := store.RecordAgentVersion(ctx, "solid-agent", 1, "0.5.1")
		if err == nil {
			err = store.RecordAgentCapabilities(ctx, "solid-agent", 1, []string{nodecaps.AgentIdentity})
		}
		if err == nil {
			err = nodeState.RecordInventory(ctx, "solid-agent", 1, inventory, time.Now())
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	ci.MountContainerDeployments(mux, store)
	if err := store.RecordNodeOperationCapability(ctx, storage.LocalExecutorID, 1, time.Now()); err != nil {
		t.Fatal(err)
	}
	workerCtx, stopWorker := context.WithCancel(ctx)
	workerDone := make(chan struct{})
	defer func() {
		stopWorker()
		<-workerDone
	}()
	go func() {
		defer close(workerDone)
		ticker := time.NewTicker(50 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-workerCtx.Done():
				return
			case <-ticker.C:
				req, _, err := store.NextNodeOperation(workerCtx, storage.LocalExecutorID, 1, time.Now())
				if errors.Is(err, sql.ErrNoRows) || workerCtx.Err() != nil {
					continue
				}
				if err != nil {
					t.Errorf("claim fixture operation: %v", err)
					return
				}
				result, err := run(workerCtx, req)
				state, failure := nodeops.Succeeded, ""
				if err != nil {
					state, failure = nodeops.Failed, err.Error()
				}
				if err := store.CompleteNodeOperation(workerCtx, storage.LocalExecutorID, 1, req.Operation, state, failure, &result, time.Now()); err != nil && workerCtx.Err() == nil {
					t.Errorf("complete fixture operation %s: %v", req.Action, err)
					return
				}
			}
		}
	}()
	probe := httptest.NewRecorder()
	mux.ServeHTTP(probe, httptest.NewRequest(http.MethodGet, "/", nil))
	if probe.Code == http.StatusServiceUnavailable && os.Getenv("MOORI_BROWSER_REQUIRE_SOLID") == "" {
		t.Skip("build the SolidJS bundle to exercise the browser session")
	}
	if probe.Code != http.StatusOK {
		t.Fatalf("embedded console route returned %d", probe.Code)
	}
	server := httptest.NewServer(mux)
	defer server.Close()
	address, mode := server.URL, "direct-http"
	if viaProxy {
		upstream, err := url.Parse(server.URL)
		if err != nil {
			t.Fatal(err)
		}
		gateway := httptest.NewTLSServer(&httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(upstream)
			r.Out.Host = upstream.Host
			// Browsers can omit Fetch Metadata on WebSocket handshakes.
			// Preserve the terminal request's public host for Origin validation.
			if strings.EqualFold(r.In.Header.Get("Upgrade"), "websocket") {
				r.Out.Host = r.In.Host
			}
			r.SetXForwarded()
		}})
		defer gateway.Close()
		address, mode = gateway.URL, "proxy-https"
	}
	cmd := exec.CommandContext(ctx, "node", "testdata/browser-smoke.mjs", address, browser, t.TempDir(), mode)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s browser: %v\n%s", mode, err, output)
	}
	t.Log(string(output))
}

func TestBrowserSolidAccount(t *testing.T) {
	browser := os.Getenv("MOORI_BROWSER_BIN")
	if browser == "" {
		t.Skip("set MOORI_BROWSER_BIN")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	mux := http.NewServeMux()
	Mount(mux)
	human.Mount(mux, store, human.ViewOptions{})
	probe := httptest.NewRecorder()
	mux.ServeHTTP(probe, httptest.NewRequest(http.MethodGet, "/account", nil))
	if probe.Code == http.StatusServiceUnavailable && os.Getenv("MOORI_BROWSER_REQUIRE_SOLID") == "" {
		t.Skip("build the SolidJS bundle to exercise the account page")
	}
	if probe.Code != http.StatusOK {
		t.Fatalf("embedded account route returned %d", probe.Code)
	}
	server := httptest.NewServer(mux)
	defer server.Close()
	cmd := exec.CommandContext(ctx, "node", "testdata/browser-smoke.mjs", server.URL+"/", browser, t.TempDir(), "solid-account")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("SolidJS account browser: %v\n%s", err, output)
	}
	t.Log(string(output))
}
