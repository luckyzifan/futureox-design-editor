# Futureox Design 多语言架构与性能评估

2026-12-11 · 本地源码基线 `306aebb02` · macOS 26.3，Apple M2 Pro，12 核，16 GiB

**建议保留 Rust 内核、TypeScript 交互层和 Electron 宿主。优先减少整份数据的复制，把大响应的解析移出主线程，随后再决定哪些计算值得换库。** 现有架构已经包含可复用的增量更新、SIMD 和后台线程。本次发现的主要问题集中在这些能力没有覆盖的路径。

## 建议的实施顺序

| 顺序 | 改动 | 依据 | 验收重点 |
| --- | --- | --- | --- |
| 先修正确性 | 对齐准备请求的换行计数，补齐 WASM 构建输入 | 68 MiB 边界与两个缓存缺项均可复现 | 前后各 1 字节、缓存失效及原样重用都要测 |
| 第一项运行时改动 | 让分块响应按重组后的大小选择解码线程 | 空队列下 64 MiB 加 1 字节，最后一帧在调用线程同步解析 | 主线程长任务、响应顺序、峰值内存、失败后状态 |
| 第二项运行时改动 | 复用 Rust 分块接收器和已有 C SIMD 校验 | 两处独立校验代码相同，准备进程另有临时分配 | 非法输入同样拒绝，整包吞吐和分配量改善 |
| 画布专项 | 减少拖动中完整节点表的创建，测量稀疏几何上传 | 2 万节点单点变换的快照构造约 15.9 ms，补丁计算约 0.014 ms | 真实窗口手势、松手收敛、撤销与像素一致性 |
| 构建与维护 | 在有 Go 的开发机选用 fastscan，建立跨语言契约检查 | 本机 2,250 个构建输入摘要一致，扫描阶段耗时降低约 76% | 相同文件集、相同摘要，保留构建前后两次校验 |

时间来自本机合成实验或构建扫描。采样期间机器负载较高，测量值只用于确定下一步验证顺序。下面把代码事实、局部测量与建议分开说明。

## 1. 现有职责和依赖

| 边界 | 当前职责 | 建议 |
| --- | --- | --- |
| TypeScript、React、Immer | 编辑器交互、不可变快照、局部编辑证明、Worker 调度、WebGPU/WebGL 资源管理 | 保持手势反馈靠近渲染线程。可持久化的变更仍由共享事务确认。 |
| Rust、WASM | 文档、历史、布局、几何、精确渲染和格式。Web 侧通过 wasm-bindgen 使用 | 继续共享文档语义。针对调用次数和传输字节优化 JS 与 WASM 的边界。 |
| Electron、Node、Rust 后端 | 受信任的内存与 GPU 预算、文件权限、调度、SQLite、恢复 | 保留进程隔离。以每次操作的排队、编解码和复制量决定优化方向。 |
| 原生 Rust、C、Swift | 原生准备、wgpu、CPU 光栅，C11 NEON/SSE2 字节扫描，macOS CoreText 和 Swift 辅助程序 | C 只承接小型、可独立对照的操作。继续分别审查 CoreText、FreeType、系统压缩的 FFI。 |
| WGSL、GLSL | 屏幕合成、覆盖和采样 | 对照同一软件参考及像素样本。按显示、读回、导出分别统计。 |
| Go、Python、Bun | 可选构建输入扫描、WASM 构建与夹具、开发工具和测试 | Go 继续用于构建。新增运行时语言需要拿出端到端收益和跨平台打包证据。 |

[Cargo 工作区](../../design-studio/Cargo.toml)现有 **12 个成员**。基础层为 foundation、native-accel，geometry、noise、runtime 在其上，color 与新拆出的 raster 都依赖 foundation 和 geometry。kernel 组合这些模块，原生目标还接入 splash-glyph。GPU 和桌面后端依赖 kernel，agent 没有依赖工作区中的编辑内核。应通过共享操作接口访问设计数据，[MCP](../../frontend/design-mcp/src/server.mjs)继续只负责协议和权限校验。

[画布客户端](../../frontend/design-client/src/kernel/client.ts#L702)启动渲染 Worker。桌面存在准备桥时连接 [Node Worker 与 design-prepare](../../frontend/design-desktop/src/preparation-worker.mjs)，浏览器使用 WASM 准备线程。合格的画布编译和补丁已有直连端口。[原生 design-render 探针](../../frontend/design-client/src/kernel/native-render-session.ts)独立存在，FRB1 或槽文件传输的实验收益不能套到常规画布。导出、截图、HDR、读回和软件参考继续使用各自的精确路径。

## 2. 大文档打开和保存

### 64 MiB 以上的回复可能回到主线程

[后端输出](../../design-studio/crates/design-desktop-backend/src/runtime.rs#L99)在序列化响应超过 64 MiB 时分块。界限针对**整个 RPC 响应**，磁盘文件的大小不足以判断是否触发。[Sidecar.enqueueLine](../../frontend/design-desktop/src/sidecar.mjs#L137)通常将至少 32 KiB 的回复交给 SQLite Worker，但排除了 `desktopChunk`。没有待处理的异步解码时，最后一块在 [同步路径](../../frontend/design-desktop/src/sidecar.mjs#L153)完成拼接、转字符串和 JSON.parse。随后 [publishedDocumentJson](../../frontend/design-desktop/src/document-json.mjs) 可能再次序列化对象。已有异步任务时路径会不同。

| 合成响应大小 | 帧数 | 传输字节数¹ | 返回前的行为 | 最后一帧调用耗时中位数 | 后续发布字符串中位数 |
| --- | ---: | ---: | --- | ---: | ---: |
| 64 MiB | 1 | 67,108,865 | 派发到 Worker | 0.015 ms | 0.014 ms |
| 64 MiB + 1 B | 65 | 89,484,429 | 同步完成整包解析 | 76.933 ms | 56.430 ms |

¹ 用仓库 JS 发送器生成有效 JSON 信封，固定分块标记，含换行。空队列，真实 Sidecar 解码函数和 SQLite Worker，替身子进程，校验发布内容 SHA-256。每组预热 2 次后取 6 次中位数。计时不含上游传输、先前分块或异步等待，第一行的 0.015 ms 仅是派发时间。**不能据此计算整次打开的加速比。**

**先改调度，再考虑换协议。** 在同一有序队列中对已完成的响应按总字节数选解码线程，保持同一请求的排队与执行回执先后关系。第二步再试把整段接收、校验、拼接移入 Worker，限制同时在途的字节数，支持背压和取消。仅在所有权独占、视图覆盖正确范围时传递 ArrayBuffer，保留池内子视图的隔离。[Node Worker 传输规则](https://nodejs.org/api/worker_threads.html#portpostmessagevalue-transferlist)和[现有转移逻辑](../../frontend/design-desktop/src/workspace-sqlite-worker-host.mjs#L73)可作为实现依据。

测试覆盖 32 KiB 和 64 MiB 两侧、尾块只有 1 字节、队列空闲与繁忙、帧截断、乱序、超限、取消和 Worker 失败。要求工作副本内容相同，写入超时不自动重试，旧请求不得覆盖新状态。记录主线程最长连续执行、整次打开 P95、峰值 RSS 和取消完成时间。

### 68 MiB 准备请求存在 1 字节边界差异

[准备线程](../../frontend/design-desktop/src/preparation-worker.mjs#L32)传入 68 MiB 上限。[documentWrites](../../frontend/design-desktop/src/document-transport.mjs#L83)按正文长度判断，等于上限时单独追加换行。[Rust 读取器](../../design-studio/crates/design-kernel/src/bin/design-prepare.rs#L145)把换行也算进上限。

| 请求 JSON 字节数 | 实测发送帧数 | 最长一帧含换行 | 按读取器条件判定 |
| ---: | ---: | ---: | --- |
| 71,303,167 | 1 | 71,303,168 | 通过长度检查 |
| 71,303,168 | 1 | 71,303,169 | 超限 |
| 71,303,169 | 69 | 1,398,189 | 通过长度检查 |

这里只跑了 JS 计数与发送器，Rust 侧按源码判定，没有调用子进程加载文档。建议把准备通道的单帧正文上限设为现有行上限减 1，恰好到界时提前分块。后端的 64 MiB 读取器已单独消费换行，不要统一改小所有通道。增加包含 Unicode、引号与转义的跨语言边界测试。

### 复用 C SIMD 和借用式解码

[后端接收器](../../design-studio/crates/design-desktop-backend/src/document_transport.rs#L72)与[准备进程接收器](../../design-studio/crates/design-kernel/src/bin/transport/mod.rs#L55)的 Base64 长度校验代码逐字相同。前者已经使用借用字段和 `decode_slice`，后者仍分配 String 和临时 Vec 后追加到目标。现有 [C SIMD 封装](../../design-studio/crates/design-native-accel/src/lib.rs#L77)没有接入这两个调用点。JSON 的普通 ASCII 扫描已接入 [large_json](../../design-studio/crates/design-runtime/src/large_json.rs#L169)。

| Base64 编码后的长度 | 现有 Rust 查表 | 现有 native-accel | 范围 |
| --- | ---: | ---: | --- |
| 64 B | 61.14 ns | 13.59 ns | 只检查长度和编码合法性 |
| 1,398,104 B，对应 1 MiB 原始数据 | 1.598 ms | 0.220 ms | 同上，约 7.3 倍 |

独立 release 基准，ABBA 预热一组后每项取 12 个批次的中位数，41,472 组字节、位置和尾位差分一致。没有测解码、JSON、I/O 或完整导入。建议在 design-runtime 的原生模块共享接收器，保留各通道自己的行长上限和取消语义。只为已到达且已获准的块扩容，继续验证规范填充、序号、偏移、总量和截断。严格拒绝异常输入。先对照单独换校验函数，再对照共享接收器，分开看收益。

## 3. 拖动、GPU 与 CPU 并行

### 单节点移动仍可能复制整个节点表

[engine.ts](../../frontend/design-client/src/engine.ts#L453) 的一条姿态发布路径会进入 [producePoseDocument](../../frontend/design-client/src/pose-document.ts#L46)。即使只更新一个矩形，[captureImmutableTransforms](../../frontend/design-client/src/immutable-document.ts#L78) 也会展开并冻结整个节点表，未修改节点对象仍然共享。随后 [documentPatch](../../frontend/design-client/src/document-patch.ts#L276) 已能利用生产者记录的变更集合，避免重新遍历所有节点。

| 已验证的单页矩形数 | 单点变换生成快照 | 随后计算补丁 | 单独浅拷贝并冻结节点表 |
| ---: | ---: | ---: | ---: |
| 300 | 0.125 ms | 0.008 ms | 0.101 ms |
| 3,000 | 0.723 ms | 0.003 ms | 0.706 ms |
| 20,000 | 15.889 ms | 0.014 ms | 14.248 ms |
| 40,000 | 66.204 ms | 0.014 ms | 76.981 ms |

每个规模对同一不可变基线执行 40 次独立变换，去掉前 8 次，取余下 32 次的中位数。最后一列是独立对照，不能与前两列相加或相减。这条路径的成本随总节点数上升。真实拖动还可能使用[驻留交互](../../frontend/design-client/src/kernel/client.ts#L620)，不能将表中的时间当成每帧开销。

建议先统计一次手势中实际发布完整快照的次数。只对已有有效准备回执、拓扑未变且仅有变换的预览，复用已有矩阵传输，悬停、选框和命中测试读取同一份临时变换。松手时只生成一次正式快照，提交 Rust 历史事务。取消时丢弃临时状态。蒙版、自动布局、布尔依赖或回执失效继续走现有完整路径。若完整发布本来只发生一次，重点应转向松手收敛和提交成本。

使用[现有拖拽门禁](../../docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md)做实窗对照，3,000 节点 single 在 60 Hz 档检查 rAF P95 ≤ 16.7 ms、超过 25 ms 的间隔为零，松手收敛对 3,000 和 20,000 节点分别为 ≤ 150 ms 和 ≤ 400 ms。还要比对选框、命中、撤销和精确帧哈希。本次没有执行这些实窗门禁。

### GPU 缓冲区的稀疏写入

[ResidentGeometry.update](../../frontend/design-client/src/kernel/gpu/resident-geometry.ts#L9) 按 32 位字精确比较首尾，只返回一个连续区间。[WebGPU 顶点路径](../../frontend/design-client/src/kernel/gpu/webgpu.ts#L2512)将这个区间交给 writeBuffer。对已有 4 MiB 镜像，内容相同返回 0 B，改一个字返回 4 B，改相邻两字返回 8 B，改首尾两字返回 **4 MiB**。本次用 CPU 数组逐字验证重放结果，没有在 GPU 上计时。程序缓存命中时的曲线上传有独立逻辑。

先利用现有 `geometryUploadBytes` 和提交次数，区分真实场景中“稀疏、相距很远”的修改和大面积连续变化。仅当这类稀疏修改频繁，才试验限定区间数的分段上传。合并短空隙，区间过多则使用当前单段算法。保留浮点位模式、扩容和设备丢失后的失效机制，写入失败必须废弃失效镜像。增加扫描或 API 调用有可能抵消字节节省。

### CPU 并行应共用宿主预算

[常驻池](../../design-studio/crates/design-runtime/src/worker_pool.rs#L17)在非 Windows 平台最多 7 个辅助线程加调用线程。原生帧的[瓦片调度](../../design-studio/crates/design-kernel/src/tiled_renderer.rs#L55)和[扫描线](../../design-studio/crates/design-color/src/scanline_parallel.rs#L57)在该平台还各有最多 4 个工作线程的路径。这些是不同上限，没有证据说明它们一定同时饱和。

由宿主分配前台预览、后台精修与导入的并行额度。先在嵌套任务中限制二次并行，再比较串行、现有常驻池、有界专用线程池。现有池要求闭包具有 `'static` 生命周期，扫描线直接借用可写分片，迁移时要防止为满足生命周期而复制整张图。如试验 [Rayon 的专用线程池](https://docs.rs/rayon/latest/rayon/struct.ThreadPool.html#method.install)，需要显式传播[取消标志](../../design-studio/crates/design-foundation/src/render_cancellation.rs)，不能依靠调用线程的局部状态。对照任务等待、取消延迟、上下文切换和像素哈希。

## 4. 性能库取舍

按锁文件和对应目标的普通依赖树核对，开发依赖、可选功能与生产调用分开看。

| 已有能力 | 实际使用与建议 |
| --- | --- |
| `im::OrdMap`、`Arc`、Immer | [Rust NodeStore](../../design-studio/crates/design-kernel/src/snapshot.rs#L18) 已有结构共享，TypeScript 也记录补丁。先减少构造完整 JS 快照的次数，避免在每个边界再建一套索引。 |
| `serde_json`、`sonic-rs` | 保留标准序列化、哈希和回执。现有 [Sonic 输入解码](../../design-studio/crates/design-kernel/src/scene_store/node_json.rs)须同时编译 `native-sonic-json` 和设置 `CORE_NATIVE_JSON_DECODER=sonic`，解析失败还会回到 serde。测首次打开、回退率、浮点位模式和无效输入。只转交且不改写的合法片段可单独评估 [借用 RawValue](https://docs.rs/serde_json/latest/serde_json/value/struct.RawValue.html#ownership)，保留重复键和资源校验。 |
| `thin-vec` | `compact-node-vectors` 默认关闭，只替换[参考线、布局网格、导出设置、文字区段](../../design-studio/crates/design-kernel/src/scene.rs#L233)四类集合。先比较 4 万节点下空集合占比、峰值 RSS 和撤销耗时。 |
| `rkyv`、`memmap2` | `mapped-source-snapshot` 加 `CORE_SOURCE_SNAPSHOT_FORMAT=mapped` 才启用候选写入。仍写原始数据，再附加目录。[读取时](../../design-studio/crates/design-kernel/src/scene_store/archive.rs#L63)只将最多 32 MiB 的索引读入匿名映射，验证哈希和结构后只读访问。分别测首次创建与再次打开，保留损坏和截断测试。 |
| `mimalloc`、Tokio、SQLx | 原生后端、design-render、三个内核命令行入口已有 mimalloc。macOS GPU 普通依赖树无 Tokio，后端和 agent 需要异步 I/O。WASM 内核未引入 mimalloc 或 FreeType。先测内存峰值和释放后的驻留，再考虑更换分配器。 |
| `wgpu`、`bytemuck`、`lz4_flex` | 原生 GPU 走 wgpu，WebGPU 由 TS 驱动。已有位级数据转换和位姿包压缩，macOS 编码还使用系统 Compression。优先减少无变化数据的传输，分开量化包压缩、解压和 GPU 上传。 |
| `zip`、`zlib-rs`、`miniz_oxide`、`ruzstd` | 已分工处理归档、PNG、数值查找表和 FIG。依赖树中 `miniz_oxide` 0.8.9 由 png 引入，0.9.1 也被直接使用。`base64` 0.23.1 由 plist 引入，直接依赖为 0.22.1。用产物大小和编译时间评估，避免强制跨版本替代。 |
| `rustybuzz`、`ttf-parser`、FreeType、CoreText、`moxcms` | 保留字形、排版和 ICC/HDR 的平台分工。优先测字形与排版计划命中率、ICC 转换器复用。变更前锁定中文、混排、可变字体、Display-P3 与 HDR 结果。 |

### 模块拆分顺序

当前 [kernel](../../design-studio/crates/design-kernel/src/lib.rs) 约 17.36 万行，[design-client](../../frontend/design-client/src) 约 21.80 万行。按 src 下 Rust、JS 与 TS 文件的物理行数估算，排除生成目录和常规独立测试文件，包含内联测试、注释和空行。行数用于定位维护面，不代表运行时间。

1. **先统一传输规则。** 将重复的 Rust 分块组装放入 runtime 的原生模块。JS 与 Rust 共享一组固定边界样例，分别测试解码结果、错误分类、取消和原子性。以现有准备方法表为基础，逐步将协议常量和生成规则移到中立位置。
2. **再处理格式边界。** [interop.rs](../../design-studio/crates/design-kernel/src/interop.rs#L73) 约 1.62 万行。先在 crate 内拆出带预算的 ZIP 预检和解压，复用原有拒绝策略，再迁移 FIG、Sketch 的调用。原生 [parse_fig_archive](../../design-studio/crates/design-kernel/src/fig.rs#L784) 对图像逐个 clone，可优先试验解析完成后移动已有 Vec。客户端的 [FIG 导入](../../frontend/design-client/src/import-worker.ts#L158) 另有 TS 实现，原生路径优化不会自动惠及它。维护相同夹具的字段、预警、文字和像素差分。
3. **限制渲染模块的改动范围。** [gpu/renderer.ts](../../frontend/design-client/src/kernel/gpu/renderer.ts#L428) 约 1.10 万行。将可纯函数测试的区间生成、缓存资格判定和资源回收分开。GPU 设备和预算由原拥有者管理。每次只改一个机制，实验开关默认关闭，保留关闭时的对照。

## 5. 构建和测试架构

### 可复现的 WASM 缓存缺项

[build-web.py](../../design-studio/scripts/build-web.py#L29) 手列输入。临时目录中只改变下列单个文件，调用真实的 `kernel_input_fingerprint`，得到以下结果。

| 单独变化的文件 | 指纹变化 | 原因 |
| --- | --- | --- |
| [准备方法表](../../frontend/design-desktop/src/preparation-methods-v1.ts) | 否 | [Rust build.rs](../../design-studio/crates/design-kernel/build.rs#L30) 读取并生成方法表，复用判断发生在 Cargo 前 |
| [FIG 备用缩略图](../../frontend/design-desktop/assets/branding/futureox-desgin-32.png) | 否 | [FIG 导出](../../design-studio/crates/design-kernel/src/fig/export.rs#L4652) 通过 include_bytes! 内嵌 |
| kernel 的 lib.rs、raster 的 raster.rs | 各自均改变 | 已被源码目录覆盖，作为正对照 |

现象证明复用键不完整，没有直接证明某个已发布包携带了旧代码。将两项加入输入清单，再增加真实指纹测试，覆盖本地复用和跨工作树缓存。长期从 Cargo 元数据提取 crate 目录，另外明确列出跨目录资源、生成器、特性和编译选项。[桌面清单](../../frontend/design-desktop/scripts/build-inputs.mjs)已遍历桌面 src 和 assets，不能据此认定内层 WASM 缓存也有效。

### Go 构建扫描与 Rust 测试组织

同一工作树、同一 `buildInputs` 入口、2,250 个输入，共 144,721,826 字节。Node 中位数 **969.6 ms**，Go 中位数 **233.5 ms**。ABBA 顺序预热一组后各测 10 次，每次检查逐文件摘要相同。包含目录枚举和 Go 子进程启动，不含 Go 编译、Cargo、Vite 或打包。建议开发机按需开启 `FUTUREOX_FASTSCAN=1`，没有 Go 的环境继续使用 Node。保留构建结束时的二次校验，防止构建期间源码发生变化。

当前 kernel 已设置 `autotests = false`。Cargo 元数据列出 40 个集成测试目标，11 个 suite 由路径引用 189 份模块，顶层 229 个 rs 文件未发现遗漏或重复路由。这个检查只覆盖文件与目标关系。建议将该检查加入仓库契约，新增测试文件时同时校验 suite 注册，更新仍描述 11 个 crate 的开发指引。

## 6. 如何复测

基线为本地 main 在评估期间更新到的 `306aebb022c0cd77d67704c163cef5ceb2fc6c18`。报告与脚本单独保存在 `codex/architecture-performance-20261211`。实验工具为 Node 26.0.0、Bun 1.4.0、Go 1.26.3、Python 3.14.4、Rust 1.99.1。各组计时顺序执行，期间系统仍有其他工作，1 分钟负载均值约 30–34。不同机器应以相同环境下的成对结果为准。

以下命令在仓库根目录运行。需要已安装的客户端依赖及本地 Cargo 依赖缓存。脚本只生成合成输入，不读取个人设计稿。若使用交付副本，设置 `PROBES=.local/architecture-probes-20261211`。如果当前代码已经变化，请切回评估分支再对照数值。

```sh
PROBES=${PROBES:-tools/architecture-probes}
mkdir -p .local/audit
node "$PROBES/bench.mjs" pose
node "$PROBES/bench.mjs" transport
node "$PROBES/bench.mjs" framing
node "$PROBES/bench.mjs" geometry
(cd tools/fastscan && go build -o ../../.local/audit/fastscan .)
FUTUREOX_FASTSCAN_BIN="$PWD/.local/audit/fastscan" node "$PROBES/bench.mjs" build
CARGO_TARGET_DIR="$PWD/.local/audit/target" python3 "$PROBES/scanners.py"
python3 "$PROBES/inputs.py"
```

[Node 实验](bench.mjs)调用实际 TS/JS 函数。[SIMD 实验](scanners.py)先检查两处待比较实现一致，从源码抽取查表函数，链接 release 模式的 native-accel 库。[构建输入实验](inputs.py)在临时目录改动样本副本，检查真实指纹函数和 Cargo 测试路由。

### 本轮验证范围

| 检查 | 结果 |
| --- | ---: |
| `node scripts/check-repo-contracts.mjs` | 0 处违规 |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 25 通过 |
| `bun run --cwd frontend/design-client test:render-contracts` | 108 通过 |
| `bun run --cwd frontend/design-mcp test` | 210 通过 |
| `node --test --test-concurrency=2 frontend/design-desktop/test/transport-and-capacity-fastpath.test.mjs frontend/design-desktop/test/sidecar.test.mjs scripts/fastscan.test.mjs` | 26 通过 |
| `python3 -m unittest discover -s design-studio/scripts -p test_build_web.py` | 10 通过 |
| `cargo test --offline --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel -p futureox-design-raster --lib` | 3 + 14 通过 |

共 396 项测试通过。Rust 使用独立目标目录、默认特性、两个构建任务和两个测试线程，复用该目录中先前构建的 native-accel，新编译 raster 及所需依赖。用 `cargo metadata --no-deps` 和 `cargo tree -e normal` 核对依赖，覆盖 macOS arm64 原生后端、GPU 及 wasm32-unknown-unknown 内核的默认特性图。

桌面产物未通过当前源码的新鲜度检查，复制到隔离工作树的 WASM 构建戳也与当前 desktop-dev 输入不符。这两项仅说明当时的产物不可用作本次验收，未将其归因于某个缓存缺项。本次没有重建或运行完整桌面及 WASM，没有执行全量 Rust 集成测试、真实 Electron GPU、Windows、Linux、导出像素验收或远程 CI。所有建议仍需按所属路径单独验证，未改变产品代码、依赖版本、渲染开关或主分支。
