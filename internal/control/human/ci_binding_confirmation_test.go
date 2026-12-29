package human

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/pipeline"
)

func TestConfirmUnchangedCIBindingReviewsUncertainRun(t *testing.T) {
	ctx := t.Context()
	server, store := mountLocalResources(t, ViewOptions{})
	admin := adminSession(t, server)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(store.EnsureLocalExecutor(ctx))
	must(store.RecordNodeOperationCapability(ctx, storage.LocalExecutorID, 1, time.Now()))
	token, err := store.IssueCIPipelineToken(ctx, admin.Value, "build", 1)
	must(err)
	must(store.SetCINodeGrant(ctx, admin.Value, "build", pipeline.NodeGrant{Node: storage.LocalExecutorID, Generation: 1}, false))
	id := strings.Repeat("f", 64)
	draft := storage.CIPipelineTarget{Project: "app", Target: "prod", Kind: "container", Node: storage.LocalExecutorID, Generation: 1,
		Container: "web", Repository: "registry.example", MigrationContainerID: id}
	_, err = store.CreateCIPipelineTarget(ctx, admin.Value, draft)
	must(err)
	hook, err := store.CreateContainerWebhook(ctx, admin.Value, storage.ContainerWebhookBinding{Node: draft.Node,
		Generation: draft.Generation, Container: draft.Container, Repository: draft.Repository})
	must(err)
	d := storage.CIDeclaration{Project: draft.Project, Target: draft.Target, Kind: draft.Kind, Node: draft.Node, Container: draft.Container,
		Repository: draft.Repository, Image: draft.Repository + "/team/app@sha256:" + strings.Repeat("d", 64),
		Source: "git/123", RunNumber: 1, AdoptContainerID: id}
	first, err := store.DeclareCI(ctx, token, "first", d)
	must(err)
	_, deadline, err := store.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	before, err := store.FindCIContainerTarget(ctx, admin.Value, d.Node, d.Container, 1)
	must(err)
	put := func(confirmation bool, decision storage.BindingDecision, status int) *httptest.ResponseRecorder {
		t.Helper()
		body := map[string]any{"before": before, "next": draft, "decision": decision}
		if confirmation {
			body["confirm_runtime"] = true
		}
		raw, err := json.Marshal(body)
		must(err)
		req := httptest.NewRequest(http.MethodPut, server.URL+"/api/v1/ci/targets/"+draft.Target, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", server.URL)
		req.AddCookie(admin)
		w := httptest.NewRecorder()
		server.Config.Handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("PUT status %d, want %d: %s", w.Code, status, w.Body)
		}
		return w
	}

	put(false, storage.BindingDecision{}, http.StatusOK)
	w := put(true, storage.BindingDecision{}, http.StatusConflict)
	if !strings.Contains(w.Body.String(), "target_busy") {
		t.Fatalf("active run did not block verification: %s", w.Body)
	}
	_, err = store.GetNodeOperation(ctx, admin.Value, d.Node, first.ID, deadline.Add(time.Second))
	must(err)
	w = put(true, storage.BindingDecision{}, http.StatusConflict)
	var review struct {
		Code   string                 `json:"code"`
		Impact *storage.BindingImpact `json:"impact"`
	}
	must(json.Unmarshal(w.Body.Bytes(), &review))
	if review.Code != "binding_review" || review.Impact == nil || len(review.Impact.Hooks) != 0 ||
		len(review.Impact.Uncertain) != 1 || review.Impact.Uncertain[0] != first.ID {
		t.Fatalf("unexpected confirmation review: %s", w.Body)
	}
	decision := storage.BindingDecision{Checked: []string{first.ID}, Note: "verified current container in Docker"}
	put(true, decision, http.StatusOK)
	put(true, decision, http.StatusOK)
	hooks, err := store.ListContainerWebhooks(ctx, admin.Value, "")
	must(err)
	if len(hooks.Items) != 1 || hooks.Items[0].ID != hook.ID {
		t.Fatalf("Webhooks changed during confirmation: %+v", hooks.Items)
	}
	d.RunNumber++
	_, err = store.DeclareCI(ctx, token, "second", d)
	must(err)
	req, _, err := store.NextNodeOperation(ctx, d.Node, 1, time.Now())
	must(err)
	if req.Container != id {
		t.Fatalf("release container %s, want %s", req.Container, id)
	}
}
