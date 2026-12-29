// Package human assembles the console HTTP features.
package human

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/account"
	"github.com/maxtanforge/moori/internal/control/human/compose"
	"github.com/maxtanforge/moori/internal/control/human/monitoring"
	"github.com/maxtanforge/moori/internal/control/human/node"
	"github.com/maxtanforge/moori/internal/control/human/pipeline"
	"github.com/maxtanforge/moori/internal/control/human/project"
	"github.com/maxtanforge/moori/internal/control/human/webhook"
	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/platform/execlog"
)

type ViewOptions struct {
	AgentInvitation   func(string) string
	Logs              *execlog.Store
	Health            *observability.Store
	NodeState         *observability.Store
	LocalExecution    bool
	LocalMessage      string
	RunLocalOperation node.RunLocalNodeOperation
}

// Mount wires the browser API. Each feature owns its routes and service contract.
func Mount(mux *http.ServeMux, store *storage.Store, views ViewOptions) {
	account.Mount(mux, store, views.LocalExecution, views.LocalMessage)
	project.Mount(mux, store, views.Logs, views.Health, views.LocalExecution)
	compose.Mount(mux, store)
	pipeline.Mount(mux, store)
	webhook.Mount(mux, store)
	node.Mount(mux, store, node.Options{
		Invitation: views.AgentInvitation, LocalExecution: views.LocalExecution,
		LocalMessage: views.LocalMessage, RunLocal: views.RunLocalOperation,
		Health: views.Health, State: views.NodeState,
	})
	monitoring.Mount(mux, store, views.Health, views.NodeState, views.LocalExecution)
}
