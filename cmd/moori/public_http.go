package main

import (
	"net/http"

	"github.com/maxtanforge/go-frame/telemetry/trace"

	"github.com/maxtanforge/moori/internal/control/ci"
)

func publicHTTP(console http.Handler, deployments ci.Handler) http.Handler {
	entry := http.NewServeMux()
	deployments.MountDeployments(entry)
	entry.Handle("/", trace.Middleware()(console))
	return entry
}
