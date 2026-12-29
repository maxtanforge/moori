package project

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/control/human/project/model"
)

func TestReleaseByteLimit(t *testing.T) {
	for _, size := range []int{128, 129} {
		body := fmt.Sprintf(`{"target":"test","release":"%s"}`, strings.Repeat("中", 42)+strings.Repeat("x", size-126))
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		var in model.DeployReleaseReq
		if ok := decodeDeployRelease(w, r, &in); ok != (size == 128) || !ok && w.Code != 400 {
			t.Errorf("%d bytes: %v %d", size, ok, w.Code)
		}
	}
}
