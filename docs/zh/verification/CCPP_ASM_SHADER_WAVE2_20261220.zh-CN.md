# C / C++ / AArch64 汇编 / WGSL-GLSL 着色器第二批热路径下沉验证报告（2026-12-20）

## 1. 范围与去重审计

本批次（Wave 2）严格以 `origin/main`（`0df91b427521234f53dcd4368cb85cc7f3d3b43e`）为基线，经逐一核对全部 48 个在途开放 PR（包含 Wave 1 `#4302` 及 `#4303`、`#4298`、`#4282`、`#4258`、`#4231`、`#4202`、`#4263`–`#4267` 等），确保零重复、零冲突文件：

- **独立 C11 / C++17 / AArch64 `.S` 编译单元**：新增 `surface_ops_simd.{h,c}`、`bilinear_tint_simd.{hpp,cpp}`、`aarch64_resample_tint_kernels.S`，不修改既有 `aarch64_kernels.S`、`pixel_simd.cpp`、`spatial_simd.cpp` 或 Wave 1 的 `png_unfilter_simd.c` / `blur_pixel_simd.cpp` / `aarch64_blur_pixel_kernels.S`。
- **零冲突着色器集合**：覆盖尚未被任何在途 PR 触及的四组着色器——`sampling.{wgsl,glsl}`、`certified-rational.{wgsl,glsl}`、`byte-tent-prefix-scan.wgsl`、`byte-tent-prefix-resolve.wgsl`（未触及 Wave 1 已改动的 `coverage64` / `prefix-int128` / `prefix-int256` / `certified-prefix`）。
- **严格精确性守则（0 ULP / 0 byte 差）**：
  - `design-native-accel/build.rs` 为 C11 编译单元显式增加 `-ffp-contract=off`（MSVC 为 `/fp:precise`），并在 `surface_ops_simd.c` 添加 `#pragma STDC FP_CONTRACT OFF`，禁止 FMA 收缩破坏 0-ULP 比特一致性。
  - 所有 AArch64 汇编与 SIMD 路径均保留 Rust 标量真值语义（包括 `-0.0` 规范化、`NaN` 透传、`da <= 0.0` 原样保留、精确 `rgba8_quantized` RNE 舍入与边界钳制）。
  - 所有调用方在 `--no-default-features` 及 `wasm32-unknown-unknown` 下均回退到等价纯 Rust 标量实现。

## 2. 四大支柱落地清单

| 支柱 | 新增 / 改造核心文件 | 下沉算子 | 接入生产调用点 |
|---|---|---|---|
| **1. C11 SIMD** | `design-studio/crates/design-native-accel/csrc/surface_ops_simd.{h,c}`<br>`design-studio/crates/design-native-accel/src/surface_ops_simd.rs` | 1. `futureox_simd_surface_alpha_all_finite_f32x4`（16 像素展开 NEON `vld4q_u32` / AVX2 / SSE2 有限性快扫）<br>2. `futureox_simd_shadow_alpha_tint_row_f32x4`（NEON `vld1q_dup_f32`/`ld1r` 仅加载 4B alpha，跳过 12B 无用 RGB）<br>3. `futureox_simd_rgb24_block_is_flat` & `futureox_simd_rgb24_fill_block`（无分支 24B 行块检测与填充）<br>4. `futureox_simd_dct8x8_quantize_zigzag_f64`（预转置 `cos_tab_t` + 按输出频率 `u` 向量化精确 binary64 DCT-II + NEON `frinta.2d` / 精确 Sterbenz 舍入量化 + Zigzag） | `design-kernel/src/renderer/linear_shadow.rs::color`<br>`design-formats/src/jpeg.rs::jpeg_roundtrip_flat_blocks` & `encode_progressive_jpeg` |
| **2. C++17 SIMD** | `design-studio/crates/design-native-accel/csrc/bilinear_tint_simd.{hpp,cpp}`<br>`design-studio/crates/design-native-accel/src/bilinear_tint_simd.rs` | 1. `futureox_cpp_simd_bilinear_certified_rgba_f32`（4 通道精确 binary64 认证双线性采样 + 4-bit `certified_mask`）<br>2. `futureox_cpp_simd_bilinear_row_certified_f32x4`（整行批量认证双线性采样 + 不透明度缩放 + `retry_flags`）<br>3. `futureox_cpp_simd_apply_tint_f32x4`（`Normal` / `PlusLighter` `tint_atop` + 可选融合精确 RNE `rgba8_quantized`） | `design-color/src/blend.rs`（`sample_bilinear_texels`、`Surface::sample_linear` / `sample_linear_row` / `sample_linear_unit_span` / `sample_linear_clamped_span` / `apply_tint`）<br>`design-kernel/src/renderer/painter.rs`（backdrop 捕获与解析循环，文件总行数 4566 ≤ 4568 棘轮预算） |
| **3. AArch64 汇编** | `design-studio/crates/design-native-accel/csrc/aarch64_resample_tint_kernels.S` | 1. `futureox_asm_aarch64_bilinear_row_certified_f32x4`（零栈帧纯 caller-saved 叶子函数，`fcvtl`/`fcvtl2` + 严格非 FMA `fmul`/`fadd` + `fabs`/`fmax` + `fcvtn`/`cmeq`/`uminv`）<br>2. `futureox_asm_aarch64_apply_tint_normal_f32x4`（2 像素展开 `Normal` `tint_atop` + 融合 `fcmlt`/`fcmgt`+`bsl`+`frintn`+`fdiv` 精确 RNE 量化） | 由 `bilinear_tint_simd.cpp` 在 `FUTUREOX_HAVE_AARCH64_ASM` 下自动分发 |
| **4. WGSL / GLSL 着色器** | `design-gpu-packet/shaders/sampling.wgsl` & `frontend/.../sampling.glsl`<br>`design-gpu-packet/shaders/certified-rational.wgsl` & `frontend/.../certified-rational.glsl`<br>`frontend/.../byte-tent-prefix-scan.wgsl`<br>`frontend/.../byte-tent-prefix-resolve.wgsl`<br>`design-gpu/tests/wave2_shader_contracts.rs` | 1. `sampling.{wgsl,glsl}`：展开 `bsPositiveWeighted` 动态索引与 `if(term==1/2/3)` 阶梯为 `bsWeightedLane` 直接调用；向量化 `bsWindowed` / `bsBilinearWithWeights` / `bsBilinear` 非有限值检测<br>2. `certified-rational.{wgsl,glsl}`：`(-k, +k)` 对称抽头配对，Q48 系数加载与范围校验减半（约 -50% 系数采样）<br>3. `byte-tent-prefix-scan.wgsl`：双缓冲 ping-pong 共享内存扫描（6 KiB）+ 寄存器常驻进位，每 256 像素块 `workgroupBarrier()` 由 **19 次降至 10 次**<br>4. `byte-tent-prefix-resolve.wgsl`：复用中心点 `mid = btPrefix(...)`（-25% 存储读取）；`btByte` 用 f32 初值估商 + 2 次精确 64 位整数校验消除 8 轮二分循环 | WebGPU / 原生 wgpu（Metal / DX12 / Vulkan）及 WebGL2 采样、有理滤波与前缀盒式模糊管线 |

## 3. 空闲 CPU 微基准（Apple Silicon arm64，`-O3 -ffp-contract=off`，15 轮交替中位数）

独立对比基准程序与标量 C++17 `-O3 -ffp-contract=off` 真值同进程交替测量（同时验证 0 ULP / 0 byte 比特一致）：

| 基准项 | 标量参考中位数 | Wave 2 SIMD / ASM 中位数 | 加速比 | 说明 |
|---|---:|---:|---:|---|
| `alpha_all_finite_1080p` | 0.910 ms | **0.639 ms** | **1.42×** | C11 NEON `vld4q_u32` 16 像素展开，约 51.9 GB/s |
| `shadow_alpha_tint_1080p` | 1.519 ms | **1.096 ms** | **1.38×** | C11 NEON `vld1q_dup_f32` (`ld1r`) 跳过未用 RGB，约 60.5 GB/s |
| `rgb24_flat_blocks_1080p` | 1.660 ms | **0.338 ms** | **4.90×** | C11 NEON 无分支 24B 行块平坦检测 |
| `dct8x8_quantize_32400blk` | 6.757 ms | **5.271 ms** | **1.28×** | C11 预转置 `cos_tab_t` + NEON `frinta.2d`，约 162 ns/块 |
| `bilinear_row_certified_1024x1024` | 25.135 ms | **9.377 ms** | **2.68×** | AArch64 汇编精确 binary64 认证双线性行采样 |
| `apply_tint_normal_q0_1080p` | 2.525 ms | **1.569 ms** | **1.61×** | AArch64 汇编 2 像素展开 `Normal` `tint_atop` |
| `apply_tint_normal_q1_1080p` | 9.958 ms | **3.128 ms** | **3.18×** | AArch64 汇编融合 `Normal` `tint_atop` + 精确 RNE `rgba8_quantized` |

三端比特一致对拍（Apple Silicon 原生 AArch64 ASM、原生 AArch64 纯 NEON C++ 回退路径、Rosetta 2 `arch -x86_64` SSE2/AVX 路径）：全部 0 ULP / 0 byte 差异通过。

## 4. 已执行验证清单与结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| 6 平台交叉编译矩阵（含 `-Wall -Wextra -Werror` 与 2 个 `.S` 单元） | `node scripts/verify-native-accel-cross.mjs --require-zig` | **通过**（115/115 目标构建通过，0 跳过） |
| C/C++ 原生内存安全（ASan + UBSan） | `node scripts/check-native-memory-safety.mjs` | **通过**（覆盖所有 Wave 2 C11 / C++17 / ASM 入口） |
| 原生验证脚本单测 | `node --test scripts/verify-native-accel-cross.test.mjs scripts/check-native-memory-safety.test.mjs` | **通过**（6/6） |
| Rust 原生加速 & 颜色 & 格式 & 渲染单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib` / `-p futureox-design-color --lib` / `-p futureox-design-formats --lib jpeg::` / `-p futureox-design-kernel --lib -- linear_shadow::` | **通过**（53/53、52/52、1/1、2/2） |
| WGSL → GLSL 一致性生成器 | `python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check` & `generate-certified-rational-glsl.py --check` | **通过** |
| Naga 跨后端着色器编译（Metal MSL 2.1 / DX12 HLSL SM 5.1 / Vulkan SPIR-V 1.3）与契约 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-gpu --test suite_gpu_shaders` | **通过**（12 passed, 0 failed, 15 hardware-ignored） |
| **Apple Metal 真实 GPU 硬件真值测试**（`sampling.wgsl` + `certified-rational.wgsl`） | `cargo test --locked --offline --profile desktop-dev -p futureox-design-gpu --features hardware-tests --test sampling --test rational_filter` | **通过**（`shader_sampling_matches_exact_rational_oracle`、`shader_rational_filter_matches_exact_oracle` 均 0 ULP 通过） |
| **Apple Metal 真实 GPU 硬件真值测试**（`byte-tent-prefix-scan.wgsl` + `byte-tent-prefix-resolve.wgsl`） | `cargo test --locked --offline --profile desktop-dev -p futureox-design-gpu --features hardware-tests --test suite_gpu_shaders byte_tent_prefix_scan_and_resolve_match_exact_rational_oracle_on_metal` | **通过**（覆盖半径 `1, 3, 31, 512, 1920, 2048`、半值平局与越界透明偏移，逐字节 0 误差通过） |
| 特性关闭与 WASM 目标编译检查 | `cargo check ... -p futureox-design-kernel --lib --no-default-features`<br>`cargo check ... -p futureox-design-native-accel -p futureox-design-color -p futureox-design-formats -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown`<br>`cargo check ... -p futureox-design-gpu --lib` | **全部通过** |
| 前端着色器与渲染契约测试 | `bun run --cwd frontend/design-client test:render-contracts` 及 `byte-tent-prefix` / `byte-driver-lifetime` / `byte-shadow-stream` / `binary-coverage` Vitest | **通过**（129/129、108/108） |
| 仓库契约、棘轮与 MCP 测试 | `node scripts/check-repo-contracts.mjs`<br>`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`<br>`node scripts/check-ratchets.mjs`<br>`bun run --cwd frontend/design-mcp test` | **全部通过**（0 违规、28/28、15/15 棘轮通过、249/249） |

## 5. 诚实验证边界声明

- 本次实测在 macOS Apple Silicon（arm64）主机完成，涵盖原生 arm64、Rosetta 2 x86_64、ASan/UBSan、Zig 6 平台交叉编译、Naga MSL/HLSL/SPIR-V 后端验证以及 **Apple Metal 真实 GPU 硬件真值测试**。
- 尚未在真实 x86_64 AVX2 物理机、Linux/Windows 原生桌面环境、或完整打包后的 Electron 端到端实时交互帧率基准下运行；上述指标仅反映已执行的单元、微基准、交叉编译与 Apple Metal 硬件真值测试结果。
