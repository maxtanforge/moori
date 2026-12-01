package human

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func TestCreateCIEnvironmentConflicts(t *testing.T) {
	server, store := mountLocalResources(t, ViewOptions{})
	admin := adminSession(t, server)
	if err := store.EnsureLocalExecutor(t.Context()); err != nil {
		t.Fatal(err)
	}
	create := func(project, target, container string, generation int64, status int, code string) {
		t.Helper()
		b := storage.CIPipelineTarget{Project: project, Target: target, Kind: "container", Node: storage.LocalExecutorID, Generation: generation, Container: container, Repository: "nginx"}
		payload, err := json.Marshal(b)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, server.URL+"/api/v1/ci/targets", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", server.URL)
		req.AddCookie(admin)
		w := httptest.NewRecorder()
		server.Config.Handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: %d %s", target, w.Code, w.Body)
		}
		if code == "" {
			return
		}
		var reply struct{ Code, Message, Project, Target string }
		if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
			t.Fatal(err)
		}
		if reply.Code != code || reply.Message == "" || strings.Contains(reply.Message, "digest conflict") {
			t.Errorf("%s: %+v", target, reply)
		}
		if code != "node_changed" && (reply.Project != "shop" || reply.Target != "production") {
			t.Errorf("incorrect existing environment: %+v", reply)
		}
	}
	create("shop", "production", "web", 1, 201, "")
	create("billing", "production", "worker", 1, 409, "target_exists")
	create("billing", "release", "web", 1, 409, "container_bound")
	create("billing", "release", "worker", 2, 409, "node_changed")
	create("billing", "release", "worker", 1, 201, "")
}
