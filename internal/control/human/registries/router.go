package registries

import (
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func Mount(mux *http.ServeMux, store Repository, key storage.SecretKey) {
	h := &handler{service: &Service{Repository: store, key: key}}

	mux.HandleFunc("GET /api/v1/registries", browser.Guard(h.list))
	mux.HandleFunc("POST /api/v1/registries", browser.Guard(h.create))
	mux.HandleFunc("POST /api/v1/registries/{registry}/credential", browser.Guard(h.credential))
	mux.HandleFunc("POST /api/v1/registries/{registry}/details", browser.Guard(h.details))
	mux.HandleFunc("POST /api/v1/registries/{registry}/enabled", browser.Guard(h.enabled))
	mux.HandleFunc("POST /api/v1/registries/{registry}/bindings", browser.Guard(h.bindings))
}
