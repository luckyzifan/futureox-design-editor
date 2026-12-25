# 无限画布预测式调度、双模态在线代价模型与 GPU 队列自适应切片验证报告（2026-12-20）

## 1. 商业架构借鉴与改造范围

本 PR（基于 `origin/main` `20e8e9c43`）聚焦无限画布交互调度链路中尚未落地的四处热路径与预测控制，参考以下商业软件公开工程实践并严格遵守 Futureox 精确渲染与宿主预算边界：

- **ByteDance Coze Studio / FlowGram.ai & Miro（运动动量预测预取）**：在 `pan-prefetch.ts` 与 `source-viewport-plan.ts` 引入确定性、纯本地的 `PanVelocityPredictor`（EMA 速度平滑 + 持续同向平移前瞻渐进提升至 3× + 任一轴反向/缩放/停顿即时清零），并消除 `panPrefetch` 与空闲边排序中的 $O(N \log N)$ `Math.hypot` 与高频字符串去重分配。
- **Chrome FrameBudget & Figma Tile Scheduler（双模态在线代价预测与焦点优先）**：在 `tile-scheduler.ts` 为 `TileFrameBudget` 区分 `required` 与 `prefetch` 两条独立在线 EWMA 代价曲线（避免一次重可见合成误饿死多帧轻量预取，且严格仅收窄宿主 `timeBudgetMs`、永不放宽），为 `prioritizeTileFill` 增加可选的视口内焦点排序，并将 `TileFillScheduler` 的离线分区从 $O(N \log N)$ 排序改为 $O(N)$ 稳定分区。
- **Figma WebGPU / Skia Graphite（队列排空背压自适应切片）**：在 `gpu/raster-queue-pacer.ts` 增加内容无关的有界高水位等待 EWMA 估计与 `recommendedSliceCommands(frameBudgetMs, baseLimit)`（严格收窄于 `[256, baseLimit]`，在 GPU 队列饱和时缩小单次提交切片以缩短连续缩放反转取消延迟，不改变最终精确像素）。
- **零分配密度采样**：重写 `visibleSourceDensity` 为 5 标量栈探针，消除每帧高频调用中的临时对象与数组分配。

全部改动文件（`pan-prefetch.ts`、`source-viewport-plan.ts`、`tile-scheduler.ts`、`gpu/raster-queue-pacer.ts` 及对应单测）与当前所有 50 个在途开放 PR 均零重叠。

## 2. 同进程交替 A/B 微基准（Bun 1.4，Apple Silicon arm64，15 轮交替中位数）

同进程交替对比原 `origin/main`（`20e8e9c43`）基线实现与本 PR 候选实现（同步核验输出 100% 一致）：

| 基准项 | `origin/main` 基线中位数 | 本 PR 中位数 | 加速比 | 说明 |
|---|---:|---:|---:|---|
| `panPrefetch_10k` | 161.982 ms | **76.606 ms** | **2.11×** | 整数格点打包去重 + `Float64Array` 平方距离索引排序 |
| `visibleSourceDensity_50k` | 51.313 ms | **16.478 ms** | **3.11×** | 5 标量零分配探针替代 `.map()` 对象/数组分配 |
| `idleRimSort_20k` | 157.389 ms | **38.027 ms** | **4.14×** | 单遍预计算水平标记与平方距离索引排序 |

## 3. 验证记录

| 检查项 | 命令 | 结果 |
|---|---|---|
| 画布调度与 GPU Pacer 单测 | `bun run --cwd frontend/design-client test --maxWorkers=2 src/kernel/pan-prefetch.test.ts src/kernel/source-viewport-plan.test.ts src/kernel/tile-scheduler.test.ts src/kernel/gpu/raster-queue-pacer.test.ts src/kernel/navigation-refinement.test.ts src/kernel/coverage-priority.test.ts src/kernel/tile-plan-aligned.test.ts src/kernel/frame-measurements.test.ts` | **通过（8 文件，115/115 用例）** |
| 渲染契约测试 | `bun run --cwd frontend/design-client test:render-contracts` | **通过（129/129）** |
| 仓库契约与入口测试 | `node scripts/check-repo-contracts.mjs` & `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | **通过（0 违规，28/28）** |
| Diff 棘轮零增量检查 | 检查本次改动 diff 是否新增非空断言 `!` 或空 `catch {}` | **通过（0 新增）** |

## 4. 诚实验证边界

- 以上测试与微基准在 macOS Apple Silicon 主机本地运行，覆盖调度器逻辑、预算边界、动量反转清零、零分配等价性与渲染契约；
- 尚未在完整打包的 Electron 桌面实窗中对 120 Hz 真实连续平移/滚轮缩放做端到端帧率录屏对比，微基准倍率仅代表调度/规划纯 CPU 热路径，不可直接外推为整帧 GPU 物理 FPS 提升。
