# AArch64 汇编精确 8×8 DCT-II 量化与渐进式 JPEG 编码加速验证（2026-12-21）

## 1. 范围、基线与去重审计

- **基线**：`origin/main` `516af838c9e2fc53e437423a35c19854ca27a9a8`（`Merge #4425 [skip ci]`），隔离 worktree 分支 `perf/native-dct-jpeg-asm-1221`。
- **目标路径**：`design-formats/src/jpeg.rs::encode_progressive_jpeg`（`export_formats.rs` 中 `options.progressive_jpeg` 的 opt-in 渐进式 JPEG 导出）热循环内每块调用 3 次 `futureox_design_runtime::native_accel::dct8x8_quantize_zigzag_f64`（Y/Cb/Cr）。
- **去重审计**：逐一检索当时全部开放 PR 与开放 Issue（含 #4457 SHA-1、#4564 coverage/sampling loops、#4466 export、#4425/#4473/#4566 等）：无任何 PR 修改 `surface_ops_simd.{c,h}`、`aarch64_dct_kernels.S`、`design-formats/src/jpeg.rs` 或 DCT/渐进式 JPEG 编码路径。#4457 仅涉及 `sha1_hw.c`/native build 与本机 SHA-1，#4564 仅涉及 WGSL/GLSL 着色器；本 PR 与之零文件重叠。
- **严格精确性约束（AGENTS.md 规则 2/4）**：渐进式 JPEG 输出必须逐字节一致（0 ULP / 0 byte 差异），所有降级/非 AArch64 目标保留原 C11 NEON / AVX / SSE2 / scalar / wasm 标量实现，不引入 FMA 收缩或重排。

## 2. 渐进式 JPEG 热点剖析（Apple M2 Pro，基线 C11 NEON）

在基线构建上临时对 `encode_progressive_jpeg` 的「块准备循环（RGB→YCbCr + f64 填充 + 3×DCT）」与「DC+AC 熵编码」加计时器（仅用于剖析，未提交），并用同机 ABBA 内核基准测得单次基线 DCT 调用中位数 **159.75 ns/块**（32,400 块）。1920×1080 共有 240×135=32,400 个 8×8 块，即 97,200 次 DCT 调用（估算 15.53 ms）。确定性夹具由已提交示例 [`progressive_jpeg_bench.rs`](../../design-studio/crates/design-formats/examples/progressive_jpeg_bench.rs) 生成（flat/UI/photo/noise，q=80/100）：

| 1920×1080 夹具（基线构建） | 总耗时 | 块准备循环（含 DCT） | 其中 DCT 估算（97,200×159.75 ns） | 其中 RGB→YCbCr/填块（差值） | DC+AC 熵编码 |
| --- | ---: | ---: | ---: | ---: | ---: |
| flat q80 | 30.06 ms | 23.1–23.5 ms | 15.53 ms（占总 51.7%） | 7.6–8.0 ms（25.4%–26.6%） | 6.88 ms（22.9%） |
| ui q80 | 33.84 ms | 23.1–23.2 ms | 15.53 ms（45.9%） | 7.6–7.7 ms（22.5%） | 10.93 ms（32.3%） |
| photo q80 | 34.18 ms | 23.3–23.5 ms | 15.53 ms（45.4%） | 7.8–8.0 ms（22.8%） | 10.85 ms（31.7%） |
| photo q100 | 82.42 ms | 23.1–23.2 ms | 15.53 ms（18.8%） | 7.6–7.7 ms（9.3%） | 59.7 ms（72.4%） |
| noise q80 | 85.54 ms | 23.6 ms | 15.53 ms（18.2%） | 8.1 ms（9.5%） | 62.5 ms（73.1%） |

> 注：总耗时为 ABBA 独立进程 5 轮中位数，块准备/熵编码为临时插桩的两次单次运行区间（分别为 23.1–23.5 ms 与 6.88 / 10.93 / 10.85 / 59.7 / 62.5 ms 左右）；因两组测量独立，各项直接相加与总耗时存在约 0.2–0.6 ms 的运行间抖动差异。DCT 估算为同机 ABBA 基线内核 159.75 ns/块 × 调用数（与插桩无关）。

512×512 / 1024×1024 同样稳定：例如 1024×1024 flat q80 块准备循环 12.0 ms 中 DCT 占约 7.85 ms（49,152 次调用），总耗时 15.2 ms（DCT 约 51.7%）；ui/photo q80 总耗时 17.5 ms 中 DCT 约 44.9%。结论：**DCT 在典型 UI/图形/照片渐进式导出中占 45%–52%，在噪声/高熵图内容中仍占 18%**，是值得下沉到手写 AArch64 汇编的主热点；其余主要份额为 RGB→YCbCr/f64 块准备（约 22%–26%）与熵编码（约 23%–73%，依内容/质量而变）。

## 3. 实现：手写 AArch64 精确 8×8 DCT 汇编内核

### 3.1 新增与修改文件

- [`design-native-accel/csrc/aarch64_dct_kernels.S`](../../design-studio/crates/design-native-accel/csrc/aarch64_dct_kernels.S)：新增独立 `.S` 单元，导出 `futureox_asm_aarch64_dct8x8_quantize_zigzag_f64`（AAPCS64 叶子函数，仅用 caller-saved `x0–x15`、`v0–v7`/`v16–v31`，不使用 `x18`/callee-saved `v8–v15`；仅申请 640 B 私有栈帧：512 B binary64 中间量 + 128 B i16 系数，返回前恢复 `sp`）。含 128 B 只读 zigzag 字节偏移表（macOS `__TEXT,__const` / ELF `.rodata` 经 `adrp`+`@PAGE`/`:lo12:` 访问）。
- [`design-native-accel/csrc/surface_ops_simd.c`](../../design-studio/crates/design-native-accel/csrc/surface_ops_simd.c)：在 `FUTUREOX_HAVE_AARCH64_ASM` 下声明并转发到新汇编入口；原 C11 NEON / x86 AVX / SSE2 / scalar 路径原样保留为跨平台回退与差分参考；`FUTUREOX_JPEG_ZIGZAG` 表仅在非汇编路径编译以保持 `-Werror` 干净。
- [`design-native-accel/csrc/surface_ops_simd.h`](../../design-studio/crates/design-native-accel/csrc/surface_ops_simd.h)：补充汇编分发与回退契约说明。
- [`design-native-accel/build.rs`](../../design-studio/crates/design-native-accel/build.rs)：将新 `.S` 加入 `rerun-if-changed` 与 AArch64 汇编构建单元（仍限定 `aarch64` + 非 MSVC + macOS/iOS/Linux/Android）。
- [`scripts/verify-native-accel-cross.mjs`](../../scripts/verify-native-accel-cross.mjs)：将 `aarch64_dct_kernels.S` 纳入 `AARCH64_ASM_UNITS`，将 `surface_ops_simd.c` 纳入 `AARCH64_ASM_CONSUMERS`（对 host 与 Zig AArch64 目标验证 `-DFUTUREOX_HAVE_AARCH64_ASM -Wall -Wextra -Werror` 分发编译）。
- [`design-native-accel/src/surface_ops_simd.rs`](../../design-studio/crates/design-native-accel/src/surface_ops_simd.rs)：新增 256 组边界/平局/±0/NaN/±Inf/极端值/quant 0..255 与 64 组异常 `cos_tab`（含 0、-0、NaN、Inf、随机位型）对拍标量 oracle 的测试。
- [`design-native-accel/tests/native_memory_smoke.cpp`](../../design-studio/crates/design-native-accel/tests/native_memory_smoke.cpp)：ASan/UBSan 冒烟增加 DCT 特殊值/quant=0/空指针不写输出检查（覆盖 C11 NEON 回退路径）。
- [`design-formats/src/jpeg.rs`](../../design-studio/crates/design-formats/src/jpeg.rs)：新增确定性 24×16 图像的渐进式 JPEG 字节回归测试（长度 1173、FNV-1a `9357b52ba46fe5e7`）；编码算法本身未改。
- [`design-formats/examples/progressive_jpeg_bench.rs`](../../design-studio/crates/design-formats/examples/progressive_jpeg_bench.rs)：提交可复现的 512/1024/1920×1080 × flat/UI/photo/noise × q80/q100 渐进式编码计时与 FNV 输出夹具示例。

### 3.2 精确算法与指令级设计

1. **严格顺序的双线性 separable DCT**：水平 pass 每次同时处理 4 行 × 全部 4 组 `u` 频率对（16 个 binary64x2 累加器 `v0–v7,v16–v23`，跨 2 组共 8 行）；垂直 pass 每次处理 4 个输出行 `v` × 4 组 `u` 频率对（同样 16 个累加器，跨 2 组共 8 列）。每个点积对 `x`（或 `y`）`0..7` 升序保持 **独立 `fmul.2d` + `fadd.2d`**，绝不生成 FMA 或重结合；`cos_tab_t` 向量 load 在 4 行/4 列间复用，`tmp` 从 512 B 栈帧以 `ldp q` 读取。
2. **省略首项 `+ 0.0`**：标量 oracle 首项为 `0.0 + b0*c0`；汇编直接令累加器 = `b0*c0`。两者唯一可能的差异是当全部项为负零乘积时中间零的符号（`+0.0 + (-0.0) == +0.0`），而后续传播只影响 ±0 符号；经 `fdiv`、`fcvtas`、饱和窄化与 clamp 后写入 i16 均为 `0`。含 ±0、NaN、Inf、异常 `cos_tab` 的对拍测试与 2600 组 C 差分试验均为 0 差异。
3. **量化/舍入/钳制**：每行 8 个 u8 quant 经 `ldr d` + `ushll` 逐级展宽 + `ucvtf.2d` 得到 4 个 f64x2，随后 `fdiv.2d`（IEEE 正确舍入）→ `fcvtas.2d`（round to nearest, ties away from zero，对应 Rust `f64::round()`）→ `sqxtn`/`sqxtn2` 饱和窄化 f64→s32→s16 → `smax`/`smin` 以 i16 有符号钳制 `[-1023, 1023]`。`fcvtas` 对 NaN 产生 0、对 ±Inf/越界饱和，随后饱和窄化 + i16 clamp 与 Rust `(x).round().clamp(-1023.0, 1023.0) as i16` 一致（含 quant=0 的 ±Inf/NaN 情况）。
4. **Zigzag 向量化**：8 行系数以 8 个 `q` 寄存器（128 B）拆成低/高两个 64 B 表；静态偏移表提供每个输出 i16 的 `(2*ZZ[i], 2*ZZ[i]+1)` 字节偏移；`tbl` 四寄存器查表对越界索引返回 0，低半表直接用偏移、高半表用 `v18 - 0x40`（8-bit 回绕后低索引越界返回 0），再用 `orr` 合并，每 16 B 输出 6 条指令，替代原标量 gather 循环。
5. **循环完全展开**：`.macro DCT_PEEL / DCT_STEP / DCT_QUANT_ROW / DCT_ZZ_CHUNK` 展开 7 步内循环与 8 段 zigzag，消除内层分支/计数开销并暴露足够 ILP；外层 2 组行/列仍保留短循环。

### 3.3 可核对的理论依据与外部资料

- Arm AAPCS64：`x0–x15` caller-saved，`x19–x30`/`v8–v15`（低 64 位）callee-saved，栈 16 B 对齐；本内核只触碰 caller-saved 寄存器与私有栈帧。
- Arm 指令语义：`FCVTAS`（向量，nearest ties away）、`SQXTN/SQXTN2`（有符号饱和抽取窄化）、`TBL`（越界索引结果 0，最多 4 个连续表寄存器）。
- JPEG T.81：8×8 二维 DCT-II 基矩阵、量化表与 zigzag 顺序（`jpeg.rs` 的 `cos_tab` 与 Annex K 量化表沿用原实现；渐进式扫描结构未变）。
- IEEE 754 / Rust `f64::round`：默认 round-to-nearest-even 的 `fmul/fadd/fdiv`，量化舍入显式采用 ties-away-from-zero 的 `fcvtas`，与 Rust `round()` 一致；`clamp`/`as i16` 的 NaN/越界语义由饱和窄化与 i16 clamp 等价实现。
- 循环展开/调度：Arm Compiler 优化指南指出小定长循环完全展开可消除计数/分支开销并暴露流水线并行；本实现仅展开内层定长 8 步循环，未改变浮点运算顺序。

## 4. 精确性验证（实际运行）

环境：macOS arm64（Apple M2 Pro，Darwin 25.3.0），`rustc 1.99.1 (58cf8f9c3 2026-10-13)`，`cargo 1.99.1`，Apple clang 17.0.0，`zig 0.16.0`；`--locked --offline --profile desktop-dev`；基线 `origin/main` `516af838c`。

| 检查 | 结果 |
| --- | --- |
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib` | **80 passed / 0 failed**（含新增 `dct8x8_quantize_zigzag_matches_scalar_on_edges_ties_and_nonfinite_inputs`，覆盖 256 组边界/NaN/Inf/±0/quant 0..255 与 64 组异常 `cos_tab` 对拍标量） |
| `cargo test ... -p futureox-design-native-accel --tests` | lib 80 + `leak_accounting` 1 + `pixel_composite_simd` 3 + `raster_oracles` 1，**全部通过** |
| `cargo test ... -p futureox-design-formats --lib` | **37 passed / 0 failed**（`jpeg::` 2 项含新增固定字节回归：长度 1173、FNV-1a `9357b52ba46fe5e7`） |
| `cargo test ... -p futureox-design-kernel --lib export_formats` | **12 passed / 0 failed**（JPEG/WebP/TIFF 导出与质量路径） |
| `node scripts/check-native-memory-safety.mjs` | **PASSED**（ASan + UBSan，含 DCT 特殊值/quant=0/空指针冒烟） |
| `node scripts/verify-native-accel-cross.mjs --require-zig --json` | **187/187 目标构建通过，0 skipped**（含新 `.S` 与 `surface_ops_simd.c` 的 host/Zig AArch64 asm-dispatch `-Werror` 编译） |
| `node --test scripts/verify-native-accel-cross.test.mjs scripts/check-native-memory-safety.test.mjs` | **6/6 passed** |
| `node scripts/check-repo-contracts.mjs`；`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | **0 violations；28/28 passed** |
| `cargo check ... -p futureox-design-formats --lib --target wasm32-unknown-unknown` | **通过**（WASM 标量路径未受影响） |
| `rustfmt --edition 2024 --check`（修改的 3 个 Rust 文件）；`git diff --check` | **通过** |
| 独立 C oracle 差分 harness（临时，未提交）编译 C NEON 回退 + 汇编 + 标量 oracle | **2600 组 0 差异**（JPEG 整数块 2000 组 + 特殊值 300 组 + 异常 cos/quant 300 组，含 ±0/NaN/±Inf/1e300/quant=0），同时核对汇编与 C NEON 回退一致；另以 `-DFUTUREOX_HAVE_AARCH64_ASM` 验证分发入口 2600 组 0 差异；32,400 块基准夹具逐块 memcmp 0 差异；非 16 B 对齐 `out_zz`（2 B 对齐）输出一致且哨兵未被踩踏 |
| 渐进式 JPEG 字节对拍（临时，未提交） | 基线（origin/main C NEON）与候选（AArch64 汇编）生成的 **24/24 个 512/1024/1080p × 4 内容 × q80/q100 JPEG 逐字节 `cmp` 一致**；示例 SHA256：1080p photo q80 `d4007948d8cfe38df64c3d0a82ba1a97297f375a5078f2c5468d637f34c4fed8`，1080p ui q100 `a42a088b041c2e39d66a4c905576b4d304a745ffc4c1a3a68d941803bff7aa5b`（双构建完全相同）；ABBA 8 轮所有输出 FNV-1a 均一致 |
| Zig AArch64 Linux 交叉链接 | 临时 `dct_parity_bench` 经 `zig cc -target aarch64-linux-gnu` 链接为 ELF AArch64 可执行文件成功（未在 Linux 实机运行） |

> 注：`node scripts/check-ratchets.mjs` 在当前基线已有 18 项既有违规（如若干文件行数预算与前端/其他 crate 计数，均不在本 PR 修改文件内；本 PR 新增/修改文件均未触发新违规）。

## 5. 基准结果（Apple M2 Pro，ABBA 交替、同机空闲）

### 5.1 直接 DCT 内核基准（32,400 块，标准亮度量化表 q80，JPEG 整数块 [-128,127] 伪随机夹具）

临时 C 基准在同一进程内交替测量基线 C11 NEON 与 AArch64 汇编，每轮 ABBA 反序，11 轮取中位数；计时前/后逐块 memcmp 校验 0 差异；CPU 与 wall 中位数吻合（±0.002 ms）。3 次独立进程结果：

| 运行 | C11 NEON 基线中位（ms / ns·块⁻¹） | AArch64 汇编中位（ms / ns·块⁻¹） | 加速比（wall/CPU） |
| --- | ---: | ---: | ---: |
| 1 | 5.177 / 159.78 | 4.052 / 125.06 | **1.278×** |
| 2 | 5.176 / 159.75 | 4.059 / 125.28 | **1.275×** |
| 3 | 5.175 / 159.72 | 4.044 / 124.81 | **1.280×** |

与既有 Wave2 报告（标量 6.757 ms → C11 NEON 5.271 ms，1.28×）相比，本汇编在 C11 NEON 基础上再提速约 **1.28×**（相对标量参考约 **1.6–1.7×**）。

### 5.2 完整 `encode_progressive_jpeg` 端到端（ABBA，4 次运行 × 每次 5 轮中位数）

基线二进制来自 `origin/main` `516af838c` 的同源码构建；候选来自本分支；顺序 B-C-C-B-C-B-B-C，同一确定性夹具（示例代码生成），q80 与 q100，检查每次输出长度与 FNV-1a 完全一致（所有 24 个夹具基线/候选 FNV 相同）：

| 夹具 | q | 基线中位 (ms) | 汇编候选中位 (ms) | 加速比 | 降幅 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 512×512 flat | 80 | 3.788 | 3.334 | 1.136× | 12.0% |
| 512×512 flat | 100 | 3.793 | 3.341 | 1.135× | 11.9% |
| 512×512 ui | 80 | 4.459 | 3.950 | 1.129× | 11.4% |
| 512×512 ui | 100 | 5.261 | 4.732 | 1.112× | 10.1% |
| 512×512 photo | 80 | 4.494 | 3.945 | 1.139× | 12.2% |
| 512×512 photo | 100 | 10.501 | 9.958 | 1.054× | 5.2% |
| 512×512 noise | 80 | 10.899 | 10.237 | 1.065× | 6.1% |
| 512×512 noise | 100 | 12.837 | 12.398 | 1.035× | 3.4% |
| 1024×1024 flat | 80 | 15.187 | 13.340 | 1.138× | 12.2% |
| 1024×1024 flat | 100 | 15.137 | 13.255 | 1.142× | 12.4% |
| 1024×1024 ui | 80 | 17.489 | 15.514 | 1.127× | 11.3% |
| 1024×1024 ui | 100 | 20.307 | 18.403 | 1.103× | 9.4% |
| 1024×1024 photo | 80 | 17.560 | 15.391 | 1.141× | 12.4% |
| 1024×1024 photo | 100 | 41.830 | 39.707 | 1.053× | 5.1% |
| 1024×1024 noise | 80 | 43.380 | 40.886 | 1.061× | 5.7% |
| 1024×1024 noise | 100 | 52.975 | 50.442 | 1.050× | 4.8% |
| 1920×1080 flat | 80 | 30.064 | 26.161 | 1.149× | 13.0% |
| 1920×1080 flat | 100 | 29.902 | 26.216 | 1.141× | 12.3% |
| 1920×1080 ui | 80 | 33.836 | 30.434 | 1.112× | 10.1% |
| 1920×1080 ui | 100 | 38.745 | 35.145 | 1.102× | 9.3% |
| 1920×1080 photo | 80 | 34.175 | 30.434 | 1.123× | 10.9% |
| 1920×1080 photo | 100 | 82.422 | 78.106 | 1.055× | 5.2% |
| 1920×1080 noise | 80 | 85.535 | 81.484 | 1.050× | 4.7% |
| 1920×1080 noise | 100 | 104.772 | 100.403 | 1.044× | 4.2% |

结果与第 2 节剖析一致：典型低/中熵渐进式导出（flat/UI/photo q80）获得 **10%–13%** 端到端降幅；高熵/高成本熵编码占主导的场景（photo/noise q100、noise q80）仍有 **3.4%–6.1%** 降幅且无回归。

## 6. 诚实验证边界与后续空间

- 仅在 macOS Apple Silicon（M2 Pro）原生运行了 AArch64 汇编路径与基准；iOS/Linux/Android AArch64 仅完成 Zig 交叉编译（Linux 额外交叉链接通过），未在真实 Linux/Android/iOS 设备或 Windows ARM64 MSVC（走未改动的 C11 NEON 回退）运行；x86 AVX/SSE2/scalar 路径未修改、未重测。
- 实测针对确定性合成夹具（flat/UI/photo/noise）与随机 JPEG 整数块，未包含真实照片/超大图或 Electron 实窗导出 E2E；渐进式 JPEG 是 `export_formats.rs` 的 opt-in 选项（默认 `image` crate JPEG 路径未变），不对默认导出或 GUI 帧率作外推结论。
- 剩余热点：块准备循环内 RGB→YCbCr + f64 填充约占典型 1080p 渐进式编码 22%–26%；DC+AC 熵编码占约 23%–32%（q80 UI/photo/flat）至 72%–73%（q100/噪声）。此外，DCT 量化前将 u8 量化表转换为 binary64 目前每块重复 8 行 × 12 条向量指令；独立探针显示若由调用方预准备 `quant_d`（需跨平台新增 API/回退）内核还可再降约 7%（约 9 ns/块，端到端约 2%–3%），本 PR 为控制跨平台 API 扩散未纳入，留作后续候选。

## 7. 引用（已抓取/检索核验）

- Arm AAPCS64（Procedure Call Standard for the Arm 64-bit Architecture）：<https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst>
- Arm C Language Extensions（ACLE）：<https://arm-software.github.io/acle/main/acle.html>
- Arm Architecture Reference Manual：`FCVTAS (vector)` — <https://support.arm.com/documentation/ddi0487/md/-Part-C-The-AArch64-Instruction-Set/-Chapter-C7-A64-Advanced-SIMD-and-Floating-point-Instruction-Descriptions/-C7-2-Alphabetical-list-of-A64-Advanced-SIMD-and-floating-point-instructions/-C7-2-74-FCVTAS--vector->
- Arm A64 Instruction Set：`TBL (Table vector lookup)` — <https://support.arm.com/documentation/ddi0602/2026-09/SIMD-FP-Instructions/TBL--Table-vector-lookup->
- Arm Neon Programmer Guide（Permutation / TBL / SQXTN 说明）：<https://support.arm.com/documentation/102159/0400/Permutation---Neon-instructions>
- Arm Compiler 优化指南（Loop unrolling / Instruction scheduling）：<https://developer.arm.com/documentation/102654/0100/Overview-of-optimizations>；<https://developer.arm.com/documentation/102699/0100/Optimizing-with-assembly>
- ITU-T Recommendation T.81（JPEG 标准官方页）：<https://www.itu.int/rec/T-REC-T.81/en>
- W3C JPEG / JFIF 页面（T.81 PDF 与渐进式 JPEG 说明）：<https://www.w3.org/Graphics/JPEG/>
- Rust `f64::round`（halfway away from zero）：<https://doc.rust-lang.org/std/primitive.f64.html#method.round>
- IEEE 754 舍入规则（nearest ties-even / ties-away / signed zero / NaN）：<https://en.wikipedia.org/wiki/IEEE_754>
