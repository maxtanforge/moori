package monitoring

import (
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/browser"
)

// overview aggregates the fleet numbers shown on the console landing page.
// Contact and deployment counts remain available without metric history.
func (h *handler) overview(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	response, err := h.service.overview(r.Context(), browser.Session(r), time.Now())
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, response)
}
