package browser

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/maxtanforge/go-frame/http/httperror"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/registry"
)

// WriteError maps storage error classes to a machine-readable JSON envelope so
// the console can branch on error.code instead of matching message strings.
func WriteError(w http.ResponseWriter, err error) {
	var code, message string
	var status int
	switch {
	case errors.Is(err, storage.ErrVolumeGrantRequired):
		code, message, status = "volume_grant_required", err.Error(), http.StatusForbidden
	case errors.Is(err, storage.ErrAccessDenied):
		code, message, status = "access_denied", "project action is not granted", http.StatusForbidden
	case errors.Is(err, storage.ErrForbidden):
		code, message, status = "unauthorized", "invalid credentials", http.StatusUnauthorized
	case errors.Is(err, storage.ErrInvalid):
		code, message, status = "invalid", "invalid request", http.StatusBadRequest
	case errors.Is(err, nodecaps.ErrIncompatible):
		code, message, status = "incompatible_protocol", err.Error(), http.StatusConflict
	case errors.Is(err, storage.ErrTargetBusy):
		code, message, status = "target_busy", "the target already has an active execution", http.StatusConflict
	case errors.Is(err, storage.ErrConflict), errors.Is(err, storage.ErrState):
		code, message, status = "conflict", "deployment state or digest conflict", http.StatusConflict
	case errors.Is(err, storage.ErrSecretUnavailable):
		code, message, status = "secret_unavailable", "required secret version is unavailable", http.StatusConflict
	case errors.Is(err, storage.ErrRecovery):
		code, message, status = "recovery", "deployment is held for recovery", http.StatusServiceUnavailable
	case errors.Is(err, sql.ErrNoRows):
		code, message, status = "not_found", "resource not found", http.StatusNotFound
	default:
		code, message, status = "unavailable", "request unavailable", http.StatusInternalServerError
	}
	WriteErrorEnvelope(w, status, code, message)
}

// WriteErrorEnvelope emits the machine-readable error body shared by all
// console JSON error responses, so clients can branch on code instead of
// matching message text.
func WriteErrorEnvelope(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"code": code, "message": message})
}

// TextErrorWriter keeps plain-text endpoint contracts. Only the declared
// rules may supply public text, never a wrapped diagnostic from a dependency.
func TextErrorWriter(rules ...httperror.Rule) func(http.ResponseWriter, error) {
	mapper, err := httperror.NewStatusMapper(rules...)
	if err != nil {
		panic(err)
	}
	return func(w http.ResponseWriter, err error) {
		var existing *httperror.Error
		if errors.As(err, &existing) {
			WriteError(w, err)
			return
		}
		if public, ok := mapper.MapError(err).(*httperror.Error); ok {
			http.Error(w, public.Message, public.Status)
			return
		}
		WriteError(w, err)
	}
}

// WriteNodeOperationError reports node-operation failures with the same
// machine-readable envelope as the rest of the console API, so the frontend
// can branch on code uniformly.
func WriteNodeOperationError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, storage.ErrNodeOperationsUnavailable):
		WriteErrorEnvelope(w, http.StatusServiceUnavailable, "unavailable", "this node has not recently advertised Docker management")
	case errors.Is(err, storage.ErrNodeOperationsBusy):
		WriteErrorEnvelope(w, http.StatusConflict, "target_busy", "this node has too many queued Docker operations")
	case errors.Is(err, registry.ErrAmbiguous):
		WriteErrorEnvelope(w, http.StatusConflict, "registry_ambiguous", registry.ErrAmbiguous.Error())
	case errors.Is(err, registry.ErrDenied):
		WriteErrorEnvelope(w, http.StatusConflict, "conflict", "the registry is unavailable for this node and scope")
	default:
		WriteError(w, err)
	}
}
