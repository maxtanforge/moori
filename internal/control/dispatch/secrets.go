package dispatch

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/nodetunnel"
)

func CredentialSecretEndpoint(s *storage.Store, key storage.SecretKey) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")

		if r.Header.Get("Origin") != "" {
			http.Error(w, "Agent identity required", 401)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		peer, err := PairedPeer(r)
		if err != nil {
			http.Error(w, "Agent identity rejected", 401)
			return
		}
		bundle, err := s.ExecutionSecrets(ctx, key, peer.ID, peer.Generation, r.PathValue("execution"), r.Header.Get("X-Moori-Snapshot-Digest"))
		switch {
		case errors.Is(err, storage.ErrForbidden):
			http.Error(w, "execution secret access rejected", http.StatusForbidden)
		case errors.Is(err, storage.ErrSecretUnavailable):
			http.Error(w, "required secret version is unavailable", http.StatusConflict)
		case err != nil:
			http.Error(w, "execution secret provider unavailable", http.StatusServiceUnavailable)
		default:
			defer func() {
				for _, value := range bundle {
					clear(value)
				}
			}()
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			_ = json.NewEncoder(w).Encode(bundle)
		}
	})
}

type pairedPeerKey struct{}

// RequirePairedNode is the boundary shared by every Agent business route.
// The TLS handshake proves key possession. Storage decides whether this exact
// certificate still represents an active generation.
func RequirePairedNode(s *storage.Store, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || len(r.TLS.PeerCertificates) != 1 || len(r.Header.Values("Authorization")) != 0 || r.Header.Get("Origin") != "" {
			http.Error(w, "paired node required", http.StatusUnauthorized)
			return
		}
		id, generation, err := s.AuthenticateAgentCertificate(r.Context(), r.TLS.PeerCertificates[0].Raw)
		if errors.Is(err, storage.ErrForbidden) {
			http.Error(w, "node identity rejected", http.StatusUnauthorized)
			return
		}
		if err != nil {
			http.Error(w, "node identity lookup unavailable", http.StatusServiceUnavailable)
			return
		}
		if err := nodetunnel.AdmitPaired(r.Context(), id, r.URL.Path == "/agent/v1/connect"); err != nil {
			w.Header().Set("Connection", "close")
			if errors.Is(err, nodetunnel.ErrCapacity) {
				http.Error(w, "node tunnel capacity reached", http.StatusServiceUnavailable)
			} else {
				http.Error(w, "node tunnel access rejected", http.StatusForbidden)
			}
			return
		}
		live, cancel := context.WithDeadline(r.Context(), r.TLS.PeerCertificates[0].NotAfter)
		defer cancel()
		ctx := context.WithValue(live, pairedPeerKey{}, agentwire.Peer{ID: id, Generation: generation})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// PairedPeer returns the identity established by RequirePairedNode.
func PairedPeer(r *http.Request) (agentwire.Peer, error) {
	peer, ok := r.Context().Value(pairedPeerKey{}).(agentwire.Peer)
	if !ok {
		return agentwire.Peer{}, storage.ErrForbidden
	}
	return peer, nil
}
