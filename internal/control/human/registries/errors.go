package registries

import (
	"net/http"

	"github.com/maxtanforge/go-frame/http/httperror"

	"github.com/maxtanforge/moori/internal/control/human/browser"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/registry"
)

var writeRegistryError = browser.TextErrorWriter(
	httperror.Rule{Target: storage.ErrSecretKey, Status: http.StatusServiceUnavailable, Message: "镜像仓库凭证无法保存：请恢复与数据库配套的原加密密钥并重启主服务。密钥存放在自定义位置时可配置 MOORI_SECRET_KEY_FILE。"},
	httperror.Rule{Target: registry.ErrDenied, Status: http.StatusConflict, Message: "registry scope is unavailable"},
	httperror.Rule{Target: storage.ErrRegistryHostBound, Status: http.StatusConflict, Message: "已保存的访问凭证与原地址加密绑定，不能修改地址；如需更换地址请新建仓库并重新授权。"},
	httperror.Rule{Target: storage.ErrConflict, Status: http.StatusConflict, Message: "与已有仓库配置冲突：名称重复，或同一节点的仓库地址范围重叠。"},
	httperror.Rule{Target: storage.ErrInvalid, Status: http.StatusBadRequest, Message: "仓库信息格式无效：请检查名称、地址与路径前缀（例如 registry.example.com/namespace）。"},
)
