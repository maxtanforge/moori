# 构建与运行要求

本文件适用于 `moori` 和 `moori-agent`。

| 部分 | 要求 |
| --- | --- |
| Go 构建 | `go.mod` 声明 Go 1.27.4。主服务完整构建同时使用 Node.js 24 和 npm；Agent 独立构建只使用 Go |
| 主服务 | 单实例，私有且可持久化的本地 SQLite 数据目录 |
| Agent | Linux，发布脚本提供 amd64 / arm64 产物 |
| Docker | 启用 local 的主服务与远程 Agent 均须能访问各自节点的 `/var/run/docker.sock` |
| Compose | `docker compose` 插件，支持 `up --wait` 和使用到的健康检查字段；不使用独立 v1 命令 |
| 容器镜像 | 默认主服务镜像使用 Alpine 的 Docker CLI；Agent 镜像内置 `docker:28-cli` 的 CLI。两者都从 `docker:28-cli` 提取 Compose 插件 |
| 数据目录 | Agent 账本、凭证及密钥目录私有；容器密钥目录与宿主绝对路径一致 |
| Git / CI | 节点不需要 Git；外部流水线构建镜像并通过 API 或 webhook 触发部署 |
| 浏览器 | 支持当前内嵌页面所用的标准 JavaScript、Fetch 和 Cookie |

不承诺未经过实机验证的 Docker 版本下限、容量或多版本协议兼容。以目标 Linux 环境运行 [验收清单](linux-deployment-acceptance.md) 确认实际支持情况。

## 更新

从 v0.4.2 升级时，沿用原卷启动主服务会自动保存快照并升级主库。已有独立容器流水线和 Webhook 的完整仓库路径转换为镜像源域名。例如 `registry.example/team/web` 转为 `registry.example`，原令牌可发布该域名下其他路径的镜像。已指定的仓库凭证仍受自身路径前缀约束。新建绑定从开始即使用域名。远程节点需同步升级 Agent 才能在编辑时改名、在自动化发布时跨仓库路径更换镜像。

使用 v0.5.0 的流水线声明在远程节点首次部署独立容器时，需要同步升级该节点的 Agent。控制台的一键切换在正式构建中关闭，生产节点沿用宿主机或原流水线升级方式。

从 v0.5.1 升级到 v0.5.2 时，先完成在途部署并备份，再沿用原数据卷启动新版主服务。主服务会在升级 SQLite 主库前自动保存快照。随后逐节点升级 Agent，保留各自的身份和账本。远程 Agent 回连并协商 `deployment.named-volumes/1` 后，再恢复该节点的应用部署。升级期间已有业务容器继续运行。对自行安装 Moori 使用的 Docker socket、宿主机采集目录和受管密钥目录，沿用部署指南中的安装挂载。[部署卷](deployment-volumes.md)

全新部署使用同版本的主服务和 Agent，各自挂载独立的数据目录。其他受支持的旧库格式、升级前检查与快照回退步骤见部署指南。[升级与回退](deployment.md#从旧主库迁移)

使用私有镜像前，在主服务配置[共享仓库凭证](docker-management.md#registry)。本机和 Agent 通过各自的 Docker Engine 拉取镜像。

正式备份通过 `prepare-restore` 生成恢复库。升级前自动快照用于回退到旧版本，按部署指南还原到独立目录。[备份恢复](backup-recovery.md) · [升级与回退](deployment.md#从旧主库迁移)
