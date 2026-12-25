# 2026-12-22 文档校验的 schema 门控单次遍历节点表

**结论**　基于 `origin/main` `366d05a74` 的隔离分支 `perf/schema-scan-1222`。`validateDocument` 有十六个 schema 门控各自问「是否有节点带某特性」，此前每个门控都把整张节点表走一遍；现在十六个门控合走一遍。不改任何一条校验、错误消息、抛错顺序或失败关闭行为，不改渲染、舍入、序列化字节与纯本地桌面边界。与改动前的完整 `validateDocument` 对拍 6 万 + 2 万份文档 0 差异；Apple M4、Node V8 14.6 下 27 000 节点、schema 2 的文档单次校验 40.2 ms → 22.4 ms（1.80×，中位 1.95×），schema 42 文档与 30／500 节点小文档持平。未做 Electron 实窗、真实文档或帧时验收。

## 1. 为什么是这里

12-21 的[性能热点调研](PERF_HOTSPOT_SURVEY_20261221.zh-CN.md)把加载路径的重复遍历列为第二优先级，并写明三层 JS 校验是有意的纵深防御、不能减层。本轮沿用仓库自带的 `frontend/design-client/scripts/profile-document.ts`，用 `model.ts` 工厂生成一份 27 000 节点、19.7 MB 的合成文档（3 页、600 画板、矩形／文字／椭圆／直线／星形／编组，含渐变、描边、阴影，schema 2），在 Node 26.8.2（V8，即 Electron 渲染引擎）下抓 CPU profile：

| 聚合项（V8，含子调用） | 耗时 | 占整个剖析 |
| --- | ---: | ---: |
| `validateDocument`（一次加载内多次调用合计） | 975 ms | 23.6% |
| 其中十六个门控扫描（`hasSchema38Features` 79、`hasLocalVariableModes` 75、`hasImageAdjusts` 60、`hasLocalTools` 60、`hasPatternTiles` 60、`hasSchema42Features` 38、`hasStrokeMarkers` 34、`hasGradientBlur` 31、`hasSchema15Features` 28、`hasSchema20Features` 26、`findDocumentEffect` 26 等） | ≈590 ms | 14.3% |

新文档默认是 schema 2，版本号只随实际用到的特性上升，所以一份普通文档每次校验都要跑完全部门控：16 次同节点的遍历，每次各自分配闭包、`map` 临时数组。先用一份不进仓库的原型验证量级（旧 12.3 ms → 融合 4.0 ms，3.1×）再动手。

## 2. 改动清单

| 文件 | 改动与等价性 |
| --- | --- |
| `frontend/design-client/src/schema-features.ts` | `hasSchema15Features`／`hasSchema38Features`／`hasSchema42Features` 的节点部分提成具名谓词 `schema15Node`／`schema38Node`／`schema42Node`，节点后的文档级部分提成 `*AfterNodes`；原函数改为调用它们，读的属性、顺序、短路完全不变。 |
| `frontend/design-client/src/model.ts` | 同样提出 `localToolsNode`、`gradientBlurNode`、`localVariableModesNode`、`imageAdjustsNode`、`patternTilesNode`、`schema20Node`／`schema20BeforeNodes`／`schema20AfterNodes`、`findNodeEffect`／`findDocumentEffectAfterNodes`、`schema21Node`、`schema27Node`、`schema33Node`、`schema37Node`、`strokeMarkersNode`、`layerExportsNode`。新增 `scanSchemaFeatures`：按门控在 `validateDocument` 里出现的顺序，一轮遍历同时回答全部激活的门控；`validateDocument` 的十六处调用改为查询它的结果。`model.ts` 2390 → 2547 行，低于 3000 行预算，未被 ratchet 记录。 |
| `frontend/design-client/src/schema-feature-scan.test.ts` | 新增。把 main 上改动前的扫描原样复制为参照，在种子化生成的文档语料上对比；含 23 条「每个门控仍以原消息拒绝对应特性」的用例表。 |

### 2.1 等价性怎么保证

- **同一份谓词**：单特性函数 `hasX` 与单遍扫描器调用同一个节点谓词和同一个 `*AfterNodes`，不存在第二份定义。
- **每个门控仍在第一个命中的节点停下**（`pending` 位清除），与原先单独遍历时的读取序列相同。
- **文档级前置事实仍先行**（本地工具的 `reviews`、schema 20 的原型过渡、schema 38 的 `sketchDatasets`、变量模式的页面部分）：为真时不再走节点，与原函数「前置为真直接返回」一致。
- **异常延迟重抛**：某个门控的遍历在畸形数据上遇到的异常被记下，等到该门控在 `validateDocument` 里原本的位置再抛出，抛的是同一个错误对象。于是哪个门控先拒绝、错误名与消息都与改动前相同；`before()` 与 `*AfterNodes` 里的异常同理。遍历中某门控抛错后，该节点的后续门控不再读取——这些门控在源码顺序上都晚于它，本就不会被问到。
- **无门控时零读取**：schema 42 的文档 `pending = 0`，循环不执行。
- **页面作用域**：`scope` 模式下 `nodes` 只含作用域内的记录，与原先传给各 `hasX(featureDoc, nodes)` 的相同。

## 3. 测量

**环境**　macOS 15.5、Apple M4（10 核）、16 GB；Node v26.8.2（V8 14.6）、Bun 1.5.0（JSC）。测量期间同一台机器上另有多个会话在编译 Rust／TypeScript 与跑测试，load average 21–38，所以：

- 基准是**同一进程内交替**运行 main 的原始 `validateDocument`（`/tmp` 下 `git worktree` 检出的 main 模块图）与工作区版本，两侧各预热后交替 25–3000 轮，每轮交换先后；取「最快八分之一均值」与中位数。绝对值随负载在 2–3× 间波动，只用于比较同一轮内两侧的比例，不作验收数字。
- 整阶段计时（`profile-document.ts` 的 `prepareDocumentForEditing` 等）在当前负载下不可用：未改动的 `ownedSaveSnapshot`、WASM `load_document` 也出现同幅度波动，本轮不引用。

| 场景（27 000 节点夹具 / 合成小文档） | 引擎 | main | 本分支 | 比例（最快 1/8 均值；中位） |
| --- | --- | ---: | ---: | --- |
| 27 000 节点，schema 2（全部门控激活） | V8 | 40.2 ms | 22.4 ms | **1.80×**（中位 111.9 → 57.3 ms，1.95×） |
| 同上 | JSC | 67.6 ms | 45.7 ms | 1.48×（中位 1.50×） |
| 27 000 节点，schema 42（无门控） | V8 | 19.35 ms | 19.06 ms | 1.02×（1.06×） |
| 同上 | JSC | 25.1 ms | 25.9 ms | 0.97×（1.10×） |
| 500 节点，schema 2 | V8 | 261 µs | 257 µs | 1.02×（1.06×） |
| 500 节点，schema 42 | V8 | 187 µs | 188 µs | 1.00×（1.01×） |
| 30 节点，schema 2（小文档编辑） | V8 | 13.6 µs | 11.5 µs | 1.18×（1.21×） |
| 30 节点，schema 42 | V8 | 7.8 µs | 7.8 µs | 1.00×（0.99×） |

同一基准在另外两轮负载下的 V8 27 000 节点 schema 2 结果为 2.21×（单次最小值）与 1.60×（最快 1/8 均值）／1.84×（中位）。500 节点基本持平而 27 000 节点收益明显，与「16 次遍历反复触碰超出缓存的节点图、1 次遍历只触碰一遍」一致。

改后同一剖析脚本（重负载下，绝对值不可比，仅看占比）：`validateDocument` 占整个剖析 23.6% → 13.5%，其中 `scanSchemaFeatures` 4.1%。

### 试过并撤回

- **`isDocumentUuid` 改为逐字符读取**（去掉正则）：profile 里它占 46 ms／1.1%，写成精确等价的 `charCodeAt` 循环后，V8 上 400 000 个合法 ID 78.4 ms → 95.6 ms（0.82×），JSC 上 10.7 ms → 62.4 ms（0.17×）。两个引擎的热正则都已编译为本机代码，比 JS 循环快；它还是 JSC 下 schema 42 场合出现 0.78× 的原因。已撤回，保留正则。

## 4. 验证结果（如实陈述）

- **整函数新旧对拍**（不进仓库的驱动）：`git worktree` 检出 main `366d05a74` 的模块图，与工作区各导入一份 `model.ts`／`schema-features.ts`；同一种子生成两份完全相同的文档（含种子化 ID），分别喂给两边的 `validateDocument`、页面作用域 `validateDocument(d, scope)` 与 22 个单特性函数，比较返回值（是否同一引用、JSON 是否相同）或抛出的错误名与消息。
  - 种子 1–60 000：有效 22 380、页面作用域 17 810、抛错 37 620，**0 不一致**；错误覆盖 492 个类别，其中 3 079 份是在校验内部抛 `TypeError` 的畸形文档（`n.fills?.some is not a function`、`e.actions.some is not a function`、`Cannot read properties of undefined (reading 'map')` 等 44 种）——正是检验抛错顺序的人群。
  - 撤回 uuid 改动后在最终树上另跑种子 60 001–80 000：**0 不一致**，221 个错误类别，其中 1 015 份 `TypeError`。
  - 语料：schema 2–42；1/3 纯净文档（须通过校验）、1/3 带特性不破坏、1/3 随机破坏节点字段、实例覆盖、`designSystem.styles`、`prototype.interactions`、`animations`、`pages`、`nodes` 等。
- **仓库内差分测试** `src/schema-feature-scan.test.ts`（vitest，4 项）：15 个单特性扫描 + `validateVariableModes` 与参照在 900 份文档上一致（含 >100 份被拒绝）；2400 份文档通过公开 API `validateDocument` 核对「由哪个门控以哪条消息拒绝、或在门控内抛出哪个 TypeError」与参照一致；23 条门控消息用例表；schema 42 带全部特性的文档通过全部门控、schema 2 由第一个门控拒绝、页面作用域只问作用域内的 ID。
- **类型检查**：`bun x tsc --noEmit` 通过（本机 `src/generated` 的 WASM 绑定先经 `build:kernel:reuse` 重建到 main）。
- **回归**：引用 `validateDocument` 的 217 个测试文件，分支与 main 基线各跑一遍（`--maxWorkers=1`，JSON reporter 逐项比对）：分支 1919 项、失败 13；main 1914 项、失败 14；**只在分支失败的 0 项**，13 项失败两边完全相同（Figma 导入保真、轮廓编辑等 Node 26／本机既有失败），另 1 项只在 main 失败（QuickJS `localeCompare`，波动）。
- **AGENTS.md 验证命令**：`node scripts/check-repo-contracts.mjs` 通过；`node scripts/check-ratchets.mjs` 通过（15 项，计数相对 main 基线无一变化）；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 45/45；`bun run --cwd frontend/design-client test:render-contracts` 131/131；`bun run --cwd frontend/design-mcp test` 264/264。
- **未覆盖范围**：没有在 Electron 窗口里测任何数字；夹具是合成的，没有真实文档；没有 GPU 或帧时间测量；整阶段加载计时因机器并发负载未能得到可靠数字；Windows／Linux／其他引擎未运行；Bun/JSC 下 27 000 节点 schema 42 一轮为 0.97×、中位 1.10×，视为噪声带内持平。

## 5. 调研要点

- 多次 `some`／`map` 遍历与单次融合循环：TurboFan 会内联数组内建并在守卫成立时让回调接近零成本，融合的收益主要来自减少遍历次数与中间数组分配，而非回调本身——与这里 500 节点持平、27 000 节点 1.8× 的结果一致。[V8 数组内建内联（Meurer，2017）](https://benediktmeurer.de/2017/03/01/v8-behind-the-scenes-february-edition)、[V8 fast properties](https://v8.dev/blog/fast-properties)。
- 热循环里的 `try/catch`：Crankshaft 时代「阻止优化」的说法已随 Crankshaft 一同移除，TurboFan 为异常处理器生成代码；实践上的注意事项是别把含 `try` 的函数当作内联目标。本轮把 `try` 放在只调用一次的扫描器循环里，谓词函数本身不含 `try`，实测未见回退。[Launching Ignition and TurboFan](https://v8.dev/blog/launching-ignition-and-turbofan)。
- 固定格式字符串的正则 vs 手写循环：V8 的正则在首轮后即编译为本机代码，不存在「解释执行慢」的前提；只有次级来源的对比基准，没有 V8／JSC 的权威数字。本轮实测手写循环在两个引擎都更慢，已撤回。[V8 regexp tier-up](https://v8.dev/blog/regexp-tier-up)。
- 深冻结／校验同时拒绝访问器：`Object.keys`／`values`／`JSON.stringify` 会调用 getter，`structuredClone` 对访问器是静默丢弃而非拒绝；唯一精确的做法仍是逐键描述符检查，Immer 维护者也确认描述符式复制「相当慢」。因此 `freezeOwnedDocument` 本轮不动。[structured clone 算法（MDN）](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm)、[immerjs/immer#867](https://github.com/immerjs/immer/issues/867)。
- wasm-bindgen 字符串传参：`&str` 需要 TextEncoder 编码并拷贝进线性内存；`&[u8]` + `serde_json::from_slice` 可省一次独立 UTF-8 校验，但会改 WASM ABI，本轮未做。[wasm-bindgen: str](https://wasm-bindgen.github.io/wasm-bindgen/reference/types/str.html)。
