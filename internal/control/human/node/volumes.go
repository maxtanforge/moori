package node

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/node/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) listVolumeGrants(w http.ResponseWriter, r *http.Request) {
	gen, err := strconv.ParseInt(r.URL.Query().Get("generation"), 10, 64)
	if err != nil {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	grants, err := h.service.ListVolumeGrants(r.Context(), browser.Session(r), r.PathValue("agent"), gen, r.PathValue("volume"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(model.VolumeGrantsVO{Items: grants})
}

func (h *handler) setVolumeGrant(w http.ResponseWriter, r *http.Request) {
	var input model.VolumeGrantReq
	if !browser.Decode(w, r, &input) {
		return
	}
	err := h.service.SetVolumeGrant(r.Context(), browser.Session(r), r.PathValue("agent"), input.Generation, r.PathValue("volume"), input.VolumeGrant, r.Method == http.MethodDelete)
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
