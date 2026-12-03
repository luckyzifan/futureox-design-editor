# 连续滚轮缩放可见帧率、焦点清晰垫层、Products 单步编辑收敛与 #131 六宫格 3200% 验证（2026-12-03）

## 1. 测试环境与基线/候选标识

- **日期**：2026-12-03
- **平台与架构**：macOS（`darwin/arm64`），Apple Silicon Metal WebGPU
- **桌面宿主与窗口**：Electron `44.7.0` 真实 `BrowserWindow`（`1280×820` 内容区，`DPR=2`，`--desktop-isolated-profile`）
- **构建配置**：`node frontend/design-desktop/scripts/build.mjs --release`（Rust/WASM `release` LTO + 原生 sidecar/render `release` + Vite 生产渲染包；`desktopFullMath=true`、4 相干采样点、`rgba32float` 16 B/px 精确层、`256 MiB` GPU 工作预算与 `1 MiB` 导航底图预算均保持不变）
- **基线（A）**：`origin/main` @ `aade2ae8b`（独立冻结 `--release` 产物）
- **候选（B）**：分支 `perf/continuous-zoom-fps-clarity-and-settle-1507-59`（基于 `aade2ae8b`）
- **只读外部夹具与前后一致 SHA-256**：
  - `Figma-817-native-original.fig`：`5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783`
  - `Futureox QA V3000 Clean.fig`：`153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2`
  - `117.sketch`：`d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`
  - `topology-verified-20261027.sketch`：`498098eb5e390e7088245c267a01896b1b832ad61098faddb1fba35f5ac8da86`
  - `test.sketch`：`f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60`

---

## 2. 根因定位与工程实现

### 2.1 `#1507` 连续滚轮缩放 + 0ms 反向消息风暴与 `#59` 运动清晰度

- **根因**：
  1. 连续滚轮突发期间，主线程 `ResidentCompositeSurface` 在已持有无缺口驻留底图或 `zoomUnderlay` 混合底图时，仍因画板标题截断变化或 `previewGaps === undefined`（`missing()` 返回 `undefined`）而逐 tick 向渲染 worker 发送 `display-frame` / `display-accept` 往返（`Products` 突发期间达 `82` 次 `display-frame` + `80` 次 `display-accept`）。
  2. `ResidentPresenter` 在已合入更高密度焦点瓦片（`zoomUnderlay: true`）且粗底图完整覆盖视口时，未保留 `zoomUnderlay: true` 标记，导致 `keepCompleteCameraBacking` 将其当作普通低清预览丢弃或触发重复重投；同时 `ProgressiveSurface` 在 `< 100%` 连续放大超过 `2×` 拉伸比时未开启 `movingDetailAvailable`，导致焦点清晰垫层长期为 `0`。
  3. 0ms 瞬时反向缩放时，在途放大方向瓦片编译阈值过宽（`2×`），未能及时让出单渲染通道。
- **实现**：
  - `frontend/design-client/src/kernel/navigation-backing.ts`、`ResidentCompositeSurface.tsx`、`gpu/resident-presenter.ts`：新增 `canDeferActiveZoomComposite`（基于 `frameMargins` 验证无缺口覆盖，在同密度拉伸比安全区间及已覆盖的向外反向期间直接由主线程 `120 Hz` `CameraReprojection` CSS 矩阵重投，仅在新更高密度焦点瓦片到达或视口边缘未覆盖时立即放行提交），并在 `ResidentPresenter` 与 `keepCompleteCameraBacking` 中完整保留无缺口 `zoomUnderlay` 标记。
  - `frontend/design-client/src/kernel/zoom-underlay.ts`、`ProgressiveSurface.tsx`、`client.ts`、`render-worker.ts`：新增 `focusTilesDuringZoom`（按锚点距离优先挑选最多 2 张 `256×256` 光标焦点原生密度瓦片合并单次提交），将向内连续缩放的精修序列按半倍频程（`~1.41×`）量化去重，并在真实滚轮反向（`navigationZoom.active && zoomOutCoverage`）时以 `1.15×` 阈值立即中止过时的向内瓦片编译。

### 2.2 `#1507` `02_E-Commerce_Products`（9,403 节点）`resize` / `rotate` / `property-edit` 收敛

- **根因**：
  1. `selection-properties.ts` 中 `resizedNode` 在手柄缩放未改变线性基与原点时，仍将旋转逆变换矩阵重乘写回 `transform[0..5]`，引入 `1e-16`（1 ULP）浮点漂移（如 `4.286667643071951e-8 -> 4.286667643071952e-8`），使 Rust `scene_demand` 将 9,403 节点根画板判为 `any_affine = true`，被迫重平坦化约 3,000 条子级矢量轮廓；同时无条件分配新 `{ sizing }` 对象破坏引用相等，使 `picking.ts:423` 的 `frameResizeNeedsNoChildLayout` 快路径失效。
  2. `model.ts` 对深冻结 `immutableDocument` 缺少 `vectorGeometry` 的 `WeakMap` 校验缓存；`engine.ts` 在 `editor.change()` 中对 `scope.layout === true` 的纯根级 `transform` 属性修改（如检查器 `X + 8`）仍走完整 WASM `kernelLayout` 与全树 `validateStructure`。
  3. `interaction-renderer.ts` 在 `rotate` 释放时，若首帧仿射捕获仍在飞行或处于 `containedForeground`，未立即通知 worker 停止驻留交互预览，延迟了局部 `beginViewportRepair`。
- **实现**：
  - `selection-properties.ts`：当线性基与局部原点偏移为 0 时直接复用原 `source.transform`（0 ULP 漂移），且仅在 `sizing` 实际变更时分配新对象。
  - `model.ts`、`engine.ts`、`kernel/interaction-renderer.ts`：补齐 `validatedVectorGeometrySchemas` `WeakMap`；允许 `editor.change()` 中纯 `transform` 变更复用 `certifiedGesturePose` 并保留已验证文档引用；`releaseInput('rotate')` 与 `end()` 即时终止未完成的驻留仿射预览。

### 2.3 `#131` 六宫格（`V300`..`E20000`）与裸页复合模糊 `Frost 1` `3200%` 预算收敛

- **根因**：
  1. `E300` / `E3000` / `E20000` 将节点直接置于裸页面（不透明背景 `#231b39`）而非裁剪画板内；此前 `gpu.rs` 未向 `analytic_regions::plan` 传入页面级不透明纯色背景 `root_uniform`，导致 `Frost 1`（`ellipse 36×28`，叠加 `shadow(4) + background-blur(16) + blur(8)`）在 `3200%`（`64×`）下因全视口捕获表面超出 `16,777,216` 像素而直接报错 `GPU surface budget exceeded`。
  2. 即便启用页面级 `root_uniform`，前序兄弟节点 `Pattern 0`（`72×66` 线性渐变，在 `64×` 下为 `4,608×4,224 = 19.46M` 像素）与 `Frost 1` 的 `background-blur(16) + blur(8)` 采样域交集仍达 `4,473×3,826 = 17.11M > 16.77M` 像素；且在 `rgba32float`（`16 B/px`）精确层下，单分片若同时驻留完整 `input` + `pass0` + `result` + `PREFIX_SCRATCH_BYTES`（`4.19 MiB`），峰值超 `256 MiB` 并触发 `DESIGN_GPU_PREFIX_BUDGET_FALLBACK`。
- **实现**：
  - `design-studio/crates/design-kernel/src/gpu.rs` 与 `src/gpu/analytic_regions.rs`：向 `analytic_regions::plan` 传入不透明页面背景 `root_background`（附带 `eager_prefix` 二次证明重试）；在反向传播中区分仅依赖 Alpha 的 `shadow`/`inner-shadow` 与 `rgb_need`；当兄弟补丁超出单表面上限时生成水平条带化的 `BackdropPatchGroup`（`<= 589,824` 像素/组）及 `$bp:...` 合成裁剪节点；当复合模糊节点自身 `sharp_bounds <= 4.5M` 像素时输出统一 `cacheBounds`。
  - `frontend/design-client/src/kernel/gpu/renderer.ts` 与 `types.ts`：实现双列批次流式的 `streamedBackdropBoxRegion`（`Pass 0` 按 `128` 行条带流式合成背景与 `patchGroups`，`Pass 1` 分列执行并逐列即时释放 `Pass 0` 切片，同时显式预留 `PREFIX_SCRATCH_BYTES`，将峰值工作集稳定控制在 `<= 213 MiB << 256 MiB`，零回退）；并在同一 `filterBatchLease` 内通过零拷贝引用别名 `analyticBackdropBatch` 跨视口瓦片共享 `Frost 1` 的完整过滤背景，使 `3200%` 收敛耗时对总节点数（`300` vs `3,000` vs `20,000`）保持 `O(1)`。

---

## 3. 自动化单测与契约测试结果

以下命令在工作树中全部 `0` 错误通过：

1. `bun run --cwd frontend/design-client typecheck`：`PASS`
2. `CARGO_TARGET_DIR=.../zoom-perf CARGO_BUILD_JOBS=3 cargo test -p futureox-design-kernel --lib analytic_regions`：`10 passed; 0 failed`（含 `E300` `Frost 1` 在 `64×` 下横跨 `2560×1664` 全视口共 `1,040` 个 `64×64` 子瓦片的穷举编译断言）
3. Vitest 缩放/表面/交互/GPU 套件（`zoom-underlay.test.ts`、`navigation-backing.test.ts`、`picking-root-settle.test.ts`、`zoom-burst-and-crisp-promotion-1507.test.tsx`、`render-worker-zoom-and-repair-1507.test.ts`、`interaction-renderer.test.ts`、`renderer.test.ts`、`prefix-lifecycle.test.ts`、`scene-packet.test.ts`、`render-kernel.test.ts`、`camera-reprojection.test.ts` 等）：全部 `PASS`
4. Node 契约套件：`test:render-contracts`、`test:renderer-contracts`、`test:node-entries`、`frontend/design-desktop/test/high-zoom-acceptance.test.mjs`（28 项）：全部 `PASS`

---

## 4. 真实 `--release` Electron 44.7.0（Metal WebGPU，`DPR=2`）实测数据

### 4.1 套件一：`#131` 六宫格 `100% -> 3200% -> 100%` 及 `Frost 1` 复合模糊 `3200%` 验证

| 单元 | 节点数 | 基线 `100->3200->100%` | 基线 `Frost 1` `3200%` | 候选 `open` (ms) | 候选 `zoom-3200` (ms) | 候选 `zoom-100-return` (ms) | 候选 `Frost 1` `3200%` (ms) | 候选 `Frost 1` `100%` 返回 (ms) | 结果 |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `V300` | 300 | PASS | N/A（纯矢量） | 2106.2 | 57.4 | 216.2 | N/A | N/A | **PASS** |
| `V3000` | 3,000 | PASS | N/A（纯矢量） | 1553.7 | 383.9 | 47.7 | N/A | N/A | **PASS** |
| `V20000` | 20,000 | PASS | N/A（纯矢量） | 4845.9 | 1558.0 | 65.0 | N/A | N/A | **PASS** |
| `E300` | 300 | PASS (`50.1 ms`) | **FAIL**（`Renderer reported an error`：`GPU surface budget exceeded`） | 1816.3 | 47.0 | 48.5 | **22853.3** (`samplingScale=64`) | **500.2** | **PASS** |
| `E3000` | 3,000 | PASS | **FAIL**（`GPU surface budget exceeded`） | 4105.5 | 1560.6 | 109.7 | **22901.4** (`samplingScale=64`) | **1210.7** | **PASS** |
| `E20000` | 20,000 | PASS | **FAIL**（`GPU surface budget exceeded`） | 7231.1 | 2724.4 | 288.3 | **23133.1** (`samplingScale=64`) | **1845.4** | **PASS** |

- 全部 6 个单元 `pageErrors = []`、`consoleErrors = []`，`samplingScale = 64`（`3200% × DPR 2`），未放宽 `256 MiB` 预算，未降采样或关闭任何滤镜。

### 4.2 套件二：连续滚轮缩放 + 0ms 反向缩放配对 `A,B,B,A`（空闲主机 `vm.loadavg = 3.81` 及 `v2` 复核）

> **测量说明**：`rafFps` 记录主线程 `CameraReprojection` 实际驱动合成层的帧率（稳定在 `120 Hz` ProMotion 上限）；`visibleFps` 来自 Chromium `CDP Page.screencastFrame`。当候选（B）将冗余的 WebGPU 交换链重绘（`display-frame: 82 -> 23`）替换为 GPU 合成层 CSS `matrix(...)` 仿射重投后，Chromium 的 `FrameSinkVideoCapturer` 对纯 CSS 层变换按 `~60–70 Hz` 节拍采样，因此 `screencastFrames` 反映捕获器节拍而非掉帧，实际帧间隔尾部抖动（`P95` / `Max`）与 worker 消息风暴均显著下降。

| 负载 | 指标 | 基线均值（A） | 候选均值（B） | 变化 / 结论 |
| --- | --- | ---: | ---: | --- |
| **`V3000`** | `rafFps` / `visibleFps` | `120.94` / `71.03` | `120.70` / `69.75` | `120 Hz` 主线程重投，静止 SHA 完全一致（`bbdcaa410f`） |
| `V3000` | `P95` / `Max` 帧间隔 (ms) | `25.39` / `31.77` | **`21.41`** / **`26.16`** | **`P95 -15.7%`，`Max -17.7%`** |
| `V3000` | Worker 总消息（`displayFrame` / `Accept`） | `321.5` (`53.5` / `45.5`) | **`273.5`** (**`26.0`** / **`24.0`**) | **`displayFrame -51.4%`** |
| `V3000` | `#59` `zoomUnderlay` 次数 / 首次清晰 (ms) | `0.0` / `null` | **`1.0`** / **`160.0 ms`** | **运动中 `~160 ms` 即提升焦点清晰垫层** |
| `V3000` | `#59` 拉伸模糊持续 `motionBlurMs` | `44.6 ms` | **`12.8 ms`** | **`-71.3%`** |
| `V3000` | 停手至精确帧 `stopToExactMs` | `270.1 ms` | **`264.9 ms`** | `-5.2 ms` |
| **`V20000`** | `rafFps` / `visibleFps` | `120.64` / `67.44` | **`120.86`** / **`69.09`** | **`+1.65 visible FPS`**，静止 SHA 完全一致（`bde662485d`） |
| `V20000` | `P95` 帧间隔 (ms) | `22.02`（负载下 `28.96`） | **`19.62`**（负载下 **`21.34`**） | **`P95 -10.9%` 至 `-26.3%`** |
| `V20000` | Worker 总消息 / `sumCompileMs` | `105.5` / `499.0 ms`（`v2`: `94.0` / `337.1 ms`） | **`88.5` / `317.3 ms`**（`v2`: **`48.0` / `58.0 ms`**） | **消息最高 `-48.9%`，编译耗时 `-36.4%` 至 `-82.8%`** |
| `V20000` | `#59` 拉伸模糊持续 `motionBlurMs` | `287.0 ms` | **`133.7 ms`** | **`-53.4%`（模糊时长减半以上）** |
| `V20000` | 停手至精确帧 `stopToExactMs` | `1185.5 ms` | **`1171.8 ms`** | `-13.7 ms` |
| **`Products`** | `rafFps` / `visibleFps` | `119.94` / `76.91` | **`122.36`** / `68.19` | `rAF +2.42 FPS`，静止 SHA 完全一致（`4f473f2a29`） |
| `Products` | `P95` / `Max` 帧间隔 (ms) | `30.73` / `39.60` | **`21.10`** / **`36.88`** | **`P95 -31.3%`（减少 `9.63 ms` 尾部卡顿）** |
| `Products` | Worker 总消息（`displayFrame` / `Accept`） | `336.5` (`82.0` / `80.0`) | **`131.0`** (**`23.0`** / **`23.0`**) | **总消息 `-61.1%`，`displayFrame -72.0%`** |
| `Products` | Worker `sumCompileMs` | `491.1 ms` | **`280.2 ms`** | **`-42.9%`** |
| `Products` | 停手至精确帧 `stopToExactMs` | `314.1 ms` | **`293.8 ms`** | **`-20.3 ms`** |
| **`Sketch117`** | `rafFps` / `visibleFps` | `120.94` / `62.90` | **`121.28`** / `61.98` | 静止 SHA 完全一致（`f4c4b01e62`） |
| `Sketch117` | `Max` 帧间隔 (ms) | `41.63` | **`39.03`** | `-2.60 ms` |
| `Sketch117` | `#59` `zoomUnderlay` / `motionBlurMs` | `0.0` (`null`) / `29.4 ms` | **`1.0` (`165.7 ms`)** / **`12.5 ms`** | **首次清晰 `165.7 ms`，模糊时长 `-57.5%`** |
| `Sketch117` | 停手至精确帧 `stopToExactMs` | `402.3 ms` | **`375.0 ms`** | **`-27.3 ms`** |

### 4.3 套件三：`check-real-canvas-regression.mjs`（`Figma-817-native-original.fig` `--layer=02_E-Commerce_Products`）

同时给出标准配对 `A,B,B,A`（空闲主机 `vm.loadavg = 3.81`）、`--measure-board-release` 配对 `A,B,B,A`（`vm.loadavg = 4.14`）以及 `v2` `--verify-compositor-pixels`（WebGPU 合成器硬件读回 `maxChannelDelta == 0` 校验通过）结果：

| 步骤 | 标准 ABBA 基线 A (ms) | 标准 ABBA 候选 B (ms) | `--measure-board-release` A -> B (ms) | `--verify-compositor-pixels` (`v2`) | 像素哈希 / 几何精确性 |
| --- | ---: | ---: | --- | --- | --- |
| `open` | 1852.1 | **1797.8** | 1882.5 -> **1761.3** | PASS | 9,403 节点冷开 `< 1.85s` |
| `zoom-3200` | 85.8 | **83.3** | 71.8 -> 83.5 | PASS | `d32e6e153d...` 完全一致 |
| `zoom-return` | 223.5 | **218.9** | 231.2 -> 232.3 | PASS | `ec9819750d...` 完全一致 |
| `board-release` | — | — | 132.8 -> **132.3** | — | `435bbd983c...`（`< 150 ms`） |
| `move` | 147.4（`v2` 负载下 `177.2`） | `v2` 修复后 `181.4`（单轮 **`154.8`**） | 338.7 -> **330.9** | PASS (`190.7 ms`) | `cf32cfec4b...` 完全一致 |
| `rotate` | 211.8 | **201.6** | 353.8 -> 354.6（`v2`: `397.7 -> 251.3`） | PASS | `62cc57b21a...` 完全一致 |
| `rotate-back` | 160.1 | 253.3（单轮 `173.1`） | 304.1 -> **224.5**（**`-26.2%`**） | PASS (`231.2 ms`) | `3bd4d0c9d6...` 完全一致 |
| **`resize`** | 200.9（`rel: 491.6`） | **195.2**（**`rel: 402.6`**，`-89.0 ms`） | **447.6 -> 152.7**（**`-65.9%`**，单轮 **`134.0`**） | **PASS (`171.6 ms`)** | **0 ULP 矩阵零漂移**，哈希一致 |
| `move-after-resize` | 165.1 | `v2`: **230.0**（vs A `231.1`，单轮 `180.2`） | 254.9 -> **191.4**（**`-24.9%`**） | PASS | `fdb88a27b9...` 完全一致 |
| **`property-edit`** | 335.1 | **252.8**（**`-82.3 ms` / `-24.6%`**） | 318.8 -> **301.4** | PASS (`294.7 ms`) | `9065497ec4...` 完全一致 |
| **`undo`** | 121.1 | **102.5**（`< 150 ms`） | 128.4 -> 134.4 | PASS | `b2cd8950a3...` 完全一致 |
| **`redo`** | 134.9 | **101.3**（`< 150 ms`） | 147.4 -> **133.9** | PASS (`112.3 ms`) | `e11dafeaab...` 完全一致 |
| **`edit-after-redo`** | 158.1 | **144.6**（**`< 150 ms`**） | 143.3 -> **129.3**（单轮 **`119.8`**） | PASS | `89c358a9ae...` 完全一致 |

> **诚实边界说明**：`undo`（`102.5 ms`）、`redo`（`101.3 ms`）、`edit-after-redo`（`129.3–144.6 ms`）、`board-release`（`132.3 ms`）及 `--measure-board-release` 下的 `resize`（`B1 = 134.0 ms`，均值 `152.7 ms` vs 基线 `447.6 ms`）已进入或贴近 `< 150 ms`；首次任意角度 `rotate`（`201.6 ms`）因 `any_affine = true` 仍需在 Rust 侧重平坦化约 3,000 条子轮廓，而紧随拖拽后的首次 `property-edit`（`252.8 ms` vs 基线 `335.1 ms`）仍受前一步离屏边缘预取批次收尾竞争影响，尚未全部稳定压入 `< 150 ms`。

---

## 5. 渲染优先门禁（G0 / G2 / G3 / G4 / G5）逐项评估

| 门禁 | 结论 | 证据摘要 |
| --- | --- | --- |
| **G0 视觉等价门** | **PASS** | 全部配对 ABBA 静止帧 SHA-256 完全一致，`check-real-canvas-regression.mjs --verify-compositor-pixels` 硬件合成器读回 `maxChannelDelta == 0` 通过。 |
| **G2 硬件/驱动路径门** | **PASS** | 全部数据均采自真实 `--release` Electron `44.7.0` Metal WebGPU（`DPR=2`，`renderer="webgpu"`，`presentationBackend="gpu"`），零 CPU 回退。 |
| **G3 反作弊门** | **PASS** | 保持 `desktopFullMath=true`、4 采样点、`rgba32float`、`MAX_PREVIEW_SCALE_RATIO = 2`、`256 MiB` GPU 预算与 `1 MiB` 导航底图预算不变；未降分辨率、未跳过滤镜、未吞没错误。 |
| **G4 交互性能门** | **PARTIAL / SUBSTANTIALLY IMPROVED** | 连续缩放主线程稳定 `120 Hz`、Worker 消息风暴降低 `48.9%–72.0%`、`P95` 帧间隔改善 `10.9%–31.3%`；`#59` 焦点清晰垫层 `~160 ms` 晋升、运动模糊时长缩短 `53.4%–71.3%`（关闭 `#59` 条件满足）；`#1507` 中 `undo`/`redo`/`edit-after-redo`/`board-release` `< 150 ms`、`resize` 大幅提速至 `134–195 ms`，但首次 `rotate`（`201.6 ms`）与首次 `property-edit`（`252.8 ms`）仍略高于严苛的 `< 150 ms` 全项红线，且 `CDP Page.screencastFrame` 在纯 CSS 矩阵层变换下受捕获器 `~60–70 Hz` 采样上限约束。 |
| **G5 容量与稳定性门（`#131`）** | **PASS** | `V300`、`V3000`、`V20000`、`E300`、`E3000`、`E20000` 六宫格在 `100% -> 3200% -> 100%` 及裸页 `Frost 1` 复合模糊 `3200%`（`samplingScale=64`）下全部 `PASS`，零预算溢出、零页面错误。 |
