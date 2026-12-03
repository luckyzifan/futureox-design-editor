# 本地 Skill、测试产物自清理、真实 Electron 门禁与全量回归验证报告（2026-12-03）

关联议题：`Refs #59`、`Refs #84`、`Refs #85`、`Refs #88`、`Refs #91`、`Refs #131`、`Refs #1507`（并复核近期收口项 `#1628`、`#1643`、`#1652`、`#1657`）。

本报告记录在 macOS Darwin arm64（Apple M2 Pro，16 GB 统一内存，macOS 26.3，DPR 2）上，基于 `origin/main`（全量构建与实测基线 `aade2ae8b`，提交前已 rebase 同步至合入 PR #1671/#1672/#1673 后的最新 `origin/main` `6c5ed139f`）完成的七项工作与全量实测结论：
1. 工作区 `main` 同步至最新 `origin/main`（`aade2ae8b`），清理历史残留编译/测试产物（释放 `>128 GiB`）；
2. 建立统一构建清理入口 `scripts/clean-artifacts.mjs`、`build.mjs` 构建前清空旧 `dist/`，以及 `assertCurrentDesktopBuild()` 真实 Electron 构建新鲜度硬门禁（SHA-256 输入对拍）；
3. 将原伪造 `window.coreDesktop` / 裸 `BrowserWindow` 的客户端 `--electron` 检查脚本切换至真实 `@futureox/design-desktop` Electron 宿主（`design-app://app/` + 真实 `preload.cjs` + Rust sidecar），新增硬件 WebGPU 冒烟入口 `smoke-gpu.mjs`（`test:smoke:gpu`），并为全仓 53 个客户端脚本与桌面/Rust 测试补齐退出自动删除临时产物与防回归单测；
4. 更新本地仓库 Skills（`futureox-design-development`、`futureox-rendering-first`）与工程文档、索引全部 `docs/verification/` 报告、移除 14 份无引用的 10 月过时草稿文档、修复 `scripts/inventory-publication-assets.mjs` 的 `git ls-files` 过滤并刷新发布资产清单；
5. 修复全量回归中暴露的 `main` 分支 7 处真实代码/测试缺陷（桌面宿主菜单与预加载契约、运行时 `FGSC` 帧解码与满盘 WAL 恢复、`1000×640` Figma 底部工具栏遮挡、`Layers.tsx` 焦点守卫、Rust 内核 `analytic_regions` 多层背景模糊 `prove_all` 预算与 `proved_window` 回退）；
6. 执行 Rust 全工作区、Client Vitest 全量、`design-mcp`、`design-desktop`、真实 Electron（CPU 与 Metal WebGPU）、原生 `sketchtool` 2025.1.3 以及本机打包 `.app` 会话与外部 MCP 客户端完整回归；
7. 回归完成后执行 `clean-artifacts.mjs` 清空本地编译与打包产物，确保工作区与临时目录零残留。

---

## 1. 环境、基线提交与最终候选 `--release` 产物 SHA-256

- **系统与硬件**：macOS Darwin arm64，Apple M2 Pro，DPR 2，Apple Metal WebGPU 硬件后端。
- **工具链**：Node `v24.12.0`、Bun `1.4.0`、`rustc 1.99.1`、Electron `44.7.0`、Chromium `152.0.7977.130`、`/Applications/Sketch.app/Contents/MacOS/sketchtool` `Version 2025.1.3 (203472)`、Python `fonttools==4.61.1`。
- **基线提交**：全量 `--release` 构建、打包与实窗回归基于 `origin/main` `aade2ae8b`；提交 PR 前已 rebase 至最新 `origin/main` `6c5ed139f`（含 PR #1671、PR #1672 与 PR #1673），同步将新增的 `full-packaged-gui-journey.mjs`、`sketch-issues-ui-e2e.mjs` 与 `check-figma-calibration-electron.mjs` 纳入 `mkdtemp` 退出清理与 `assertCurrentDesktopBuild` 构建新鲜度门禁，并复跑全套契约与桌面宿主单测通过。

| 最终 `--release` 产物 | SHA-256 |
| --- | --- |
| `frontend/design-desktop/dist/build-manifest.json` | `5daa281fe7546270d802e33a608a7c7ddf9e775f1165f9786d83ee5871ad752d` |
| `frontend/design-client/src/generated/design-kernel/design_kernel_bg.wasm` | `d505aa4f49af064ce0ad99e689adb9bf4d39e2e4ec24eab9ec2cbc1f622ac549` |
| `frontend/design-desktop/dist/sidecar/futureox-design-desktop-backend` | `888059d983e00b1d4dd854f6fde31d9fcda3aa626e97961232fa04f59886781d` |
| `frontend/design-desktop/dist/bin/design-prepare` | `9456a84ea7ce51393666c134741aab53201bee52aa9283af55fc2050b5cbf1a1` |
| `frontend/design-desktop/dist/bin/design-render` | `adcd0a5e7140d28cfb02d526adeb0e921304b92d0c1cde3328f5f155c5031400` |
| `frontend/design-desktop/dist/bin/futureox-design-agent` | `9e0b88f4159a7fb24f0b77692459c2c6df02d43d4571b5932200df1162b46286` |
| `frontend/design-desktop/dist/bin/futureox-sketch-font-outlines` | `6114a06a6f4ce35725d4000943d6b614487216b4c361bf4469f803c598f4e9cc` |
| 本地打包目录树 `reg20261203/futureox-desgin-darwin-arm64` | `09b395cbee911a076d323093adf6fd28505a281a187d61521ed3c4676ce9977f` |
| 打包 `Contents/MacOS/futureox-desgin` | `6c7bfa625e72ad31e564b262c916aa6a9d5b88f570dea195dec52255e9c6305d` |
| 打包 `Contents/Resources/app.asar` | `a10b4c6d2550c741b48a024228f0b50226083dd32f6f33ea61f1abd7afa5e046` |
| `reg20261203/package-verification.json` | `406f087b2e4a65a7a2bbb2cef1c54a99f2c2de586c7a4a6f3bd09397aed12123` |

### 只读夹具运行前后 SHA-256 对拍（零改动）

| 夹具路径 | 运行前 / 运行后一致 SHA-256 |
| --- | --- |
| `testing/fixtures/user-regression-20261109/117.sketch` | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| `testing/fixtures/user-regression-20261109/test.sketch` | `f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60` |
| `testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch` | `2b37806da88e99cfed9869f72f5b1e7ee2f6bbfb03ef5463b18c2fc3ca0a37de` |
| `/Users/Apple/Downloads/Figma-817-native-original.fig` | `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783` |
| `docs/branding/futureox-desgin.fd` | `19c5306e4eb304e20288eb13d6caba11be4e63dc6e24f0d084da93d82bdbf66d` |

---

## 2. 本轮发现并修复的 `main` 真实缺陷与过时用例

1. **桌面宿主菜单与预加载契约修复（`frontend/design-desktop`）**：
   - `src/main.mjs`：`Pause Smart Layout` 菜单项 `click` 回调补齐 `if (item) item.checked = ...` 空值保护；`test/main.test.mjs` 对初始禁用态菜单项验证不派发命令，并覆盖 `set-sketch-smart-layout-pause` 启用/勾选/命令派发闭环。
   - `test/preload.test.mjs`：冻结桥接键列表补齐 `'setSketchSmartLayoutPause'`。
   - `test/design-agent-host.test.mjs`：并发测试下健康检查故障探针改用进程内 `process.execPath` CommonJS 脚本并放宽启动握手上限至 `2500 ms`（仍在 `<4000 ms` 有界断言内），消除 ESM 冷启动竞争导致的假 `AGENT_TIMEOUT`。
2. **真实子进程与满盘恢复运行时测试修复（`frontend/design-desktop/test/runtime/`）**：
   - `native-preparation-capacity-runtime.test.mjs` 与 `postpatch-preparation-runtime.test.mjs`：同步至当前生产 `FGSC` v1 帧线协议（`decodeFrameValue`），按会话无关的场景几何与节点资源比对 `interaction` 与 `canvas` 通道。
   - `workspace-full-volume.test.mjs`：适配 `workspace.rs` 提交后自动 `PRAGMA wal_checkpoint(TRUNCATE)` 行为，在 `abrupt` 崩溃用例中通过独立只读快照进程保留未折叠 WAL 帧后双进程 `SIGKILL`，真实覆盖 0 字节满盘下的 reopen-reserve WAL 恢复路径。
3. **真实 Electron 暴露的 `1000×640` Figma 底部工具栏遮挡修复（`frontend/design-client/src/figma-editor-workspace.css`）**：
   - 将 `check-sketch-toolbar-hits.ts --electron` 切换至真实 Electron 宿主后，捕获 `1000×640`（`desk` 密度）下 Figma 底部单行工具带因固定 `30px` 按钮宽度溢出 `465px` 画布中栏并被左右侧栏及右下角 `?` 帮助按钮遮挡。在 `@media (max-width: 1180px)` 下收紧按钮与模式切换簇尺寸并将 `.figma-help-trigger` 上移至 `bottom: 98px`，保持单行 `nowrap` 且 `1440×960`、`1180×800`、`1000×640` 全尺寸中英文零遮挡。
4. **客户端组件与叠加层测试同步（`frontend/design-client/src/`）**：
   - `Layers.tsx`：`subscribeWindowFocus` 与 `document.hasFocus` 增加最小测试 DOM 守卫，修复 `workspace-ui.test.tsx` 与 `parent-map-reuse.test.tsx`。
   - `selection-chrome-label.test.ts` 与 `figma-status-toolbar.test.mjs`：对齐 Sketch 2025.1.3 静止矩形隐藏 `W × H` 标签契约及 `EditorChrome.tsx` `figmaStatusClearance(bottom, box.height)` 调用签名。
   - 批量同步 17 个桌面/客户端 E2E 脚本中旧版 `.save-status` 文案（兼容 `已自动保存到工作副本` / `Autosaved to working copy`）与首页 `home-new-design` 进入画布流程。
5. **Rust 渲染内核多层背景模糊表面预算修复（`design-studio/crates/design-kernel/src/gpu/`）**：
   - `analytic_regions.rs`：当多层 `background-blur` 叠加且后序图层在单层 `demand` 未超 `16,777,216` 像素上限时若跳过 `painted_prefix` 证明，会将整块 `filter.input` 并入 `demand` 导致前序兄弟 `source_patch` 超出预算（`overlapping_frost_captures` 用例并集达 `26.8M > 16.77M`）。现保留首遍惰性证明（维持无前序绘制时 `base_color: None`），仅在保守遍超限且存在纯色画板底色时在原线性 `proof_work` 预算内回退执行 `prove_all` 证明，将合并表面压回 `12.5M <= 16.77M`，且不放宽任何像素上限或采样精度。
   - `gpu.rs`：为 `analytic_regions::plan` 补齐与 `admit_painter_support` 一致的 `proved_window`（`camera_prepare`）回退证明及按 `candidate.root` 重建发射几何映射。

---

## 3. 全栈测试套件与真实 Electron 实测汇总

| 模块 / 套件 | 执行命令 | 结果 |
| --- | --- | --- |
| 仓库清理、构建门禁与发布清单测试 | `node --test scripts/test-entrypoints.test.mjs frontend/design-desktop/test/build-inputs.test.mjs scripts/opensource-prep.test.mjs` | **PASS**（43/43 通过，全仓 0 未清理 `mkdtemp` 脚本） |
| `design-mcp` 类型检查、单测与集成测试 | `(cd frontend/design-mcp && npm run check && npm test && npm run test:integration)` | **PASS**（单测 190/190，集成 6/6，0 fail） |
| `design-desktop` 宿主检查与单测 | `(cd frontend/design-desktop && bun run build:host && bun run test)` | **PASS**（646 passed / 5 skipped / 0 failed） |
| `design-desktop` 真实子进程与满盘恢复运行时集成 | `CORE_DESKTOP_SIDECAR=... DESIGN_PREPARE_BINARY=... DESIGN_RENDER_BINARY=... node scripts/run-test.mjs -- node --test frontend/design-desktop/test/runtime/*.test.mjs` | **PASS**（27 passed / 2 codec-fixture skipped / 0 failed，含 5/5 HFS+ 满盘 clean/abrupt WAL 恢复） |
| Rust 全工作区测试（5 crates） | `CARGO_BUILD_JOBS=4 node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml --workspace --profile desktop-dev -- --test-threads=4` | **PASS**（243 个测试二进制，**2,819 passed / 0 failed** / 86 ignored） |
| `design-client` 全量 Vitest（982 文件） | `PYTHON=... node scripts/run-test.mjs -- sh -c 'cd frontend/design-client && ./node_modules/.bin/vitest run --maxWorkers=3'` | **PASS**（**976 files passed** / 6 skipped，**9,392 tests passed / 0 failed**） |
| `design-client` Node 渲染契约与专项脚本 | `bun run test:render-contracts && bun run test:renderer-contracts && bun run test:node-entries && ./test-high-zoom.sh && ./test-new-features.sh` | **PASS**（高倍缩放 55/55，新特性 57/57，Node 契约全绿） |
| 真实 Electron CPU 冒烟（`test:smoke`） | `(cd frontend/design-desktop && bun run test:smoke)` | **PASS**（`sandbox: true`, `contextIsolation: true`, `webSecurity: true`, `backendProtocol: 1`） |
| 真实 Electron Metal WebGPU 冒烟（`test:smoke:gpu`） | `(cd frontend/design-desktop && bun run test:smoke:gpu)` | **PASS**（`presentationBackend: "gpu"`, `renderer: "webgpu"`, 绘制落盘 SQLite `documents: 1`） |
| 真实 Electron 双模式工具栏命中（`test:sketch-toolbar-hits-electron`） | `(cd frontend/design-client && bun run test:sketch-toolbar-hits-electron)` | **PASS**（1440×960 / 1180×800 / 1000×640 × Sketch/Figma × 中/英 共 12 组，`covered: []`, `overlaps: 0`, `missing: []`） |
| 真实 Electron Figma 视图工具（`test:figma-view-tools-electron`） | `(cd frontend/design-client && bun run test:figma-view-tools-electron)` | **PASS**（1440×960 与 1440×640 最小窗口高度均 `problems: []`） |
| 真实 Electron Sketch 布局选区与文件往返 | `check-sketch-layout-selection.mjs` + `check-sketch-file-workflow.mjs` | **PASS**（1280×660 / 1040×660 双语言通过；重命名导出 `.sketch` 经 `sketchtool diff` 原生校验通过） |
| 真实 Electron 多格式冷热启动与恢复 | `check-startup-formats.mjs` | **PASS**（`.fig`/`.sketch`/`.svg`/`.svgz`/`.pdf`/`.fd`/`.json`/`.png` 及重启恢复共 17 阶段，`pageErrors: 0`） |

---

## 4. 未关闭 Issues 与近期收口项逐项本地实测对账

| Issue | 主题 | 本轮实测入口与结果 | 当前状态（遵循 G6/G10 诚实披露） |
| --- | --- | --- | --- |
| `#59` | 连续放大时旧预览拉伸导致严重模糊 | `test-high-zoom.sh`（55/55）、`check-high-zoom-sketch.mjs --fixture=.../117.sketch --layer-name=117 --zoom-replay`（13 步全 `["WebGPU · 清晰"]`）及 `check-real-canvas-regression.mjs` `zoom-3200` / `zoom-return` 全通过 | 本机回归 **PASS**；跨平台/全矩阵终验按议题门禁保持跟踪 |
| `#131` | 拓扑、`test.sketch`、FIG 当前渲染续测 | `117.sketch`（15 步全通过，`zoom-3200` `1959 ms`）、`test.sketch` `239.2 MB` 源会话（`--material=画板` 16 步全通过，`zoom-3200` `85 ms`，重开 `1151 ms`）、`Figma-817-native-original.fig`（16 步全通过，`zoom-3200` `141 ms`） | 本机三大真实夹具 **PASS** |
| `#1507` | 渲染性能 / 连续缩放与变换收敛 | `Figma-817` 整板移动 `183 ms`、旋转 `274 ms`、尺寸调整 `226 ms`、撤销 `194 ms`、重做 `160 ms`；`test.sketch` 移动 `32 ms`、旋转 `57 ms`、撤销 `20 ms` | 本机实窗交互 **PASS**；同机与原生 Figma 应用对拍门禁保持议题跟踪 |
| `#1643` | Figma 官方画板读回的纹理、边缘和滤镜残差 | 基线（`aade2ae8b`）复核 `test:figma-pixels -- --root-only` 非滤镜根画板 `0` 像素完全一致、滤镜量化残差稳定复现；随后合入 `main` 的 PR #1673（`6c5ed139f`）已完成 `#1643` 收口 | 已收口议题复核 **PASS** |
| `#88` | 按实际 release 包生成完整组件与许可证清单 | `verify-package.mjs --local --build-tag=reg20261203`：**38/38 PASS**，`auditReleasePackageProblems === []`（0 未分类文件、0 许可证缺口） | 本机 macOS `arm64` 包 **PASS**；跨三平台正式签名发布包保持 `#88` 跟踪 |
| `#85` | 正式 release 包完整桌面会话验收 | `release-desktop-session.mjs --package=.../reg20261203/futureox-desgin-darwin-arm64`：`exitCode: 0`，**12/12 步全部 `passed`**（含安装、打开、导航、编辑、撤销、自动保存、关闭重开、`FXDK` 导出、原件零改动） | 本机未签名包流程 **PASS**；因缺少 Apple Developer ID 签名公证与 Windows/Linux 正式安装包，`releaseAcceptance` 诚实保持 `not_closed` |
| `#84` | 实际安装包闭合外部 AI 客户端连接 | `packaged-local-mcp.mjs .../futureox-desgin --live-clients --clients`：`exitCode: 0`，stdio 40/148 工具、HTTP 门面 50 工具（`Mcp-Session-Id` 会话强制与撤权拒绝全通过）；Claude Code 握手 `passed`，Kimi CLI 握手/读取/编辑/截图/撤销全 `passed` 且撤权后拒绝 | 本机已安装客户端 **PASS**；本机未安装 `codex`/`dsh` 诚实标记 `missing_environment`（`externalClientAcceptance: false`） |
| `#91` | 2026-11-09 近期问题细分索引（33 项） | 上述渲染、Sketch/Figma 互操作、打包清单、桌面会话与 MCP 子项均在本轮回归覆盖且无回退 | 汇总跟踪议题保持同步 |
| `#1657` / `#1652` / `#1628` | Sketch 原生归档往返、单子图层上移、Bootstrap 悬空覆盖项 | `check-sketch-native-export.mjs` 对照 `sketchtool 2025.1.3` **75/75 归档重开 + 21/21 画板像素零误差**；Rust `sketch_*` 集成测试全通过 | 已收口议题复核 **PASS** |
