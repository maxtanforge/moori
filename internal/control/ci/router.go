package ci

import (
	"log/slog"
	"net/http"

	"github.com/maxtanforge/go-frame/http/router"
)

// MountDeployments routes the short CI calls through the frame middleware.
// Streaming and browser endpoints keep their own timeout and session rules.
func (deployments Handler) MountDeployments(entry *http.ServeMux) {
	api := router.New(slog.Default(), router.Options{
		DisableHealthMount: true,
		RedactPath:         func(*http.Request) bool { return true },
	})
	const path = "/api/v1/deployments"
	api.Post(path, deployments.ServeHTTP)
	api.Get(path+"/{id}", deployments.ServeHTTP)
	api.Head(path+"/{id}", deployments.ServeHTTP)
	api.Post(path+"/{id}/cancel", deployments.ServeHTTP)
	api.Post(path+"/{id}/rollback", deployments.Rollback)
	api.Get(path+"/{id}/logs", deployments.Output)
	api.Head(path+"/{id}/logs", deployments.Output)
	api.Post("/api/v1/releases", deployments.Publish)

	entry.Handle(path, api)
	entry.Handle(path+"/", api)
	entry.Handle("/api/v1/releases", api)
}

func (h Handler) MountReleaseLookup(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/projects/{project}/targets/{target}/releases/{release}", h.ReadRelease)
}

func MountContainerDeployments(mux *http.ServeMux, store ContainerService) {
	mux.HandleFunc("POST /api/v1/ci/declarations", declarations(store))
	const path = "/api/v1/container-deployments"
	handle := containerDeployments(store)
	mux.HandleFunc("POST "+path, handle)
	mux.HandleFunc("GET "+path+"/{id}", handle)
	mux.HandleFunc("POST "+path+"/{id}/cancel", handle)
}

func MountContainerWebhooks(mux *http.ServeMux, store WebhookService) {
	const path = "/api/v1/webhooks/containers/{hook}"
	handle := containerWebhooks(store)
	mux.HandleFunc("POST "+path, handle)
	mux.HandleFunc("GET "+path+"/{operation}", handle)
}
