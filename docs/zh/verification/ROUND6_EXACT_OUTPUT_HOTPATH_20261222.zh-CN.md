# 2026-12-22 第六轮精确输出与前端编码热路径优化

**结论**　基于最新 `origin/main` `366d05a74` 的隔离分支 `perf/deep-round3-1222`。本轮由四个只读审计 agent 分别检查 Rust 核心、TypeScript/Electron/插件、渲染/GPU/WASM/原生与依赖库复用面，随后只纳入高置信、可差分/逐位验证的改动：默认 sRGB 显示输出复用精确阈值表、字体测量缓存去深克隆、文本换行断点改用有序紧凑数组、GPU 哈希键显式投影、SVG 路径栈上格式化/预分配与重复路径复用、Sketch 文本投影去整层克隆，以及前端 UTF-8 字节长度与 Base64 校验的原生/分块扫描。未改变精确像素/导出字节、失败关闭、WASM/跨平台路径、纯本地桌面边界或压缩写入格式，未新增依赖。

## 方法与依据

- **精确 sRGB 阈值表**：默认 `ColorOutput` 的 sRGB 传递函数是单调的分段幂函数；已有 `SdrStorage` 用 255 个精确 f32 阈值和 4096 格粗索引覆盖全部 byte 判定边界，避免每个通道调用 `powf`/`f64`。本轮只用于 `uses_encoded_p3() == false` 的默认输出，保留原 `OutputTransform` 作为 oracle 逐位对拍，避免用近似曲线或矩阵合成改变舍入。
- **WHATWG Encoding / TextEncoder**：`utf8ByteLength` 采用标准 `TextEncoder#encodeInto` 的 USVString 规则，以 16 KiB 复用 scratch + 4096 UTF-16 单元分块（与仓库 `document-capacity.ts` 的既有分块模式一致），仅在高代理项落在块尾时回退边界；短字符串保留零调用标量路径。Base64 判定用原生正则做线性字符集/尾部填充扫描，再做常规范式填充位 O(1) 检查。
- **紧凑有序数组 + 二分**：`unicode_linebreak::linebreaks` 按位置单调输出；以连续 `Vec<usize>` 保存并用 `slice::binary_search` 查询，避免 `BTreeSet` 的逐节点堆分配和指针追逐，同时以 `debug_assert` 固化有序不变量。
- **共享只读缓存**：仓库 `ReadCache` 已以 `Arc<V>` 保存值；字体测量缓存直接返回该 `Arc`，让仅读宽度/高度的布局路径不再深克隆 `TextLayout` 的 glyph/line/span/path 容器，命中语义与缓存计费不变。
- **栈格式化与字符串复用**：SVG `%g` 保持 Rust 标准十进制格式化语义，但把中间科学计数/定点字符串写入 48 字节栈缓冲并原地裁剪尾零；路径数据一次预分配、去尾部重复复制，同一 fill/stroke 路径只格式化一次。Sketch 文本投影直接从 `Map` 读取字段，避免为读取几个借用字段克隆整个 layer JSON 树。

## 1. 改动清单

| 文件 | 优化与等价性 |
| --- | --- |
| `design-studio/crates/design-color/src/image_color.rs`、`design-kernel/src/lib.rs`、`design-gpu/src/device.rs`、`design-kernel/src/wasm.rs`、`design-kernel/src/renderer.rs`、`design-gpu/src/bin_entry.rs` | `SdrStorage` 新增 `srgb_byte`/`srgb_rgba8` 与 `encode_srgb_rgba8_f32`/`encode_srgb_rgba8_pixels`：当文档未使用 encoded Display P3 合成且输出为默认 `ColorOutput`（sRGB、Clip）时，逐通道用现有 255 阈值 + 4096 粗表定位精确字节，替代每像素每通道 `srgb_encode` 的 `powf` 与 `f64` 舍入；encoded-P3、其他空间/色调映射继续走原 `OutputTransform`。覆盖 GPU 呈现、WASM 颜色编码、视口未保留/矩形输出与 CLI 渲染。新增测试覆盖阈值邻域 ±1 ULP、4096 格边界邻域、65,536 个随机位型、NaN/±Inf/负零/次正规数、alpha 边界，以及 1024 个混合像素的整批/平铺输出与原 `OutputTransform` + 字节量化逐字节一致。 |
| `design-studio/crates/design-kernel/src/font.rs` | `MeasureCache` 命中改为直接返回 `ReadCache` 已提供的 `Arc<TextLayout>`，`remember_measure` 返回缓存 `Arc` 而非再次克隆整份 `TextLayout`；布局引擎只读宽高的 `measure_text` 路径、`measure()` 与 `path()` 不再克隆 glyph/line/span/path 容器；保留对外 `node_measure`/`node_outline_layout` 原有 owned 返回值。`layout_shared` 与 `layout_computed` 的缓存键、计费与错误语义不变。 |
| `design-studio/crates/design-text/src/wrap.rs`、`design-kernel/src/font.rs` | 文本换行断点由 `BTreeSet<usize>` 改为升序 `Vec<usize>` + `binary_search`，`avoid_orphan` 改收 `&[usize]`；`unicode_linebreak` 输出非递减，新增 `debug_assert` 校验有序性，删除逐项树节点分配和指针追逐。 |
| `frontend/design-client/src/kernel/gpu/renderer-surface-math.ts`、`exact-scene-reuse.ts` | 新增 `exactKeyString`：对常见缓存键结构显式投影后直接 `JSON.stringify`，避免 V8 replacer 慢路径与逐对象 `Object.keys().sort()`；对 `-0`、`undefined`/函数/symbol、稀疏数组/空洞、`__proto__`、`toJSON`/循环引用等回退到原 replacer，字节输出与旧实现一致。`materialFieldKey` 与 `exact-scene-reuse` 复用该函数。补充差分 oracle 测试。 |
| `design-studio/crates/design-kernel/src/svg_export.rs`、`export.rs`、`design-geometry/src/path.rs` | `svg_export::g6` 增加栈上 48 字节格式化缓冲 `G6Buffer` + `g6_into`，坐标写入不再为每个数字分配临时 `String`；`path_data` 预分配容量、末尾原地截断而非 `trim_end().to_string()` 再复制；`Path::svg_data` 预分配按命令数估算容量。`svg_paths` 在 fill/stroke（及 compound brush 层）为同一路径时只格式化一次再复用字符串，仍返回两个独立字段字符串。新增 200,000 个随机 f64 位型 + 极值/±0/非有限的 `g6_into` 与原格式化实现逐字节对拍测试。 |
| `design-studio/crates/design-kernel/src/interop/sketch_export.rs` | 新增 `native_text_projection_map(&Map)` 直接从 `layer` 映射读取字段，Sketch 文本导出不再为每个文本节点构造 `Value::Object(layer.clone())` 整层深拷贝；保留 `native_text_projection(&Value)` 既有入口与字段/缺省/字体描述符过滤语义。 |
| `frontend/design-client/src/shared/encoding.ts` 及 10 个热调用点 | `utf8ByteLength` 对长度 ≤64 保留标量快路径，长字符串使用复用 `TextEncoder.encodeInto` + 16 KiB 线程隔离 scratch 按 4096 UTF-16 单元分块，块边界避免拆开代理对，保留 lone surrogate 替换为 3 字节、USVString 语义与零输出分配；`canonicalBase64DecodedLength` 用原生正则一次验证字母表与尾随 `=` 位置，再 O(1) 检查规范填充位。将 `model.ts` 节点/sketch 校验、插件宿主字节预算、剪贴板、Sketch 数据、重复变换、设计系统命名、大文档工作区、引擎与 Motion 文本控件等 13 处 `new TextEncoder().encode(str).byteLength/length` 替换为 `utf8ByteLength`，不再为大小检查分配 `Uint8Array`。 |

### 未纳入本轮的项目

四个 agent 还给出以下高价值候选，但本轮刻意外置以避免在高负载、无对应真机/GPU 验收的条件下引入高风险：

- WGSL 精确 `divideRN`/`sqrtRN` 硬件估计 + 精确整数认证 + 原循环回退（已有 JS 原型对 6,242 个除法、6,010 个平方根 fixture 0 差异，但需要 Metal/WebGL2/WebGPU 实机与着色器同源验证）；
- 渐进式 JPEG 行带并行/量化表预计算（需 native C/AArch64 签名扩展与逐字节夹具验收）；
- WASM `simd128` 精确核（需 `wasm32` 实构建 + Node 逐位 oracle 与 `--no-simd` 回退）；
- x86_64 FMA `/255` 补偿乘法（需各 x86 FMA/无 FMA 路径实机或仿真验证与 MSVC 构建检查）；
- 分页节点表 `.nodes` 全表物化、automation/plugin `structuredClone`/`equalValue`、桌面 resident codec `installJson` 逐节点重序列化（收益最大但涉及宽调用面/字节级编码器，需单独 PR 做完整差分与产品回归）。

## 2. 验证结果（如实陈述）

- **仓库契约**：`node scripts/check-repo-contracts.mjs` 通过（0 violations）；`node scripts/check-ratchets.mjs` 通过（文件行数与 lint ratchet 均在既有基线内，`font.rs` 5173 行仍低于 5186 行上限）；`git diff --check` 通过。
- **前端 Vitest**：
  - `bun run --cwd frontend/design-client test src/shared/encoding.test.ts src/kernel/gpu/renderer-surface-math.test.ts src/kernel/gpu/exact-scene-reuse.test.ts`：3 files / 11 tests passed；补充后的 `src/shared/encoding.test.ts` 单独复跑 2 tests passed（新增 4 KiB 块边界代理对/孤立代理与长 Base64 规范填充断言）。
  - `bun run --cwd frontend/design-client test src/repeat-transforms.test.ts src/plugins/rich-host/sketch-bundle-manifest-read-5053.test.ts`：2 files / 19 tests passed。
- **前端微基准**（Bun 1.5.0，Apple M4，12 MiB 输入，高共享负载，仅方向性记录）：`utf8ByteLength` ASCII 202.68 → 2.88 ms（约 70×），中英混合 61.16 → 17.73 ms（约 3.4×），与原标量结果一致；`canonicalBase64DecodedLength` 12.5M 字符 139.51 → 129.81 ms（约 1.07×，Bun 下正则收益有限），规范/非规范结果一致。
- **Rust 定向单测**：
  - `cargo test --locked --offline --profile desktop-dev -p futureox-design-geometry --lib path`：14 passed（含 dense path SIMD/flatten/bounds 对拍）。
  - `cargo test --locked --offline --profile desktop-dev -p futureox-design-kernel --lib 'svg_export::tests'`：18 passed（含新增 200,000 随机位型 `g6_into` 对拍，以及全部 SVG 导出/路径/描边/渐变/文本回归）。
  - `cargo test --locked --offline --profile desktop-dev -p futureox-design-color --lib srgb_display_bytes`：1 passed（阈值邻域 ±1 ULP、4096 粗表边界、65,536 随机位型、NaN/Inf/负零/次正规数与 1024 混合像素逐字节对拍）。
  - `cargo test --locked --offline --profile desktop-dev -p futureox-design-text --lib wrap`：4 passed（全部换行/孤字/连字符/emoji/溢出回归）。
  - `cargo check --locked --offline --profile desktop-dev -p futureox-design-gpu --lib`：通过（2m02s，覆盖 `device.rs::present_bytes` 与 `bin_entry.rs` 的默认 sRGB 显示路径编译）。
  - `cargo test --locked --offline --profile desktop-dev -p futureox-design-kernel --lib 'font::font_tests::persistent_font_cache_tests'`：9 passed（含 `measure_cache_reuses_shaped_layout_and_tracks_typography_changes`、缓存有界/驱逐存活所有权、形状计划与字体重载隔离）。
- **未覆盖范围**：Apple Silicon macOS 宿主的定向单测/JS 微基准；未运行真实 Electron 窗口、Metal/WebGL2/WebGPU 帧时、WASM 实构建、Windows/Linux 实机；`bun run --cwd frontend/design-client typecheck` 仍被工作区既有的 `generated/design-kernel` 导出缺失（`color_project_bounded_sdr`、`VertexDrag`、`editing_text_layout`）阻断，本轮改动行未新增类型错误。
