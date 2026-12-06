# Moori 文档

## 首次部署

| 任务 | 入口 |
| --- | --- |
| 获取 v0.1.0 安装包和校验文件 | [GitHub 首发](https://github.com/maxtanforge/moori/releases/tag/v0.1.0) |
| 安装本机控制台并接入远程节点 | [部署指南](deployment.md) |
| 确认运行要求和版本兼容性 | [构建与运行要求](compatibility.md) |
| 备份主库并恢复服务 | [备份与恢复](backup-recovery.md) |

## 日常管理

| 任务 | 入口 |
| --- | --- |
| 维护容器、镜像、网络、卷和共享仓库 | [Docker 资源管理](docker-management.md) |
| 为部署环境配置私有卷或授权已有卷 | [部署卷](deployment-volumes.md) |
| 创建 Compose 项目，编辑或纳管外部项目 | [Compose 支持范围](compose-support.md) |
| 从 CI 发布到本机或远程节点 | [流水线令牌、部署 API 和 Webhook](integrations.md) |
| 部署已发布版本，查看执行记录，取消、回滚或处理失联任务 | [部署运维](deployment-maintenance.md) |
| 查看资源指标、告警策略和通知目标 | [节点监控](observability.md) |
| 配置账号、权限和部署密钥 | [用户与权限](access.md) · [部署密钥](secrets.md) |

## 架构与发布

- [系统架构](architecture.md)说明主服务、本机执行器和远程 Agent 的职责及数据归属。
- [部署模型](design.md)说明发布版本、目标、执行状态与恢复语义。
- [Agent 通信协议](agent-protocol.md)说明配对、能力协商与断线后的处理。
- [发布指南](release.md)和 [Linux 验收清单](linux-deployment-acceptance.md)用于构建镜像、核对现场行为和发布正式版本。
- [管理面与控制台公共层设计](framework-ui-design.md)涵盖 go-frame 能力接入、Solid 公共组件、样式 token 和浏览器验收。
- [控制台开发与验证](console-development.md)说明页面归属、本地开发、模拟数据和集成测试。
- [Agent 容器升级验收](agent-upgrade-acceptance.md)用于隔离的 Linux Docker 验收环境。生产节点升级见[部署指南](deployment.md#升级远程-agent)。
