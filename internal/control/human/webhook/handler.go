package webhook

import (
	"encoding/json"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/webhook/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) listContainerWebhooks(w http.ResponseWriter, r *http.Request) {
	page, err := h.service.ListContainerWebhooks(r.Context(), browser.Session(r), r.URL.Query().Get("after"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}

func (h *handler) createContainerWebhook(w http.ResponseWriter, r *http.Request) {
	var binding model.CreateReq
	if !browser.DecodeTemplate(w, r, &binding) {
		return
	}
	item, err := h.service.CreateContainerWebhook(r.Context(), browser.Session(r), storage.ContainerWebhookBinding(binding))
	if err != nil {
		browser.WriteNodeOperationError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(model.CreatedVO{ID: item.ID, Token: item.Token})
}

func (h *handler) revokeContainerWebhook(w http.ResponseWriter, r *http.Request) {
	if err := h.service.RevokeContainerWebhook(r.Context(), browser.Session(r), r.PathValue("hook")); err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
