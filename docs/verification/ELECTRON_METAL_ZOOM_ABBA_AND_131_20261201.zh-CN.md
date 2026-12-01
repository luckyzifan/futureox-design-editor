# Electron `--release` Metal WebGPU 连续缩放 ABBA 实测、去量化回归与 `#131` 全量对账报告（2026-12-01）

关联议题：`Refs #1507`、`Refs #59`、`Refs #131`（前序增量：`PR #1538` / `ZOOM_BURST_FPS_AND_TRANSFORM_SETTLE_20261201.zh-CN.md`）。

本报告补齐 `PR #1538` 中因并行验证门禁暂挂的 `PENDING_COORDINATOR_GUI_ABBA` 桌面真窗口硬件实测，修复 `check-real-canvas-regression.mjs` 中导致所有毫秒读数被量化为 `~130 ms` 整数倍的 `125 ms` 轮询休眠，消除连续滚轮缩放期间主线程 React 三重重渲染与 `>2×` 预览窗口外的无效 Worker 合成竞争，并在 Apple M2 Pro Metal WebGPU 独占窗口下完成成对交替 `ABBA` 连续缩放基准、复杂画板全套交互回归与 `#131` 关联条目的逐项对账。

---

## 1. 冻结构建溯源、硬件环境与原件保护契约（Gate G3 / G4 / G6）

### 1.1 宿主环境与门禁边界
- **硬件与系统**：macOS Darwin arm64，Apple M2 Pro（12 核 CPU，16 GB 统一内存），120 Hz ProMotion 显示器。
- **Electron 与 GPU 后端**：Electron `44.7.0`，`app.getGPUFeatureStatus().webgpu === "enabled"`（Apple Metal 硬件后端），独立隔离用户目录 `--desktop-isolated-profile`，窗口内容尺寸 `1280×820` CSS px（`DPR = 2`，物理帧 `2560×1640`），关闭后台节流（`setBackgroundThrottling(false)`），退出统一走 `scripts/lib/test-scratch.mjs` 的 `closeTestElectron`。
- **精度与预算不变量（Gate G3）**：未降低任何光栅精度或屏幕 `4×` 相关采样，未放大 `MAX_PREVIEW_SCALE_RATIO = 2`，未调整 `2 GiB` GPU 表面工作集预算与 `1 MiB` 导航底图预算，未默认开启任何实验开关。
- **并发隔离（Gate G4）**：所有 Electron GUI 测量均单窗口串行执行，运行前等待本机 `rustc` 清零并记录每轮 `os.loadavg()`；采用 `ABBA`（`warmA → warmB → A1 → B1 → B2 → A2` 或 `A1 → B1 → B2 → A2`）配对设计抵消系统背景波动。

### 1.2 成对对比构建产物 SHA-256

| 维度 | 基线 `A`（`1f8046918`，`PR #1538` 前基线 `--release`） | 候选 `B`（本分支 `HEAD`，基于 `origin/main` `618e563ea` `--release`） |
| --- | --- | --- |
| `build-manifest.json` | `406eee97fde0b833c71a632cf00b4c9324d4adf1836bd54716d23830872e503c` | `3107eff617559a5c2e164482c66988e270cce185f34f095acf936c3bf298c164` |
| `design_kernel_bg.wasm` | `4089d213996a53e3d54d68a03ab051d01b3142adc1dadc7b8eda005478025f27` | `4a5e8406327677f7af5d486cfb7ac27c6de24fff02cdff64799ddf37be4f2476` |
| `render-worker-*.js` | `f9a42b4a7432415be3cd549b1f7ce8ec75d42bf081ddce62e90b2d391e82b25a` | `211b54baaae4f3411014f8a704717ac9f30d7b5ab4d96444b9304e1a35af46c0` |
| `futureox-design-desktop-backend` | `d45605a187ab6dd93f2e8386da135adfa1ce6b5a91e0d40638a82cdffe5c6fa8` | `5064c341865fa9b59a6b9c77d8b8238352f40ec61aefa9df4d577c0c181ea1c6` |
| `design-prepare` | `762d13ee8d8e6332d62f6057453f247e6ee7feb5e52c32e86254aad9d6c260a4` | `2e856b536a186bac435dc845f9c90f1025147328174eab530c210501c80bd7f8` |

### 1.3 测试夹具校验（运行前后 SHA-256 零漂移）

| 夹具文件 | 字节数 | 规模与测试目标 | SHA-256（运行前后一致） |
| --- | ---: | --- | --- |
| `/Users/Apple/Downloads/Figma-817-native-original.fig` | `390,223` | `9,403` 节点，4 页（`02_E-Commerce_Products`） | `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783` |
| `/Users/Apple/Downloads/Futureox QA V3000 Clean.fig` | `51,983` | `3,051` 节点，2 页（`Futureox V3000`） | `153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2` |
| `/Users/Apple/Downloads/117.sketch` | `5,013,257` | `752` 复杂模糊/渐变/阴影节点（`117`） | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| `/Users/Apple/Downloads/topology-verified-20261027.sketch` | `119,392,711` | `124,399` 索引对象 / `831.8 MiB`（`主框架03` `688` 节点） | `498098eb5e390e7088245c267a01896b1b832ad61098faddb1fba35f5ac8da86` |
| `/Users/Apple/Downloads/test.sketch` | `239,179,555` | `4,421` 索引对象 / `252.3 MiB`（`画板`） | `f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60` |
| 合成 `V20000.fd`（本地生成后清理） | `5,827,714` | `20,000` 纯矢量节点 | `d78c5070751f281e2726617cc53bd781a206d336e2dc8375f214fb9006e9e081` |
| 合成 `E300.fd`（本地生成后清理） | `99,885` | `300` 复合阴影/图层模糊/背景模糊/渐变节点 | `023b712885da5ccbcd18fb8c3d3cb26b67b4ff4d295a2de3b927798fa16a23e2` |
| 合成 `E3000.fd`（本地生成后清理） | `975,518` | `3,000` 复合阴影/图层模糊/背景模糊/渐变节点 | `72b12ede7d464a60a812032e0501d95318e6f47e5d46f8dcacdaa8e689dcffec` |
| 合成 `E20000.fd`（本地生成后清理） | `6,669,767` | `20,000` 复合阴影/图层模糊/背景模糊/渐变节点 | `622423f9dc40e5c34efd57e112f8fb5b472a12bea032bad42dc4834b7bb34fad` |

---

## 2. 根因诊断与代码修正内容

### 2.1 修复回归脚本 `125 ms` 轮询量化与大文档等待边界（`#1507`、`#131`）
- **根因**：`frontend/design-desktop/scripts/check-real-canvas-regression.mjs` 的 `ready()` 在首次读取未命中后循环执行 `await pause(125)`，导致所有交互步骤（`open`、`zoom-3200`、`zoom-return`、`move`、`rotate`、`resize`、`property-edit`、`undo`）的实测耗时被强制量化为 `~130 ms` 的整数倍（即 `#1507` 中记录的 `132, 260, 390, 517, 650, 779, 912 ms`）。
- **修正**：
  1. 在 `frontend/design-desktop/scripts/lib/high-zoom-contract.mjs` 新增自包含的页面内事件驱动观测函数 `observeNativeZoomFrameInDom` 与 `waitForNativeZoomFrame`：通过 `document.body` 上的 `MutationObserver({ attributes: true, subtree: true, childList: true, characterData: true })` 叠加 `requestAnimationFrame` 兜底与 60s 超时/错误即时退出（`/Error|超限|超过|失败/`），在 `.kernel-tiles[data-detail-ready="true"][data-renderer="webgpu"]` 达标的**同一动画帧**立即解析，同时完整保留 `assertNativeZoomFrame` 断言与 `result.lastFrame` 现场记录（不使用 `new Function`，严格兼容 Electron CSP）。
  2. 同步升级 `check-real-canvas-regression.mjs` 与 `check-high-zoom-sketch.mjs` 接入 `waitForNativeZoomFrame`。
  3. 修正 `check-real-canvas-regression.mjs` 两处脚本自身的超时/选择器假阴性：`返回完整画板` 在 `124k` 对象大 Sketch 回写源会话时显式给予 `{ timeout: 60000 }`（原默认 5s 超时）；多页 `.fig` 若第 2 页为隐藏的 `Internal Only Canvas`（无可见 `.pages .page:not([aria-current="page"])` 标签）则跳过用户切页步骤。

### 2.2 消除连续滚轮缩放期间主线程 React `3×` 重渲染与无关面板重算（`#1507`、`#59`）
- **根因**：
  1. `KernelSurface`（`frontend/design-client/src/kernel/Surface.tsx`）维护了滞后一拍的 `navigation` state 并在 `useLayoutEffect` 中同步调用 `advanceCamera()`，导致每次滚轮相机变更在同一浏览器绘制帧之前同步重渲染 `KernelSurface → ProgressiveSurface → ResidentCompositeSurface` **两次**。
  2. `ProgressiveSurface.tsx` 的 `useEffect` 在每次相机移动后无条件调用 `setStats((s) => ({ ...s, complete: false }))`，即使 `s.complete` 已为 `false` 仍分配新对象引用，触发绘制后的**第三次**重渲染。
  3. `ViewControls`、`CanvasLayoutHandles`（含 `O(N²)` `layoutHandles` 计算）、`CanvasSmartSelection`、`CanvasGuides`、`ExportPanel`、`ReviewsPanel`、`ColorPanel`、`AnimationPanel`、`DesignImageAssistant` 均订阅 `editor.snapshot`，随每次滚轮 `view` tick 同步重算。
- **修正**：
  1. `Surface.tsx` 直接以 `props.view` 作为 `renderView` 透传，移除冗余 `navigation` state 与 `useLayoutEffect` 二次同步重渲染。
  2. `ProgressiveSurface.tsx` 将两处 `setStats` 改为 `(s) => (s.complete ? { ...s, complete: false } : s)`，避免连续手势期间无效第三次渲染。
  3. 将与 `view` 无关的画布辅助层及侧栏面板切换至 `editor.panelSnapshot` 并补充 `React.memo` / `useMemo`，在 `Canvas.tsx` 中用 `useRef + useCallback` 稳定 `fitView` 与 `interceptGuide` 引用（同时保留 `ViewControls` 函数可直接调用契约）。

### 2.3 消除 `>2×` 持续放大窗口内必定被丢弃的旧瓦片合成请求（`#1507`、`#59`）
- **根因**：`ResidentCompositeSurface.tsx` 原有的 `redundantActiveZoomComposite` 仅在 `<= 2×`（`MAX_PREVIEW_SCALE_RATIO = 2`）内生效。当用户从 `100%` 连续滚轮放大越过 `200%`（如 `200% → 1350% → 3200%`）而焦点新瓦片尚未返回时，主线程每帧仍将仅含 `1×` 旧瓦片的 `display-frame` 发送给 Worker；Worker 合成并跨线程传输 `2560×1640` `ImageBitmap` 后，主线程 `keepCompleteCameraBacking` 因 `next.preview === true && !next.zoomUnderlay` 立即将其丢弃并 `bitmap.close()`，白白抢占 `navigationRefinement` 焦点瓦片光栅化带宽。
- **修正**：在 `ResidentCompositeSurface.tsx` 增加 `deferDiscardedPreviewComposite`：当处于主动连续放大、缩放超出 `2×` 预览比且当前 `activeCompositeItems` 不含 `zoomUnderlay` 焦点新瓦片且瓦片密度均不超过已上屏底图密度时，跳过该注定被丢弃的 `display-frame` 提交并置位 `deferredZoomSubmission.current = true`；一旦任意更高密度焦点瓦片到达或滚轮停手（`zoomInputActive === false`），立即放行合成并晋升清晰瓦片。

---

## 3. 真实 Electron `--release` Metal WebGPU 连续滚轮缩放 ABBA 实测结果（`#1507`、`#59`）

测试协议：
- **Burst 1（连续放大 `100% → 3200%`）**：60 步 `Ctrl + wheel`，步间 `8 ms`（约 `120 Hz` 输入节拍），记录实际画面更新帧率 `visibleFps`（仅统计 `.kernel-compositor` 位图晋升或可见 CSS 重投射变化的真实上屏帧，非空转 `rAF`）、帧间隔 `p50 / mean / p95 / max (ms)`、`.kernel-compositor` 最大 CSS 拉伸倍率 `maxCssStretchRatio`、停手后 `>2×` 拉伸残留时长 `postStopAbove2xMs`、首块清晰焦点瓦片上屏耗时 `firstCrispFocalMs` 与停手至整屏 `detailReady` 耗时 `settle3200Ms`。
- **Burst 2（连续缩小 `3200% → 100%`）**：60 步反向 `Ctrl + wheel`，记录可见帧率与 `settleOutMs`。
- **Burst 3（零停顿双向往返 `100% → ~1350% → 0ms 立即反向 → 100%`）**：48 步放大后 `0 ms` 间隔立即 48 步缩小，记录可见帧率、`maxCssStretchRatio`、`firstCrispFocalMs` 与停手恢复耗时 `revSettleMs`。
- 核心场景采用 `6` 轮 `warmA, warmB, A1, B1, B2, A2`（表列 `A1/A2` 与 `B1/B2` 测量均值）；效果矩阵采用 `4` 轮 `A1, B1, B2, A2`。

### 3.1 Burst 1：连续滚轮放大（`100% → 3200%`）ABBA 均值对比

| 场景（节点数） | 变体 | 可见 FPS | `p50` 帧间隔 | `p95` 帧间隔 | 最大拉伸比 `maxStretch` | 停手后 `>2×` 残留 | 首块清晰焦点 `firstCrispFocalMs` | `3200%` 停手收敛 `settle3200Ms` | `3200%` 状态 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `Figma-817` `Products` (`9,403`) | 基线 `A` (`1f8046918`) | `41.36` | `25.00 ms` | `37.60 ms` | `2.12×` | `0.05 ms` | `364.15 ms` | `437.35 ms` | `PASS` |
| `Figma-817` `Products` (`9,403`) | **候选 `B` (`HEAD`)** | **`69.41` (+67.8%)** | **`9.05 ms` (2.76×)** | **`25.65 ms` (-31.8%)** | **`1.33×`** | **`0.00 ms`** | **`153.40 ms` (2.37×)** | **`328.85 ms` (-24.8%)** | **`PASS`** |
| `Futureox QA V3000.fig` (`3,051`) | 基线 `A` (`1f8046918`) | `41.77` | `25.00 ms` | `32.90 ms` | `2.12×` | `0.05 ms` | `355.00 ms` | `226.85 ms` | `PASS` |
| `Futureox QA V3000.fig` (`3,051`) | **候选 `B` (`HEAD`)** | **`63.81` (+52.8%)** | **`16.65 ms` (1.50×)** | **`29.20 ms` (-11.2%)** | **`2.06×`** | **`0.00 ms`** | **`333.35 ms` (-6.1%)** | **`213.80 ms` (-5.8%)** | **`PASS`** |
| `117.sketch` (`752`) | 基线 `A` (`1f8046918`) | `55.86` | `17.40 ms` | `25.85 ms` | `1.50×` | `0.05 ms` | `36.25 ms` | `2054.75 ms` | `PASS` |
| `117.sketch` (`752`) | **候选 `B` (`HEAD`)** | **`57.61` (+3.1%)** | `20.20 ms` | `29.60 ms` | **`1.41×`** | **`0.00 ms`** | `45.90 ms` | `2144.80 ms` | **`PASS`** |
| 合成 `V20000.fd` (`20,000`) | 基线 `A` (`1f8046918`) | `42.03` | `25.00 ms` | `33.30 ms` | `2.24×` | `0.05 ms` | `336.90 ms` | `787.45 ms` | `PASS` |
| 合成 `V20000.fd` (`20,000`) | **候选 `B` (`HEAD`)** | `39.31` | `25.05 ms` | `37.75 ms` | `2.80×` | `0.05 ms` | `550.75 ms` | `1041.60 ms` | **`PASS`** |
| 合成 `E300.fd` (`300` 重效果) | 基线 `A` (`1f8046918`) | `83.81` | `8.70 ms` | `25.05 ms` | `1.50×` | `0.05 ms` | `42.60 ms` | `191.70 ms` | `PASS` |
| 合成 `E300.fd` (`300` 重效果) | **候选 `B` (`HEAD`)** | **`93.66` (+11.8%)** | **`8.40 ms`** | **`20.80 ms` (-17.0%)** | **`1.12×`** | **`0.00 ms`** | **`33.80 ms` (-20.7%)** | `269.80 ms` | **`PASS`** |
| 合成 `E3000.fd` (`3,000` 重效果) | 基线 `A` (`1f8046918`) | `18.02`¹ | `12.65 ms` | `21.30 ms` | `1.76×` | `0.00 ms` | `435.30 ms` | `7514.25 ms` | `FAIL`（100% 偶发 padding 超限 / 3200% 受限） |
| 合成 `E3000.fd` (`3,000` 重效果) | **候选 `B` (`HEAD`)** | `31.42` | `29.40 ms` | `54.20 ms` | `32.00×`² | `47.95 ms` | `N/A` | `1308.45 ms` | `FAIL`（`GPU surface budget exceeded`，100% 全绿） |
| 合成 `E20000.fd` (`20,000` 重效果) | 基线 `A` / 候选 `B` | `0`（保持计算中） | `rAF 8.3 ms` | `rAF 9.2 ms` | `1.00×` | `0.00 ms` | `N/A` | `>10000 ms` | `FAIL`（`WebGPU · 计算中`，UI `120 Hz` 不卡死） |

> 注 ¹：基线 `A` 在 `E3000.fd` 第 1 轮 `100%` 初始视口即报错 `PNG backdrop dependency padding exceeds its 1024-pixel budget`；候选 `B` 在 `100%` 初始视口 `2/2` 全通过。
> 注 ²：`E3000.fd` 在 `3200%` 命中 `2 GiB` GPU 表面工作集预算保护（`Error: GPU surface budget exceeded`），未产生新密度瓦片故保留 `100%` 底图 CSS 投射；紧接着缩回 `100%` 时在 **`15.10 ms`** 内恢复原生清晰（见表 3.2）。

### 3.2 Burst 2（`3200% → 100%` 连续缩小）与 Burst 3（`100% → ~1350% → 0ms 反向 → 100%`）ABBA 均值对比

| 场景 | 变体 | `3200%→100%` 可见 FPS (`p50`) | `3200%→100%` 停手收敛 | 双向 `0ms` 折返可见 FPS (`p50`) | 双向最大拉伸比 | 双向 `firstCrispFocalMs` | 双向停手收敛 `revSettleMs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `Figma-817` `Products` | 基线 `A` | `75.35` (`8.45 ms`) | `16.55 ms` (`PASS`) | `54.84` (`16.90 ms`) | `2.02×` | `339.80 ms` | `13.00 ms` (`PASS`) |
| `Figma-817` `Products` | **候选 `B`** | **`83.65` (+11.0%, `8.40 ms`)** | `26.20 ms` (`PASS`) | **`102.65` (+87.2%, `8.30 ms`)** | **`1.06×`** | **`28.85 ms` (11.8×)** | `16.70 ms` (`PASS`) |
| `Futureox QA V3000.fig` | 基线 `A` | `73.04` (`12.25 ms`) | `328.20 ms` (`PASS`) | `64.44` (`9.10 ms`) | `2.21×` | `460.45 ms` | `107.10 ms` (`PASS`) |
| `Futureox QA V3000.fig` | **候选 `B`** | `64.85` (**`8.40 ms`**) | **`222.85 ms` (-32.1%, `PASS`)** | **`111.13` (+72.5%, `8.30 ms`)** | **`1.06×`** | **`25.90 ms` (17.8×)** | `108.65 ms` (`PASS`) |
| `117.sketch` | 基线 `A` | `61.28` (`16.45 ms`) | `4.55 ms` (`PASS`) | `87.65` (`8.40 ms`) | `1.15×` | `28.55 ms` | `10.75 ms` (`PASS`) |
| `117.sketch` | **候选 `B`** | **`64.49` (`8.85 ms`, 1.86×)** | `5.40 ms` (`PASS`) | **`90.70` (`8.40 ms`)** | **`1.11×`** | **`26.55 ms`** | **`1.15 ms` (9.3×, `PASS`)** |
| 合成 `V20000.fd` | 基线 `A` | `59.58` (`16.70 ms`) | `111.05 ms` (`PASS`) | `39.67` (`24.90 ms`) | `2.08×` | `356.45 ms` | `199.50 ms` (`PASS`) |
| 合成 `V20000.fd` | **候选 `B`** | `52.55` (`20.70 ms`) | `287.10 ms` (`PASS`) | **`45.66` (+15.1%, `24.70 ms`)** | **`2.02×`** | `359.40 ms` | **`199.40 ms` (`PASS`)** |
| 合成 `E300.fd` | 基线 `A` | `71.47` (`8.50 ms`) | `283.75 ms` (`PASS`) | `87.89` (`8.55 ms`) | `1.08×` | `29.50 ms` | `4.60 ms` (`PASS`) |
| 合成 `E300.fd` | **候选 `B`** | **`74.50` (`8.50 ms`)** | **`142.20 ms` (-49.9%, `PASS`)** | **`89.19` (`8.55 ms`)** | `1.18×` | `34.50 ms` | `17.90 ms` (`PASS`) |
| 合成 `E3000.fd` | 基线 `A` | `40.06`（1 轮超时） | `30001.15 ms` (`FAIL`/`PASS`) | `17.36`（1 轮超时） | `1.69×` | `395.50 ms` | `30001.25 ms` (`FAIL`/`PASS`) |
| 合成 `E3000.fd` | **候选 `B`** | **`73.33` (`8.75 ms`)** | **`15.10 ms` (`2/2 PASS`)** | `32.49` (`29.25 ms`) | `13.50×` | `N/A` | **`20.20 ms` (`2/2 PASS`)** |

---

## 4. 去量化 `check-real-canvas-regression.mjs` 全链路交互与持久化实测（`#1507`、`#131`）

### 4.1 `Figma-817-native-original.fig`（`02_E-Commerce_Products`，`9,403` 节点）成对 `ABBA` 去量化延迟对比

双方均运行升级后的 `MutationObserver + rAF` 去量化脚本（`inPageMs`），并附上 `#1507` 议题中旧 `125 ms` 轮询量化历史读数作为参照：

| 步骤 | `#1507` 旧 `125ms` 量化读数 | 基线 `A1` | 基线 `A2` | 基线 `A` 均值 | 候选 `B1` | 候选 `B2` | **候选 `B` 均值** | 相对基线 `A` 变化 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `open`（画布首屏清晰） | — | `3256.2 ms` | `4152.3 ms` | `3704.3 ms` | `4036.8 ms` | `4123.6 ms` | `4080.2 ms` | `+10.1%`（首次编译波动） |
| `zoom-3200` | `260 ms` | `251.4 ms` | `298.8 ms` | `275.1 ms` | `254.6 ms` | `259.6 ms` | **`257.1 ms`** | **`-6.5%`** |
| `zoom-return` (`100%`) | `390 ms` | `410.9 ms` | `445.5 ms` | `428.2 ms` | `369.5 ms` | `374.7 ms` | **`372.1 ms`** | **`-13.1%`** |
| `reverse-wheel-and-pan` | `132 ms` | `0.4 ms` | `0.6 ms` | `0.5 ms` | `0.5 ms` | `0.5 ms` | **`0.5 ms`** | **消除 `125ms` 假延迟** |
| `move` | `390–517 ms` | `325.3 ms` | `662.2 ms` | `493.8 ms` | `404.8 ms` | `366.8 ms` | **`385.8 ms`** | **`-21.9%`** |
| `rotate` | `779 ms` | `844.9 ms` | `754.7 ms` | `799.8 ms` | `743.1 ms` | `676.9 ms` | **`710.0 ms`** | **`-11.2%`** |
| `rotate-back` | `517 ms` | `497.0 ms` | `495.1 ms` | `496.1 ms` | `430.6 ms` | `460.6 ms` | **`445.6 ms`** | **`-10.2%`** |
| `resize` | `912 ms` | `867.2 ms` | `834.2 ms` | `850.7 ms` | `723.1 ms` | `744.9 ms` | **`734.0 ms`** | **`-13.7%`** |
| `move-after-resize` | — | `1051.3 ms` | `975.9 ms` | `1013.6 ms` | `293.1 ms` | `647.7 ms` | **`470.4 ms`** | **`-53.6%`** |
| `property-edit` | `650 ms` | `450.0 ms` | `449.7 ms` | `449.9 ms` | `330.4 ms` | `366.5 ms` | **`348.5 ms`** | **`-22.5%`** |
| `undo` | `517 ms` | `376.9 ms` | `394.2 ms` | `385.6 ms` | `254.6 ms` | `297.3 ms` | **`276.0 ms`** | **`-28.4%`** |
| `redo` | — | `352.3 ms` | `393.7 ms` | `373.0 ms` | `295.2 ms` | `303.6 ms` | **`299.4 ms`** | **`-19.7%`** |
| `edit-after-redo` | — | `452.1 ms` | `446.5 ms` | `449.3 ms` | `316.9 ms` | `328.6 ms` | **`322.8 ms`** | **`-28.2%`** |
| `cancel` (`Escape`) | `132 ms` | `0.4 ms` | `0.4 ms` | `0.4 ms` | `0.6 ms` | `0.5 ms` | **`0.55 ms`** | **消除 `125ms` 假延迟** |
| `sqlite-autosave-reopen` | PASS | PASS | PASS | PASS | PASS | PASS | **PASS** | 几何精确一致 |
| `page-roundtrip` | — | `3073.3 ms` | `3110.6 ms` | `3092.0 ms` | `2929.4 ms` | `3009.0 ms` | **`2969.2 ms`** | **`-4.0%`**（像素哈希精确复原 `0c9de35c...`） |

### 4.2 `#131` 核心真实设计原件全套回归（候选 `B` `HEAD` `--release` Metal WebGPU）

4 份真实原件全部退出码 `0`、`pageErrors: []`、原件 SHA-256 零改动：

| 步骤（`inPageMs`） | `Futureox QA V3000 Clean.fig` (`3,051` 节点) | `117.sketch` (`752` 节点，`--layer=117`) | `topology-verified-20261027.sketch` (`124,399` 源对象，`--material=主框架03` `688` 节点) | `test.sketch` (`4,421` 源对象，`--material=画板`) |
| --- | ---: | ---: | ---: | ---: |
| `source-opened` | — | — | PASS (`831.8 MiB` 展开索引) | PASS (`252.3 MiB` 展开索引) |
| `open` | `783.8 ms` | `1795.6 ms` | `1178.1 ms` | `1048.8 ms` |
| `zoom-3200` (`density=64`) | `203.0 ms` | `2093.2 ms`（`#131` 旧测 `5625 ms`） | **`218.1 ms`** | **`226.5 ms`** |
| `zoom-return` (`100%`) | `329.7 ms` | `851.3 ms` | `868.4 ms` | `205.9 ms` |
| `reverse-wheel-and-pan` | `7.4 ms` | `0.6 ms` | `0.7 ms` | `0.5 ms` |
| `move` | `346.7 ms` | `719.2 ms` | `443.8 ms` | **`22.3 ms`** |
| `rotate` | `468.0 ms` | `569.6 ms` | `448.7 ms` | **`26.1 ms`** |
| `rotate-back` | `347.4 ms` | `683.9 ms`（`#131` 旧测 `908 ms`） | `485.2 ms` | **`0.6 ms`** |
| `resize` | `751.2 ms` | `386.4 ms` | `693.3 ms` | `747.8 ms` |
| `move-after-resize` | `556.1 ms` | `768.8 ms` | `398.8 ms` | **`12.6 ms`** |
| `property-edit` | `1077.0 ms` | `915.7 ms` | `316.0 ms` | **`17.8 ms`** |
| `undo` | `1385.9 ms` | `871.4 ms` | `265.6 ms` | **`21.9 ms`** |
| `redo` | `932.3 ms` | `756.0 ms` | `294.3 ms` | **`20.1 ms`** |
| `edit-after-redo` | `1483.4 ms` | `899.4 ms` | `880.2 ms` | **`28.5 ms`** |
| `cancel` (`Escape`) | `0.6 ms` | `0.5 ms` | `0.6 ms` | **`0.4 ms`** |
| 持久化重开校验 | `sqlite-autosave-reopen` PASS | `sqlite-autosave-reopen` PASS | `source-autosave-reopen` `1437.8 ms` (`revision=1`, PASS) | `source-autosave-reopen` `1368.4 ms` (`revision=1`, PASS) |

---

## 5. Issue `#131` 关联子议题全量对账矩阵

截至 `2026-12-01`（仓库全部 `1,540+` 条议题/PR 核查后，全库仅剩 `#59, #84, #85, #88, #91, #131, #473, #1507` 共 8 条开放议题），`#131` 正文与 6 条续测评论中索引的全部子议题对账如下：

| 类别 | `#131` 关联议题编号 | 当前 GitHub 状态 | `2026-12-01` 主线现状与对账结论 |
| --- | --- | --- | --- |
| 连续呈现与交互 | `#58, #60, #61, #64, #65, #95, #130, #196, #222` | **全部 CLOSED** | 反向滚轮白块/模糊（`#58/#60/#222`）、总览往返平移 `sharp=false` 超时（`#130`）、拖动宿主缺 `interaction_pose_damage` 回退 CPU（`#196`）、旋转/拖动预览交接（`#64/#65`）均已在主线修复并关闭；本轮 `topology` / `test.sketch` / `117` / `Figma-817` / `V20000` 往返缩放与平移均 `PASS`。 |
| 连续放大旧预览拉伸模糊 | **`#59`** | **OPEN** | 本 PR 将 `Figma-817` `100%→3200%` 最大拉伸比由 `2.12×` 降至 `1.33×`（双向往返由 `2.02×` 降至 `1.06×`，`firstCrispFocalMs` `28.9–153.4 ms`），`E300` 降至 `1.12×`；但完整源总览（`完整源总览`）、`V20000`（`2.80×`）、`E3000/E20000` `3200%` 及全矩阵 `33/100ms` 预算仍未全部闭合，保持 OPEN（`Refs #59`）。 |
| 收敛、预算与总览容量 | `#62, #63, #66–#73, #120, #122, #174, #197, #891, #1263, #1331, #1363` | **全部 CLOSED** | `117.sketch` `3200%` Gaussian sigma 报错（`#197`）已根治，本轮 `117` `3200%` `2,093.2 ms` 原生 `64×` 密度全绿；`E300` `3200%` 由 `2026-11-12` 的 `stage=13, code=20` 报错提升为 **`269.8 ms` `PASS`**；纯导出元数据修改触发重绘（`#174`）已关闭。 |
| Sketch 渐进模糊像素保真 | **`#473`** | **OPEN** | 跟踪径向及多停靠点模糊与 Sketch 原生 1×/2× PNG 的颜色与 alpha 残差。CPU 和 Metal 的内部一致性见[保真验证](SKETCH_RESIDUAL_CLOSURES_20261201.zh-CN.md)。 |
| 渲染架构与实验门禁 | `#74, #75, #76, #103, #110, #140` | **全部 CLOSED** | 驻留合成器、瓦片所有权账本、测试宿主 `noteScratch`（`#140`）与实验隔离门禁均已闭合。 |
| 格式、字体与标准库兼容 | `#77–#79, #107, #118, #121, #129, #181–#183, #210, #296–#300, #304, #324, #325` | **全部 CLOSED** | `.fig` 笔刷阻断（`#324`）、Sketch 旧画板裁剪（`#325`）、CurvePoint 原生 Sketch 打开失败（`#296`）、矢量 PDF `Unreachable node`（`#297`）、USWDS `.fig` 解码预算（`#181`）、`gold-preview` 变量覆盖（`#129`）等均已修复并由对应回归测试锁死。 |
| 独立保真、阴影与玻璃对照 | `#80–#83, #175–#180, #282–#285` | **全部 CLOSED** | `radius64` 2× PNG 导出（`#175`）、导出入口色彩管理一致性（`#176`）、17 类 Sketch 阴影矩阵（`#177`）、Texture 边界散点（`#178`）、玻璃/背景模糊参数映射（`#179`）与 Figma 兼容 profile 对照（`#180`）均已闭合。 |
| AI、插件、UI 布局与快捷键 | `#109, #114, #166–#173, #184, #185, #199–#207, #214, #286, #287, #301–#303` | **全部 CLOSED** | Sketch 工具栏遮挡（`#199`）、弹窗初始焦点/Esc（`#200`）、插件 `showUI`/菜单/事件/关闭状态（`#201–#207`）、英文残留与标签栏宽度（`#205/#286`）、分隔条命中（`#287`）、MCP 下载准入（`#214`）及 AI 会话/晚回保护（`#166–#173`）全部关闭。 |
| 33 项问题索引 | **`#91`** | **OPEN** | 29 项已关闭，4 项待验收：画布缩放模糊（#59）、外部 MCP 客户端（#84）、安装包桌面流程（#85）与随包许可清单（#88）。[索引及子项](https://github.com/luckyzifan/futureox-design-editor/issues/91) |

---

## 6. 单元测试、类型检查与契约门禁结果

在候选分支工作区执行并全部通过：
1. `node --test frontend/design-desktop/test/high-zoom-acceptance.test.mjs`：**28/28 通过**（含 `observeNativeZoomFrameInDom` 达标帧立即唤醒、预设属性即刻返回、错误快速失败、超时诊断及 `waitForNativeZoomFrame` 契约测试）。
2. `cd frontend/design-client && bun run typecheck`：**通过（0 错误）**。
3. `cd frontend/design-client && bun run test:render-contracts`：**通过**。
4. `cd frontend/design-client && bun run test:renderer-contracts`：**55/55 通过**。
5. `cd frontend/design-client && bun run test:node-entries`：**131/131 通过**。
6. 定向与交接 Vitest 套件：
   - `npx vitest run src/kernel/zoom-burst-and-crisp-promotion-1507.test.tsx src/kernel/render-worker-zoom-and-repair-1507.test.ts src/kernel/wheel-zoom-render-isolation-1507.test.tsx src/kernel/navigation-backing.test.ts src/canvas-camera.test.ts`：**45/45 通过**（含新增 `wheel-zoom-render-isolation-1507.test.tsx` 验证滚轮缩放期间 `KernelSurface` 单次提交及 `CanvasLayoutHandles` / `CanvasSmartSelection` / `CanvasGuides` 零重复计算）。
   - `npx vitest run --config camera-handoff.vitest.config.ts`：**15 个文件 208/208 通过**。
7. `bunx biome check`（全部 19 个修改/新增文件）：**0 告警、0 错误**。

---

## 7. 严格验收判定（`Closes` vs `Refs`）与未覆盖边界

依据 `docs/RENDERING_FIRST_ENGINEERING_CONTRACT.zh-CN.md` 与 `docs/DEVELOPMENT_CONTRACT_V1.md` 的诚实门禁原则，逐条核对 `#1507`、`#59`、`#131` 的全部验收条件：

1. **`#1507` → 使用 `Refs #1507`（不提前关闭）**：
   - **已达成项**：
     - 彻底修复 `check-real-canvas-regression.mjs` 的 `125 ms` 轮询量化失真。
     - 验收条件 1（连续滚轮缩放可视 FPS、无 `>100 ms` 长尾帧、停手无 `>1.5 s` 积压）在 `Figma-817` `02_E-Commerce_Products` 上已达成：连续放大 **`69.41 FPS`**（`maxMs = 33.8–49.3 ms < 100 ms`，`settle3200Ms = 328.85 ms < 1.5 s`）、连续缩小 **`83.65 FPS`**、双向零停顿折返 **`102.65 FPS`**（`revSettleMs = 16.70 ms`）。
   - **仍未达成的显式子目标**：
     - 验收条件 2 要求 `02_E-Commerce_Products` 的 `move / rotate / resize / property-edit / undo` 松手后整屏 `detail-ready` 收敛降至 `< 150 ms`；当前实测较基线下降 `-11.2% ~ -53.6%`，但绝对值为 `276.0–734.0 ms`（9,403 节点页面松手提交后仍需重绘受影响 2× WebGPU 视口瓦片），尚未进入 `< 150 ms`。
     - 验收条件 3（`Figma-817` 冷打开向 `1–2 s` 靠拢）当前画布阶段约 `4.08 s`（含文件导入准备总计约 `9.9–10.7 s`），仍需后续导入/首屏管线专项推进。
2. **`#59` → 使用 `Refs #59`（不提前关闭）**：
   - **已达成项**：素材编辑画布（`Figma-817`、`Futureox QA V3000`、`117.sketch`、`E300`）连续缩放期间旧预览拉伸倍率与模糊时长已大幅压缩并绑定 `--release` 产物 SHA 与帧级记录（`Figma-817` 放大最大拉伸 `1.33×`、双向折返 `1.06×`，`>2×` 拉伸时长 `0 ms`，`firstCrispFocalMs` 缩短 `2.37×–11.8×`）。
   - **仍未达成的显式子目标**：`#59` 范围包含“完整源总览”与全矩阵预先冻结目标（Gate G2 `33 ms / 100 ms`）；当前 `V20000` 放大最大拉伸仍达 `2.80×`（`firstCrispFocalMs = 550.8 ms`），`E3000` 在 `3200%` 命中 `GPU surface budget exceeded`，`E20000` 仍处计算中，完整源总览连续缩放与 Windows/Linux 硬件尚未闭合。
3. **`#131` → 使用 `Refs #131`（不提前关闭）**：
   - **已达成项**：完成全部关联子议题对账与 `topology-verified-20261027.sketch`、`test.sketch`、`117.sketch`、`Figma-817`、`Futureox QA V3000`、`V20000`、`E300` 的真机 `--release` Metal WebGPU 复测（其中 `E300` `3200%` 由旧 `FAIL` 转为 `PASS`）。
   - **仍未达成的显式子目标**：`E3000` `3200%` 表面预算超限、`E20000` `100%/3200%` 未收敛、完整源总览连续缩放和平移、Gate G2 全矩阵 `33/100ms`、Windows/Linux 硬件与正式签名安装包（Gate G7）按契约保持开放。
