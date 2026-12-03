package human

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) listVolumeGrants(w http.ResponseWriter, r *http.Request) {
	gen, err := strconv.ParseInt(r.URL.Query().Get("generation"), 10, 64)
	if err != nil {
		writeError(w, storage.ErrInvalid)
		return
	}
	grants, err := h.store.ListVolumeGrants(r.Context(), h.getSession(r), r.PathValue("agent"), gen, r.PathValue("volume"))
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(struct {
		Items []storage.VolumeGrant `json:"items"`
	}{grants})
}

func (h *handler) setVolumeGrant(w http.ResponseWriter, r *http.Request) {
	var input struct {
		storage.VolumeGrant
		Generation int64 `json:"generation"`
	}
	if !decode(w, r, &input) {
		return
	}
	err := h.store.SetVolumeGrant(r.Context(), h.getSession(r), r.PathValue("agent"), input.Generation, r.PathValue("volume"), input.VolumeGrant, r.Method == http.MethodDelete)
	if err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
