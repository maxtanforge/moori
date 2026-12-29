// Package httpinput defines the JSON resource limits shared by the console and CI.
package httpinput

import (
	"net/http"

	"github.com/maxtanforge/go-frame/http/request"
)

// Decode allows large Docker label and environment maps within the endpoint's
// byte budget. Keep the nesting ceiling of encoding/json.
func Decode[T any](w http.ResponseWriter, r *http.Request, limit int64) (T, error) {
	return request.DecodeJSON[T](w, r, request.DecodeOptions{
		MaxBytes: limit, MaxFields: int(limit), MaxItems: int(limit), MaxDepth: 10000,
	})
}
