package pipeline

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/pipeline/model"
	"github.com/maxtanforge/moori/internal/control/storage"
	domain "github.com/maxtanforge/moori/internal/core/pipeline"
)

func (h *handler) ciContainerTarget(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	generation, err := strconv.ParseInt(query.Get("generation"), 10, 64)
	if err != nil {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	target, err := h.service.FindCIContainerTarget(r.Context(), browser.Session(r), query.Get("node"), query.Get("container"), generation)
	browser.WriteNodeJSON(w, http.StatusOK, target, err)
}

func (h *handler) ciTargets(w http.ResponseWriter, r *http.Request) {
	page, err := h.service.ListCIPipelineTargets(r.Context(), browser.Session(r), r.URL.Query().Get("after"))
	browser.WriteNodeJSON(w, http.StatusOK, page, err)
}

func (h *handler) ciCreateTarget(w http.ResponseWriter, r *http.Request) {
	var input model.CreateTargetReq
	if !decodeTarget(w, r, &input) {
		return
	}
	item, err := h.service.CreateCIPipelineTarget(r.Context(), browser.Session(r), input.Binding())
	var conflict *storage.CITargetCreateConflict
	if errors.As(err, &conflict) {
		browser.WriteNodeJSON(w, http.StatusConflict, conflict, nil)
		return
	}
	var invalid storage.CITargetInputError
	if errors.As(err, &invalid) {
		browser.WriteErrorEnvelope(w, http.StatusBadRequest, "invalid", invalid.Error())
		return
	}
	browser.WriteNodeJSON(w, http.StatusCreated, item, err)
}

func (h *handler) ciUpdateBinding(w http.ResponseWriter, r *http.Request) {
	var input model.UpdateBindingReq
	if !browser.DecodeTemplate(w, r, &input) {
		return
	}
	if r.PathValue("target") != input.Next.Target {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	item, err := h.service.updateBinding(r.Context(), browser.Session(r), input)
	writeBindingResult(w, item, err)
}

func (h *handler) ciTokens(w http.ResponseWriter, r *http.Request) {
	page, err := h.service.PageCIPipelineTokens(r.Context(), browser.Session(r), r.PathValue("target"), r.URL.Query().Get("after"))
	browser.WriteNodeJSON(w, http.StatusOK, page, err)
}

var (
	decodeTarget        = browser.FormDecoder(browser.DecodeTemplate[model.CreateTargetReq])
	decodePipelineToken = browser.FormDecoder(browser.DecodeTemplate[model.IssueTokenReq])
	decodeNodeGrant     = browser.FormDecoder(browser.DecodeTemplate[model.NodeGrantReq])
	decodePipelineGrant = browser.FormDecoder(browser.DecodeTemplate[model.GrantReq])
)

func (h *handler) ciIssueToken(w http.ResponseWriter, r *http.Request) {
	var body model.IssueTokenReq
	if !decodePipelineToken(w, r, &body) {
		return
	}
	token, err := h.service.IssuePipelineToken(r.Context(), browser.Session(r), body.Command())
	browser.WriteNodeJSON(w, http.StatusCreated, model.IssuedTokenVO{ID: body.ID, Token: token}, err)
}

func (h *handler) ciRevokeToken(w http.ResponseWriter, r *http.Request) {
	if err := h.service.RevokeCIPipelineToken(r.Context(), browser.Session(r), r.PathValue("id")); err != nil {
		browser.WriteNodeOperationError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) ciDeleteToken(w http.ResponseWriter, r *http.Request) {
	err := h.service.DeleteCIPipelineToken(r.Context(), browser.Session(r), r.PathValue("id"))
	switch {
	case errors.Is(err, storage.ErrState):
		browser.WriteErrorEnvelope(w, http.StatusConflict, "token_active", "请先撤销流水线令牌，再删除。")
	case err != nil:
		browser.WriteNodeOperationError(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *handler) ciRuns(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit, err := browser.DeploymentRunLimit(query.Get("limit"))
	if err != nil {
		browser.WriteNodeJSON(w, http.StatusOK, nil, err)
		return
	}
	page, err := h.service.PageCIPipelineRuns(r.Context(), browser.Session(r), r.PathValue("target"), query.Get("after"), limit)
	browser.WriteNodeJSON(w, http.StatusOK, page, err)
}

func (h *handler) containerDeploymentRuns(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	generation, err := strconv.ParseInt(query.Get("generation"), 10, 64)
	limit, limitErr := browser.DeploymentRunLimit(query.Get("limit"))
	if err != nil || limitErr != nil {
		browser.WriteNodeJSON(w, http.StatusOK, nil, storage.ErrInvalid)
		return
	}
	page, err := h.service.PageContainerDeploymentRuns(r.Context(), browser.Session(r), r.PathValue("agent"), generation, r.PathValue("name"), query.Get("container_id"), query.Get("after"), limit)
	browser.WriteNodeJSON(w, http.StatusOK, page, err)
}

func (h *handler) ciNodeGrant(w http.ResponseWriter, r *http.Request) {
	var g model.NodeGrantReq
	if !decodeNodeGrant(w, r, &g) {
		return
	}
	if g.Node != r.PathValue("node") {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	err := h.service.SetCINodeGrant(r.Context(), browser.Session(r), r.PathValue("id"), domain.NodeGrant(g), r.Method == http.MethodDelete)
	if err != nil {
		browser.WriteNodeOperationError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) ciGrant(w http.ResponseWriter, r *http.Request) {
	var input model.GrantReq
	if !decodePipelineGrant(w, r, &input) {
		return
	}
	if input.Target != r.PathValue("target") {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	grant := domain.TargetGrant(input)
	err := h.service.SetCIGrant(r.Context(), browser.Session(r), r.PathValue("id"), grant, r.Method == http.MethodDelete)
	writeBindingResult(w, nil, err)
}

func (h *handler) ciDeleteTarget(w http.ResponseWriter, r *http.Request) {
	var input model.DeleteTargetReq
	if !browser.DecodeTemplate(w, r, &input) {
		return
	}
	if input.Before.Target != r.PathValue("target") {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	writeBindingResult(w, nil, h.service.DeleteCITarget(r.Context(), browser.Session(r), input.Before, input.Decision))
}
