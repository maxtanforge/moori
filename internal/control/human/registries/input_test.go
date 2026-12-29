package registries

import (
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/human/registries/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func TestTextErrorsAreAllowlisted(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		text   string
	}{
		{storage.ErrRegistryHostBound, 409, "已保存的访问凭证"},
		{storage.ErrForbidden, 401, `"code":"unauthorized"`},
		{errors.New("private"), 500, `"code":"unavailable"`},
	} {
		w := httptest.NewRecorder()
		writeRegistryError(w, fmt.Errorf("private diagnostic: %w", tc.err))
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.text) || strings.Contains(w.Body.String(), "private") {
			t.Errorf("%d %s", w.Code, w.Body)
		}
	}
}

func TestRegistryDetailsRejectCredentialFields(t *testing.T) {
	r := httptest.NewRequest("POST", "/", strings.NewReader(`{"name":"public","host":"registry.example","password":"unexpected"}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	if browser.Decode(w, r, new(model.DetailsReq)) || w.Code != 400 {
		t.Fatalf("registry details accepted credentials: %d", w.Code)
	}
}
