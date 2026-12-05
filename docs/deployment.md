# 部署指南

主服务为 `moori`，可直接部署本机 Docker，无需单独安装 Agent。其他机器运行 `moori-agent`，主动连接主服务。下列命令在 Linux 上执行，示例使用可信内网中的主服务地址直连。需持续保留主库、本机执行账本及远程 Agent 的数据目录。

全新安装时，使用同版本的主服务和 Agent 镜像，分别挂载空的 Moori 数据卷。主服务首次启动创建主库和服务签名密钥，独占数据库所在的本地目录。远程节点完成配对后持久化节点密钥和证书。备份和恢复按[备份恢复](backup-recovery.md)执行。

## 从旧主库迁移

升级已有实例时，**替换主服务镜像，继续挂载原来的 `/data`**。默认的 `moori serve` 会识别主库格式，支持 v0.2.0 和 v0.3.2 使用的两种旧格式（各自的 schema 1–4）。从 v0.4.2 升级时，主库自动登记容器改名所需的操作状态，并将独立容器流水线和 Webhook 的发布范围调整到原镜像源域名。节点沿用原账本和身份。本机执行节点统一为 `local`，升级时会迁移已有绑定和授权。应用流水线中本机的 `node` 也要填写 `local`。如存在同标识的远程 Agent，请在旧版本中将其重新接入为其他标识并调整部署目标，再升级主服务。

1. 暂停新部署，等部署和节点操作结束，停止旧主服务及对应 Agent。保留原有卷、外部密钥、镜像版本和启动参数。
2. 用新版主服务挂载原卷启动。需要升级时，服务先在主库旁保存并校验 `moori.db.pre-upgrade-<摘要>.sqlite`，日志会输出完整路径。快照包含 WAL 中已提交的数据。服务随后在同一个 SQLite 写事务内升级并检查完整性和外键，通过后提交，再启动 HTTP 和执行器。预留快照和事务日志所需的磁盘空间。已是当前版本时，直接启动。
3. 跨旧主库格式升级后，用原账号重新登录。远程节点按原标识执行 `moori issue-agent-credential -agent <原节点标识>` 签发配对邀请，用新版 Agent 挂回各自原有的 `/data` 完成配对。迁移时仍有效的节点首次重签保留原代次和部署绑定。确认节点在线、仓库和项目可用后恢复部署。

遇到未完成任务、未知格式、空间不足或校验失败时，服务会停止启动并记录原因。事务失败保留旧格式，可处理问题后重启。相同数据重试复用相同的快照。若在升级前先执行用户、目标或凭证管理命令，遇到待升级的主库时命令会退出。启动一次新版主服务完成升级后再执行即可。

**回退**：停止新版主服务和 Agent。在独立目录准备好原密钥、账本等配套数据，把升级日志指明的快照复制为该目录的 `moori.db`，以旧镜像启动。该文件是独立的旧运行主库，须与原卷的 `-wal`、`-shm`、`-journal` 文件隔离。快照只覆盖主库。若升级后已派发任务，先核对 Docker 资源、节点账本和部署记录，再决定回退。

### 迁移到另一个卷

希望预演升级或完整保留原卷时，仍可使用离线工具。在旧实例已停止的 Docker 宿主机执行，参数依次是原卷、空的目标卷、包含迁移命令的新镜像。

```sh
sh scripts/migrate-volume.sh moori-old-data moori-new-data ghcr.io/maxtanforge/moori:0.5.0
```

脚本保留主库及其目录的属主、属组和权限位，只读挂载旧卷，同时复制主库、密钥、本机账本、指标、日志和受管 Compose 文件。完成后把新主服务的 `/data` 指向新卷。自定义数据库路径可用 `moori migrate-db -from /old/moori.db -out /new/moori.db` 生成新主库，并另行复制上述配套文件。

## 数据目录

| 程序 | 直接运行时的工作目录示例 | 容器内默认数据目录 | 默认数据库 |
| --- | --- | --- | --- |
| `moori` | `/data/moori` | `/data` | `moori.db` |
| `moori-agent` | `/data/moori-agent` | `/data` | `agent.db` |

本机执行账本默认为 `<主库路径>.local.db`，主服务容器内为 `/data/moori.db.local.db`；可以通过 `serve -local-db` 指定原账本。不要删除或用空账本替换已有执行记录。

直接运行时，数据库默认位于当前工作目录。容器镜像已通过 `MOORI_DATA_DIR` 设置表中的数据目录，启动和管理命令都从挂载中打开数据库，工作目录的变化不影响默认数据库。原生部署也可用该环境变量指定数据目录。恢复独立数据库或处置特定执行账本时，按[备份与恢复](backup-recovery.md)指定文件。

## 主服务

使用 `make build && sudo make install` 安装程序，然后启动：

```bash
sudo install -d -m 0700 -o "$(id -u)" -g "$(id -g)" /data/moori
cd /data/moori
moori serve
```

首次打开网页会显示“欢迎使用 Moori”。设置管理员账号、密码和确认密码后，程序自动创建平台管理员并登录，无需进入终端创建用户或授权。账号默认填入 `admin`，可以修改，密码至少 12 个字符。

首次访问者可完成初始化，应先在受控网络完成设置，再开放访问。已有用户的数据库直接显示登录页。登录后的账户维护见[用户与权限](access.md#初始化与角色)。

### 创建本机部署目标

在「运行环境」可查看自动接入的「local」。在「系统设置 → 流水线接入」点击「接入应用」，填写应用与环境标识，选择部署方式和本机执行节点后保存。

主服务需要访问 `/var/run/docker.sock`，系统需提供 Docker CLI 和 Compose 插件。默认自动检测并接入本机，示例 Compose 无需额外启动参数。页面会显示 `local` 是否可用。需要显式控制时，可使用 `-local-execution on` 要求本机执行可用，否则启动报错；`off` 用于仅管理远程机器。

平台管理员可以在控制台「运行环境」选择「local」或任意已接入的 Agent，查看系统和硬件、文件系统、Docker 配置、容器用量、Compose 项目、镜像、网络和卷。采集随节点启动，Docker 变更事件会触发更新，节点也会定期核对。发现已有服务后可直接查看资源。

容器示例把宿主机的 `/proc`、`/sys`、`/etc/os-release` 和 `/etc/hostname` 分别只读挂到 `/host` 下，并通过 `MOORI_HOST_ROOT=/host` 指定采集路径。原生 Linux 进程直接采集宿主机。容器可以枚举宿主机文件系统的挂载点，容量仅在节点能访问对应文件系统时显示。若需监控额外的文件系统，将该挂载点单独只读挂到 `/host` 下的对应位置，例如 `/srv/storage:/host/srv/storage:ro`。

创建目标后，平台管理员可在「系统设置 → Compose 模板」选择模板版本创建 Compose 部署。通过 CI/API 或 `publish-release` 发布的 Compose 版本，也可在「项目部署」中选择目标后部署。详见 [Docker 管理](docker-management.md#compose-模板) 和 [CI 接入](integrations.md)。创建目标只保存配置。

### 在网页接入远程机器

平台管理员在「运行环境」点击「创建 Agent Token」，填写节点标识并生成 Token。保存页面上一次性显示的 Token。主库只保存哈希。请求中断时，在同一表单内短时重试可找回本次签发结果。若 Token 已丢失，可通过下述 CLI 轮换。

在远程机器设置 `MOORI_AGENT_TOKEN` 和从该机器可达的 `MOORI_ENDPOINT`，启动 `moori-agent` 后由它主动连接主服务。也可下载仅引用这两个变量的 Compose 配置。连接成功后，前往「系统设置 → 流水线接入」，点击「接入应用」，在部署环境中选择该远程 Agent。同一 Agent 可绑定多个部署目标。

`-addr` 默认监听所有 IPv4 接口。浏览器使用 `http://主服务地址:8080`，Agent 使用 `ws://主服务地址:8080/api/agent/v1/tunnel`。两者可以直接访问同一个端口。仅供本机使用时，可设置 `-addr 127.0.0.1:8080`。浏览器通过 HTTP 直连时，使用可信网络。Agent 在 WebSocket 内建立端到端 TLS 1.3。

容器健康检查访问 `GET /api/healthz`，确认主数据库可用。编排器可分别使用 `/api/livez` 判断主服务进程存活、`/api/readyz` 判断是否可接流量。原探针 `/healthz` 继续支持。日志目录 `moori.db.logs` 和健康库 `moori.db.metrics` 默认与主库放在一起。主服务自动装载或首次创建加密主密钥，见[密钥管理](secrets.md)。

## Agent Token

也可以在主服务主机的数据目录中通过 CLI 签发：

```bash
umask 077
moori issue-agent-credential -agent node-1 > node-1.credential
```

标准输出只有 Token，诊断输出提供 Agent generation。首次配对窗口为 30 分钟。节点身份授权默认有效期一年，CLI 可用 `-ttl` 调整，最长十年。

首次接入时将完整邀请原样填入 `MOORI_AGENT_TOKEN`。邀请包含服务信任锚和注册秘密。成功后保留 `agent.db.identity/` 即可重连，环境变量可移除。

也可将 Token 放在节点运行用户拥有、权限为 0600 的私有文件中，通过 `-credential-file` 加载。使用此方式时，省略 `MOORI_AGENT_TOKEN`。节点用户需能访问 Docker socket 并写入数据目录。

```bash
sudo install -d -m 0700 -o "$(id -u)" -g "$(id -g)" /data/moori-agent
# 将签发的凭证放入上述目录后执行：
cd /data/moori-agent
chmod 0600 credential
moori-agent -endpoint ws://moori.internal:8080/api/agent/v1/tunnel -credential-file credential
```

将 `moori.internal:8080` 替换为节点实际可达的主服务 IP 或域名及端口。Agent 默认在当前目录保存 `agent.db`、`agent.db.logs` 和 `agent.db.secrets`。每份凭证和账本仅运行一个 Agent 进程。

### 删除远程节点

平台管理员可在「运行环境」的节点列表中找到远程节点，点击行末的垃圾桶图标，在确认窗口核对节点名称和标识。删除成功后，该节点从目录移除，已建立的 Agent 连接会断开，原 Token 随即失效。节点仍有排队或执行中的任务时，先等待任务结束再删除。本机 Docker 是内置节点，页面和接口均禁止删除。

删除只影响 Moori 中的接入关系，宿主机上的容器、卷和 Agent 数据目录会保留。若以后重新接入同一台机器，须签发新 Token。单纯升级 Agent 时应保留原节点和身份目录，按下文升级步骤操作。

## 绑定部署目标

首次签发的 generation 为 1。在主服务的数据目录中使用命令实际输出的代次注册目标：

```bash
moori register-target -project team -target test -agent node-1 -generation 1
```

发布 Compose 与触发部署见 [CI 接入](integrations.md)，用户授权见 [权限说明](access.md)。

再次为同一 Agent 签发凭证会增加 generation，旧凭证与旧连接失效。轮换时停止旧节点、替换凭证、重启节点，核查旧执行后使用 `assign-target` 更新空闲目标的绑定代次。凭证轮换不会解除执行锁，也不证明旧 Docker 工作已停止。

撤销凭证：

```bash
moori revoke-agent-credential -agent node-1
```

撤销阻止后续通信，不会远程撤回已经运行的 Docker 操作。恢复数据库后的首次凭证重发遵循专门规则，见 [备份恢复](backup-recovery.md)。

## 容器部署

Compose 示例默认拉取 0.5.0 发布镜像。如需从源码部署，可在仓库根目录构建，并通过环境变量选择本地镜像。

```bash
export MOORI_SERVER_IMAGE=moori:0.5.0
export MOORI_AGENT_IMAGE=moori-agent:0.5.0
docker build --build-arg VERSION=0.5.0 -f deploy/Dockerfile -t "$MOORI_SERVER_IMAGE" .
docker build --build-arg VERSION=0.5.0 -f deploy/Dockerfile.agent -t "$MOORI_AGENT_IMAGE" .
```

主服务使用 `deploy/compose.example.yml`，只需这一个服务即可部署本机应用。主服务镜像包含 Docker CLI 和 Compose 插件。服务在容器内监听 `0.0.0.0:8080`。宿主端口默认发布到 `0.0.0.0:8080`，浏览器和 Agent 可使用可达的宿主地址直连。通过 `MOORI_BIND_IP` 可限定为私网地址或回环地址。首次初始化前限制端口访问范围。

主服务镜像默认执行 `moori serve`，默认以 root 运行，以访问宿主 Docker socket，无需在 Compose 额外设置用户。示例使用 `moori-data:/data` 持久化主库、本机账本、指标库和日志，同时挂载 Docker socket 以及前述只读宿主机信息。仅管理远程机器时，可使用[轻量主服务镜像](release.md#镜像)，或设置 `-local-execution off`、移除 Docker socket 挂载，并在确认数据目录可写后指定 `user: "10001:10001"`。Docker socket 访问权限意味着可以管理宿主 Docker。

如果 Docker socket 提示权限不足，先核对容器的运行用户和 socket 的属组。使用普通用户运行 local 时，该用户需要具备 socket 的组访问权限，并能写入 `/data`。纯控制中心模式可以取消 Docker socket 和宿主机采集挂载。

只有本机应用使用 Moori 管理的文件密钥时，才需要额外配置密钥文件目录。按 [密钥管理](secrets.md) 配置主密钥后，为主服务增加 `-local-secret-dir /data/moori-local/secrets`，并增加 `/data/moori-local:/data/moori-local` 挂载。此时宿主与容器路径必须一致，因为密钥文件由主服务写入、由宿主 Docker 挂载到应用容器；`moori-data:/data` 的容器路径不能直接作为宿主文件路径使用。

下列命令均从仓库根目录执行，并显式指定 Compose 文件：

```bash
docker compose -f deploy/compose.example.yml up -d
# 登录后在「系统设置 → 流水线接入」接入应用并选择本机执行节点。
```

只有管理其他机器时才启动 Agent。使用网页下载的配置，或使用 `deploy/compose.agent.example.yml`。在远程主机为 Compose 准备权限为 0600 的 `.env`，填入实际连接地址和 Token：

```dotenv
MOORI_ENDPOINT=ws://moori.internal:8080/api/agent/v1/tunnel
MOORI_AGENT_TOKEN=<控制台创建的 Token>
```

```bash
docker compose --env-file .env -f deploy/compose.agent.example.yml up -d
```

Agent 容器默认以 root 访问宿主 Docker socket。示例通过独立命名卷 `moori-agent-data:/data` 保存账本、节点身份和日志。已有宿主目录的节点可使用 `/data/moori-agent:/data`，重建后继续使用原有的 `agent.db`。

使用 Moori 文件型部署密钥时，可将专用密钥目录按相同绝对路径挂给 Agent，例如 `/srv/moori-secrets:/srv/moori-secrets`，并设置 `command: ["-secret-dir", "/srv/moori-secrets"]`。这样宿主 Docker 可以按 Agent 写入的路径读取文件。已有部署使用旧密钥目录时，保留其宿主路径，并将该目录按原路径挂载，启动和运行 `gc-secrets` 时均用 `-secret-dir` 指向该位置。

## 升级远程 Agent

升级远程节点时使用 `moori-agent` 镜像。升级前确认当前节点没有正在执行的操作，并保留 Docker socket 和 Agent 的 `/data` 挂载。主服务沿用原数据库和服务身份时，保留 Agent 的身份目录即可重新连接。主服务换用新控制库时，请使用新签发的 Token。使用凭证文件的节点，将新签发的 Token 写入 Agent 挂载的凭证文件。

请在远程宿主机按原部署方式升级 Agent。若让 Agent 通过控制台替换自身容器，旧进程停止时可能中断后续改名、启动和验证步骤。

### 使用 docker run 的节点

以容器名 `moori-agent` 为例，提前备好原来的 `docker run` 命令，保留其中的环境变量、挂载、网络和启动参数。若旧命令带 `--rm`，停止容器会自动删除它，需保留旧镜像标签和原启动参数以便回退。

```bash
docker pull "$MOORI_AGENT_IMAGE"
docker rename moori-agent moori-agent-old
docker stop moori-agent-old
```

随后执行原 `docker run` 命令，沿用原容器名，按上文核对 Token 并使用已准备好的新 Agent 镜像。在控制台确认**原节点恢复在线**后，用 `docker rm moori-agent-old` 清理保留的旧容器。若新 Agent 未能接入，先停止新容器，再用 `docker start moori-agent-old` 启动保留的旧实例。

### 使用 Compose 的节点

在远程宿主机的原 Compose 项目中，把 Agent 服务的镜像标签改为目标版本。以下示例假设服务名为 `moori-agent`，使用自定义文件名或环境文件时沿用原来的 `-f`、`--env-file` 和项目名。

```bash
docker compose pull moori-agent
docker compose up -d moori-agent
```

### 已从控制台尝试替换自身

先在远程宿主机查看容器状态：

```bash
docker ps -a --format 'table {{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}'
```

如果原 Agent 已停止，且发现本次生成的 `moori-stage-*` 容器，核对它的镜像为目标版本的 **`moori-agent`**、状态为 `Created`，并确认它挂载了原 Agent 的数据卷。可用 `docker inspect --format '{{json .Mounts}}' <新版容器ID>` 查看挂载。确认后运行 `docker start <新版容器ID>`。等原节点恢复在线，再清理旧容器并将新版容器改回原名。如果没有对应的暂存容器，按上面的宿主机升级步骤操作。每份凭证和账本同时只运行一个 Agent。

## SQLite 文件打不开

启动日志会给出数据库文件的绝对路径。主服务容器通常打开 `/data/moori.db`，Agent 容器通常打开 `/data/agent.db`。日志显示 `/moori.db` 时，检查容器是否保留了镜像默认的 `MOORI_DATA_DIR=/data`。日志显示 `/data/moori.db` 时，检查 `/data` 的实际挂载。Compose 可在服务启动失败时使用 `ps -aq` 找到容器。

```bash
docker inspect "$(docker compose -f deploy/compose.example.yml ps -aq moori)" \
  --format 'workdir={{.Config.WorkingDir}} cmd={{json .Config.Cmd}} mounts={{json .Mounts}}'
```

如果日志报父目录不存在，检查数据库路径与挂载目标是否一致。如果数据库路径是目录，检查是否把宿主机目录挂到了数据库文件名上。如果提示写权限，检查挂载是否允许写入，以及数据库和所属目录是否可由运行用户写入。主服务镜像默认以 root 运行。覆盖容器用户时，按实际 UID/GID 检查宿主挂载目录的所有者和权限。

## 控制台网关

已有网关可选用 TLS 终止来提供加密访问。证书由网关管理，Moori 继续提供 HTTP 服务。网关与主服务部署在同一宿主机时，可使用回环端口或共享容器网络。

已有网关可转发 WebSocket 升级到主服务的 `/api/agent/v1/tunnel`。例如网关公开 `/moori/api/agent/v1/tunnel` 时，把完整外部路径填入 `MOORI_ENDPOINT`；只填写主机和端口时，Agent 使用默认隧道路径。WS 和 WSS 都能传输控制消息、实时日志、终端、镜像归档和按任务发放的凭证。Agent 在内部 TLS 握手中验证服务身份，主服务按节点证书和当前授权核对业务请求。

浏览器入口保留 `Origin` 和 `Sec-Fetch-Site`。保留原始 `Host` 和端口也能兼容缺少浏览器来源元数据的客户端。浏览器上传镜像时，网关需要流式转发请求体，大小和超时须覆盖实际传输；查看实时日志需要流式转发响应。[Nginx 配置示例](../deploy/nginx.example.conf)

完成后按 [Linux 验收清单](linux-deployment-acceptance.md) 核对真实部署、断线重连和恢复。
