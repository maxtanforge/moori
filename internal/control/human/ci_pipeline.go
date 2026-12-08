package human

import (
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"strconv"
	"sync"

	"github.com/maxtanforge/go-frame/validation"
	"github.com/maxtanforge/go-frame/validation/tags"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) mountCIPipeline(mux *http.ServeMux) {
	const targets = "/api/v1/ci/targets"
	const tokens = targets + "/{target}/tokens"
	mux.HandleFunc("GET /api/v1/ci/container-target", h.guard(h.ciContainerTarget))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/container-deployment-runs/{name}", h.guard(h.containerDeploymentRuns))
	mux.HandleFunc("GET "+targets, h.guard(h.ciTargets))
	mux.HandleFunc("PUT "+targets+"/{target}", h.guard(h.ciUpdateBinding))
	mux.HandleFunc("POST "+targets, h.guard(h.ciCreateTarget))
	mux.HandleFunc("GET /api/v1/ci/tokens", h.guard(h.ciTokens))
	mux.HandleFunc("GET "+tokens, h.guard(h.ciTokens))
	mux.HandleFunc("POST /api/v1/ci/tokens", h.guard(h.ciIssueToken))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}", h.guard(h.ciRevokeToken))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}/record", h.guard(h.ciDeleteToken))
	mux.HandleFunc("DELETE "+targets+"/{target}", h.guard(h.ciDeleteTarget))
	mux.HandleFunc("PUT /api/v1/ci/tokens/{id}/grants/{target}", h.guard(h.ciGrant))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}/grants/{target}", h.guard(h.ciGrant))
	mux.HandleFunc("PUT /api/v1/ci/tokens/{id}/node-grants/{node}", h.guard(h.ciNodeGrant))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}/node-grants/{node}", h.guard(h.ciNodeGrant))
	mux.HandleFunc("GET "+targets+"/{target}/runs", h.guard(h.ciRuns))
}

func (h *handler) ciContainerTarget(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	generation, err := strconv.ParseInt(query.Get("generation"), 10, 64)
	if err != nil {
		writeError(w, storage.ErrInvalid)
		return
	}
	target, err := h.store.FindCIContainerTarget(r.Context(), h.getSession(r), query.Get("node"), query.Get("container"), generation)
	writeCIJSON(w, http.StatusOK, target, err)
}

func writeCIJSON(w http.ResponseWriter, status int, body any, err error) {
	if err != nil {
		writeNodeOperationError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (h *handler) ciTargets(w http.ResponseWriter, r *http.Request) {
	page, err := h.store.ListCIPipelineTargets(r.Context(), h.getSession(r), r.URL.Query().Get("after"))
	writeCIJSON(w, http.StatusOK, page, err)
}

func (h *handler) ciCreateTarget(w http.ResponseWriter, r *http.Request) {
	var target storage.CIPipelineTarget
	if !decodeTemplate(w, r, &target) {
		return
	}
	item, err := h.store.CreateCIPipelineTarget(r.Context(), h.getSession(r), target)
	var conflict *storage.CITargetCreateConflict
	if errors.As(err, &conflict) {
		writeCIJSON(w, http.StatusConflict, conflict, nil)
		return
	}
	var invalid storage.CITargetInputError
	if errors.As(err, &invalid) {
		writeErrorEnvelope(w, http.StatusBadRequest, "invalid", invalid.Error())
		return
	}
	writeCIJSON(w, http.StatusCreated, item, err)
}

func (h *handler) ciUpdateBinding(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Decision       storage.BindingDecision
		Before         storage.CIPipelineTarget
		Next           storage.CIPipelineTarget
		ConfirmRuntime bool `json:"confirm_runtime"`
	}
	if !decodeTemplate(w, r, &input) {
		return
	}
	if r.PathValue("target") != input.Next.Target {
		writeError(w, storage.ErrInvalid)
		return
	}
	update := h.store.UpdateCIBinding
	if input.ConfirmRuntime {
		update = h.store.ConfirmCIBindingRuntime
	}
	item, err := update(r.Context(), h.getSession(r), input.Before, input.Next, input.Decision)
	writeBindingResult(w, item, err)
}

func writeBindingResult(w http.ResponseWriter, item any, err error) {
	var invalid storage.CITargetInputError
	var impact *storage.BindingImpact
	var busy *storage.BindingBusyError
	switch {
	case errors.As(err, &invalid):
		writeErrorEnvelope(w, 400, "invalid", invalid.Error())
	case errors.As(err, &impact):
		writeCIJSON(w, http.StatusConflict, map[string]any{"code": "binding_review", "message": impact.Error(), "impact": impact}, nil)
	case errors.As(err, &busy):
		writeErrorEnvelope(w, 409, "target_busy", busy.Error())
	case errors.Is(err, storage.ErrConflict):
		writeErrorEnvelope(w, 409, "conflict", "绑定已变化或所选容器已绑定其他环境，请刷新后核对。")
	case err == nil && item == nil:
		w.WriteHeader(http.StatusNoContent)
	default:
		writeCIJSON(w, http.StatusOK, item, err)
	}
}

func (h *handler) ciTokens(w http.ResponseWriter, r *http.Request) {
	page, err := h.store.PageCIPipelineTokens(r.Context(), h.getSession(r), r.PathValue("target"), r.URL.Query().Get("after"))
	writeCIJSON(w, http.StatusOK, page, err)
}

func (h *handler) ciIssueToken(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID       string `json:"id"`
		TTLHours int    `json:"ttl_hours"`

		NodeGrants []storage.CINodeGrant     `json:"node_grants"`
		Grants     []storage.CIPipelineGrant `json:"grants"`
	}
	if !decodeTemplate(w, r, &body) {
		return
	}
	for _, grant := range body.Grants {
		if grant.InstanceID == "" {
			writeError(w, storage.ErrInvalid)
			return
		}
	}
	token, err := h.store.IssueCIPipelineTokenWithNodes(r.Context(), h.getSession(r), body.ID, body.TTLHours, body.Grants, body.NodeGrants)
	writeCIJSON(w, http.StatusCreated, map[string]string{"id": body.ID, "token": token}, err)
}

func (h *handler) ciRevokeToken(w http.ResponseWriter, r *http.Request) {
	if err := h.store.RevokeCIPipelineToken(r.Context(), h.getSession(r), r.PathValue("id")); err != nil {
		writeNodeOperationError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) ciDeleteToken(w http.ResponseWriter, r *http.Request) {
	err := h.store.DeleteCIPipelineToken(r.Context(), h.getSession(r), r.PathValue("id"))
	switch {
	case errors.Is(err, storage.ErrState):
		writeErrorEnvelope(w, http.StatusConflict, "token_active", "请先撤销流水线令牌，再删除。")
	case err != nil:
		writeNodeOperationError(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *handler) ciRuns(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit, err := deploymentRunLimit(query.Get("limit"))
	if err != nil {
		writeCIJSON(w, http.StatusOK, nil, err)
		return
	}
	page, err := h.store.PageCIPipelineRuns(r.Context(), h.getSession(r), r.PathValue("target"), query.Get("after"), limit)
	writeCIJSON(w, http.StatusOK, page, err)
}

func (h *handler) containerDeploymentRuns(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	generation, err := strconv.ParseInt(query.Get("generation"), 10, 64)
	limit, limitErr := deploymentRunLimit(query.Get("limit"))
	if err != nil || limitErr != nil {
		writeCIJSON(w, http.StatusOK, nil, storage.ErrInvalid)
		return
	}
	page, err := h.store.PageContainerDeploymentRuns(r.Context(), h.getSession(r), r.PathValue("agent"), generation, r.PathValue("name"), query.Get("container_id"), query.Get("after"), limit)
	writeCIJSON(w, http.StatusOK, page, err)
}

func deploymentRunLimit(value string) (int, error) {
	if value == "" {
		return 20, nil
	}
	limit, err := strconv.Atoi(value)
	if err != nil || limit < 1 || limit > 50 {
		return 0, storage.ErrInvalid
	}
	return limit, nil
}

func (h *handler) ciNodeGrant(w http.ResponseWriter, r *http.Request) {
	var g storage.CINodeGrant
	if !decodeTemplate(w, r, &g) {
		return
	}
	if g.Node != r.PathValue("node") || g.Generation <= 0 {
		writeError(w, storage.ErrInvalid)
		return
	}
	err := h.store.SetCINodeGrant(r.Context(), h.getSession(r), r.PathValue("id"), g, r.Method == http.MethodDelete)
	if err != nil {
		writeNodeOperationError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type pipelineGrantRequest struct {
	InstanceID   string `json:"instance_id" v:"required"`
	Project      string `json:"project" v:"required"`
	Target       string `json:"target" v:"required"`
	AllowPublish bool   `json:"allow_publish,omitempty"`
}

var pipelineGrantRules = sync.OnceValues(func() (*tags.Prepared, error) {
	return tags.Prepare(reflect.TypeFor[pipelineGrantRequest]())
})

func (h *handler) ciGrant(w http.ResponseWriter, r *http.Request) {
	var input pipelineGrantRequest
	if !decodeTemplate(w, r, &input) {
		return
	}
	rules, err := pipelineGrantRules()
	if err != nil {
		writeError(w, err)
		return
	}
	if input.Target != r.PathValue("target") {
		writeError(w, storage.ErrInvalid)
		return
	}
	if err = rules.Validate(&input, nil); err != nil {
		if errors.Is(err, validation.ErrInvalid) {
			err = storage.ErrInvalid
		}
		writeError(w, err)
		return
	}
	grant := storage.CIPipelineGrant(input)
	err = h.store.SetCIGrant(r.Context(), h.getSession(r), r.PathValue("id"), grant, r.Method == http.MethodDelete)
	writeBindingResult(w, nil, err)
}

func (h *handler) ciDeleteTarget(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Before   storage.CIPipelineTarget
		Decision storage.BindingDecision
	}
	if !decodeTemplate(w, r, &input) {
		return
	}
	if input.Before.Target != r.PathValue("target") {
		writeError(w, storage.ErrInvalid)
		return
	}
	writeBindingResult(w, nil, h.store.DeleteCITarget(r.Context(), h.getSession(r), input.Before, input.Decision))
}
