package dispatch

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/gorilla/websocket"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/execstream"
)

// ExecStreamEndpoint upgrades node relay connections for the exec terminal
// broker. The inner TLS certificate identifies the node before the
// control plane bridges its frames.
func ExecStreamEndpoint(store *storage.Store, broker *execstream.Broker) http.Handler {
	return streamRelayEndpoint(store, func(w http.ResponseWriter, r *http.Request, sessionID string, generation int64) {
		upgrader := websocket.Upgrader{HandshakeTimeout: execstream.WriteTimeout}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		stop := context.AfterFunc(r.Context(), func() { _ = conn.Close() })
		defer stop()
		if err := broker.Accept(r.Context(), sessionID, generation, execstream.NewConnection(conn)); err != nil && !errors.Is(err, context.Canceled) {
			slog.Debug("Agent terminal relay ended", "err", err)
		}
	})
}
