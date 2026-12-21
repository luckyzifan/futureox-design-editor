# 2026-12-22 深层热路径优化：原生扫描/差分、字体/阴影/栅格与 GPU 前端缓存

**结论**　基于 `origin/main` `8ffc0fb88` 的隔离分支 `perf/r5-deep-1222`，并已 rebase 到 `origin/main` `2161cb784`（自动合并 `font.rs`/`renderer.rs`，仅解决 `docs/verification/README.md` 列表冲突）。本轮避开所有在途 PR（含 #4829 及其余 perf PR）涉及的文件与改动，聚焦尚未覆盖的热点：几何/滤镜判定与图像采样参数分配、冻结渐变 ramp 的重复 JSON/WASM 调用、Node UTF-8 保存的重复全量校验、C11/C++17 SIMD 扫描与差分定位、字体源名解析、GPU compositor 哈希/克隆、栅格工作区与源位图采样。不改变精确渲染、舍入、序列化字节、失败关闭与纯本地桌面边界。Bun 仍为最新 `1.5.0`，无需升级。

## 1. 改动清单

### 1.1 前端与桌面宿主

| 文件 | 优化与等价性 |
| --- | --- |
| `frontend/design-client/src/kernel/gpu/effect-region.ts` | 新增零分配 `exactLatticeRect()`：按自有可枚举键遍历（与原 `Object.values(r).every` 等价，保留额外自有属性检查），`exactBlendLattice()` 改为索引循环；约 90 处热调用不再为每个 Rect 创建 `Object.values` 数组和闭包。 |
| `frontend/design-client/src/kernel/gpu/horizontal-filter-cache.ts` | `fullSampleCoverage`/`fullAnalyticCoverage` 去掉 `[rect,region]`、`[first,count]` 临时数组与 `.every`，改用 `exactLatticeRect`、直接安全整数检查与单游标记录地址（保持每条记录的 `span` 下界、10 个零余项、越界与覆盖检查逐项不变）；缓存 `get()` 同样避免数组分配。 |
| `frontend/design-client/src/kernel/gpu/renderer-progressive-blur.ts` | 冻结对象才缓存的 `cachedJson`（`fx.gradientBlur`/ramp）与 `guardedWindowJsonFor`（冻结输入 rect 的 guarded window JSON）；非冻结测试夹具回退逐次 `JSON.stringify`，不产生陈旧缓存；`preservesSharp` 的 4 元数组 `.every` 改为直接 `Number.isInteger` 检查。 |
| `frontend/design-client/src/kernel/gpu/renderer-spatial-filters.ts` | 冻结 `sketchLayerGaussian` plan 的 JSON 缓存与按 `(plan, 精确 rect 四值)` 校验的 `sketch_gaussian_regions` 布局缓存；plan/rect 可变时走原路径；阶段序列提取为模块常量 `STAGES`。 |
| `frontend/design-client/src/kernel/gpu/renderer-image-atlas.ts` | `sourceBitmapGrid` 与 `sourceImagePaint` 中同一 rect 的 `JSON.stringify(b)`、矩阵/尺寸 `Float64Array`、dims `Uint32Array`、origin `Int32Array` 提升到单次调用内复用，避免轴/网格两次 WASM 调用前重复分配与序列化。 |
| `frontend/design-client/src/kernel/gpu/renderer-isolated-and-sequential.ts` | `sequentialViewport` 候选节点循环只做一次 `intersect(n.rect, output)`（原 filter 内连续两次），保持候选集合与原插入顺序。 |
| `frontend/design-desktop/src/workspace-sqlite-worker.mjs` | `assertValidJsonObjectBytes()` 增加内部 `utf8Verified` 标志；仅对由 Node `frame.write(..., 'utf8')` 生成的 `documentJson` 保存帧跳过重复的全缓冲区 `isUtf8` 扫描，仍保留 BOM 拒绝与完整 SWAR 结构校验；解压/跨进程响应路径继续完整 UTF-8 校验。 |

### 1.2 原生 C11 / C++17（热路径精确 SIMD）

| 文件 | 优化与等价性 |
| --- | --- |
| `design-studio/crates/design-native-accel/csrc/simd_scan.c` | `futureox_simd_json_plain_ascii_prefix` / `futureox_simd_json_whitespace_prefix` 在首个含坏字节的向量块上用 `movemask + ctz`（AVX2/SSE2）或 NEON 64-bit lane `ctz` 直接返回精确前缀长度，取代发现坏块后最多 31/63 字节的标量回扫；尾部和全部字节类别语义不变。 |
| `design-studio/crates/design-native-accel/csrc/gpu_buffer_simd.cpp` | AVX2 首个/最后一个不匹配字节定位与 SSE2 首个不匹配定位改用 `~eq` 的 `ctz32/clz32`（使用 `~` 覆盖 32/16 位掩码并处理第二半块偏移），移除命中块内 16/32/64 次标量比较；原有对齐、长度和尾部逻辑不变。 |

### 1.3 Rust：字体、渲染索引、栅格、合成器与数据结构

| 文件 | 优化与等价性 |
| --- | --- |
| `design-studio/crates/design-kernel/src/font.rs`、`font/host_font_catalog.rs` | `local_source_style`/`host_outline_token`/`uses_fallback_font_metrics` 借用在 `source_names` 命中项，未命中才从 bindings 构造临时源；`local_source_style` 改为 `Option<TextStyle>` 懒克隆，未改变样式时不克隆；`versioned_source_font_alias_keys` 先无分配扫描 token 判断是否存在数字版本段/regular 后缀，普通字体名直接返回空别名，结果与原实现一致。 |
| `design-studio/crates/design-kernel/src/render_index.rs`、`renderer.rs` | `page_of_root`、`page_roots` 改用已用于 `Parents.ordinals` 的 `foldhash::quality::RandomState`，只做查询/插入；同步 `integer_page_root_device_shift` 参数类型。 |
| `design-studio/crates/design-kernel/src/effects.rs` | 渐变模糊的盒核缓存值改为 `Arc<Vec<f64>>`，`current` 只在离散半径变化时 `Arc::clone`；逐像素不再复制 O(kernel_len) 权重。 |
| `design-studio/crates/design-kernel/src/curve_boolean_cache.rs` | 布尔几何 LRU 的 `Arc<[u64]>` 长键索引改用 `foldhash::HashMap`（仅查找/插入/删除，不迭代），避免长操作数键的 SipHash。 |
| `design-studio/crates/design-raster/src/raster_scan.rs`、`area_program.rs` | `RasterWorkspace::with_thread_local` 提升为 crate 可见，`AreaProgram::compile_crop`/`compile_samples`/`compile` 复用线程本地有界（2 MiB）工作区，避免每次程序编译分配/扩容 edges/buckets/links/active；保留 `*_with` 调用方自带工作区入口。 |
| `design-studio/crates/design-model/src/source_bitmap_pixels.rs` | 未管理原始位图采样按 `(alpha, channel)` 预计算一次 256×256 精确 `rgba8_quantized` 通道 LUT + 256 alpha LUT（`OnceLock`，约 257 KiB，仅首次使用建表），新增全部 65536 对逐位对拍测试；`Rows::at` 先在不可变 `RefCell` 借用上命中 span，未命中才进入可变两行/文件缓存路径。 |
| `design-studio/crates/design-gpu/src/compositor.rs` | `Compositor` 的 masks/images/dims/slots/kernels/grids/texture_lookups/局部 shared 映射与图片 URI `seen` 集合改用 `foldhash`（仅内部查找/成员判断）；隔离渐变组绘制路径借用 `scene` 中的 `child`/`&child.fills[0]`/`&child.fill`/`&n.fill`，移除每帧 `GpuNode`、Paint、GpuPath 深拷贝。 |

## 2. 验证结果（如实陈述）

- **前端 TypeScript**：`cd frontend/design-client && bun x tsc --noEmit` 通过。
- **前端 Vitest**：
  - 第一组（effect-region、horizontal-filter-cache、filter-tile-order、painter-stage、progressive-background-mode、renderer、float-image-pressure-window、dense-source-bytes、sequential-display-plan、passthrough-mask）：**10 files / 232 tests passed**；
  - 第二组（progressive blur/renderer/spatial 相关可用文件）：**2 files / 17 tests passed**；
  - 早前图像/渲染子集：**3 files / 149 tests passed**。
- **桌面 worker 测试**：`node --test frontend/design-desktop/test/workspace-sqlite-worker.test.mjs frontend/design-desktop/test/transport-and-capacity-fastpath.test.mjs` **15 tests passed**。
- **仓库契约**：`node scripts/check-repo-contracts.mjs` 通过。
- **原生跨平台编译**：`node scripts/verify-native-accel-cross.mjs` 通过（38 个目标构建，0 失败，含 zig x86_64/Windows/Linux）。
- **原生 Rust 单测**：`cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib` **84 passed**（覆盖 NEON/asm 路径的 JSON 前缀与 diff 测试）。
- **Rosetta 2 x86_64 数值对拍**：独立 C harness 在 `arch -x86_64` 下调用 `simd_scan.c`/`gpu_buffer_simd.cpp` 导出函数，对 300 字节缓冲逐位置 × 256 字节值校验 plain/whitespace 前缀，对 0..260 长度 × 单字节改动校验 4 字节对齐 diff 区间：输出 `x86 scan/diff parity OK`。
- **Rust 编译/单测**：rebase 前 `cargo check --locked --offline --profile desktop-dev -p futureox-design-kernel -p futureox-design-gpu -p futureox-design-model -p futureox-design-raster` 通过（1m13s）；rebase 后同一检查受本机并发 Cargo 任务影响仍在运行，若未在提交前完成则只代表上游 main 已有编译验证 + 自动合并；`futureox-design-model --lib raw_pixel_lut` **1 passed**（全部 65,536 `(alpha, channel)` 对逐位对比）；`futureox-design-raster --lib` **19 passed**（覆盖面积程序/扫描线与线程本地 RasterWorkspace 路径）。
- **未覆盖范围**：Apple Silicon 宿主；x86_64 仅 Rosetta 2（SSE2/SSE4.1）实测，AVX2 路径由交叉编译验证；未做真实 Intel/AMD、真实 Electron 窗口帧时或 Metal hardware-tests 验收；缓存仅对 `Object.isFrozen` 对象启用，测试中的可变夹具走原逐次路径。既有 `scripts/check-ratchets.mjs` 基线违规为 `origin/main` 存量（本轮触及的超基线文件行数未增长或下降，`font.rs` 已压缩回基线内）。
