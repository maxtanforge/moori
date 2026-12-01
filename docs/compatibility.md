# 构建与运行要求

本文件适用于 `moori` 和 `moori-agent`。

| 部分 | 要求 |
| --- | --- |
| Go 构建 | `go.mod` 声明 Go 1.27.4；默认二进制构建不依赖 Node.js |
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

从 v0.4.1 升级到 v0.4.2 时，主服务沿用原数据卷，首次启动会保存升级前快照，并将主库从 schema 3 升级到 schema 4。已有部署绑定和授权继续有效。Agent 执行账本格式保持兼容，可沿用原卷。要在远程节点将已绑定的独立容器迁移到新镜像仓库，请先升级该节点的 Agent 到 v0.4.2。

全新部署使用同版本的主服务和 Agent，各自挂载独立的数据目录。其他受支持的旧库格式、升级前检查与快照回退步骤见部署指南。[升级与回退](deployment.md#从旧主库迁移)

使用私有镜像前，在主服务配置[共享仓库凭证](docker-management.md#registry)。本机和 Agent 通过各自的 Docker Engine 拉取镜像。

正式备份通过 `prepare-restore` 生成恢复库。升级前自动快照用于回退到旧版本，按部署指南还原到独立目录。[备份恢复](backup-recovery.md) · [升级与回退](deployment.md#从旧主库迁移)
