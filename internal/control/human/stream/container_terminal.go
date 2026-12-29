package stream

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/gorilla/websocket"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/transport/execstream"
)

func (h *handler) terminal(broker *execstream.Broker, local execstream.StartTerminal) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		agent, container := r.PathValue("agent"), r.PathValue("container")
		cols, _ := strconv.Atoi(r.URL.Query().Get("cols"))
		rows, _ := strconv.Atoi(r.URL.Query().Get("rows"))
		generation, generationErr := strconv.ParseInt(r.URL.Query().Get("generation"), 10, 64)
		params := execstream.OpenParams{Container: container, Cols: cols, Rows: rows}
		if generationErr != nil || generation <= 0 || params.Validate() != nil {
			browser.WriteError(w, storage.ErrInvalid)
			return
		}
		token := browser.Session(r)
		id, err := h.store.AuthenticateHuman(r.Context(), token)
		if err != nil {
			browser.WriteError(w, err)
			return
		}
		admin, err := h.store.HumanPlatformAdmin(r.Context(), token)
		if err != nil {
			browser.WriteError(w, err)
			return
		}
		if !admin {
			browser.WriteError(w, storage.ErrAccessDenied)
			return
		}
		if agent == storage.LocalExecutorID && local == nil {
			http.Error(w, "local container terminals are unavailable", http.StatusServiceUnavailable)
			return
		}
		if err := h.store.ValidateAgent(r.Context(), agent, generation); err != nil {
			browser.WriteError(w, err)
			return
		}
		if err := h.store.RequireNodeCapability(r.Context(), agent, generation, nodecaps.Terminal); err != nil {
			browser.WriteError(w, err)
			return
		}
		streamCtx, releaseNode, brokerKey, err := h.nodeStreamContext(r.Context(), agent, generation)
		if err != nil {
			http.Error(w, "node control connection unavailable", http.StatusServiceUnavailable)
			return
		}
		defer releaseNode()
		session, err := broker.Begin(brokerKey, generation, params)
		if err != nil {
			if errors.Is(err, execstream.ErrBusy) {
				http.Error(w, "too many active container terminals", http.StatusTooManyRequests)
				return
			}
			browser.WriteError(w, storage.ErrInvalid)
			return
		}
		defer session.Cancel()
		upgrader := websocket.Upgrader{
			HandshakeTimeout: execstream.WriteTimeout,
			CheckOrigin:      browser.AllowUpgrade,
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return // the reservation is released by the deferred Cancel
		}
		defer conn.Close()
		ctx, cancel := h.adminStreamContext(streamCtx, token)
		defer cancel()
		stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
		defer stop()
		term := execstream.NewConnection(conn)

		// The open audit records the moment the node confirmed the exec
		// session; the close audit records how long it lived. Both records
		// are written by the same watcher in order, so audit-write contention
		// can no longer drop the close record or let it precede the open one.
		// Hijacked request contexts can be canceled around session teardown,
		// so the audit writes ignore cancellation.
		started := make(chan struct{})
		connectDone := make(chan error, 1)
		begin := time.Now()
		go func() {
			select {
			case <-session.Started():
			case <-r.Context().Done():
				return // the session never started; there is nothing to audit
			}
			_ = h.store.AddPlatformAudit(context.WithoutCancel(r.Context()), "container.terminal", id, agent, "container "+container[:12])
			close(started)
			connectErr := <-connectDone
			detail := fmt.Sprintf("container %s, closed after %ds", container[:12], int(time.Since(begin).Seconds()))
			if connectErr != nil {
				detail += fmt.Sprintf(" with error %v", connectErr)
			}
			_ = h.store.AddPlatformAudit(context.WithoutCancel(r.Context()), "container.terminal.closed", id, agent, detail)
		}()
		if agent == storage.LocalExecutorID {
			err = session.ConnectLocal(ctx, term, local)
		} else {
			err = session.Connect(ctx, term)
		}
		connectDone <- err
		// The watcher may still be recording the open event; give it a
		// bounded moment before concluding the session never started. The
		// close record itself is watcher-owned and no longer depends on
		// this wait.
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			if err != nil {
				slog.Debug("container terminal did not start", "agent", agent, "err", err)
			}
		}
	}
}
