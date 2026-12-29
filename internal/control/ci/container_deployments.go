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

func containerDeployments(store ContainerService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		token, ok := bearer(r)
		if !ok {
			unauthorized(w)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		now := time.Now()
		var op nodeops.Operation
		var err error
		status := http.StatusOK
		if r.PathValue("id") != "" {
			id := r.PathValue("id")
			if !validID(id, 128) {
				http.NotFound(w, r)
				return
			}
			if r.Method == http.MethodPost {
				op, err = store.CancelCIContainerDeployment(ctx, token, id, now)
			} else {
				op, err = store.ReadCIContainerDeployment(ctx, token, id, now)
			}
		} else {
			key, ok := idempotencyKey(w, r)
			if !ok {
				return
			}
			var body model.ContainerDeployReq
			if !decodeCI(w, r, 64<<10, &body) {
				return
			}
			if !validID(body.Project, 128) || !validID(body.Target, 128) {
				http.Error(w, "valid project and target required", http.StatusBadRequest)
				return
			}
			op, err = store.QueueCIContainerDeploymentWithConfig(ctx, token, body.Project, body.Target, key, body.Image, now, &body.ContainerReleaseConfig)
			status = http.StatusAccepted
		}
		switch {
		case errors.Is(err, storage.ErrForbidden):
			unauthorized(w)
		case errors.Is(err, storage.ErrState):
			http.Error(w, "Only queued container releases can be canceled.", http.StatusConflict)
		case errors.Is(err, storage.ErrInvalid):
			http.Error(w, "expected a fully qualified SHA-256 image and valid environment/labels maps", http.StatusBadRequest)
		case errors.Is(err, storage.ErrAccessDenied):
			http.Error(w, "image registry host does not match the deployment target", http.StatusForbidden)
		case errors.Is(err, sql.ErrNoRows):
			http.NotFound(w, r)
		case errors.Is(err, storage.ErrConflict), errors.Is(err, storage.ErrTargetBusy), errors.Is(err, storage.ErrNodeOperationsBusy), errors.Is(err, registry.ErrDenied):
			http.Error(w, "container target or update conflicts with current state", http.StatusConflict)
		case errors.Is(err, nodecaps.ErrIncompatible):
			http.Error(w, err.Error(), http.StatusConflict)
		case errors.Is(err, storage.ErrSecretKey):
			http.Error(w, "control secret key unavailable for container configuration", http.StatusServiceUnavailable)
		case errors.Is(err, storage.ErrRecovery), errors.Is(err, storage.ErrNodeOperationsUnavailable):
			http.Error(w, "node is unavailable for container updates", http.StatusServiceUnavailable)
		case err != nil:
			http.Error(w, "container deployment unavailable", http.StatusInternalServerError)
		default:
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(op)
		}
	}
}
