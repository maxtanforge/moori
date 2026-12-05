package main

import (
	"context"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/execstream"
	"github.com/maxtanforge/moori/internal/transport/imagearchive"
	"github.com/maxtanforge/moori/internal/transport/logstream"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
	"github.com/maxtanforge/moori/internal/transport/nodetunnel"
)

func mountAgentTransport(ctx context.Context, public *http.ServeMux, store *storage.Store, authority *nodeidentity.Authority, key storage.SecretKey, archives *imagearchive.Relay, terminals *execstream.Broker, logs *logstream.Broker, opts dispatch.EndpointOptions) {
	services := http.NewServeMux()
	services.Handle("GET /agent/v1/connect", dispatch.Endpoint(ctx, store, opts))
	services.Handle("POST /agent/v1/executions/{execution}/secrets", dispatch.CredentialSecretEndpoint(store, key))
	services.Handle("POST /agent/v1/executions/{execution}/registry", dispatch.CredentialRegistryEndpoint(store, key))
	services.Handle("POST /agent/v1/operations/{operation}/registry", dispatch.CredentialRegistryOperationEndpoint(store, key))
	archive := dispatch.ImageArchiveEndpoint(store, archives)
	services.Handle("GET /agent/v1/operations/{operation}/image-archive", archive)
	services.Handle("POST /agent/v1/operations/{operation}/image-archive", archive)
	services.Handle("GET /agent/v1/exec-stream", dispatch.ExecStreamEndpoint(store, terminals))
	live := dispatch.LiveLogEndpoint(store, logs)
	services.Handle("GET /agent/v1/log-stream/next", live)
	services.Handle("POST /agent/v1/log-stream/{ticket}", live)

	inner := http.NewServeMux()
	inner.Handle("POST "+nodeidentity.EnrollPath, authority.Enroll(store, storage.ErrForbidden))
	inner.Handle("/agent/", dispatch.RequirePairedNode(store, services))
	tunnel := nodetunnel.Handler(ctx, authority.TLSConfig(), inner)
	public.Handle("GET "+nodetunnel.Path, tunnel)
	public.Handle("GET "+nodetunnel.LegacyPath, tunnel)
	public.Handle("GET /agent/", http.NotFoundHandler())
	public.Handle("GET "+nodeidentity.EnrollPath, http.NotFoundHandler())
}
