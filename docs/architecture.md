# 系统架构

Moori 是 Docker 与 Docker Compose 的管理界面。每台节点通过本机 Docker Engine API 盘点和维护 Docker 资源，通过官方 Compose CLI 应用项目配置。两条路径均使用节点本机的 `/var/run/docker.sock`。跨主机管理走 Agent 主动连接，远程节点操作自己的 Docker。主服务保存节点、授权、配置和操作记录，负责部署调度。

Moori 采用单实例主服务，主服务内置本机 Docker 执行器；管理其他机器时才需要远程 Agent。本机执行与远程 Agent 均使用独立的 SQLite 执行账本，不共享数据库文件，不依赖外部数据库或消息中间件。

## 进程与边界

| 部分 | 职责 | 源码 |
| --- | --- | --- |
| `moori` | HTTP API、控制台、身份权限、发布、调度、恢复与本机执行 | `cmd/moori`、`internal/control` |
| `moori-agent` | 主动连接、持久化受理、Compose 执行、结果与诊断上报 | `cmd/moori-agent`、`internal/node` |
| 控制台 API | 按功能注册浏览器路由、校验输入并编排业务操作，详见[控制面业务模块](framework-ui-design.md#控制面业务模块) | `internal/control/human` |
| 领域模型 | 部署状态、流水线令牌与授权规则、发布编译、不可变快照和摘要 | `internal/core` |
| 连接与入口 | 节点配对、端到端 TLS、WebSocket 和能力协商 | `internal/transport/nodeidentity`、`nodetunnel`、`agentwire` |
| Docker 执行 | 资源采集、Docker Engine 操作和 Compose 调用 | `internal/node/localinv`、`internal/node/nodeops`、`internal/node/executor` |
| 通用基础设施 | SQLite、受限日志存储与周期维护 | `internal/platform` |
| CI 与 Webhook | 接收 Compose 发布及部署请求、独立容器版本更新，以及可选的 Gitea Release 事件 | `internal/control/ci`、`internal/control/integration/gitea` |

浏览器、CI 和远程 Agent 分别使用会话、CI 令牌和节点凭证认证。远程 Agent 主动建立连接，节点无需开放入站管理端口。配对、双向 TLS 和能力协商见 [Agent 通信协议](agent-protocol.md)。

本机执行器使用保留身份 `local`。主服务按节点 ID 和凭证代次保存最新 Docker 清单，持久化成功后确认接收。节点定期刷新清单，在暂时写入失败时重报。控制台分别展示连接状态、快照时间及采集错误。管理员可修改远程节点显示名，调度使用节点 ID 和代次。本机节点的显示名与 ID 均为 `local`。

## 数据归属

| 数据 | 存储位置 | 作用 |
| --- | --- | --- |
| 项目、目标、发布、部署、共享 Registry、模板、权限及操作记录 | 主服务 SQLite，默认 `moori.db` | 控制台配置、任务和审计 |
| CI 令牌哈希、目标授权、独立容器目标及请求记录 | 主服务 SQLite，默认 `moori.db` | 一枚令牌可授权多个项目和目标，按目标区分权限和幂等请求 |
| 独立容器 Webhook 绑定、凭证哈希和投递键 | 主服务 SQLite，默认 `moori.db` | 绑定到节点代次、容器名和镜像源域名，关联投递与节点操作 |
| 账号、会话哈希、密码失败计数和锁定期限、节点显示名 | 主服务 SQLite，默认 `moori.db` | 会话管理及共享节点展示信息，随主库保存 |
| 节点联系状态和最新资源快照 | 默认 `moori.db.resources` | Docker 管理读取的操作状态；不依赖监控库，重建后由节点重新上报 |
| 节点采样历史和告警 | 默认 `moori.db.metrics` | 与部署和节点管理隔离，可单独配置 |
| 部署输出 | 主服务默认 `moori.db.logs` | 有容量上限的诊断尾部 |
| 本机执行账本及输出暂存 | `moori.db.local.db`、`moori.db.local.db.logs` | 本机执行的持久化受理、防重复、结果重报与恢复 |
| 受理记录、执行阶段、待确认事件、盘点证据 | Agent SQLite，默认 `agent.db` | 防重复启动、断线重报与恢复核查 |
| Agent 输出暂存 | 默认 `agent.db.logs` | 结果上报后的诊断重试 |
| 挂载密钥文件 | 默认 `agent.db.secrets` | 保存仍可能被容器挂载的版本文件 |

数据库应放在服务私有的本地持久化目录。主服务和 Agent 容器的默认数据目录均为 `/data`，分别使用各自的数据卷。镜像通过 `MOORI_DATA_DIR` 固定默认数据库所在目录。Agent 对账本和凭证文件加进程锁；每份账本只由一个节点进程使用。容器中的密钥目录与宿主路径必须相同，因为实际挂载由宿主 Docker 完成。

## 部署链路

1. CI 构建并发布镜像，将固定镜像摘要的 Compose 或模板镜像替换信息交给主服务。以下链路适用于受管 Compose 部署。
2. 主服务编译发布内容，接收带幂等键的请求，在事务中固定 Compose 内容、目标配置、密钥版本和快照摘要。含外部资源绑定的模板，以及节点内发起的受管 Compose 维护，还将所选节点的身份与凭证代次绑定到快照。普通发布在派发时读取目标的当前节点绑定。
3. 通过权限校验的部署请求绑定执行快照并进入队列。
4. 调度在事务中重新校验权限并占用目标执行槽，向本机执行器或绑定的远程 Agent 派发。
5. 执行器校验快照并持久化受理，先在目标节点拉取镜像，再调用 Docker Compose。
6. 执行事件持久化后上报，主服务事务性处理并确认；重复事件可重放确认。诊断输出独立传输。
7. 结果不确定时保留目标锁，进入核查。断线、超时或取消请求本身都不证明 Docker 已停止。

内存通道只用于唤醒和网络传输。SQLite 保存任务、执行证据和审计；不能用内存队列代替受理或结果提交。

## 节点资源维护

| 操作 | 使用的模型 | 执行路径 |
| --- | --- | --- |
| 容器状态与日志快照、镜像、卷、网络 | 节点代次、资源标识、节点操作记录 | 主服务派发，节点使用 Docker Engine API |
| 容器实时日志 | 节点代次、完整容器 ID、临时中继票据 | 本机直接跟随 Docker 日志，远程 Agent 通过独立流中继 |
| 独立容器配置更新或重部署 | 原容器完整 ID、配置变更、替换容器 ID | 节点读取当前容器配置并创建替换容器，按结果切换或尝试恢复 |
| 独立容器 CI 或 Webhook 更新 | 节点代次、稳定容器名、镜像仓库和摘要 | 同一节点操作队列派发，节点校验容器和仓库后复用替换流程 |
| 从节点页面新建 Compose 项目 | 节点代次、项目名、单文件 YAML | 节点保存在本机数据目录，校验并启动 Compose，后续编辑使用源文件版本校验 |
| 外部 Compose 项目维护 | 节点代次、现有 Compose 项目名、规范化配置 | 节点核验 Docker 上已存在该项目后，在原项目名下调用 Compose |
| Moori 受管 Compose 项目维护 | 最近成功部署、目标、节点代次和新执行快照 | 生成新部署申请，复用发布、幂等和执行状态 |

平台管理员可使用节点资源工作区。主服务记录节点变更操作，并在派发时和同节点的部署执行互斥。节点操作结果和浏览器资源快照分别更新。快照负责查看资源，变更仍由节点对照 Docker 实际状态处理。操作异常时按结果状态核对 Docker 现场。详见[部署模型与设计](design.md#节点维护模型)。

## 控制台与构建

`cmd/moori` 和 `cmd/moori-agent` 分别构建主服务和远程执行程序。控制台源码在 `frontend/src`，Vite 将静态资源生成到 `internal/control/web/dist/bundle`。Go 将该目录嵌入主服务，同源提供页面、深链接和 API。Agent 独立构建。[控制台开发与验证](console-development.md)

外部 CI 负责构建和推送镜像，再向 Moori 提交部署。Compose 发布、独立容器发布和 Webhook 的鉴权与请求示例见 [CI 接入](integrations.md)。

## 当前边界

- 单主服务实例，不提供多主写入或跨主机部署事务。
- 节点页面支持直接粘贴单文件 Compose YAML。CI 和模板发布采用明确的受管子集，详见 [支持范围](compose-support.md)。
- 回滚恢复部署快照，不恢复卷或外部业务数据。
- 不确定执行由运维核对 Docker 现场并按流程释放锁。数据库恢复按目标放行，运行时限制见 [备份恢复](backup-recovery.md#逐目标恢复服务)。
- 节点监控在独立 SQLite 中保留有限的主机和容器采样，控制台可对照部署事件，并可按配置发送告警与恢复通知。

操作流程见 [部署指南](deployment.md)、[运维](deployment-maintenance.md) 和 [备份恢复](backup-recovery.md)。
