# Moori 框架与控制台设计

Moori 将控制台、公开 API 和 Agent 隧道部署在同一个 Go 主服务中。浏览器从根路径进入。一个 Docker 节点可以由主服务直接管理，其他机器通过 Agent 主动连接。主服务与 Agent 都从同一提交生成版本信息。

## 目录与职责

| 目录 | 职责 |
| --- | --- |
| `cmd/moori`、`cmd/moori-agent` | 装配依赖、配置监听与启动顺序、管理资源生命周期。通过 `moori version` 和 `moori-agent version` 读取构建元数据 |
| `internal/control` | 浏览器与 CI 接口、会话和授权、持久化调度、SQLite 事务。其 `web` 包负责路由入口和嵌入产物 |
| `internal/node`、`internal/transport`、`internal/core` | Docker 与 Compose 执行、日志与终端协议、Agent 身份和业务模型。执行器通过任务和回执向控制面报告结果 |
| `frontend/src/app` | 会话、Solid Router 路由表、离开编辑器的确认 |
| `frontend/src/layout` | 控制台外壳、页眉、主导航、设置导航、移动菜单与内容插槽 |
| `frontend/src/pages` | 按业务域组织路由页面及其专用组件、状态和样式。例如容器列表、详情和编辑器均由 `pages/nodes/inventory` 维护 |
| `frontend/src/shared` | 跨业务域复用的组件与模型，按业务命名。例如平台审计页与项目权限页共用 `shared/audit/AuditTable` |
| `frontend/src/api` | 同源请求、分页和错误映射 |
| `frontend/src/ui` | 颜色、尺寸、间距、焦点与表面样式。公共组件包括 PageHeader、TableRegion、Notice 和 Modal |
| `frontend/src/i18n` | 语言偏好、日期格式、词条类型、插值与操作反馈。翻译资源集中在 `locales/json/` |

## 控制面业务模块

控制台以功能为单位组织代码。`internal/control/human/router.go` 组装账号 `account`、项目 `project`、节点 `node`、流水线 `pipeline`、Compose `compose`、监控 `monitoring` 和容器通知 `webhook`。主服务按依赖单独挂载镜像仓库 `registries` 以及终端、日志与归档 `stream`。`browser` 只承载跨功能的会话、同源检查、表单解码和响应处理。

| 文件或目录 | 职责 |
| --- | --- |
| `router.go` | 挂载方法、路径与访问保护，注入本模块用到的服务 |
| `handler.go` 或按用途命名的处理文件 | 读取路径、请求体和可信身份，调用服务，选择 HTTP 状态并输出结果 |
| `model/dto.go`、`model/vo.go` | 分别声明可写入的字段与公开响应。创建部署环境只接受绑定信息，更新时用原始快照检查并发变更 |
| `service.go` | 定义调用方所需的接口。节点操作、项目部署和监控汇总在这里编排。简单读写由控制库存储实现直接满足接口 |
| `internal/core/pipeline` | 管理签发命令、令牌有效期和授权去重等跨入口规则，不依赖 HTTP 或 SQLite |
| `internal/control/storage` | 在数据库事务内核验权限、目标实例和节点代次，提交业务修改及审计记录 |

例如管理员签发流水线令牌时，`pipeline/model.IssueTokenReq` 校验浏览器提交的字段，并用 `Command()` 生成 `internal/core/pipeline.IssueCommand`。会话由处理器单独传给服务。存储层在开始事务前校验命令，在事务中核对实时授权范围，提交成功后才返回一次性令牌。

外部流水线调用由 `internal/control/ci` 负责，按部署、容器和 Webhook 划分服务接口。控制台和 CI 共享 `internal/control/httpinput` 的 JSON 限制，各自维护凭证、错误格式和响应字段。流式端点在 `stream/router.go` 注册，连接期间持续检查管理员权限。列表使用各业务接口定义的游标。

新增功能可参考 go-frame 的[业务建模建议](https://github.com/maxtanforge/go-frame/blob/v0.5.2/docs/modeling.md)。模块内部的转换和字段校验放在对应包内测试。跨模块的权限、路由和事务回归由 `internal/control/human` 的集成测试覆盖。

## 部署与路由

| 地址 | 用途 |
| --- | --- |
| `/`、`/nodes`、`/projects`、`/pipelines` 等 | Go 为已注册的根级深链接提供 Solid 入口，浏览器刷新时保留当前资源 |
| `/api/v1/` | 浏览器、流水线及 Webhook API。未知路径保留 HTTP 错误语义 |
| `/api/agent/v1/tunnel` | 公开的 Agent WebSocket 入口，隧道内使用节点证书认证 |
| `/api/livez`、`/api/readyz`、`/api/healthz` | 进程存活、数据库就绪、容器的简明 HTTP 探针 |
| `/console-assets/assets/`、`/moori-declare.sh` | 嵌入的前端资源与流水线脚本 |

开发时 Vite 将 API 和 WebSocket 代理到 Go。生产由 Go 直接提供前端，无需独立的 Node.js 进程。Traefik 或 Nginx 将整个域名转发到主服务，保留 Host、外部协议和 WebSocket Upgrade。[部署说明](deployment.md)

## go-frame 的接入决策

模块依赖固定为 `github.com/maxtanforge/go-frame v0.5.2`。本表区分正在运行的调用方和需要额外部署条件的包。[框架能力目录](https://github.com/maxtanforge/go-frame/blob/v0.5.2/docs/packages.md)

| 能力 | Moori 中的落点与边界 |
| --- | --- |
| `app`、`app/command`、`http/server` | 主服务在绑定端口后启动本机执行器，App Group 监督两者。退出先撤就绪并取消任务，再排空 HTTP 和关闭数据库。两个可执行文件共用版本命令 |
| `http/router`、HTTP 中间件、`telemetry/trace` | CI 部署提交、查询、取消、回滚、输出和版本发布采用框架路由。访问日志使用路由模板。浏览器会话、静态资源、WebSocket 和归档共用请求关联 ID，各协议自行控制流式写入和超时 |
| `health`、`http/health` | 存活与就绪分开。就绪检查带独立超时，核验控制数据库。远程 Agent 离线时仍可管理其他节点 |
| `http/request`、`validation/tags` | 控制台、CI 和容器 Webhook 共用 `internal/control/httpinput` 解码单个 JSON 对象。登录、部署和 Compose 分别设置字节上限。部署标识按字节校验，签发令牌和修改授权共用节点与环境授权字段规则 |
| `bizerror`、`http/httperror` | 用户管理和仓库操作按错误身份匹配公开文案。同一 HTTP 状态可以对应不同业务错误。未列出的内部原因不会拼接进响应。控制台保留字符串错误码，CI 保留脚本可读的文本错误 |
| `collection` | 流水线授权按输入顺序转换，在写入前检查重复目标和节点。仓库列表按当前页批量读取绑定。令牌明文只在签发事务提交后返回 |
| `config`、`concurrency`、`schedule` | 告警策略使用类型化配置并保留空环境变量的默认行为。密码计算容量已满时立即返回 429。控制库和执行器账本在启动时清理一次，之后定时运行，停机时等待在途清理结束 |
| `database.Executor` | Compose 维护和模板查询可在原 SQLite 事务或连接上执行。主库、指标库和 Agent 账本各自负责连接设置、数据库身份、恢复及关闭 |
| 认证、审计、分页和出站 HTTP | 浏览器、CI 和 Agent 的凭证分别绑定会话、授权实例和证书代次。数据库事务负责鉴权与审计的一致性。列表沿用游标，Webhook 维持目标地址校验，Agent 使用隧道内的 TLS 身份。这些契约决定可采用的框架适配器 |
| 可选基础设施 | 增加共享缓存、分布式租约、OTLP 后端、外部 SQL 数据库或 Ent 模型时，再接入对应适配器。当前单机部署的依赖为 SQLite 和需要管理的 Docker 引擎 |

## 控制台与多语言

SolidJS、Solid Router 和 Vite 的依赖版本由前端清单和锁文件管理。Go 嵌入 Vite 产物，监控图表、终端和英文词典按需加载。[依赖清单](../frontend/package.json) · [开发与验证](console-development.md)

- **站内导航。** Solid Router 负责页面匹配、查询参数及浏览器前进和后退。编辑器通过离开守卫保护草稿和一次性凭证。刷新和关闭标签页仍使用浏览器原生确认。Go 为已注册的深链接提供页面入口。
- **语言选择。** 登录、首次初始化和已登录页面均可切换简体中文和英文。优先使用已保存的选择，再匹配浏览器语言，默认回退简体中文。切换成功后同步页面语言、标题和格式器，保留 URL 和表单草稿。词典加载失败时保留当前语言并提示重试。
- **翻译维护。** 每种语言使用一份 JSON。修改文案时编辑 `frontend/src/i18n/locales/json/`，新增词条后运行 `pnpm -C frontend run generate:i18n`。页面通过 `iMap` 引用生成的类型化键，插值通过 `formatMessage` 传入。构建会校验各语言的词条、占位参数和生成文件。增加语言时注册词典加载器和显示名。外部进程输出、资源名、用户填写的文本和原始故障诊断保留来源语言。
- **样式与操作。** CSS 层次为 tokens、foundation、components、features。新颜色和尺寸放入 `ui/tokens.css`。菜单、标题、可横向滚动的具名表格区、键盘焦点和错误提示有明确归属。Modal 与 ModalActions 统一对话框尺寸、键盘焦点、关闭和底部操作。确认框分开显示操作标题、目标和影响，再由页面检查资源占用并提交。
- **操作闭环。** 用户填写并提交、查看任务受理或可读错误，再从资源列表读回变更。CI 授权保存后核对同一会话是否能查到授权并提交部署。容器、镜像及 Compose 的长操作由服务端保存进度，前端按任务号查询。浏览器页面区分业务权限不足与会话失效。

## UI 布局与验收基准

| 场景 | 页面结构与操作 |
| --- | --- |
| 登录与初始化 | 深蓝渐变背景上放置单列表单，卡片最大宽度 430px。品牌与语言切换在页头，登录后的账户设置使用工作区内表单 |
| 桌面工作区 | 216px 深色侧栏与品牌区对齐，58px 顶栏显示当前位置、语言、账号与退出。内容使用剩余宽度。项目部署、运行环境、系统设置是一级入口 |
| 运行环境 | 目录展示节点、进行中部署与活跃告警。连接状态可筛选，节点行显示身份、最近联系和已采集的内存用量。进入节点后从侧栏切换节点和资源，详情页保留节点版本及操作反馈 |
| 系统设置 | 共享资源、部署自动化、平台管理在工作区内分组。路由决定当前项，直接打开设置深链接与在菜单中进入具有相同布局 |
| 窄屏 | 一级菜单由按钮展开，选择目标后收起。设置分区显示当前项，展开后按组选择，跳转后收起。宽表格在具名区域内横向滚动 |
| 公共视觉 | 标题使用工作区图标，卡片采用统一边框与阴影，表格使用浅底表头和等宽数字。键盘焦点、状态文字及触摸热区随组件提供 |

### 列表、详情和任务状态

| 页面族 | 页面结构与交互 |
| --- | --- |
| 公共列表 | 表格表头、边框和分页使用公共样式。工具栏从搜索开始，主要操作放在另一端。长文本限制宽度，数值、状态和操作保持紧凑，分页控件统一右对齐 |
| 容器详情 | 同一状态徽标表示运行和健康情况，容器停止时显示停止状态。详情将查看与诊断、运行控制、配置与部署、流水线与 Webhook 分组，使用概要、运行配置、环境与标签切换明细 |
| 镜像与共享资源 | 镜像摘要最多显示两行，悬浮可查看完整文本，详情保留完整摘要。镜像仓库与 Compose 模板使用一致的搜索、表格和分页布局 |
| 项目部署 | 「部署」显示可用目标、发布版本和最近部署，提交前确认目标和版本。项目管理员从独立标签进入「项目成员」及「项目审计」 |
| 窄屏反馈 | 空结果、加载失败和等待分别呈现。长链接在内容区域内换行，工具栏按视口换行，宽表格在本区域滚动。对话框内保留完整的操作按钮 |

## 验收

| 验证 | 执行方式与覆盖 |
| --- | --- |
| 依赖、词典、类型和生产 bundle | `make frontend` 从锁文件安装依赖，执行词条与占位符校验、TypeScript 检查、Vite 构建 |
| API、升级与恢复 | `go test ./...`、`go vet ./...`。真实监听端口覆盖公开探针、CI 路由、关联 ID 和 Agent 隧道。存储用例覆盖恢复后授权、事务和任务调度 |
| Chrome | 设置 `MOORI_BROWSER_BIN` 和 `MOORI_BROWSER_REQUIRE_SOLID=1` 后运行 `make test-browser`。覆盖直连 HTTP 和改写 Host 的 HTTPS 反代、登录、流水线授权、节点资源、日志、终端和 Webhook。双语用例检查表单草稿、刷新后的语言、390px 宽度和撤销令牌弹窗 |
| Linux 二进制 | `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./cmd/...`，另以 `GOARCH=arm64` 构建。先完成前端构建以嵌入控制台 |
| 双节点实机 | 推送 dev 后的 `docker-smoke` 作业构建两个临时镜像，在 Linux Docker 和独立的远端 Docker 引擎之间验证部署、外部卷缺失时报错、Agent 重连、修复后重试和两端镜像摘要。可用 `bash scripts/smoke-multinode.sh moori:smoke moori-agent:smoke` 在隔离环境复现。作业状态与日志记录具体提交的实机结果 |
