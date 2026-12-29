package ci

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSubmissionInput(t *testing.T) {
	for _, tc := range []struct {
		name, contentType, body string
		status                  int
	}{
		{"missing bearer", "application/json", "null", 401},
		{"duplicate key", "application/json", "{}", 400},
		{"media type", "application/problem+json", "{}", 415},
		{"null", "application/json", "null", 400},
		{"unknown", "application/json", `{"unexpected":1}`, 400},
		{"trailing", "application/json", "{} {}", 400},
		{"repeated field", "application/json", `{"project":"x","project":"y","target":"t","release":"r"}`, 400},
		{"invalid encoding", "application/json", "{\"project\":\"\xff\"}", 400},
		{"size", "application/json", "{}" + strings.Repeat(" ", 4095), 413},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/api/v1/deployments", strings.NewReader(tc.body))
			r.Header.Set("Content-Type", tc.contentType)
			if tc.status != 401 {
				r.Header.Set("Authorization", "Bearer example")
			}
			r.Header.Set("Idempotency-Key", "request-1")
			if tc.name == "duplicate key" {
				r.Header.Add("Idempotency-Key", "request-2")
			}
			w := httptest.NewRecorder()
			Handler{}.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("status = %d, want %d, %s", w.Code, tc.status, w.Body)
			}
		})
	}
}
