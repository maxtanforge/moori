package project

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/project/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) projects(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	if _, err := h.service.AuthenticateHuman(r.Context(), token); err != nil {
		browser.WriteError(w, err)
		return
	}
	page, err := h.service.ListHumanProjects(r.Context(), token, r.URL.Query().Get("after"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}

func (h *handler) catalog(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		page, err := h.service.ListHumanCatalog(r.Context(), browser.Session(r), r.PathValue("project"), kind, r.PathValue("target"), r.URL.Query().Get("after"))
		if err != nil {
			browser.WriteError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(page)
	}
}

func (h *handler) deploymentDetails(w http.ResponseWriter, r *http.Request) {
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
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(item)
}

func (h *handler) provisionTarget(w http.ResponseWriter, r *http.Request) {
	var in model.ProvisionReq
	if !browser.Decode(w, r, &in) {
		return
	}
	err := h.service.provision(r.Context(), browser.Session(r), storage.TargetSetup(in))
	if errors.Is(err, errLocalDisabled) {
		http.Error(w, "本机 Docker 执行功能尚未启用。", http.StatusConflict)
		return
	}
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			http.Error(w, "目标名称已被使用，或执行机器已发生变化。请检查名称并刷新 Agent 列表。", http.StatusConflict)
			return
		}
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) targetNode(w http.ResponseWriter, r *http.Request) {
	agent, generation, err := h.service.ReadHumanTargetAgent(r.Context(), browser.Session(r), r.PathValue("project"), r.PathValue("target"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(model.TargetNodeVO{Agent: agent, Generation: generation})
}

func (h *handler) hostHealth(w http.ResponseWriter, r *http.Request) {
	data, err := h.service.hostHealth(r.Context(), browser.Session(r), r.PathValue("project"), r.PathValue("target"), time.Now())
	if errors.Is(err, errMetricsUnavailable) {
		http.Error(w, errMetricsUnavailable.Error(), http.StatusServiceUnavailable)
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(data)
}
