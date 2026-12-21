# 性能热点与优化面调研 · 2026-12-21

## 范围与基线

- 分支 `perf/hotspot-analysis-1221`，基线 `main` `711ebd8c2`。本提交只含文档：两处产品代码实验都因为没有可测的收益而撤回（见下）。
- 平台：macOS 15.5（arm64）、Apple M4（10 核）、16 GB；Node v26.8.2（V8）、Bun 1.5.0、rustc 1.99.1。测量期间机器上还有别的会话在编译和跑测试，所有时间都是单次运行里的最小值，只用于判断量级和比例，不作验收数字。
- 方法：三路只读调研（原生代码与 Rust 构建配置、Electron／前端／Bun、竞争项目与公开文章对照仓库），加上实测——仓库自带的 `frontend/design-client/scripts/profile-document.ts`（真实 WASM 阶段计时）、Bun/JSC 与 Node/V8 的 CPU 剖析、以及针对个别函数的微基准。
- 夹具：用 `model.ts` 的工厂生成的两份合成设计文档，22,200 个节点（16.2 MB JSON）和 108,600 个节点（79.1 MB JSON），3 页、600 块画板，矩形／文字／椭圆／直线／星形／编组混合，带渐变、描边、阴影。

## 实测热点

### 1. 加载路径：CPU 几乎全在 JavaScript 侧

`bun scripts/profile-document.ts <文档>`，Bun，单次：

| 阶段 | 22,200 节点 | 108,600 节点 | 说明 |
| --- | --- | --- | --- |
| `prepareOwnedDocument` | 845 ms | 5,496 ms | 约 38–51 µs／节点，线性。JS 侧的准备：校验、紧凑 JSON 编解码、深冻结 |
| `historyOpen` | 328 ms | 1,544 ms | 打开编辑历史 |
| `workerLoadDocument` | 254 ms | 1,429 ms | 内核 `load_document` 解析整份 JSON |
| `ownedSaveSnapshot` | 35 ms | 364 ms | |
| `validateJs` | 39 ms | 334 ms | 一次 `validateDocument` |
| `workerDamagePatch` | 44 ms | 281 ms | |
| `translationLayout` | 17 ms | 170 ms | |
| `compileEditOps`／`shareDocument` | 4／6 ms | 37／48 ms | 见下：这是无变更见证时的全量 diff 回退 |
| `historyApply` | 2 ms | 3 ms | |

CPU 剖析（Bun，带剖析开销）里 `prepareDocument` 的时间分布：`prepareDocumentForEditing` 约 1.1 s，其中 `freezeOwnedDocument` 0.53 s、`validateDocument` 0.35 s；其余是 `structuredClone`、多处 `JSON.stringify`／`parse`、紧凑 JSON 的 `normalizeDefaults`／`hydrateNodeMap`。读代码可以数出一次加载要走的整文档遍历：`captureDocument` 里 JS 校验 → 紧凑编码 → 紧凑解码 → 再校验 → 内核校验；随后 `kernelLayout` → 第三次 JS 校验 → 再次紧凑编码 → 再次内核校验；然后深冻结、内核 `load_document`。这些重复是有意的纵深防御，减少任何一层都需要单独论证，本次没有改。

### 2. 编辑路径：两条生产路径差三个数量级

同一份文档上只改一个节点的位置，不可变（已冻结）文档，Node V8，最小值：

| 生产者 | 22,200 节点 | 108,600 节点 | 复杂度 |
| --- | --- | --- | --- |
| `produceNodeTransformsDraft`（拖动旁路） | 0.02 ms | 0.01 ms | 与文档大小无关 |
| `produceDocumentDraft`（Immer） | 4.3 ms | 57 ms | 线性，约 0.5 µs／节点 |

原因已由 CPU 剖析确认：`produceDocumentDraft` 的时间全部落在 Immer 的 `shallowCopy`——改动一个节点会让整张 `nodes` 表被复制一次。在 108,600 个键的表上，`Object.getOwnPropertyDescriptors` 约 93 ms、展开复制约 74 ms、Immer 的描述符复制约 196 ms（同一时刻的微基准，机器有负载）。也就是说复制本身是这个数据结构的固有成本，给 Immer 打补丁换更快的复制方式最多省两成，不是解法；解法是不要把整张表交给 Immer。

`produceDocumentDraft` 的非测试调用点：`src/engine.ts:587`、`src/engine.ts:1441`、`src/engine.ts:1498`、`src/sketch-smart-layout-baseline.ts:76`、`src/design-ai/check-designs.ts:435`、`src/kernel/preview-layout.ts:81`。前两个是通用的“把补丁函数作用到文档草稿”入口。

一旦有了变更见证，后面的每一步都与文档大小无关：10.9 万节点上 `shareDocument` 3 µs、`documentPatch` 3 µs、`compileEditOps` 12 µs。

### 3. 更正上一份记录

[子节点重排编译不再 splice](OP_SYNC_REORDER_NO_SPLICE_20261221.zh-CN.md) 末尾写“一次编辑的固定成本随容器大小线性增长，其余在它之前的 `documentPatch` 等”。这不准确：那份基准的夹具是手工复制的文档，没有变更见证，量到的是全量 diff 的回退路径。真实编辑带见证时这些步骤是微秒级。该文已同步更正。

## 试过并撤回的改动

- **紧凑 JSON 编码器**（`frontend/design-desktop/src/document-compact-json.mjs`）：`JSON.stringify` 带 replacer 没有引擎快路径，20k 节点文档上 `serializeEditorDocument` 148 ms、`serializeLayoutDocument` 176 ms、`serializeDocumentJson` 169 ms，而普通 `JSON.stringify` 是 84 ms。改写成显式遍历、输出逐字节与原实现一致，同进程交替取样 A/B：无校验路径快 1.14×／1.06×，最常用的带宿主校验路径反而 0.96×。每个属性的省略判定两边相同，还多一遍序列化。对文件格式编码器来说不值得，已撤回。

## 调研结论

| 方面 | 现状（证据） | 可以做什么 |
| --- | --- | --- |
| C／C++ 还能用得更多吗 | `design-studio/crates/design-native-accel` 已有成体系的 C11、C++17 与 7 个 AArch64 `.S` 内核（NEON／AVX2 像素与混合、盒式模糊、扫描线、双线性、PNG 滤波、硬件 SHA-1／SHA-256、DCT），Rust 侧另有 9 个 `*_simd.rs`，运行时按 CPU 特性分发 | 像素类热点已基本覆盖。剩下的热点在 JS 的数据搬运（校验、冻结、编解码）和文档结构，不是 C／C++ 的用武之地；真要下沉，应进 Rust 内核或编码工作线程，而不是新写 C |
| 前端性能 | 最大文件 `gpu/renderer.ts` 8,733 行、`Canvas.tsx` 7,246 行；状态是自定义 store 加 `useSyncExternalStore`；图层面板自写虚拟化；渲染循环按工作驱动，空闲即停 | 首选是上面的编辑路径：让通用编辑走与拖动同级的 O(1) 生产者 |
| 占用率（CPU／内存） | GPU 内存面板与渲染分析面板只在打开时轮询；首页预览的重试定时器在任务完成后自清；主机有内存回收协调器；内核历史保留 128 份快照 | 没发现空转的定时器。未实测真实窗口的空闲 CPU 与 RSS |
| Bun | `.bun-version` 与 `packageManager` 都是 1.5.0；调研确认它是 2026-12-18 发布的最新稳定版 | 不需要升级 |
| 竞争项目与公开文章 | tldraw 的空间索引／剔除／LOD／空闲停渲染、Figma 的瓦片缓存与预算、Penpot 的补丁式传输与二进制编码、PixiJS 的实例化批渲染、Electron MessagePort 直连，仓库都已实现 | 没找到可以直接照搬的大项。两个有意不做的：GPU 纹理压缩（与精确输出优先冲突）、SQLite `synchronous=NORMAL`（与原子持久化冲突） |
| 算法与数据结构 | 编辑 diff 靠变更见证做到与文档大小无关；重排分解已改为不 splice | 节点表是单个普通对象，任何整体复制都是 O(N)。需要不改表结构的更新方式（按页复制或持久化结构） |
| Electron 管线 | Electron 44.7.0；主进程单个 ESM 入口约 60 个静态导入；窗口 `show:false` 到 `ready-to-show`；沙箱与上下文隔离开启；WASM 走带 `codeCache` 的自定义协议；IPC 用结构化克隆与传输预算，重活都在 utility 进程或 Worker | 启动阶段没有打点，无法诚实评估懒加载的收益。需要先加启动阶段标记再谈优化 |
| GPU | WebGPU 设备按适配器上限提高限制；解码图缓存 64 MiB、瓦片预算 16–256 块、显示纹理有预算；时间戳查询只在 `VITE_DESIGN_GPU_TIMINGS=1` 时开启 | 本次没有做也不能做真实 GPU 验收 |
| 针对这台 Mac 的 CPU 优化 | `rustc --print cfg --target aarch64-apple-darwin` 的默认特性集与 `-C target-cpu=apple-m1` 完全相同（aes、sha2／sha3、dotprod、fp16、lse、rdm 等）。在 M4 上 `target-cpu=native` 只多出 `bf16`、`bti`、`i8mm` | 发行版并不缺 M 系列指令。想要本机专用构建，设 `RUSTFLAGS="-Ctarget-cpu=native"` 即可，不必改仓库；收益没有量过 |
| Rust 编译与跨平台 | release：`lto="thin"`、`codegen-units=1`、未显式写 `opt-level`（默认 3）、无 `panic` 策略；wasm：可选 `+simd128`、`wasm-opt -O3`、无 atomics／线程；PGO 只有可选脚本，训练的是桌面后端 | `lto="fat"` 可能换来几个百分点，但会拉长链接，且要全量重测；wasm32 目标本身就是 `panic=abort`，没有可省的展开表 |
| tokio 与并行 | 桌面后端与 agent 边车用 `worker_threads(2)`、`max_blocking_threads(4)`；渲染用自建线程池，上限 8（Windows 16）；wasm 单线程 | 边车的线程数是有意压低的。wasm 线程需要 SharedArrayBuffer 与跨源隔离策略，属于宿主策略决定 |
| 存储 | sqlx + SQLite，`synchronous(Full)`、`cache_size=-8192`、`mmap_size=32 MiB`、单连接；注释写明保留默认 journal 与完全同步提交；压缩用 `lz4_flex`、`miniz_oxide`、`ruzstd`、`libdeflater` | 持久化取舍是有意的，不建议改 |
| 内存 | 原生程序都用 mimalloc；内核快照用持久化数据结构共享 `Arc`；前端有 16 处类型化数组复用；没有 bump 分配器 | 加载路径的深冻结每属性一次 `getOwnPropertyDescriptor`，这是为了拒绝访问器属性，不能省 |
| 汇编下沉 | 已下沉的是像素内核。本次测到的热点都是对象图遍历 | 没有新候选 |
| 深度学习 | 仓库没有本地推理；AI 走远程模型与插件 | 不适用 |

## 建议的优先级

1. **通用编辑的生产者**：`engine.ts:587` 与 `engine.ts:1441` 的补丁入口在 10.9 万节点文档上每次编辑约 57 ms 主线程时间。方向是按节点起草（Immer 的 `createDraft`／`finishDraft`，或复用 `captureImmutableTransforms` 的分页表），让表更新只触及被改的节点。需要先确认 6 个调用点的草稿用法，再做差分测试。
2. **加载路径的重复遍历**：每份文档加载要过 3 次 JS 校验、2 次紧凑编码、1 次紧凑解码、2 次内核校验和 1 次深冻结，10.9 万节点约 5.5 s。先给各阶段打点，再逐项论证哪些可以合并。
3. **启动阶段标记**：主进程启动没有打点，先补上再评估懒加载。
4. 其余各项维持现状。

## 其它检查

本提交只改文档。收起文档改动前后各跑一次，结果相同：

| 命令 | 基线 `711ebd8c2` | 本提交 |
| --- | --- | --- |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 违规 | PASSED，0 违规 |
| `node scripts/check-ratchets.mjs --json` | 21 条违规 | 同一集合，计数无一上升 |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 44/45 | 44/45，同一项（ratchet 全通过的断言，由既有违规引起） |

## 未验证的范围

- 没有在 Electron 窗口里测任何数字；没有真实文档，夹具是合成的；没有 GPU 或帧时间测量。
- 加载路径与编辑路径的数字来自 Node V8，加载阶段表来自 Bun／JSC，两者不是同一个引擎。
- 调研结论来自只读检查，文件与行号对应 `711ebd8c2`；没有逐条重跑仓库里的每个基准。
