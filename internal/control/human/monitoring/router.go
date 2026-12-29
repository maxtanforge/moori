package monitoring

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/observability"
)

type handler struct {
	service *Service
}

func Mount(mux *http.ServeMux, store Repository, health, nodeState *observability.Store, localExecution bool) {
	h := &handler{service: &Service{Repository: store, health: health, nodeState: nodeState, localExecution: localExecution}}
	h.mountMonitoring(mux)
	h.mountOverview(mux)
	h.mountAlertSettings(mux)
}

func (h *handler) mountMonitoring(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/monitor/nodes", browser.Guard(h.monitorNodes))
	mux.HandleFunc("GET /api/v1/monitor/nodes/{agent}/history", browser.Guard(h.monitorHistory))
	mux.HandleFunc("GET /api/v1/monitor/nodes/{agent}/alerts", browser.Guard(h.monitorAlerts))
}

func (h *handler) mountAlertSettings(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/alert-settings", browser.Guard(h.alertSettings))
	mux.HandleFunc("PUT /api/v1/alert-settings", browser.Guard(h.setAlertSettings))
	mux.HandleFunc("DELETE /api/v1/alert-settings", browser.Guard(h.clearAlertSettings))
	mux.HandleFunc("GET /api/v1/alert-targets", browser.Guard(h.alertTargets))
	mux.HandleFunc("POST /api/v1/alert-targets", browser.Guard(h.createAlertTarget))
	mux.HandleFunc("DELETE /api/v1/alert-targets/{target}", browser.Guard(h.deleteAlertTarget))
}

func (h *handler) mountOverview(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/overview", browser.Guard(h.overview))
}
