package browser

import (
	"encoding/json"
	"net/http"
)

func WriteNodeJSON(w http.ResponseWriter, status int, body any, err error) {
	if err != nil {
		WriteNodeOperationError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
