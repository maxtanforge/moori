// Package agenttoken defines the enrollment-secret format.
package agenttoken

import (
	"encoding/base64"
)

// Valid accepts a 32-byte token in canonical unpadded base64url.
func Valid(token string) bool {
	const encodedSize = 43
	if len(token) != encodedSize {
		return false
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
	return err == nil && len(raw) == 32
}
