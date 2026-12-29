package compose

import (
	"encoding/json"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/compose/model"
	"github.com/maxtanforge/moori/internal/core/release"
)

// adoptCompose converts one external Compose project into the managed
// subset. The caller supplies the project's primary Compose file (read
// through the authorized source channel) and the per-service image digests
// observed on the node, so conversion itself touches nothing else.
func (h *handler) adoptCompose(w http.ResponseWriter, r *http.Request) {
	if _, err := h.service.AuthenticateHuman(r.Context(), browser.Session(r)); err != nil {
		browser.WriteError(w, err)
		return
	}
	var input model.AdoptReq
	if !browser.DecodeTemplate(w, r, &input) {
		return
	}
	adopted, err := release.Adopt(r.Context(), release.AdoptInput{
		Project: input.Project, Compose: []byte(input.Compose), Pins: input.Pins,
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(adopted)
}
