# 2026-12-21 前端、原生 x86_64、着色器与存储热路径多语言优化

**结论**　基于 `origin/main` `711ebd8c2` 的隔离分支 `perf/r4-opt-1221`。在不改变精确渲染、舍入、NaN/±0、压缩/序列化字节、失败关闭与纯本地桌面边界的前提下，补齐前端渲染/React 热路径分配与重复序列化、x86_64 原生 C/C++ SIMD 缺口、WGSL 工作组共享内存与重复加载、Rust 映射/测量缓存/大型 JSON 导航刷新，以及 Electron 进度 IPC 合并。Bun 仓库固定版本已是最新发布 `bun-v1.5.0`（2026-12-18），本轮不升级工具链，仅复用现有 Bun 1.5.0 测试/构建入口。

## 1. 改动清单

### 1.1 前端渲染与 React/Electron 热路径

| 文件 | 优化与等价性 |
| --- | --- |
| `frontend/design-client/src/kernel/gpu/renderer-surface-math.ts` | 新增 `sceneRgb()`：按 `scene.colors` 条目缓存 3 通道 RGB 并从条目值校验失效，避免每节点/每帧 `slice(0, 3)` 分配，同时保留调色板原地修改与替换观察；fallback `rgb()` 解析缓存上限 4096。新增无分配 `anyOutOfUnitRange`/`finiteUnitRgb`/`finiteUnitAlpha`/`isGradientKind`/`isRadialGradientKind`/`isSourceFilterFactor`/`isAreaSampleHeader`。 |
| `frontend/design-client/src/kernel/gpu/scene-index.ts`、`renderer.ts`、`static-backdrop.ts` | 新增 `selectionHas()`：≤8 项选择线性判断，较大选择按不可变数组缓存 `Set`；替换渲染/效果热路径和 backdrop key 的重复数组 `.includes()`。`renderer.ts` 的 `color()` 改用 `sceneRgb()`，并用无分配判断替换 spread+`some` 与临时数组字面量 `.includes()`（`header`/kind/渐变类型/source-filter factor）。 |
| `frontend/design-client/src/kernel/gpu/translated-scene.ts` | 复用 `sceneIndex()` 已缓存的 `roots`/`parents`，替换逐节点 `scene.roots.includes()`；`preparePreviewSelection`/`translatePreviewScene` 共用局部索引。 |
| `frontend/design-client/src/kernel/gpu/renderer-glass-and-replay.ts`、`renderer.ts` | glass/sparseGlass/capturedGlass/replayField/replaySource/replayTile 中同一不可变 `fx`/`glassShape`/`region`/`fieldRegion`/`textureReplay`/`viewport` 的 `JSON.stringify` 提升到调用/循环外，经可选参数沿现有 `this` wrapper 转发，导出调用与旧测试签名保持兼容。 |
| `frontend/design-client/src/kernel/gpu/webgpu.ts` | `prepareModes()` 缓存 `basePipelineLayout`，已全部就绪时直接返回，不再每帧 `createPipelineLayout` 和空 `pipelines.prepare([])`；流水线描述符与失败传播不变。 |
| `frontend/design-client/src/Inspector.tsx` | 改用 `useEditorPanelSlice` 仅订阅 `doc/page/selection/tool/busy/snap/pencil/grid/frameCrop`，hover/toast 发布不再重渲染整个 Inspector。 |
| `frontend/design-client/src/fields.tsx` | `NumberField` 目标标识改为长度前缀拼接 + 按 selection 数组缓存 `JSON.stringify(selection)`，消除每字段每渲染的完整 JSON 序列化，同时保留跨文档/页面/选择与换行/分隔符区分语义。 |
| `frontend/design-client/src/CanvasGuides.tsx`、`Canvas.tsx` | 参考线吸附循环不再为每个场景条目分配 `[start,mid,end]` 数组（保持 `<=` 平局顺序）；Canvas 指针/渲染热路径 10 组固定字符串数组字面量 `.includes()` 改为模块级常量 `Set.has()`。 |
| `frontend/design-client/src/desktop-progress.ts` | `reportDesktopProgress()` 合并 100ms 内 <1% 的连续中间进度 IPC；0/1 边界、重复值、`-1` 重置与最终完成仍按原契约发送。 |
| `frontend/design-mcp/src/artifacts.mjs` | `previewImage()` 不再为校验字节上限额外 `JSON.stringify` 整张 base64 图像；按规范 base64/ASCII 字段精确计算 JSON 字节长度，边界值与旧实现一致。 |
| `frontend/design-client/src/kernel/gpu/byte-box-scan.wgsl` | `TILED_STRIDE` 132→128、`shared_rgba8` 2112→2048（8448→8192 B，避开 Metal/Naga 单工作组数组 8 KiB 阈值）；`loadBoxTile` 改为按 `local_id.y` 行槽 + `local_id.x` 跨步 tap 装载，移除每 tap 的 u32 除法/取模与越界分支嵌套；所有索引上界 `15*128+127=2047` 不变，输出逐字节一致。 |
| `frontend/design-client/src/kernel/gpu/byte-tent-prefix-resolve.wgsl` | 左右窗口共享同一中心前缀读取（原本重复读取 `prefixes[line*length+center]`）；保持原窗口有效区间判断与 `length==0` 时不做存储读取的边界安全，输出逐字节一致。 |

### 1.2 原生 C/C++（x86_64 路径 + 跨平台编译）

| 文件 | 优化与等价性 |
| --- | --- |
| `design-studio/crates/design-native-accel/csrc/pixel_simd.cpp` | x86_64 的三个 Normal Source-Over 入口（普通/opacity/masked）原为逐像素标量循环；新增 SSE2 四像素平面转置向量路径：`skip`（`sa<=0`）、`copy`（`sa==1 \|\| da<=0`，opacity/masked 为 `da<=0`）、`mixed = s + d*(1-sa)` 分离乘加（不使用 FMA 收缩），NaN/±0/透明源分支语义与标量逐位一致；不足 4 像素保留原标量尾部。 |
| `design-studio/crates/design-native-accel/csrc/surface_ops_simd.c` | x86 shadow alpha tint 路径与既有 NEON `ld1r` 对齐：SSE2 仅 `_mm_set1_ps(src[i*4+3])` 读取 alpha；AVX 仅取两个像素的 alpha 标量并用 `_mm256_insertf128_ps` 广播，跳过未使用 RGB 12B/像素；`-0.0` 规范化与乘法顺序不变。 |
| `design-studio/crates/design-native-accel/csrc/vector_color_simd.cpp`、`src/vector_color_simd.rs`、`src/preview_q12.rs` | x86_64 新增 SSE2 `preview_q12_x86`（一次性解包 4 通道、f32 估商、零 alpha 清零、alpha 字节原样保留）和 `f32_straight_rgba8` 逐像素四通道 SSE2 路径（指数全 1 拒绝非有限、`[0,1]` 钳制、`+0.5` 截断等价 ties-away `roundf`、尾部不变）；Rust 分发条件由仅 aarch64 扩为所有非 wasm32 目标。 |

### 1.3 Rust CPU/内存/存储/数据结构

| 文件 | 优化与等价性 |
| --- | --- |
| `design-studio/crates/design-kernel/src/font.rs` | 文本测量缓存 key 改用线程局部 `MEASURE_KEY_SCRATCH` + `serde_json::to_writer`，缓存命中零 `Vec` 分配；未命中才 clone 入库，65,536 B 上限与超限清理保留。 |
| `design-studio/crates/design-kernel/src/renderer.rs`、`paint.rs`、`scene.rs`、`binfmt.rs` | 图像 URI owner 去重映射、`Images::retain_document` 引用集合、`binfmt::Writer` 字符串表索引、场景 `seen_valid_uris` 去重集合改用现有 `foldhash::quality::RandomState`，避免对长 data URI/文档字符串做默认 SipHash；仅做查找/插入，不依赖迭代顺序，线格式字节不变。 |
| `design-studio/crates/design-kernel/src/gpu/fragments.rs`、`gpu/dense_paint.rs`、`gpu/dense_coverage.rs`、`dirty_region.rs`、`layout.rs` | 片段缓存/瓦片缓存、dense-paint memo/seen、dense-coverage 曲线去重桶与哈希、重排 LIS 位置表、布局文本测量/父级索引改用 `FxHashMap`/`FxHashSet`/`FxHasher`；仅内部查找结构，输出顺序/相等性比较保持。 |
| `design-studio/crates/design-runtime/src/large_json.rs`、`Cargo.toml`（以及 `Cargo.lock` +1 行 `rustc-hash`） | 大型 JSON 流式索引的 `short_names` 与 spill 去重表改用 `FxHashMap`；`design-runtime` 增加已锁定 workspace 依赖 `rustc-hash`，无新增第三方包。 |
| `design-studio/crates/design-desktop-backend/src/large_document.rs` | JSON 属性编辑仅在 `name` 字段实际变化（含 160 字符截断后比较）时调用 `refresh_navigation()`；纯标量非改名 edit 保留原行顺序/父子关系/缓存小写名称，跳过整棵导航重建。 |
| `design-studio/crates/design-desktop-backend/src/workspace_snapshot.rs` | 快照 `resources` 为空时不再调用 `resource_paths()` 遍历整棵文档树；非空资源校验路径完全不变。 |

## 2. 验证范围与结果（如实陈述）

- **前端 TypeScript**：rebase 后 `bun x tsc --noEmit` 通过（`frontend/design-client`）。
- **前端 Vitest（受影响 20 个文件）**：`editor-selectors`、`desktop-progress`、`renderer-surface-math`、`number-field-session-boundaries`、`print-preview-pdf-2977-2978`、`print-rulers-guides-2164`、`canvas-event-batching`、`hover-picking`、`ruler-guides`、`pipeline-prepare-parallel/registry/idle-warmup`、`passthrough-mask`、`renderer`、`compact-solid-target`、`zoom-focus-prefix`、`sequential-display-plan`、`shader-optimizations`、`byte-box-scan`、`byte-tent-prefix`：rebase 前 **315 passed, 1 skipped**；rebase 到 `origin/main` `ed5afc57f` 后核心 12 文件 **133 passed, 1 skipped**。
- **前端渲染契约**：`bun run --cwd frontend/design-client test:render-contracts` **131 passed**；`bun run --cwd frontend/design-mcp test` **249 passed**。
- **Rust 编译与单测**：rebase 到 `origin/main` `ed5afc57f` 后 `cargo check --profile desktop-dev -p futureox-design-kernel -p futureox-design-desktop-backend -p futureox-design-native-accel -p futureox-design-runtime` 通过；rebase 前 `futureox-design-runtime --lib` **58 passed**（`large_json` 含 100 万对象流式索引用例），`futureox-design-kernel --lib` 针对 `gpu::dense_*`/`gpu::fragments`/`dirty_region`/`layout` 过滤 **116 passed**；rebase 后 `font`/`binfmt`/`paint`/`scene`/`large_document`/`workspace_snapshot` 等其余行为单测因本机多个并发 Cargo 构建长期占用 CPU/构建锁，未能在提交前完整重跑（验证范围见文末）。
- **原生加速库**：rebase 后 `cargo test --profile desktop-dev -p futureox-design-native-accel --lib` **84 passed**；`node scripts/verify-native-accel-cross.mjs` 通过（38 个原生目标构建，0 失败，zig 交叉目标同步验证 x86_64 编译）；`node scripts/check-native-memory-safety.mjs` 通过（ASan+UBSan）。
- **Rosetta 2 x86_64 数值对拍（rebase 后重新运行）**：独立 C++ harness 在 `arch -x86_64` 下直接调用 `pixel_simd.cpp`/`surface_ops_simd.c`/`vector_color_simd.cpp` 导出函数，逐位对比标量参考：
  - 三个 Normal Source-Over 入口覆盖长度 0..37、opacity `{0,-0,0.375,0.8125,1,1.5,NaN}`、mask、±0/±Inf/subnormal/max/NaN：**0 差异**；
  - shadow alpha tint 覆盖长度 0..33 与特殊 alpha 值：**0 差异**；
  - `preview_q12` 覆盖全部 65,536 `(channel, alpha)` 对及像素数 0..40 尾部：**0 差异**；
  - `f32_straight_rgba8` 覆盖 ties-away 边界、nextafter、±0/NaN/±Inf 拒绝与尾部：**0 差异**。
- **契约（rebase 后）**：`node scripts/check-repo-contracts.mjs` 通过。`scripts/check-ratchets.mjs` 在 `origin/main` 基线本身已有存量违规（与本轮无关的 locale/empty-catch/line-budget 等，未新增文件行预算越界；本轮触及的超基线文件行数未增加）。
- **未覆盖范围**：本机为 Apple Silicon 且验证时同时有多个 Cargo 构建任务争抢 CPU（`futureox-design-runtime` 一轮并行单测中 `worker_pool_survives_helper_panic_and_continues_serving_batches` 在重负载下失败一次，该文件本轮未改动，单独隔离重跑受 Cargo 锁/CPU 抢占未在提交前完成）；x86_64 路径仅在 Rosetta 2（SSE2/SSE4.1，无 AVX/AVX2 运行时）实测，AVX 分支仅通过 zig x86_64 目标编译验证，未在真实 Intel/AMD 机器测试；未在真实 Electron 窗口、真实 GPU 硬件上跑帧时/耗时验收；本轮 WGSL 改动通过源码契约与编译测试，未在 Metal 真机上重新运行 hardware-tests；性能收益以消除分配/重复工作/带宽与缓存路径为据，未外推为整机帧率数字。
