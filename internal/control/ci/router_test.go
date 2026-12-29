package ci

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type statusProbe struct {
	DeploymentService
	deployment, hook, operation string
	queued                      bool
}

func (p *statusProbe) ReadServiceDeployment(_ context.Context, token, id string) (storage.ServiceDeployment, error) {
	p.deployment = id
	return storage.ServiceDeployment{ID: id}, nil
}

func (p *statusProbe) ContainerWebhookOperation(_ context.Context, hook, token, id string, _ time.Time) (nodeops.Operation, error) {
	p.hook, p.operation = hook, id
	return nodeops.Operation{}, nil
}

func (p *statusProbe) QueueContainerWebhook(context.Context, string, string, string, string, time.Time) (nodeops.Operation, error) {
	p.queued = true
	return nodeops.Operation{}, nil
}

func TestHeadOnlyReadsStatus(t *testing.T) {
	mux := http.NewServeMux()
	probe := &statusProbe{}
	Handler{Store: probe}.MountDeployments(mux)
	MountContainerWebhooks(mux, probe)
	for _, path := range []string{"/api/v1/deployments/dep-1", "/api/v1/webhooks/containers/hook-1/op-1"} {
		r := httptest.NewRequest(http.MethodHead, path, strings.NewReader(`{"image":"example"}`))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer test")
		r.Header.Set("Idempotency-Key", "test")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusOK || probe.queued {
			t.Fatalf("HEAD %s: status %d, queued %v", path, w.Code, probe.queued)
		}
	}
	if probe.deployment != "dep-1" || probe.hook != "hook-1" || probe.operation != "op-1" {
		t.Fatalf("unexpected lookup: %+v", probe)
	}
}
