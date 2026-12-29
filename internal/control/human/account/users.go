package account

import (
	"encoding/json"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/account/model"
	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) listUsers(w http.ResponseWriter, r *http.Request) {
	page, err := h.service.ListHumanUsers(r.Context(), browser.Session(r), r.URL.Query().Get("after"))
	if err != nil {
		writeUserError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}

func (h *handler) userAdmin(w http.ResponseWriter, r *http.Request, token string) bool {
	admin, err := h.service.HumanPlatformAdmin(r.Context(), token)
	if err != nil {
		writeUserError(w, err)
		return false
	}
	if !admin {
		writeUserError(w, storage.ErrAccessDenied)
		return false
	}
	return true
}

func (h *handler) createUser(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	var body model.CredentialsReq
	if !h.userAdmin(w, r, token) || !browser.Decode(w, r, &body) {
		return
	}
	release := h.passwordWork(w)
	if release == nil {
		return
	}
	defer release()
	user, err := h.service.CreateManagedHumanUser(r.Context(), token, body.Username, body.Password)
	if err != nil {
		writeUserError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(user)
}

func (h *handler) resetUserPassword(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	var body model.PasswordChangeReq
	if !h.userAdmin(w, r, token) || !browser.Decode(w, r, &body) {
		return
	}
	release := h.passwordWork(w)
	if release == nil {
		return
	}
	defer release()
	if err := h.service.ResetManagedHumanPassword(r.Context(), token, r.PathValue("user"), body.Current, body.Replacement); err != nil {
		writeUserError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
