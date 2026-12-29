package browser

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func ProjectOperationKey(w http.ResponseWriter, r *http.Request, bodyKey string) (string, bool) {
	keys := r.Header.Values("Idempotency-Key")
	key := r.Header.Get("Idempotency-Key")
	if key == "" {
		key = bodyKey
	}
	if len(keys) > 1 || key == "" || len(key) > 128 || strings.TrimSpace(key) != key || bodyKey != "" && bodyKey != key {
		WriteError(w, storage.ErrInvalid)
		return "", false
	}
	return key, true
}

func AcceptedDeployment(w http.ResponseWriter, id string, err error) {
	if err != nil {
		WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(struct {
		ID string `json:"id"`
	}{id})
}

func DeploymentRunLimit(value string) (int, error) {
	if value == "" {
		return 20, nil
	}
	limit, err := strconv.Atoi(value)
	if err != nil || limit < 1 || limit > 50 {
		return 0, storage.ErrInvalid
	}
	return limit, nil
}
