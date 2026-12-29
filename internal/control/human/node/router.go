package node

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/observability"
)

type handler struct {
	service *Service
}

func Mount(mux *http.ServeMux, store Repository, opts Options) {
	h := &handler{service: &Service{
		Repository: store, agentInvitation: opts.Invitation, health: opts.Health, nodeState: opts.State,
		localExecution: opts.LocalExecution, localMessage: opts.LocalMessage, runLocalOperation: opts.RunLocal,
	}}
	mux.HandleFunc("DELETE /api/v1/agents/{agent}", browser.Guard(h.deleteAgent))
	mux.HandleFunc("GET /api/v1/agents", browser.Guard(h.agents))
	mux.HandleFunc("POST /api/v1/agents", browser.Guard(h.createAgentToken))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/resources", browser.Guard(h.agentResources))
	mux.HandleFunc("POST /api/v1/nodes/{agent}/display-name", browser.Guard(h.setNodeDisplayName))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/volumes/{volume}/grants", browser.Guard(h.listVolumeGrants))
	mux.HandleFunc("PUT /api/v1/nodes/{agent}/volumes/{volume}/grants", browser.Guard(h.setVolumeGrant))
	mux.HandleFunc("DELETE /api/v1/nodes/{agent}/volumes/{volume}/grants", browser.Guard(h.setVolumeGrant))
	mux.HandleFunc("POST /api/v1/nodes/{agent}/operations", browser.Guard(h.submitNodeOperation))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/operations", browser.Guard(h.listNodeOperationHistory))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/operations/{operation}", browser.Guard(h.getNodeOperation))
}

type Options struct {
	Invitation     func(string) string
	Health         *observability.Store
	State          *observability.Store
	LocalExecution bool
	LocalMessage   string
	RunLocal       RunLocalNodeOperation
}
