package ci

import (
	"errors"
	"mime"
	"net/http"
	"strings"

	"github.com/maxtanforge/go-frame/http/httperror"

	"github.com/maxtanforge/moori/internal/control/httpinput"
)

func idempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	keys := r.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !validID(keys[0], 128) {
		http.Error(w, "valid Idempotency-Key required", http.StatusBadRequest)
		return "", false
	}
	return keys[0], true
}

// CI accepts application/json only and exposes fixed text errors to scripts.
func decodeCI[T any](w http.ResponseWriter, r *http.Request, limit int64, dst *T) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		http.Error(w, "Content-Type must be application/json", http.StatusUnsupportedMediaType)
		return false
	}
	input, err := httpinput.Decode[T](w, r, limit)
	if err != nil {
		var public *httperror.Error
		if errors.As(err, &public) && public.Status == http.StatusRequestEntityTooLarge {
			http.Error(w, "deployment request is too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "expected one deployment JSON object", http.StatusBadRequest)
		}
		return false
	}
	*dst = input
	return true
}

func validID(s string, maxLen int) bool {
	if len(s) == 0 || len(s) > maxLen {
		return false
	}
	for _, ch := range s {
		switch {
		case ch >= 'a' && ch <= 'z', ch >= 'A' && ch <= 'Z', ch >= '0' && ch <= '9', ch == '-', ch == '_', ch == '.', ch == ':':
		default:
			return false
		}
	}
	return true
}

func bearer(r *http.Request) (string, bool) {
	headers := r.Header.Values("Authorization")
	if len(headers) != 1 {
		return "", false
	}
	kind, token, ok := strings.Cut(headers[0], " ")
	return token, ok && strings.EqualFold(kind, "Bearer") && token != ""
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", "Bearer")
	http.Error(w, "deployment credential is not authorized", http.StatusUnauthorized)
}
