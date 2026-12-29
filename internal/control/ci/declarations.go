package ci

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/registry"
)

func declarations(s ContainerService) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		token, ok := bearer(r)
		if !ok {
			unauthorized(w)
			return
		}
		key, ok := idempotencyKey(w, r)
		if !ok {
			return
		}
		var body storage.CIDeclaration
		if !decodeCI(w, r, 1<<20, &body) {
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		result, err := s.DeclareCI(ctx, token, key, body)
		var conflict *storage.CIDeclarationConflict
		var busy *storage.BindingBusyError
		var impact *storage.BindingImpact
		switch {
		case errors.As(err, &conflict):
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(409)
			_ = json.NewEncoder(w).Encode(conflict)
		case errors.Is(err, storage.ErrVolumeGrantRequired):
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]string{"code": "volume_grant_required", "message": err.Error(), "project": body.Project, "target": body.Target, "node": body.Node})
		case errors.Is(err, storage.ErrForbidden), errors.Is(err, storage.ErrAccessDenied):
			http.Error(w, "credential does not permit this deployment", 403)
		case errors.Is(err, storage.ErrInvalid):
			http.Error(w, err.Error(), 400)
		case errors.As(err, &busy), errors.As(err, &impact), errors.Is(err, storage.ErrConflict), errors.Is(err, storage.ErrTargetBusy), errors.Is(err, nodecaps.ErrIncompatible), errors.Is(err, storage.ErrNodeOperationsBusy), errors.Is(err, registry.ErrDenied):
			http.Error(w, err.Error(), 409)
		case errors.Is(err, storage.ErrSecretKey):
			http.Error(w, "control secret key unavailable for container configuration", http.StatusServiceUnavailable)
		case errors.Is(err, storage.ErrRecovery), errors.Is(err, storage.ErrNodeOperationsUnavailable):
			http.Error(w, "node unavailable", 503)
		case err != nil:
			http.Error(w, "deployment declaration unavailable", 500)
		default:
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(202)
			_ = json.NewEncoder(w).Encode(result)
		}
	}
}
