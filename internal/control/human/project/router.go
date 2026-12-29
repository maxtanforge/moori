package project

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/platform/execlog"
)

type handler struct {
	service *Service
	logs    *execlog.Store
}

func Mount(mux *http.ServeMux, store Repository, logs *execlog.Store, health *observability.Store, localExecution bool) {
	service := &Service{Repository: store, health: health, localExecution: localExecution}
	h := &handler{service: service, logs: logs}
	mux.HandleFunc("GET /api/v1/projects", browser.Guard(h.projects))
	mux.HandleFunc("POST /api/v1/targets", browser.Guard(h.provisionTarget))
	mux.HandleFunc("GET /api/v1/projects/{project}/targets", browser.Guard(h.catalog("targets")))
	mux.HandleFunc("GET /api/v1/projects/{project}/deployments", browser.Guard(h.catalog("deployments")))
	mux.HandleFunc("GET /api/v1/projects/{project}/targets/{target}/releases", browser.Guard(h.catalog("releases")))
	mux.HandleFunc("GET /api/v1/projects/{project}/deployments/{id}", browser.Guard(h.deploymentDetails))
	mux.HandleFunc("GET /api/v1/projects/{project}/deployments/{id}/logs", browser.Guard(h.output))
	mux.HandleFunc("GET /api/v1/projects/{project}/targets/{target}/health", browser.Guard(h.hostHealth))
	mux.HandleFunc("GET /api/v1/projects/{project}/targets/{target}/node", browser.Guard(h.targetNode))
	mux.HandleFunc("POST /api/v1/projects/{project}/deployments/{id}/cancel", browser.Guard(h.cancelDeployment))
	mux.HandleFunc("POST /api/v1/projects/{project}/deployments", browser.Guard(h.deployRelease))
	mux.HandleFunc("POST /api/v1/projects/{project}/deployments/{id}/rollback", browser.Guard(h.rollbackDeployment))
	mux.HandleFunc("POST /api/v1/projects/{project}/members/{username}", browser.Guard(h.changeMember))
	mux.HandleFunc("GET /api/v1/projects/{project}/members", browser.Guard(h.members))
	mux.HandleFunc("GET /api/v1/projects/{project}/audit", browser.Guard(h.audit))
	mux.HandleFunc("GET /api/v1/audit", browser.Guard(h.audit))
}
