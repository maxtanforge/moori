package monitoring

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/monitoring/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) alertSettings(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	settings, err := h.service.settings(r.Context())
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, settings)
}

func (h *handler) setAlertSettings(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	var body model.SettingsReq
	if !browser.Decode(w, r, &body) {
		return
	}
	settings := storage.AlertSettings{CPUPercent: body.CPUPercent, MemoryPercent: body.MemoryPercent,
		SustainedSeconds: body.SustainedSeconds}
	if err := h.service.SetAlertSettings(r.Context(), browser.Session(r), settings); err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) clearAlertSettings(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	if err := h.service.ClearAlertSettings(r.Context(), browser.Session(r)); err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) alertTargets(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	items, err := h.service.AlertTargets(r.Context(), browser.Session(r))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, model.TargetsVO{Items: items})
}

func (h *handler) createAlertTarget(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	var body model.CreateTargetReq
	if !browser.Decode(w, r, &body) {
		return
	}
	target, err := h.service.CreateAlertTarget(r.Context(), browser.Session(r), body.URL)
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	monitorJSON(w, target)
}

func (h *handler) deleteAlertTarget(w http.ResponseWriter, r *http.Request) {
	if !h.monitorAdmin(w, r) {
		return
	}
	if err := h.service.DeleteAlertTarget(r.Context(), browser.Session(r), r.PathValue("target")); err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
