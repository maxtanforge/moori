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

func (h *handler) setupStatus(w http.ResponseWriter, r *http.Request) {
	required, err := h.service.SetupRequired(r.Context())
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(model.SetupVO{Required: required})
}

func (h *handler) setup(w http.ResponseWriter, r *http.Request) {
	var body model.CredentialsReq
	if !browser.Decode(w, r, &body) {
		return
	}
	release := h.passwordWork(w)
	if release == nil {
		return
	}
	defer release()
	token, err := h.service.InitializeAdmin(r.Context(), body.Username, body.Password, sessionTTL)
	if errors.Is(err, storage.ErrInitialized) {
		http.Error(w, "初始化已完成，请登录。", http.StatusConflict)
		return
	}
	if errors.Is(err, storage.ErrInvalid) {
		http.Error(w, "用户名请使用字母、数字、点、下划线或短横线；密码至少 12 字节，最多 1024 字节。", http.StatusBadRequest)
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	browser.SetSession(w, r, token, int(sessionTTL/time.Second))
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) account(w http.ResponseWriter, r *http.Request) {
	var body model.ChangeAccountReq
	if !browser.Decode(w, r, &body) {
		return
	}
	release := h.passwordWork(w)
	if release == nil {
		return
	}
	defer release()
	err := h.service.ChangeHumanAccount(r.Context(), browser.Session(r), body.Username, body.Current, body.Replacement)
	if errors.Is(err, storage.ErrUsernameTaken) {
		http.Error(w, "用户名已被使用。", http.StatusConflict)
		return
	}
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	browser.SetSession(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}
