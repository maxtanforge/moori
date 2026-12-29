package monitoring

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
)

var monitorContainerID = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (h *handler) monitorAdmin(w http.ResponseWriter, r *http.Request) bool {
	ok, err := h.service.HumanPlatformAdmin(r.Context(), browser.Session(r))
	if err != nil {
		browser.WriteError(w, err)
		return false
	}
	if !ok {
		browser.WriteError(w, storage.ErrAccessDenied)
		return false
	}
	return true
}

func monitorJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}

func (h *handler) monitorNodes(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	result, err := h.service.nodes(r.Context(), browser.Session(r), r.URL.Query().Get("after"), time.Now())
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, result)
}

func (h *handler) monitorAgent(w http.ResponseWriter, r *http.Request) (string, int64, bool) {
	if !h.monitorAdmin(w, r) {
		return "", 0, false
	}
	agent := r.PathValue("agent")
	generation, err := h.service.monitorGeneration(r.Context(), agent)
	if errors.Is(err, errMonitoringDisabled) {
		http.Error(w, errMonitoringDisabled.Error(), http.StatusServiceUnavailable)
		return "", 0, false
	}
	if err != nil {
		browser.WriteError(w, err)
		return "", 0, false
	}
	return agent, generation, true
}

func (h *handler) monitorHistory(w http.ResponseWriter, r *http.Request) {
	agent, generation, ok := h.monitorAgent(w, r)
	if !ok {
		return
	}
	ranges := map[string]time.Duration{"": time.Hour, "1h": time.Hour, "6h": 6 * time.Hour, "24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour}
	window, ok := ranges[r.URL.Query().Get("range")]
	container := r.URL.Query().Get("container")
	if !ok || container != "" && !monitorContainerID.MatchString(container) {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	result, err := h.service.history(r.Context(), agent, generation, container, window, time.Now().UTC())
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, result)
}

func (h *handler) monitorAlerts(w http.ResponseWriter, r *http.Request) {
	agent, generation, ok := h.monitorAgent(w, r)
	if !ok {
		return
	}
	result, err := h.service.alerts(r.Context(), agent, generation)
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, result)
}
