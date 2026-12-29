package project

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"

	"github.com/maxtanforge/moori/internal/control/human/browser"
)

func (h *handler) output(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	if _, err := h.service.AuthenticateHuman(r.Context(), token); err != nil {
		browser.WriteError(w, err)
		return
	}
	item, err := h.service.ReadHumanDeployment(r.Context(), token, r.PathValue("project"), r.PathValue("id"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	if h.logs == nil || item.Execution == "" {
		http.NotFound(w, r)
		return
	}
	entry, err := h.logs.Read(item.Execution)
	if errors.Is(err, os.ErrNotExist) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_ = json.NewEncoder(w).Encode(entry)
}
