package node

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/node/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) agents(w http.ResponseWriter, r *http.Request) {
	page, err := h.service.ListHumanAgents(r.Context(), browser.Session(r), r.URL.Query().Get("after"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}

func (h *handler) createAgentToken(w http.ResponseWriter, r *http.Request) {
	var in model.EnrollReq
	if !browser.Decode(w, r, &in) {
		return
	}
	if h.service.agentInvitation == nil {
		http.Error(w, "node enrollment unavailable", http.StatusServiceUnavailable)
		return
	}
	if strings.EqualFold(in.ID, storage.LocalExecutorID) {
		browser.WriteErrorEnvelope(w, http.StatusBadRequest, "invalid", "local 是本机保留的节点标识，请为 Agent 选择其他标识。")
		return
	}
	// Enrollment without a retry key issues a fresh token.
	if len(r.Header.Values("Idempotency-Key")) > 1 {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	issued, err := h.service.CreateHumanAgentToken(r.Context(), browser.Session(r), in.ID, r.Header.Get("Idempotency-Key"))
	if errors.Is(err, storage.ErrConflict) {
		http.Error(w, "Agent 标识已被使用。请选择新标识。已有节点的 Token 可在主服务通过 CLI 轮换。", http.StatusConflict)
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	issued.Token = h.service.agentInvitation(issued.Token)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(issued)
}

func (h *handler) deleteAgent(w http.ResponseWriter, r *http.Request) {
	var in model.DeleteAgentReq
	if !browser.Decode(w, r, &in) {
		return
	}
	err := h.service.DeleteHumanAgent(r.Context(), browser.Session(r), r.PathValue("agent"), in.Generation)
	if errors.Is(err, storage.ErrTargetBusy) {
		browser.WriteErrorEnvelope(w, http.StatusConflict, "target_busy", "节点仍有待处理或执行中的任务，请处理完成后再删除。")
		return
	}
	if errors.Is(err, storage.ErrConflict) {
		browser.WriteErrorEnvelope(w, http.StatusConflict, "conflict", "节点身份已更新，请刷新后重试。")
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) setNodeDisplayName(w http.ResponseWriter, r *http.Request) {
	var input model.DisplayNameReq
	if !browser.Decode(w, r, &input) {
		return
	}
	if input.DisplayName == nil {
		http.Error(w, "display_name is required", http.StatusBadRequest)
		return
	}
	if err := h.service.SetHumanNodeDisplayName(r.Context(), browser.Session(r), r.PathValue("agent"), *input.DisplayName); err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
