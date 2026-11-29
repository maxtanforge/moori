# 功能路线图

## 已交付

| 功能 | 使用说明 |
| --- | --- |
| 节点工作台、容器批量操作、实时日志和网页终端 | [Docker 资源管理](docker-management.md) |
| 外部 Compose 项目发现、源文件编辑与纳管 | [Compose 支持范围](compose-support.md) |
| 节点与容器历史指标、告警策略与通知目标 | [节点监控](observability.md) |
| 多目标 CI 发布、结果查询与回滚 | [CI 接入](integrations.md) |
| 远程 Agent 按任务使用共享仓库凭证 | [镜像仓库](docker-management.md#registry) |

## 待评估

以下方向尚未排期。

- 细化团队角色与授权，支持 OAuth 或 LDAP 登录。
- 在已有参数化部署模板的基础上提供内置模板集。
- 支持在节点上构建镜像和只读浏览主机文件。
