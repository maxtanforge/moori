# Agent 容器升级验收

默认发布构建关闭独立 Docker 与 Compose 的远程升级。Linux 现场验收镜像使用 `docker build -f deploy/Dockerfile.agent --build-arg AGENT_BUILD_TAGS=moori_upgrade_acceptance ...` 构建。源版本与候选版本各使用独立版本号并推送到同一个仓库，记录各自的仓库摘要。验收需使用单独的节点、数据盘和主服务。

独立容器使用官方入口、默认账本路径、已配对的命名卷挂到 `/data`，另一个本地命名卷挂到 `/moori-upgrade`。保留 Docker socket 和只读 `/proc:/host/proc`。从仓库摘要启动旧版。Agent 读取内核挂载记录并核对 Docker 进程的挂载命名空间，再通过已认证会话报告完整实例 ID。

Moori 管理版本的 Compose 验收项目使用宿主机私有目录 `/opt/moori-agent`。将 `deploy/compose.agent.example.yml` 与 `deploy/compose.agent.managed.yml` 复制到此目录。创建权限 0600 的 `.env` 保存原连接设置，并创建权限 0600 的专用 `moori-version.json`，将下列镜像值替换为实际源仓库摘要。

```json
{"services":{"moori-agent":{"image":"registry.example.org/moori-agent@sha256:<64 位源摘要>"}}}
```

```sh
cd /opt/moori-agent
docker compose --project-directory /opt/moori-agent -p moori-agent \
  --env-file /opt/moori-agent/.env \
  -f /opt/moori-agent/compose.agent.example.yml \
  -f /opt/moori-agent/compose.agent.managed.yml \
  -f /opt/moori-agent/moori-version.json up -d
```

保留原项目名、工作目录和参数顺序。由 Git 维护的项目沿原流水线更新。实机测试逐项执行[Agent 容器远程升级](design.md#agent-容器远程升级)中的发布验收矩阵，记录源与目标摘要、节点代次、终端回执、数据恢复校验及每个中断点。只有通过对应安装方式的实机矩阵后，才可在发布版本中启用其能力。

## 可重复的独立容器中断测试

在隔离的 Linux Docker 测试机预拉上述两个验收镜像，给测试运行器挂载 Docker socket，以及一个全新空的命名卷到 /moori-upgrade，保持该挂载仅用于测试日志。运行器应含仓库源码、Go 和 Docker CLI。下面的测试创建独立数据卷和写入进程。候选启动后，测试写入不兼容的数据并让候选退出，检查原数据与 WAL，从磁盘重读最终决定，再重启助手以核对回执重放。

```sh
export MOORI_TEST_SOURCE='registry.example.org/moori-agent@sha256:<源摘要>'
export MOORI_TEST_TARGET='registry.example.org/moori-agent@sha256:<目标摘要>'
export MOORI_TEST_JOURNAL='<挂入测试运行器的独立空日志卷名>'
export MOORI_TEST_INTERRUPTS='after-stop-source before-restore-data'
go test -tags moori_upgrade_acceptance -run '^TestDockerSupervisor$' -v ./internal/node/selfupgrade
```

每轮使用新的日志卷。设置 `MOORI_TEST_DECISION=commit` 运行提交分支；默认运行回退分支。每轮设置一个 `before-<步骤>` 或 `after-<步骤>` 标记，验收构建会在相应边界终止升级进程，Docker 按重启策略重新启动助手。测试检查标记已经消费。独立容器的共同步骤为 `pull`、`disable-restart`、`stop-source`、`snapshot`、`rename-source`、`create`、`name-candidate`、`start`、`wait-ready`；提交使用 `restore-restart`，回退使用 `stop-candidate`、`restore-data`、`restore-source`、`check-source`。此测试验证节点助手和实际容器、卷、镜像的交互。使用真实已配对 Agent 另行完成设计文档里的主服务身份、网络、主机重启、Compose 与界面验收。
同一测试支持 `MOORI_TEST_INSTALL=compose`。将专用于本轮测试的空宿主目录 `/opt/moori-agent` 按同一路径挂给测试运行器，并提供 `/usr/local/bin/docker` 和 Compose 插件。测试会用原项目参数创建 Agent 与依赖服务，在提交或回退后重新运行整个项目，核对最终镜像、数据卷、日志卷与依赖实例 ID。Compose 在 `snapshot` 后使用 `compose-version`、`compose-up`、`compose-wait`。回退使用 `compose-stop-candidate`、`compose-restore-version`、`compose-restore-data`、`compose-restore-up`。中断标记同样适用。
在隔离宿主机准备好两个摘要和空的 /opt/moori-agent 后，运行 `sh scripts/test-agent-upgrade-matrix.sh`。脚本构建 Linux 测试运行器，为每轮新建日志卷，遍历两种安装方式的每个提交和回退边界，并分别验证就绪确认丢失直到超时。失败时保留该轮日志卷。
对于由 Git 或外部流水线维护的 Compose 安装，可在 Agent 容器环境中配置 `MOORI_UPGRADE_WORKFLOW_URL`，指向仓库或流水线页面。使用 `deploy/compose.agent.example.yml` 时，在项目的 `.env` 中设置该变量，沿用原项目参数重建 Agent 服务即可。地址必须是 HTTP 或 HTTPS 的绝对地址，并省略用户信息、查询参数和片段。控制台使用已认证节点上报的地址供管理员打开原部署页面。执行升级沿用原流水线的账户权限。