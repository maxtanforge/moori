package pipeline

import (
	"errors"
	"net/http"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func writeBindingResult(w http.ResponseWriter, item any, err error) {
	var invalid storage.CITargetInputError
	var impact *storage.BindingImpact
	var busy *storage.BindingBusyError
	switch {
	case errors.As(err, &invalid):
		browser.WriteErrorEnvelope(w, 400, "invalid", invalid.Error())
	case errors.As(err, &impact):
		browser.WriteNodeJSON(w, http.StatusConflict, map[string]any{"code": "binding_review", "message": impact.Error(), "impact": impact}, nil)
	case errors.As(err, &busy):
		browser.WriteErrorEnvelope(w, 409, "target_busy", busy.Error())
	case errors.Is(err, storage.ErrConflict):
		browser.WriteErrorEnvelope(w, 409, "conflict", "绑定已变化或所选容器已绑定其他环境，请刷新后核对。")
	case err == nil && item == nil:
		w.WriteHeader(http.StatusNoContent)
	default:
		browser.WriteNodeJSON(w, http.StatusOK, item, err)
	}
}
