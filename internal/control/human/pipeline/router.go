package pipeline

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
)

type handler struct {
	service *Service
}

func Mount(mux *http.ServeMux, store Repository) {
	h := &handler{service: &Service{Repository: store}}
	const targets = "/api/v1/ci/targets"
	const tokens = targets + "/{target}/tokens"
	mux.HandleFunc("GET /api/v1/ci/container-target", browser.Guard(h.ciContainerTarget))
	mux.HandleFunc("GET /api/v1/nodes/{agent}/container-deployment-runs/{name}", browser.Guard(h.containerDeploymentRuns))
	mux.HandleFunc("GET "+targets, browser.Guard(h.ciTargets))
	mux.HandleFunc("PUT "+targets+"/{target}", browser.Guard(h.ciUpdateBinding))
	mux.HandleFunc("POST "+targets, browser.Guard(h.ciCreateTarget))
	mux.HandleFunc("GET /api/v1/ci/tokens", browser.Guard(h.ciTokens))
	mux.HandleFunc("GET "+tokens, browser.Guard(h.ciTokens))
	mux.HandleFunc("POST /api/v1/ci/tokens", browser.Guard(h.ciIssueToken))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}", browser.Guard(h.ciRevokeToken))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}/record", browser.Guard(h.ciDeleteToken))
	mux.HandleFunc("DELETE "+targets+"/{target}", browser.Guard(h.ciDeleteTarget))
	mux.HandleFunc("PUT /api/v1/ci/tokens/{id}/grants/{target}", browser.Guard(h.ciGrant))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}/grants/{target}", browser.Guard(h.ciGrant))
	mux.HandleFunc("PUT /api/v1/ci/tokens/{id}/node-grants/{node}", browser.Guard(h.ciNodeGrant))
	mux.HandleFunc("DELETE /api/v1/ci/tokens/{id}/node-grants/{node}", browser.Guard(h.ciNodeGrant))
	mux.HandleFunc("GET "+targets+"/{target}/runs", browser.Guard(h.ciRuns))
}
