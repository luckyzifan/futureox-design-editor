# 2026-12-03 macOS Release 安装包组件与 Notice 全量溯源、真实桌面全流程与外部 MCP 客户端闭合验证

## 1. 环境、基线与构建工具链

- **日期**：2026-12-03
- **宿主系统与架构**：macOS 26.3（Build `25D125`），`darwin` / `arm64`（Apple Silicon，硬件 Metal / WebGPU，`devicePixelRatio = 2`，测试视口 `1440×900`）
- **基线源码**：`origin/main` `aade2ae8b3115d5d48da032654a7480e54f36f6c`（验证分支 `fix/release-package-notice-mcp-acceptance-84-85-88`）
- **构建 Profile**：`--release`（`build-web.py` `wasm32-unknown-unknown --release` + `wasm-opt`、Vite 生产构建、`cargo build --release` 原生二进制、`@electron/packager` 正式打包，非 `desktop-dev` 或 Vite dev server）
- **工具链版本**：
  - Electron Runtime：`44.7.0`（Chromium `152.0.7977.130`，内置 Node `24.21.0`）
  - `@electron/packager`：`20.3.0`
  - Host Node：`v24.12.0`
  - Bun：`1.4.0`
  - Rust：`rustc 1.99.1 (58cf8f9c3 2026-10-13)`
  - 本机已安装外部 AI CLI：`claude` `2.1.304`（`/Users/Apple/.local/bin/claude`）、`kimi-cli` `1.47.0`（`/Users/Apple/.local/bin/kimi-cli`）、`kimi` `2.6.1`（`/Users/Apple/.kimi-code/bin/kimi`）；`codex` 与 `dsh` 本机未安装（`NOT_INSTALLED`）

---

## 2. 本轮构建产物与核心组件 SHA-256

基于修复后的分支源码执行 `node scripts/build.mjs --release && node scripts/package.mjs && node scripts/verify-package.mjs`（`38/38` 项打包门禁全部通过），生成的 `futureox-desgin-darwin-arm64` 安装包目录与压缩归档哈希如下（构建后临时大体积产物已按仓库规范清理）：

| 产物 / 包内路径 | 字节数 | SHA-256 |
| --- | ---: | --- |
| 包目录树身份（`packageIdentitySha256`，801 文件） | — | `a58a512bb4373be26ec8131786a38a2680e5b6566b96137f83444987a00bd080` |
| 归档包 `futureox-design-macos-arm64-release.zip`（`ditto`） | — | `e85e696ff6e844dd4fe5deba89a7cd628f93219c163e22372e3f81b0c6e069c8` |
| `package-verification.json` | — | `72d9e73d743078a645e0f434795ea38c08bd57dd13f721399b40c206edbf0382` |
| `Contents/MacOS/futureox-desgin`（主可执行文件） | 33,968 | `6c7bfa625e72ad31e564b262c916aa6a9d5b88f570dea195dec52255e9c6305d` |
| `Electron Framework`（`44.7.0` Mach-O） | 201,521,024 | `e6bb884f10a1562652c5f0ba3c86ba04be78f9c177d5d86059f675116d08f4bc` |
| `Libraries/libffmpeg.dylib`（Chromium 内置媒体库） | 2,317,968 | `0d3fadbc39f99b01b26079e0f1f4108c7c5951ea5da52f5d18d292b92a9b0933` |
| `Contents/Resources/app.asar` | 109,145,685 | `fd9605d86003beb8282cc73702f900a3441635d97a575933e83c0f6076950c2d` |
| `app.asar/renderer/kernel/design_kernel_bg.wasm` | 44,323,818 | `03c5faeca04a9af662260961ac5809e707e8cde2cbffb0931465e51987bfa5f3` |
| `app.asar/renderer/assets/index-CJNgstry.js` | — | `e325513189e5584f787d33285c34db859a9e1b5bc99594d8b58223bfb41efd87` |
| `app.asar/src/main.mjs` | — | `d2b6442c0e622b32de9e6c93fe61b5b4a9395fcdf0d6dac73209895f2a04ed37` |
| `app.asar/src/preload.cjs` | — | `bd5847588328ce9a89a9fa3f5345ad9fed33f4dfdf11fa2bc45133c8509b50f4` |
| `sidecar/futureox-design-desktop-backend`（Mach-O） | 56,225,344 | `34ae0bd65ab9561e02d72a76e1138c21e454fb61fd6cd0b8159dc69d62ace094` |
| `bin/design-render`（Mach-O） | 48,133,280 | `5e4925bf87fc2f8359b927cecafea6129ada19ff94bba8fccdbe054773f6d0ac` |
| `bin/design-prepare`（Mach-O） | 45,292,720 | `d372f14f8506a9d2d079d56e95e744c8baa47ec391522bdc7dfe820cac1b52a6` |
| `bin/futureox-design-agent`（Nomi AI CLI / Agent Mach-O） | 5,810,928 | `4f5c2fdd68cdee5163c101d76af3b04bb70f6bfa49ed63111ad125ad945f7aba` |
| `bin/futureox-sketch-font-outlines`（Mach-O） | 82,256 | `a2a43f76bd8cee4b944aa505d140b07361409bfa795a81dee0a6faa864ce7372` |
| `design-mcp/src/cli.mjs`（包内解包 MCP 入口） | — | `3eecb2294be89a776000de6cbed0cde2045644cacc9eddf38c059d365e41f7d3` |
| `design-mcp/src/figma-cli.mjs`（包内解包 Figma MCP 入口） | — | `87f3974bf9136fc09596b0a4b03d46adcaed3c3db5afc7b59fa64ce6db96b1ba` |
| `design-mcp/src/figma-facade.mjs`（包内解包 Figma Facade） | — | `1c30c0bd0024896624e905ce38ee8511d6c211fa7df7e5e6508333ed3b24541f` |

---

## 3. 本轮发现并修复的真实缺陷与溯源缺口

1. **打包后 `.fig` 导出被宿主 `will-download` 白名单拦截（生产缺陷）**：
   - 根因：`App.tsx` 的 `generateFigExport()` 通过 Blob 下载触发 `.fig` 保存，但 `frontend/design-desktop/src/main.mjs` 的 `will-download` 扩展名白名单漏掉了 `'.fig'`，导致打包后的 Electron 应用拦截下载并弹出被拒绝提示。
   - 修复：在 `src/main.mjs` 的下载后缀白名单中加入 `'.fig'`（保留完整原生保存对话框与字节上限防护），并在 `test/main.test.mjs` 补充单测。
2. **`#1664` 引入的打包校验与菜单单测回归**：
   - 根因：`7ebedc98c` 在 `preload.cjs` 新增 `setSketchSmartLayoutPause`，并在 `main.mjs` 新增默认禁用的 `Pause Smart Layout` 勾选菜单项（`click: item => { item.checked = ... }`），未同步 `test/preload.test.mjs` 与 `test/main.test.mjs`，导致 `verify-package.mjs` 在 `aade2ae8b` 上直接报错退出 `1`。
   - 修复：`src/main.mjs` 对 `if (item)` 判空保护，同步更新 `test/preload.test.mjs` 与 `test/main.test.mjs`，桌面端全部单测（`644 pass, 5 skipped, 0 fail`）恢复全绿。
3. **离线 Electron 打包缓存自动校验复用**：
   - 根因：未显式传入 `ELECTRON_ZIP_DIR` 时，`package.mjs` 委托 `@electron/get` 联网拉取 GitHub Release 易触发 `ETIMEDOUT`，即便本机 `~/Library/Caches/electron` 已存在官方 zip。
   - 修复：`scripts/package.mjs` 自动扫描本地缓存目录并用 `electron/checksums.json` 强校验 SHA-256 后直接复用；测试桩环境无 `electron` 依赖时优雅降级。
4. **Issue `#88` 打包字体版本/上游 URL 与 Notice 清单缺口**：
   - 根因：`aade2ae8b` 包内 23 项字体条目全部 `version: null`，其中 `abeezee/*`、`dejavu/*`、`inter/*`、`poppins/v2.000/*` 与 `NotoSansSC-*.ttf` 共 14 项缺少上游 `https://` URL（退化为仓库相对路径）；`inter/sources.json` 未覆盖 4 个 Inter `4.1` 静态字重且位于 `v3.19/` 父目录；`THIRD_PARTY_NOTICES.md` 漏列 ABeeZee、DejaVu、Inter 4.1、Poppins 2.000 及 `#1607` Nomi AI 模块，并残留过时的 `objc2`/`block2` 缺失声明。
   - 修复：补齐 `abeezee/sources.json`（`1.003`）、`dejavu/sources.json`（`2.37`）、`inter/sources.json`（`4.1` + `3.19`）、`poppins/sources.json`（`4.004`）与 `fonts/source.json`（`2.004-H2`）；升级 `release-component-inventory.mjs` 与 `release-package-bytes.mjs` 递归解析字体清单、校验 `referenceNotices`（`desigma`、`nomi-ai`）并显式标注跨平台二进制 `NOT_RUN_ON_MACOS_HOST`；同步更新 `THIRD_PARTY_NOTICES.md`。
5. **Issue `#84` `--installed-session` 目录包状态绑定**：
   - 根因：`test/packaged-local-mcp.mjs` 仅接受 `'matched_release_verification'`（镜像/安装包状态），拒绝了 `release-desktop-session.mjs` 为已验证 `--release` 目录包写入的 `{ status: 'passed', profile: 'release' }`。
   - 修复：允许 `matched_release_verification` 或 `status === 'passed' && profile === 'release'`，并补齐 `figma-cli.mjs` stdio 全链路、默认画布裁剪 `get_screenshot`（`contentsOnly: false`）与真实 GUI 状态回显断言。

---

## 4. Issue `#88` 实际 Release 包组件与 Notice 清单验证结果

执行命令：

```bash
node frontend/design-desktop/scripts/release-component-inventory.mjs \
  --release-dir=/path/to/futureox-desgin-darwin-arm64 \
  --require-package \
  --write-report=/path/to/inventory-after.json
```

退出码：`0`（`packageProblems: []`，`unclassified: 0`）。按实际包字节统计的 **314 项包内分发组件** 100% 具备非空 `version`、`source`、`license`、`sha256` 与包内 `notices` 许可证正文绑定：

| 组件类别 | 包内数量 | 溯源完整性 | 说明 |
| --- | ---: | --- | --- |
| Electron / Chromium Runtime | 1（含 258 个框架文件） | 100%（`44.7.0`） | 随包附带 `electron-runtime-notices/LICENSE` 与 `LICENSES.chromium.html`（20,115,518 B） |
| 随包分发 Rust Crates | 242（全平台目标共 278） | `242/242`（全目标 `278/278`） | `Contents/Resources/cargo-notices/` 含完整上游许可证正文；`13` 个纯构建期 crate 已排除 |
| 随包分发 npm 运行时包 | 17 | `17/17` | `renderer/licenses/` 全覆盖；`204` 个 `devDependencies`（`vitest`、`playwright`、`typescript`、`vite` 等）明确隔离，`javascriptDevelopmentLeaked = 0` |
| 原生 Mach-O 二进制 | 5 | `5/5` | `futureox-design-desktop-backend`、`design-render`、`design-prepare`、`futureox-design-agent`、`futureox-sketch-font-outlines` |
| WASM 模块 | 6 | `6/6` | `design_kernel_bg.wasm` + `splash_glyph_bg.wasm` + 4 个 `@jitl/quickjs-wasmfile-*`（`0.32.0`） |
| 打包字体条目 | 23（对应 21 个源 `.ttf`） | `23/23` | 全部绑定精确版本号、上游 `https://` URL、SHA-256 与随包 `OFL.txt` / `COPYRIGHT.txt` |
| 一方品牌图标与色彩夹具 | 17 图标 + 3 色彩夹具 | `20/20` | 绑定 `project-license/LICENSE` 与 `PROVENANCE.json` SHA-256 |
| 衍生/参考归属声明 | 2（`desigma`、`nomi-ai`） | `2/2` | `desigma-MIT.txt` 与 `nomi-ai-MIT.txt` 字节哈希严格一致 |
| 跨平台二进制运行边界 | `linux-x64`、`win32-x64` | 确定性锁文件审计 | 在 macOS 宿主上显式标记 `runtimeExecution: "NOT_RUN_ON_MACOS_HOST"`，`vendorFfmpeg: "absent"`（macOS 不随包分发 GPL FFmpeg） |

此外，在干净提交上运行独立伴随 Notice 生成器与校验器（`release-notice-companion.test.mjs` 及 `release-acceptance.test.mjs`），所有校验均通过。

---

## 5. Issue `#85` 实际 Release 包完整桌面 GUI 流程验证结果

执行命令：

```bash
node frontend/design-desktop/scripts/release-desktop-session.mjs \
  --package=/path/to/futureox-desgin-darwin-arm64 \
  --verification=/path/to/package-verification.json \
  --output=/path/to/session \
  --full-gui-journey
```

退出码：`0`（标准 12 步基线流程 `12/12 passed` + 硬件 WebGPU 真实页面全链路 `8/8 passed`，全程 `pageErrors = 0`，`confirmedRuntimeFault = false`）：

| 步骤 | 验证内容（全部直接启动打包后 `futureox-desgin.app` 真实窗口 + 隔离 Profile） | 实测结果与关键证据 | 状态 |
| --- | --- | --- | --- |
| 1. 冷启动与工作区目录 | 隔离 `userData` 冷启动 `.app`，检查 `.local-home` 工作区主页与安全沙箱 | `isPackaged=true`、`sandbox=true`、`contextIsolation=true`、`nodeIntegration=false`、`webSecurity=true`、`chromiumSandbox=true`，`pageErrors=0` | `PASS` |
| 2. 打开真实 `.fig` / `.sketch` 夹具 | 依次导入 `fig-interop-v106.fig`（1 页 13 节点）与 `canvas-spatial-blur.sketch`（1 页 8 节点），并复核原夹具哈希 | WebGPU 首帧清晰呈现；导入前后原夹具 SHA-256 100% 不变（`.fig`: `ca9e375a...c3e4ef`；`.sketch`: `479a5f61...a2fed`；`.fd`: `19c5306e...dbf66d`） | `PASS` |
| 3. 画布平移与高倍缩放 | 真实鼠标拖拽平移相机 + UI 缩放菜单 `100% -> 3200% -> 100%` | 平移相机 `(-95.5, 335) -> (24.5, 415)`；`100%`（`1006 ms`, `samplingScale=2`）→ `3200%`（`80 ms`, `samplingScale=64`）→ `100%`（`208 ms`, `samplingScale=2`），全程 `renderer="webgpu"`, `detailReady=true`, `sharp=true`, `missingTextureCount=0` | `PASS` |
| 4. 真实 UI 编辑、Nomi 与原生菜单 | 画布绘制矩形 `(160×100)`、拖拽移动 `(232,219)->(292,259)`、检查器修改 `W=220, H=140`、重命名文档、打开 Nomi `/mcp` 系统卡片、读取原生菜单栏 | 图层尺寸/位置实时同步；Nomi 展开 `MCP 工具与服务器状态` 卡片；原生菜单完整包含 12 个顶层菜单（含 `自动化` / `插件`） | `PASS` |
| 5. `Undo` / `Redo` 状态回退与重做 | 真实画布快捷键 `Cmd+Z` / `Shift+Cmd+Z` | 高度精确经历 `100 -> 140 -> 100 (Undo) -> 140 (Redo)`，宽度保持 `220` | `PASS` |
| 6. SQLite 自动保存、完全退出与重启恢复 | 等待 `已自动保存到工作副本`（`workspace-v1.sqlite3` `131,072 B`）→ 完全关闭 `.app` 进程树 → 同一隔离 Profile 重新冷启动 `.app` → 从主页目录卡片点击重开文档 | 重开文档 ID `2005ab22-da59-4eab-a0b9-ebf4bf3dbb5c`、名称 `Packaged Full Journey E2E` 及矩形 `(x=292, y=259, width=220, height=140)` 无损恢复 | `PASS` |
| 7. 多格式真实导出与回读校验 | 从打包 `.app` 导出原生 `.fd`、原生 `.fig`、兼容 `.sketch` 及图层 `1×` / `2×` PNG | `.fd`（`705 B`, `FXDK` v2, SHA-256 `54957405...`，sidecar 独立重开通过）；`.fig`（`5,016 B`, 含 `canvas.fig` `4,723 B`，包内二次导入通过）；`.sketch`（`2,206 B`, `document.json` 含 `220×140` 图层）；`1×` PNG（`220×140`, `1,409 B`）；`2×` PNG（`440×280`, `3,421 B`） | `PASS` |
| 8. 本地 `--release` 包与正式签名发布包边界 | 明确区分本机未签名 `--release` `.app` 与跨平台签名安装包 | `packageFlow="executed_unsigned_release"`，`releaseAcceptance="not_closed"`；Apple Developer ID 公证 `.dmg`、Windows Authenticode 安装包、Linux `.deb`/`.rpm`/`.AppImage` 及 GitHub Release 标签产物均诚实标记为未在本分支运行 | `PASS`（边界清晰） |

---

## 6. Issue `#84` 实际安装包外部 AI 客户端与 MCP 协议闭合验证结果

执行命令（仅使用已安装 `futureox-desgin.app` 内部路径 `Contents/MacOS/futureox-desgin`、`Contents/Resources/design-mcp/src/cli.mjs` 与 `figma-cli.mjs` 连接真实运行中的打包 Electron GUI 窗口，全程零明文 Token / Session ID 落盘）：

```bash
FUTUREOX_RELEASE_EXECUTABLE="$INSTALLED_EXEC" node frontend/design-desktop/scripts/mcp-client-acceptance.mjs
node frontend/design-desktop/scripts/verify-packaged-mcp-path.mjs
node frontend/design-desktop/test/packaged-local-mcp.mjs "$INSTALLED_EXEC" \
  --installed-session=/path/to/session/session.json \
  --live-clients --clients --client-sessions=claude,kimi-cli,kimi-code
```

退出码：全部为 `0`（已验证通过软链接启动、环境净化、`appAsarSha256` 与 `releaseArtifactSha256` 强绑定）。逐通道 / 逐客户端验收矩阵如下：

| 客户端 / 传输通道 | 版本 / 入口 | 握手 + `tools/list` | 读取实时文档与节点 | 写入并实时反映到打包 GUI 画布 | `get_screenshot`（含默认画布裁剪 `contentsOnly=false`） | `undo` 恢复 GUI 画布状态 | 宿主 UI 停用/吊销后拒绝旧会话与旧资源 | 综合结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 包内 `design-mcp/src/cli.mjs`（stdio） | `futureox-desgin.app` 内置 | `PASS`（只读 `40` / 读写 `148` 工具） | `PASS` | `PASS`（创建 `External MCP card` 实时上屏） | `PASS`（整页默认裁剪 PNG + 节点 PNG + `resources/read`） | `PASS`（GUI 节点还原/移除） | `PASS`（`resources/read` 返回 `-32000`，`tools/call` 拒绝） | **`PASS`** |
| 包内 `design-mcp/src/figma-cli.mjs`（stdio） | `futureox-desgin.app` 内置 | `PASS`（`49` 个 Figma 兼容工具） | `PASS`（`get_metadata` 页/节点） | `PASS`（`use_figma` 移动至 `60,90` 实时反映到 GUI） | `PASS`（`pageId="0:1"` 默认画布裁剪 `190×135` `1,235 B` PNG + 节点裁剪） | `PASS`（`0,0` 实时恢复到 GUI） | `PASS`（`resources/read` `-32000` + `tools/call` 拒绝） | **`PASS`** |
| 包内 Loopback Streamable HTTP | `2025-11-25`（Bearer + `Mcp-Session-Id`） | `PASS`（无鉴权 `401`，缺会话 `400`，未知会话 `404`，SSE `200`，`49` 工具） | `PASS`（`get_metadata` + `get_design_context` React/Tailwind） | `PASS`（`use_figma` 移动至 `100,200` 实时反映到 GUI） | `PASS`（临时受保护资源 URL + 默认画布裁剪 `230×245` `2,146 B` PNG） | `PASS`（GUI 恢复至 `0,0`） | `PASS`（旧会话、新 `initialize` 与旧图片资产 URL 全部断开拒绝） | **`PASS`** |
| **Claude Code CLI** | `claude` `2.1.304` | `PASS`（`claude mcp get` connected + `148` 工具） | `PASS` | `PASS` | `PASS`（模型接收真实 PNG 字节 `e8a03554...` + MCP resource 读取） | `PASS` | `PASS`（吊销后旧捕获资源被确定性拒绝） | **`PASS`** |
| **Kimi CLI 1.x** | `kimi-cli` `1.47.0` | `PASS`（`kimi mcp test` 列出 `148` 工具） | `PASS` | `PASS` | `PASS`（`fastmcp` + 会话双通道接收真实 PNG `e8a03554...`） | `PASS` | `PASS`（吊销后旧配置重连返回 `McpError: Design backend unavailable`） | **`PASS`** |
| **Kimi Code CLI** | `kimi` `2.6.1` | `PASS`（发现 `148` 工具） | `PASS` | `PASS` | `PASS`（接收真实 PNG `e8a03554...`） | `PASS` | `PASS`（吊销后旧配置读取被拒绝） | **`PASS`** |
| **OpenAI Codex CLI** | `codex`（本机未安装） | 未运行 | 未运行 | 未运行 | 未运行 | 未运行 | 未运行 | **`BLOCKED_MISSING_CLIENT_OR_AUTH`** |
| **DeepSeek Harness CLI** | `dsh`（本机未安装） | 未运行 | 未运行 | 未运行 | 未运行 | 未运行 | 未运行 | **`BLOCKED_MISSING_CLIENT_OR_AUTH`** |

---

## 7. G10 门禁与 Issue 收口评估（`#84` / `#85` / `#88` / `#91`）

- **Issue `#88`（按实际 release 包生成完整组件与 notice 清单）**：
  - macOS `arm64` `--release` 实际包字节的 314 项组件与 Notice 溯源已 100% 闭合（`packageProblems: []`，零缺失版本/来源/许可证/哈希，`devDependencies` 零泄漏，`linux-x64` / `win32-x64` 显式标注 `NOT_RUN_ON_MACOS_HOST`）。
  - **边界**：当正式发布 tag 生成 Windows `.zip`/安装器与 Linux `.deb`/`.AppImage` 签名产物后，需在正式三端产物目录执行一次 `release-notice-companion.mjs` 产出最终随 tag 发布的伴随 Notice 包。
- **Issue `#85`（正式 release 包完整桌面流程验收）**：
  - 本机 `--release` 打包的 `futureox-desgin.app` 已在真实硬件 WebGPU + 隔离 Profile 下 100% 通过冷启动、`.fig`/`.sketch` 原件无损打开、`100% -> 3200% -> 100%` 清晰缩放、画布交互编辑、Nomi/原生菜单、`Undo`/`Redo`、SQLite 自动保存跨完全重启目录恢复，以及 `.fd`/`.fig`/`.sketch`/`1×`/`2×` PNG 导出。
  - **边界（必须保持诚实）**：Apple Developer ID 代码签名与公证 `.dmg`、Windows Authenticode 安装包与 Linux 系统安装包未在本分支本地环境执行，因此跨平台正式签名安装包门禁在打 tag 发布并跑通三端签名验证前**不应伪造为已关闭**。
- **Issue `#84`（用实际安装包闭合外部 AI 客户端连接验收）**：
  - 包内 `cli.mjs`、`figma-cli.mjs`、Streamable HTTP 以及本机已安装的 3 个外部 AI 客户端（`claude` `2.1.304`、`kimi-cli` `1.47.0`、`kimi` `2.6.1`）均已基于实际安装包可执行文件与真实 GUI 窗口完成握手、读取、实时改图、默认画布裁剪截图、撤销与权限吊销拒绝的全闭环验证。
  - **边界**：`codex` 与 `dsh` 因本机未安装对应 CLI 二进制诚实记录为 `BLOCKED_MISSING_CLIENT_OR_AUTH`（`externalClientAcceptance: false`），待具备 `codex`/`dsh` 环境及 Windows/Linux 正式签名安装包时补齐其余矩阵单元格。
- **Issue `#91`（G10 发布与 MCP 审计维度）**：
  - 本轮修复了 `.fig` 打包下载拦截、`#1664` `verify-package.mjs` 回归、`--installed-session` 状态绑定及全部打包字体/Notice 溯源缺口，为 G10 提供了可复现自动化门禁与逐字节哈希证据链。
