package account

import (
	"net/http"

	"github.com/maxtanforge/go-frame/http/httperror"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
)

var writeUserError = browser.TextErrorWriter(
	httperror.Rule{Target: storage.ErrAccessDenied, Status: http.StatusForbidden, Message: "此操作需要平台管理员权限。"},
	httperror.Rule{Target: storage.ErrHumanPasswordConfirmation, Status: http.StatusForbidden, Message: storage.ErrHumanPasswordConfirmation.Message()},
	httperror.Rule{Target: storage.ErrHumanSelfReset, Status: http.StatusBadRequest, Message: storage.ErrHumanSelfReset.Message()},
	httperror.Rule{Target: storage.ErrUsernameTaken, Status: http.StatusConflict, Message: "此用户名已存在。"},
)
