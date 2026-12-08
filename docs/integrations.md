# CI 与 Gitea 接入

CI 构建并推送镜像，Moori 接收镜像摘要并在选定节点执行部署。在 Gitea 仓库的 `.gitea/workflows/` 中定义流水线，通过 `runs-on` 选择带对应标签的已注册 Runner。Moori 的发布与部署接口也适用于其他 CI。[Gitea Actions](https://docs.gitea.com/usage/actions/quickstart/) · [Runner 标签](https://docs.gitea.com/runner/labels/)

| 部署对象 | 流水线提交方式 | 查询结果 |
| --- | --- | --- |
| Moori 受管 Compose | 先发布版本，再调用部署 API，或用同名 Gitea Release 触发 | 部署 ID |
| 独立容器 | 推送镜像后，使用目标范围内的 CI Token 调用容器部署 API；也可单独使用 Webhook | 节点操作 ID |

以下管理命令在主服务的[数据目录](deployment.md#数据目录)中运行。`-compose` 指定的文件需能从执行命令的环境访问。

## 控制台统一接入

在「系统设置 → 流水线接入」按应用管理独立容器和 Compose 部署环境。

应用和部署环境各有独立页面地址。可以刷新当前页，也可将地址分享给其他有权限的管理员。API 中的 `project` 对应应用，`target` 对应部署环境。

1. 选择应用，再选择部署环境；也可以「接入应用」或给已有应用添加环境。环境绑定执行节点，节点凭证代次由页面自动读取。环境标识在平台内唯一，建议使用 `应用名-production`、`应用名-staging`。
2. 选择独立容器或 Compose。独立容器绑定当前容器名及允许发布的镜像源域名；Compose 创建受管部署环境，定义文件随应用代码保存在 Git 中，不会自动接管外部 Compose 项目。
3. 在「系统设置 → 流水线令牌」签发令牌并选择有效期，默认 1 天，最长 1095 天。可以先签发，再从环境详情点「授权已有令牌」。将只显示一次的令牌保存为 CI Secret `MOORI_TOKEN`，把 `MOORI_URL` 设为 Runner 可访问的主服务地址。Compose 环境可分别授权部署或发布与部署。
4. 在环境详情的部署步骤中选择 Actions 或 Shell，点击「复制」，将步骤放在镜像构建和推送之后。Moori 接收固定摘要并记录部署结果。声明式接入另见[从应用流水线首次部署](#从应用流水线首次部署)。

部署环境详情按部署方式、执行节点和目标资源展示绑定。独立容器还可核对镜像范围与仓库凭证。当配置与实际派发节点不一致时，页面会标明实际派发的节点与代次。

### 编辑已有部署环境

在应用的环境列表点击「编辑」，或从容器详情进入流水线后选择「编辑部署环境」。应用和环境标识保持稳定，已有 CI 配置和令牌可继续使用。切换节点后重新选择容器；可从实际容器镜像回填仓库。页面显示自动匹配的凭证，也可以指定一组已启用的凭证。Compose 环境只需选择执行节点。

修改节点、容器或仓库时，核对变更并确认保存。修改只影响后续发布，原容器和卷保留在原节点。若有阻塞任务，编辑页面会显示任务 ID 和部署记录，处理完后可直接重试。保存后可在环境详情用具体标签或摘要验证已登记仓库的访问。环境的流水线记录保留执行当时的节点和容器。

Moori 确认替换已绑定的容器后，同一节点上绑定旧 ID 的排队发布与下一次发布使用新实例。跟踪同一绑定的 Webhook 会按已确认的实例执行并更新绑定。若在宿主机或其他工具中重建容器，打开「部署环境 → 编辑部署环境」，选中「实时核对并绑定当前容器实例」，在确认页核对节点从 Docker 读到的 ID 和时间，再保存。远程节点需要支持此查询的 Agent。保存后发起一次新的流水线运行，声明式部署继续沿用原始接管标识。

「解除本环境授权」会取消该令牌在当前环境仍排队的发布。重新授权后需重新发起部署。令牌管理页的「撤销」会让同一令牌在全部环境失效。「删除令牌」只对已撤销的令牌开放，并保留该令牌的历史发布与审计记录。删除接入时会清理本环境的发布版本、部署记录、模板、环境密钥和授权。节点上的资源、独立令牌和其他环境的授权保留。同名环境重新接入后需重新授权。

仍有执行任务时，先处理任务再调整或删除环境。对于结果未确认的容器发布，请在原节点核实实际状态并记录结果。核对结论随任务保留。原任务的迟到回执仍进入发布历史，已确认的新绑定继续用于后续发布。原容器另有独立 Webhook 时，可逐项选择保留或停用。

Actions 构建步骤通过 `GITHUB_ENV` 提供 `MOORI_IMAGE=仓库/镜像@sha256:摘要`。其他 CI 设置同名环境变量，并设置稳定的 `MOORI_DELIVERY_KEY`。重复请求保持原键；新版本或回滚使用新键。生成步骤会等待最终结果，失败或超时使 CI 失败，超时不会取消已受理的部署。

Compose 默认读取仓库中的 `compose.yaml`，用 `MOORI_COMPOSE_FILE` 更改路径。单服务使用 `MOORI_SERVICE`（默认 `web`）与 `MOORI_IMAGE`；多服务设置 `MOORI_IMAGES`，例如 `{"web":"registry.example/app@sha256:…","worker":"registry.example/worker@sha256:…"}`。未覆盖的服务也必须使用固定摘要，配置须符合 [Compose 支持范围](compose-support.md)。页面生成的步骤直接提交 YAML 和覆盖映射，无需先通过 CLI 发布模板；已有模板 API 继续可用。

回滚时，独立容器提交旧镜像摘要；Compose 提交 Git 中的原配置及原镜像摘要，或使用已有部署回滚流程。独立 Webhook 和 Gitea Release Webhook 属于可选接入方式，常规 CI 无需配置它们。

## 从应用流水线首次部署

管理员在「系统设置 → 流水线令牌」签发一个平台 Token，为它勾选允许执行部署的节点。一个 Token 可以覆盖本机和多个远程 Agent，可随时按节点撤销。把它保存在 CI 的 Secret `MOORI_TOKEN`，把 Runner 可访问的主服务地址保存在 `MOORI_URL`。节点授权包含凭证代次，节点删除后重建需重新授权。

进入「系统设置 → 流水线接入 → 从流水线部署」复制配置和 Actions 步骤，下载部署脚本。将配置和脚本提交到**应用仓库**。无需事先创建应用或部署环境。下面的配置将服务部署到本机，把 `local` 换成已授权的 Agent 标识即可部署到远程。

```json
{
  "project": "spic-server",
  "target": "spic-server-production",
  "node": "local",
  "kind": "container",
  "container": "spic-server",
  "repository": "registry.cn-hangzhou.aliyuncs.com"
}
```

保存为 `deploy/moori.json`。将[部署脚本](../internal/control/web/moori-declare.sh)保存为应用的 `deploy/moori-declare.sh`。在推送镜像之后执行脚本，把实际推送返回的完整镜像引用（含摘要）放入 `MOORI_IMAGE`。Runner 需要 curl、jq 和 sha256sum。若在同一作业向多个目标发布，给每个目标单独设置 `MOORI_CONFIG` 指向它的配置。

```yaml
- name: Deploy with Moori
  env:
    MOORI_URL: ${{ secrets.MOORI_URL }}
    MOORI_TOKEN: ${{ secrets.MOORI_TOKEN }}
  run: sh deploy/moori-declare.sh
```

Compose 使用 `"kind": "compose"`，配置保留 project、target、node，省略 container 和 repository。脚本默认读取 `compose.yaml`，使用 `MOORI_IMAGE` 更新 web 服务。多服务用 `MOORI_IMAGES` 指定服务到摘要的映射。可通过 `repositories` 指定允许的仓库域名，否则首次声明从已校验的服务镜像中登记域名。

独立容器的可选 `runtime` 用于首次创建。在应用仓库的配置中，例如可以添加以下字段：

```json
{
  "runtime": {
    "ports": ["8080:80"],
    "restart": "unless-stopped",
    "resources": {"memory_bytes": 268435456},
    "volumes": ["state:/var/lib/app"],
    "external_volumes": ["shared-assets:/srv/assets:ro"]
  }
}
```

`volumes` 中的 `state` 是环境私有的逻辑名称。同一节点上另一个环境也声明 `state` 时有自己的数据。 `external_volumes` 中的 `shared-assets` 是目标节点上已有卷的完整 Docker 名称。服务挂载省略模式时请求读写权限。只读授权应显式填写 `:ro`。

若首次声明校验通过、仅缺少外部卷授权，Moori 登记该来源的部署环境，等待管理员在节点的卷详情中授权。此时应用尚未启动。授权后，使用相同声明和幂等键重试。撤销授权后，下一次发布会重新核验卷和模式，已运行的实例继续使用原挂载。[部署卷](deployment-volumes.md)

后续发布可以省略 `runtime`。只提交镜像时沿用当前挂载。改变已登记的运行配置会返回 `runtime_changed`。更新环境变量和标签可使用下文的顶层字段。需要随 Git 一起变更服务拓扑或挂载时，使用 Compose 声明。

将同一环境改绑至另一节点时，在声明里填新 `node`、当前 `expected_revision`，并用 `rebind_from` 指明原 node、generation 和 instance_id。管理员可以在部署环境 API 中读取这些值。令牌需要同时获准访问原节点和新节点。旧节点上的数据和容器需要另行安排迁移。

### 随发布同步环境变量和标签

独立容器可以在应用仓库的 `deploy/moori.json` 顶层添加 `environment` 和 `labels`，首次创建与后续发布均会应用。已经在控制台绑定的独立容器，可在 `POST /api/v1/container-deployments` 提交同样的字段。

```json
{
  "environment": {"APP_ENV": "production", "OLD_OPTION": null},
  "labels": {"com.example.service": "spic-server", "com.example.old": null}
}
```

字符串覆盖同名键，空字符串也是有效值。省略的键沿用容器现有配置。值为 `null` 时，环境变量取消设置，标签移除容器显式设置。镜像自带的同名标签仍可能由 Docker 继承。配置发生变化时，即使镜像摘要相同，也会重新部署该容器。远程节点由 Agent 执行配置同步和重建。

生成的步骤还会读取可选 CI Secret `MOORI_ENVIRONMENT_JSON` 和 `MOORI_LABELS_JSON`，其同名键优先于仓库配置。配置会进入目标容器的 Docker 设置，请通过 CI Secret 传递敏感值。Compose 项目继续通过 YAML 的 `services.<服务>.environment` 与 `services.<服务>.labels` 随版本更新。

### 请求、重试与结果

`POST /api/v1/ci/declarations` 要求 Bearer Token、JSON 正文和 `Idempotency-Key`。脚本自动填入来源、运行序号、提交和 CI 运行链接。其他 CI 指定稳定的 `MOORI_SOURCE`、逐次递增的 `MOORI_RUN_NUMBER` 和同一次发布重试时保持一致的 `MOORI_DELIVERY_KEY`，可选填 `MOORI_COMMIT`、`MOORI_RUN_URL`。同一环境应由同一条有序发布流水线维护。手动回滚后，先核对控制台或冲突响应中的环境修订号；确认要发布下一版时，设置 `MOORI_EXPECTED_REVISION` 后重新提交。

| 场景 | 行为 |
| --- | --- |
| 首次提交 | 在同一事务内登记应用、环境和发布任务。响应包含记录 ID、修订号、状态查询地址及控制台环境链接。 |
| Runner 重跑 | 相同投递键和相同声明取回原记录。更换摘要或仓库配置后复用同一键会收到冲突。 |
| 并发或迟到的运行 | 过时序号、错误的 `expected_revision` 或已占用的目标返回 HTTP 409。先核对当前绑定和发布记录。 |
| 同名容器已存在 | 首次创建不覆盖它。接管已有容器时，管理员先在控制台绑定，流水线再提交 `adopt_container_id` 指明完整实例 ID。 |
| 后续发布 | 核对容器身份和受声明管理的运行配置后更新镜像。卷、网络、端口等字段沿用对应部署规则。 |
| 多节点部署 | 每个节点使用独立环境标识。CI 可用作业矩阵部署，一项失败时可凭原键重试该目标。 |
| Runner 超时 | 超时不会取消节点上的任务。凭响应 ID 继续查询；重新执行同一次发布取回原结果。 |

同一 CI 凭证可发送 `POST /api/v1/container-deployments/{id}/cancel` 取消尚未派发的独立容器发布，无需请求体。成功后返回 HTTP 200，状态为 `failed`，原因标明由 CI 取消。重复取消返回同一结果。节点已认领任务或任务已形成其他终态时返回 HTTP 409，可继续用原状态地址查询。

节点授权与单环境授权都是有效授权来源。撤销某一种授权后，管理员可在令牌页核对剩余范围。备份恢复会吊销备份中的 CI 凭证。授权范围内的 Runner 代表同一个平台身份，仓库来源字符串用于归属和查重。需要隔离互不信任的仓库时，应分别签发令牌并限制其节点范围。

外部 Git 维护的 Agent Compose 项目从原基础设施仓库更新版本。业务流水线 Token 用于应用发布；Agent 版本更新见[部署指南](deployment.md#升级远程-agent)。

## 由 Git 触发部署

### Gitea Actions 直接部署 Compose

将 [Gitea 工作流示例](../deploy/gitea-compose-workflow.example.yml) 复制到应用仓库的 `.gitea/workflows/deploy.yml`。应用仓库推送代码后，Runner 会调用 Moori 的发布和部署 API。

1. 在 Moori 注册目标并发布 CI 模板。示例模板 ID 为 `web-v1`，允许替换 `web` 服务的镜像；如果模板开放了多个服务，发布请求须提供全部对应镜像。
2. 在「系统设置 → 流水线接入」打开 Compose 目标并签发令牌，勾选「允许发布镜像版本」。把明文保存到应用仓库的 Actions Secrets `MOORI_TOKEN`。设置 `MOORI_URL`、镜像仓库的 `REGISTRY_USER` 和 `REGISTRY_PASSWORD`，再修改工作流中的镜像路径、模板、服务和目标。Runner 需要 Docker Buildx、curl、jq，并能访问镜像仓库和 Moori；Moori 根据部署镜像的注册表域名和仓库路径匹配共享拉取凭证，所有执行节点共用。
3. 流水线推送镜像后，读取刚推送的摘要并提交 Moori。终态失败会使流水线失败。示例流水线最多等待十分钟，超时后部署继续由 Moori 调度。

### 多目标授权

一条流水线可以用同一个 `MOORI_TOKEN` 发布到多个项目、多台机器。每台机器仍有自己的部署目标，可以是本机 Docker，也可以是远程 Agent。在「流水线令牌」中使用「配置授权」选择各环境及对应权限。工作流按需提交 `project` 和 `target`，也可用矩阵传入 `MOORI_PROJECT`、`MOORI_TARGET`；无需为每个环境创建不同的 Secret。

各目标分别授权；Compose 可以按目标额外授予发布权限。对不同目标使用同一个幂等键会分别记录请求。同一目标内重试时保持原键。撤销令牌会撤销它在所有目标上的权限。可以并行发布，也可以等第一台成功后再提交下一台；各目标返回独立结果，Moori 不做跨节点统一回滚。

### Gitea Actions 直接部署独立容器

1. 从独立容器详情打开流水线配置，或进入「系统设置 → 流水线接入」，新建独立容器目标。目标绑定节点、当前凭证代次、Docker 容器名和新镜像的镜像源域名。可指定端口，例如 `registry.example:5000`。各节点共用已登记的镜像仓库凭证。可让 Moori 根据注册表域名和仓库路径自动匹配，也可在创建目标时指定匹配的凭证。
2. 在目标详情签发 CI Token，可一次选择多个项目和目标。将仅显示一次的明文存到应用仓库的 Gitea Actions Secrets，名称用 `MOORI_TOKEN`。配置 `MOORI_URL` 并复制页面上的工作流配置。独立容器只需要部署权限。
3. 构建并推送镜像后，向 `POST /api/v1/container-deployments` 提交 `{"project":"team","target":"production","image":"registry.example/team/app@sha256:<摘要>"}`。请求使用 `Authorization: Bearer <MOORI_TOKEN>`、`Content-Type: application/json` 和 `Idempotency-Key`。使用同一凭证和同一键重试同一目标，会返回原操作；如果改了镜像摘要，请使用新键。
4. 使用同一凭证调用 `GET /api/v1/container-deployments/{id}` 查询状态，也可以在目标详情查看最近运行记录、镜像摘要和错误。`succeeded` 为成功，`failed` 为失败，`uncertain` 时先核对节点 Docker 的实际状态。无需开启 Webhook。

构建独立容器镜像时，设置 OCI 标签 `org.opencontainers.image.version` 为应用发布版本，并在仓库中发布对应版本标签。节点按请求中的摘要取得镜像，以该镜像 ID 关联本地版本标签，并用完整的 `仓库:版本` 创建容器。切换前会复核候选容器实际使用的镜像 ID。已有同名本地标签指向不同镜像时，操作失败并保留原容器。没有可用版本标签的镜像继续按摘要创建。

例如，目标绑定 `registry.cn-hangzhou.aliyuncs.com` 时，流水线可以从 `maxtan/spic-go-server` 切换到该域名下的 `maxtan/spic-server`，也可以切换命名空间。Moori 校验新镜像的域名、端口和固定摘要。显式指定的凭证还须覆盖新镜像的路径。使用这个行为的远程节点需要同步更新 Agent。

独立容器发布共用一个 15 分钟期限，涵盖拉取与替换。节点在停止旧容器前读取候选容器的实际健康检查配置，核算停止、首次健康探测和切换时间，并预留 25 秒恢复。启动宽限期内首次探测成功即可切换；候选容器需要通过配置的健康检查才能移除旧容器。

通过 CLI 注册容器环境时，可将已登记的仓库 ID 设为 `MOORI_REGISTRY_ID`。省略 `-registry` 时自动匹配。

```sh
moori register-container-target -project team -target production -agent host-01 -generation 2 -container web -repository registry.example -registry "$MOORI_REGISTRY_ID"
```

节点凭证代次变更后，部署仍绑定已登记的代次。请在部署环境中核对执行节点、当前代次及容器，确认并保存新绑定后再发布。

## Compose 命令行备选流程

CI 可以部署到已创建的 local 或远程目标。使用已有目标可直接跳过注册。通过 CLI 注册远程目标时使用 Agent 的当前代次，以签发命令输出为准。启用节点监控时也可通过 `moori agent-health -agent host-01` 查询。以下示例使用代次 `2`。[节点接入](deployment.md)

```sh
moori register-target -project team -target test -agent host-01 -generation 2
```

发布版本并签发单目标 CI 凭证。需要一次授权多个目标时，使用控制台签发：

```sh
moori publish-release -project team -release r1 -compose compose.yaml
moori issue-ci-token -id build-test-1 -project team -target test -ttl 24h
```

最后一条命令只输出一次 token。将其保存在 CI 密钥中，请求时使用 `Authorization: Bearer <token>`。向 `POST /api/v1/deployments` 发送 `Content-Type: application/json`、重试时保持相同的 `Idempotency-Key` 和请求体 `{"project":"team","target":"test","release":"r1"}`。HTTP 202 返回部署 ID；同一凭证可通过 `GET /api/v1/deployments/{id}` 查询自己提交的部署。

使用 `moori revoke-ci-token -id build-test-1` 撤销凭证。派发时发现排队部署的凭证过期或已撤销，调度器会将其置为失败。已发出且未确认的执行保留目标锁等待核查，已确认受理的执行继续运行。部署绑定当前目标配置，默认健康等待时间为两分钟。

## 发布 API 与模板

使用 `moori issue-ci-token -id ci-release -project team -target test -allow-publish` 签发带发布权限的目标级凭证。

向 `POST /api/v1/releases` 发送 Bearer 凭证及以下一种请求体。

```json
{"project":"team","target":"test","id":"v1","compose":"<Compose YAML with digest-pinned images>"}
```

```json
{"project":"team","target":"test","id":"v2","template":"base-v1","images":{"web":"registry.example/web@sha256:<digest>"}}
```

使用 `moori publish-template -project team -target test -template base-v1 -compose base.yml -allow-images web` 发布 CI 模板。CI 请求需要提供清单内每个服务的镜像；其他字段与镜像沿用模板。控制台模板库按自己的版本和部署流程使用。[控制台模板](docker-management.md#compose-模板)

发布返回不可变的版本 ID 和摘要。同一目标上，编译内容相同时可以复用 ID，内容变化时返回冲突。使用 `GET /api/v1/projects/{project}/targets/{target}/releases/{release}` 查询版本，并通过部署 API 提交。目标专属版本优先于同名项目版本。通过 CLI 发布的项目版本在项目内共享。

## 独立容器更新 Webhook

平台管理员在「系统设置 → Webhook 管理」创建、查看和撤销独立容器绑定，也可在独立容器详情点击「配置 Webhook」。从容器打开时，创建页会预填节点、容器名称和镜像源域名，可点击「返回容器详情」回到原容器。创建后请先复制调用地址和一次性 token，再离开或刷新。后台管理接口使用控制台会话。

绑定使用节点及当前凭证代次、Docker 容器名和允许发布的镜像源域名。容器重建后仍沿用相同的名称。本机使用 `local` 和代次 `1`，远程节点的当前代次可通过[节点管理接口](access.md#节点管理接口)查询。远程节点换到新代次后，需要创建对应代次的绑定。

```json
{
  "node": "local",
  "generation": 1,
  "container": "web",
  "repository": "registry.example"
}
```

需要挂载环境私有卷或已授权外部卷时，在创建 Webhook 表单中选好节点和容器，再从「卷授权环境」选择对应的部署环境。API 请求须同时携带 `project`、`target` 和该环境当前的 `instance_id`。管理员可以用 `GET /api/v1/ci/container-target?node=local&generation=1&container=web` 查询这一实例。Webhook 每次发布使用该环境在当前节点代次的有效卷授权。

创建时未选环境的 Webhook 只按容器名发布，遇到需要环境卷授权的挂载会失败。部署环境删除后以同名重建会生成新的实例 ID。Webhook 列表会标明旧实例绑定已失效。需使用新实例时，撤销原 Webhook，选择新环境重新签发并更新流水线凭证。

拉取私有镜像时，可在上述请求中添加 `registry_id` 指定共享凭证，也可省略以自动匹配。匹配要求注册表域名相同，仓库路径符合登记的前缀。Webhook 接受上述域名和端口下镜像的固定摘要。[共享 Registry 凭证](docker-management.md#registry)

| 管理请求 | 行为 |
| --- | --- |
| `POST /api/v1/container-webhooks` | 返回 HTTP 201、绑定 `id` 和仅在创建响应中显示的 `token` |
| `GET /api/v1/container-webhooks` | 列出未撤销的绑定，使用返回的 `next` 作为 `after` 翻页 |
| `DELETE /api/v1/container-webhooks/{id}` | 撤销绑定及凭证，尚未派发的请求置为失败 |

将 token 保存为流水线密钥。推送完成后，在发布步骤中使用推送结果中的完整引用 `仓库/镜像@sha256:<摘要>` 作为 `IMAGE_REF`，并为该次发布设置稳定的 `DELIVERY_KEY`。

```sh
curl --fail-with-body --silent --show-error \
  --request POST "$MOORI_URL/api/v1/webhooks/containers/$MOORI_CONTAINER_HOOK_ID" \
  --header "Authorization: Bearer $MOORI_CONTAINER_HOOK_TOKEN" \
  --header "Idempotency-Key: $DELIVERY_KEY" \
  --header 'Content-Type: application/json' \
  --data "$(printf '{"image":"%s"}' "$IMAGE_REF")"
```

HTTP 202 表示 Moori 已受理，响应中的 `id` 是操作 ID。用同一个 Bearer token 查询 `GET /api/v1/webhooks/containers/{id}/{operation}`。`queued` 和 `running` 表示仍在处理，`succeeded` 表示完成。`failed` 时查看响应中的 `error`，`uncertain` 时先核对目标 Docker 上的真实状态。更新适用于独立容器。主服务按绑定的镜像源校验新镜像，节点按容器名称定位当前实例。替换沿用当时的容器配置，新容器启动或健康检查失败时尝试恢复旧容器。

同一次请求重试使用原幂等键和摘要，可取回原操作。复用同一键提交不同摘要，或上一次更新仍在处理时提交新版本，会收到 HTTP 409。发布下一版本或回退镜像时使用新幂等键和对应摘要。回退会沿用当前容器配置。

## Gitea 发布 Webhook

使用 `serve -gitea-hooks /path/to/gitea-hooks.json` 启用 Webhook，并限制配置文件访问权限。每个绑定使用独立的随机签名密钥，至少 32 字节。

```json
[
  {
    "id": "production",
    "repository_id": 10,
    "project": "team",
    "target": "production",
    "secret": "<random signing secret of at least 32 bytes>"
  }
]
```

在 Gitea 中创建 JSON POST Webhook，例如 `https://moori.example.com/api/v1/webhooks/gitea/production`。订阅发布事件，设置相同的签名密钥，并将 Authorization 设为 `Bearer <目标范围内的 Moori token>`。使用私网地址时，按 Gitea 实际版本在 `ALLOWED_HOST_LIST` 中允许该 Moori 地址。[Gitea Webhook](https://docs.gitea.com/usage/repository/webhooks/) · [Gitea 配置](https://docs.gitea.com/administration/config-cheat-sheet/#security-security)

先在 Moori 发布固定镜像摘要的 Compose 版本，再在 Gitea 正式发布使用同名 tag 的 Release。成功接收返回 HTTP 202 和部署 ID。若版本尚未发布到 Moori，发布后可在 Gitea 重投。轮换 Bearer 凭证时保留 Webhook ID，以便同一投递保持幂等。要重新部署已经形成终态的任务，使用 CI API 和新的幂等键。回滚已成功的 Compose 部署按[部署回滚](deployment-maintenance.md#回滚部署)操作。
