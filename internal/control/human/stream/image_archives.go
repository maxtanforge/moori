package stream

import (
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/transport/imagearchive"
)

func (h *handler) imageTransfer(relay *imagearchive.Relay) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("operation")
		token := browser.Session(r)
		action, err := h.store.HumanImageTransfer(r.Context(), token, r.PathValue("agent"), id, time.Now())
		if err != nil {
			browser.WriteError(w, err)
			return
		}
		ctx, cancel := h.adminStreamContext(r.Context(), token)
		defer cancel()
		r = r.WithContext(ctx)
		switch {
		case r.Method == http.MethodGet && action == nodeops.ImageExport:
			imagearchive.ReceiveHTTP(w, r, relay, id, "docker-image.tar")
		case r.Method == http.MethodPost && action == nodeops.ImageImport:
			imagearchive.SendHTTP(w, r, relay, id)
		default:
			http.Error(w, "image transfer direction does not match the operation", http.StatusConflict)
		}
	}
}
