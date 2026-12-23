# 结构编译只全量索引 before，after 按 diff 的范围读取 · 2026-12-23

## 范围与基线

- 分支 `perf/op-sync-structural-compile-1223`，基线 `origin/main` `50df0c5858726f0874ee99f36ed41edca607704d`；实现、测试、基准脚本与本文档在同一提交。
- 平台：macOS 26.3（arm64）、Apple M2 Pro（12 核）、16 GB；Node v26.0.0（V8，基准与差分都在它上面运行）、Bun 1.4.0（只作为任务运行器）。这台机器同时被其它会话占用：改动后的基准运行期间（00:26–00:54），12 核上的 1 分钟负载均值在 9–141 之间，交换区用去 11–20 GB，所以下表的绝对毫秒数偏高；对照与候选在同一进程内交替（ABBA）计时，比较的是比值。
- 改动只在 `frontend/design-client/src/kernel/op-sync.ts` 的结构路径 `compile()`。`compileEditOps` 在所有快路径（单叶追加、单标量、稀疏变换、未移动内容、稳定节点、单容器重排）都拒绝之后，才把一次编辑交给它。`augment`、`StructureSim` 和 `compile()` 里的每一个循环逐字未动；改动是 `compile()` 开头原来三行全量构造换成下面五行、调用处把 `patch` 传进来，加上新增的 `scopeStructure()`、`ScopedSim` 与两个类型。

## 改动

结构路径需要三样东西：before 的增广空间、after 的增广空间和一个模拟内核存储的 `StructureSim`。

改动前三者都是全量的。`augment` 为每个节点、页伪节点和根各建一个 `Map` 条目，并为每个子节点记下第一个列出它的记录；`StructureSim` 再复制每个条目的子节点数组；然后 `compile()` 遍历 after 的每一个条目。一次只改动几十个节点的编辑，也要为整份文档付这三遍。

改动后 `compile()` 的开头是：

```ts
const index = augment(before)
const scoped = scopeStructure(before, after, patch, index)
const from: Walked = scoped ? scoped.from : index
const to: Walked = scoped ? scoped.to : augment(after)
const sim: Sim = scoped ? scoped.sim : new StructureSim(index.entries)
```

`patch` 是 `compileEditOps` 已经算出的 `documentPatch(before, after)`。`scopeStructure` 返回 `undefined` 时，`compile()` 走的仍是原来的全量路径。

`scopeStructure` 只把 diff 的**键**当作“去看哪里”的提示，其余一律从两个文档本身读取：

1. **删除**从 `after.nodes` 自己的键推导，不信 diff。`documentPatch` 的全量扫描用 `after.nodes[id]` 判断一个键是否还在，一个名叫 `constructor` 这类继承属性名的节点被删掉时它会漏记。
2. **记录**直接读 `after.nodes`，不读 diff 里的副本。diff 没有点名、而记录与 before 不是同一个对象的键，一律拒绝：生产者留下的变更见证可能不完整。
3. **父节点**：diff 点名的记录在 after 里列出的子节点归它；其余子节点的父节点就是 before 里的第一个列出者。before 里没有任何子节点被列出两次（见下面的计数判据），所以一个被移动的子节点原来的列出者必然被点名或已删除。
4. **模拟器** `ScopedSim` 是 before 索引之上的覆盖层：某个条目的子节点表第一次被操作改动时才复制，并记进 `touched`。`snapshot()` 先按 before 的顺序给出被访问的条目，再给出插入的条目，与 `StructureSim` 的 `Map` 顺序一致。

以下任一情况 `scopeStructure` 返回 `undefined`，由原全量路径给出结果：

- 页 id 或根 id 同时也是 before 或 after 的节点键；
- before 里有一个记录的 `children` 不是数组；
- before 里有子节点被列出两次，或被列在页 id 下。判据是 `parentOf.size === 子节点槽位总数 + 页数`：`parentOf` 的键是各页 id 加上各不相同的子节点 id，有重复时不同的子节点 id 必然少于槽位数；
- diff 点名的记录不是对象，或 `children` 不是数组；
- 两个被点名的记录在 after 里列出同一个子节点；
- 被点名的记录列出一个子节点，而 before 里第一个列出它的记录既没被点名、又还在 after 里；
- diff 没有点名的键在 after 里的记录不是 before 的同一个对象，或者根本不是记录。

### 为什么不做按标识复用 augment

最先考虑的是缓存 `augment(document)` 并在下一个文档复用，但 `augment` 以每个记录对象为键，一次结构编辑之后的文档与之前的文档只在未动的记录上相同，复用要么逐条比对（又是一次全量扫描），要么依赖“未动记录的标识不变”这一前提，而这个前提正是 diff 的见证在声明的东西。直接让 diff 说明范围、再由文档本身证明它，更短也更稳。

## 等价性

### 证明

对任意一对输入，记 `A(x)` 为 `augment(x)`。要证：`compile()` 在 `scoped !== undefined` 时返回的 `CompiledEdit`，与 `scoped === undefined` 时相同——同样的 ops、同样的顺序和下标，同样的 `replace` 原因，同样的抛错结果。`scoped === undefined` 时跑的就是 main 的 `compile()`，所以这也就是与 main 相同。

**前提（页面相等）。** `compileEditOps` 只在 `projectionRoot(before)` 与 `projectionRoot(after)` 深相等时才到达 `compile()`，而 `projectionRoot` 含 `pages`。所以 `before.pages` 与 `after.pages` 深相等：同样的页 id、顺序、名字和子节点。记作 (P)。

**准许条件。** `scoped !== undefined` 时以下各条成立：

- (S1) 没有页 id、也没有根 id 是 before 或 after 的节点键。
- (S2) before 的每个节点记录的 `children` 都是数组，且 `index.parentOf.size === slots + pages`，`slots` 是页与节点记录的子节点槽位总数。**这等价于 before 里每个子节点恰好被列出一次，且没有页 id 被列为子节点**：`parentOf` 的键是各页 id 加上各不相同的子节点 id。
- (S3) 每个被点名、在 after 里仍有记录的键，记录是对象且 `children` 是数组。
- (S5) 没有两个被点名的记录在 after 里列出同一个子节点；被点名的记录列出的每个子节点，其在 before 里的第一个列出者不满足“未被点名且仍在 after 里”。
- (S6) 每个未被点名的 after 键，要么持有与 before 完全相同的记录对象，要么拒绝。

**引理 1（成员）。** 对任意 `id`，`to.entries.has(id) ≡ A(after).entries.has(id)`。`A(after)` 的键是根、各页 id 和 `after.nodes` 的键，由 (S1) 三者互不重叠；`to.entries.has` 查的正是根与页（`pseudo`）和 `Object.hasOwn(after.nodes, id)`。

**引理 2（记录）。** `to.entries.get(id)` 与 `A(after).entries.get(id)` 是同一个值：页伪节点由同一个 `pseudoNode` 调用从 `after.pages` 构造，节点键返回 `after.nodes[id]`。

**引理 3（父节点）。** 对任意子节点 `c`，`to.parentOf.get(c) = A(after).parentOf.get(c)`，即 after 里第一个列出 `c` 的记录（页在前，然后键顺序），没有则为 `undefined`。

- 若 `c` 不在 `moved` 里：没有任何被点名记录的 before 或 after 子节点表、也没有任何已删除记录的子节点表列出 `c`。由 (P)，页在 after 列出 `c` 当且仅当在 before 列出；由 (S6)，未被点名且持有记录的键在 after 列出 `c` 当且仅当在 before 列出。所以 `c` 在两边的列出者集合相同，第一个列出者也相同，即 `index.parentOf.get(c)`。
- 若 `c` 在 `moved` 里，来源有两种。一是被点名记录的 before 子节点表或已删除记录的子节点表列出过它：由 (S2) 那就是它在 before 唯一的列出者，它被点名或已删除。二是被点名的记录在 after 里列出它：它在 before 的第一个列出者由 (S5) 不满足“未被点名且仍在 after 里”，同样是被点名或已删除（是页的话已被拒绝）。两种情况下页和未点名的记录在 after 里都不列出 `c`，所以 `c` 在 after 的列出者只有被点名的记录，由 (S5) 至多一个；`claim` 记的正是它，没有则为 `undefined`。

**引理 4（before 视图）。** `from.entries.has`、`get` 和 `from.parentOf` 就是 `index` 的。`from.entries.keys()` 是 `index` 里 after 已不存在的节点键，按 before 的顺序。`compile()` 只用它配合 `to.entries.has` 找出 `removed`；由引理 1，过滤出的正是“before 有、after 没有”的键，根与页由 (P) 从不在其中，顺序与 `A(before).entries.keys()` 过滤后一致。

**引理 5（模拟器）。** 由 (S2)，`StructureSim` 的 last-wins `parentOf` 与 `index.parentOf`（first-wins）相同。此后 `ScopedSim` 与 `StructureSim` 对每次 `has`、`list`、`insert`、`remove`、`reorder` 给出同样的结果和同样的抛错消息：未改动的列表两者内容相同（一个读原数组，一个读私有副本，`compile()` 都只读），改动的列表各自持有私有副本。`snapshot()` 的内容相同，顺序是 before 的顺序后接插入顺序，与 `Map` 的插入顺序一致（删除后重插的条目在两边都排在末尾）。

**引理 6（循环只作用于被访问的键）。** `to.entries.keys()` 给出被点名和被移动的键；`to.entries` 的迭代再加上被操作改过子节点表的父节点，页在最前。逐个看 `compile()` 对 `to` 的使用：

- 分类循环也访问页，但页的 before 与 after 伪节点由 (P) 其余字段相等、子节点相等，直接 `continue`。未被访问的节点键持有与 before 相同的记录 (S6)，不在 `moved` 里，父节点不变，原实现在 `a === b` 处 `continue`。所以 `paired` 与 `scalar` 相同，顺序也相同。
- `removed`：见引理 4。
- 待插入列表来自 `to.entries.keys()` 中 before 没有或已配对的键，都在被访问的键里。
- 重排扫描：一个条目只有在其子节点表与模拟器当前列表不同时才有动作。未被访问的条目要么是页或根（列表与 before 相同，由 (P) 与 after 相同），要么持有与 before 相同的记录且没被任何操作改过列表，两者相同。被操作改过列表而未被点名的父节点（例如一直列出某个孤儿 id 的记录，在该 id 得到记录之后）在 `touched` 里，按 after 的键顺序被访问，页在最前，与 `A(after)` 的顺序一致。
- `missing`：未被访问的键都在 before 里且从未被删除，模拟器里一定有。最终的快照检查只可能在重排扫描已经报出同一个不匹配之后才失败，不改变结果。

**引理 7（抛错）。** `compileEditOps` 把 `compile()` 抛出的任何错误变成 `replace('compile failed: ' + String(error))`。被访问的键上读到的值相同，所以同一个读取在同一位置抛出同样的错误；`ScopedSim` 抛出的三条消息与 `StructureSim` 逐字相同。原实现里由 `augment(after)` 抛出的错误（例如某个记录的 `children` 是 `null`）：这类记录要么被点名而由 (S3) 拒绝，要么未被点名而与 before 的记录是同一个对象、已经通过 `augment(before)` 和 (S2)，要么由 (S6) 拒绝。拒绝之后调用的就是 `augment(after)` 本身。

**证明没有覆盖的输入。** 带访问器属性（getter/setter）或有副作用的记录、节点表和页：两条路径读取属性的次数与顺序不同。文档模型是纯数据，语料里也没有这类输入。

### 仓库内测试（`src/kernel/op-sync-history.test.mjs`，26 → 33 项）

测试文件里保留了一份改动前的完整结构编译 `fullWalkReference`（两份全量 `augment`、每个列表复制、每个条目访问；标量分类是抄本，重排扫描是既有的 `scanReorderReference`），新增的每一项都把 `compileEditOps` 的结果与它逐字比较：

- **小空间穷举**：两个节点 x、y 和一个从不是节点的 id w，每个子节点表取 {x, y, w} 上长度 ≤ 1 的序列，键顺序 5 种，共 164 份文档、26,896 对。到达结构路径的 6,432 对全部相同，其中 2,382 对走范围读取，其余因重复列出等被拒绝、走全量路径。
- **随机结构编辑**：3,000 轮，每轮一棵 5–24 节点的随机树上 1–3 次删除、粘贴、复制、编组、解组、换父、重排，三种形态——普通对象、冻结、按编辑器的发布方式发布（冻结基座上加变更记录并继承见证）。3,000 轮里普通 778 / 冻结 847 / 发布 1,375，到达结构路径的 1,974 对全部相同。
- **拒绝条件**：子节点在 before 里列出两次、两个被点名记录抢同一个子节点、未点名的记录仍在列出它、页 id 兼作节点、根 id 兼作节点、diff 点名的记录没有数组——每一对 `scopeStructure` 都返回 `undefined`，结果与参照相同；记录的 `children` 不是数组时 diff 自己先抛错，结果为 `replace`。见证只报一部分 id（漏掉父记录、漏掉新粘贴的记录、或一个都不报）的三种情况同样如此。
- **记录保持标识**：未被编辑替换的记录与 before 共享对象，diff 只点名被替换的，于是没有数组的记录、值为 `undefined` 的键、名为 `undefined` 的节点旁的孤儿插入都能到达结构路径。四种奇形都拒绝且结果相同；同一编辑改成普通形态后都被范围读取，说明拒绝的原因正是那个奇形本身。
- **diff 漏掉的删除**：节点名叫 `constructor`，删掉它之后子节点成为孤儿、反过来列出它、或另一条记录同时变化，三种情况都与参照相同，不依赖 diff 是否报了这次删除。
- **七种编辑**：删除叶子、删除编组、粘贴 200 个节点、复制编组、编组 50 个兄弟、解组、把编组换到另一个画板，在 160 节点的文档上全部走范围读取，结果与参照相同；再逐条核对 `to` 视图读到的 after：键的顺序、diff 点名的每个键都被访问、每条记录与 `augment(after)` 是同一个对象（页伪节点按值相等）、每个父节点相同、已删除的键不存在。其中三种再按发布形态跑一遍。
- **历史**：删除编组、粘贴、编组三步经 `createGraphHistoryState` 提交、撤销、重做到逐字相同的树。

### 仓库外的差分脚本（未提交，结论如下）

脚本从 `git show` 取出基线修订的 `op-sync.ts`，与工作区的模块在同一进程里对拍 `JSON.stringify(compileEditOps(before, after))`，每对交替谁先调用（两个模块共享 `document-patch.ts` 里的 WeakMap，后调用者可能读到先调用者记下的见证）。在最终代码上共 **5,315,275 次比较，0 差异**：

| 语料 | 内容 | 比较数 |
| --- | --- | --- |
| tiny-pairs | 两个节点，子节点表取 {x, y} 上长度 ≤ 2 的序列，页的子节点同 alphabet：一个子节点可以被列两次、被自己列、被另一个列、被页列 | 625,681 |
| tiny-orphans | 两个节点和一个从不是节点的 id | 26,896 |
| tiny-chains | 三个节点各一个子节点，两种键顺序：链、环、深度顺序 | 1,562,500 |
| tiny-subsets | 三个节点各一个子节点，每种出现的子集、自然键顺序 | 2,907,025 |
| tiny-pages | 两页 p、q，其中一个节点与第一页同 id | 136,161 |
| random | 随机树上的随机结构编辑，带九种故障（孤儿 id、在别的记录里再列一次、在自己的表里重复、删掉记录、未被列出的记录、键顺序、页 id 兼作节点、页子节点重复、`__proto__` / `constructor` / `undefined` 这类 id），普通 / 冻结 / 发布 | 40,000 |
| targeted | 继承属性名作 id、页 id 兼作节点、没有数组的记录、只报一部分 id 的见证、保持标识的记录、被触及而未点名的父节点、没有记录的键、孤儿插入 | 16,734 |
| large | 20,291 与 102,611 节点的文档，各 40 组随机对 + 24 步发布链，其中 16 对带分页表状态 | 128 |
| tables | 732 节点文档上的 150 步发布链，全部带分页表状态（不增删节点的编辑发布出分页表状态，增删的发布出普通状态） | 150 |

### 反向对照

向工作区文本注入 23 处缺陷，每处在 1,500 组随机对 + 8,100 对 tiny-orphans + targeted 共 26,334 次比较上运行，与基线模块对拍。**20 处被抓到**，比较数从 1 到 531 不等：

- 去掉重复列出的计数判据（351）、去掉“第二个被点名记录抢同一子节点”的拒绝（111）、去掉“未点名的记录仍在列出”的拒绝（185）、被移动的子节点保留 before 的列出者（390）；
- 被点名的记录不改旧子节点表（322）、已删除记录的子节点表不算移动（12）、忽略删除（531）、已删除的键仍算存在（524）、删除的 id 不从模拟器消失（307）；
- after 的键顺序反转（252）、before 的键顺序反转（32）；
- 未点名的变化被接受（205）、没有记录的键被接受（1）、未点名的被移动键被跳过（19）；
- 重排扫描跳过被触及的父节点（1）、跳过被触及的页（52）；
- 页 id 冲突被接受（251）、没有数组的 before 记录被接受（1）、没有数组的被点名记录被接受（2）、非字符串的键被当作键读取（1）。

**3 处抓不到，都是因为它们不改变输出**：

- `stays` 把已删除的记录算作仍在：只会多拒绝一些输入，拒绝之后跑的就是基线代码；
- 被点名的记录从 diff 里读而不是从 `after.nodes` 读：两种读法由 (S3)(S6) 保证是同一个对象；
- `snapshot()` 改成 after 的顺序：最终的快照检查永远不会是第一个报出不匹配的地方（引理 6）。

### 评审时的独立对拍（脚本未提交）

审核这个分支时另写了一个针对性脚本，同样用 `git show origin/main:…/op-sync.ts` 载入 main 的整模块，对 `compileEditOps` 的完整返回值（含 `replace` 的原因与错误文本）逐项比较，56 例 0 差异：

- **页面级编辑 16 例**（页面重命名、页面子节点重排、跨页移动、增删页面、页面背景，以及与节点改名、组内重排的组合）：main 与候选都在更早一步返回 `replace: document metadata changed`，没有一例到达 `compile()`。这与证明里“到达 `compile()` 时页面深度相等”一致，所以范围化视图不遍历页面伪节点、也就不走页面改名那条分支，是安全的。
- **容器内的结构编辑 40 例，其中 35 例到达结构路径**：组内重排与反转、叶子在组与框架之间移动、整组移到另一框架、删除嵌套叶子并新增、连同子节点删除整组、重命名加移动、两个父节点交换子节点、普通内容变更；以 `constructor`、`__proto__`、`toString`、`hasOwnProperty`、`valueOf` 为 id 的节点，各自做所在组的重排、移出到框架、删除、改名、在另一个父节点下新增带同类前缀的兄弟；另有两例与三份无效文档（孤儿记录、同一子节点列在两个父节点下、没有记录的子节点），两边给出相同的 `replace` 原因。

## 性能

```sh
cd frontend/design-client
node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-op-sync-structural.mjs
```

脚本从 Git 读出基线修订的 `op-sync.ts` 作为对照，两侧必须先在同一批文档上编译出同样的操作才开始计时，并且每一笔被计时的编辑都必须从 `compile()` 返回（第三份插桩副本逐调用核对路径：七种编辑与其复原全部是 `compile`）。每条链从同一份冻结文档出发：该用例的编辑、把目标复原的编辑、下一个目标上的该编辑……所以每笔被计时的编辑看到的节点数相同，每个 before 都是一次已发布的编辑结果。每格按“对照、候选、候选、对照”的顺序各跑一条链，每条链前 5 笔不计，报告 16 笔的 min 与中位数。这是 Node V8 里一次 `compileEditOps` 调用的暖机耗时，不是 Electron、WASM、帧时间或输入延迟。

本次运行 00:26:48–00:54:34，机器与其它会话共享：每 20 秒采样一次的 1 分钟负载均值在 9–141 之间（12 核），交换区用去 11–20 GB。绝对值因此偏高；被别的进程抢占的那几笔会把中位数整段抬高，结论取 min 的比值，中位数只作参考。

| 节点数 | 用例 | ops | 对照 → 候选 min (ms) | min 比值 | 对照 → 候选 p50 (ms) | p50 比值 |
| --- | --- | --- | --- | --- | --- | --- |
| 20,291 | delete-leaf | 1 | 23.70 → 10.37 | 2.28× | 228.73 → 18.55 | 12.33× |
| 20,291 | delete-group | 251 | 28.03 → 12.83 | 2.18× | 83.41 → 27.31 | 3.05× |
| 20,291 | paste-200 | 200 | 64.11 → 33.77 | 1.90× | 120.70 → 61.08 | 1.98× |
| 20,291 | duplicate-group | 25 | 20.39 → 11.88 | 1.72× | 56.26 → 48.79 | 1.15× |
| 20,291 | group-50 | 101 | 19.10 → 11.27 | 1.69× | 49.36 → 17.36 | 2.84× |
| 20,291 | ungroup | 49 | 17.91 → 10.88 | 1.65× | 24.64 → 19.88 | 1.24× |
| 20,291 | reparent | 2 | 18.17 → 11.57 | 1.57× | 20.90 → 18.65 | 1.12× |
| 102,611 | delete-leaf | 1 | 160.69 → 65.94 | 2.44× | 367.83 → 72.39 | 5.08× |
| 102,611 | delete-group | 1021 | 141.90 → 76.87 | 1.85× | 154.06 → 81.43 | 1.89× |
| 102,611 | paste-200 | 200 | 146.59 → 68.65 | 2.14× | 165.44 → 78.28 | 2.11× |
| 102,611 | duplicate-group | 51 | 139.57 → 71.72 | 1.95× | 151.88 → 86.80 | 1.75× |
| 102,611 | group-50 | 101 | 142.54 → 70.78 | 2.01× | 158.57 → 90.01 | 1.76× |
| 102,611 | ungroup | 101 | 147.74 → 74.57 | 1.98× | 169.56 → 92.53 | 1.83× |
| 102,611 | reparent | 2 | 159.25 → 86.80 | 1.83× | 165.98 → 91.90 | 1.81× |

- 20,291 节点：七种编辑的 min 比值 1.57–2.28×，每次调用少用 36–56% 的时间；对照 min 17.91–64.11 ms，候选 min 10.37–33.77 ms。
- 102,611 节点：七种编辑的 min 比值 1.83–2.44×，每次调用少用 45–59% 的时间；对照 min 139.57–160.69 ms，候选 min 65.94–86.80 ms。

改动前一次调用的构成（基准脚本的插桩副本在基线文本上量出的均值，同一台机器、同样与其它会话共享，取自改动前的第一次运行）：

| 节点数 | `augment(before)` | `augment(after)` | `StructureSim` 复制 | 删除扫描 | 分类 | 删除 | 插入 | 重排扫描 | 校验 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 20,291 | 21–26% | 21–27% | 14–16% | 2–4% | 6–8% | 0–2% | 3–4% | 8–11% | 13–15% |
| 102,611 | 21–23% | 21–28% | 15–17% | 2% | 7–8% | 0–1% | 3–4% | 10–12% | 14–16% |

读法：

- **20 291 节点是判定点**：七种结构编辑每次调用少用 36–56% 的时间（min），都远过 20% 的门槛。102 611 节点上少用 45–59%。
- **中位数只作参考**：负载均值冲到 141 的那几分钟里，对照被别的进程抢占，`delete-leaf` 的 p50 到了 228.73 ms；同一格的候选与同一链的 min 都没有受这么大的影响。p50 比值在 1.12–12.33× 之间摆动，方向一致，数值不可信。
- **候选一次调用几乎只剩两段**：`augment(before)` 与 `scopeStructure`。插桩副本在同样负载下的均值里，102 611 节点上两段各约 35–72 ms，其余段落（删除扫描、分类、删除、插入、重排、校验）合计 2.5–9 ms；对照的其余段落合计 61–90 ms。`scopeStructure` 自己是三遍按键的线性扫描（判没有数组并数槽位、找已删除的键、按 after 的键序核对未被点名的记录），与 `augment(before)` 同量级。再往下省就要让删除信任 diff 的见证，本改动没有这样做（见“改动”）。
- **七种编辑与其复原都从 `compile()` 返回**：插桩副本记录的路径是 `edit:compile` 84 次、`restore:compile` 84 次，没有别的出口。
- **与改动前对照**：`augment(after)` 与 `StructureSim` 复制两段（改动前合计 36–43%）在候选里是 0；逐条目的分类、重排扫描与校验（改动前合计 29–35%）在候选里按同样口径是 2–15%。

小文档（未提交的临时脚本，同一进程里交替调用、每批 2000 次、80 批取 min，负载均值 8–9）：

| 文档 | 对照 min (µs) | 候选 min (µs) | 比值 |
| --- | --- | --- | --- |
| 5 节点 | 7.39 | 8.56 | 0.86× |
| 30 节点 | 15.66 | 13.03 | 1.20× |
| 200 节点 | 97.40 | 52.28 | 1.86× |
| 200 节点，冻结 | 105.07 | 53.88 | 1.95× |

删除一个叶子是只有结构路径才接的编辑。5 个节点时 `scopeStructure` 建闭包与集合的开销约为每次 1.2 µs，比原来的全量路径慢；30 个节点时已经更快。没有为很小的文档加回到全量路径的阈值：这是一次已提交编辑里微秒级的差别，而阈值本身又是一个要量的常数。

## 其它检查

| 命令 | 结果 |
| --- | --- |
| `bun run --cwd frontend/design-client test:graph-history` | 33/33 |
| `bun run --cwd frontend/design-client test:node-entries` | 273/273 |
| vitest，引入 op-sync 的 9 个文件（`augmented-document-json`、`content-update`、`page-leaf-history`、`history-projection`、`large-selection-and-paged-curves`、`local-edit-proof`、`local-tools`、`paged-projection`、`pose-document`），`--maxWorkers=2` | 9 文件 54/54 |
| vitest，经 `graph-history` 间接用到 op-sync 的 3 个文件（`historical-bug-properties`、`kernel-adaptation`、`canvas-pointer-release-task`），`--maxWorkers=2` | 3 文件 22/22 |
| `node scripts/check-ratchets.mjs` | PASSED，15 项 held 或 fell；新增行里没有非空断言、空 `catch` 或带引号的内核错误码 |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 45/45 |
| `bun run --cwd frontend/design-client test:render-contracts` | 132/132 |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 违规 |
| `bun run --cwd frontend/design-client typecheck` | 退出 0 |

## 未验证的范围

- 全部性能数字来自一台被其它会话共享的 Apple M2 Pro 上 Node V8 中的合成夹具，衡量的是一次 `compileEditOps` 调用。没有在 Electron 窗口、真实文档或图面板里测量，也不是帧时间或输入延迟。改动后那次运行的负载均值在 9–141 之间、交换区用去 11–20 GB，绝对值只能横向比较，不能当作空闲机器上的数字；空闲机器上各段的占比可能不同。
- 基准只在 Node V8 上运行。测试文件在 Bun/JSC 下通过，但没有在 Bun 上计时；没有在 Windows、Linux 或 x86 上运行。
- 内核一侧对算出的 ops 的 apply 未测量；本改动只影响 ops 如何算出来，ops 本身不变。
- 差分语料全是脚本生成的文档：普通对象、冻结对象和经 `captureImmutableTransition` 发布的状态，最大 102,611 节点。没有真实文档。
- 带访问器属性或有副作用的记录不在证明与语料之内。
- 没有做真实 GPU / 实窗验收，本次改动不涉及渲染。

## 顺带发现、未改动

- `documentPatch` 的全量扫描用 `after.nodes[id]` 判断键是否被删除。一个名叫 `constructor`、`toString`、`__proto__` 这类继承属性名的节点被删掉时它会漏记；它的见证路径也会把继承到的函数当作非空的补丁值记下来。本改动不依赖 diff 报告删除，所以不受影响；`document-patch.ts` 正被另一个任务修改，这里没有动它。
- 孤儿 id（被列出但没有记录）一旦得到记录，结构路径会把它再插入一次，结果是 `structure mismatch at <列出者>` 和整份替换。这是改动前就有的行为，两边一致，没有改。
