# 控制台开发与验证

控制台源码在 [frontend/src](../frontend/src)，Go 主服务提供同源 API 和编译后的页面。布局、业务目录边界和翻译规范见[框架与控制台设计](framework-ui-design.md)。

## 本地开发

从仓库根目录执行。先启动监听 8080 端口的 Moori 测试实例，另开终端运行 Vite。

```sh
pnpm -C frontend install --frozen-lockfile
pnpm -C frontend run dev
```

使用 Vite 输出的本机地址。开发代理将 API 和 WebSocket 请求转给主服务。生产部署直接访问主服务，无需运行 Vite。

## 修改页面

1. 在 `frontend/src/pages/<业务域>` 修改页面及其专用组件。容器列表和详情共用的筛选属于节点资源目录，平台审计和项目权限共用的审计表属于 `shared/audit`。
2. 新增可直接访问的地址时，同时核对 [Solid 路由](../frontend/src/app/routes.ts) 和 [Go 页面入口](../internal/control/web/web.go)。分别验证菜单进入、粘贴地址和刷新。
3. 在 `frontend/src/i18n/locales/json` 同步更新语言资源，再执行 `pnpm -C frontend run generate:i18n`。共享尺寸和颜色取自 `ui/tokens.css`。
4. 列表写操作验证服务端结果和刷新读回。编辑页核对离开确认、失败后保留输入，以及切换节点时清理订阅或轮询。

5. 表格通过 `TableRegion` 使用公共表头和滚动容器，简洁的设置列表使用 `SettingsTable`。长字段限制显示宽度，状态和行内操作保留完整文本，分页控件与表格右边缘对齐。长列表在内容区滚动，表头保持可见，搜索与分页留在滚动区外。
6. 确认和编辑通过 `Modal` 与 `ModalActions` 提供键盘焦点、关闭和按钮布局。确认框的标题说明操作，目标名称和影响各占单独一行。

## 构建与浏览器验证

```sh
make frontend
pnpm -C frontend run test:mock
```

模拟测试启动回环地址上的测试服务和 Chromium，覆盖登录、节点、项目部署、流水线及平台设置。可通过 `MOORI_BROWSER_BIN` 指定浏览器。截图和可打开的浏览页写入 `bin/ui-comparison/`。

| 检查 | 测试入口 |
| --- | --- |
| 桌面与窄屏的页面可达性、权限和登录状态 | [路由场景](../frontend/tests/route-layout.mjs) |
| 确认、取消、失败后重试、Compose 草稿和部署诊断 | [操作场景](../frontend/tests/interaction-review.mjs) |
| 简体中文与英文的长名称、端口、镜像摘要、共享资源与分页 | [表格场景](../frontend/tests/table-layout.mjs) |
| 节点目录、详情、图表布局与分组操作 | [工作区场景](../frontend/tests/workspace-layout.mjs) |

使用 `make test-browser` 核对 Go HTTP 服务和嵌入的前端产物。Docker 写入和远程 Agent 行为按 [Linux 验收清单](linux-deployment-acceptance.md) 运行。
