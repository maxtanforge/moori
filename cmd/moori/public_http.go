package main

import (
	"log/slog"
	"net/http"

	"github.com/maxtanforge/go-frame/http/router"
	"github.com/maxtanforge/go-frame/telemetry/trace"

	"github.com/maxtanforge/moori/internal/control/ci"
)

// CI uses short JSON requests. The other routes include upgrades and streaming
// responses whose deadlines and access checks are owned by their protocols.
func publicHTTP(console http.Handler, deployments ci.Handler) http.Handler {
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

	entry := http.NewServeMux()
	entry.Handle(path, api)
	entry.Handle(path+"/", api)
	entry.Handle("/api/v1/releases", api)
	entry.Handle("/", trace.Middleware()(console))
	return entry
}
