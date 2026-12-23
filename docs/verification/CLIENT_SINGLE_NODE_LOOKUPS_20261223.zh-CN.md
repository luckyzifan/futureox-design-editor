# 覆盖层目标框只计算所在根的子树 · 2026-12-23

**结论**　基于 `origin/main` `50df0c585` 的隔离分支 `perf/client-single-node-lookups-1223`。`SketchCanvasOverlay` 每次视图变化、每次拖动中的指针移动都会重渲染，此前每次都为整页构建 `scene()`，再从里面找出一个节点的框；现在只访问目标所在的那个页面根的子树。与旧表达式在 900 份通过 `validateStructure` 的生成文档上对拍 87,054 次 0 差异，注入的 4 处缺陷全部被抓住。Apple M2 Pro、Node V8 合成夹具：10 万节点、每个页面根 29 个节点时单次 81.2 ms → 0.17 ms（482×）；页面根很大（2,550 个可见节点）时 112 ms → 1.8 ms（61×）；一个根几乎就是整页时 1.68×。计划里的第二处（同心圆角的父级查找）核实后**没有改**：`chromeDocument` 从不是可变草稿，但刚加载、首次编辑之前没有变更见证，`allParents` 每次调用都重建整份索引，与旧扫描持平（0.89–1.33×），不满足“不构建整份文档”。未做 Electron 实窗、真实文档或帧时验收。

## 范围与基线

- 分支 `perf/client-single-node-lookups-1223`，基线 `main` `50df0c5858726f0874ee99f36ed41edca607704d`；实现、测试、基准脚本与本文档在同一提交。
- 平台：macOS 26.3（arm64）、Apple M2 Pro（12 核）、16 GB；Node v26.0.0（V8，基准与 Vitest 5.1.2 都在它上面运行）；Bun 1.4.0 只作为任务运行器；另有几个不进仓库的探针，其中要加载真实 `Editor` 的两个用 Bun 运行（`Editor` 的导入图里有 `.tsx`，Node 的 strip-only 加载器读不了），文中单独标明是 JSC 数字。测量期间同一台机器上另有多个会话在编译与跑测试，load average 8.5–20.9，绝对值随之波动，只看同一轮内交替测得的比例。
- 改动只有 `SketchCanvasOverlay` 取目标框的那几行（`frontend/design-client/src/SketchCanvasOverlay.tsx`，+3/−5）和一个新的纯函数模块 `frontend/design-client/src/sketch-overlay-target.ts`（14 行）。不改渲染、导出、内核或文档格式。`CanvasMaterialAndShapeHandlesSvg.tsx` 未改（原因见“第二处”）。

## 改动

改动前，组件每次渲染：

```ts
const parents = editor.parentMap(doc)
let pageId = target
while (parents.has(pageId)) pageId = parents.get(pageId)!
const box = scene(doc, pageId).find(e => e.id === target && !e.hidden)?.bounds
```

`scene(d, page)` 访问页面的每一个根，为页面上每个可见节点生成一个 `SceneEntry`，然后 `.find` 只留下一个。

改动后，`sketchOverlayTarget(doc, target, parents)` 沿同一个 `parents` 向上走到页面，同时记下最后一个仍是节点的 id（页面级根），再只把这个根交给 `scene`：

```ts
let pageId = target, root = target
for (let parent = parents.get(pageId); parent !== undefined; parent = parents.get(pageId)) { root = pageId; pageId = parent }
return { pageId, bounds: scene(doc, pageId, new Set([root])).find(e => e.id === target && !e.hidden)?.bounds }
```

成立的原因在 `geometry.ts` 的 `scene` 与 `sceneVisitor` 里：`scene` 只访问 `roots` 里的页面根，每个根的子树都从 `identity()` 起独立计算；子树里的每个节点只读自己的变换、父链矩阵和文档（`projectedNode`、`hasSketchSmartLayout`），不读其它根的条目；编组（group）求并集时 `result` 只用本次子树内的下标区间。所以目标所在的根单独算出来的条目，与整页场景里的那一个逐位相同，其余根只是白算。

组件改后：

```ts
const { pageId, bounds: box } = sketchOverlayTarget(doc, target, editor.parentMap(doc))
```

`pageId` 仍原样传给 `TransparentOverlay`。`parents.has(x)` 与 `parents.get(x) !== undefined` 对 `ReadonlyMap<string, string>` 等价（编辑器的 `PoseTopology` 与 `allParents` 都只存字符串），所以向上走的循环不变。组件里原有的那一处非空断言随之消失（1 → 0）。新代码不新增 `!`、空 `catch` 或内联 locale 分支。

**改动后的成本不是只与目标子树成正比。** `scene(d, page, roots)` 仍然对 `page.children` 整个走一遍来做 `roots.has(id)` 过滤，所以每次是“页面根数 + 目标所在根的可见节点数”。基准里页面根 173 / 690 / 3,449 个时，只访问 27–28 个节点的目标也要 22 / 42 / 168 µs。

## 等价性

### 推理

设 `parents` 是任一 `ReadonlyMap<string, string>`。新旧两段代码用同一个 `parents`、同一条向上走的循环得到同一个 `pageId`，区别只在 `scene` 的第三个参数。

- 页面上没有 id 为 `pageId` 的页（例如目标属于一个游离子树）：两种写法都得到空数组，框为 `undefined`。目标的链到不了任何一页时，两边都没有条目。
- 存在这一页：旧写法访问 `page.children` 的全部，新写法只访问其中等于 `root` 的那个。
- **每个 id 至多一个父节点时二者相同。** 此时 `parents` 的父链与 `children` 数组一致：目标的页面级根 `root` 在 `page.children` 里，目标是它的子孙，旧写法找到的第一个 `id === target && !e.hidden` 的条目就在这个子树里，且与单独计算的结果相同。
- **可能不同的只有 `validateStructure`（`model.ts`）拒绝的文档：同一个 id 挂在两个父节点下。** 那时旧写法按场景顺序返回第一个匹配的条目（取决于两个父节点谁在页面上靠前），新写法只看 `parents` 记下的那一个父节点（后写者胜）；重复的若是中间某个祖先，两边选到的页面级根也会不同。`validateStructure` 以“图层结构包含无效或重复引用”拒绝这类文档。它的另一个拒绝条件（存在未归属页面的图层）不造成差异：游离的节点两种写法都没有框。

### 仓库内测试

`src/sketch-overlay-target.test.ts`（4 项，Vitest）：

- **差分**：种子化随机生成 900 份文档（1–3 页；每个页面根是一条 1–6 层深的容器链，旁边带侧枝；容器为 frame / group / section，叶子为 rectangle / ellipse / line / star / polygon；15% 的节点隐藏；25% 带旋转；最大的文档 282 个节点）。每份文档先断言 `validateStructure` 不抛错，再把**全部节点 id、全部页面 id、`'missing'`、`''`** 逐个作为目标，比较改动前的表达式（原样抄录，只去掉已被 `has` 证明过的非空断言）与 `sketchOverlayTarget` 的 `bounds`（四个数按 `Object.is` 比较）：**87,054 次比较，0 差异**，其中 46,838 次有框、40,216 次无框。按目标层级：页面级根 5,001、中间层 20,724、叶子 57,842、页面 id 1,687、不存在的 id 1,800。测试断言比较次数 ≥ 5,000、每类目标 > 100、页面 id > 1,500。
- 手写用例三个：frame > group > frame > rectangle 的四层目标（根旋转 90°），框等于页面场景里的条目且 `pageId` 正确；目标在第二页；隐藏目标、隐藏祖先下的目标、游离子树、页面 id、不存在的 id 都没有框，且向上走到游离子树自己的顶端。

`src/SketchCanvasOverlay.test.tsx`（2 项，jsdom；`TransparentOverlay` 换成一个记录入参的替身，所以测试不起内核）：

- 文档有两页，覆盖层在第二页；第二页的第一个根是一个干扰节点，宿主 frame 在它后面；目标是 frame > 旋转 90° 的 frame > group > group（一个可见面板和一个 300×300 的隐藏块）。断言手算的框 `{ x: 241, y: 66, width: 60, height: 80 }` 等于旧表达式算出的框，预览元素在 zoom 2 时是 `120px × 160px`、`translate3d(1040px, 350px, 0)`，zoom 1 时是 `60px × 80px`、`translate3d(470px, 150px, 0)`；传给 `TransparentOverlay` 的 `pageId`、节点 id、框、zoom 都对。同一测试还断言 `editor.parentMap(doc)` 与 `allParents(doc)` 的条目完全相同，把差分测试用的文档派生索引和组件实际读取的编辑器拓扑对上。
- 页面 id、隐藏节点、不存在的 id、空串，以及把目标的祖先隐藏之后，组件什么都不渲染，旧表达式同样没有框。

### 反向对照

把 `sketch-overlay-target.ts` 逐处改坏，每次改完先核对文件哈希确实变了再跑，跑完恢复并核对与原文件逐字节相同：

| 注入的缺陷 | 差分测试 | 组件测试 |
| --- | --- | --- |
| 取错根：用页面的第一个子节点 | 失败，30,897 处差异 | 失败（干扰节点成了根，什么都不渲染） |
| 少走一层：根停在页面级根的下一个节点 | 失败，42,606 处差异 | 失败（同上） |
| 取错页：总是读 `pages[0]` | 失败，21,980 处差异 | 失败（封面页成了根所在页） |
| `includeHidden = true` | 失败，1,849 处差异 | 失败（隐藏块把组撑到 `600px`） |

第四处只在目标是带隐藏子节点的编组时才会露出来：叶子条目仍被 `!e.hidden` 过滤掉，但编组的并集会把隐藏子节点算进去。

**过程中的一处更正。** 第一版差分用例的生成器让 xorshift32 直接从 1、2、3… 这样的小种子起步，第一个输出接近 0，而“页数”恰好是第一个随机数，于是“1–3 页”几乎全是 1 页（当时 900 份文档的统计里页面 id 恰好 900 个）。“总是读 `pages[0]`”这一缺陷当时**没有**被差分测试抓住，只有手写的“目标在第二页”用例失败。把种子乘以黄金比例常数再异或、丢弃前两个输出，并加上“页面 id > 1,500”的断言之后，差分测试以 21,980 处差异抓住了它。组件测试最初也抓不住前三处（它的夹具只有一页、第一个根就是目标所在的根、目标是叶子），所以夹具改成了上面描述的样子。

## 性能

```sh
cd frontend/design-client
node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-single-node-lookups.mjs
# 可选：SIZES=5000 ROUNDS=24 SHAPES=small-roots SELECTED=1,50；默认只跑 A，PART=A,B 另跑未采用的第二处候选（B）
```

脚本用 `model.ts` 的 `blank` / `node` 工厂生成单页文档：页面根 > 编组 > 叶子，每 17 个节点隐藏 1 个，id 是文档 UUID；`freezeOwnedDocument` 之后与编辑器接收的文档一样是不可变的。“小根”每个页面根 29 个节点，“大根”每个 3,011 个。目标是一条全可见链上居中的三层叶子，计时前先断言新旧两边算出的页与框相同、目标有框。两侧拿到同一个父索引（组件读的是编辑器缓存好的拓扑），每一轮交替先后，取 24 轮每次调用均值的最小值与中位数。这是 Node V8 里的合成 CPU 夹具，不是 Electron、帧时间或输入延迟。

### A. 覆盖层目标框（本次改动）

| 节点数 | 形状 | 页面根 | 条目：整页 / 目标所在根 | 整页 → 只算所在根 min (ms) | 中位 (ms) | min 比值 | 中位比值 |
| --- | --- | ---: | ---: | --- | --- | ---: | ---: |
| 5,000 | 小根 | 173 | 4,196 / 27 | 2.781 → 0.0225 | 3.601 → 0.0247 | 124× | 146× |
| 5,000 | 大根 | 2 | 4,706 / 2,834 | 2.694 → 1.606 | 2.897 → 1.729 | 1.68× | 1.68× |
| 20,000 | 小根 | 690 | 16,751 / 27 | 10.86 → 0.0417 | 12.74 → 0.0448 | 261× | 284× |
| 20,000 | 大根 | 7 | 17,975 / 2,551 | 12.04 → 1.393 | 16.60 → 1.817 | 8.6× | 9.1× |
| 100,000 | 小根 | 3,449 | 83,765 / 28 | 81.19 → 0.1685 | 110.5 → 0.2012 | 482× | 549× |
| 100,000 | 大根 | 34 | 83,358 / 2,550 | 112.4 → 1.831 | 150.1 → 2.874 | 61× | 52× |

读法：

- **收益就是“整页条目 ÷ 目标所在根的条目”。** 目标所在的根只有 27–28 个节点时，少算的是页面上其余的全部；目标所在的根自己就有 2,550–2,834 个可见节点时，只剩 1.7×–61×。
- **改后的下限由页面的根数决定。** 页面根 173 / 690 / 3,449 个时，改后分别是 22 / 42 / 168 µs，而访问的始终是同一段 27–28 个节点的子树：这就是上面说的对 `page.children` 的过滤。脚本的第一遍里 10 万节点小根的目标恰好落在一个被隐藏的根下（两边都没有框，什么都没访问），改后仍要 0.149 ms，与这个下限一致。
- **绝对值随负载波动，比例稳定。** 第一遍（load average 8.5 → 18.9）同样的格子是 5,000 小根 2.547 → 0.0219（116×）、20,000 小根 10.409 → 0.0406（256×）、100,000 大根 91.154 → 1.592（57×）；第二遍（20.9 → 18.6）即上表。两遍里 5,000 大根都是 1.6×。

### B. 同心圆角父级查找（候选，**未采用**）

同一个脚本的 B 部分把 `50df0c585` 的 `CanvasMaterialAndShapeHandlesSvg.tsx` 里的 `concentricParentRadius` 原样从 Git 读出来当对照，和“同样的读取改走 `allParents(doc)`”的候选比较；计时前断言两边在抽样的 12 个图层上结果相同。文档先 `freezeOwnedDocument`（刚接收：不可变、无变更见证），再用 `produceNodeTransformsDraft` 做一次只改变换的编辑（首次编辑之后的快照：不可变、有变更见证）。

**无变更见证（刚加载，直到首次编辑）**——每次调用都重建索引：

| 节点数 | 选中图层 | 旧扫描 min (ms) | `allParents` 候选 min (ms) | 比值 |
| --- | ---: | ---: | ---: | ---: |
| 5,000 | 1 | 0.786 | 0.772 | 1.02× |
| 5,000 | 50 | 38.86 | 40.88 | 0.95× |
| 5,000 | 500 | 400.9 | 423.9 | 0.95× |
| 20,000 | 1 | 4.059 | 3.993 | 1.02× |
| 20,000 | 50 | 211.4 | 217.8 | 0.97× |
| 20,000 | 500 | 2219.9 | 2251.9 | 0.99× |
| 100,000 | 1 | 46.37 | 37.50 | 1.24× |
| 100,000 | 50 | 2545.0 | 2007.8 | 1.27× |
| 100,000 | 500 | 32494.7 | 27224.2 | 1.19× |

父节点在节点表最前 / 最后的单个图层：0.757 / 0.776、3.718 / 4.101、40.13 / 35.84（最前）与 0.807 / 0.781、4.263 / 3.862、50.75 / 38.24（最后）。我原先以为旧扫描对靠前的父节点会很快退出，**实测不是**：`Object.values(doc.nodes)` 先把整张表倒成数组，这一步与位置无关，所以两边都是 O(节点数)。两遍合计比值 0.89–1.33×，都在这台机器的噪声带附近，是持平。

**有变更见证（首次编辑之后）**——索引共享：

| 节点数 | 选中图层 | 旧扫描 min (ms) | `allParents` 候选 min (ms) |
| --- | ---: | ---: | ---: |
| 5,000 | 1 | 0.788 | 0.000083 |
| 5,000 | 50 | 39.61 | 0.00315 |
| 5,000 | 500 | 399.2 | 0.0477 |
| 20,000 | 1 | 3.823 | 0.000074 |
| 20,000 | 50 | 207.3 | 0.0036 |
| 20,000 | 500 | 2160.6 | 0.0974 |
| 100,000 | 1 | 46.54 | 0.000075 |
| 100,000 | 50 | 2250.8 | 0.0168 |
| 100,000 | 500 | 34236.0 | 1.18 |

冷启动：对一份刚产生的编辑快照的第一次调用，两边分别是 0.2615 / 1.225 / 17.35 ms（旧扫描）与 0.2606 / 1.227 / 17.51 ms（候选），而单独计时的“第一次读节点表”就是 0.2601 / 1.235 / 16.44 ms——这一份成本是新鲜快照的节点表在第一次读取时才物化，两边都要付，与索引无关。索引真正的一次性成本是给根建索引：1.605 / 6.350 / 150.8 ms。

轮数：选中 1 个图层，以及 5,000 / 20,000 节点选 50 个，都是 24 轮；100,000 节点选 50 个、5,000 / 20,000 节点选 500 个是 3 轮；100,000 节点选 500 个只有 1 轮（单次就要 27–32 s）。这些格子只有最小值有意义。

## 第二处为什么没有改

任务的前置条件是“`chromeDocument` 是冻结、带变更见证的快照，于是 `allParents` 有缓存”。逐项核实（读代码，加几个不进仓库的探针）：

- **它从不是可变草稿。** 唯一的调用点 `Canvas.tsx` 第 7029 行传入 `chromeDocument`，它在第 2063 行选出：GPU 正在显示的那份 `shownPixelDocument`（条件不满足时就是 `state.doc`）——要么是编辑器刚发布的快照，要么是 GPU 还在显示的那份更早的发布快照。帧对象直接带着提交给它的文档对象，画布里多处按对象同一性比较 `frame.document === state.doc`。`editor.load` 经 `ownDocument` → `freezeOwnedDocument` 接收，之后每次发布经 `validatePublication` → `captureImmutableTransition`，都是冻结且不可变的。探针（Bun，真实 `Editor`，`editor.load` 一份 5,000 节点文档）：`frozen: true, immutable: true`。
- **但它要到首次编辑之后才有变更见证。** 刚接收的快照没有前置快照，`documentTransition` 为空；`allParents` 对没有见证的文档每次都 `buildParents`，不进缓存（`geometry.ts`：“A draft mutated between calls must observe the latest children arrays, so it never enters this cache”）。探针：刚加载 `witnessed: false`，`allParents` 第一次 1.388 ms、第二次 1.26 ms；一次编辑之后 `witnessed: true`，第一次 1.453 ms、第二次 0.011 ms。用 `new Editor(doc)` 直接构造的文档则始终不可变也不冻结，每次都重建。
- **所以按任务的规则不做。** 在“刚加载、还没编辑”这段窗口里，`allParents` 每次调用都重建整份索引，与旧扫描持平（上表 0.89–1.33×）：10 万节点选 500 个同心圆角图层，每次悬停重渲染两边都要约 19–33 s。它没有满足“单节点查找不构建、不扫描整份文档”，只是把问题从“整个会话”缩到“首次编辑之前”。`Canvas.tsx` 本身在同一个渲染里已经为同一个 `chromeDocument` 算好了 `editor.parentMap(chromeDocument)`（第 2077 行，`useMemo`），那才是两种状态下都有缓存的索引：探针（Bun/JSC，只看数量级）里它预热后每次 0.04–0.08 µs，首次编辑后的新快照上第一次 0.03 ms、与大小无关，内容与 `allParents(doc)` 逐条相同；每个接收的文档一次性构建 2.0 / 9.2 / 72.4 ms（5,000 / 20,000 / 100,000 节点），这笔已经由第 2077 行付过。要让第二处真正不再扫描整份文档，应当用它而不是 `allParents`；这超出了本次许可的范围，留给后续。

## 其它检查

最终工作树上的结果（类型检查与两个门禁在修正那处类型错误前后各跑过，表里是最终一次）：

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 违规，退出 0 | 改动前的树上同样是 PASSED |
| `node scripts/check-ratchets.mjs` | PASSED，15 项 held 或 fell，退出 0 | 与改动前的树逐行比较，只有 `client-non-null-assertion` 从 2379 降到 2378；未改基线文件 |
| `bun run --cwd frontend/design-client typecheck`（`tsc --noEmit`） | 通过，退出 0 | 跑了三次：第一次在我新写的差分测试里报一处类型错误（一个没标注类型的页面对象字面量把 `children: []` 推成了 `never[]`）；第二次跑在修正落地之前（编辑被工具拒绝，文件没变），重复同一个错误；第三次确认修正已在磁盘上之后通过 |
| Vitest，下列 17 个文件，`--maxWorkers=2` | 16 个文件通过；140 项通过、2 项失败 | 失败的两项都在 `theme-hover-overlay-2734-2748.test.ts`，见下 |
| `bun run --cwd frontend/design-client test:render-contracts`、`frontend/design-mcp` 的测试、`node --test scripts/*.test.mjs` | 未运行 | 不在本次要求的验证范围里；改动不涉及渲染契约、MCP 或这些脚本 |

Vitest 的 17 个文件：任务点名的 7 个（`geometry-scene`、`sketch-compat-canvas-4823-4826`、`sketch-border-controls`、`sketch-2026-parity-2243-2244`、`independent-stroke`、`sketch-templates-settings-prototype-4809`、`prototype-wire-instance-override-4700`）；按 `rg -l "SketchCanvasOverlay|CanvasMaterialAndShapeHandlesSvg"` 找到的另外 4 个（`render-overlays-virtualization-4867`、`r11-figma-bitmap-vector-mesh-3d-5116-5117-5118`、`hover-context-menu-parity`、`theme-hover-overlay-2734-2748`）；经 `PrototypeWire` / `CanvasHoverLeaves` 间接走到这两个组件的另外 4 个（`color-angles-canvas-popovers-2779-2782`、`component-override-fields`、`issue-5156-perf-hotspots`、`prototype-player-issues-4407-4409`）；以及新增的两个。

失败的两项是 `#2734/#2735 Sketch preview folds narrow controls…` 与 `#2742 menus, anchored portals, modal focus and slider resets`（`theme-hover-overlay-2734-2748.test.ts` 第 68、151 行）。它们断言的是**别的源文件的文本**（`source.prototypePlayer` 里要含有 `'当前页 · '`，`source.specification` 里要含有 `if (event.target === event.currentTarget) onClose()`），本次没有动这些文件。把 `SketchCanvasOverlay.tsx` 换回 `50df0c585` 的原文件再跑同一个测试文件，同样这两项、同样两行失败（2 失败 / 15 通过）——是基线上已有的失败。（那次对照只换回了被修改的组件；三个新文件仍留在原处，但这个测试不经过它们。）

没有运行完整的 vitest 套件。

## 未验证的范围

- 全部性能数字来自一台负载很重的 Apple M2 Pro 上 Node V8 中的合成文档，衡量的是一次纯函数调用。没有在 Electron 窗口、真实文档或 Sketch 交互预览里测量，不是帧时间或输入延迟；`SketchCanvasOverlay` 在真实使用里每帧重渲染多少次、`TransparentOverlay` 的内核渲染占多少，都没有量。
- 等价性只在“每个 id 至多一个父节点”的文档上成立并经过测试；同一个 id 挂在两个父节点下的文档（`validateStructure` 拒绝）会有意地不保证相同，见“等价性 → 推理”。
- 差分语料最大 282 个节点；5,000–100,000 节点的文档只在基准里各核对了一个目标的框。差分用文档派生的 `allParents` 做父索引，组件读的是 `editor.parentMap`；两者条目相同只在组件测试的夹具和 Bun 探针的三份文档上核对过。
- 组件测试在 jsdom 里运行，`TransparentOverlay` 是替身，内核渲染、指针捕获与 `editor.change` 写回覆盖层位置的路径没有被这次的新测试覆盖（原有行为，未改）。
- 第二处的数字来自未被采用的候选；`editor.parentMap` 的数字只在 Bun/JSC 下量过，没有 V8 数字，因为 `Editor` 的导入图里有 `.tsx`。
- 差分与 Vitest 只在 Node V8 上运行过，没有在 Bun/JSC、Windows、Linux 或 x86 上运行；未运行完整 vitest 套件；没有真实 GPU / 实窗验收，本次改动不涉及渲染。
