package compose

import (
	"crypto/rand"
	"encoding/json"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/compose/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) managedComposeRuns(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit, err := browser.DeploymentRunLimit(query.Get("limit"))
	if err != nil {
		browser.WriteNodeJSON(w, http.StatusOK, nil, err)
		return
	}
	page, err := h.service.PageManagedComposeDeploymentRuns(r.Context(), browser.Session(r), r.PathValue("agent"), r.PathValue("name"), query.Get("after"), limit)
	browser.WriteNodeJSON(w, http.StatusOK, page, err)
}

func (h *handler) managedCompose(w http.ResponseWriter, r *http.Request) {
	item, err := h.service.FindManagedCompose(r.Context(), browser.Session(r), r.PathValue("agent"), r.PathValue("name"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(item)
}

func (h *handler) previewComposeMaintenance(w http.ResponseWriter, r *http.Request) {
	var input model.MaintenanceReq
	if !browser.DecodeTemplate(w, r, &input) {
		return
	}
	preview, err := h.service.PreviewComposeMaintenance(r.Context(), browser.Session(r), r.PathValue("project"), r.PathValue("id"), storage.ComposeMaintenanceInput(input))
	if err != nil {
		writeTemplateError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(preview)
}

func (h *handler) applyComposeMaintenance(w http.ResponseWriter, r *http.Request) {
	var input model.MaintenanceReq
	if !browser.DecodeTemplate(w, r, &input) {
		return
	}
	key, ok := browser.ProjectOperationKey(w, r, "")
	if !ok {
		return
	}
	id, err := h.service.SubmitComposeMaintenance(r.Context(), browser.Session(r), r.PathValue("project"), r.PathValue("id"), "dep-"+rand.Text(), key, storage.ComposeMaintenanceInput(input))
	if err != nil {
		writeTemplateError(w, err)
		return
	}
	browser.AcceptedDeployment(w, id, nil)
}
