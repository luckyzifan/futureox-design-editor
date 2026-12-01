# 2026-12-01 macOS arm64 安装包组件清单、桌面会话与 MCP 验收

本报告记录在 macOS Darwin arm64（Apple M2 Pro）上针对 `v0.0.0.1` 已发布 DMG 与当前源码构建的 `darwin-arm64` 本地 release 包执行的组件清单（`#88`）、桌面完整流程（`#85`）、无 `Mcp-Session-Id` 旧包门面回归（`#1419`）、外部 AI 客户端连接（`#84`）以及 33 项细分问题索引对账（`#91`）。

本轮不涉及画布渲染算法改动；渲染门槛 G0–G9 为 `NOT_APPLICABLE`。桌面会话与打包 MCP 脚本均按既有契约带 `--core-cpu-only` 启动，硬件 GPU 在这两条打包验收脚本中为 `NOT_RUN`。`releaseAcceptance` 保持 `not_closed`，`externalClientAcceptance` 保持 `false`。报告不含任何 bearer token、会话 ID 或凭据。

## 1. 主机、工具链与产物身份

| 项 | 值 |
| --- | --- |
| 系统与硬件 | macOS Darwin arm64（Apple M2 Pro） |
| 基线提交 | `1f8046918`（`origin/main`，已包含 `ebbdafaf8`） |
| 工具链 | Node `v24.12.0`、Bun `1.4.0`、`rustc 1.99.1 (58cf8f9c3 2026-10-13)`、Electron `44.7.0`、Chromium `152.0.7977.130`、`@electron/packager 20.3.0` |
| 本机已安装外部客户端 | Claude Code `2.1.304`（`/Users/Apple/.local/bin/claude`）、Kimi CLI `1.47.0`（`/Users/Apple/.local/bin/kimi-cli`，内置 `fastmcp 3.2.4`）、Kimi Code CLI `2.6.1`（`/Users/Apple/.kimi-code/bin/kimi`） |
| 本机未安装外部客户端 | `codex`（`missing_environment`）、`dsh` / DeepSeek Harness（`missing_environment`） |

### 已发布 `v0.0.0.1` macOS arm64 DMG 身份

| 工件 | SHA-256 |
| --- | --- |
| `futureox-design-0.0.0.1-macos-arm64.dmg` | `730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec` |
| 挂载复制后 `.app` 目录树身份 | `adfefdba704948c4fcaa3c4dd70d193c73a8c1fc4962ba5aece704c5f5d2a93b` |
| `Contents/MacOS/futureox-desgin` | `ef2cd1ef86de5becb4d6446463d337a8927da1b88596d8002e76e6aea3ceb09e` |
| `Contents/Resources/app.asar` | `14e71949269184e4ae92422062e2301bd66f06523ffa6773da3b2bd7ae8b4555` |
| `Contents/Resources/sidecar/futureox-design-desktop-backend` | `730a40595465b144d581405a0df06a57259d9699c99c7d928bcd407e22450ee0` |

### 当前工作区 `package:local`（`futureox-desgin-darwin-arm64`）身份

| 工件 | SHA-256 |
| --- | --- |
| 目录包整体身份（`futureox-release-tree-v2`） | `f81d2ad6d2a8ae1b3b088160503ccc80e469b0153825d963e7a5ceaa6d033a3e` |
| `Contents/MacOS/futureox-desgin` | `6c7bfa625e72ad31e564b262c916aa6a9d5b88f570dea195dec52255e9c6305d` |
| `Contents/Resources/app.asar` | `c5009b0c2e4a455bb235c87446ff589957e05eb1b541df49d0fdd5896b1b8624` |
| `renderer/kernel/design_kernel_bg.wasm` | `8bb8ff480f4b35e23d0bd0acf61685c03bee51eb0a1ffb00c92f508f11118e5a` |
| `sidecar/futureox-design-desktop-backend` | `03d0348c9b49c8f6b0ff9e0b7ee4af00b5020bed99c795216b42d28f0715c7a3` |
| `bin/design-render` | `962baa553e854eca9a5d194248e92f265d3dea717dc8cae82c341f6441702f8f` |
| `bin/design-prepare` | `ae016375806db9b253293a580e432b3510746c36068b9f4c0380e2feaf2592c0` |
| `bin/futureox-design-agent` | `bd46d8d3322ebd8a2c28de356791ad5f1dfac42a9fbfd8618541957da1b76d81` |
| `bin/futureox-sketch-font-outlines` | `cba9c122586a9236ee8bb119d7a3b81ec0aa14c4750015670840023f0f3918a4` |

### 本轮改动文件摘要

| 文件 | SHA-256 | 说明 |
| --- | --- | --- |
| `frontend/design-desktop/src/automation-bridge.mjs` | `58e57bc3255cd91c2989250967609fc77e24fae10fbf4439b3eb83f3488ef985` | 为 `preview.capture` 及导出方法提供 `60_000 ms` 超时预算，普通元数据查询保持 `15_000 ms`；`close()` 清理状态防抖定时器并兼容精简 `webContents` |
| `frontend/design-desktop/scripts/release-desktop-session.mjs` | `f39176583b655b00c457c957618dd93d6b9bd2dba746be8067d96a4eed0f811f` | 当原 DMG 已被宿主其他会话挂载导致 `hdiutil attach` 返回 `Resource busy`（`资源忙`）时，在验收输出目录内生成并校验只读私有镜像副本后再挂载；退出时以 `stopTestTree` 回收整个进程组 |
| `frontend/design-desktop/test/packaged-local-mcp.mjs` | `913e9812cf44ab4da035c786d607d6ae3b67c0aa109a9fb99298551c0e5deb5c` | macOS 使用 `/private/tmp` 短临时根避免 `v0.0.0.1` 超出 Darwin 104 字节 `sun_path` 上限；改用异步外部客户端执行器并通过 `closeTestElectron` 清理进程组 |
| `frontend/design-desktop/test/runtime/external-mcp-live.mjs` | `830fdfebadeccae1de5c142fef6ce7c66727af23f4210a8c41b7083885f2a8d7` | 新增基于 `spawn` 的异步运行器 `runLiveExternalClientsAsync` / `verifyOldConfigAfterRevokeAsync` / `verifyCodexAfterRevokeAsync`，避免阻塞 Playwright CDP 事件循环导致新建渲染 Worker 卡在 `waitForDebuggerOnStart` |
| `frontend/design-desktop/test/automation-bridge.test.mjs` | `6b1869710aea51c0b01037ae92b82ce2de7475a3780cec47d20bf58c45b5ed00` | 补充 15s 普通查询与 60s 截图/导出超时分离单测 |
| `frontend/design-desktop/test/external-mcp-live.test.mjs` | `1aa60466ae8d0313533d4f5c4a9d4b5706f3f6d0a9ff29cc74975274f27e0258` | 补充异步客户端运行期间事件循环保持畅通与撤权校验单测 |
| `frontend/design-desktop/test/release-session.test.mjs` | `a355ae1cd2c9f020d89cd7b3a14937176aef79a40ac54ee63f513134109804ef` | 补充 `attachMacDmgReadonly` 忙镜像私有副本回退与哈希失配拒绝单测 |

---

## 2. `#1419`：macOS arm64 上验证 `Mcp-Session-Id` 兼容与当前门面闭合（Closes #1419）

1. 单测校验：`node --test frontend/design-desktop/test/packaged-http-facade.test.mjs`，3 项全部通过（缺 `Mcp-Session-Id` 时记录包失败并继续探测后续步骤；有会话头时携带头且不泄露到输出）。
2. 在 macOS `arm64` 上发现并修复 `packaged-local-mcp.mjs` 对 `v0.0.0.1` 旧包的宿主机路径边界：macOS 默认 `os.tmpdir()`（`/private/var/folders/.../T`，56 字节）加上 `fxm-XXXXXX/design-automation-XXXXXX/bridge.sock` 达到 104 字节，触发 `v0.0.0.1`（早于 `UNIX_SOCKET_PATH_CAPACITY` 回退修复）的 Unix 域套接字 `bind` 失败，导致授权按钮点击后连接配置保持禁用。脚本在 `darwin` 上将隔离临时根固定到 `/private/tmp`（60 字节套接字路径）后，`v0.0.0.1` DMG 与本地新包均正常完成只读与读写授权。
3. 对 `v0.0.0.1` macOS `arm64` DMG 内可执行文件运行 `node frontend/design-desktop/test/packaged-local-mcp.mjs <dmg_app_exec> --live-clients --clients`：
   - **退出码 `0`**。
   - stdio：只读 39 个工具、全授权 147 个工具；`png: true`、`undo: true`、`revoked: true`。
   - HTTP 门面：`unauthenticated.status: 401`；`initialize.status: 200`（`mcpSessionIdPresent: false`）；`sessionStatus: "failed"`，`sessionFailure: "此包的 initialize 没有 Mcp-Session-Id"`，`httpSessionAccepted: false`；未中断后续探测，完整记录 `initialized: 202`、`eventStream: 405`（`Allow: POST`，`-32601`）、`tools: 8`（含 `get_selection`）、`getMetadata: 200`（`fileKeyIgnored: true`）、`getMetadataNode: 200`、`getDesignContext: invalid_params`、`useFigma: plugin_host_unavailable`。
4. 对当前工作区 `package:local`（`futureox-desgin-darwin-arm64`）可执行文件运行同一命令：
   - **退出码 `0`**。
   - stdio：只读 40 个工具、全授权 148 个工具；`png: true`、`undo: true`、`revoked: true`。
   - HTTP 门面：`unauthenticated.status: 401`（`WWW-Authenticate: Bearer`）；`initialize.status: 200`（`mcpSessionIdPresent: true`，会话 ID 未写入输出）；`httpSessionAccepted: true`；`eventStream.status: 200`；`tools: 50`（含 `get_selection`）；`getMetadata.pageId: "0:1"`；`getDesignContext: format "react-tailwind", mentionsCard: true`（`htmlCss: true`）；`useFigma: isError false`（`sameBatchXY: true`）。

`#1419` 已在 Linux `x64`（`ebbdafaf8`）与 macOS `arm64` 双平台实包复核闭合，本 PR 标记 `Closes #1419`。

---

## 3. `#84`：截图超时根因修复与 macOS 安装包外部客户端实测（Refs #84）

### 根因与修复

1. **桥接层超时分层（`automation-bridge.mjs`）**：冷启动便携 WASM 及复杂页面 CPU 光栅导出可能超过原 `15_000 ms`。新增 `CAPTURE_EXPORT_TIMEOUT_MS = 60_000` 专用于 `preview.capture`、`raster.export`、`vector.export`、`vector.exportArtifact`、`document.export`、`sketch.export`、`clipboard.export`、`code.export`、`app.export` 及 `export.*`；普通轻量查询与编辑仍保持 `REQUEST_TIMEOUT_MS = 15_000`。
2. **Playwright CDP 事件循环死锁根因（`external-mcp-live.mjs` + `packaged-local-mcp.mjs`）**：
   - 修复前复现：在 `v0.0.0.1` DMG 上 Kimi CLI 的 `design_preview_capture` 稳定在 15s 报 `TIMEOUT`（`Automation request timed out`）；仅将桥接层提至 60s 后，同一调用在本地新包上改为卡满 60s 报 `Request timed out; a dispatched mutation may already have committed`，而 `runLiveExternalClients` 返回后宿主脚本自身的 `design_preview_capture` 立即在百毫秒内通过。
   - 根因：`packaged-local-mcp.mjs` 通过 Playwright `_electron.launch` 挂载 CDP 会话（自动对新建 Worker 启用 `Target.setAutoAttach` + `waitForDebuggerOnStart: true`）。首次执行 `preview.capture` 时渲染进程拉起新的 CPU 光栅 `Worker`，Chromium 会暂停该 Worker 等待 Playwright 事件循环回发 `Runtime.runIfWaitingForDebugger`。原 `runLiveExternalClients` 使用同步 `spawnSync` 阻塞了 Playwright 所在的 Node 事件循环，导致 Worker 一直停在调试器挂起点直至超时。
   - 修复：`external-mcp-live.mjs` 提供基于异步 `spawn` 的 `runLiveExternalClientsAsync` / `verifyOldConfigAfterRevokeAsync` / `verifyCodexAfterRevokeAsync`，由 `packaged-local-mcp.mjs` 异步 `await` 调用。

### macOS arm64 两个实际包上的外部客户端实测矩阵

| 客户端 | 本机版本 | 目标包 | 握手 | 读取 | 编辑 | 截图 (`preview.capture`) | 撤销 (`history.undo`) | 停用后旧配置 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | `2.1.304` | `v0.0.0.1` DMG | `passed` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |
| Claude Code | `2.1.304` | `package:local` | `passed` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |
| Kimi CLI | `1.47.0` | `v0.0.0.1` DMG | `passed` (147) | `passed` | `passed` | `passed` | `passed` | `rejected` |
| Kimi CLI | `1.47.0` | `package:local` | `passed` (148) | `passed` | `passed` | `passed` | `passed` | `rejected` |
| Kimi Code CLI | `2.6.1` | 两个包 | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |
| Codex CLI | 未安装 | 两个包 | `missing_environment` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `missing_environment` |
| DeepSeek Harness | 未安装 | 两个包 | `missing_environment` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |

- Kimi CLI `1.47.0` 在 `v0.0.0.1` DMG 与 `package:local` 两个安装包上均达到 `status: "tools_passed"`（握手、读取、编辑、PNG 截图、撤销五步全通过，停用自动化后复测 `kimi-cli mcp test` 被拒绝：`Design backend unavailable or failed`）。
- 因本机未安装 `codex` 与 `dsh`、Claude Code 健康检查不含无模型工具调用、且正式签名新包尚未发布，`externalClientAcceptance` 保持 `false`，`#84` 保持开放（`Refs #84`）。

---

## 4. `#88`：`darwin-arm64` 组件与许可清单校验（Refs #88）

1. **源码构建输入对照**：
   ```bash
   node frontend/design-desktop/scripts/release-component-inventory.mjs
   ```
   退出码 `0`。`environment: "darwin/arm64"`，`traceableThirdPartyComponents: 316`，四个平台加 `wasm32` 的第三方 Rust crate `278 / 278` 全部具备许可文本（`rustGaps: []`，含 `objc2` / `block2` 系列 8 个 macOS crate），生产 JS 包 `16 / 16` 可追溯，开发依赖 `204` 项与分发清单隔离。
2. **实际 `darwin-arm64` 目录包字节核验**：
   ```bash
   (cd frontend/design-desktop && CARGO_BUILD_JOBS=2 bun run package:local)
   node frontend/design-desktop/scripts/release-component-inventory.mjs \
     --release-dir=frontend/design-desktop/release/local/futureox-desgin-darwin-arm64 \
     --require-package
   ```
   - **退出码 `0`**，`packageProblems: []`，**许可与分类缺口 `0`**。
   - 包内普通文件 `801` 个，含 `app.asar` 条目共 `1033` 项，全部重新哈希核对通过。
   - Electron `44.7.0` 运行时 `258` 个文件（主框架 Mach-O SHA-256 `a89b80a2410a03d085c623acedd0ef9fcfb1ab6e989d660bd07c00fafc044507`，`electron-runtime-notices/LICENSE` 与 `LICENSES.chromium.html` 齐全）。
   - 本包 `aarch64-apple-darwin` + `wasm32` 第三方 Rust crate **`242 / 242`** 全部对上包内 notice；编译期 proc-macro `13` 项；不在本包二进制图中的 lock 包 `102` 项。
   - 原生 Mach-O 二进制 **`5` 个**（`futureox-design-desktop-backend`、`design-render`、`design-prepare`、`futureox-design-agent`、`futureox-sketch-font-outlines`）全部映射到项目 MIT `LICENSE`；WASM `6` 个；字体 `23 / 23`；图标 `17 / 17`；`color-fixtures` `3 / 3`（含 `PROVENANCE.json`）；验证页泄漏 `0`；开发依赖泄漏 `0`；未分类文件 `0`。
   - 仅剩的非阻断状态项为 `signature_file_present_not_verified` 以及本机未构建的 `linux-x64`、`win32-x64`（`releaseAcceptance: "not_closed"`）。待新签名版本统一产出三平台正式包清单前，`#88` 保持 `Refs #88`。

---

## 5. `#85`：macOS arm64 桌面会话验收（Refs #85）

### 脚本修复

本机宿主机此前已将 `futureox-design-0.0.0.1-macos-arm64.dmg` 挂载在另一路径，首次运行 `release-desktop-session.mjs` 时 `hdiutil attach -mountpoint` 因 macOS DiskImages 同一镜像不可重复直接挂载而报 `hdiutil: attach failed - 资源忙`。`attachMacDmgReadonly` 现于直接挂载失败时在隔离输出目录内复制只读私有镜像副本、先核对 SHA-256 与已验证安装包完全一致后再只读挂载，结束后卸载并清理临时镜像副本，不触碰宿主机已有挂载；`closeApp` 统一经 `stopTestTree` 回收进程组，避免 macOS Dock 残留进程影响关闭重开。

### 实测结果（`v0.0.0.1` DMG 与本地 `package:local` 目录包）

| 检查项 | `v0.0.0.1` macOS arm64 DMG | 当前源码 `package:local` (`darwin-arm64`) |
| --- | --- | --- |
| 退出码 | `0` | `0` |
| `packageFlow` | `executed_unsigned_release` | `executed_unsigned_release` |
| `releaseAcceptance` | `not_closed` | `not_closed` |
| 安装方式 | `hdiutil` 只读挂载 + `ditto` 复制（`macos_dmg_copied`） | `directory_copy` 到独立安装前缀 |
| 隔离配置来源 | `private-home`（`CFFIXED_USER_HOME`） | `acceptance-profile` |
| 打开方式 | `native_open_file_event` | `native_open_file_event` |
| 沙箱与安全项 | `isPackaged: true`, `sandbox: true`, `contextIsolation: true`, `webSecurity: true`, `nodeIntegration: false`, `chromiumSandbox: true` | 同左 |
| 12 步桌面旅程 | **12 / 12 `passed`**（缩放 `1 -> 1.25`、改名、撤销、`已自动保存到工作副本`、关闭重开、原生导出拒绝原件路径后写出独立 `FXDK` `.fd` 并经 sidecar 复核 3 图层） | **12 / 12 `passed`**（同左） |
| 只读原件保护 | `docs/branding/futureox-desgin.fd`（SHA-256 `19c5306e4eb304e20288eb13d6caba11be4e63dc6e24f0d084da93d82bdbf66d`）及隔离副本前后字节与目录名单完全不变 | 同左 |
| 签名与公证 | `signature.status: "failed"`（无 Developer ID 签名与公证）；Windows Authenticode `blocked` / `NOT_RUN` | 同左 |

因 Developer ID 签名公证与多平台签名安装器尚未在新 tag 上执行，`#85` 保持 `Refs #85`。

---

## 6. `#91`：33 项细分问题当前状态对账（Refs #91）

截至 2026-12-01 对 GitHub 远端 `#58`–`#90` 共 **33** 个子问题的逐项核对结果：**已关闭 `29` 项，仍开放 `4` 项（`#59`、`#84`、`#85`、`#88`）**。

| Issue | 当前状态 | 关闭时间 (UTC) | 标题 |
| --- | --- | --- | --- |
| #58 | CLOSED | 2026-11-11T06:52:20Z | `[P1][渲染] 连续缩放时画面交接闪烁` |
| #59 | **OPEN** | — | `[P1][渲染] 连续放大时旧预览拉伸导致严重模糊` |
| #60 | CLOSED | 2026-11-11T06:38:27Z | `[P1][渲染] 3200% 缩回低倍率时出现空白或灰色缺口` |
| #61 | CLOSED | 2026-11-30T09:50:53Z | `[P1][交互] 缩小后立即大幅平移时内容跟不上输入` |
| #62 | CLOSED | 2026-11-11T07:29:36Z | `[P1][性能] 20082 节点 FIG 缩小平移后精修仍约 2.2 秒` |
| #63 | CLOSED | 2026-11-11T05:19:04Z | `[P1][性能] FIG 松手提交仍出现 141–275ms 长任务` |
| #64 | CLOSED | 2026-11-18T14:54:32Z | `[P1][交互] 大图片旋转不跟手且停手后仍需秒级收敛` |
| #65 | CLOSED | 2026-11-18T14:33:35Z | `[P2][交互] 117 素材旋转后的精修等待仍接近 1 秒` |
| #66 | CLOSED | 2026-11-11T05:42:29Z | `[P1][性能] 117 在 3200% 下整屏清晰仍需约 8.55 秒` |
| #67 | CLOSED | 2026-11-11T14:34:32Z | `[P1][性能] 密集拓扑视口首次精修仍有 10–18 秒长尾` |
| #68 | CLOSED | 2026-11-11T05:13:54Z | `[P1][性能] 拓扑精修中改向再返回出现延迟回退` |
| #69 | CLOSED | 2026-11-11T05:00:21Z | `[P1][性能] 完整拓扑当前视口精修仍需约 100 秒` |
| #70 | CLOSED | 2026-11-13T12:04:37Z | `[P2][性能] 完整源快照与加载阶段仍有约 13.8 秒成本` |
| #71 | CLOSED | 2026-11-29T03:20:17Z | `[P2][性能] 局部瓦片编译仍反复处理 8–10 万节点上下文` |
| #72 | CLOSED | 2026-11-30T13:54:29Z | `[P2][性能] 完整拓扑批绘后仍有约 82 万次 GPU draw` |
| #73 | CLOSED | 2026-11-11T08:18:58Z | `[P2][内存] 密集拓扑的 GPU 纹理峰值增长需要闭合归因` |
| #74 | CLOSED | 2026-11-18T04:16:46Z | `[P2][架构] 抽离 GPU 渲染器中的资源生命周期管理` |
| #75 | CLOSED | 2026-11-13T12:04:32Z | `[P2][架构] 集中缩放精修调度策略并去除重复状态判断` |
| #76 | CLOSED | 2026-11-10T16:55:51Z | `[P2][架构] 统一两套 Surface 的预览与清晰帧交接契约` |
| #77 | CLOSED | 2026-11-11T06:11:42Z | `[P2][格式] FIG 非默认图片平铺参数导致整文件拒绝导入` |
| #78 | CLOSED | 2026-11-11T07:24:53Z | `[P2][格式] 含 VARIABLE_SET 的 FIG 仍整文件拒绝` |
| #79 | CLOSED | 2026-11-11T08:04:47Z | `[P2][字体] 真实 FIG 中 Poppins、ABeeZee、Inter 未匹配字体` |
| #80 | CLOSED | 2026-11-12T05:20:17Z | `[P2][保真] Sketch 半透明深色混白底与原生输出明显不同` |
| #81 | CLOSED | 2026-11-14T10:28:52Z | `[P2][排版] Palette examples 海报标题由原生三行变为四行` |
| #82 | CLOSED | 2026-12-01T01:05:14Z | `[P2][保真] USWDS colors 页面文字附近像素差异仍超筛查线` |
| #83 | CLOSED | 2026-11-14T03:05:04Z | `[P2][保真] multi-use-bitmap 半倍缩放仍有 1.05% 像素超差` |
| #84 | **OPEN** | — | `[P2][MCP] 用实际安装包闭合外部 AI 客户端连接验收` |
| #85 | **OPEN** | — | `[P2][发布] 当前正式 release 包缺少完整桌面流程验收` |
| #86 | CLOSED | 2026-11-30T18:19:37Z | `[P2][存储] 自动保存的异常退出与存储失败恢复尚未闭合` |
| #87 | CLOSED | 2026-11-10T01:37:47Z | `[P2][开源] 补齐自有代码顶层 LICENSE 与 crate 许可元数据` |
| #88 | **OPEN** | — | `[P2][发布] 按实际 release 包生成完整组件与 notice 清单` |
| #89 | CLOSED | 2026-11-25T05:05:38Z | `[P2][开源] 核对拟公开测试素材与参考图的逐文件来源` |
| #90 | CLOSED | 2026-11-10T01:57:12Z | `[P2][发布] 闭合 Linux 随包 FFmpeg 的构建来源与对应源码` |

---

## 7. 自动化测试与未运行边界

### 已执行命令与结果

- `(cd frontend/design-desktop && bun run build:host)`：通过（退出码 `0`）。
- `node --test --test-concurrency=4 frontend/design-desktop/test/*.test.mjs`：**617 项中 613 通过、0 失败、4 跳过**（`12607.2 ms`）。注：以默认高并发全量并发启动时，`design-agent-host.test.mjs` 曾因 80+ 进程争用出现 1 次子进程启动超时，单独复跑 8/8 通过，限流并发 4 全套 0 失败。
- `node --test frontend/design-desktop/test/packaged-http-facade.test.mjs`：3 项通过、0 失败。
- `node --test frontend/design-mcp/test/figma-http.test.mjs`：13 项通过、0 失败。
- `node frontend/design-desktop/scripts/release-component-inventory.mjs`（源码侧）及 `--release-dir=frontend/design-desktop/release/local/futureox-desgin-darwin-arm64 --require-package`（包字节侧）：均退出 `0`，包内许可与分类缺口 `0`。
- `node frontend/design-desktop/scripts/release-desktop-session.mjs`（`v0.0.0.1` macOS DMG 与 `package:local` 目录包）：均退出 `0`，12 步全 `passed`。
- `node frontend/design-desktop/test/packaged-local-mcp.mjs <exec> --live-clients --clients`（`v0.0.0.1` macOS DMG 与 `package:local` 目录包）：均退出 `0`。

### 未运行 / 保持开放项

| 项 | 状态 |
| --- | --- |
| Codex CLI、DeepSeek Harness (`dsh`) 在 macOS 安装包上的六步连接 | `NOT_RUN`（本机未安装对应 CLI） |
| Claude Code 无模型工具调用与 Kimi Code CLI `2.6.1` 无模型 MCP 握手 | `NOT_RUN`（客户端 CLI 未暴露对应无模型传输入口） |
| macOS Developer ID 签名与 Apple 公证（Notarization） | `NOT_RUN` |
| Windows Authenticode 签名及 `.msi` / `.exe` / `.pkg` / `.rpm` 系统安装器启动 | `NOT_RUN` |
| 新签名 Release Tag 下的 Linux / macOS / Windows 三平台同步随包清单归档 | `NOT_RUN` |
| 打包验收脚本内的硬件 Metal GPU 渲染门禁（G0–G9） | `NOT_APPLICABLE` / `NOT_RUN`（脚本固定 `--core-cpu-only`） |

## 同日晚间按已发布的 DMG 复测

重新下载 GitHub Release `v0.0.0.1` 的 arm64 DMG，SHA-256 为 `730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec`，与 Release 资产摘要相同。用 `release-desktop-session.mjs` 安装至隔离目录，随后向 `packaged-local-mcp.mjs --live-clients --clients` 提供这份安装实际生成的可执行文件。两个脚本均以 0 退出。

| 议题 | 本轮观测 | 剩余验收 |
| --- | --- | --- |
| #84 外部客户端 | `codex-cli 0.171.0-alpha.13.2` 与 Kimi CLI 完成握手、读取、新建、PNG 截图、撤销。停用后各自的旧配置都被拒绝。Claude Code 握手成功。 | Claude Code 的读写、截图、撤销和撤权，以及 DSH 等客户端的完整会话。旧 DMG 的 HTTP 初始化仍未提供会话 ID。 |
| #85 桌面流程 | 12/12 项通过，含打开、编辑、撤销、自动保存、重开、原生导出与原件摘要核验。 | 安装包签名核验返回 `failed`，Windows 安装和签名验收仍缺。 |
| #88 随包许可 | 核对已发布三平台的逐组件清单。macOS 包有 `block2` 等许可文本缺口，Linux 和 Windows 包均有 `profiling`、`spirv` 许可文本缺口。 | 需用实际分发字节验证补齐后的许可文本。 |
| #91 分项索引 | GitHub 正文已按 33 个子 issue 的实时状态更新。#89 的清单补丁合入后，29 项已关闭。 | #59、#84、#85、#88 继续开放。 |

桌面报告 SHA-256 为 `2d12e17b321821a7b4e710b054830c69ab6bf2886f566ddc9b7a9c33737feda9`。外部客户端运行输出 SHA-256 为 `d45bac3a30661416e293dc89c83d652eca7f3b2858474fd381a770014945fd0b`。
