# 发布 moori 与 moori-agent

当前版本为 `v0.1.1`。GitHub Release 提供 Linux amd64 和 arm64 的 Agent 安装包、校验和及构建信息。主服务和 Agent 的双架构镜像发布到 GHCR，镜像标签使用去掉 `v` 的版本号。首次安装见[部署指南](deployment.md)。[版本下载](https://github.com/maxtanforge/moori/releases/tag/v0.1.1)

## 二进制

```bash
make build VERSION=0.1.1
# bin/moori、bin/moori-agent
sudo make install VERSION=0.1.1
# /usr/local/bin/moori、/usr/local/bin/moori-agent

make release-agent VERSION=0.1.1
# dist/release/moori-agent-0.1.1-linux-amd64.tar.gz
# dist/release/moori-agent-0.1.1-linux-arm64.tar.gz
# dist/release/SHA256SUMS、sizes.txt
```

主服务完整构建需要 Go 1.27.5 或更新的兼容版本，以及 Node.js 24 与 pnpm 12。`make build` 先构建并嵌入 Solid 控制台。`make frontend` 可单独生成前端资源供调试和浏览器测试使用。独立 Agent 二进制仅需要 Go。Agent 运行环境是 Linux；跨平台构建可设置 `GOOS=linux GOARCH=amd64` 或 `arm64`。

## 镜像

```bash
docker build --build-arg VERSION=0.1.1 -f deploy/Dockerfile -t moori:0.1.1 .
docker build --build-arg VERSION=0.1.1 -f deploy/Dockerfile.agent -t moori-agent:0.1.1 .
```

默认的主服务镜像和 Agent 镜像都包含 Docker CLI 和 Compose 插件。主服务镜像包含控制台与本机执行器，Agent 镜像用于其他 Linux 节点。两类执行器均通过所在节点的 Docker socket 工作。两个镜像均以 `/data` 持久化各自的数据。

Makefile 使用 `IMG_SERVER=moori` 和 `IMG_AGENT=moori-agent` 默认值。`make release-images` 调用 buildx 构建双架构；要把多架构产物推到镜像仓库，明确执行：

```bash
docker buildx build --build-arg VERSION=0.1.1 -f deploy/Dockerfile --platform linux/amd64,linux/arm64 \
  -t REGISTRY/moori:0.1.1 --push .
docker buildx build --build-arg VERSION=0.1.1 -f deploy/Dockerfile.agent --platform linux/amd64,linux/arm64 \
  -t REGISTRY/moori-agent:0.1.1 --push .
```

仅管理远程 Agent 时，可用同一个 Dockerfile 的 `control` 目标构建轻量主服务。该目标只打包主程序和运行时基础文件，并默认关闭本机执行。给轻量镜像使用独立的 `-slim` 标签：

```bash
make image-control VERSION=0.1.1
docker buildx build --build-arg VERSION=0.1.1 -f deploy/Dockerfile --target control --platform linux/amd64,linux/arm64 \
  -t REGISTRY/moori:0.1.1-slim --push .
```

单架构本地验证可使用 `--platform linux/amd64 --load`。体积以当前版本实际构建结果为准。

## 发布验收

执行 [Linux 验收清单](linux-deployment-acceptance.md)，覆盖主服务启动、网关登录、local 和 Agent 执行、Registry、模板、节点监控和恢复。记录源码提交、产物标签和校验和，以及镜像 digest。Agent 发布包的 `sizes.txt` 包含版本和源码提交。实际 Docker 构建、镜像运行和故障演练不能由 Go 编译检查替代。

保留数据库及必要密钥的备份。恢复使用 `moori prepare-restore` 与目标核查流程，参见 [备份恢复](backup-recovery.md)。

## 分支与标签

将已验证的改动推送到 `dev`，合并到 `main` 后，在对应的主分支提交上创建带注解的版本标签（`git tag -a`）并推送。GitHub Release 直接使用标签注解作为发行说明，写明用户可见变化和部署要求。发布前同步更新首页、两个 Compose 示例和控制台生成的 Agent Compose 配置中的后备镜像版本。

GitHub Actions 在向 `main` 或 `dev` 推送时运行测试、浏览器回归、静态检查和构建。推送到 `dev` 或推送正式版本标签时，`docker-smoke` 会使用该次推送对应的提交构建两个镜像，并在本机和远程 Docker 引擎上执行部署验收。正式版本标签的常规检查和 `docker-smoke` 均通过后，流水线才会向 GHCR 推送相应版本的主服务和 Agent 双架构镜像，最后在 GitHub Release 提供 Agent 的双架构安装包、SHA256SUMS 和 sizes.txt。发布前必须通过 `make test`、`make vet` 和 `MOORI_BROWSER_BIN=/path/to/chromium make test-browser`；默认 Go 测试跳过浏览器，不能代替这一项。Compose 纳管改动还需在独立的 Linux Docker 环境核对卷和网络绑定、同机端口切换及失败回退。镜像构建后可在该环境执行 `bash scripts/smoke-multinode.sh moori:0.1.1 moori-agent:0.1.1`，核对两个 Docker 引擎的部署结果。脚本需要 Bash、curl、jq，并会启动临时的嵌套 Docker 引擎；它不使用生产环境。

首次安装使用独立空卷验收。验证首次创建管理员并登录、本机 Docker 可用、远程 Agent 邀请和配对、创建流水线授权、执行部署，以及重启后可读回账号和部署记录。确认新建备份可通过恢复验证。
