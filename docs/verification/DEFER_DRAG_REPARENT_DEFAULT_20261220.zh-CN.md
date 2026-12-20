# 跨父级拖拽延迟重挂默认开启复验（2026-12-20）

本记录对应 `VITE_DESIGN_DEFER_DRAG_REPARENT` 从严格 opt-in（`=== '1'`）提升为默认开启（仅精确 `'0'` 关闭）在主线 `a721ecf82` 上的复验。记录范围仅限本机 Apple Silicon macOS 真 GPU Electron 实窗与定向自动化测试；不代表 Windows、Linux、软件渲染或其他刷新率/窗口配置（**NOT_RUN**）。

## 1. 环境与构建来源

| 项目 | 值 |
| --- | --- |
| 日期 | 2026-12-20 |
| 系统与架构 | macOS 26.3（25D125），arm64 |
| 硬件 / GPU | Apple M2 Pro（19 核 GPU，16 GiB 统一内存，Metal 4 / WebGPU） |
| 显示器 | 内置 Liquid Retina XDR，`screen.displayFrequency ≈ 120.0000076 Hz`，DPR 2 |
| Electron / Chromium | Electron 44.7.0，Chromium 152.0.7977.130（`--desktop-isolated-profile`，可见窗口 1280×820，`backgroundThrottling=false`） |
| 工具链 | Node 24.12.0，Bun 1.4.0，Rust 1.99.1，`desktop-dev` native/WASM profile（`build.mjs --fast`，生产 Vite renderer bundle；未做 release LTO 构建） |
| 基线 A | 当前源码 + `VITE_DESIGN_DEFER_DRAG_REPARENT=0` 负控构建（manifest `src` 哈希与候选一致；bundle 内该开关为 `'0'`） |
| 候选 B | 当前源码默认构建（bundle 中开关缺失，`isDefaultOnFlagEnabled` 默认开启；与 `=1` 实验构建同路径） |
| 源码基线 | 实测构建基于 `origin/main` `a721ecf82`（工作树分支 `perf/defer-drag-reparent-default-1220`）；PR 随后合入 `origin/main` `179b57dbe` 仅解决 `docs/verification/README.md` 列表冲突，`Canvas.tsx` 与该拖拽路径未变，合并后重跑了全部自动化门禁（见 §5） |
| 未改动路径 | 精确渲染/导出/PNG 读回路径未改；Rust kernel、`component_updates.rs`、`byte_ledger.rs` 未改 |

## 2. 历史降级原因（`a2d1fa4da`）

- `c44515804`（2026-12-07）引入 `VITE_DESIGN_DEFER_DRAG_REPARENT !== '0'` 并登记至 `PROMOTED_DEFAULT_ON_FLAGS`；经 #1868 于 2026-12-13 19:42 合入主线。
- 同日 17:05 合入的 #2300 在 `canvas-block-interaction.test.tsx` 加入了两个断言：跨画框拖拽期间 `editor.state.doc` 必须立即把子节点重挂到目标 frame，且 GPU `apply` 不被调用。
- 2026-12-14 `a2d1fa4da`（修复 4-shard Vitest 与 CI 质量门禁）把检查改为 `=== '1'` 并把开关移回 `EXPERIMENTAL_OPT_IN_FLAGS`；该提交没有修改这两个测试，也没有在提交信息或 PR #2872 说明中提到该开关。
- 在旧代码上以 `VITE_DESIGN_DEFER_DRAG_REPARENT=1` 复现：这两个测试恰好 2/2 失败（默认关闭时 2/2 通过）。因此降级是对旧“拖拽中实时改文档树”测试期望的 CI 兼容回退，未发现崩溃、数据丢失或撤销/重做正确性缺陷记录。
- 本次更新两个测试以断言默认延迟行为，并保留精确 `'0'` 负控测试验证旧的实时预览路径；另补充跨父级/多选/取消/Escape/blur/页面切换/回退/跨页/撤销重做/像素一致性的专项测试。
- 顺带修复页面切换生命周期缺口：同一会话切换页面时，旧的 `useLayoutEffect` 先清空 `drag.current`，导致后续清理 effect 不再调用 `editor.cancel()`，若页面在拖拽中切换会遗留活动事务与 `pendingBoardMove`；现在在同一个 effect 中取消同会话旧事务后再清理拖拽状态。

## 3. 配对 ABBA 实测

脚本与原始 JSON 保存在本机 `.local/perf-defer-reparent-1220/`（不入库）：真实 Electron 窗口、隔离 profile、真实 CDP 120 Hz 鼠标输入、216 步跨父级往返振荡路径（4 个周期 × 48 步，再 24 步落入目标 frame，1.8 s）、CDP `Page.startScreencast` 可见帧、页面 `requestAnimationFrame`/`PerformanceObserver('longtask')`、输入→下一 rAF 延迟、真实键盘 Undo/Redo 与像素/截图哈希。每个夹具按 `baseline → candidate → candidate → baseline` 交错执行；主机同时有另一代理的基准进程，原始记录保留每次 `loadavg`，绝对毫秒数存在主机争用噪声。手指/触控、120 Hz 之外的刷新率、Windows/Linux 未测。

### 3.1 夹具

| 夹具 | 节点数 | 来源/特征 | 拖拽对象 |
| --- | ---: | --- | --- |
| `synthetic-300.fd` | 300 | 合成 10 boards，确定性 ID，`.fd` | `Mover` 从 Board 1 进入 Board 2 |
| `synthetic-3000.fd` | 3,000 | 同上 | 同上 |
| `synthetic-8192.fd` | 8,192 | 同上 | 同上 |
| `synthetic-20000.fd` | 20,000 | 同上 | 同上 |
| `01有料素材.fig` | 9,403 | `testing/fixtures/user-regression-20261109/01有料素材.fig`（sha256 `90eb4dc4…`） | `01_Dashboard/Simple Chart` 拖入下一画框 `02_E-Commerce_Products` |
| `Figma-817-native-original.fig` | 9,403 | `/Users/Apple/Downloads/Figma-817-native-original.fig`（sha256 `5b49ec36…`） | 同上 |

### 3.2 结果（每次夹具 4 轮 ABBA 的中位数；括号内为单次范围）

| 夹具 | 臂 | rAF P95 / Max (ms) | rAF >50ms | Long tasks (次 / max ms) | 可见拖拽帧率 | 拖拽变化帧间隔 P95 / Max (ms) | 输入→下一 rAF P95 (ms) | 松手提交事件 (ms) | 松手→精确收敛 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| synthetic-300 | baseline | 9.27 / 25 (9.3..9.3 / 25.0..25.0) | 0 | 0 / 0 | 92.58 | 21.77 / 90.85 | 9.05 | 19.13 | 102.28 (80.7..123.8) |
| synthetic-300 | candidate | 9.23 / 13 (9.2..9.3 / 9.3..16.7) | 0 | 0 / 0 | 86.78 | 26.08 / 59 | 8.97 | 24.82 | 120.03 (94.4..145.7) |
| synthetic-3000 | baseline | 12.58 / 100.29 (9.3..15.8 / 91.9..108.7) | 5 | 5 / 105 | 63.46 | 51.48 / 126.47 | 9.11 | 40.34 | 235.39 (189.8..281.0) |
| synthetic-3000 | candidate | 9.18 / 17.17 (9.1..9.2 / 9.3..25.0) | 0 | 0 / 0 | 89.37 | 22.12 / 78.99 | 8.75 | 57.57 | 285.83 (249.5..322.2) |
| synthetic-8192 | baseline | 117.07 / 229.07 (42.5..191.7 / 224.9..233.3) | 5.5 | 5 / 236 | 31.39 | 209.1 / 246.7 | 187.22 | 90.86 | 594.43 (503.8..685.1) |
| synthetic-8192 | candidate | 9.29 / 21.49 (9.3..9.3 / 17.2..25.8) | 0 | 0 / 0 | 87.41 | 20.66 / 80.33 | 8.93 | 133.98 | 912.19 (740.9..1083.5) |
| synthetic-20000 | baseline | 462.5 / 570.77 (450.0..475.0 / 566.7..574.9) | 5 | 5.5 / 567.5 | 14.5 | 486.55 / 626.14 | 458.55 | 177.19 | 2150.43 (1710.3..2590.5) |
| synthetic-20000 | candidate | 9.3 / 50.01 (9.3..9.3 / 40.8..59.2) | 0.5 | 0.5 / 35 | 73.92 | 30.53 / 93.72 | 8.8 | 260.69 | 1604.48 (1454.9..1754.0) |
| 01有料素材.fig | baseline | 167.54 / 367.1 (142.6..192.5 / 341.6..392.6) | 9.5 | 10 / 366.5 | 24.02 | 209.66 / 419.39 | 192 | 167.43 | 2108.41 (1630.0..2586.8) |
| 01有料素材.fig | candidate | 9.29 / 41.67 (9.3..9.3 / 41.6..41.7) | 0 | 0.5 / 25.5 | 84.32 | 22.82 / 65.36 | 9.07 | 295.48 | 1300.01 (1234.0..1366.0) |
| Figma-817-native-original.fig | baseline | 145.58 / 300.32 (141.7..149.5 / 267.4..333.3) | 6.5 | 8 / 302.5 | 33.09 | 150.4 / 315.78 | 102.95 | 172.26 | 1496.37 (1083.7..1909.0) |
| Figma-817-native-original.fig | candidate | 9.29 / 29.03 (9.3..9.3 / 17.3..40.7) | 0 | 0 / 0 | 81.23 | 28.02 / 94.81 | 8.97 | 341.64 | 1472.28 (1377.4..1567.2) |

### 3.3 正确性与像素证据

- **synthetic-300**：4/4 运行全部通过（复挂到目标画框=true，单步撤销=true，仅期望节点变化=true，Undo 文档身份恢复=true，Undo/Redo 画布 RGBA 像素逐比特恢复=true/true，Layers 行无重复=true，页面列表稳定=true，真实 Escape 取消 4/4 通过）；基线 vs 候选画布 RGBA SHA-256 逐比特一致：before=一致、after=一致、undo=一致、redo=一致；画布截图哈希跨臂一致：before=一致、after=不一致、undo=一致、redo=一致；窗口 44.7.0/Chromium 152.0.7977.130/120Hz/DPR2/WebGPU=enabled，画布读回 1598×1564。
- **synthetic-3000**：4/4 运行全部通过（复挂到目标画框=true，单步撤销=true，仅期望节点变化=true，Undo 文档身份恢复=true，Undo/Redo 画布 RGBA 像素逐比特恢复=true/true，Layers 行无重复=true，页面列表稳定=true）；基线 vs 候选画布 RGBA SHA-256 逐比特一致：before=一致、after=一致、undo=一致、redo=一致；画布截图哈希跨臂一致：before=不一致、after=不一致、undo=一致、redo=一致；窗口 44.7.0/Chromium 152.0.7977.130/120Hz/DPR2/WebGPU=enabled，画布读回 1598×1564。
- **synthetic-8192**：4/4 运行全部通过（复挂到目标画框=true，单步撤销=true，仅期望节点变化=true，Undo 文档身份恢复=true，Undo/Redo 画布 RGBA 像素逐比特恢复=true/true，Layers 行无重复=true，页面列表稳定=true）；基线 vs 候选画布 RGBA SHA-256 逐比特一致：before=一致、after=一致、undo=一致、redo=一致；画布截图哈希跨臂一致：before=不一致、after=不一致、undo=一致、redo=不一致；窗口 44.7.0/Chromium 152.0.7977.130/120Hz/DPR2/WebGPU=enabled，画布读回 1598×1564。
- **synthetic-20000**：4/4 运行全部通过（复挂到目标画框=true，单步撤销=true，仅期望节点变化=true，Undo 文档身份恢复=true，Undo/Redo 画布 RGBA 像素逐比特恢复=true/true，Layers 行无重复=true，页面列表稳定=true）；基线 vs 候选画布 RGBA SHA-256 逐比特一致：before=一致、after=一致、undo=一致、redo=一致；画布截图哈希跨臂一致：before=一致、after=一致、undo=不一致、redo=不一致；窗口 44.7.0/Chromium 152.0.7977.130/120Hz/DPR2/WebGPU=enabled，画布读回 1598×1564。
- **01有料素材.fig**：4/4 运行全部通过（复挂到目标画框=true，单步撤销=true，仅期望节点变化=true，Undo 文档身份恢复=true，Undo/Redo 画布 RGBA 像素逐比特恢复=true/true，Layers 行无重复=true，页面列表稳定=true）；基线 vs 候选画布 RGBA SHA-256 逐比特一致：before=一致、after=一致、undo=一致、redo=一致；画布截图哈希跨臂一致：before=不一致、after=一致、undo=一致、redo=一致；窗口 44.7.0/Chromium 152.0.7977.130/120Hz/DPR2/WebGPU=enabled，画布读回 1598×1564。
- **Figma-817-native-original.fig**：4/4 运行全部通过（复挂到目标画框=true，单步撤销=true，仅期望节点变化=true，Undo 文档身份恢复=true，Undo/Redo 画布 RGBA 像素逐比特恢复=true/true，Layers 行无重复=true，页面列表稳定=true）；基线 vs 候选画布 RGBA SHA-256 逐比特一致：before=一致、after=一致、undo=一致、redo=一致；画布截图哈希跨臂一致：before=不一致、after=一致、undo=不一致、redo=不一致；窗口 44.7.0/Chromium 152.0.7977.130/120Hz/DPR2/WebGPU=enabled，画布读回 1598×1564。

补充 `=1` 显式实验构建对照（production bundle 中开关为 `'1'`）：
- synthetic-3000: experiment: rAF P95/Max=9.17/9.31ms, stalls>50=0, longtasks=0/max 0ms, visible FPS=97.03, release exact=243.6ms, passed=true
- synthetic-8192: experiment: rAF P95/Max=9.26/16.68ms, stalls>50=0, longtasks=0/max 0ms, visible FPS=89.04, release exact=489.38ms, passed=true
- 01有料素材.fig: experiment: rAF P95/Max=9.21/33.08ms, stalls>50=0, longtasks=0/max 0ms, visible FPS=87.99, release exact=1127.46ms, passed=true

> 注：画布元素截图包含状态栏/历史提示与选区/hover 等瞬时 chrome，因此同一次运行内 undo/redo 的截图哈希不等于 before/after，跨臂同状态也有个别哈希不一致；但画布 RGBA 读回哈希在全部 24 次运行 × before/after/undo/redo 四状态、基线 vs 候选之间均逐比特一致，Undo/Redo 文档对象身份也精确恢复，`docDiff` 仅 mover 与新旧父级节点发生变化，无重复或缺失节点。
## 4. 引用（已抓取核对）

- MDN `PointerEvent.getCoalescedEvents()`：浏览器合并多个指针更新为一个 `pointermove` 以降低事件处理成本，需要精细轨迹时用合并事件队列；https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getCoalescedEvents
- MDN `Element.setPointerCapture()`：把后续指针事件定向到捕获元素，直到释放或 `pointerup`；https://developer.mozilla.org/en-US/docs/Web/API/Element/setPointerCapture
- MDN Pointer events 指南：指针捕获重定向事件，`pointerup`/`pointercancel` 隐式释放，事件处理应尽量少做工作；https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events
- W3C Pointer Events：`pointermove` 可因性能延迟并携带合并事件，`pointercancel` 表示流被抑制，捕获目标决定事件分发；https://w3c.github.io/pointerevents/
- web.dev INP：交互延迟涵盖输入延迟、事件处理时间与呈现延迟，主线程长任务会阻塞输入，良好阈值为 ≤200 ms；https://web.dev/articles/inp
- web.dev Rendering performance：像素管线 JS→Style→Layout→Paint→Composite，仅合成属性走最便宜路径；刷新率决定每帧预算（典型 60 Hz 为 16.66 ms，120 Hz 为其一半约 8.33 ms）；https://web.dev/articles/rendering-performance
- React `flushSync` 文档：强制同步刷新 DOM 可能显著损害性能，应尽量避免在 effect/lifecycle 中使用；https://react.dev/reference/react-dom/flushSync
- React `useTransition` 文档：Transition 更新非阻塞且可被紧急更新中断；https://react.dev/reference/react/useTransition
- Chromium `How cc Works`：主线程需同步提交层树/属性给合成器线程，提交会阻塞主线程；主线程响应慢时调度器进入高延迟模式并可不等待提交直接绘制；合成器线程可独立处理部分输入/动画；https://raw.githubusercontent.com/chromium/chromium/main/docs/how_cc_works.md

## 5. 验证命令与范围

- `node scripts/check-repo-contracts.mjs`：通过（0 violations）
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：28/28 通过
- `bun run --cwd frontend/design-client test:render-contracts`：128/128 通过（合并最新 main 后；原基线 126/126；包含 render-flag-policy、camera-free 等 node 契约）
- `bun run --cwd frontend/design-mcp test`：248/248 通过（合并最新 main 后；原基线 245/245）
- `bun run --cwd frontend/design-client typecheck`（完整 `tsc --noEmit`）：通过
- `node --test frontend/design-desktop/test/build-inputs.test.mjs`：11/11 通过
- 定向 Vitest（16 个 Canvas/拖拽/恢复/选择/发布门禁套件，含新增 `canvas-defer-drag-reparent.test.tsx` 与更新后的 `canvas-block-interaction.test.tsx`）：16 files passed，286 passed / 1 skipped
- 生产构建产物核对：baseline bundle 内 `VITE_DESIGN_DEFER_DRAG_REPARENT:'0'`；candidate bundle 内键缺失（默认开启）；experiment bundle 内 `'1'`；三份 `build-manifest.json` 的 2,738 个源码输入哈希一致（`a9ace36f22731e8e`）
- `git diff --check`：通过

## 6. 诚实边界与限制

- 本机为 `desktop-dev` native/WASM 构建（`--fast`，opt-level=1、LTO off），不是 `--release` Thin LTO 打包产物；生产 Vite renderer bundle 与真实 Electron/WebGPU 路径相同，但绝对毫秒数会随构建 profile 变化。
- 基准期间主机长期有其他代理的 Electron 基准进程与测试/构建并发（记录到 `loadavg` 约 12–28）；ABBA 交错可抵消部分漂移，原始 JSON 已保留供更安静环境复测。未运行其他硬件、外接显示器、Windows/Linux 或软件回退路径。
- 两个真实 `.fig` 夹具来自同一套 UI Kit（不同导出时间/字节哈希，均 9,403 节点）；跨父级拖拽对象均为 `01_Dashboard/Simple Chart`，不是任意图层组合。
- CDP screencast 使用低分辨率 JPEG（480×300，质量 30）统计可见变化帧；这是窗口可见合成帧的代理指标，不等同于硬件扫描线/物理呈现证明。screencast 自身也有少量开销，对基线和候选相同。
- 基线默认关闭时每次跨父级采样都执行一次文档重挂预览；候选默认开启时松手一次精确重挂，因此候选中单次松手/撤销的同步提交成本转移到松手时（记录中 `release.commitEventLatencyMs` 可见），但拖拽期主线程卡顿与长任务显著下降。对依赖拖拽中 Layers 面板实时显示新父级的交互，候选保持文档树在起始父级直到松手，这是该优化已知的语义权衡。
- 精确 PNG/导出/读回未改代码路径；本轮通过画布 RGBA 像素 SHA-256、临时图截图哈希、基线/候选对拍、现有渲染与导出契约测试确认，未重新打包发行安装包。
