package compose

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
)

type handler struct {
	service Service
}

func Mount(mux *http.ServeMux, store Service) {
	h := &handler{service: store}
	h.mountComposeTemplates(mux)
	h.mountComposeMaintenance(mux)
	h.mountComposeAdopt(mux)
}

func (h *handler) mountComposeAdopt(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/compose-adopt", browser.Guard(h.adoptCompose))
}

func (h *handler) mountComposeMaintenance(mux *http.ServeMux) {
	const deployment = "/api/v1/projects/{project}/deployments/{id}"
	mux.HandleFunc("GET /api/v1/nodes/{agent}/compose-projects/{name}", browser.Guard(h.managedCompose))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/compose-projects/{name}/runs", browser.Guard(h.managedComposeRuns))
	mux.HandleFunc("POST "+deployment+"/compose-preview", browser.Guard(h.previewComposeMaintenance))
	mux.HandleFunc("POST "+deployment+"/compose-apply", browser.Guard(h.applyComposeMaintenance))
}

func (h *handler) mountComposeTemplates(mux *http.ServeMux) {
	const path = "/api/v1/compose-templates"
	mux.HandleFunc("GET "+path, browser.Guard(h.listComposeTemplates))
	mux.HandleFunc("POST "+path, browser.Guard(h.saveComposeTemplate))
	mux.HandleFunc("POST "+path+"/{template}/versions", browser.Guard(h.saveComposeTemplate))
	mux.HandleFunc("POST "+path+"/{template}/versions/{version}/preview", browser.Guard(h.previewComposeTemplate))
	mux.HandleFunc("POST "+path+"/{template}/versions/{version}/deploy", browser.Guard(h.deployComposeTemplate))
}
