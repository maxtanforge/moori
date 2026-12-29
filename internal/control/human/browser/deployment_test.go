package browser

import (
	"net/http/httptest"
	"testing"
)

func TestProjectOperationKey(t *testing.T) {
	for _, tc := range []struct {
		headers    []string
		body, want string
	}{
		{nil, "template", "template"},
		{[]string{"deploy"}, "", "deploy"},
		{[]string{"a"}, "b", ""},
		{[]string{"first", "second"}, "", ""},
		{nil, "", ""},
	} {
		r := httptest.NewRequest("POST", "/", nil)
		for _, key := range tc.headers {
			r.Header.Add("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		if key, ok := ProjectOperationKey(w, r, tc.body); key != tc.want || ok != (tc.want != "") || !ok && w.Code != 400 {
			t.Errorf("headers %v body %q: got %q, %v", tc.headers, tc.body, key, ok)
		}
	}
}
