package account

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/account/model"
	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
)

const sessionTTL = 8 * time.Hour

func (h *handler) passwordWork(w http.ResponseWriter) func() {
	if h.passwordRate.Allow() {
		if release, ok := h.passwordWorkers.TryAcquire(); ok {
			return release
		}
	}
	w.Header().Set("Retry-After", "1")
	browser.WriteErrorEnvelope(w, http.StatusTooManyRequests, "rate_limited", "try again shortly")
	return nil
}

func (h *handler) login(w http.ResponseWriter, r *http.Request) {
	var body model.CredentialsReq
	if !browser.Decode(w, r, &body) {
		return
	}
	release := h.passwordWork(w)
	if release == nil {
		return
	}
	defer release()
	token, err := h.service.LoginHuman(r.Context(), body.Username, body.Password, sessionTTL)
	if errors.Is(err, storage.ErrForbidden) {
		browser.WriteErrorEnvelope(w, http.StatusUnauthorized, "unauthorized", "登录失败。请核对账号和密码，或稍后重试。")
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	browser.SetSession(w, r, token, int(sessionTTL/time.Second))
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) me(w http.ResponseWriter, r *http.Request) {
	view, err := h.service.session(r.Context(), browser.Session(r))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(view)
}

func (h *handler) logout(w http.ResponseWriter, r *http.Request) {
	err := h.service.LogoutHuman(r.Context(), browser.Session(r))
	if err != nil && !errors.Is(err, storage.ErrForbidden) {
		browser.WriteError(w, err)
		return
	}
	browser.SetSession(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) password(w http.ResponseWriter, r *http.Request) {
	id, err := h.service.AuthenticateHuman(r.Context(), browser.Session(r))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	var body model.PasswordChangeReq
	if !browser.Decode(w, r, &body) {
		return
	}
	release := h.passwordWork(w)
	if release == nil {
		return
	}
	defer release()
	if err := h.service.ChangeHumanPassword(r.Context(), id, body.Current, body.Replacement); err != nil {
		browser.WriteError(w, err)
		return
	}
	browser.SetSession(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}
