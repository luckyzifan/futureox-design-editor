# 2026-12-23 第七轮精确认证、SIMD/SWAR 扫描与原生并行热路径优化

**结论**　基于最新 `origin/main` `50df0c585` 的隔离分支 `perf/deep-round7-1223`（已 rebase 最新 main 前基线，提交前再次 fetch/rebase）。本轮由多领域只读审计（前端/桌面/Go、Rust 内核与格式、GPU/WGSL/WASM/原生、依赖库与算法）+ 公开论文/开源基准调研驱动，落地 13 组高置信改动：默认 sRGB 显示编码的精确 float-bit 桶 + 直接写入、WGSL/GLSL 精确 `divideRN`/`sqrtRN` 的硬件估计 + 精确整数认证 + 精确回退、渐进式 JPEG 原生 DCT 块并行、原生不透明帧跳过反预乘、栅格覆盖量化 LUT、文本大小写无 run 时跳过 UTF-16 位置表、Sketch 归档文本 SIMD Base64、几何平滑矩形无分配预检，以及 Go `fastscan` MCP 帧扫描的 SIMD/SWAR 混合路径、前端/桌面/MCP 的分配与重复编码削减。所有改动保持逐位/逐字节精确输出、失败关闭、WASM 串行回退、纯本地桌面边界和既有压缩写入字节不变。

## 1. 外部计算数据、论文与开源项目依据

- **sRGB 精确 8-bit 编码**：
  - 开源 `storytold/craft-libs` PR #9793（`color: make linear_to_srgb_u8 exact and branchless via float-bit buckets`）：线性 4096 桶在暗部欠采样，1.065B 个 `[0,1]` f32 中有 13,309,560 个 ±1 code 误差；改用 `x.to_bits() >> 15` 的相对宽度桶（约 3.3 KiB + 阈值表）加一次阈值比较后 0 误差，M4 Pro 上约 0.69 ns/channel（标量 powf 约 2.63 ns/channel）。本轮复用该**精确阈值**思想，但阈值仍由本平台 `srgb_encode` 精确 oracle 二分生成（不采用固定平台 libm 常量），并把表做成固定 4096 项 + 256 项哨兵阈值，令边界检查被编译器消除。
  - `imazen/linear-srgb` `docs/precision.md` 与 `benchmarks/u8_encode_2026-11-05.md`：默认 12-bit LUT 在 4,194,304 uniform + 1,048,576 dark 输入上分别有 64,806 / 84,213 个 ±1 误差，u16 多项式仍有约 1,640 个误差；明确不满足“与原实现逐位一致”的约束，因此**拒绝直接替换为该库的近似默认**，改用其“阈值 + 桶下界 + 单次校正比较”的精确方案。仓库既有 `SdrStorage`/`OutputTransform` 继续作为 oracle。
- **正确舍入的除法/平方根 GPU 实现**：
  - Microsoft `hlsl-specs` #926 指出 Direct3D FP32 除法/平方根只保证 1–2.5 ULP，不能直接依赖硬件 `/` 与 `sqrt` 在精确路径上正确舍入；
  - arXiv:2404.00387《Inexactness and Correction of Floating-Point Reciprocal, Division and Square Root》给出对精度不足估计进行精确校正并正确舍入的算法族；`makepad/shader_ir_precise.rs`、AMDGPU `V_SQRT_F32` 处理也采用“近似 + 邻域/精确残差认证”，`luma.gl` 文档说明 WebGPU 下需用整数控制校正保证跨后端一致性。本轮实现**硬件 f32 估计 + 精确 48-bit 整数残差/平方认证 + 原 23/24 步精确循环回退**（校正预算 8 次），所有特殊值路径保持原样，Metal 上通过完整精确有理数语料。
- **SIMD JSON/字节扫描**：
  - simdjson VLDB 论文（doi:10.1007/s00778-019-00578-5）与 Lemire AVX-512 博客：结构性字节扫描可比逐字节状态机快数倍；`simdutf8`/`memchr` 基准（x86 AVX2/ARM NEON）显示长明文串用向量字节搜索收益远大于标量循环。
  - 实测发现单纯对转义密集字符串反复调用 `bytes.IndexByte` 会因每 10–16 字节一次调用开销而变慢；据此改为**无转义前缀 SIMD `bytes.IndexByte` + 首个转义后 8 字节 SWAR（64-bit borrow-mask + `bits.TrailingZeros64`）** 的自适应混合扫描，并用 2 字节全组合 + 4 万随机字符串与旧实现逐字节对拍。该“根据密度切换算法”的结论与 purplesyringa `serde_json` 字符串扫描/memchr 实测文章一致。
- **JPEG 并行与精确 DCT**：
  - ITU-T T.81 的 8×8 DCT 块彼此独立；`libjpeg-turbo` SIMD 文档及 2026 年 PJRD 并行 JPEG 论文指出 libjpeg-turbo 仅有 SIMD 而缺少并行，独立块/行带并行可在保持码流顺序前提下加速 DCT/量化阶段；`libjpeg-turbo-rs` 性能说明也显示函数调用/串行块处理是热点。本轮在 native 上把 8×8 块准备 + 三通道 DCT/量化分发到仓库已有持久 `worker_pool::in_place_scope`（WASM/单核保持串行），熵编码顺序不变，输出逐字节一致。
- **其他审计但本轮未纳入的候选**（避免高风险或范围过大）：
  - `libdeflater` inflate + SIMD PNG unfilter 自定义 chunk 解析（需完整 CRC/尾块/错误文本差分）；
  - FIG Kiwi 字节数组改类型化字节跨度/编码器去 per-message sort（高收益但需字节级 FIG 导出 oracle）；
  - 大文档 `DiskIndex` 去深拷贝（事务/回滚路径复杂）；
  - WGSL 大半径 byte-box blur 条带/合并扫描（需 WebGPU/TS/Rust 双端 dispatch 与工作组分派预算测试）；
  - WASM simd128 `bilinear_row_certified`（需 wasm-bindgen Node 逐位对拍与 `--no-simd` 构建）；
  - AArch64 tint 量化汇编去 `fdiv`（手写汇编 ABI 风险较高；x86 FMA 已在 main 落地）；
  - 近似/拓扑改变型几何或颜色库（明确拒绝以保逐位/逐字节一致）。

## 2. 改动清单

| 文件 | 优化与等价性 |
| --- | --- |
| `design-studio/crates/design-color/src/image_color.rs` | `SdrStorage` 新增固定 `[u8; 4096]` float-bit 桶 + `[f32; 256]` 哨兵阈值表（`next_thresholds[255] = +inf`），`srgb_byte` 用无分支 `if x > 0 { x.min(1) } else { 0 }` + 两次 L1 加载 + 一次比较精确映射 0..255；移除逐通道 `while` 阈值扫描。`srgb_rgba8_into`/`encode_srgb_rgba8_f32`/`encode_srgb_rgba8_pixels` 直接写 4 个目标字节，去掉每像素 `[u8;4]` 临时数组 + `copy_from_slice`。`channel()` 同步使用精确桶码（除保持 `-0.0`/NaN 原边界）。新增桶端点、阈值邻域、全量 1.065B 正 f32 穷举（`#[ignore]`，显式运行）与 1024 混合像素对拍测试。 |
| `design-studio/crates/design-gpu-packet/shaders/vector.wgsl`、`frontend/design-client/src/kernel/gpu/vector.glsl` | `divideRN`/`sqrtRN` 在归一化后先用 GPU `f32` 除法/平方根给出 24-bit 候选，再用现有无分配 `wideMultiply`/`add64`/`negate64` 做精确 48-bit 乘减/平方残差认证，最多 ±8 次校正；若估计未被认证则执行原 23/24 步精确长除/二分循环，特殊值（NaN/±Inf/±0/次正规/溢出）与原路径完全一致。WGSL/GLSL 同步，保留显示专用替换与 `dense-paint`/`image-x-table` 源切片/字符串断言；新增显示/着色器契约测试通过。 |
| `design-studio/crates/design-formats/src/jpeg.rs` | `encode_progressive_jpeg_with(..., allow_parallel)`：native 且块数 ≥1024、可用核数 >1 时，用 `worker_pool::in_place_scope` 按连续块分片并行执行原有 `jpeg_encode_ycbcr` + `dct8x8_quantize_zigzag_f64`（每块结果写入按全局块号对应的独立 `Vec<[i16;64]>` 槽位）；熵编码扫描及输出顺序不变；WASM 与单核保持原串行路径。新增 256×256 q25/85/100 serial-vs-parallel 逐字节对拍测试；既有 24×16 固定 FNV 测试保持。 |
| `design-studio/crates/design-gpu/src/device.rs`、`design-kernel/src/wasm.rs`、`design-foundation/src/figma_sampling.rs` | 显示字节呈现前先用既有 SIMD `rgba8_is_fully_opaque` 检测 alpha 全 255；不透明帧（`unpremultiply_rgba8` 对 alpha=255 是精确恒等）直接跳过整帧反预乘 LUT 构建与逐像素 3 次查找/写回，半透明帧与奇数长度错误语义保持原路径；新增全通道 alpha=255 恒等测试。 |
| `design-studio/crates/design-raster/src/raster.rs` | `RasterWorkspace::sample` 的 4 采样量化对精确二进值 `0/0.25/0.5/0.75/1` 使用与 `(v*255.).round_ties_even()/255.` 逐位相同的 LUT/跳过逻辑，其余值（重叠覆盖、NaN、越界）回退原表达式；新增穷举位级对拍测试。 |
| `design-studio/crates/design-formats/src/sketch/archived_text.rs` | 旧版 Sketch 归档文本 Base64 解码先走既有 SIMD/ASM `native_accel::canonical_base64_decode`，不满足规范/含空白/畸形时回退原 `base64::STANDARD.decode`，错误串与接受集合不变；新增规范/非规范/空白/非法/非 ASCII/大输入对照测试。 |
| `design-studio/crates/design-model/src/text_case.rs` | `display_text` 仅在 `runs` 非空时分配并写入 UTF-16 `positions` 表；无富文本 run 的大小写变换不再为每个字符执行两次表写和分配；输出 `text/starts/ends` 与非空 run 重映射逻辑不变，现有 5 项大小写/Unicode 回归通过。 |
| `design-studio/crates/design-geometry/src/rounded.rs` | `dequantized_smooth_rectangle` 在进入 `contour_segments`/`smooth_rectangle_cubics` 前做无分配预检：无 Cubic、命令含 Arc/Quad/SmoothCorner、或 Cubic 数 >24（最多 8 角 ×3 段）直接返回 `None`，避免普通多边形/多段曲线路径的 `Vec<Seg>`/嵌套 `Vec` 分配；合法 1..=24 cubic 路径原逻辑不变，几何库 120 项测试通过。 |
| `tools/fastscan/mcp_json_fast.go`、`tools/fastscan/mcp_json_bench_test.go` | MCP 网关 JSON 扫描：`scanJSONStringEnd` 无转义前缀用 `bytes.IndexByte` SIMD 找引号/反斜杠，遇到首个转义后用 8 字节 SWAR（引号 `0x22`/反斜杠 `0x5c` 精确零字节掩码 + `bits.TrailingZeros64`）跳过密集转义；`scanJSONValueEnd` 的嵌套对象/数组用 `nextJSONStructureByte` 逐次缩短的 `bytes.IndexByte` 跳过非结构字节（`"{}[]`）。保留 `json.Valid` 全量校验与 map 回退语义；新增 2 字节全组合（65,536 ×2）+ 4 万随机/边界差分的与旧逐字节扫描逐字节对拍测试，以及 1MiB 分阶段基准。 |
| `frontend/design-desktop/src/document-capacity.mjs` | `assertDocumentSerialization` 对象键遍历从 `Object.keys(current)` 临时数组改为 `for...in` + `Object.hasOwn`，保持自有可枚举键序、undefined 跳过、字节计数与拒绝错误；JSON 序列化/容量测试 18 项通过。 |
| `frontend/design-client/src/editor-commands.ts` | copy/cut 大小预算改用已有 `utf8ByteLength`，移除 `new TextEncoder()` 与最多 4 份大字符串的 `Uint8Array` 分配；字节阈值/回退选择不变，剪贴板相关测试通过。 |
| `frontend/design-client/src/repeat-transforms.ts` | `hasRepeats` 改自有键提前返回循环；`expandRepeats` 先查 WeakMap 缓存再扫描节点；`repeatDerivedId` 复用模块级 `TextEncoder` 并在单次字节遍历中同步更新四个 FNV-1a 种子；固定 UUID 回归与重复变换测试 27 项通过。 |
| `frontend/design-mcp/src/server.mjs` | `DesignMcpServer.write` 对普通流输出只 `Buffer.from(line)` 一次，用其字节长度做排队/预算记账并直接写 Buffer，避免 `Buffer.byteLength` 扫描 + Node 流内部再次 UTF-8 编码；`responseSink`/revoked/超限/回调释放语义保持；MCP 全量测试 279 项（272 pass /7 平台 skip）通过。 |

## 3. 实际验证与测量结果

环境：macOS 15.5 arm64（Apple M4），`rustc 1.99.1`、`go 1.26.1`、`node 26.8.2`、`bun 1.5.0`、`desktop-dev` profile；共享主机负载有波动，以下 GPU/Go/JPEG 采用同机配对/交替测量，不代表 Electron 实窗帧率。

- **sRGB 精确显示编码**：
  - `cargo test -p futureox-design-color --lib srgb_bit_buckets_exhaustive_positive_f32_sweep -- --ignored`：遍历全部 **1,065,353,217** 个 `(0, 1]` 正 f32 位型，对 `OutputTransform` + `round_ties_even` 字节量化 **0 差异**（21.17s，`desktop-dev`）。
  - 临时微基准（4M 样本，交替 ABBA）：uniform 1.30→1.03 ns/channel；暗部 `x^4` 2.32→1.03 ns/channel（约 2.26×）；1080p 预乘 RGBA8 混合 alpha 整帧编码，当前 main 等价路径（coarse+copy）11.02 ms → 新直接写入 float-bit 桶 7.49 ms（约 **1.47×**），相对 pre-#5228 `OutputTransform+powf` ~111.9 ms 约 **15×**（仅 CPU 显示字节编码，不含 GPU/合成）。
- **WGSL 精确除法/平方根（真实 Metal）**：
  - `cargo test -p futureox-design-gpu --features hardware-tests --test arithmetic -- --nocapture`：Apple M4 Metal 上 **109,629** 条精确有理数语料（含 6,242 除法、6,010 平方根、加法/乘法/FMA/混合等）**0 bit 差异**。
  - 配对计算微基准（16,777,216 次调用、每线程 64 次 xorshift 生成正常范围输入、ABBA 中位、新旧输出摘要逐位一致）：`divideRN` 5.276 ms → 2.533 ms（**2.08×**）；`sqrtRN` 6.595 ms → 1.819 ms（**3.63×**）。
- **渐进式 JPEG 原生块并行**（同机旧/新二进制交替运行 7 轮，输出 FNV 全部一致）：
  - 1920×1080 photo q100：50.27 → 41.36 ms（**1.22×**）；noise q100：64.72 → 56.65 ms（**1.14×**）；
  - 1024×1024 photo q100：25.56 → 20.78 ms（**1.23×**）；noise q100：32.79 → 28.49 ms（**1.15×**）；512×512 noise q100：7.89 → 6.82 ms（**1.16×**）。
- **Go MCP JSON 扫描**（旧/新配对 ABBA 21 轮、纯扫描不含 `json.Valid`）：
  - 1MiB 无转义字符串：旧 0.73–0.80 ms → 新 **0.026–0.051 ms**（中位配对加速 **17.3–24.6×**）；
  - 密集转义 + 多字节 UTF-8 1MiB 字符串：旧 0.75–0.85 ms → 新 0.67–0.73 ms（**1.05–1.16×**，无回退）；
  - 完整 `json.Valid + scan` 管道：无转义场景旧 3.10–3.41 ms → 新 2.59–2.85 ms（配对中位 **1.19–1.30×**，其余时间由标准库 `json.Valid` 主导）；转义场景配对中位约 0.94–1.00×（噪声范围内，扫描阶段本身仍更快）。
  - 字节级差异：65,536×2 全二字节组合 + 40,000 随机/边界字符串与旧实现逐字节一致；`go vet`、`go test -race ./...` 通过。
- **MCP JSONL 单次编码**：12 MiB 响应行写入 Node `Writable` 的 ABBA 配对中位 1.679 ms → 1.461 ms（约 **1.15×**，已排除前置 `JSON.stringify`；只测字节计数 + 流编码/写回调路径）。
- **前端重复变换**：`repeatDerivedId` 20,000 条含中文/emoji 路径 5 轮纯函数微基准 23.31 → 10.18 ms（**2.29×**），与旧函数逐字符结果一致；缓存命中 `expandRepeats` 在 10,003 节点重复场景低于计时器分辨率（旧路径每次缓存命中前会扫描全部节点）。
- **Rust 定向单测/检查**：见第 4 节实跑记录。
- **未覆盖范围**：真实 Electron 窗口/Metal 全帧 presents、WebGL2/WebGPU 浏览器端到端帧时、Windows/Linux/x86_64 实机（x86 FMA/WASM simd128 仅既有覆盖）、真实大型 FIG/Sketch 归档与真实插件会话未在本轮实跑；Go 与 JPEG 测量受共享主机负载影响，只作配对方向性结论。

## 4. 验证命令与结果

- **前端**：`bun run --cwd frontend/design-client typecheck` 通过；`bun run --cwd frontend/design-client test` 定向 7 文件（`repeat-transforms`、`electron-clipboard-positive-commands`、`clipboard-export-session`、`display-arithmetic`、`gradient-shader-fastpath`、`shader-optimizations`、`shader-module-isolation`）**42 tests passed**；`node --test frontend/design-desktop/test/document-capacity.test.mjs frontend/design-desktop/test/transport-and-capacity-fastpath.test.mjs` **18 passed**；`frontend/design-mcp` 全量 `node --test test/*.test.mjs` **279 tests：272 passed / 7 skipped（Windows 专用）/ 0 failed**。
- **Go**：`go vet ./...`、`go test -race -count=1 ./...` 通过（含 `TestFastJSONScannersMatchReferenceByteForByte` 与全部 daemon/MCP/FastCDC/hash 测试）；`FASTSCAN_PAIRED_BENCH=1` 配对扫描数据见第 3 节（该配对测试helper临时运行，提交保留差分与分阶段基准）。
- **Rust 全 crate 定向单测**（`--profile desktop-dev`）：
  - `futureox-design-color --lib`：**86 passed, 1 ignored**（ignored 为可显式运行的 1.065B f32 穷举；已单独运行通过，0 差异）；
  - `futureox-design-formats --lib`：**41 passed**（含 progressive JPEG serial/parallel 三质量逐字节对拍、归档 Base64 对照、固定 FNV 字节测试）；
  - `futureox-design-raster --lib`：**20 passed**；
  - `futureox-design-model --lib`：**37 passed**；
  - `futureox-design-geometry --lib`：**120 passed**；
  - `futureox-design-foundation --lib`：**23 passed**（含 alpha=255 精确恒等测试）；
  - `futureox-design-gpu --features hardware-tests --test arithmetic`：**1 passed**（Apple M4 Metal，109,629 条向量 0 bit 差异）；
  - `futureox-design-gpu --features hardware-tests --test suite_gpu_shaders vector_shader_parse`：**1 passed**（Naga 解析/验证 WGSL 全模块）；
  - `cargo check -p futureox-design-gpu --lib`：通过（覆盖 `device.rs::present_bytes` 不透明快路径）。
- **跨平台/WASM 编译检查**：`cargo check --locked --offline --profile desktop-dev -p futureox-design-formats -p futureox-design-kernel --lib --target wasm32-unknown-unknown` 通过（formats 的 progressive JPEG 在 `wasm32` 走串行 cfg 分支，kernel WASM 入口包含不透明帧快路径编译检查；未做实际 wasm-bindgen 浏览器/Node 运行时验收）。
- **仓库门禁**：`node scripts/check-repo-contracts.mjs` 通过；`node scripts/check-ratchets.mjs` 通过（文件行数预算与 ratchet 均在基线内）；`git diff --check` 通过。

### 边界说明

- 本轮未运行真实 Electron 窗口、Metal 全帧 presents、WebGL2/WebGPU 浏览器端到端帧时、Windows/Linux/x86_64/Android/iOS 实机；WGSL 的验证为 Apple M4 Metal wgpu 精确语料 + 配对 compute 微基准 + Naga 解析验证，不替代其他 GPU 驱动/Windows 实机验收。
- JPEG 并行默认只影响 native 且块数 ≥1024 的 opt-in 渐进式导出；WASM 与单核走原串行路径。Go 的配对计时受共享主机负载影响，报告的是同进程/相邻二进制交替比率而非绝对吞吐承诺。
- 未改动任何压缩写入字节（ZIP/PDF/FIG/JPEG 输出格式）、颜色空间/ICC 语义、文档 JSON 字段顺序、路径几何拓扑、失败关闭策略或纯本地桌面边界。
