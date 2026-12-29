package stream

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/transport/execstream"
	"github.com/maxtanforge/moori/internal/transport/imagearchive"
	"github.com/maxtanforge/moori/internal/transport/logstream"
)

type handler struct{ store Service }

func MountLiveLogs(mux *http.ServeMux, store Service, broker *logstream.Broker, local FollowContainerLogs) {
	h := &handler{store: store}
	mux.HandleFunc("GET /api/v1/nodes/{agent}/containers/{container}/log-stream", browser.Guard(h.liveLogs(broker, local)))
}

// MountContainerTerminal serves the interactive container terminal. The
// control plane only authenticates the browser, reserves a session slot and
// bridges frames; audit events record who opened and closed the session.
func MountContainerTerminal(mux *http.ServeMux, store Service, broker *execstream.Broker, local execstream.StartTerminal) {
	h := &handler{store: store}
	mux.HandleFunc("GET /api/v1/nodes/{agent}/containers/{container}/terminal", browser.Guard(h.terminal(broker, local)))
}

func MountImageArchives(mux *http.ServeMux, store Service, relay *imagearchive.Relay) {
	h := &handler{store: store}
	handle := h.imageTransfer(relay)
	const path = "/api/v1/nodes/{agent}/image-transfers/{operation}"
	mux.HandleFunc("GET "+path, browser.Guard(handle))
	mux.HandleFunc("POST "+path, browser.Guard(handle))
}
