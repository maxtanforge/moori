package web

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestProductionConsoleRouting(t *testing.T) {
	mux := http.NewServeMux()
	Mount(mux)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://control.example"+path, nil))
		return w
	}
	root := get("/")
	built := root.Code == http.StatusOK
	if !built && root.Code != http.StatusServiceUnavailable {
		t.Fatalf("unexpected console root status %d", root.Code)
	}
	for _, route := range []struct{ old, next string }{
		{"/environments", "/nodes"},
		{"/node/agent.example", "/nodes/agent.example/overview"},
		{"/node/local/compose/example/edit", "/nodes/local/compose/example/edit"},
		{"/settings/ci/apps/demo/environments/prod/edit?origin=runner", "/pipelines/environments/demo/prod/edit?origin=runner"},
		{"/settings/ci/apps/~../new", "/pipelines/new?project=.."},
		{"/settings/compose-templates/example/versions/1/deploy", "/templates/example/versions/1/deploy"},
		{"/deployment/team.example/run1/edit", "/projects/team.example/deployments/run1/edit"},
		{"/ui/account", "/account"},
		{"/ui/nodes/local/containers?view=all", "/nodes/local/containers?view=all"},
	} {
		redirect := get(route.old)
		if redirect.Code != http.StatusTemporaryRedirect || redirect.Header().Get("Location") != route.next {
			t.Errorf("%s returned %d → %q, want %s", route.old, redirect.Code, redirect.Header().Get("Location"), route.next)
		}
		if page := get(route.next); page.Code != root.Code || page.Body.String() != root.Body.String() {
			t.Errorf("%s returned %d, want the same page as root (%d)", route.next, page.Code, root.Code)
		}
	}
	for _, path := range []string{"/api/missing", "/agent/missing", "/webhooks/missing", "/app.js",
		"/vendor/xterm.js", "/console-assets/assets/missing.js", "/nodes/local/containers/non-container"} {
		if response := get(path); response.Code != http.StatusNotFound {
			t.Errorf("%s returned %d, want 404", path, response.Code)
		}
	}
	if script := get("/moori-declare.sh"); script.Code != 200 || !strings.HasPrefix(script.Body.String(), "#!") {
		t.Errorf("fixed CI script URL returned %d", script.Code)
	}
	if !built {
		return
	}
	if !strings.Contains(root.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") ||
		root.Header().Get("Cache-Control") != "no-store" {
		t.Error("console page lost its content policy")
	}
	asset := regexp.MustCompile("/console-assets/assets/[A-Za-z0-9_.-]+\\.js").FindString(root.Body.String())
	if asset == "" {
		t.Fatal("console entry is missing its embedded script")
	}
	if script := get(asset); script.Code != 200 || !strings.Contains(script.Header().Get("Cache-Control"), "immutable") {
		t.Errorf("embedded script returned %d without immutable cache policy", script.Code)
	}
}
