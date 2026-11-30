# 页面优先级受限驻留与连续滚轮缩放去重投射，2026-12-01

基线 `d8ad121a3f49f35889673025af6ccfb6aa128015`（`origin/main`）。关联议题 `Refs #1506`、`Refs #1507`（本提交收敛页面往返驻留淘汰与连续滚轮缩放冗余全屏合成，不单独声明完全关闭 `#1506` 与 `#1507` 的全部子项）。

## 环境与产物指纹

- 平台：macOS Darwin arm64（Apple M2 Pro，16 GB 统一内存），Rust `1.99.1`，Node `v24.12.0`，Bun `1.4.0`。
- 窗口与渲染后端：Electron `44.7.0` 真窗口（非 headless），`1280×820` CSS（`2560×1640` 物理像素，`DPR=2`），Metal WebGPU（`single-gpu-canvas`，`webgpu-resident`）。
- 构建规格：`node frontend/design-desktop/scripts/build.mjs --release`（零预算放宽：保持 `PAGE_MEMORY_POLICIES` `32 / 96 / 192 MiB`、`MAX_PREVIEW_SCALE_RATIO = 2`、`MAX_PATCH_UTF8_BYTES = 64 KiB`、`desktopFullMath` 与最终原生采样密度不变）。
- 基线 `--release` 产物 SHA-256：
  - `build-manifest.json`：`5d8c656b6df9d94d9344cf90e733807922d8231d2b51afd6f3e9e01dec10a327`
  - `renderer/kernel/design_kernel_bg.wasm`：`be5f34a3c4aedf9a8fe559c214c46a42b2362da44ef8f3aeb32b06e7212b245d`
  - `renderer/assets/render-worker-B6npRR3S.js`：`aa23185b49d8aaeb9d75e301e73a82ed14aec5ede601fe28012eec219ad68a4c`
  - `bin/design-prepare`：`e62d9cc39550a9c4cf255335233f5c6d7427a8f7e8495909f13df0990752af03`
  - `bin/design-render`：`c80cc1fc30f4360cf487e689ecef61705d472ae70ba25e5675516460e94899ab`
  - `sidecar/futureox-design-desktop-backend`：`47115fc53c00a7aae7737767d4a9636fc9bd39e6676d348152dc16801d9d523a`
- 候选 `--release` 产物 SHA-256：
  - `build-manifest.json`：`c12f14282396e94f784f7372dc566b1216af8a9468c2617e5ebd0bef191c3ce1`
  - `renderer/kernel/design_kernel_bg.wasm`：`be5f34a3c4aedf9a8fe559c214c46a42b2362da44ef8f3aeb32b06e7212b245d`（未改动）
  - `renderer/assets/render-worker-OoJS8m5E.js`：`bbb0060187d35680ce0086bd26aa37837a90e4bcd8c122d93b7ff2fedfa3509b`
  - `renderer/assets/index-DR3Px0tL.js`：`4d235436c4c492a207a0eb016a26dfed6333ce05e5f7d921e832e5df6647148f`
  - `bin/design-prepare`、`bin/design-render`、`sidecar/futureox-design-desktop-backend`：与基线完全相同。
- 实测夹具与测试前后不变的 SHA-256：
  - `Futureox QA V3000 Clean.fig`（3,051 节点）：`153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2`
  - `Futureox Figma 操作对照 2026-11-27 (Copy) (3).fig`（23,195 节点，含 `V20000` 页与 `V3000` 页）：`90fb1349ac07d08432cf483bd33011db223e96f73fffb6f4c501fdebef642a3b`
  - `Figma-817-native-original.fig`（9,403 节点，`02_E-Commerce_Products`）：`5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783`
- 未运行范围（`NOT_RUN`）：Linux / Windows 包、DMG 签名公证、`117.sketch` 原生 Sketch 对照矩阵、ScreenCaptureKit 系统级录屏（当前 CLI 会话无 TCC 录屏授权，采用 Chromium CDP `Page.startScreencast` 与 DOM/Worker 双端探针）、字体夹具生成测试 `page-residency-editor.test.ts` 中第 2 项（宿主 Python 为 `fontTools 4.66.1`，与固定要求的 `4.61.1` 不同，其余 4 项通过）。同机测量期间宿主存在外部终端进程负载（`loadavg1m` `11.9–23.5`，已在下方配对 ABBA 中逐轮对称抵消并完整披露）。

## 变更机制

1. **按优先级受限准入与恢复直达呈现（`#1506`）**：
   - `page-residency-cache.ts` 新增 `selectBoundedPageResidents`：当切出页面的活跃就绪瓦片总字节（如平移与多级缩放后达 `110–128 MiB`）超过 `PageResidencyCache.limit`（`balanced` 档 `96 MiB`）时，不再向 `store()` 整批提交导致返回 `false` 丢弃整页，而是在保持 `store()` 严格上限契约不变的前提下，按「当前已显示帧瓦片 → 当前计划瓦片 → 页面概览瓦片 → 最近使用的精确世界瓦片 → 其余历史」顺序贪心选取不超过 `limit` 的子集（精确复用 `estimatedTileResidencyBytes` 共享句柄去重计费）。
   - `ProgressiveSurface.tsx` 在目标页已由恢复的同文档精确瓦片完整覆盖当前视口（`restoredCoversViewport`）时，跳过切页首帧前置阻塞的 `primeFitViewport` / `fillOverview` 与 `bootstrap`，直接提交驻留主视口计划并保持后台概览维护不变。
2. **连续滚轮缩放同纹理冗余 GPU 合成跳过与合并相机同步投射（`#1507`）**：
   - `navigation-backing.ts` 新增 `redundantActiveZoomComposite` 与 `canProjectCoalescedZoom`。
   - `ResidentCompositeSurface.tsx` 在连续缩放激活（`zoomInputActive`）且已确认帧在 `2×` 预览比例内无缺口完整覆盖目标视口、活跃合成栈未引入新 `gpuTile` 或更高采样密度纹理时，跳过重复的 `2560×1640` Worker `display-frame` 全屏重合成与 `ImageBitmap` 传输；同时在 `subscribeCamera` 路径对满足无缺口覆盖或热历史外扩证明的合并缩放样本直接同步更新 `<canvas>` 与 `<svg.stage>` CSS 变换，不绕过冷态缩小的 `heldRequest` 锚定契约。

## 单元与契约门禁

```bash
cd frontend/design-client
bun run typecheck
npx biome check src/kernel/page-residency-cache.ts src/kernel/page-residency-cache.test.ts \
  src/kernel/navigation-backing.ts src/kernel/navigation-backing.test.ts \
  src/kernel/ProgressiveSurface.tsx src/kernel/ResidentCompositeSurface.tsx
npx vitest run src/kernel/page-residency-cache.test.ts src/kernel/page-residency-shared-budget.test.ts \
  src/kernel/navigation-backing.test.ts src/kernel/authored-patch-transition.test.ts \
  src/canvas-view-schedule.test.ts src/camera-state.test.ts src/kernel/camera-reprojection.test.ts
npx vitest run --config camera-handoff.vitest.config.ts
bun run test:render-contracts
bun run test:renderer-contracts
bun run test:node-entries
```

- `tsc --noEmit`：通过（0 错误）。
- `biome check`：通过（0 告警）。
- 目标单测集：7 个文件 65 项全部通过（含新增的 `selectBoundedPageResidents` 超限保留主视口与概览回归、`redundantActiveZoomComposite` 与 `canProjectCoalescedZoom` 边界回归）。
- `camera-handoff.vitest.config.ts`：15 个文件 208 项全部通过。
- `test:render-contracts`：通过；`test:renderer-contracts`：55 项通过；`test:node-entries`：129 项通过。

## 配对 ABBA 真窗口 WebGPU 基准对比

采用配对 ABBA 顺序（`[baseline, candidate, candidate, baseline]`），每轮独立 profile，切换前后校验 `build-manifest.json` SHA-256。

### 1. `V20000` 缩放历史累积后切页往返（`V20000 → V3000 → V20000`，`#1506`）

在 `V20000` 完成平移、连续滚轮缩放及一次缩放驻留（使活跃瓦片超过 `96 MiB`）后执行 `V20000 → V3000 → V20000` 往返：

| 批次 / 轮次 | 版本 | 切出后页面缓存字节 | `pageCacheHits` | 返回 Worker 瓦片数 | 返回 `V20000` 精确就绪耗时 |
| --- | --- | ---: | ---: | ---: | ---: |
| 批次 A r0 | 基线 | 19,908,488（`V20000` 被拒） | 0 | 19 | 1,882.08 ms |
| 批次 A r1 | 候选 | 100,394,480（`95.74 MiB`） | 1 | 0 | **164.37 ms** |
| 批次 A r2 | 候选 | 100,394,480（`95.74 MiB`） | 1 | 4 | **174.67 ms** |
| 批次 A r3 | 基线 | 19,908,488（`V20000` 被拒） | 0 | 19 | 1,536.75 ms |
| 批次 B r0 | 基线 | 19,908,488（`V20000` 被拒） | 0 | 81 | 17,288.63 ms |
| 批次 B r1 | 候选 | 88,980,392（`84.86 MiB`） | 1 | 0 | **863.27 ms** |
| 批次 B r2 | 候选 | 100,394,480（`95.74 MiB`） | 1 | 8 | **185.17 ms** |
| 批次 B r3 | 基线 | 19,908,488（`V20000` 被拒） | 0 | 19 | 2,146.75 ms |

- 批次 A 配对均值从 **1,709.42 ms** 降至 **169.52 ms**（**10.1× 提速，-90.1%**）；批次 B 在基线触发整页概览+边缘瓦片全量重算（`17.29s`，复现初始对标中的 `10.97–11.53s` 退化）时，候选版保持 `pageCacheHits = 1` 且切出驻留严格受限于 `<= 96 MiB`（`100,663,296` 字节）。

### 2. 连续滚轮缩放 + 0ms 反向缩放与停手收敛（`#1507`）

| 场景（配对 ABBA 均值） | 指标 | 基线均值 | 候选均值 | 变化 |
| --- | --- | ---: | ---: | --- |
| `V20000` 48 步连续缩放往返 | 手势期 `display-frame` 次数 | 78.0 | **46.0** | **-41.0%** |
| `V20000` 48 步连续缩放往返 | 停手至精确就绪 `stopToExactMs` | 180.07 ms | **123.66 ms** | **-31.3%** |
| `V20000` 120 步连续平移往返 | 可见画面帧率 `panVisFps` | 66.93 FPS | **82.61 FPS** | **+23.4%** |
| `V3000` 96 步高频缩放往返 | 停手至精确就绪 `stopToExactMs` | 114.95 ms | **85.15 ms** | **-25.9%** |
| `V3000` 96 步高频缩放往返 | 手势期 `display-frame` 次数 | 116.5 | **111.0**（r2 空载 95） | **-4.7%** |

- 像素一致性：`V3000` 静止帧画布截图 SHA-256 在基线与候选轮次均为 `31ffc1e04c62bfdd63164976fabcf764f2f917d81aa581ee562430ba0d1612ee`；`V20000` 静止帧画布截图 SHA-256 在基线与候选轮次均为 `551a7bfcb2fcfa6ec2cecb6a34331c4164489e2d36c21a0c6d7a6f1a08ef5441`，全部轮次 `pageErrors = 0`。

### 3. 真实 `.fig` 全链路交互与持久化回归

```bash
node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/Users/Apple/Downloads/Figma-817-native-original.fig \
  --layer=02_E-Commerce_Products
```

- 9,403 节点全套 15 步（`open`、`zoom-3200`、`zoom-return`、`reverse-wheel-and-pan: 10ms`、`move`、`rotate`、`rotate-back`、`resize`、`move-after-resize`、`property-edit`、`undo`、`redo`、`edit-after-redo`、`cancel: 10ms`、`sqlite-autosave-reopen`、`page-roundtrip`）退出码 `0` 全部通过，源文件 SHA-256 未变。

## 后续增量修正与验证（基于 `7bcdea3394a3a533f8c1ad70b039085e25bc53ec`）

### 1. 修正内容

1. **叠加层 `uiIdentity` 缩放不变性与延迟合成签名恢复（`Refs #1507`）**：
   - 原 `canvasOverlayCommands`（`frontend/design-client/src/canvas-overlay-commands.ts`）无条件把 `Math.round(zoom * 100) / 100` 编入 `uiIdentity`。生产 `Canvas` 始终传入非空 `overlay`，导致连续缩放每一步 `scopedOverlay.uiIdentity` 都变化，`ResidentCompositeSurface` 中 `deferZoomComposite` 的 `camera.source.gpuOverlayIdentity === scopedOverlay.uiIdentity` 几乎永不成立。
   - 修正后：Figma 帧标题随缩放截断后的实际文本已由 `titleIdentity` 完整捕获；仅当存在 Option / Dev Mode 目标测量（`measurementTarget && !direct`）时才把 `measurementZoom` 纳入 `uiIdentity`，同时保持选择世界几何与 `uiIdentity` 分离（不破坏 `InteractionRenderer` 驻留移动/旋转/放缩释放交接契约）。
   - `ResidentCompositeSurface.tsx` 将 `deferZoomComposite` 纳入 `deferredZoomSubmission` 标记：当缩放停手或退出延迟条件且已确认相机与目标相机不一致时清理 `lastFrameSignature`，保证精确原生帧即时重提；若反向缩回原已确认相机则不重复提交。
2. **`selectBoundedPageResidents` 改为 `TileResidencyLedger` 增量 `O(N)` 累计（`Refs #1506`）**：
   - 原实现每次尝试候选瓦片均执行 `[...selected, value]` 与 `estimatedTileResidencyBytes(next)` 全量扫描（`O(N²)`），在大页累积较多历史瓦片切页时会放大主线程耗时。
   - 修正后复用 `page-memory-policy.ts` 的 `TileResidencyLedger`（`add` / 超预算 `remove`），保持共享 `ArrayBuffer`、`gpuTile`、`ImageBitmap` 与色彩管理字节口径逐项一致，将筛选复杂度降至 `O(N)`。

### 2. 本轮重跑门禁与结果（macOS `Darwin 25.3.0 arm64`，Node `v24.12.0`，Bun `1.4.0`）

- `(cd frontend/design-client && bun run typecheck)`：通过（0 错误）。
- `(cd frontend/design-client && bunx biome check ...)`：全部修改文件 0 告警。
- 叠加层、缩放投射与驻留定向 Vitest（12 个文件，121 项）：全部通过（含 `page-frame-chrome.test.ts` 缩放不变性/标题截断/Option 间距缩放回归、`navigation-backing.test.ts` 真实 `ResidentCompositeSurface + canvasOverlayCommands` 挂载跳过重复合成与停手重提回归、`release-overlay-ownership.integration.test.tsx` 全套释放交接回归、`page-residency-cache.test.ts` 共享句柄精确对拍与 2,500 瓦片线性规模回归）。
- 隔离虚拟环境 `fonttools==4.61.1` 下 `page-residency-editor.test.ts`（`node scripts/run-test.mjs`）：5 项全部通过（补齐上文第 27 行原先未运行的第 2 项）。
- `(cd frontend/design-client && bun run test --config camera-handoff.vitest.config.ts)`：15 个文件 208 项全部通过。
- `bun run test:render-contracts`（65 项）、`bun run test:renderer-contracts`（55 项）、`bun run test:node-entries`（129 项）、运行器策略测试（26 项）：全部通过。
- 上文 Electron `--release` 真窗口配对 ABBA 数据对应提交 `7bcdea3394a3a533f8c1ad70b039085e25bc53ec`；本修正增量未重打包 Electron `--release` 真窗口录屏（`NOT_RUN`）。

### 3. `selectBoundedPageResidents` 隔离 CPU 成对交替 A/B 基准（5 轮预热 + 15 轮交替，保留前 40% 预算）

| 候选瓦片数 `N`（保留数） | 原 `O(N²)` 中位数（均值 / P95） | `TileResidencyLedger` `O(N)` 中位数（均值 / P95） | 中位数加速比 |
| ---: | ---: | ---: | ---: |
| `500`（`200`） | `3.407 ms`（`3.572 / 5.079 ms`） | **`0.273 ms`**（`1.041 / 6.767 ms`） | **12.5×** |
| `1,500`（`600`） | `28.606 ms`（`28.569 / 29.130 ms`） | **`0.695 ms`**（`1.216 / 9.048 ms`） | **41.2×** |
| `2,500`（`1,000`） | `76.529 ms`（`79.237 / 85.047 ms`） | **`1.074 ms`**（`1.192 / 2.752 ms`） | **71.3×** |
