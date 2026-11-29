package dispatch

import (
	"context"
	"crypto/hpke"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"sync"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/registry"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/httpproxy"
	"github.com/maxtanforge/moori/internal/transport/registrywire"
)

func CredentialRegistryEndpoint(store *storage.Store, key storage.SecretKey, trustedProxies ...netip.Prefix) http.Handler {
	return registryEndpoint(store, trustedProxies, func(r *http.Request, peer agentwire.Peer, secure bool) (any, error) {
		return store.ExecutionRegistry(r.Context(), key, peer.ID, peer.Generation, r.PathValue("execution"), r.Header.Get("X-Moori-Snapshot-Digest"), secure)
	})
}

func CredentialRegistryOperationEndpoint(store *storage.Store, key storage.SecretKey, trustedProxies ...netip.Prefix) http.Handler {
	return registryEndpoint(store, trustedProxies, func(r *http.Request, peer agentwire.Peer, secure bool) (any, error) {
		return store.RegistryOperation(r.Context(), key, peer.ID, peer.Generation, r.PathValue("operation"), secure)
	})
}

func registryEndpoint(store *storage.Store, trustedProxies []netip.Prefix, read func(*http.Request, agentwire.Peer, bool) (any, error)) http.Handler {
	authenticate := AuthenticateCredential(store)
	keys := sync.OnceValues(registrywire.Generate)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		r = r.Clone(ctx)
		var replyKey hpke.PublicKey
		if r.Header.Get("Accept") == registrywire.MediaType {
			key, err := keys()
			if err != nil {
				http.Error(w, "registry credential provider unavailable", http.StatusServiceUnavailable)
				return
			}
			if r.Header.Get("Content-Type") == "" && r.ContentLength == 0 {
				w.Header().Set(registrywire.PublicKeyHeader, key.PublicHeader())
				w.WriteHeader(http.StatusNoContent)
				return
			}
			var ok bool
			replyKey, ok = openRegistryRequest(r, key)
			if !ok {
				http.Error(w, "invalid registry request", http.StatusBadRequest)
				return
			}
		}
		peer, err := authenticate(r)
		if err != nil {
			http.Error(w, "Agent identity rejected", http.StatusUnauthorized)
			return
		}
		bundle, err := read(r, peer, replyKey != nil || httpproxy.HTTPS(r, trustedProxies))
		switch {
		case errors.Is(err, storage.ErrForbidden), errors.Is(err, storage.ErrAccessDenied), errors.Is(err, sql.ErrNoRows):
			http.Error(w, "registry credentials denied", http.StatusForbidden)
		case errors.Is(err, registry.ErrSecureTransport):
			http.Error(w, "private registry credentials require verified HTTPS", http.StatusUpgradeRequired)
		case errors.Is(err, registry.ErrAmbiguous):
			http.Error(w, registry.ErrAmbiguous.Error(), http.StatusPreconditionFailed)
		case errors.Is(err, registry.ErrDenied), errors.Is(err, storage.ErrConflict), errors.Is(err, storage.ErrState):
			http.Error(w, "registry scope is unavailable", http.StatusConflict)
		case err != nil:
			http.Error(w, "registry credential provider unavailable", http.StatusServiceUnavailable)
		case replyKey != nil:
			data, err := json.Marshal(bundle)
			if err != nil {
				http.Error(w, "invalid registry response", http.StatusInternalServerError)
				return
			}
			defer clear(data)
			sealed, err := registrywire.Seal(replyKey, data)
			if err != nil {
				http.Error(w, "registry credential provider unavailable", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", registrywire.MediaType)
			_, _ = w.Write(sealed)
		default:
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(bundle)
		}
	})
}

func openRegistryRequest(r *http.Request, key registrywire.KeyPair) (hpke.PublicKey, bool) {
	if r.Header.Get("Content-Type") != registrywire.MediaType || len(r.Header.Values("Authorization")) != 0 {
		return nil, false
	}
	const limit = 4096
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || len(body) > limit {
		return nil, false
	}
	plain, ok := key.Open(body)
	if !ok {
		return nil, false
	}
	defer clear(plain)
	var msg registrywire.Request
	if json.Unmarshal(plain, &msg) != nil || msg.Path != r.URL.Path || msg.Digest != r.Header.Get("X-Moori-Snapshot-Digest") {
		return nil, false
	}
	reply, ok := registrywire.ParsePublic(msg.ReplyKey)
	if !ok {
		return nil, false
	}
	r.Header.Set("Authorization", "Bearer "+msg.Token)
	return reply, true
}
