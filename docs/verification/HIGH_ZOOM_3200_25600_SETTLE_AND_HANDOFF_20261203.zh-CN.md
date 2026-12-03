# 3200%–25600% 跨倍率直跳精修收敛与整屏原子交接验证（2026-12-03）

关联议题：`Refs #1507`、`Refs #197`

本报告记录针对「从小倍率（`25%–100%`）直接跳变或滚轮放大至 `3200%–25600%`（`DPR = 2` 下 `renderScale = 64..512`）时精修耗时长、瓦片一块块拼图弹出」问题的根因拆解、全栈修复与 Apple Metal WebGPU 独占窗口 `ABBA` 实测结果。

---

## 1. 环境、构建溯源与契约不变量（Gate G0–G10）

### 1.1 宿主环境与隔离条件
- **平台与硬件**：macOS Darwin `arm64`，Apple Silicon（12 核 CPU，16 GB 统一内存），120 Hz ProMotion Retina 显示器。
- **Electron 与 GPU 后端**：Electron `44.7.0`，WebGPU（Apple Metal 硬件后端），独立临时配置目录 `--desktop-isolated-profile`，窗口内容区 `1280×820` CSS px（`DPR = 2`，物理帧缓冲 `2560×1640`），禁用后台节流。
- **精度与预算不变量（Gate G3）**：未降低任何光栅采样精度或 `4×` 相关覆盖采样，未放大 `MAX_PREVIEW_SCALE_RATIO = 2`，未上调 `16,777,216` 单表面像素上限或 `2 GiB` GPU 表面工作集预算，未跳过或降级任何阴影、高斯模糊、背景模糊效果，未默认开启实验开关。
- **并发与缓存隔离（Gate G2 / G4）**：`ABBA`（`A1 → B1 → B2 → A2`）全部 12 轮独占窗口串行运行，每轮运行前后核验本机 `rustc / cargo / wasm-opt / wasm-bindgen / vitest` 进程数为 `0`（`heavyProcessesDuring = 0`）。

### 1.2 成对构建产物 SHA-256
- **基线 `A`**：`origin/main`（`4d5d777a47e8429da7a8c62d0c48de84dcc4c116`）`node frontend/design-desktop/scripts/build.mjs --release`
- **候选 `B`**：`perf/high-zoom-3200-25600-settle-and-handoff` `node frontend/design-desktop/scripts/build.mjs --release`

| 产物 | 基线 `A` SHA-256 | 候选 `B` SHA-256 |
| --- | --- | --- |
| `build-manifest.json` | `65219948fa67bb894f96b583894115baeb8b4c31ee46291a9ec86f3bdb2298f1` | `30679f6db40cc5a0ca131390b16e5ffad7bb4be9c2a8ce19affd21057de46e6f` |
| `design_kernel_bg.wasm` | `169f4219b3f6dd96f6f77663410ef9212c88d392d77809afc4f9614f5121dd3b` | `03486646a51cee5fcbc2bda6e4abb2713ba004eb36829bf06d4038f6b9efcb99` |
| `render-worker-*.js` | `0b14f4e5bda44f7c00ee72b1fecbacbee77016cb6a8d5008728c2aa1ae39b62b` | `41164b7e4f9824a167f6c352ea9410be56c3f4cd8d924fcd2a56057df3fda0e6` |
| `futureox-design-desktop-backend` | `e5deb2bd250638993c71acf2b3808009f22db07a8fb6f5d1cafa8cc294a9fed8` | `f8f438181dcc53fc64586d60dc13f3c063c7664b24bd8da1a4efb58bc47d901e` |
| `design-prepare` | `e893ac8df6f9765647db0ceeab84c1aa90228e46b97dce65124306dc320d6f7d` | `5ec685e9874d160bc9fdfa4ff4d8f9bf886adb0df44e41eb74a46826d3646561` |

### 1.3 测试夹具校验（运行前后 SHA-256 零漂移）

| 夹具标识 | 字节数 | 测试目标层 / 规模 | SHA-256 |
| --- | ---: | --- | --- |
| `117.sketch` | `5,013,257` | `117`（`752` 节点，全画板高斯背景图 + 7 处背景模糊 + 外发光阴影） | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| `Figma-817-native-original.fig` | `390,223` | `02_E-Commerce_Products`（`9,403` 节点，4 页） | `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783` |
| `Futureox QA V3000 Clean.fig` | `51,983` | `Futureox V3000`（`3,051` 节点，2 页） | `153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2` |

---

## 2. 根因定位与修复项

### 2.1 `3200%`（`zoom = 64`）全画板图像高斯与中等光晕瓦片性能悬崖
- **根因**：
  1. `design-studio/crates/design-kernel/src/wide_image_gaussian.rs` 原先硬编码 `if sigma <= 1024. { return None; }`。在 `117.sketch` 中，铺满画板的背景图 `gaussian-blur`（`radius = 9.56487`）在 `6400%–25600%`（`sigma = 1224..4897`）命中一维可分离基投影（整屏 GPU `finishMs ≈ 43 ms`），但在 `3200%`（`zoom = 64`，`sigma = 612.15`）回退到逐瓦片 `4188×4188`（`17.5M` 像素）二维条带采样与 6 趟盒滤波，20 块视口瓦片累计计算约 `3.5 亿` 像素，导致单次 `3200%` 精修 `finishMs` 高达 `1,357.8 ms`。
  2. `design-studio/crates/design-kernel/src/gpu.rs` 中 `analytic_repair` 原先仅在 `extent.pixels() > 16_777_216`（`4096×4096`）时激活，导致 `3200%` 下 `10M–15M` 像素的中等光晕瓦片整张分配并执行 6 趟盒滤波；同时 `analytic_regions::plan` 在叠层背景模糊前序兄弟未强制执行 `painted_prefix` 证明时可使后序 `demand.union(patch)` 越过 `16,777_216` 上限。
- **修正**：
  1. 在 `wide_image_gaussian::plan`（仅服务 `zoom >= 32` 解析 SDR 画布瓦片）将一维可分离投影门槛下调至 `sigma > 256.`，保持完全一致的 `gaussian_box_radii_for_lattice` 三盒整数核与 IEEE-754 输出，同时在无可见背景模糊干扰的非图像前景大高斯场景继续优先保留 `GaussianRegion`（兼容 `#197`）。
  2. 在 `gpu.rs` 将 `zoom >= 32.` 的 `analytic_repair` 触发门槛收紧至 `extent.pixels() > viewport.expand(2).pixels().saturating_mul(4).max(1_048_576)`，对齐 `sketch_gaussian_identity` 过滤，并在 `analytic_regions::plan` 增加 `[false, true]` 二阶段 `prove_all` 重试。

### 2.2 高倍多瓦片逐块重复几何展平与预算分裂污染
- **根因**：
  1. `geometry_snapshot.rs` 在基于整屏 `prepare_viewport`（`wide`）为单块 `514×514` `tile_guard` 重建局部快照时，对跨瓦片边界的纯直线多边形/矩形、常规描边扩展以及已被 `wide` 裁掉的离屏 `clip` 画板重复执行展平与子树遍历。
  2. `render-worker.ts` 的 `regionAdmissions` 原按整页键控而非按瓦片 `crop` 键控，单块超预算瓦片的二分降级会污染同页其余正常瓦片；且 `compileTile` 预算失败回退 `renderTiledPreview` 时会对同一 `514×514` 区域重复编译第二次。
- **修正**：
  1. 在 `geometry_snapshot.rs`（及 `admit_painter_support` 的 `proved_window` 重建）中对 `same_wide` 节点 `O(1)` 复用与 `guard` 无关的纯直线 `Arc<Vec<Contour>>` 填充、非独立四边描边轮廓及离屏裁剪画板剪枝，曲线段保持原逐瓦片 `guard` 弦替换位级一致。
  2. 在 `render-worker.ts` 将 `regionAdmissions` 按 `crop` 坐标独立键控（LRU `64`），并将 `compileBudgetFailed` 与取消信号传入 `renderTiledPreview` 直接二分，消除重复整块编译。

### 2.3 跨 `>2×` 预览比停稳跳变的「一块块拼图弹出」
- **根因**：从小倍率直接跳变至 `3200%–25600%`（超出 `MAX_PREVIEW_SCALE_RATIO = 2`）时，`ProgressiveSurface.tsx` 与 `NativeSourceSurface.tsx` 在 `plan` 尚未集齐前将先到达的单块 `514×514` 清晰瓦片以 `active: true` 叠绘在拉伸模糊底图局部，每到一块瓦片就触发一次 Worker WebGPU 合成与 `2560×1640`（`16.8 MB`）`ImageBitmap` 跨线程传输（单次跳变产生 `12–20` 次局部拼图闪烁）。
- **修正**：在 `ProgressiveSurface.tsx` 与 `NativeSourceSurface.tsx` 中识别跨 `>2×` 预览比的停稳跳变（`atomicZoomJump`）：单块新瓦片到达时正常进入驻留池并完成 `onReady` 登记，但在 `fullPlanReady` 前保持 `active: false`（`residentFrameSignature` 不变、`0` 次中间 Worker 合成），待视口瓦片集齐后在同一渲染帧原子切换整屏清晰画面；主动连续滚轮手势期间的 `zoomUnderlay` 焦点瓦片策略保持不变。

---

## 3. Apple Metal WebGPU 独占窗口 `ABBA` 实测结果

每组夹具按 `A1 → B1 → B2 → A2` 顺序运行，表中列 `A1/A2` 与 `B1/B2` 均值。`swaps` 为 `detailReady` 前 `ImageBitmapRenderingContext.transferFromImageBitmap` 实际位图交换次数，`prog` 为 `detailReady` 前暴露给合成层的中间局部瓦片批次数。

### 3.1 `117.sketch`（`752` 节点，`heavyProcessesDuring = 0`）

| 操作 | 基线 `A` `inPageMs` | **候选 `B` `inPageMs`** | 加速比 | GPU `finishMs` (`A → B`) | `compileMs` (`A → B`) | 中间交换 `swaps` (`prog`) | `2560×1640` 像素一致性 |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `100% → 3200%` 直跳 | `1846.70 ms` | **`406.60 ms`** | **`4.54×` (-78.0%)** | `1357.75 → 35.80 ms` (**`37.9×`**) | `265.40 → 305.15 ms` | `16.0 (16.0) → 1.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 6400%` 直跳 | `474.55 ms` | **`438.50 ms`** | **`1.08×` (-7.6%)** | `43.70 → 51.50 ms` | `411.10 → 367.10 ms` | `20.0 (20.0) → 1.5 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 12800%` 直跳 | `254.95 ms` | `286.50 ms` | `0.89×` | `29.35 → 35.95 ms` | `221.60 → 245.70 ms` | `12.5 (12.0) → 1.5 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 25600%` 直跳 | `342.45 ms` | `351.75 ms` | `0.97×` | `43.70 → 49.85 ms` | `293.95 → 288.20 ms` | `15.5 (16.0) → 2.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| 连续滚轮 `→ 3200%` 收敛 | `1816.80 ms` | **`464.55 ms`** | **`3.91×` (-74.4%)** | — | — | — | `assertNativeZoomFrame` 通过 |
| 连续滚轮 `→ 25600%` 收敛 | `370.85 ms` | **`368.05 ms`** | **`1.01×`** | — | — | — | `assertNativeZoomFrame` 通过 |

### 3.2 `Figma-817-native-original.fig`（`02_E-Commerce_Products`，`9,403` 节点，`heavyProcessesDuring = 0`）

| 操作 | 基线 `A` `inPageMs` | **候选 `B` `inPageMs`** | 加速比 | GPU `finishMs` (`A → B`) | `compileMs` (`A → B`) | 中间交换 `swaps` (`prog`) | `2560×1640` 像素一致性 |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `100% → 3200%` 直跳 | `86.65 ms` | **`50.95 ms`** | **`1.70×` (-41.2%)** | `21.25 → 18.10 ms` | `119.10 → 75.45 ms` | `17.5 (18.0) → 1.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 6400%` 直跳 | `68.00 ms` | **`42.65 ms`** | **`1.59×` (-37.3%)** | `23.60 → 19.65 ms` | `95.15 → 59.90 ms` | `15.5 (13.5) → 0.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 12800%` 直跳 | `62.15 ms` | **`24.80 ms`** | **`2.51×` (-60.1%)** | `17.75 → 18.65 ms` | `97.15 → 47.20 ms` | `12.5 (11.0) → 0.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 25600%` 直跳 | `94.70 ms` | **`51.85 ms`** | **`1.83×` (-45.2%)** | `23.05 → 26.50 ms` | `125.25 → 71.85 ms` | `16.0 (15.0) → 1.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| 连续滚轮 `→ 3200%` 收敛 | `225.95 ms` | **`183.90 ms`** | **`1.23×` (-18.6%)** | — | — | — | `assertNativeZoomFrame` 通过 |
| 连续滚轮 `→ 25600%` 收敛 | `139.85 ms` | **`73.95 ms`** | **`1.89×` (-47.1%)** | — | — | — | `assertNativeZoomFrame` 通过 |

### 3.3 `Futureox QA V3000 Clean.fig`（`Futureox V3000`，`3,051` 节点，`heavyProcessesDuring = 0`）

| 操作 | 基线 `A` `inPageMs` | **候选 `B` `inPageMs`** | 加速比 | GPU `finishMs` (`A → B`) | `compileMs` (`A → B`) | 中间交换 `swaps` (`prog`) | `2560×1640` 像素一致性 |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `100% → 3200%` 直跳 | `119.20 ms` | **`108.25 ms`** | **`1.10×` (-9.2%)** | `12.15 → 12.75 ms` | `77.90 → 59.30 ms` | `17.5 (16.0) → 1.5 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 6400%` 直跳 | `55.80 ms` | **`47.80 ms`** | **`1.17×` (-14.3%)** | `15.15 → 14.80 ms` | `79.05 → 63.15 ms` | `11.0 (11.5) → 0.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 12800%` 直跳 | `20.70 ms` | `23.10 ms` | `0.90×` | `9.65 → 9.80 ms` | `53.15 → 46.15 ms` | `5.0 (5.5) → 0.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| `100% → 25600%` 直跳 | `48.25 ms` | **`35.10 ms`** | **`1.37×` (-27.3%)** | `14.50 → 11.65 ms` | `75.20 → 59.20 ms` | `11.5 (10.5) → 0.0 (1.0)` | SHA-256 完全一致 (`diffPx = 0`) |
| 连续滚轮 `→ 3200%` 收敛 | `206.60 ms` | **`183.35 ms`** | **`1.13×` (-11.3%)** | — | — | — | `assertNativeZoomFrame` 通过 |
| 连续滚轮 `→ 25600%` 收敛 | `196.45 ms` | **`170.75 ms`** | **`1.15×` (-13.1%)** | — | — | — | `assertNativeZoomFrame` 通过 |

### 3.4 合成器帧缓冲 RGBA SHA-256 对账（`A1 === B1` 全部 15 项逐位一致）

| 夹具 | `100%` | `3200%` | `6400%` | `12800%` | `25600%` |
| --- | --- | --- | --- | --- | --- |
| `117.sketch` | `29fc0986...995259c6` | `48351121...18f3d9f5` | `e2deedb4...db751334` | `84f80042...b4470ff36` | `48de0705...fd678e37` |
| `Figma-817-native-original.fig` | `9618740e...ecdd04e` | `d103be39...2de66c74` | `59dff8a3...e48d4fc9` | `a38171ae...e153d766` | `a38171ae...e153d766` |
| `Futureox QA V3000 Clean.fig` | `f54e6043...6c7393e3` | `dd92e310...44ac256c` | `9b8a85b5...50231f` | `f338cec6...bf960126` | `f338cec6...bf960126` |

---

## 4. 全链路回归验证结果

| 验证入口 / 命令 | 结果 |
| --- | --- |
| `cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib`（含 `--profile desktop-dev` 时限复核） | 通过（`1,211` 项单测通过，新增 `analytic_regions`、`geometry_snapshot`、`wide_image_gaussian` 回归单测） |
| 19 组 GPU / 高倍缩放集成测试（`gpu_analytic_blur_regions`、`gpu_interaction`、`gpu_painter_support_regions`、`gpu_tile_culling`、`issue197_gaussian_zoom`、`zoom_blur`、`tiled_renderer`、`shared_prepare_tiles`、`zoom_*` 等） | 全部通过（`0` 失败） |
| `(cd frontend/design-client && bun run typecheck)` | 通过（`0` 错误） |
| `bun run --cwd frontend/design-client test --config camera-handoff.vitest.config.ts` | 通过（`15` 文件 / `213` 用例，含新增 `32×/256×` 原子切换用例） |
| `NativeSourceSurface.pipeline` / `render-worker-zoom-and-repair-1507` / `progressive-damage` / `tile-presentation` / `tile-admission` / `preview-tiles` | 全部通过（`36 + 5 + 213 + 22 + 15` 用例全绿） |
| `bun run --cwd frontend/design-client test:render-contracts && bun run --cwd frontend/design-client test:renderer-contracts` | 全部通过 |
| `bun run --cwd frontend/design-client --silent test:figma-pixels --root-only` 与基线 `origin/main` 逐案例对账 | 与 `origin/main` 全部 RGBA SHA-256 100% 一致（零像素漂移） |
| `DESIGN_PREPARE_BINARY=.../dist/bin/design-prepare bun run --cwd frontend/design-desktop test:preparation` | 通过（`4/4`） |
| `bun run --cwd frontend/design-desktop test` & `test:smoke` & 运行器策略测试（`26/26`） | 全部通过 |
| `check-real-canvas-regression.mjs`（`117.sketch` `--layer=117`）：`open`、`zoom-3200`（`393.1 ms`）、`zoom-return`、`move`、`rotate`、`resize`、`property-edit`、`undo/redo`、`sqlite-autosave-reopen` | 全部通过，原件哈希零变化 |
| `check-real-canvas-regression.mjs`（`Figma-817-native-original.fig` `--layer=02_E-Commerce_Products`）：`open`、`zoom-3200`（`57.7 ms`）、`zoom-return`、`move`、`rotate`、`resize`、`property-edit`、`undo/redo`、`sqlite-autosave-reopen`、`page-roundtrip` | 全部通过，原件哈希零变化 |
