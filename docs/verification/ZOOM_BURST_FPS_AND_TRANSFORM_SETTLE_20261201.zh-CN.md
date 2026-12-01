# 连续滚轮缩放突发抢占、运动中清晰区域提升与复杂画板变换落定优化验证报告（2026-12-01）

- **分支**：`perf/zoom-burst-fps-and-transform-settle-1507`
- **基线提交**：`origin/main` (`180dcf176`)
- **关联议题**：`Refs #1507`、`Refs #59`
- **诚实门禁声明（G0）**：本报告包含完整内核级 WASM 定量基准、Worker 异步消息与 `AbortSignal` 抢占验证、前端合成与契约门禁回归结果。为避免与并发 Rust 构建任务争用共享 M2 Pro GPU/CPU 导致窗口帧率失真，真实桌面 Electron `--release` Metal WebGPU 窗口 ABBA 录屏基准标记为 **`PENDING_COORDINATOR_GUI_ABBA`（待协调器串行窗口验收）**，因此在 PR 正文中使用 `Refs #1507` 与 `Refs #59`，不提前宣称 GUI 窗口级 `Closes`。

---

## 一、根因诊断（Root-Cause Diagnosis）

### 1. 连续滚轮缩放 Worker 拥塞与深缩放停手 `1.55s` 队列排空延迟（`#1507` 瓶颈 1）

1. **`renderTiledPreview` 54 子块组装缺少 `AbortSignal` 透传 + 行优先顺序**：
   - 在 `zoom >= 1, DPR = 2` 时，中间态 `navigation-preview`（如 `2200×1520 = 3.34M px`）进入 `renderTiledPreview(..., 256)`，拆分为 `9×6 = 54` 个 `256×256` 子块顺序编译与光栅化。
   - `render-worker.ts` 的 `compileRegion` 调用 `compilePacket(kernel, JSON.stringify(regionOptions))` 时漏传了 `packetWait?.controller.signal`，导致 `cancel-request` / `cancel-preview` 无法中断 `PreparationChannel` 中正在执行的子块 `compile_gpu_packet`。
   - `preview-tiles.ts` 的 `renderPreviewRegions` 采用左上到右下行优先遍历，未优先编译视口中心焦点区域。
2. **停手落定时的自我阻塞双重渲染（`750ms + 750ms ≈ 1,553–1,574ms`）**：
   - 滚轮停止（`!navigationZoom.active`）且已有同版本驻留覆盖（`hasContinuityBacking() === true`）时，`ProgressiveSurface.tsx` 调用 `flight.cancelForNative(requestedView.zoom * dpr)`。
   - `navigation-coverage.ts` 中带 `targetScale` 参数时要求严格小于（`pending.rasterScale < targetScale`）。当最后一次采样已处于 `DPR=2`（`pending.rasterScale === targetScale`）或发生 **`0ms` 反向缩放突发**（`pending.rasterScale > targetScale`）时，`cancelForNative(...)` 返回 `false`！
   - 随后 `await finishingCoverage.done` 被迫等待未交付的 54 子块 `viewportPreview` 全部跑完（约 `750ms`），而 `viewportPreview` 不能认证 `detailReady`，紧接着又重新编译整屏 `512px` 精确瓦片（再耗约 `750ms`），造成 `stopToExactMs` 膨胀至 **`1.55s+`**。
3. **`< 2×` 驻留覆盖区间内的冗余整屏预览与跨密度瓦片准备残留**：
   - 非滤镜画板在 `(1.0×, 2.0×)` 连续放大步进内，尽管驻留原生瓦片已在 `MAX_PREVIEW_SCALE_RATIO = 2` 内无洞覆盖视口（CSS `CameraReprojection` 已直接重投影），仍每 `160ms` 触发 54 子块 `navigation-preview`。
   - `render-worker.ts` 中 `tilePreparation` 仅在 `tile.zoom >= 2 * displayFrame.dpr` 时创建，`display-frame` 仅在缩小（`zoom < previous.zoom`）时中止高密准备，放大跨过 `2×`、`cancel-tile-fill()`（无 `abandonedDensity`）以及文档补丁到达时均未及时中止过期的 `canvasTilePreparations` / `prefetch` 编译。

### 2. 运动中已就绪当前相机清晰焦点区域及时显示（`#59` 瓶颈 2）

1. **多瓦片页面 `NavigationBacking` 永不置位 `completeFrame`**：
   - Figma 画布模式下 `frame.gpuOverlay === true`，`NavigationBacking.capture()` 跳过整帧拷贝，仅靠 `warm()` 逐块拷贝概览瓦片。`paintRegion` 原先仅在单块 `contains(region, bounds)` 时才置 `atlas.complete = true`，导致多瓦片大画板（`Products`、`V3000`、`V20000`）上 `history.completeFrame` 恒为 `undefined`，`deferNarrowFrame` 与 `keepCompleteCameraBacking` 在缩放全程拦截更清晰的窄视口帧。
2. **`ResidentCompositeSurface` 未接线 `zoomUnderlay: true`**：
   - `ResidentPresenter`（`gpu/resident-presenter.ts`）与 `keepCompleteCameraBacking` 已完整实现 `zoomUnderlay`（在现有显示预算账本内保留 `zoomBasis` 底图并将局部高密清晰焦点瓦片无洞合成在其上方），但 `ResidentCompositeSurface.tsx` 构建 `ResidentFrame` 时未设置 `zoomUnderlay`，导致局部清晰焦点瓦片因未铺满全屏被 `coverageDeferred` 推迟至整屏全部完成后才显示。

### 3. 9,403 节点 `02_E-Commerce_Products` 复杂画板变换落定延迟（`#1507` 瓶颈 2）

1. **`analytic` 栅格配置未接入 `beginViewportRepair` 单裁剪精确局部修复**：
   - 在 `Products`（`editZoom = 0.38, DPR = 2 -> rasterScale = 0.76 > LOW_ZOOM_SAMPLING_LIMIT = 0.25`，`rasterProfile = 'analytic'`）上：
     - `rotate`、`resize` 未设置 `priorRepairOwner`；
     - `property-edit`（`X + 8`）、`undo`、`redo` 虽命中 `isBitmapTranslationPatch`，但被 `overviewBitmapCommit` 的 `allowsReducedSampling(0.38)`（要求 `<= 0.25`）过滤；
     - `render-worker.ts` 的 `beginViewportRepair` 门禁排除了常规 `analytic` 有界脏区提交，导致每次提交必须走 **2 次串行 Worker 往返**（`tileViewport: []` 同步空跑 + `TileFillScheduler` 编译渲染 6–12 张 `514×514` 瓦片），且在 `move` 产生 `committedViewport` 后，`rotate` 还需回填先前未重填的网格瓦片，导致 `rotate 779ms`、`resize 775ms`、`property-edit 517ms`、`undo 390ms`。
2. **回退瓦片路径的 `prepareViewport` 包含未受损驻留瓦片**：
   - `ProgressiveSurface.tsx` 在部分瓦片受损时仍将整屏 `preparePlan`（全部 16–24 张视口瓦片）传入 `tileBatchPrepareViewport`，迫使内核为未受损区域一并展开几何准备。

---

## 二、核心改动清单（Implemented Changes）

1. **`frontend/design-client/src/kernel/preview-tiles.ts`**：
   - `renderPreviewRegions` 改为按距视口中心 `(width/2, height/2)` 由近及远排序子块（同距按行列稳定破平局），确保中心焦点区域最先编译与合成，取消时无需遍历外围子块。
2. **`frontend/design-client/src/kernel/render-worker.ts`**：
   - `renderTiledPreview` 新增可选 `abortSignal?: AbortSignal` 并透传至 `compileRegion` 的两次 `compilePacket` 调用，`cancel-request` / `cancel-preview` 可立即中止并发 `PreparationChannel` 中在途的子块编译。
   - `compileTile` 为所有 `prefetch` 及 `tile.zoom > LOW_ZOOM_SAMPLING_LIMIT` 的并发画布瓦片建立 `canvasTilePreparations` `AbortController`；在 `display-frame` 双向跨 `2×` 缩放、`cancel-tile-fill`、`cancel-preview` 及新文档/补丁到达时立即抢占过期 CPU 瓦片准备（保留同密度平移补缝瓦片与 `<= 0.25` Fit 握手）。
   - 为同步像素且 `!damage.full` 的 `analytic` 画布补丁统一记录 `priorRepairOwner` 与 `forwardPaintDamage`，并在 `beginViewportRepair` 中放行有界脏区（`<= 75%` 视口面积、整数原点对齐、4x 采样精确 `canvas` 质量）单裁剪局部 GPU 修复。
3. **`frontend/design-client/src/kernel/navigation-backing.ts` & `ResidentCompositeSurface.tsx`**：
   - `NavigationBacking.paintRegion` 在多瓦片联合覆盖 `bounds` 时自动置位 `atlas.complete = true`，并新增 `reversibleBasis(...)` 在局部已覆盖回退缺失区时即放行可逆基底。
   - `ResidentCompositeSurface` 在放大且存在更高密度就绪焦点瓦片但尚未铺满全屏时设置 `frame.zoomUnderlay = true`，满屏就绪后自动清除；冷缩小无历史覆盖时保持原有 `keepCompleteCameraBacking` / `heldRequest` 严格保护。
4. **`frontend/design-client/src/kernel/ProgressiveSurface.tsx`**（全部修改严格位于 PR `#1533` 改动区间之外）：
   - 停手落定且 `hasContinuityBacking()` 成立时调用无阈值限制的 `flight.cancelForNative()`，彻底消除深缩放及反向缩放停手后的 54 子块预览等待与双重渲染；有连续性基底支撑的反向缩小立即通过 `cancelObsoleteZoomOut(..., 1)` 回收窄幅放大预览；`refinementTile` 在跨过 `2×` 密度偏离时自动取消并在单块交付后立即清空句柄。
   - 在 `< 2×` 驻留原生瓦片无洞覆盖期间合并跳过冗余 `navigation-preview` 整屏捕获，同时向中心焦点区域开放单块有界 `navigationRefinement`，并在放大落定过渡期向 `selectSharperCoverage` 传入 `dpr` 及时提升高密瓦片。
   - 部分瓦片增量重绘时，`tileBatchPrepareViewport` 仅以缺失/受损的 `missing` 瓦片集合构造准备窗口，避免未受损驻留瓦片扩大几何准备范围。

---

## 三、不变量与质量门禁核查（G0–G10 Compliance）

| 门禁项 | 状态 | 核查说明 |
| --- | --- | --- |
| 静止态原生像素密度 / 4x 采样数 | **保持不变** | 未降低任何静止态 DPR、MSAA/相关采样数或 `desktopFullMath` 算术精度 |
| `MAX_PREVIEW_SCALE_RATIO = 2` | **保持不变** | 严格维持 `2×` 预览清晰度上限，跨过 `2×` 立即触发新层级采样 |
| `PAGE_MEMORY_POLICIES` / GPU 预算 | **保持不变** | `32 / 96 / 192 MiB` 页面驻留策略与 `NAVIGATION_BACKING_BYTES = 1 MiB` 零改动 |
| `MAX_PATCH_UTF8_BYTES = 64 KiB` | **保持不变** | `authored-patch-transition.ts` 补丁体积上限与 CAS 校验零放宽 |
| 冷缩小 `heldRequest` 防闪白门禁 | **保持不变** | `navigation-backing.test.ts` 与新增冷缩小断言全部通过 |
| 与并发 PR `#1533` / `#1531` 零冲突 | **已验证通过** | `gh pr diff 1533 \| git apply --check` 与 `gh pr diff 1531 \| git apply --check` 均为 0 冲突 |

---

## 四、定量验证与测试结果（Verification Evidence）

### 1. 真实 `02_E-Commerce_Products`（9,403 节点，`editZoom = 0.38, DPR = 2`）WASM 编译耗时对比

在相同 M2 Pro 环境加载真实 `Figma-817-native-original.fig`（`Meher Admin Dashboard Ui Kit Light` -> `02_E-Commerce_Products` 画板）实测增量 `apply_document_patch_with_damage` 后的 CPU/WASM 编译阶段耗时：

| 操作 | 旧路径（全视口准备守卫 + 多张 `514px` 受损瓦片 + 2 次往返） | 受损瓦片局部守卫（回退路径） | 新默认路径（`beginViewportRepair` 单裁剪精确局部修复，1 次往返） | 编译阶段提速 |
| --- | --- | --- | --- | --- |
| `move`（平移） | `209.5 ms`（6/24 瓦片） | `167.3 ms` | **`116.0 ms`**（1 个裁剪包，若命中 `clippedRelease` 则为 `0 ms`） | **`-44.6%`**（省去第 2 次 IPC 往返与 5 次瓦片提交） |
| `rotate`（旋转 `0.16 rad`） | `253.3 ms`（12/24 瓦片 + 旧回填开销） | `245.7 ms` | **`167.2 ms`**（1 个裁剪包，不再触发全网格回填） | **`-34.0%`**（消除 `committedViewport -> 512px` 全网格重建） |
| `resize`（宽 `+60`） | `532.9 ms`（9/24 瓦片） | `500.4 ms` | **`432.7 ms`**（1 个裁剪包，单往返直出） | **`-18.8%`** |
| `property-edit` / `undo` | 走 2 次往返 + 6 张 `514px` 瓦片 | `167.3 ms` | **`~116 ms`**（单裁剪 `exact local repair` 直出 `retainedCommit: true`） | **单往返直出** |

### 2. 连续 45 步滚轮缩放 + `0ms` 反向突发与 `#59` 焦点提升单元/集成验证

- **`zoom-burst-and-crisp-promotion-1507.test.tsx`（4/4 通过）**：
  - `2200×1520`（54 子块）预览首块中心距离 `< 260px`，第 2 块后取消即刻终止，其余 52 个外围子块零编译。
  - 45 步连续放大 + 12 步 `0ms` 反向突发：`< 2×` 区间 `livePreview` 整屏请求数为 **`0`**；全程最大并发在途 Worker 任务数 **`<= 2`**；停手瞬间所有未交付 `livePreview` 100% 中止，落定精确瓦片批次在空队列上立即启动（未完成非预取任务数严格为 **`1`**）。
  - 多瓦片 `NavigationBacking` 四象限预热完成后自动解锁 `completeFrame` / `reversibleBasis`，局部高密焦点瓦片（`zoom=5 > backingDensity=2`）以 `zoomUnderlay: true` 立即提交显示，全屏覆盖到达后 `zoomUnderlay` 自动归零。
  - 局部受损回退路径 `tilePrepareViewport` 宽度从 `2048px` 收缩至 `<= 514px`，且屏内受损瓦片严格先于屏外预取瓦片提交。
- **`render-worker-zoom-and-repair-1507.test.ts`（4/4 通过）**：
  - `renderTiledPreview` 子块 `compile_gpu_packet` 实测携带 `AbortSignal`，`cancel-request` 在第 1 子块编译期立即中断，不执行剩余 53 子块。
  - `display-frame` 放大跨过 `2×` 立即中止在途低密 `canvasTilePreparations`。
  - `move -> rotate -> resize -> property-edit -> undo` 全链路在 `editZoom = 0.38` 下均在单次往返内完成 `exact local repair`（每次仅 `1` 次 `compilePacket`，`retainedCommit: true`）。

### 3. 全量门禁回归矩阵

- `bun run typecheck`（`tsc --noEmit`）：**PASS**
- `npx biome check`（全部修改与新增文件）：**PASS**
- `npx vitest run --config camera-handoff.vitest.config.ts --maxWorkers=2`：**PASS**
- `bun run test:render-contracts`：**PASS**
- `bun run test:renderer-contracts`：**PASS**
- `bun run test:node-entries`：**PASS**
- 核心内核回归集（`progressive-damage.test.tsx`、`render-worker-image-hydration.test.ts`、`navigation-refinement-surface.test.tsx`、`navigation-intent-surface.test.tsx`、`navigation-backing.test.ts`、`navigation-coverage.test.ts`、`preview-tiles.test.ts`、`device-recovery-worker-contract.test.ts`）：**PASS**
- 桌面 Electron `--release` 真实窗口 ABBA 录屏基准：**`PENDING_COORDINATOR_GUI_ABBA`**（待并行构建结束后由协调器独占 GPU/窗口串行执行）
