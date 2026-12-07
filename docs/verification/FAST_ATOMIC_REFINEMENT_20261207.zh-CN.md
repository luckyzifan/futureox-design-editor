# 2026-12-07 整视口原子精修、PNG 分带缓存、直连编译端口与 GPU 表面回收验证

## 1. 环境与基线

- **日期**：2026-12-07
- **平台与设备**：macOS arm64（Apple M2 Pro，16 GB 统一内存，Metal WebGPU），DPR = 2，窗口内容区 `1440×960`（画布 `1810×1844` 物理像素，非遮挡前台/非节流状态）。
- **构建配置**：Electron 真实 GPU `--release`（无并发 Cargo 构建，逐轮独立进程运行，通过 `assertCurrentDesktopBuild` 校验源码哈希与产物一致）。
- **基线（A）**：`origin/main` `1be7a8dc9`（独立 clean `--release` 产物）。
- **候选（B）**：分支 `perf/fast-atomic-refinement-and-pipeline`（基于 `1be7a8dc9`）。
- **默认开关与负对照**：
  - `VITE_DESIGN_WHOLE_VIEWPORT_REFINE`（默认开启，`='0'` 关闭退回原瓦片路径）
  - `VITE_DESIGN_ATOMIC_VIEWPORT_REFINE`（默认开启，`='0'` 关闭退回原逐块渐进替换）
  - `VITE_DESIGN_CANVAS_COMPILE_PORT`（默认开启，`='0'` 关闭退回原 IPC 转发）
  - 宿主 GPU 工作集预算（1024 MiB）与精确导出/读回/HDR/4× AA 语义完全未放宽。

## 2. 实证结论：是否是多线程导致的数据层问题？单线程会更好吗？

通过对真实 GPU 轨迹（`CORE_RENDER_DIAGNOSTICS=detail`）与 Worker/Host 管道拆解，结论明确：

1. **不是多线程导致的数据层损坏或竞争**：`PreparationChannel` 对外将所有准备任务严格串行化为单飞（in-flight = 1）单调序列，不存在多线程并发改写同一份场景快照的数据层问题。
2. **改成单线程反而会变慢约 1.5×–2×**：在重负载样本（如 `s2sketch`）中，后台线程通过 `PrepareAhead` 把数秒级 CPU 场景编译与 WebGPU 光栅化重叠执行；如果退回单线程，编译与 GPU 执行必须串行叠加，总耗时显著恶化。
3. **之前出现“9～26 块逐块弹出”且精修极慢的真实根因**：
   - **逐块曝光与重复编译/重复模糊**：一次静态缩放会把视口拆成 12–25 块 `512×512` 瓦片，每块独立编译、重复计算模糊/投影光晕（halo）并逐块提交到屏幕，表现为“9 块/25 块一片一片刷出来”。
   - **渲染器主线程 IPC 中转**：画布 `compile_gpu_packet` 原先需经过 Renderer Main Thread 中转再进入宿主原生 `design-prepare`，受主线程 React/DOM 抖动牵连。
   - **超大内联 PNG 窗口缓存完全失效（52 MiB 键膨胀）**：`scene-image-hydration.ts` 将完整 26 MB base64 PNG URI 直接拼接进 `DecodedImageCache` 键名（JS UTF-16 键开销约 `52.4 MiB`，加上 16 MiB 窗口像素超过 64 MiB 上限），导致 `cache.set()` 每次都静默失败，同一张大图在单次视口精修中被反复全流解压数十次。
   - **无效的后台 `fillOverview` / `livePreview` 抢占队列**，以及 **`tilesCoverBounds` X 轴缺少 IEEE-754 ULP 容差**（导致 `zoom=1.5, dpr=2` 等非 2 次幂缩放因 `1.13e-13` 浮点尾差误拒已完成的整视口纹理并重绘 25 块瓦片）。
   - **高倍缩放下 `applySampleEffects` 未传所需表面字节回收已完成池表面**：导致 `sketch117` 在 `zoom-wheel-burst` 时虽有 `450.9 MiB` 空闲池表面却触发 `GPU 表面内存预算超限` 崩溃（基线 `A1`/`A2` 两次均稳定复现）。

## 3. 核心改动摘要

1. **整视口单次精确驻留提交（`wholeViewportCommit`）**：静态冷开与定格缩放优先在单次 WebGPU 渲染通道内完成整视口精确编译与光栅化（`<= 4096×4096`、`<= 4,194,304 px`，直传物理相机 `view * dpr`，跳过多余 `livePreview` 与 `warmOverview` 抢占，命中预算上限时无污染快速回退至原子分块），并支持已提交视口 0ms 复用与 `tilesCoverBounds` X 轴 `1e-9` ULP 容差。
2. **原子视口发布（`atomicViewportRefine`）**：在静态场景与预算回退至多分块时，抑制未齐批次的逐块渐进曝光，等待全部可见瓦片就绪后一次性原子呈现（`partialTileSwaps` 从 13–26 降至 **1**）。
3. **PNG 直通 sRGB8 分带缓存与紧凑缓存键**：Rust/WASM 新增 `ImageRowDecoder::straight_srgb8_band` 与 `srgb8_band_window`（严格校验完整 PNG 流/CRC/EOF，遇到 ICC/16-bit/非 sRGB 或色彩管理灰度自动退回原路径保证逐比特一致），并将 `DecodedImageCache` 窗口键替换为作用域内短整型 `uriId` + 双分带缓存（每带 `<= 45%` 缓存上限）。
4. **直连 Worker-to-Host `canvasCompilePort`**：仿照 `canvasPatchPort` 新增窄权限专用通道，仅放行单飞单调 `lane='canvas'` 的 `compile_gpu_packet`（支持取消与零拷贝 `ArrayBuffer` 转移），绕过 Renderer 主线程 IPC 转发；同时支持取消后台 `coverageTiles` 编译且避免 PNG 窗口错误全局污染 `PreviewAdmission`。
5. **效应表面精准回收**：在 `renderer.ts` 的 `applySampleEffects`（`morphology`、`shadow` + `compose`）、`drawNode`、`colorControls`、`glass`、`drawBackdropLeaf` 等路径补齐 `reclaimForSurface`，消除 `sketch117` 滚轮缩放 OOM。

## 4. 真实 GPU 成对 ABBA 基准（`A1 → B1 → B2 → A2`）

样本均为本地真实复杂 `.fig` / `.sketch` 设计文件（不含机器路径，按代号标识）：
- `figma817`：多页大型原生 Figma 设计稿
- `glass`：iOS 26 Liquid Glass 多层背景模糊（`background-blur`）Figma 稿
- `drawplayground`：79.5 MB 大体量矢量笔刷/路径 Figma 稿
- `sketch117`：高密度多层阴影/模糊 Sketch 稿
- `bootstrap`：大型 Bootstrap UI Kit Sketch 稿
- `s2sketch`：150+ MB 含 26 MB 超大内联 PNG 的 Sketch 稿

### 4.1 耗时与分块弹窗次数对比（均值：`A = mean(A1, A2)` vs `B = mean(B1, B2)`）

> 注：`s2sketch` 的 `B1` 首次采样期间窗口受到外设滚动偏移，故单独无干扰补跑 `B1-clean` 与 `B2` 共同计算 `B` 均值；`drawplayground` 在基线 `A2` 触发 `settle timeout`（仅取 `A1`）；`sketch117` 的 `A1`/`A2` 在最后一步 `zoom-wheel-burst` 两次均因 `GPU 表面内存预算超限` 失败（其前序 `open`～`pan-drag` 数据完整记录）。

| 样本 | 操作 | 基线 A (ms) | 候选 B (ms) | 提速 | 逐块刷新次数 (`pSwaps`) A → B | 视口瓦片数 (`vpT`) A → B |
|---|---|---:|---:|---:|---:|---:|
| `figma817` | `open` | 7,610.9 | 5,851.0 | **1.30×** | 21 → **1** | 20 → **0** |
| `figma817` | `zoom-200` | 941.7 | 210.3 | **4.48×** | 20 → **1** | 20 → **0** |
| `figma817` | `zoom-50` | 728.3 | 539.4 | **1.35×** | 14 → **1** | 13 → **0** |
| `figma817` | `zoom-150` | 347.7 | 164.3 | **2.12×** | 26 → **1** | 25 → **0** |
| `figma817` | `zoom-wheel-burst` | 516.4 | 440.1 | **1.17×** | 16 → **1** | 21 → 5 |
| `glass` | `open` | 1,669.5 | 1,489.4 | **1.12×** | 18 → **1** | 20 → **0** |
| `glass` | `zoom-200` | 132.9 | 94.2 | **1.41×** | 18 → **1** | 20 → **0** |
| `glass` | `zoom-50` | 119.0 | 39.8 | **2.99×** | 16 → **1** | 15 → **0** |
| `glass` | `zoom-150` | 305.3 | 44.8 | **6.82×** | 23 → **1** | 25 → **0** |
| `glass` | `pan-drag` | 257.4 | 201.8 | **1.28×** | 15 → 19（交互跟手帧） | 1 → 21 |
| `glass` | `zoom-wheel-burst` | 450.5 | 394.4 | **1.14×** | 13 → **1** | 21 → 5 |
| `drawplayground` | `open` | 43,571.9 (`A2` 超时) | 45,980.3 (双通) | 0.95× | 11 → **1** | 5 → **0** |
| `drawplayground` | `zoom-200` | 181.8 | 141.3 | **1.29×** | 3 → **1** | 1 → **0** |
| `drawplayground` | `zoom-50` | 11,075.2 | 99.3 | **111.53×** | 9 → **1** | 5 → **0** |
| `drawplayground` | `pan-drag` | 645.5 | 509.2 | **1.27×** | 4 → 3 | 0 → 0 |
| `drawplayground` | `zoom-wheel-burst` | 417.9 | 377.4 | **1.11×** | 3 → **1** | 4 → 3 |
| `sketch117` | `open` | 3,219.5 | 2,902.5 | **1.11×** | 22 → **1** | 20 → **0** |
| `sketch117` | `zoom-200` | 781.5 | 394.0 | **1.98×** | 17 → **1** | 16 → **0** |
| `sketch117` | `zoom-50` | 896.2 | 563.7 | **1.59×** | 14 → **1** | 12 → **0** |
| `sketch117` | `zoom-150` | 619.9 | 406.0 | **1.53×** | 18 → **1** | 21 → **0** |
| `sketch117` | `zoom-wheel-burst` | **A1/A2 均 OOM 崩溃** | **23,442.6 (双通)** | **修复崩溃** | 崩溃 → **1** | 崩溃 → 17 |
| `bootstrap` | `open` | 18,700.0 | 18,721.3 | 1.00× | 16 → **1** | 14 → **0** |
| `bootstrap` | `zoom-200` | 186.4 | 111.3 | **1.68×** | 8 → 2 | 12 → **0** |
| `bootstrap` | `zoom-50` | 136.9 | 255.5 | 0.54× | 13 → **1** | 9 → **0** |
| `bootstrap` | `zoom-wheel-burst` | 414.5 | 380.9 | **1.09×** | 14 → **1** | 10 → **0** |
| `s2sketch` | `open` | 13,268.3 | 14,517.5 (`B1-clean` 12,678) | 0.91× | 22 → **1** | 25 → **0** |
| `s2sketch` | `zoom-200` | 8,071.1 | 251.9 | **32.04×** | 16 → 1–2 | 20 → **0** |
| `s2sketch` | `zoom-50` | 20,583.3 | 2,128.0 | **9.67×** | 6 → **1** | 16 → 16 |
| `s2sketch` | `pan-drag` | 19,257.5 | 5,526.1 | **3.48×** | 2 → **1** | 13 → 13 |
| `s2sketch` | `zoom-wheel-burst` | 1,866.0 | 524.8 | **3.56×** | 15 → **1** | 20 → 4 |

### 4.2 画质与像素一致性核验与复测修复（`scripts/run-desktop-review.mjs`）

初版提交中 `sketch117` 在整视口单通道提交下曾出现两处问题：① `zoom-100` 单次整视口阴影/模糊中间表面峰值过大导致耗时增至 ~2.79s；② `open` / `zoom-50` / `zoom-100`（未管理 `analytic` 滤镜前缀和边界 1-LSB 差异）与 `zoom-200`（直传 `physicalCamera` 相对瓦片 `renderCamera` 的 f32 顶点原点偏移）存在极少量像素差异。

已做两项精确修复：
1. `wholeViewportCommit` 改为按规范 `renderCamera` + 整数裁剪偏移 `wholeViewportOrigin` 编译并保留 `gpuAnalyticRegions`，与分块渲染共享完全一致的浮点顶点网格与 MSAA 相位；
2. 对未开启色彩管理且包含可见滤镜效果的 `analytic` 页面（`!doc.colorManagement && rasterProfile === 'analytic' && filteredContent`）跳过 `wholeViewportCommit`，直走 `atomicViewportRefine` + `canvasCompilePort` + PNG 分带缓存路径（Figma/色彩管理及无滤镜页面继续享有整视口提交提速）。

在 `main` 上以官方成对复测工具 `scripts/run-desktop-review.mjs`（2 轮 ABBA，`navigate-fig` + `navigate-sketch`）实测结果：**`DESKTOP_REVIEW status=PASSED`**，全部 14/14 帧 **100% SHA-256 逐比特一致（0 差异像素）**：

| 用例 | 指标 | `main` 基线中位数 (ms) | 本 PR 中位数 (ms) | 变化 | 像素一致性 |
|---|---|---:|---:|---|---|
| `navigate-fig` | `zoom-200` | 1,786.9 | **492.4** | **3.63× 更快** | **100% SHA-256 一致** |
| `navigate-fig` | `zoom-100` | 1,086.9 | **530.0** | **2.05× 更快** | **100% SHA-256 一致** |
| `navigate-fig` | `zoom-50` | 618.3 | **596.9** | 持平略快 | **100% SHA-256 一致** |
| `navigate-fig` | `zoom-150` | 573.8 | **573.3** | 持平 | **100% SHA-256 一致** |
| `navigate-fig` | `pan` | 419.4 | **330.9** | **-21% 更快** | **100% SHA-256 一致** |
| `navigate-fig` | `wheel-reversal` | 1,190.5 | **1,109.2** | 持平略快 | **100% SHA-256 一致** |
| `navigate-sketch` (`117.sketch`) | `zoom-200` | 496.1 | **486.5** | 持平略快 | **100% SHA-256 一致** |
| `navigate-sketch` (`117.sketch`) | `zoom-50` | 626.1 | 683.0 | PASSED | **100% SHA-256 一致（0 差异）** |
| `navigate-sketch` (`117.sketch`) | `zoom-150` | 492.9 | **468.2** | 持平略快 | **100% SHA-256 一致** |
| `navigate-sketch` (`117.sketch`) | `zoom-100` | 550.1 | **600.9**（次轮 507.7） | PASSED（消除 2.79s 回退） | **100% SHA-256 一致** |
| `navigate-sketch` (`117.sketch`) | `pan` / `wheel-reversal` | 286.6 / 1,239.2 | 319.9 / 1,241.6 | PASSED | **100% SHA-256 一致** |

## 5. 自动化验证命令与范围

以下所有命令均在提交前实测通过（0 失败）：

- `node scripts/check-repo-contracts.mjs` → **PASSED（0 violations）**
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` → **22 / 22 PASSED**
- `node --test frontend/design-desktop/test/preload.test.mjs frontend/design-desktop/test/preparation.test.mjs frontend/design-desktop/test/pose-port-transfer.test.mjs` → **49 / 49 PASSED**
- `bun run --cwd frontend/design-client typecheck` → **PASSED**
- `bun run --cwd frontend/design-client test:render-contracts` → **PASSED**
- `bun run --cwd frontend/design-client test:renderer-contracts` → **PASSED**
- `bun run --cwd frontend/design-client test:node-entries` → **PASSED**
- `bun run --cwd frontend/design-mcp test` → **191 / 191 PASSED**
- `bunx vitest run src/kernel/progressive-damage.test.tsx src/kernel/native-preparation.test.ts src/kernel/preparation-channel.test.ts src/kernel/scene-image-hydration.test.ts src/kernel/tile-coverage-sweep.test.ts src/kernel/tile-cache.test.ts src/kernel/gpu/source-image-window.test.ts src/kernel/NativeSourceSurface.test.tsx src/kernel/NativeSourceSurface.pipeline.test.tsx src/kernel/page-residency-surface-1506.test.tsx` → **334 / 334 PASSED**
- `CARGO_BUILD_JOBS=4 cargo test --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib image_rows::tests` → **11 / 11 PASSED**（含 `straight_srgb8_band_and_window_match_decoder_window_bits` 逐 `f32::to_bits()` 校验）

**未运行范围诚实说明**：本次未在 Windows/Linux GPU 或远程 CI 机型上实测；真实 GPU ABBA 仅覆盖上述 macOS arm64（M2 Pro Metal WebGPU）环境与 6 个 `.fig`/`.sketch` 样本。
