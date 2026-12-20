# 视口批绘默认开启与 GPU 缩放评估

2026-12-20，macOS 26.3 (25D125)，Apple M2 Pro，arm64，交流电。Node 24.12.0、Electron 44.7.0、Chromium 152.0.7977.130、Bun 1.4.0、Rust 1.99.1。代码基于 `origin/main` `28c68baf5`（已包含 #4162）。屏幕报告 `displayFrequency≈120.0000076 Hz`，窗口 1,250 × 800，DPR 2，WebGPU 适配器 `apple / metal-3`（非 fallback），独立临时配置与临时 SQLite 工作区。真实窗口、生产 Vite 构建；窗口 `backgroundThrottling` 由测试宿主关闭，产品默认策略未改。

## 结论

- **`VITE_DESIGN_VIEWPORT_SOLIDS` 提升为默认开启**，保留精确 `'0'` 关闭开关。各场景停稳耗时显著下降、呈现器记账峰值下降、精确画面摘要一致。构建中未设置该变量时启用；显式 `=0` 恢复基线路径；显式 `=1` 仍可用并在构建清单记录。
- **`VITE_DESIGN_GPU_ZOOM` 保持严格 opt-in（仅 `'1'` 开启）**。单独开启时，连续输入下密集矩形 rAF 间隔 P95 由约 9.2 ms 恶化到约 50.0 ms，呈现器峰值由 62.6 MiB 增至 78.3 MiB（半透明场景 173.5 → 188.2 MiB），提交率仅约 21–41 次/秒；未发现可重复的单独停稳收益。与默认开启的视口批绘同时开启（`VITE_DESIGN_GPU_ZOOM=1`）时连续缩放可稳定提交约 115 次/秒且无此回退，因此保留为后续修复/验证后的候选，而本次不将其默认开启。
- `CAMERA_CADENCE` 保持 opt-in，本轮未获得可归因的实窗收益证据。
- 两个开关仍各自保留关闭语义：`VITE_DESIGN_VIEWPORT_SOLIDS=0` 可单独关闭视口批绘并复现基线；`VITE_DESIGN_GPU_ZOOM=0` 保持严格 opt-in 的关闭状态。PNG、导出、读回、HDR、CPU/软件参考与交互式显示路径的边界未放宽。

## 实现与开关

- `frontend/design-client/src/kernel/render-flag-policy.ts` 将 `VITE_DESIGN_VIEWPORT_SOLIDS` 移入 `PROMOTED_DEFAULT_ON_FLAGS`（并整理两个注册表的排序）；`VITE_DESIGN_GPU_ZOOM` 继续留在 `EXPERIMENTAL_OPT_IN_FLAGS`。
- 全部 `VITE_DESIGN_VIEWPORT_SOLIDS` 运行时门控改为精确 `!== '0'` / `=== '0'` 语义：`committed-viewport.ts`、`compositor-solid-shaders.ts`、`ProgressiveSurface.tsx`、`use-navigation-zoom.ts`、`render-worker.ts`、`renderer.ts`、`webgpu.ts`、`resident-presenter.ts`。`GPU_ZOOM` 的门控保持严格 `=== '1'`。
- `compositor-solid-shaders.ts` 的 WGSL 注入按默认开启生成 `fn viewportSolid` 与 `if(u(9).w>1.5){return viewportSolid(...)}`；仅 `VITE_DESIGN_VIEWPORT_SOLIDS=0` 编译移除。生产 worker 包核对：默认/显式 `=1` 包含 WGSL，`=0` 不含。最终五组构建的 worker 摘要：`baseline` `8077bf10…`（无 WGSL）、`default` `2092dd1f…`（含 WGSL）、`solids` `002e935f…`（含 WGSL）、`pair` `9f836c9f…`（含 WGSL）、`zoomonly` `480c40c1…`（无 WGSL）。
- `frontend/design-desktop/scripts/build-inputs.mjs` 将 `VITE_DESIGN_VIEWPORT_SOLIDS` 从强制清零的 `renderSwitches` 移到 promoted 列表：未设置保持默认开启，显式 `'0'` 原样透传，显式 `'1'` 记入 `renderExperiments`；新增 `renderKillSwitches` 记入构建清单供 `--if-stale` 区分默认/关闭/开启构建。`VITE_DESIGN_GPU_ZOOM` 仍在严格 `renderSwitches` 中，桌面默认构建继续强制 `'0'`。最终构建清单：`baseline` 记录 `renderKillSwitches=["VITE_DESIGN_VIEWPORT_SOLIDS"]`，`default` 两个列表均为空且环境字面量为 `envZoomZero=true/envSolidsZero=false`，`solids` 记录 `renderExperiments=["VITE_DESIGN_VIEWPORT_SOLIDS"]`，`pair` 记录 `renderExperiments=["VITE_DESIGN_GPU_ZOOM"]`，`zoomonly` 记录 `renderExperiments=["VITE_DESIGN_GPU_ZOOM"]` 与 `renderKillSwitches=["VITE_DESIGN_VIEWPORT_SOLIDS"]`。
- 修复了默认开启下发现的一个具体回退：`ProgressiveSurface.tsx` 原先在任意 `committedViewport` 到达时清理 `navigation-preview:` 缓存；正片叠底等非普通混合回退路径也产生 `committedViewport`，导致返回缩放重新光栅化。现通过 `committed-viewport.ts` 的 `retiresNavigationPreview` 仅允许 `viewportReplay` 的视口批绘记录清理预览缓存，普通回退保留返回缩放缓存；`committed-viewport.test.ts` 增加默认开启/`'0'`/无 replay 边界测试。
- 新增/更新测试覆盖：注册表极性与排序、`VIEWPORT_SOLIDS=0` 与默认开启的视口批绘复用/纹理借用/WGSL 变体/预览清理边界、`GPU_ZOOM` 严格 opt-in 的线协议与 `reversibleBasis` 语义、构建开关透传与清单来源。`render-flag-policy.test.mjs` 的极性扫描扩展到可选链 `import.meta.env?.FLAG`，并禁止 promoted 开关针对 `'1'` 的反向比较。

## 实窗 A/B：四段缩放停稳

基线 `baseline` 显式设置 `VITE_DESIGN_VIEWPORT_SOLIDS=0`、`VITE_DESIGN_GPU_ZOOM=0`；`solids` 为 `1/0`；`default` 为未设置两个变量（最终候选：视口批绘默认开启，GPU 缩放关闭）。每个场景按 ABBA/对称顺序在同一宿主上交替启动独立 Electron；表中停稳列为“每次启动前两次放大段停稳耗时”的中位数，四段列为四个缩放段中位数（单位 ms），峰值为呈现器记账峰值中位数。合成文档由 `benchmark-workspace-nodes.mjs --camera-only` 生成；每段 15 次滚轮、120 Hz rAF 驱动，停稳判据为呈现器成功、最终相机倍率一致、细节就绪、原生采样及精确光栅相位。

| 场景 | 基线停稳 | 默认停稳 | 显式 `solids` | 默认四段 | 基线峰值 | 默认峰值 | 画面摘要 |
|---|---:|---:|---:|---|---:|---:|---|
| 8,192 个矩形 | 1205.8 | 218.9 | 204.1 | 289 / 147 / 74 / 80 | 60.98M | 59.40M | 一致 |
| 640 个重叠半透明 | 205.4 | 104.4 | 104.5 | 105 / 98 / 77 / 79 | 123.13M | 69.31M | 一致 |
| 独立图层模糊 | 1222.7 | 241.6 | 235.4 | 261 / 225 / 67 / 83 | 59.40M | 50.02M | 一致 |
| 复杂描边 | 780.4 | 534.4 | 538.2 | 539 / 527 / 89 / 176 | 85.71M | 60.06M | 一致 |
| 图层不透明度叠加 | 226.0 | 103.0 | — | 118 / 91 / 63 / 83 | 113.76M | 74.00M | 一致 |
| 正片叠底回退对照 | 1161.1 | 1126.6 | — | 1535 / 745 / 93 / 384 | 98.09M | 88.72M | 一致 |
| 独立高斯模糊 | 455.1 | 232.4 | — | 347 / 118 / 66 / 81 | 92.21M | 59.40M | 一致 |
| 带孔贝塞尔路径 | 384.3 | 269.0 | — | 301 / 242 / 71 / 88 | 99.69M | 59.93M | 一致 |
| 旋转星形/椭圆等矢量 | 363.8 | 272.2 | — | 316 / 239 / 64 / 86 | 103.84M | 59.93M | 一致 |
| 矢量、模糊与阴影混排 | 358.9 | 273.4 | — | 283 / 265 / 69 / 75 | 63.81M | 50.13M | 一致 |

该组最终构建运行期间宿主负载约 11–28（同期其它代理构建/基准），绝对值高于低负载轮次，但同场景 A/B 交替顺序与画面摘要一致。所有 10 个场景、各运行的所有初始/四段停稳 RGBA SHA-256 摘要与同场景其它 arm 一致；最终构建默认 arm 与显式 `=1` arm 的摘要一致。

修复了一个默认开启回退：原先只要存在任意 `committedViewport` 就把 `navigation-preview:` 缓存删掉，导致非普通混合（正片叠底）回退路径在第四段返回缩放时重新光栅化，第四段默认约 735–796 ms 而基线约 363–394 ms，CDP/SCK 可见变化帧也下降。现由 `retiresNavigationPreview` 仅允许可重放的视口批绘记录清理预览缓存；正片叠底对照第四段回到 384 ms（基线 375 ms），峰值 88.72M（基线 98.09M），回归消失并新增单元测试固定该边界。

## 连续缩放（四段，每段 120 次合成滚轮输入，每帧一次）

同轮 `finalcont` 对称交替运行；`pair` 为未设置 `VITE_DESIGN_VIEWPORT_SOLIDS`（默认开启）且显式 `VITE_DESIGN_GPU_ZOOM=1`；`zoomonly` 为 `VITE_DESIGN_VIEWPORT_SOLIDS=0`、`VITE_DESIGN_GPU_ZOOM=1`。`motionUiP95` 为输入期间每帧滚轮回调间隔 P95；`提交率` 只统计相机确实变化且 Worker 在真实 WebGPU 队列提交后标记的次数；`compDelta` 是主线程观察到的呈现器帧增量（非物理扫描输出）。

| 场景 | arm | 停稳（前两段） | 呈现器峰值 | 运动 rAF P95 | 相机变化提交/秒 | 提交间隔 P50/P95 | 呈现器帧增量 |
|---|---|---:|---:|---:|---:|---:|---:|
| 8,192 个矩形 | 基线 | 1272.6 | 62.57M | 9.22 | 0（CSS 投影） | — | 11.5 |
| | 默认 | 104.8 | 57.06M | 9.19 | 0（CSS 投影） | — | 11.5 |
| | `pair`（GPU 缩放 opt-in） | 99.0 | 59.40M | 9.23 | 115.3 | 8.32 / 9.51 | 428.5 |
| | `zoomonly`（关闭视口批绘） | 1361.7 | 78.33M | **50.01** | 20.6 | 9.02 / **148.72** | 245.5 |
| 640 个重叠半透明 | 基线 | 212.4 | 173.50M | 9.25 | 0（CSS 投影） | — | 191.0 |
| | 默认 | 81.4 | 106.81M | 9.23 | 0（CSS 投影） | — | 10.5 |
| | `pair` | 77.8 | 106.81M | 9.26 | 115.4 | 8.33 / 9.66 | 538.5 |
| | `zoomonly` | 195.6 | **188.16M** | 9.27 | 37.3 | 12.66 / 65.15 | 394.0 |
| 独立图层模糊 | 基线 | 1157.3 | 59.40M | 9.23 | 0（CSS 投影） | — | 12.0 |
| | 默认 | 179.3 | 50.02M | 9.22 | 0（CSS 投影） | — | 12.0 |
| | `pair` | 187.8 | 59.40M | 9.26 | 115.1 | 8.31 / 9.55 | 480.5 |
| | `zoomonly` | 1152.0 | 59.40M | 9.26 | 115.0 | 8.32 / 9.64 | 491.0 |

`zoomonly` 在密集矩形上输入期间每帧回调 P95 恶化到约 50 ms、提交间隔 P95 约 149 ms、呈现器峰值比基线多约 15.8 MB；半透明场景峰值比基线多约 14.7 MB，提交率不足 `pair` 的三分之一。独立图层模糊上 `zoomonly` 可达到约 115 次/秒，但停稳仍与基线持平（1152.0 对 1157.3 ms）。因此 `GPU_ZOOM` 单独开启不满足默认开启门槛；默认开启视口批绘后，显式 `VITE_DESIGN_GPU_ZOOM=1` 的组合在三个场景均约 115 次/秒、运动 rAF P95 约 9.2–9.3 ms、呈现器峰值不高于基线，保留为后续修复单独路径后的候选。

## CDP/SCK、长任务、PNG/内容读回、真实文件与 CPU 回退

最终 `probe` 批次共 41 次独立 Electron 启动（`zoom-ab.mjs`，每段 15 次滚轮标准输入或 4×120 连续输入；1250×800、DPR 2、120 Hz、Metal 3），记录每次滚轮的 rAF 采样、`PerformanceObserver('longtask')`、CDP screencast 与 ScreenCaptureKit `WindowFrames.swift` 变化帧、PNG 编码摘要、画布 RGBA 摘要与 `captureContentBitmap` 内容摘要。该批宿主负载约 12–54，绝对值只作同轮对照；所有 41 次运行及全部段落的初始/停稳 RGBA、PNG 与可用内容读回摘要在同场景各 arm 间一致，`pageErrors` 与控制台 error 均为 0，`longtask` 计数为 0（rAF 间隔仍捕获个别尖峰）。

- 密集 8,192 矩形（标准四段）：基线停稳中位 659.2 ms → 默认 96.9 ms，`pair` 109.1 ms，`zoomonly` 801.9 ms；CDP 变化帧约 21.9 → 默认 34.2 / `pair` 32.2 / `zoomonly` 18.1 张/秒，SCK 变化帧约 17.6 → 30.7 / 29.0 / 14.8 张/秒。
- 重叠半透明：基线 147.0 → 默认 88.8 / `pair` 76.7 / `zoomonly` 162.6 ms；SCK 变化帧 26.5 → 31.3 / 31.9 / 25.5 张/秒。
- 独立图层模糊：基线 563.5 → 默认 137.8 / `pair` 133.0 ms；CDP 22.8 → 31.0 / 31.4 张/秒，SCK 20.6 → 28.4 / 28.9 张/秒。
- 连续输入（probe）：密集矩形基线 CDP 69.5、SCK 44.3、`zoomonly` 67.3/42.4、默认 83.3/53.2、`pair` 82.9/52.8 张/秒；`pair` 的输入后下一次 Worker 提交/回报间隔 P50 约 2.0–2.3 ms，P95 约 3.6–32.4 ms（密集首段仍有冷启动尖峰）；仅 CSS 投影的基线/默认在松开输入前大多不提交 Worker 帧，故其“输入→Worker 回报”不是可见帧延迟。重叠半透明 `pair` 的 P50/P95 约 1.95/3.55 ms。
- 正片叠底回退（标准四段）：基线/默认停稳中位 683.4/681.2 ms，CDP 19.7/19.8，SCK 17.6/16.8 张/秒，呈现器峰值 98.09M/89.25M；修复后无回退。
- 小文档（合成 300 节点）：基线/默认停稳 122.2/82.6 ms，CDP 35.0/35.0，SCK 32.6/31.5，峰值 127.84M/69.84M；摘要一致。
- 真实文件（`01有料素材.fig`，9,403 节点）：基线/默认停稳中位 728.8/741.0 ms（差异处于高负载噪声），CDP 28.4/28.7，SCK 21.8/21.8，峰值相同 61.06M；所有段摘要一致。`Figma-817-native-original.fig`：基线/默认 749.5/697.0 ms，CDP 27.9/29.5，SCK 20.8/21.9，峰值相同 61.06M；摘要一致。两个真实文件未观察到 `VIEWPORT_SOLIDS` 的显著停稳变化，也未观察到回退或精确性变化。
- CPU-only/软件回退（`--core-cpu-only`，小文档）：基线/默认停稳 69.7/69.6 ms，rAF P50/P95 8.34/24.77 与 8.34/24.46 ms，CDP 28.9/27.1 张/秒；无 Worker GPU 提交，无错误，初始/停稳 RGBA 摘要一致；两条路径均通过严格 CPU 帧契约。

## 复现与回归范围

```sh
# 最终候选默认构建（视口批绘默认开，GPU 缩放 opt-in）
CARGO_BUILD_JOBS=2 node frontend/design-desktop/scripts/build.mjs --fast --separate-binaries
# 关闭开关负对照
VITE_DESIGN_VIEWPORT_SOLIDS=0 CARGO_BUILD_JOBS=2 node frontend/design-desktop/scripts/build.mjs --fast --separate-binaries
# 显式启用 GPU 缩放（与默认开启的视口批绘组合）
VITE_DESIGN_GPU_ZOOM=1 CARGO_BUILD_JOBS=2 node frontend/design-desktop/scripts/build.mjs --fast --separate-binaries
node frontend/design-desktop/scripts/benchmark-workspace-nodes.mjs --camera-only --dense
```

测试与静态检查（本工作树最终源码）：`bun run typecheck` 通过；`bun run test:render-contracts` 127 项通过；`bun run test:renderer-contracts` 55 项通过；`node scripts/check-repo-contracts.mjs` 0 违规；`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` 28 项通过；`frontend/design-desktop/test/build-inputs.test.mjs` 12 项通过；聚焦 Vitest（`committed-viewport`、`navigation-backing`、`complete-presentation`、`resident-frame`、`compositor-solid-shaders`、`viewport-solids`、`camera-cadence`、`use-navigation-zoom`、`navigation-zoom`、`progressive-damage`）10 文件 384 项通过；`pan-zoom-retained-swap.test.mjs` 3 项通过；`git diff --check` 通过。未运行发布包、Windows、Linux、144 Hz 或其它 GPU 的实机验收。

## 限制

- 单机 macOS/Apple M2 Pro/Metal 3 结果；同期其它代理有构建/基准任务（记录到的宿主 1 分钟负载约 4–54），原始数据记录每个运行的宿主负载，绝对值随负载漂移，结论依赖同轮交替对照与摘要一致性；原始路径数据保留在 `.local/perf-viewport-solids-gpu-zoom-1220/raw/` 供更安静环境复核。未在 Windows/Linux/144 Hz 或其它 GPU 上做实机验收。
- 连续合成滚轮测试驱动器曾在旧批次出现个别相机目标漂移的运行（不同段落到不同倍率，摘要随之改变）；这些运行已标出/重跑，最终批次的 41 次 probe 与 24 次连续缩放运行的跨 arm 摘要全部一致。合成事件不等于真实触控板时间戳，也不保证每个事件都被产品输入路径接收。
- 呈现器峰值字节只覆盖 `compositorBytes` 记账，不代表渲染器工作纹理、系统合成器、总显存或进程峰值。
- ScreenCaptureKit 在约 120 Hz 窗口上通常只捕获约 50–60 张/秒；CDP screencast 有编码/确认背压；两者都是窗口/合成器观察层，不是物理面板扫描输出，也不能把 `onSubmittedWorkDone()` 或 Worker 提交次数当作显示呈现。
- 合成场景用于覆盖密集批绘、混合回退、滤镜和描边边界；真实文件与 CPU 回退结果仅覆盖本次列出的夹具。

## 参考

- W3C WebGPU CRD (2026-11-16): https://www.w3.org/TR/webgpu/
- Chromium RenderingNG architecture / overview: https://developer.chrome.com/docs/chromium/renderingng-architecture ，https://developer.chrome.com/docs/chromium/renderingng
- Chromium Life of a frame: https://chromium.googlesource.com/chromium/src/+/main/docs/life_of_a_frame.md
- MDN OffscreenCanvas.transferToImageBitmap(): https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas/transferToImageBitmap
- Raph Levien, Swapchains and frame pacing: https://raphlinus.github.io/ui/graphics/gpu/2021/10/22/swapchain-frame-pacing.html
- Figma rendering: Powered by WebGPU: https://www.figma.com/blog/figma-rendering-powered-by-webgpu/
- Skia Graphite (Chromium blog): https://blog.chromium.org/2025/07/introducing-skia-graphite-chromes.html
- Zed GPUI 120 FPS: https://zed.dev/blog/videogame ，https://zed.dev/blog/120fps
- Real-Time Rendering 4e: https://doi.org/10.1201/b22086 ；Level of Detail for 3D Graphics: https://www.lodbook.com/ ；Blumofe & Leiserson: https://doi.org/10.1145/324133.324234
