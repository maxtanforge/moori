package dispatch

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/platform/execlog"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

type EndpointOptions struct {
	AbortArchive func(string)
	Logs         *execlog.Store
	Health       *observability.Store
	NodeState    *observability.Store
	Log          *slog.Logger
}

func Endpoint(lifecycle context.Context, store *storage.Store, options EndpointOptions) http.Handler {
	log := options.Log
	if log == nil {
		log = slog.Default()
	}
	service := Session{
		AbortArchive: options.AbortArchive,
		Store:        store,
		Logs:         options.Logs,
		Health:       options.Health,
		NodeState:    options.NodeState,
		ValidatePeer: func(ctx context.Context, peer agentwire.Peer) error {
			return store.ValidateAgent(ctx, peer.ID, peer.Generation)
		},
	}
	return agentwire.Handler{
		Authenticate: PairedPeer,
		Serve: func(ctx context.Context, peer agentwire.Peer, ch *agentwire.Channel) {
			serveCtx, cancel, err := store.AgentContext(ctx, peer.ID, peer.Generation)
			if err != nil {
				return
			}
			defer cancel()
			serveCtx, closeControl := store.OpenControlSession(serveCtx, peer.ID, peer.Generation, ch.SessionID())
			defer closeControl()
			if err := store.RecordAgentCapabilities(serveCtx, peer.ID, peer.Generation, ch.Capabilities()); err != nil {
				return
			}
			if err := store.RecordAgentVersion(serveCtx, peer.ID, peer.Generation, ch.ReportedVersion()); err != nil && serveCtx.Err() == nil {
				log.Warn("could not record Agent version", "agent", peer.ID, "err", err)
			}
			stop := context.AfterFunc(lifecycle, cancel)
			defer stop()
			log.Info("Agent session opened", "agent", peer.ID, "generation", peer.Generation)
			defer log.Info("Agent session closed", "agent", peer.ID, "generation", peer.Generation)
			if err := service.Serve(serveCtx, peer, ch); err != nil && serveCtx.Err() == nil {
				log.Debug("Agent session ended", "agent", peer.ID, "err", err)
			}
		},
	}
}

// Agent relays can stay open across many node polls. Bind the request to the
// authenticated generation so a deletion also ends already-open streams.
func relayEndpoint(store *storage.Store, serve func(http.ResponseWriter, *http.Request, agentwire.Peer)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		peer, err := PairedPeer(r)
		if err != nil {
			http.Error(w, "Agent identity rejected", http.StatusUnauthorized)
			return
		}
		ctx, release, err := store.AgentContext(r.Context(), peer.ID, peer.Generation)
		if err != nil {
			http.Error(w, "Agent identity rejected", http.StatusUnauthorized)
			return
		}
		defer release()
		serve(w, r.WithContext(ctx), peer)
	})
}

// streamRelayEndpoint binds interactive streams to one control connection.
func streamRelayEndpoint(store *storage.Store, serve func(http.ResponseWriter, *http.Request, string, int64)) http.Handler {
	return relayEndpoint(store, func(w http.ResponseWriter, r *http.Request, peer agentwire.Peer) {
		values := r.Header.Values(agentwire.SessionHeader)
		if len(values) != 1 || values[0] == "" {
			http.Error(w, "current control session required", http.StatusUnauthorized)
			return
		}
		ctx, release, key, err := store.StreamSession(r.Context(), peer.ID, peer.Generation, values[0])
		if err != nil {
			http.Error(w, "control session rejected", http.StatusUnauthorized)
			return
		}
		defer release()
		serve(w, r.WithContext(ctx), key, peer.Generation)
	})
}
