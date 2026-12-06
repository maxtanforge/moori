package human

import (
	"bytes"
	"encoding/json"
	"github.com/maxtanforge/moori/internal/control/storage"
	"net/http/httptest"
	"testing"
)

func TestVolumeGrantRoutes(t *testing.T) {
	srv, s := mountLocalResources(t, ViewOptions{})
	admin := adminSession(t, srv)
	ctx := t.Context()
	if err := s.EnsureLocalExecutor(ctx); err != nil {
		t.Fatal(err)
	}
	env, err := s.CreateCIPipelineTarget(ctx, admin.Value, storage.CIPipelineTarget{Project: "app", Target: "prod", Kind: "compose", Node: "local", Generation: 1})
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/nodes/local/volumes/archive/grants"
	request := func(method, url string, body any, want int) []byte {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, srv.URL+url, bytes.NewReader(data))
		req.AddCookie(admin)
		req.Header.Set("Origin", srv.URL)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		srv.Config.Handler.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s returned %d, want %d", method, w.Code, want)
		}
		return w.Body.Bytes()
	}
	list := func(want string) {
		t.Helper()
		var page struct {
			Items []struct {
				Project, Target, Mode string
				Instance              string `json:"instance_id"`
			}
		}
		if err := json.Unmarshal(request("GET", path+"?generation=1", nil, 200), &page); err != nil {
			t.Fatal(err)
		}
		if want == "" {
			if len(page.Items) != 0 {
				t.Fatal("unexpected grants")
			}
			return
		}
		if len(page.Items) != 1 || page.Items[0].Project != "app" || page.Items[0].Target != "prod" || page.Items[0].Instance != env.InstanceID || page.Items[0].Mode != want {
			t.Fatal("incorrect grant listing")
		}
	}
	list("")
	body := map[string]any{"project": "app", "target": "prod", "instance_id": env.InstanceID, "generation": 1}
	request("PUT", path, body, 204)
	list("ro")
	body["mode"] = "rw"
	request("PUT", path, body, 204)
	list("rw")
	body["project"] = "other"
	request("PUT", path, body, 409)
	request("DELETE", path, body, 409)
	body["project"] = "app"
	body["instance_id"] = "stale"
	request("PUT", path, body, 409)
	body["instance_id"] = env.InstanceID
	body["generation"] = 2
	request("PUT", path, body, 409)
	body["generation"] = 1
	body["mode"] = "write"
	request("PUT", path, body, 400)
	delete(body, "mode")
	request("DELETE", path, body, 204)
	list("")
}
