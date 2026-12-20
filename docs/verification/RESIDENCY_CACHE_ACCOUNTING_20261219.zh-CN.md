# 页面驻留缓存淘汰的增量驻留账本 · 2026-12-19

## 范围与修订

- 基线：`origin/main` `edafa9229`。候选：本 worktree 分支 `perf/algo-residency-ledger-20261219` 上的本地提交（基线加实现、测试与本文）。
- 平台：Apple M2 Pro、macOS 26.3 (25D125)、arm64，Bun 1.4.0、Node v24.12.0。
- 只改 [`page-residency-cache.ts`](../../frontend/design-client/src/kernel/page-residency-cache.ts) 的驻留会计与 [`page-memory-policy.test.ts`](../../frontend/design-client/src/kernel/page-memory-policy.test.ts)，并新增本文与验证索引条目。未改 `ProgressiveSurface.tsx`、`tile-admission.ts`、`tile-cache.ts`、`page-memory-policy.ts`，也未改渲染路径、像素或 JSON 产出。
- 以下结论只来自列出的命令与实际运行；**不是** Electron 实窗、GPU 帧时或物理呈现测量。

## 改动

| 位置 | 改动 |
| --- | --- |
| [`page-residency-cache.ts`](../../frontend/design-client/src/kernel/page-residency-cache.ts) | 仅当 `measure === estimatedTileResidencyBytes` 时把去重并集 `values()` 与 `bytes` 缓存为快照，并在 `store` 发布 entry 后、`take` 删除 entry 后、`configure` 开始时失效；`remove`、`clear`、`synchronize` 的所有 entry 变更都经过 `store`/`take` 的失效点。`trim` 的内置 estimator 路径在开始时由当前 entries 建一次 `TileResidencyLedger`，每次按同样的 `entries.keys().next().value` 选 victim、先走原 `remove`（`take` 后逐个调用原 `retire`）再 `ledger.remove(value)`，下一次循环读 O(1) 的 `ledger.bytes`。`retire` 或 `overBudget` 重入修改缓存时用 revision 守卫从当前 entries 重建账本。没有内置 estimator 或传入其它 `measure` 函数时保留原来的每轮全量测量路径。 |
| [`page-memory-policy.test.ts`](../../frontend/design-client/src/kernel/page-memory-policy.test.ts) | 新增 5 个测试：600 步固定种子随机 `store`/`take`/`trim`（有/无 `overBudget`）/`configure`/`clear`/`synchronize` 后对拍 `cache.bytes === estimatedTileResidencyBytes(cache.values())` 与预算上界；淘汰顺序、`overBudget` 调用时机、`retire` 顺序与计数；重入 `retire` 重建账本；内置 estimator 的快照复用与各失效点；自定义 `measure` 每次全量调用且不共享数组。 |
| 本文 / [`README.md`](README.md) | 记录运行证据、复杂度论证、共享分配不变量与未覆盖范围。 |

## 复杂度与语义

记 P 为当前驻留 tile 出现次数（跨页并集），E 为一次 `trim` 淘汰的页数，a 为每个 tile 的有界分配/句柄数：`bytes` 与 `linear` 至多共享两个 ArrayBuffer，另有一个 `gpuTile` 或 `bitmap`，以及该 tile 自身的挂载画布，总资源键数有上界；`TileResidencyLedger.add`/`remove` 对该 tile 的 O(a) 个资源键做 Map/Set 操作。

- **旧路径**：`trim` 的每个 while 条件都先读 `this.bytes`，getter 调 `this.values()`（`[...new Set(entries.values().flatMap(...))]`）再调 `estimatedTileResidencyBytes`（新建多个 Set 扫描全部 tile）。一次 getter 是 O(P)；淘汰 E 页时每轮重测，为 O(E·P) 时间与每轮 O(P) 的临时数组/Set。
- **新路径（缓存记账本体）**：内置 estimator 身份下，`trim` 开始时由当前 entries 按 Map 顺序、每页 values 顺序建一次账本，O(P·a) 时间；每次淘汰先移除 victim 的 entry，再对 victim 的每个 value 做 `ledger.remove`，O(a)/tile；一次 `trim` 中被移除的 tile 出现次数不超过 P，因此账本更新总计 O(P·a)，加上 E 次循环与退休开销，即 O((P+E)·a)（把有界常数 a 提出即 O(P+E)）。`values()` 快照在同一状态内只物化一次 O(P)，`bytes` 复用同一次测值，随后读取 O(1)；状态变更时失效。
- **调用方 `overBudget` 另计**：它仍会在条件需要时收到当前 `values()`。淘汰后 `take` 使快照失效，下一次 `values()` 需 O(P) 物化；`ProgressiveSurface.tsx` 的两个谓词还会 `[...activeResidents, ...inactive]` 再调用 `estimatedTileResidencyBytes`，每次调用也是 O(P)。这部分成本没有被本次改动消除，也不在上面的 O(P+E·a) 缓存记账界内；下面表中“谓词枚举”基准显示整体只快约 1.3 倍，而纯记账 `trim` 快 2.5–2.9 倍。文中“旧 O(E·P) → 新 O(P+E·a)”指缓存自己的 `bytes` 重测/账本淘汰路径，不包含调用方谓词的枚举。
- **语义保持**：`measure` 不存在时仍按 `entry.bytes` 求和；其它 `measure`（哪怕内部调用 `estimatedTileResidencyBytes`，只要不是同一函数身份）保持旧的每轮全量 `measure(this.values())` 与每次新数组 `values()`。`trim` 的淘汰键、预算比较顺序、`overBudget` 调用条件、`retire` 调用时机、`evictions` 计数位置、返回值，以及 `store` 的转移所有权/发布后退休顺序不变。`configure` 修改限额时失效快照后调用同一个 `trim`。

## 共享分配不变量

`estimatedTileResidencyBytes` 对并集计数：同一 tile 对象只算一次；同一 ArrayBuffer（`bytes`/`linear` 的共享缓冲或不同视图）只算一次，按 `byteLength`；同一 `gpuTile` 句柄只算一次，按首个持有者的 `width * height * 4`（非 HDR）；同一 ImageBitmap 只算一次；每个 tile 的挂载显示画布按 `color ? 8 : 4` 每像素独立计数。`TileResidencyLedger` 用每个 tile 出现次数的票（ticket）记录所有权：共享资源只在第一个拥有者处收费，移除拥有者时若仍有票则把费用切换到下一个拥有者的 size；同一 tile 对象的 held alias 要等最后一张票移除才归零。

`trim` 的账本按 entries 的 Map 顺序与每页 values 顺序为**每个出现**添加票（不是对去重后的 `values()` 建账）：初始 `ledger.bytes` 等于 `estimatedTileResidencyBytes(cache.values())`，逐页移除后每个共享资源的“首个剩余拥有者”仍与重新枚举并集一致，共享 `gpuTile` 的不同尺寸 tile 也按同一个首个拥有者收费。随机测试在每个操作后都断言 `cache.bytes === estimatedTileResidencyBytes(cache.values())`，覆盖共享 ArrayBuffer/`linear`、共享 `gpuTile`、共享 ImageBitmap、不同 width/height/color、重复 tile 引用，以及 store 移动所有权、take、trim、configure、clear、synchronize。

## values() 共享边界

- 内置 estimator 下 `values()` 返回缓存的共享快照，接口类型改为 `readonly T[]`，不再每次 `Set`/`flatMap` 新建数组；`bytes` 复用同一次测值。已逐一检查仓库中 `PageResidencyCache.values()` 的调用点（`ProgressiveSurface.tsx` 里的 spread、`new Set`、`for...of`、trim 谓词中的 `[...inactive]`，测试中的断言与 spread）：全部只读，没有 `sort`/`push`/`splice` 等原地修改，因此无需复制边界。若未来调用方要修改，应自行 spread 出私有数组。
- **没有 `Object.freeze` 快照**：临时 Bun 微基准（800 tiles、连续 invalidate 后重建 `values()` 40 次）中冻结让重建从约 0.96 ms 升到约 9.8 ms（约 10 倍），会抵消本次优化；因此用 TypeScript `readonly T[]` 加只读调用方审计，而不是运行时冻结。原地修改返回数组会破坏缓存不变量（未做运行时防御）。

## 测试与结果（2026-12-19，本 worktree）

- `bun run --cwd frontend/design-client test --maxWorkers=2 src/kernel/page-memory-policy.test.ts src/kernel/page-residency-cache.test.ts src/kernel/page-residency-shared-budget.test.ts`：**3 个文件、22 个测试通过**（`page-memory-policy.test.ts` 10、`page-residency-cache.test.ts` 11、`page-residency-shared-budget.test.ts` 1）。
- `bun run --cwd frontend/design-client typecheck`：通过（`tsc --noEmit`）。
- `node scripts/check-repo-contracts.mjs`：`PASSED: all repository contract checks succeeded (0 violations)`。
- `node scripts/check-ratchets.mjs`：`PASSED: 15 ratchets held or fell, file line budgets respected`。实现过程中新增两个 `!` 曾使 `client-non-null-assertion` 从 2426 升到 2428，已改为显式 `undefined` 收窄后回到 2426。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`：**45 passed, 0 failed**。
- `bun run --cwd frontend/design-client test:render-contracts`：**125 passed, 0 failed**。
- 额外消费者回归：`src/kernel/page-residency-surface-1506.test.tsx`（3 passed）、`src/kernel/progressive-damage.test.tsx`（242 passed）通过。另外 `src/page-residency-editor.test.ts` 4/5 通过，1 例在生成字体夹具时因本机缺少 Python `fonttools` 失败（`font-test-fixtures.ts` 的环境依赖错误，非本次改动路径）；未安装该依赖。

## Bun 微基准（非 Electron/GPU 帧时）

临时脚本位于 worktree 的 `.local/perf-residency-20261219/`（已清理，未提交）；基线实现由 `git show origin/main:frontend/design-client/src/kernel/page-residency-cache.ts` 导出到临时文件，候选直接导入本 worktree 源文件。输入：60 页 × 30 个 256×256 tile（1800 tiles，`gpuTile` 唯一）；`trim(0)` 一次淘汰全部 60 页；`bytes` 场景连读 25 次；两个谓词场景的 `overBudget` 分别为 `v => v.length > 0`（cheap）与 `v => estimatedTileResidencyBytes([pinned, ...v]) > 0`（枚举）。用 `process.cpuUsage()` 的 user+system 差值计时（单进程 Bun 1.4.0，减少宿主机争用噪声），9 轮交替实现顺序、每轮每实现 2 个样本，取 18 个样本中位数；每个样本重新建缓存，建缓存时间不计入。两次独立运行结果如下（`旧 → 新`，毫秒）：

| 场景 | 旧中位 | 新中位 | 加速比 |
| --- | ---: | ---: | ---: |
| `trim(0)`（淘汰 60 页） | 8.72–8.94 | 3.07–3.44 | 2.54–2.92× |
| 连续读 `bytes` 25 次 | 6.01–6.34 | 0.16–0.20 | 31.9–36.6× |
| trim + cheap 谓词（`length > 0`） | 9.41–11.08 | 6.53–7.53 | 1.44–1.47× |
| trim + 枚举谓词（spread + `estimatedTileResidencyBytes`） | 14.84–18.57 | 11.33–14.07 | 1.31–1.32× |

这些是同一 Bun/JSC 进程里的 CPU 微基准，**不是** Electron 画布帧时、GPU 代码或真实导航工作负载；它们只支持“缓存自身记账/快照路径显著变快，调用方枚举谓词仍是主要成本”这一层结论。墙钟计时在共享主机上抖动过大，因此未用于上表。

## 未覆盖 / 假设

- 没有 Electron 实窗、真实 GPU 或端到端帧时测量；没有新做像素/JSON 输出对拍（本次只改驻留会计/缓存与测试，没有改渲染产出路径，现有消费者回归通过）。
- 未基准化自定义 `measure` 路径；该路径按设计保留原来的全量测量语义（有测试确认调用次数与每次新数组）。
- 缓存假设驻留 tile 的估算相关字段（`bytes`、`linear`、`gpuTile`、`bitmap`、`color`、`width`、`height`）在驻留期间不被原地修改。已核查 `ProgressiveSurface.tsx` 的字段写入：`bytes`/`linear`/`bitmap` 清空与 `readyHandler` 只作用于 `tileRef` 中的活动 tile，页面切换对驻留 tile 只改 `document`/`revision`/`viewportCache`/`previewSource` 等不参与估算的字段；`BitmapRetirement` 也在 `take` 失效并移出缓存后才清空 `bitmap`。此不变量未由类型系统强制；若未来在驻留期间修改这些字段或改变 `TileResidencyLedger`/`estimatedTileResidencyBytes` 的计数规则，需要让缓存失效或重新 store，并重新跑上述随机对拍。
- `overBudget` 谓词自身对当前 `values()` 的枚举成本未优化（见上文）。其它驻留/瓦片缓存与 `page-memory-policy.ts` 的估算函数本身未改动。
