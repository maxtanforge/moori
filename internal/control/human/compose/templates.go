package compose

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/compose/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) listComposeTemplates(w http.ResponseWriter, r *http.Request) {
	items, err := h.service.ListConsoleTemplates(r.Context(), browser.Session(r))
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(model.TemplatesVO{Items: items})
}

func (h *handler) saveComposeTemplate(w http.ResponseWriter, r *http.Request) {
	var input model.SaveTemplateReq
	if !browser.DecodeTemplate(w, r, &input) {
		return
	}
	item, err := h.service.SaveConsoleTemplate(r.Context(), browser.Session(r), r.PathValue("template"), storage.ConsoleTemplateInput(input))
	if err != nil {
		writeTemplateError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(item)
}

func readTemplateRender(w http.ResponseWriter, r *http.Request) (model.RenderReq, int64, bool) {
	var input model.RenderReq
	if !browser.DecodeTemplate(w, r, &input) {
		return input, 0, false
	}
	version, err := strconv.ParseInt(r.PathValue("version"), 10, 64)
	if err != nil || version <= 0 {
		browser.WriteError(w, storage.ErrInvalid)
		return input, 0, false
	}
	return input, version, true
}

func (h *handler) previewComposeTemplate(w http.ResponseWriter, r *http.Request) {
	input, version, ok := readTemplateRender(w, r)
	if !ok {
		return
	}
	result, err := h.service.PreviewConsoleTemplate(r.Context(), browser.Session(r), r.PathValue("template"), version,
		input.Project, input.Target, input.Node, input.TemplateOverrides)
	if err != nil {
		writeTemplateError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}

func (h *handler) deployComposeTemplate(w http.ResponseWriter, r *http.Request) {
	input, version, ok := readTemplateRender(w, r)
	if !ok {
		return
	}
	key, ok := browser.ProjectOperationKey(w, r, input.Key)
	if !ok {
		return
	}
	id, err := h.service.AdmitConsoleTemplate(r.Context(), browser.Session(r), r.PathValue("template"), version, storage.Admission{
		ID: "dep-" + rand.Text(), Project: input.Project, Target: input.Target, Key: key,
		ExternalNode: input.Node, ExpectedSnapshotDigest: input.SnapshotDigest,
	}, input.TemplateOverrides)
	if err != nil {
		writeTemplateError(w, err)
		return
	}
	browser.AcceptedDeployment(w, id, nil)
}

func writeTemplateError(w http.ResponseWriter, err error) {
	if errors.Is(err, storage.ErrInvalid) {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	browser.WriteError(w, err)
}
