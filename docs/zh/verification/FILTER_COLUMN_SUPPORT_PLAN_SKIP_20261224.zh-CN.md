# 连续缩放精修滤波列支持的场景计划短路 · 2026-12-24

**结论**　基于 `main` `50df0c5858726f0874ee99f36ed41edca607704d` 的隔离分支 `perf/continuous-zoom-settle-1507`，`compiledFilterColumnSupport()` 在已绑定原生场景计划（生产 tile packet）时，直接利用计划里已有的可见滤镜/前缀滤镜能力位避免整场景节点扫描；仍需扫描时去掉逐节点 `.filter()`/`.some()` 临时数组并按 effect-first 短路。返回值与原逻辑一致，未改变 GPU/内存预算、采样、精确输出、失败关闭或任何文档派生策略，未新增开关。本轮仅有 Bun CPU 合成微基准与定向单测，没有 Electron/GPU 实窗帧时结论。

## 改动与等价性

- [`frontend/design-client/src/kernel/filter-tile-order.ts`](../../frontend/design-client/src/kernel/filter-tile-order.ts)
  - `peekSceneIndex(scene)` 读取 `bindScenePlan()` 已为生产 packet 绑定的原计划。`hasFilters === false` 表示没有可见 blur/gaussian-blur/motion-blur/zoom-blur/shadow/inner-shadow/background-blur/glass（`scene_plan.rs` 的 feature bit 2）；该计划同时证明不会存在由可见单一 gaussian-blur 派生的 `gaussianRegion`，因此两个列支持分支都可直接返回 `undefined`，不创建 `Object.values(scene.nodes)`。
  - 在第二个分支的条件与 `sourceScale` 检查之后，`hasPrefixFilter === false`（bit 4；可见 blur/shadow/glass 32..2048 设备像素）也能排除本函数要求的 64..2048 blur 半径。该短路放在第一个 `coherentSamples === false` Gaussian 分支之后，不跳过第一个分支。
  - 未绑定/合成场景（`peekSceneIndex` 未返回计划，或 `scene.roots` 不存在）保持完整节点扫描与原前件语义；现有测试夹具走这一回退路径。
  - 扫描时先检查 `n.effects.length`，无 effect 节点不触碰其他字段；effect/fill 改为单次索引循环，去掉每节点的 `.filter()` 与 `.some()` 分配。仍要求可见 effect 恰好 1 个且为无 `gradientBlur` 的 `blur`，所有填充仅 image/solid 且可见填充恰好 1 个、为不透明 normal 图像；半径、范围、`fullSampleCoverage`、`exactBlendLattice` 与返回对象完全不变。
- [`filter-tile-order.test.ts`](../../frontend/design-client/src/kernel/filter-tile-order.test.ts) 新增回归：
  - 绑定场景计划：无可见滤镜与 `hasFilters` 真但 `hasPrefixFilter` 假（半径 16）时返回 `undefined`，且给节点 `effects` 安装 getter 记录访问次数，断言跳过路径 0 次访问（确定性工作计数）；
  - 绑定且具备 64 像素 blur 时仍返回 `{ sourceScale: 1, sourceRows: 138 }`；
  - 只有 `hasFilters` 位时仍保留第一个 `gaussianRegion` 证明；
  - 多 effect（一可见一不可见/两可见）、`gradientBlur`、额外不可见 solid 与不支持 paint kind 等边界的旧行为对照。
- 复现脚本：[`frontend/design-client/scripts/benchmark-filter-column-support.ts`](../../frontend/design-client/scripts/benchmark-filter-column-support.ts)。脚本内置与父提交等价的旧实现作为同进程成对对照，交替 A,B/B,A 9 轮，并断言每个场景新旧返回值一致。

## 测量（合成 CPU 微基准，非实窗 FPS/GPU 帧时）

环境：macOS arm64，Bun 1.5.0，本 worktree 分支；在 `frontend/design-client` 执行：

```sh
bun scripts/benchmark-filter-column-support.ts
```

合成 9,403 节点场景，每次调用代表 worker 编译一个 tile 时对 `preparedScene` 计算滤波列支持；同一 `tile`，9 轮中位每次调用耗时：

| 场景 | 旧实现 ms/调用 | 当前实现 ms/调用 | 说明 |
| --- | ---: | ---: | --- |
| 未绑定计划、无滤镜回退扫描 | 0.12579 | 0.03827 | 3.3×；仍完整扫描 9,403 节点，去掉逐节点过滤数组 |
| 已绑定计划、无可见滤镜 | 0.12346 | 0.00001 | 约 23,000×；直接返回，测试证明 0 节点字段访问 |
| 已绑定计划、末尾一个 64px 合格 blur | 0.14247 | 0.04353 | 3.3×；结果仍为 `{sourceScale:1,sourceRows:138}` |
| 已绑定计划、仅 `hasFilters`、半径 16 不合格 | 0.13817 | 0.00002 | 约 9,100×；在第二次扫描前返回 |

边界：数值来自合成场景与 Bun CPU 微基准，受进程调度影响，只证明函数级工作/分配削减方向；未测真实 Electron worker 帧间隔、GPU 编译/呈现时间、真实 Products/117 文档操作收敛、物理显示 FPS 或其他平台；也没有把本改动扩大为 `#1507` 全部子项的关闭依据。

## 实际验证

- `bun run --cwd frontend/design-client test --maxWorkers=2 src/kernel/filter-tile-order.test.ts src/kernel/tile-scheduler.test.ts src/kernel/navigation-refinement.test.ts src/kernel/gpu/raster-queue-pacer.test.ts src/kernel/frame-measurements.test.ts` → **5 files / 79 tests passed**。
- `bun run --cwd frontend/design-client typecheck` → **通过**（`tsc --noEmit` 无错误）。
- `bun run --cwd frontend/design-client test:render-contracts` → **通过**（132 tests passed，0 failed）。
- `node scripts/check-repo-contracts.mjs` → **通过**（0 violations）。
- `node scripts/check-ratchets.mjs` → **通过**（15 ratchets held or fell；文件行数预算满足）。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` → **45 tests passed**。
- `git diff --check` → 通过。
