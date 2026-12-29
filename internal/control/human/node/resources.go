package node

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/node/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func (h *handler) agentResources(w http.ResponseWriter, r *http.Request) {
	token := browser.Session(r)
	admin, err := h.service.HumanPlatformAdmin(r.Context(), token)
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	if !admin {
		http.Error(w, "node resources are limited to platform administrators", http.StatusForbidden)
		return
	}
	id := r.PathValue("agent")
	if id == "" || len(id) > 128 {
		browser.WriteError(w, storage.ErrInvalid)
		return
	}
	view, inventory, err := h.service.resources(r.Context(), id, time.Now())
	if err != nil {
		browser.WriteError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	tag := resourceETag(view, inventory)
	w.Header().Set("ETag", tag)
	if view.LastContact != nil {
		w.Header().Set("X-Moori-Last-Contact", view.LastContact.UTC().Format(time.RFC3339Nano))
	}
	for _, line := range r.Header.Values("If-None-Match") {
		for candidate := range strings.SplitSeq(line, ",") {
			candidate = strings.TrimSpace(candidate)
			if candidate == "*" || strings.TrimPrefix(candidate, "W/") == strings.TrimPrefix(tag, "W/") {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(view)
}

// The weak validator covers the inventory bytes and all visible state except
// the heartbeat timestamp, which travels in the headers on revalidation.
func resourceETag(view model.ResourcesVO, inventory json.RawMessage) string {
	view.Overview = nil
	view.LastContact = nil
	hash := sha256.New()
	_ = json.NewEncoder(hash).Encode(view)
	_, _ = hash.Write(inventory)
	return `W/"` + hex.EncodeToString(hash.Sum(nil)) + `"`
}
