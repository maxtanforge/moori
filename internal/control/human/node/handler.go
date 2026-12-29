package node

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type RunLocalNodeOperation func(context.Context, nodeops.Request) (nodeops.Result, error)

func (h *handler) submitNodeOperation(w http.ResponseWriter, r *http.Request) {
	var req nodeops.Request
	if !browser.DecodeTemplate(w, r, &req) {
		return
	}
	op, finished, err := h.service.submit(r.Context(), browser.Session(r), r.PathValue("agent"), req)
	if errors.Is(err, errLocalUnavailable) {
		http.Error(w, errLocalUnavailable.Error(), http.StatusServiceUnavailable)
		return
	}
	if err != nil {
		browser.WriteNodeOperationError(w, err)
		return
	}
	status := http.StatusAccepted
	if finished {
		status = http.StatusOK
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(op)
}

func (h *handler) listNodeOperationHistory(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	if limitParam := query.Get("limit"); limitParam != "" || query.Get("after") != "" {
		limit, err := strconv.Atoi(limitParam)
		if err != nil || query.Get("id") != "" {
			browser.WriteNodeOperationError(w, storage.ErrInvalid)
			return
		}
		page, err := h.service.PageNodeOperationHistory(r.Context(), browser.Session(r), r.PathValue("agent"), query.Get("after"), limit, time.Now())
		if err != nil {
			browser.WriteNodeOperationError(w, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(page)
		return
	}
	entries, err := h.service.ListNodeOperationHistory(r.Context(), browser.Session(r), r.PathValue("agent"), r.URL.Query().Get("id"), time.Now())
	if err != nil {
		browser.WriteNodeOperationError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(entries)
}

func (h *handler) getNodeOperation(w http.ResponseWriter, r *http.Request) {
	op, err := h.service.GetNodeOperation(r.Context(), browser.Session(r), r.PathValue("agent"), r.PathValue("operation"), time.Now())
	if err != nil {
		browser.WriteNodeOperationError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(op)
}
