# 页面优先级裁剪驻留、按页独立相机与冷态全景非阻塞预取验证记录（#1506）

- **前置基线提交**：`180dcf176`（`origin/main`）
- **关联议题**：`Fixes #1506`
- **测试平台**：macOS Darwin arm64（Apple M2 Pro，16 GB 统一内存），Node.js `v24.12.0`，Vitest `5.0.1`（`--maxWorkers=2`）

## 1. 解决的根因与变更机制

### 1.1 `PageResidencyCache` 超预算按视觉优先级贪心裁剪与安全退场（`page-residency-cache.ts`、`ProgressiveSurface.tsx`）

1. **`PageResidencyCache.store` 超预算贪心准入替代整页拒收**：
   - 原实现当 `measure(unique) > this.limit`（`balanced` 档 `96 MiB`）时直接 `return false` 整页丢弃，导致在大页多倍率浏览累积历史瓦片后切页出现零缓存保留。
   - 现改为在提供 `measure` 时按输入优先级顺序贪心保留不超过 `this.limit` 的前缀子集（`estimatedTileResidencyBytes` 走 `TileResidencyLedger` 增量 `O(N)` 去重计费），仅当单个最高优条目自身超过预算时才拒收；同时先将保留子集 `kept` 写入 `this.entries`，再对被裁剪/替换且不在活跃页驻留并集中的条目单次调用 `retire`，确保与保留瓦片共享的 `ImageBitmap` / GPU 句柄绝不被提前关闭，未共享的淘汰位图精确关闭一次。
2. **`prioritizePageResidents` 严格四级视觉优先级**：
   - `ProgressiveSurface` 记录切出页面的实时相机与采样尺度（`outgoingCamera`），切出时通过 `prioritizePageResidents` 按以下顺序排序并在 `inactiveBytes` 内裁剪：
     1. 当前已显示精确帧瓦片（`displayed?.residents`）
     2. 同采样倍率主视口计划与邻近瓦片（`activePlan` → `prioritizeTileFill` 视口内中心向外 → 视口外预取环由近及远）
     3. 页面概览（`overview`）与低倍率粗粒度兜底瓦片（`lod` / coarse fallback）
     4. 其余非预览世界瓦片（按 MRU 逆序）
3. **切回页面边缘裁剪瓦片（`edgeViewport`）复用与单次精确合成提交**：
   - 修复低倍率（`zoom < 1`）停手帧经 `clipAlignedTile` 裁剪边缘瓦片后切出再切回时，因 `displayed === null` 导致 `edgeViewport` 未启用而重新请求未裁剪 `fullPlan` 键的漏命中问题（`restoredEdgeViewport` 精确复用已就绪裁剪瓦片，`restoredCoversViewport` 兼容设备像素取整边界）。
   - 当 `residentDisplay && fullPlanReady` 所有主视口原生瓦片均已就绪且满足精确相位与设备归属时，直接将 `exactCommitPlan` 标记为精确帧（并在 `onPresented` 中复核 `frame.ids` 完整覆盖 `plan.ids` 后才放行非预览 `source`），避免冷页完成或驻留切回时重复提交第二次全屏 `display-frame` 合成。

### 1.2 按页独立视口相机 `pageViews[pageId]`（`engine.ts`）

- 在 `Editor` 内新增按 `sessionEpoch:documentId` 作用域隔离的 `pageViews` 映射（及只读查询 `editor.pageView(pageId)`），不写入面板快照以避免平移/缩放期触发侧栏重渲染。
- `switchPage(page)` 与 `setState` 在切页时保存切出页当前有效相机（含合并待提交滚轮视口），若目标页在当前文档会话已访问则精确恢复其 `{ x, y, zoom }`；首次访问未记录页面保持既有默认相机 `{ x: 40, y: 40, zoom: 1 }`，不将上一页极端全景（如 `0.19x`）或局部高倍（如 `3200%`）强加给新页。
- 支持单会话超过 64 个页面的无淘汰记忆；调用 `load()` 切换新文档或非 `preserveView` 重新打开文档时自动清空旧会话 `pageViews`，不改变文档 `version`、撤销/重做栈与不可变快照引用。

### 1.3 冷态全景大页首帧 `presentationReady` 非阻塞后台预取（`ProgressiveSurface.tsx`）

- 当冷态全景页面视口已完整包含页面内容包围盒（`pageFitsView === true && !displayed`）时，跳过主视口计划前冗余的整页 `primeFitViewport` / `fillOverview` 串行阻塞（主视口提交后由 `commitReady` 自动提升为概览底图）；非全景页在 `primeFitViewport` 未命中时仅执行局部 `fillOverview(true)` 种子填充。
- `request(...)` 将主视口可见缺口 `missing` 与后台视口外预取环 `rimMissing`（及 `bootstrapCoverage`）解耦：主视口瓦片全部就绪后立即提交并等待首帧 `onPresented` 确认（使 `data-presentation-ready="true"` 与 `data-detail-ready="true"` 即刻达成），随后才在后台按帧预算渐进调度 `rimMissing` 预取环，切页或继续导航时立即取消。保持 G3 原生密度、相位与预算上限不变。

## 2. 门禁矩阵与测试结果

| 门禁 / 检查项 | 层级 | 状态 | 结果摘要 |
| --- | --- | --- | --- |
| `npx tsc --noEmit` | TypeScript 静态类型 | `PASS` | `frontend/design-client` 全量 0 错误 |
| `npx biome check` | 静态规范检查 | `PASS` | `page-residency-cache.ts`、`page-residency-cache.test.ts`、`page-residency-surface-1506.test.tsx` 0 告警 |
| `page-residency-cache.test.ts` + `page-residency-surface-1506.test.tsx` | 单元 + JSDOM 挂载集成 | `PASS` | 2 文件 13 项通过：覆盖 `>96 MiB` 多级缩放浏览后 `A → B → A` 优先级裁剪、共享/独占 `ImageBitmap` 退场不泄漏不重关、0 主视口重算直达 `presentationReady`、冷态全景页非阻塞 `prefetch`、`Editor.switchPage` 80 页独立相机保存恢复与重开重置 |
| `progressive-damage.test.tsx` + `tile-presentation.test.tsx` + `lod-presentation.test.tsx` | 核心渐进瓦片回归 | `PASS` | 3 文件 223 项全部通过 |
| `camera-handoff.vitest.config.ts` | 相机交接与缩放专集 | `PASS` | 15 文件 208 项全部通过 |
| `camera-state.test.ts` + `workspace-session.test.ts` + `page-transaction-boundary.test.ts` + `postcommit-notification-failure.test.ts` | 编辑器会话与事务边界 | `PASS` | 4 文件 74 项全部通过 |
| `surface-loading.test.tsx` + `fallback-surface.test.tsx` + `tile-admission.test.ts` + `tile-scheduler.test.ts` + `resident-budget-failure.integration.test.tsx` + `navigation-*-surface.test.tsx` | 表面状态机与配额准入 | `PASS` | 9 文件 122 项通过（1 项既有 skip） |
| `test:render-contracts` + `test:renderer-contracts` + `test:node-entries` | 共享客户端与渲染器 Node 契约 | `PASS` | 全部通过（`test:node-entries` 130/130） |
| Electron `--release` 硬件 WebGPU 实窗录屏重跑 | GUI / 硬件 GPU（G4） | `NOT_RUN` | 当前 16 GB 共享宿主存在并发 Electron 实例锁约束，本工作树按隔离规则仅执行 TypeScript / Vitest / Node 契约验证；同机 WebGPU 真窗口基线参见 `PAGE_RESIDENCY_AND_ZOOM_COMPOSITING_20261201.zh-CN.md` |

## 3. 复现命令

```bash
cd frontend/design-client
npx tsc --noEmit
npx biome check src/kernel/page-residency-cache.ts src/kernel/page-residency-cache.test.ts src/kernel/page-residency-surface-1506.test.tsx
npx vitest run --maxWorkers=2 \
  src/kernel/page-residency-cache.test.ts \
  src/kernel/page-residency-surface-1506.test.tsx \
  src/kernel/page-residency-shared-budget.test.ts \
  src/camera-state.test.ts \
  src/postcommit-notification-failure.test.ts \
  src/page-transaction-boundary.test.ts \
  src/workspace-session.test.ts \
  src/kernel/tile-scheduler.test.ts \
  src/kernel/surface-loading.test.tsx \
  src/kernel/fallback-surface.test.tsx \
  src/kernel/tile-admission.test.ts \
  src/kernel/resident-budget-failure.integration.test.tsx \
  src/kernel/navigation-intent-surface.test.tsx \
  src/kernel/native-navigation-surface.test.tsx \
  src/kernel/navigation-refinement-surface.test.tsx \
  src/kernel/progressive-damage.test.tsx \
  src/kernel/tile-presentation.test.tsx \
  src/kernel/lod-presentation.test.tsx
npx vitest run --maxWorkers=2 --config camera-handoff.vitest.config.ts
npm run test:render-contracts && npm run test:renderer-contracts && npm run test:node-entries
```

## 4. 变更文件与回滚边界

- `frontend/design-client/src/kernel/page-residency-cache.ts`
- `frontend/design-client/src/kernel/ProgressiveSurface.tsx`
- `frontend/design-client/src/engine.ts`
- `frontend/design-client/src/kernel/page-residency-cache.test.ts`
- `frontend/design-client/src/kernel/page-residency-surface-1506.test.tsx`
- `docs/verification/PAGE_RESIDENCY_AND_CAMERA_1506.zh-CN.md`

无持久化格式、FD 容器 schema、Rust ABI 或 GPU 内存预算放宽变更，可单提交独立回滚。
