package ci

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/pipeline"
)

func TestDeclarationBearerHTTP(t *testing.T) {
	ctx := t.Context()
	s, err := storage.Open(ctx, filepath.Join(t.TempDir(), "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.UseCIContainerConfigKey(storage.SecretKey{1})
	admin, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.EnsureLocalExecutor(ctx); err != nil {
		t.Fatal(err)
	}
	token, err := s.IssueCIPipelineToken(ctx, admin, "ci", 1)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	MountContainerDeployments(mux, s)
	body := `{"project":"app","target":"prod","source":"ci.example/repo","node":"local","kind":"compose","run_number":1,"compose":"services: {web: {image: registry.example/app@sha256:` + strings.Repeat("a", 64) + `}}"}`
	call := func(key, data string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/v1/ci/declarations", strings.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("response %d: %s", res.Code, res.Body.String())
		}
		return res
	}
	call("key", body, 403)
	if err = s.SetCINodeGrant(ctx, admin, "ci", pipeline.NodeGrant{Node: storage.LocalExecutorID, Generation: 1}, false); err != nil {
		t.Fatal(err)
	}
	call("key", "{", 400)
	res := call("key", body, 202)
	var receipt storage.CIDeclarationReceipt
	if err = json.Unmarshal(res.Body.Bytes(), &receipt); err != nil || receipt.StatusURL != "/api/v1/deployments/"+receipt.ID || receipt.Revision != 1 {
		t.Fatal(receipt, err)
	}
	call("key", strings.Replace(body, "run_number\":1", "run_number\":2", 1), 409)
	other := strings.Replace(body, "registry.example/app@", "other.example/app@", 1)
	call("next", strings.Replace(other, "run_number\":1", "run_number\":2", 1), 403)
	call("key", body, 202)
	container := `{"project":"app","target":"staging","source":"ci.example/repo","node":"local","kind":"container","container":"web","repository":"registry.example","run_number":1,"image":"registry.example/app@sha256:` + strings.Repeat("b", 64) + `"}`
	cancelRun := func(id, bearer string, expected int) {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/v1/container-deployments/"+id+"/cancel", nil)
		req.Header.Set("Authorization", "Bearer "+bearer)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != expected {
			t.Fatalf("cancel response %d: %s", res.Code, res.Body.String())
		}
		if expected == 200 && (!strings.Contains(res.Body.String(), "failed") || !strings.Contains(res.Body.String(), "canceled")) {
			t.Fatal(res.Body.String())
		}
	}
	container = strings.TrimSuffix(container, "}") + `,"environment":{"MODE":"production"},"labels":{"app.stage":"prod"}}`
	one := call("job", container, 202)
	if err = json.Unmarshal(one.Body.Bytes(), &receipt); err != nil {
		t.Fatal(err)
	}
	observer, err := s.IssueCIPipelineToken(ctx, admin, "other", 1)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.SetCINodeGrant(ctx, admin, "other", pipeline.NodeGrant{Node: storage.LocalExecutorID, Generation: 1}, false); err != nil {
		t.Fatal(err)
	}
	cancelRun(receipt.ID, observer, 404)
	cancelRun(receipt.ID, token, 200)
	cancelRun(receipt.ID, token, 200)
	two := call("next-job", strings.Replace(container, "run_number\":1", "run_number\":2", 1), 202)
	if err = json.Unmarshal(two.Body.Bytes(), &receipt); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordNodeOperationCapability(ctx, storage.LocalExecutorID, 1, time.Now()); err != nil {
		t.Fatal(err)
	}
	request, _, err := s.NextNodeOperation(ctx, storage.LocalExecutorID, 1, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if request.Edit == nil || request.Edit.Environment["MODE"] == nil || *request.Edit.Environment["MODE"] != "production" ||
		request.Edit.Labels["app.stage"] == nil {
		t.Fatal("first deployment lost declaration configuration")
	}
	cancelRun(receipt.ID, token, 409)
	if err = s.SetCINodeGrant(ctx, admin, "ci", pipeline.NodeGrant{Node: storage.LocalExecutorID, Generation: 1}, true); err != nil {
		t.Fatal(err)
	}
	cancelRun(receipt.ID, token, 404)

}
