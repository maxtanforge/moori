package registries

import (
	"encoding/json"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/registries/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) list(w http.ResponseWriter, r *http.Request) {
	page, err := h.service.list(r.Context(), browser.Session(r), r.URL.Query().Get("after"))
	if err != nil {
		writeRegistryError(w, err)
		return
	}
	writeRegistryJSON(w, http.StatusOK, page)
}

func (h *handler) create(w http.ResponseWriter, r *http.Request) {
	var input model.CreateReq
	if !browser.Decode(w, r, &input) {
		return
	}
	item, err := h.service.create(r.Context(), browser.Session(r), input)
	if err != nil {
		writeRegistryError(w, err)
		return
	}
	writeRegistryJSON(w, http.StatusCreated, item)
}

func (h *handler) credential(w http.ResponseWriter, r *http.Request) {
	var input model.CredentialReq
	if !browser.Decode(w, r, &input) {
		return
	}
	err := h.service.rotate(r.Context(), browser.Session(r), r.PathValue("registry"), input)
	finishRegistryMutation(w, err)
}

func (h *handler) details(w http.ResponseWriter, r *http.Request) {
	var input model.DetailsReq
	if !browser.Decode(w, r, &input) {
		return
	}
	err := h.service.UpdateHumanRegistry(r.Context(), browser.Session(r), r.PathValue("registry"), storage.RegistryInput{Name: input.Name, Host: input.Host, RepositoryPrefix: input.RepositoryPrefix})
	finishRegistryMutation(w, err)
}

func (h *handler) enabled(w http.ResponseWriter, r *http.Request) {
	var input model.EnabledReq
	if !browser.Decode(w, r, &input) {
		return
	}
	if input.Enabled == nil {
		writeRegistryError(w, storage.ErrInvalid)
		return
	}
	err := h.service.SetHumanRegistryEnabled(r.Context(), browser.Session(r), r.PathValue("registry"), *input.Enabled)
	finishRegistryMutation(w, err)
}

func (h *handler) bindings(w http.ResponseWriter, r *http.Request) {
	var input model.BindingReq
	if !browser.Decode(w, r, &input) {
		return
	}
	if input.Enabled == nil {
		writeRegistryError(w, storage.ErrInvalid)
		return
	}
	err := h.service.SetHumanRegistryBinding(r.Context(), browser.Session(r), r.PathValue("registry"), input.RegistryBinding, *input.Enabled)
	finishRegistryMutation(w, err)
}

func writeRegistryJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func finishRegistryMutation(w http.ResponseWriter, err error) {
	if err != nil {
		writeRegistryError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type handler struct {
	service *Service
}
