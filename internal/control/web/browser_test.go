package web

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/ci"
	"github.com/maxtanforge/moori/internal/control/human"
	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/deployment"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/release"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/execstream"
	"github.com/maxtanforge/moori/internal/transport/imagearchive"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
)

// This optional browser regression uses deterministic API failures and states.
// TestConsoleSessionOverHTTPS separately verifies the actual session handlers.
func TestBrowserConsole(t *testing.T) {
	browser := os.Getenv("MOORI_BROWSER_BIN")
	if browser == "" {
		t.Skip("set MOORI_BROWSER_BIN to a Chromium executable; Node.js is also required")
	}
	var loggedIn, cancelled atomic.Bool
	mux := http.NewServeMux()
	mountLegacyFixture(mux)
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/auth/setup":
			w.Write([]byte(`{"required":false}`))
		case "/api/v1/auth/login":
			loggedIn.Store(true)
			w.WriteHeader(http.StatusNoContent)
		case "/api/v1/auth/logout":
			loggedIn.Store(false)
			w.WriteHeader(http.StatusNoContent)
		case "/api/v1/auth/me":
			if !loggedIn.Load() {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Write([]byte(`{"username":"operator"}`))
		case "/api/v1/projects":
			w.Write([]byte(`{"items":[{"id":"alpha","role":"operator"},{"id":"broken","role":"operator"}]}`))
		case "/api/v1/projects/alpha/deployments":
			w.Write([]byte(`{"items":[{"id":"stuck","target":"production","release":"v1","state":"needs_attention"}]}`))
		case "/api/v1/projects/alpha/deployments/stuck":
			w.Write([]byte(`{"id":"stuck","release":"v1","state":"needs_attention","digest":"sha256:test","snapshot":{"target":"production"}}`))
		case "/api/v1/projects/alpha/deployments/stuck/cancel":
			cancelled.Store(true)
			w.Write([]byte(`{"id":"stuck"}`))
		case "/api/v1/projects/alpha/targets":
			w.Write([]byte(`{"items":[{"id":"production"}]}`))
		case "/api/v1/projects/alpha/targets/production/releases":
			w.Write([]byte(`{"items":[{"id":"v1"}]}`))
		default:
			http.Error(w, "catalog unavailable", http.StatusServiceUnavailable)
		}
	})
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			api.ServeHTTP(w, r)
			return
		}
		mux.ServeHTTP(w, r)
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "testdata/browser-smoke.mjs", server.URL, browser, t.TempDir())
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("browser: %v\n%s", err, output)
	}
	if !cancelled.Load() {
		t.Fatal("browser did not submit the needs_attention cancellation")
	}
	t.Log(string(output))
}

// Only the test server exposes module bindings used by snapshot and editor
// fixtures. The shipped modules keep their normal module scope.
func serveBrowserFixtures(w http.ResponseWriter, r *http.Request) bool {
	hooks := map[string]string{
		"/app.js":                   "Object.assign(window,{loadNodeResources,refreshVisibleNodeViews}); Object.defineProperty(window,'pendingNodeRead',{get:()=>pendingNodeRead});",
		"/node-workspace.js":        "Object.assign(window,{rememberNodeResourceChange,applyNodeResourceChanges,nodeResourceChanges,renderWorkspaceBody,buildResourceList,clearContainerConfiguration}); Object.defineProperty(window,'nodeSnapshot',{get:()=>nodeSnapshot,set:value=>{nodeSnapshot=value}});",
		"/management.js":            "Object.assign(window,{nodeById,containerRemoveButton,composeRemoveButton,templateDeployment});",
		"/container-maintenance.js": "Object.assign(window,{splitStandaloneImage});",
		"/ci-management.js":         "Object.assign(window,{listCITargets});",
	}
	hook, ok := hooks[r.URL.Path]
	if !ok {
		return false
	}
	body, err := fs.ReadFile(assets, strings.TrimPrefix(r.URL.Path, "/"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return true
	}
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	_, _ = w.Write(body)
	_, _ = fmt.Fprintln(w, "\n"+hook)
	return true
}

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
	mountLegacyFixture(mux)
	mountSolid(mux, false)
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
	human.MountLiveLogs(mux, store, nil, func(_ context.Context, id string, _ int, _, all bool) (io.ReadCloser, error) {
		if id != containerID {
			return nil, fmt.Errorf("unexpected test stream %q", id)
		}
		if all {
			return io.NopCloser(strings.NewReader("prior-run\ncurrent-run\n")), nil
		}
		return io.NopCloser(strings.NewReader("current-run\n")), nil
	})
	human.MountContainerTerminal(mux, store, new(execstream.Broker), func(_ context.Context, id string, _, _ int) (execstream.Terminal, error) {
		if id != containerID {
			return nil, fmt.Errorf("unexpected terminal container %q", id)
		}
		return solidFixtureTerminal{strings.NewReader("fixture terminal output")}, nil
	})
	human.MountImageArchives(mux, store, archives)
	human.MountRegistries(mux, store, vaultKey)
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
			err = store.RecordAgentCapabilities(ctx, "solid-agent", 1, []string{nodecaps.AgentIdentity, nodecaps.AgentUpgradeDocker})
		}
		if err == nil {
			err = nodeState.RecordInventory(ctx, "solid-agent", 1, inventory, time.Now())
		}
		if err == nil {
			_, err = store.PollAgentUpgrade(ctx, "solid-agent", 1, "fixture-session", agentwire.UpgradePoll{
				ContainerID: containerID, ImageDigest: "registry.fixture.test/team/agent@" + usedImage, Version: "0.5.1", InstallMode: "docker",
			}, time.Now())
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

func TestBrowserSetup(t *testing.T) {
	browser := os.Getenv("MOORI_BROWSER_BIN")
	if browser == "" {
		t.Skip("set MOORI_BROWSER_BIN")
	}
	// The full console journey spans page reloads, live log intervals, node operations and optional screenshots.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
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
	mountLegacyFixture(mux)
	health, err := observability.Open(ctx, filepath.Join(t.TempDir(), "metrics.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer health.Close()
	_, gen, err := store.IssueAgentCredential(ctx, "test-worker", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.RecordAgentCapabilities(ctx, "test-worker", gen, nodecaps.Supported()); err != nil {
		t.Fatal(err)
	}

	sampled := time.Now().UTC().Add(-3 * time.Second).Format(time.RFC3339Nano)
	local := fmt.Appendf(nil, `{"available":true,"generated_at":%q,"container_count":2,"running_count":2,"host":{"sampled_at":%q,"hostname":"local-machine","cpu_model":"Test CPU","cpu_percent":24,"memory_total_bytes":1048576,"memory_available_bytes":262144},"engine":{"version":"28.5.2"},"containers":[{"name":"test-web","created":1730457600,"full_id":%q,"state":"running","image":"test-app:v1","image_id":"sha256:1111111111111111111111111111111111111111111111111111111111111111","compose_project":"test-stack","compose_service":"web","networks":["test-net"],"mounts":[{"type":"volume","name":"test-data","source":"/docker/volumes/test-data/_data","destination":"/data"}],"stats":{"cpu_percent":15.5,"memory_bytes":1048576}},{"name":"edge-proxy","full_id":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","state":"running","image":"nginx:stable","mounts":[{"type":"bind","source":"/srv/site","destination":"/site","read_only":true}]}],"compose_projects":[{"name":"test-stack","services":["web"]}],"network_count":1,"networks":[{"id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","name":"test-net","driver":"bridge"}],"volume_count":1,"volumes":[{"name":"test-data","driver":"local","mountpoint":"/docker/volumes/test-data/_data","ref_count":1}],"image_count":1,"images":[{"full_id":"sha256:1111111111111111111111111111111111111111111111111111111111111111","id":"test-app","created":1730284800,"tags":["test-app:v1","registry.example.test/team/app:stable"]}]}`, sampled, sampled, strings.Repeat("a", 64))
	mux.HandleFunc("POST /_test/report-version/{version}", func(w http.ResponseWriter, r *http.Request) {
		if err := store.RecordAgentVersion(r.Context(), "test-worker", gen, r.PathValue("version")); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	remote := []byte(`{"available":true,"image_count":1,"host":{"hostname":"remote-machine"},"images":[{"tags":["test-app:v1"],"size":1048576}]}`)
	if err := health.RecordInventory(ctx, storage.LocalExecutorID, 1, local, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := health.RecordContact(ctx, storage.LocalExecutorID, 1, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := store.RecordNodeOperationCapability(ctx, storage.LocalExecutorID, 1, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := health.RecordInventory(ctx, "test-worker", gen, remote, time.Now().Add(-3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := health.RecordContact(ctx, "test-worker", gen, time.Now().Add(-3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	authority, err := nodeidentity.LoadAuthority(filepath.Join(t.TempDir(), "authority"))
	if err != nil {
		t.Fatal(err)
	}
	human.Mount(mux, store, human.ViewOptions{AgentInvitation: authority.Invitation, LocalExecution: true, Health: health})
	human.MountRegistries(mux, store, storage.SecretKey{})
	ci.MountContainerDeployments(mux, store)
	pipeline := ci.Handler{Store: store}
	mux.HandleFunc("POST /api/v1/releases", pipeline.Publish)
	mux.Handle("POST /api/v1/deployments", pipeline)
	mux.HandleFunc("POST /_test/enable-ci-node", func(w http.ResponseWriter, r *http.Request) {
		if err := store.RecordNodeOperationCapability(r.Context(), storage.LocalExecutorID, 1, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		if err := store.RecordNodeOperationCapability(r.Context(), "test-worker", gen, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /_test/complete-ci/{id}", func(w http.ResponseWriter, r *http.Request) {
		agent, generation, name := storage.LocalExecutorID, int64(1), "edge-proxy"
		if r.URL.Query().Get("remote") == "1" {
			agent, generation, name = "test-worker", gen, "remote-app"
		}
		req, _, err := store.NextNodeOperation(r.Context(), agent, generation, time.Now())
		if err != nil || req.Operation != r.PathValue("id") || req.Action != nodeops.ContainerRelease || req.Name != name {
			http.Error(w, fmt.Sprintf("unexpected CI fixture claim: %v", err), http.StatusConflict)
			return
		}
		if err := store.CompleteNodeOperation(r.Context(), agent, generation, req.Operation, nodeops.Succeeded, "", &nodeops.Result{Image: req.Image}, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if serveBrowserFixtures(w, r) {
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/api/v1/nodes/local/operations" {
			body, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			var req nodeops.Request
			if json.Unmarshal(body, &req) == nil {
				switch req.Action {
				case nodeops.ContainerEditConfig, nodeops.ComposeSourceRead:
					http.Error(w, "fixture has no registered source or container config", http.StatusNotFound)
					return
				}
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		mux.ServeHTTP(w, r)
	}))
	defer server.Close()
	cmd := exec.CommandContext(ctx, "node", "testdata/browser-smoke.mjs", server.URL, browser, t.TempDir(), "setup")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("browser setup: %v\n%s", err, output)
	}
	t.Log(string(output))
}
