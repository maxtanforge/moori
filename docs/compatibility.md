# 构建与运行要求

本文件适用于 `moori` 和 `moori-agent`。

| 部分 | 要求 |
| --- | --- |
| Go 构建 | `go.mod` 声明 Go 1.27.5。主服务完整构建同时使用 Node.js 24 和 pnpm 12；Agent 独立构建只使用 Go |
| 主服务 | 单实例，私有且可持久化的本地 SQLite 数据目录 |
| Agent | Linux，发布脚本提供 amd64 / arm64 产物 |
| Docker | 启用 local 的主服务与远程 Agent 均须能访问各自节点的 `/var/run/docker.sock` |
| Compose | `docker compose` 插件，支持 `up --wait` 和使用到的健康检查字段；不使用独立 v1 命令 |
| 容器镜像 | 默认主服务镜像使用 Alpine 的 Docker CLI；Agent 镜像内置 `docker:28-cli` 的 CLI。两者都从 `docker:28-cli` 提取 Compose 插件 |
| 数据目录 | Agent 账本、凭证及密钥目录私有；容器密钥目录与宿主绝对路径一致 |
| Git / CI | 节点不需要 Git；外部流水线构建镜像并通过 API 或 webhook 触发部署 |
| 浏览器 | 支持当前内嵌页面所用的标准 JavaScript、Fetch 和 Cookie |

不承诺未经过实机验证的 Docker 版本下限、容量或多版本协议兼容。以目标 Linux 环境运行 [验收清单](linux-deployment-acceptance.md) 确认实际支持情况。

## 首次部署

初始化版本使用同版本的主服务和 Agent 镜像。主服务与每个远程节点各自使用独立的可持久化数据卷。主服务直接连接本机 Docker。远程 Agent 使用一次性邀请完成配对，通过主服务的 `/api/agent/v1/tunnel` 连接。自定义网关需转发这一路径并支持 WebSocket Upgrade。[部署指南](deployment.md)

使用私有镜像前，在主服务配置[共享仓库凭证](docker-management.md#registry)。本机和 Agent 通过各自的 Docker Engine 拉取镜像。需要恢复数据时，按[备份恢复](backup-recovery.md)执行。
