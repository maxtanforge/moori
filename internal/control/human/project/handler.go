package project

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/project/model"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/deployment"
)

func (h *handler) changeMember(w http.ResponseWriter, r *http.Request) {
	var body model.ChangeMemberReq
	if !browser.Decode(w, r, &body) {
		return
	}
	err := h.service.SetProjectMember(r.Context(), browser.Session(r), r.PathValue("project"), r.PathValue("username"), body.Role)
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) members(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	if _, err := h.service.AuthenticateHuman(r.Context(), token); err != nil {
		browser.WriteError(w, err)
		return
	}
	page, err := h.service.ListProjectMembers(r.Context(), token, r.PathValue("project"), r.URL.Query().Get("after"))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}

func (h *handler) cancelDeployment(w http.ResponseWriter, r *http.Request) {
	var body model.NoteReq
	if !browser.Decode(w, r, &body) {
		return
	}
	result, err := h.service.RequestHumanCancel(r.Context(), browser.Session(r), r.PathValue("project"), r.PathValue("id"), body.Note)
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if result.Decision == deployment.RequestAgentCancel || result.Decision == deployment.ReconcileCancel {
		w.WriteHeader(http.StatusAccepted)
	}
	_ = json.NewEncoder(w).Encode(result)
}

var decodeDeployRelease = browser.FormDecoder(browser.Decode[model.DeployReleaseReq])

func (h *handler) deployRelease(w http.ResponseWriter, r *http.Request) {
	var body model.DeployReleaseReq
	if !decodeDeployRelease(w, r, &body) {
		return
	}
	key, ok := browser.ProjectOperationKey(w, r, "")
	if !ok {
		return
	}
	id, err := h.service.deploy(r.Context(), browser.Session(r), r.PathValue("project"), key, body.Target, body.Release)
	browser.AcceptedDeployment(w, id, err)
}

func (h *handler) rollbackDeployment(w http.ResponseWriter, r *http.Request) {
	var body model.NoteReq
	if !browser.Decode(w, r, &body) {
		return
	}
	key, ok := browser.ProjectOperationKey(w, r, "")
	if !ok {
		return
	}
	id, err := h.service.rollback(r.Context(), browser.Session(r), r.PathValue("project"), key, r.PathValue("id"), body.Note)
	browser.AcceptedDeployment(w, id, err)
}

func (h *handler) audit(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	if _, err := h.service.AuthenticateHuman(r.Context(), token); err != nil {
		browser.WriteError(w, err)
		return
	}
	query := r.URL.Query()
	before := query.Has("before")
	cursor := query.Get("after")
	if before {
		if query.Has("after") || len(query["before"]) != 1 {
			browser.WriteError(w, storage.ErrInvalid)
			return
		}
		cursor = query.Get("before")
	}
	var sequence int64
	if before || cursor != "" {
		var err error
		sequence, err = strconv.ParseInt(cursor, 10, 64)
		if err != nil || sequence < 0 {
			browser.WriteError(w, storage.ErrInvalid)
			return
		}
	}
	project := r.PathValue("project")
	var page storage.ProjectAuditPage
	var err error
	if before {
		page, err = h.service.ReadProjectAuditBefore(r.Context(), token, project, sequence)
	} else {
		page, err = h.service.ReadProjectAudit(r.Context(), token, project, sequence)
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}
