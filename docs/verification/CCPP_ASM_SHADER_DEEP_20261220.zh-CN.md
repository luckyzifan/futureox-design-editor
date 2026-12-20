# C11 / C++17 / AArch64 汇编 / WGSL-GLSL 深度热路径扩展验证记录（2026-12-20）

## 1. 目标与非重复边界

本次变更在不与 `origin/main` 及当前在途 PR（`#4258`、`#4231`、`#4202`、`#4282`、`#4263`–`#4267`）重复的前提下，将四个底层语言栈扩展到新的生产渲染与解析热路径，同时严格遵循 `AGENTS.md` 中的精确渲染（0 ULP / 0 字节偏差）、`-ffp-contract=off` / `/fp:precise`、fail-closed 边界校验与诚实验证边界。

### 明确避免重复与排除项

- **已由在途 PR 承担、本次不碰**：
  - `#4258` / `#4278`：C11 JSON 空白扫描（`simd_scan.c`）、C++17 Mipmap 2×2 精确下采样（`image_mipmap_simd`）、AArch64 `aarch64_diff_kernels.S`（`gpu_buffer_simd.cpp`）、`texture-prefix.wgsl` 相邻读取复用。
  - `#4231`：C++17 3×4 颜色矩阵（`pixel_simd.cpp`）、`generate-rational-glsl.py` 与 `vector.glsl`、`byte-box-scan.wgsl`。
  - `#4202`：CoreText / DirectWrite / fontconfig / Android NDK 字体匹配与渐变 LUT。
  - `#4282`：`design-raster`、`smart_guides/spacing.rs`、`component_updates`。
- **评估后确认不应迁出 Rust 的路径**：
  - `design-formats/src/lib.rs::png_crc32` 已通过 `crc32fast` 使用硬件 CRC32/PMULL/PCLMULQDQ。
  - `encode_f16` / `decode_f16` 当前仅服务 `design-kernel/src/wasm.rs`（WASM 显示编码），桌面原生路径直接使用 `Rgba32Float`/`Rgba8Unorm`。
  - x86_64 汇编不单独建 `.S` 文件（Windows MSVC x64 使用 MASM 且 Win64 ABI 与 SysV 不兼容），x86_64 AVX/AVX2/SSE4.1/SSE2 统一在 C11/C++17 中以运行时分发实现。

## 2. 四语言实现清单

| 语言层 | 新增 / 修改文件 | 承担的生产热路径与接入点 |
| --- | --- | --- |
| **C11** | [`png_filter_simd.h`](../../design-studio/crates/design-native-accel/csrc/png_filter_simd.h), [`png_filter_simd.c`](../../design-studio/crates/design-native-accel/csrc/png_filter_simd.c), [`png_filter_simd.rs`](../../design-studio/crates/design-native-accel/src/png_filter_simd.rs) | 1) **PDF PNG Predictor 10–15 逐行解滤波**（`None`/`Sub` 4 像素 Kogge-Stone SIMD 前缀加/`Up` 64B NEON & 32B AVX2/`Average` NEON `vhadd_u8` & SSE2 精确下取整/`Paeth` 首行 Sub 等价 + 4 通道无分支 `int16` SIMD；对非法滤波字节 `>4` 或畸形维度 fail-closed），接入 [`pdf.rs`](../../design-studio/crates/design-formats/src/pdf.rs) `png_unpredict`。<br>2) **IEEE-754 单位区间 `[+0.0, 1.0]` 指数极值位扫描**（64-float 展开 NEON `vmaxq_u32`/`vminq_u32`、AVX2、SSE4.1、SSE2 偏置比较 + `> 0x3F800000u` 提前退出），接入 [`box_line.rs`](../../design-studio/crates/design-kernel/src/effects/box_line.rs) `exact_line_by_exponents`。 |
| **C++17** | [`box_blur_simd.hpp`](../../design-studio/crates/design-native-accel/csrc/box_blur_simd.hpp), [`box_blur_simd.cpp`](../../design-studio/crates/design-native-accel/csrc/box_blur_simd.cpp), [`box_blur_simd.rs`](../../design-studio/crates/design-native-accel/src/box_blur_simd.rs) | 1) **精确 binary64 4 通道 RGBA 滑动盒式模糊**（`-ffp-contract=off`/`/fp:precise`，与 `filter_exact_edge_line::<CLAMP_EDGES, 4>` 0 ULP 位等价；ARM64 内部主循环转发 AArch64 汇编，NEON / x86_64 AVX 2 像素展开 / SSE2 / scalar 回退），接入 [`box_line.rs`](../../design-studio/crates/design-kernel/src/effects/box_line.rs) `filter_exact_edge_line`。<br>2) **无除法精确预乘 sRGB8 → RGBA32F 批转换**（`t = c*a + 128; (t + (t>>8)) >> 8`，对全部 65,536 对 `(c, a)` 与 `(c*a + 127) / 255` 位等价），接入 [`paint.rs`](../../design-studio/crates/design-kernel/src/paint.rs) 图像解码主路径。 |
| **AArch64 汇编** | [`aarch64_blur_pixel_kernels.S`](../../design-studio/crates/design-native-accel/csrc/aarch64_blur_pixel_kernels.S) | 独立 `.S` 单元（仅使用 AAPCS64 caller-saved 寄存器 `x0–x7`、`v0–v7`、`v16–v23`、`v28`、`v30–v31`，零栈帧）：<br>1) `futureox_asm_aarch64_box_blur_exact_rgba_interior`：2 像素软件流水展开，重叠 4 条 `fdiv.2d` 与严格顺序的 `fcvtl`/`fadd`/`fsub` 滑窗更新及 `fcvtn`/`stp q` 写出。<br>2) `futureox_asm_aarch64_premultiplied_srgb8_to_f32`：每轮 16 像素 `ld4` 解交错 + 无除法 `umull`/`add`/`ushr`/`shrn` 预乘 + 字节级 `zip1`/`zip2` 重交错（规避 `st4` 拆分）+ 精确补偿乘 `fmul`/`fmla`（`R_HI=0x3b808081`、`R_LO=0xaf7efeff`，0 次 `udiv`/0 次 `fdiv`）+ 线性 `stp q` 写出。 |
| **WGSL / GLSL 着色器** | [`coverage64.wgsl`](../../design-studio/crates/design-gpu-packet/shaders/coverage64.wgsl), [`dx12/coverage64.wgsl`](../../design-studio/crates/design-gpu/src/dx12/coverage64.wgsl), [`coverage64.glsl`](../../frontend/design-client/src/kernel/gpu/coverage64.glsl), [`prefix-int128.wgsl`](../../frontend/design-client/src/kernel/gpu/prefix-int128.wgsl), [`prefix-int256.wgsl`](../../frontend/design-client/src/kernel/gpu/prefix-int256.wgsl), [`certified-prefix.wgsl`](../../frontend/design-client/src/kernel/gpu/certified-prefix.wgsl) | 1) 消除 `coverage64`（WGSL / DX12 / GLSL）最后一块本地栈数组 `var words:array<u32,4>` 与动态 `vec4` 索引循环，改为纯寄存器 53×53→106 位 `vec4` 乘积与直线化移位/加减/舍入。<br>2) 展开 `prefix-int128.wgsl` 全部 128 位运算（`prefix_add`/`prefix_sub`/`prefix_neg`/`prefix_mul_u32`/`prefix_mul`/`prefix_shl`/`prefix_compare`/`prefix_high`）为寄存器 `.x/.y/.z/.w` 运算，零动态数组索引。<br>3) 在 `certified-prefix.wgsl` 与 `prefix-int256.wgsl` 中复用已加载的 `prefix_sub(afterCenter.sum, middle.sum)` 替代重复 GPU 存储读取 `prefixValueAt(base, x)`，缓存重复纹理系数读取，并展开 `prefixAnyLow` 与 `prefixRoundDyadic`。 |

## 3. 隔离单核 CPU 微基准实测（Apple Silicon arm64，无并发编译争抢）

在空闲宿主机上使用 `-O3 -ffp-contract=off` 编译独立测试程序，15 轮交替顺序取中位数，并在计时循环外执行 `memcmp` 零字节 / 零 ULP 精确比对（对照基线为已开启 `-O3` 自动向量化的同逻辑 C++ 参考实现）：

| 基准项 | 工作负载 | C++ `-O3` 参考实现 | 新增 C11 / C++17 / AArch64 ASM | 倍数 | 精确性 |
| --- | --- | ---: | ---: | ---: | --- |
| `png_unfilter_rows` (Sub) | 1024×1024 RGBA | 0.802 ms | 0.498 ms | **1.61×** | 0 字节差异 |
| `png_unfilter_rows` (Up) | 1024×1024 RGBA | 1.845 ms | 0.166 ms | **11.09×** | 0 字节差异 |
| `png_unfilter_rows` (Average) | 1024×1024 RGBA | 5.887 ms | 1.550 ms | **3.80×** | 0 字节差异 |
| `png_unfilter_rows` (Paeth) | 1024×1024 RGBA | 8.829 ms | 6.752 ms | **1.31×** | 0 字节差异 |
| `f32_unit_exponent_bounds` | 16M floats (64×256K) | 18.547 ms | 1.287 ms | **14.41×** | 精确一致 |
| `box_blur_exact_rgba_f32` | 1024×2048 RGBA, r=15 | 5.032 ms | 4.700 ms | **1.07×** | 0 ULP 位精确 |
| `premultiplied_srgb8_to_f32` | 1920×1080 RGBA8 (41.5 MB) | 2.273 ms | 1.663 ms | **1.37×** (24.9 GB/s) | 65,536 全对 0 ULP |

> 注：以上数据属于**隔离原生内核 CPU 微基准**，用于验证新增内核的吞吐与精确性；未外推为完整 Electron 真机 GPU 帧率结论。

## 4. 已执行的验证与覆盖范围

### 原生多架构编译、内存安全与位精确性

- `node scripts/verify-native-accel-cross.mjs --require-zig`：通过，**115/115 目标构建成功（0 跳过）**（宿主机 `cc`/`c++`/`swiftc` + 6 个 Zig 交叉目标 `aarch64-macos`、`x86_64-macos`、`x86_64-linux-gnu`、`aarch64-linux-gnu`、`x86_64-windows-gnu`、`aarch64-windows-gnu`，含全部两套 AArch64 `.S` 与 `FUTUREOX_HAVE_AARCH64_ASM` `-Wall -Wextra -Werror`）。
- `node scripts/check-native-memory-safety.mjs`：通过（ASan + UBSan 覆盖全部 C11/C++17 单元，含 `png_filter_simd.c`、`box_blur_simd.cpp` 畸形输入与边界测试）。
- `node --test scripts/verify-native-accel-cross.test.mjs scripts/check-native-memory-safety.test.mjs`：**6/6 通过**。
- 三路独立位精确校验（全部 65,536 对 `(c, a)` + 尾部 1..33、PNG `bpp∈{1,3,4}` 全 5 种滤波、精确盒式模糊、单位指数扫描及非法值拒绝）：
  - 原生 Apple Silicon arm64（启用 `aarch64_blur_pixel_kernels.S`）：通过；
  - 原生 Apple Silicon arm64（禁用 ASM，纯 NEON C++ 回退）：通过；
  - Rosetta 2 `arch -x86_64`（x86_64 SSE2/AVX 路径）：通过。

### Rust / WASM / 真实 Apple Metal GPU / 前端与契约门禁

- `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib`：**51/51 通过**。
- `cargo test --locked --offline --profile desktop-dev -p futureox-design-formats --lib pdf::`：**8/8 通过**。
- `cargo test --locked --offline --profile desktop-dev -p futureox-design-kernel --lib -- effects:: paint::`：**72/72 通过**（1 ignored，0 failed）。
- `cargo test --locked --offline --profile desktop-dev -p futureox-design-gpu --test suite_gpu_shaders`：**12/12 通过**（含 `all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv` 与新增 `coverage64_and_prefix_shaders_keep_register_only_arithmetic_and_reuse_pairs`）。
- **真实 Apple Metal GPU 硬件 oracle 测试**（`--features hardware-tests`）：
  - `cargo test ... -p futureox-design-gpu --features hardware-tests --test coverage64 --test area`：**2/2 通过**（`coverage64_matches_independent_rational_oracle`、`area_program_matches_cpu_for_curves_holes_and_thin_negative_coordinates`）。
  - `cargo test ... -p futureox-design-gpu --features hardware-tests --test arithmetic --test rational_filter`：**2/2 通过**（`shader_arithmetic_matches_exact_rational_oracle`、`shader_rational_filter_matches_exact_oracle`）。
- 隔离特性与 WASM 编译检查：
  - `cargo check ... -p futureox-design-kernel --lib --no-default-features`：通过；
  - `cargo check ... -p futureox-design-native-accel -p futureox-design-formats -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown`：通过；
  - `cargo check ... -p futureox-design-gpu --lib`：通过。
- 前端与 GLSL 生成器校验：
  - `coverage64.glsl` 与 `design-studio/scripts/generate-rational-glsl.py` 精确字节匹配；`generate-bounded-sampling-glsl.py --check` 与 `generate-certified-rational-glsl.py --check` 通过；
  - `node --test frontend/design-client/src/kernel/gpu/prefix-scan64.test.mjs`：**6/6 通过**；
  - `vitest run`（`certified-prefix-upload`、`texture-prefix-scan`、`texture-prefix-window`、`binary-coverage`）：**49/49 通过**；
  - `bun run --cwd frontend/design-client test:render-contracts`：**129/129 通过**；
  - `bun run --cwd frontend/design-mcp test`：**249/249 通过**；
  - `node scripts/check-repo-contracts.mjs`：**0 违规**；
  - `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：**28/28 通过**；
  - `node scripts/check-ratchets.mjs`：**15 项棘轮及文件行数上限全部通过**。

### 诚实验证边界（未执行项）

- 未运行完整桌面 Electron GUI E2E 或 Windows DX12 / Linux Vulkan / AVX2 真机硬件执行（x86_64 路径已通过 Zig 交叉编译 + Rosetta 2 x86_64 SSE2 实测验证；DX12 HLSL SM 5.1 / Vulkan SPIR-V 1.3 已通过 `naga` 跨后端编译验证；Metal 已通过真机 Apple M2 GPU 硬件 oracle 验证）。
