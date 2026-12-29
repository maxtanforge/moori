package ci

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/ci/model"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/registry"
)

func containerWebhooks(store WebhookService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		token, ok := bearer(r)
		if !ok || len(token) > 128 {
			unauthorized(w)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		hook := r.PathValue("hook")
		now := time.Now()
		var op nodeops.Operation
		var err error
		status := http.StatusOK
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			op, err = store.ContainerWebhookOperation(ctx, hook, token, r.PathValue("operation"), now)
		case http.MethodPost:
			key, ok := idempotencyKey(w, r)
			if !ok {
				return
			}
			var body model.WebhookReq
			if !decodeCI(w, r, 4096, &body) {
				return
			}
			op, err = store.QueueContainerWebhook(ctx, hook, token, key, body.Image, now)
			status = http.StatusAccepted
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		switch {
		case errors.Is(err, storage.ErrForbidden):
			unauthorized(w)
		case errors.Is(err, storage.ErrAccessDenied):
			http.Error(w, "image registry host does not match the webhook binding", http.StatusForbidden)
		case errors.Is(err, storage.ErrInvalid):
			http.Error(w, "expected a fully qualified image pinned by SHA-256 digest", http.StatusBadRequest)
		case errors.Is(err, sql.ErrNoRows):
			http.NotFound(w, r)
		case errors.Is(err, storage.ErrConflict), errors.Is(err, storage.ErrTargetBusy), errors.Is(err, storage.ErrNodeOperationsBusy),
			errors.Is(err, registry.ErrDenied):
			http.Error(w, "container update conflicts with the current binding or operation", http.StatusConflict)
		case errors.Is(err, nodecaps.ErrIncompatible):
			http.Error(w, err.Error(), http.StatusConflict)
		case errors.Is(err, storage.ErrRecovery), errors.Is(err, storage.ErrNodeOperationsUnavailable):
			http.Error(w, "node is unavailable for container updates", http.StatusServiceUnavailable)
		case err != nil:
			http.Error(w, "container update unavailable", http.StatusInternalServerError)
		default:
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(op)
		}
	}
}
