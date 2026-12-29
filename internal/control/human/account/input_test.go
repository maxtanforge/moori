package account

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxtanforge/go-frame/http/httperror"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func TestTextErrorsAreAllowlisted(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		text   string
	}{
		{storage.ErrHumanPasswordConfirmation, 403, "管理员密码验证失败"},
		{storage.ErrHumanSelfReset, 400, "请在账号设置"},
		{&httperror.Error{Status: 400, Message: "private"}, 500, `"code":"unavailable"`},
	} {
		w := httptest.NewRecorder()
		writeUserError(w, fmt.Errorf("private diagnostic: %w", tc.err))
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.text) || strings.Contains(w.Body.String(), "private") {
			t.Errorf("%d %s", w.Code, w.Body)
		}
	}
}
