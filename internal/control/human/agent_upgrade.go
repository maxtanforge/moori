package human

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) agentUpgrade(w http.ResponseWriter, r *http.Request) {
	generation, err := strconv.ParseInt(r.URL.Query().Get("generation"), 10, 64)
	if err != nil || generation < 1 {
		writeError(w, storage.ErrInvalid)
		return
	}
	agent, ctx, session := r.PathValue("agent"), r.Context(), h.getSession(r)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	switch r.Method {
	case http.MethodPost:
		if id := r.PathValue("id"); id != "" {
			var input struct {
				ContainerID string `json:"container_id"`
				Image       string `json:"image"`
				Version     string `json:"version"`
			}
			if !decodeTemplate(w, r, &input) {
				return
			}
			if err := h.store.ResolveAgentUpgrade(ctx, session, agent, generation, id, input.ContainerID, input.Version, input.Image, time.Now()); err != nil {
				writeError(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		var payload struct {
			SourceID string `json:"source_id"`
			Image    string `json:"image"`
			Version  string `json:"version"`
		}
		if !decodeTemplate(w, r, &payload) {
			return
		}
		task, err := h.store.StartAgentUpgrade(ctx, session, agent, generation, payload.SourceID, payload.Image, payload.Version, time.Now())
		if err != nil {
			writeError(w, err)
			return
		}
		task.SourceSession = ""
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(task)
	case http.MethodDelete:
		if err := h.store.CancelAgentUpgrade(ctx, session, agent, generation, r.PathValue("id")); err != nil {
			writeError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		install, task, err := h.store.AgentUpgradeStatus(ctx, session, agent, generation, r.URL.Query().Get("id"))
		if err != nil {
			writeError(w, err)
			return
		}
		if task != nil {
			task.SourceSession = ""
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"installation": install, "task": task})
	}
}
