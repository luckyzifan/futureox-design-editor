# 同心圆角参考线的父级查找不再扫描整张节点表 · 2026-12-23

## 范围与基线

- 分支 `perf/concentric-parent-lookup-1223`，基线 `origin/main` `50df0c5858726f0874ee99f36ed41edca607704d`；实现、测试、基准脚本与本文档在同一提交。
- 平台：macOS（arm64）、Apple M2 Pro（12 核）、16 GB，与其它编译任务共享，两遍基准开始时的 1 分钟负载是 37 与 43（12 核）；Node v26.0.0（V8，差分测试与基准都在它上面运行）、Bun 1.4.0（JSC，只用于 `Editor` 探针，因为 `Editor` 的导入图含 `.tsx`，Node 加载不了）。只有 jsdom/Vitest；没有 Electron 窗口、真实 GPU、WASM 渲染或真实文档。基准与分支上的各项检查在本地时间 12 月 24 日零点之后完成，文件名沿用任务指定的日期。
- 改动：`CanvasMaterialAndShapeHandlesSvg.tsx` 里模块私有的 `concentricParentRadius(doc, id)` 移到新模块 `src/concentric-parent.ts`，签名改为 `concentricParentRadius(doc, id, parents)`；组件每次渲染通过 `editor.parentMap(chromeDocument)` 取一次父级索引。另增差分测试 `src/concentric-parent.test.tsx` 与基准 `scripts/benchmark-concentric-parent.mjs`。没有改 `Canvas.tsx`、`engine.ts`、`geometry.ts`、`CanvasHoverLeaves.tsx`。

## 改动

`concentricParentRadius` 给出某个图层的同心（自动）圆角跟随的半径：父级的第一个圆角半径，父级不给时为 0，图层不存在时为 `undefined`。它只在 `concentricReference` 里调用：单选时一次，多选时每个选中的 `autoCorners` 图层各一次。`CanvasHoverLeaves.tsx` 的 `CanvasMaterialAndShapeHandlesSvgLive` 每次 hover 变化和拖动帧都会重新渲染这个组件。

改动前，每次调用先 `doc.pages.find(page => page.children.includes(id))`，找不到再 `Object.values(doc.nodes)` 逐个 `children.includes(id)`，取第一个命中的容器。`Object.values` 每次都物化整张节点表，所以一次查找是 O(节点数)，一次渲染是 O(选中数 × 节点数)。

改动后，`parents.get(id)` 得到容器 id，再 `doc.nodes[containerId]` 取容器。`parents` 是组件用 `editor.parentMap(chromeDocument)` 取到的“子节点 → 容器”索引，在同一次渲染里只取一次（放到 `concentricReference` 里懒取，不画参考线的渲染不做这件事）。`Canvas.tsx` 本来就在同一个对象上为 `chromeParents` 做同样的调用。

### 索引怎么建、怎么缓存（读代码，并用真实 `Editor` 核实）

- `editor.parentMap(document)` 返回 `pickContext(document).parents`，类型是 `PoseTopology`（`kernel/translation-preview.ts`）。
- 缓存：`pickContexts` 是以文档对象为键的 `WeakMap`。条目记着 `tableIdentity(document)`（分页文档是投影表的对象，否则就是 `doc.nodes`）、`document.pages`，对当前 `state.doc` 还记着 `state.version`。读取时任一项对不上就重建。所以被原地改动的草稿不能用它，`parentMap` 的注释也写明只给已发布的快照用。
- 全量构建 `new PoseTopology(document)`：先所有页面（`page.children` → `page.id`），再 `Object.values(document.nodes)`（`node.children` → `node.id`），`Map.set` 后写覆盖先写。`geometry.ts` 里 `allParents` 调用的 `buildParents` 顺序和覆盖规则相同。
- 增量：`posePublication` 给只改变换的位姿文档登记条目（`ownedPose: true`），它的 `parents` 来自 `new PoseTopology(next, { document: origin, topology })`——只有 `poseDocumentSource`（纯变换回执）或 `sameTopologyTransition`（不可变快照之间的非结构、非引用变更链）成立时才与 origin 共用同一份 `#parents`，否则仍然全量构建。
- `chromeDocument` 是什么：`Canvas.tsx` 里它是 `state.doc`，或者画面正在显示的上一份已发布快照 `shownPixelDocument`。探针（Bun）里，`load` 之后、每次提交的 `update`、撤销、重做、`commit`、`cancel` 之后，`state.doc` 连同 `nodes`、`pages`、每个节点和它的 `children` 数组全部冻结；拖动 `preview` 期间的快照有一部分没有冻结（被移动节点的新对象、`doc`、`nodes`）；`new Editor(doc)` 这条测试用的路径不冻结。三种情况下 `editor.parentMap` 的内容都等于当场重建的结果；12 个快照在全部操作结束后复查，缓存的索引没有一份过期。

### 为什么不是 `allParents`

`allParents` 只在 `documentTransition(d)` 能解析时才跨调用共用一份 `Map`，而那份变更见证通过 `WeakRef` 持有前一份文档。`load` 出来的快照在前一份文档没有别的强引用时，探针里 `documentTransition(snapshot)` 就是 `undefined`，`allParents` 每次调用都重新 `buildParents`：2 个节点的文档上 1 133 ns/次，同一快照上 `editor.parentMap` 是 79 ns/次。`pickContexts` 以快照自身为键，不依赖前一份文档是否还活着，所以选它。

## 等价性

记三个条件：

- E1：每个 id 至多出现在一个 `children` 里（页面的或节点的）。
- E2：没有页面 id 同时是节点 id。
- E3：`doc.nodes` 里每个节点的 `kind` 都是字符串。

校验器实际保证的（读代码，并逐条调用核实）：

- E1 有保证。`validateStructure` 与 `validateDocument` 都拒绝多父级文档（“图层结构包含无效或重复引用”“图层结构包含循环、重复或无效引用”），也拒绝不属于任何页面的图层。生成的 300 份多父级文档 `validateStructure` 全部抛错。
- E3 有保证。`validateDocument` 要求 `Object.hasOwn(defaultNodeNames, n.kind)`。
- E2 **没有**保证。一个节点 id 等于其页面 id 的文档通过了 `validateDocument`、`validateStructure`、`new Editor(doc)` 和 `editor.load(...)`（加载后深冻结），会正常渲染。

因此“父级 id 直接查 `doc.nodes`”并不保持行为：在这种文档里，该页面的根图层会拿到同 id 节点的圆角（探针里是 24），而旧扫描给 0。实现里为此多一行守卫：容器 id 同时是某个页面的 id、并且该页面的 `children` 含有这个图层时返回 0。只有走到这一步才会去看 `pages`。

命题：对每个满足 E1 与 E3 的文档（不论 E2），新旧结果逐个相同，包括 `undefined`。按情形：

1. 图层不在 `doc.nodes` 里：两边做的是同一个真值判断，返回 `undefined`。
2. 没有任何容器列出它：旧扫描找不到父级，返回 0；索引里没有这一项，返回 0。
3. 父级是页面 P：旧扫描拿到页面对象，`typeof kind !== 'string'`，返回 0。索引给出 P 的 id：没有同 id 的节点时 `doc.nodes[P.id]` 为空，返回 0；有同 id 的节点 X 时，守卫看到 P 的 `children` 含有该图层，返回 0。
4. 父级是节点 N，没有页面与 N 同 id：守卫不触发，两边对同一个 N 做 `section` / `instance` 判断，再用同一个半径表达式。
5. 父级是节点 N，同时有页面与 N 同 id：由 E1，该图层不在那个页面的 `children` 里，守卫不触发，同第 4 种。

E1 还保证索引里每个子节点只有一个写入者，“先写”与“后写”没有区别。

不满足 E1 的文档校验器会拒绝，渲染不到。在它们上面，旧的首中扫描（页面优先）与索引留下的那个父节点可能不同：同时被页面和某个画板列出的图层，旧扫描给 0，索引指向画板。测试里固定了这样一个例子。

### 差分测试（`src/concentric-parent.test.tsx`，5 项）

旧扫描逐字保留在测试里作参照（`firstMatchRadius`，只去掉了 TypeScript 的类型断言）。

- 随机生成的文档，索引用 `allParents(doc)`：700 份、18 333 次查找，0 差异。1–4 个页面，根图层可落在任一页面；画板、编组、分区作容器，部分画板是实例；半径有缺省、默认、四角不同、负数和旧字段 `cornerRadius`；节点表按打乱后的键顺序写入。另加 5 个不在表里的 id（其中 `constructor`、`__proto__` 会被普通对象表回答，两边都返回 0 而不是 `undefined`）。每份都先断言 `validateStructure` 通过；它们不一定通过 `validateDocument`，缺省和负的半径是它拒绝的，保留这两种是因为旧实现显式处理它们。结果分布：1 433 次为正半径，14 800 次为 0，2 100 次为 `undefined`。
- 页面 id 与节点 id 相同的文档，索引用 `allParents(doc)`：手工 3 份（同 id 的节点分别是画板、分区、实例，断言两个校验器都接受）加生成的 277 份，共 7 521 次查找，0 差异。
- 多父级文档：手工 1 份加生成 300 份，`validateStructure` 全部拒绝；手工那份 `validateDocument` 也拒绝。
- 真实 `Editor`，索引用 `editor.parentMap(snapshot)`：10 个发布快照——构造后、`load(json)` 之后（首次编辑之前）、设为自动圆角之后、改父级圆角、移动、`reparent`（层级本身变了）、撤销、重做、拖动 `preview` 中、`commit` 之后。每个快照上先断言 `editor.parentMap(snapshot)` 与 `allParents(snapshot)` 内容相同，再逐个 id 与旧扫描比较。`load`、改圆角、`commit` 之后的快照是冻结的；较早的快照 `loaded` 保留着为它建的那份索引。
- 组件渲染：直接渲染 `CanvasMaterialAndShapeHandlesSvg`（`chromeDocument={editor.state.doc}`）。Sketch 模式下 `data-parent-radius` 先是父级的 16，改父级圆角后是 30；多选两个图层时两条参考线都读到 30。

反向对照：向 `src/concentric-parent.ts` 注入 9 处缺陷，每处之后运行这个文件，并核对恢复后的 SHA-256。9 处全部被捕获：

| 缺陷 | 失败的测试 | 被哪些测试捕获 |
| --- | --- | --- |
| 去掉页面 id 守卫（即不加守卫的原提议） | 1 / 5 | 页面 id 与节点 id 相同 |
| 去掉 `section` 判断 | 3 / 5 | 生成文档、页面 id 相同、真实 `Editor` |
| 页面或无父级时返回 `undefined` 而不是 0 | 3 / 5 | 生成文档、页面 id 相同、真实 `Editor` |
| 用错误的键读索引（读到父级的父级） | 4 / 5 | 四项差分全部 |
| 去掉 `instance` 判断 | 2 / 5 | 生成文档、页面 id 相同 |
| 读第二个角而不是第一个 | 2 / 5 | 生成文档、页面 id 相同 |
| 图层不存在时返回 0 而不是 `undefined` | 3 / 5 | 生成文档、页面 id 相同、真实 `Editor` |
| 去掉对 0 的钳制 | 2 / 5 | 生成文档、页面 id 相同 |
| 旧字段 `cornerRadius` 先于 `radii` 读取 | 2 / 5 | 生成文档、页面 id 相同 |

第一行说明：不加守卫的原提议只有“页面 id 与节点 id 相同”这一项能拦住。

## 性能

```sh
cd frontend/design-client
node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-concentric-parent.mjs            # 5000,20000,100000 × 1,50,500
```

脚本用 `model.ts` 的 `blank()` / `node()` 造合成文档：每 50 个图层一个圆角画板放在页面上，画板里放 49 个自动圆角矩形。对照是基线里的首中扫描（逐字，只去掉类型断言），候选是 `concentricParentRadius` 配一份按 `allParents` 的规则预先建好的 `Map`。计时之前先对文档里均匀抽取的至多 64 个 id（外加一个不存在的 id）断言两边结果相同，计时中再断言两边对选中的图层返回的半径之和相同；每格两边各跑 20 轮，之前另有两轮不计数，逐轮交替先后。每批的调用数取“够一次渲染”与“不超过约 0.5 s 预算”中较小的一个，报告每批均值的最小值与中位数（每次查找的毫秒数）。索引一侧每轮另外计时一整次渲染（选中数那么多次查找）；扫描一侧放不下整次渲染的格子由每次查找乘以选中数推出。把索引的节点遍历去掉之后，脚本在计时前以 `the two lookups disagree on …` 退出。

`Editor` 在 Node 下加载不了，所以计时用的索引是一个预先建好的 `Map`，代替产品里缓存的 `editor.parentMap`；`pickContext` 怎么缓存见“改动”。命中缓存的那一次调用只在 Bun/JSC 探针里量过（2–11 个节点的文档，机器负载不同）：三次分别是 44.6、16.6、79 ns。

机器与他人共享：本次会话里 1 分钟负载在 7–44 之间（12 核），两遍基准开始时是 37 与 43。此前在同一机型上的调查量到单次扫描（5 000 / 20 000 / 100 000 节点）约 0.8 / 3.8 / 46 ms；负载约 13 时这次单独量到 2.2–5.5 / 5.5–15 / 78–114 ms，其中 `Object.values(doc.nodes)` 一项就占 1.0 / 8.6 / 94.5 ms。下表给出两遍的 min 与 p50；绝对值随负载变，min 比 p50 稳。

| 节点数 | 选中 | 每批调用数 | 每次查找 min：扫描 → 索引（毫秒） | 每次查找 p50：扫描 → 索引 | 一次渲染 min：扫描 → 索引（毫秒） |
| --- | --- | --- | --- | --- | --- |
| 5 000 | 1 | 1 | 0.79–0.87 → 0.00029–0.00033 | 1.65–1.82 → 0.00081–0.00121 | 0.79–0.87 → < 0.001 |
| 5 000 | 50 | 50 | 1.66–2.43 → 0.00007 | 2.54–3.90 → 0.00051–0.00061 | 83–122 → 0.004 |
| 5 000 | 500 | 150–306* | 2.08–2.21 → 0.00009 | 2.75–4.32 → 0.00049–0.00058 | 1 041–1 107 → 0.067–0.132 |
| 20 000 | 1 | 1 | 8.48–8.50 → 0.00012–0.00017 | 17.6–25.2 → 0.00171–0.00210 | 8.5 → < 0.001 |
| 20 000 | 50 | 21–28* | 8.3–18.1 → 0.00006–0.00008 | 20.3–38.9 → 0.00071–0.00144 | 417–907 → 0.011–0.040 |
| 20 000 | 500 | 11–53* | 7.0–18.7 → 0.00008–0.00021 | 9.7–36.7 → 0.00050–0.00115 | 3 501–9 349 → 0.174–0.278 |
| 100 000 | 1 | 1 | 75.4–128.7 → 0.00008–0.00012 | 111.8–198.1 → 0.00148–0.00204 | 75–129 → < 0.001 |
| 100 000 | 50 | 3–4* | 85.6–149.6 → 0.00006–0.00008 | 137.9–211.4 → 0.00135–0.00154 | 4 279–7 482 → 0.040–0.043 |
| 100 000 | 500 | 2–3* | 137.9–153.8 → 0.00028–0.00029 | 212.6–241.6 → 0.00241–0.00247 | 68 932–76 879 → 0.376–0.477 |

两遍（A、B）的范围。“一次渲染”里，索引一侧是整次渲染实测的 min（选中数那么多次查找）；扫描一侧带 * 的格子放不下一整次渲染，是 min × 选中数推出来的，其余是该格实测的整批时间。

读法：

- **旧扫描随节点数增长，索引查找不随。** 扫描每次查找的 min：5 000 节点 0.79–2.43 ms，20 000 节点 7.0–18.7 ms，100 000 节点 75–154 ms；索引一侧 0.00006–0.00033 ms，不随节点数成倍增长。同一规模里只选中一个图层的格子（取正中间那个）比选中 50 / 500 个的便宜，因为扫描找到容器就停，散布在整张表里的图层平均要走完它。
- **一次 hover 帧或拖动帧。** 索引一侧：选中 500 个图层时 5 000 / 20 000 / 100 000 节点上是 0.07–0.13 / 0.17–0.28 / 0.38–0.48 ms，选中 50 个时不超过 0.043 ms。扫描一侧：1.0–1.1 s / 3.5–9.3 s / 69–77 s；选中 50 个图层、20 000 节点是 0.42–0.91 s，按此前调查的 3.8 ms/次约是 190 ms。
- **绝对值随负载变动很大，方向不变。** 两遍的 1 分钟负载是 37 与 43（12 核）。同一脚本更早的两个修订版（扫描与逐轮交替都相同）在负载 30–39 时给出的扫描 min 是 0.80–0.88 / 4.3–4.4 / 90–108 ms 与 0.84–1.43 / 7.1–12.6 / 111–203 ms；此前的调查是 0.8 / 3.8 / 46 ms。p50 比 min 更受负载影响，只作参考。
- **索引的构建**（每个快照一次）两遍里是 5 000 节点 9.4 / 22.0 ms、20 000 节点 19.2 / 23.0 ms、100 000 节点 92 / 378 ms。这笔钱产品里 `Canvas.tsx` 本来就在同一个对象上花，不是本次新增。

### 守卫的成本

守卫只在父级是节点时才看 `pages`，每个页面一次 id 比较；父级是页面时（根图层）不进入这一步。用同一函数的副本在 Node V8 上单独量嵌套图层的每次查找（两遍，各取 5 次最小值，给出两遍的范围）：

| 页面数 | 不加守卫 (ns) | 加守卫 (ns) |
| --- | --- | --- |
| 1 | 42–54 | 54–102 |
| 2 | 49–66 | 78–86 |
| 8 | 47–73 | 86–112 |
| 32 | 56–82 | 245–325 |
| 128 | 64–65 | 536–668 |
| 512 | 34–68 | 1 360–2 238 |
| 2 048 | 79–91 | 8 664–12 174 |

约每个页面 4–6 ns。基准文档只有 1 个页面；页面数上百的文档上，一次渲染的成本是“选中的嵌套图层数 × 页面数 × 约 5 ns”。它不会超过旧扫描自己的页面遍历（旧扫描对每个页面都做一次 `children.includes`）。

## 其它检查

基线 `50df0c585` 的结果是在改动任何文件之前，在同一个 worktree 上先跑一遍得到的。

| 命令 | 基线 `50df0c585` | 分支 | 说明 |
| --- | --- | --- | --- |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 违规 | PASSED，0 违规 | |
| `node scripts/check-ratchets.mjs` | PASSED，15 项 held 或 fell | PASSED，15 项 held 或 fell，各项计数与基线逐项相同 | 未改基线；`test-vi-stub-global` 在基线上只剩 1 的余量，新测试改用共享的 `installTestGlobals` |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 45/45 | 45/45 | |
| `bun run --cwd frontend/design-client test:render-contracts` | 未在基线上运行 | 132/132 | 与本次改动无关，AGENTS.md 列为验证命令 |
| `bun run --cwd frontend/design-client typecheck` | — | 第 1 次失败，第 2 次通过 | |
| vitest：引用组件或提到 `concentric-parent-reference` / `autoCorners` 的 10 个测试文件 | 94 项：92 通过 / 2 失败 | 同样 2 项失败，其余 92 项通过 | 失败的 2 项在 `theme-hover-overlay-2734-2748.test.ts`，断言的是其它文件的源码文本，基线与分支相同 |
| vitest：`src/concentric-parent.test.tsx` | — | 5/5 | 本次新增 |

typecheck 跑了两次：第 1 次 exit 1，4 个错误全在新测试文件的类型上（`component` 需要 `variants` 与 `properties`、`radii` 是必填的四元组，不能 `delete` 也不能赋 `number[]`）；修正后第 2 次通过。模块与组件本身没有类型错误。

这 10 个文件是 `color-angles-canvas-popovers-2779-2782`、`hover-context-menu-parity`、`independent-stroke`、`r11-figma-bitmap-vector-mesh-3d-5116-5117-5118`、`render-overlays-virtualization-4867`、`schema-feature-scan`、`sketch-2026-parity-2243-2244`、`sketch-border-controls`、`sketch-compat-canvas-4823-4826`、`theme-hover-overlay-2734-2748`（`.test.ts` / `.test.tsx`）。`theme-hover-overlay` 并不导入组件，但它读取组件的源码，所以一并对比。命令是 `VITEST_MAX_WORKERS=2 bun run --cwd frontend/design-client test --maxWorkers=2 <files>`。

没有运行：完整 vitest 套件、`bun run --cwd frontend/design-mcp test`（这个 worktree 里没有 `design-mcp/node_modules`）、任何 Rust/WASM 构建、Electron。

## 未验证的范围

- 全部性能数字来自一台与他人共享、负载很高的 Apple M2 Pro 上 Node V8 里的合成文档，量的是一次查找的暖态耗时。不是 Electron 窗口、真实文档、帧时间或输入延迟。换机器、换负载，绝对值会变；本页给出的是两遍的范围。
- 基准里的索引是一个预先建好的 `Map`，代替产品里缓存的 `editor.parentMap`。命中 `pickContexts` 缓存的那一次调用只在 Bun/JSC 上量过，Node V8 下没有单独量。索引的构建成本（每个快照一次）在表里单列，产品里 `Canvas.tsx` 本来就为同一个对象付这笔钱。
- 基准文档只有 1 个页面。守卫在嵌套图层上随页面数线性增长，这部分只有单独的副本测量，没有进入主表。
- 只验证了 TypeScript 一侧的 `validateDocument` / `validateStructure` 和 `Editor` 的 `load` 会接受“页面 id 等于节点 id”的文档；Rust/WASM 一侧的加载校验是否拒绝它，没有验证。
- `editor.parentMap` 对未冻结对象（`new Editor(doc)`、拖动 `preview` 期间的快照）的正确性，依赖“发布之后不会被原地修改”这个既有前提，`Canvas.tsx` 的 `chromeParents` 已经依赖它。本次只核对了探针和测试走过的路径，没有证明所有发布路径都满足它。
- 差分测试跑在 Node V8 上，没有在 Bun/JSC、Windows、Linux 或 x86 上运行。
- 没有做真实 GPU / 实窗验收；本次改动不涉及渲染输出。
