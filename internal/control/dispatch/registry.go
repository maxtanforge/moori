package dispatch

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/registry"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func CredentialRegistryEndpoint(store *storage.Store, key storage.SecretKey) http.Handler {
	return registryEndpoint(func(r *http.Request, peer agentwire.Peer) (any, error) {
		return store.ExecutionRegistry(r.Context(), key, peer.ID, peer.Generation, r.PathValue("execution"), r.Header.Get("X-Moori-Snapshot-Digest"), true)
	})
}

func CredentialRegistryOperationEndpoint(store *storage.Store, key storage.SecretKey) http.Handler {
	return registryEndpoint(func(r *http.Request, peer agentwire.Peer) (any, error) {
		return store.RegistryOperation(r.Context(), key, peer.ID, peer.Generation, r.PathValue("operation"), true)
	})
}

func registryEndpoint(read func(*http.Request, agentwire.Peer) (any, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		r = r.Clone(ctx)
		peer, err := PairedPeer(r)
		if err != nil {
			http.Error(w, "Agent identity rejected", http.StatusUnauthorized)
			return
		}
		bundle, err := read(r, peer)
		switch {
		case errors.Is(err, storage.ErrForbidden), errors.Is(err, storage.ErrAccessDenied), errors.Is(err, sql.ErrNoRows):
			http.Error(w, "registry credentials denied", http.StatusForbidden)
		case errors.Is(err, registry.ErrAmbiguous):
			http.Error(w, registry.ErrAmbiguous.Error(), http.StatusPreconditionFailed)
		case errors.Is(err, registry.ErrDenied), errors.Is(err, storage.ErrConflict), errors.Is(err, storage.ErrState):
			http.Error(w, "registry scope is unavailable", http.StatusConflict)
		case err != nil:
			http.Error(w, "registry credential provider unavailable", http.StatusServiceUnavailable)
		default:
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(bundle)
		}
	})
}
