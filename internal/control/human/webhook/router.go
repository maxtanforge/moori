package webhook

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
)

type handler struct {
	service Service
}

func Mount(mux *http.ServeMux, store Service) {
	h := &handler{service: store}
	mux.HandleFunc("POST /api/v1/container-webhooks", browser.Guard(h.createContainerWebhook))
	mux.HandleFunc("GET /api/v1/container-webhooks", browser.Guard(h.listContainerWebhooks))
	mux.HandleFunc("DELETE /api/v1/container-webhooks/{hook}", browser.Guard(h.revokeContainerWebhook))
}
