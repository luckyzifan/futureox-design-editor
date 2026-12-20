# C/C++、汇编与共享着色器继续扩容（2026-12-20）

基线：`origin/main` `75e5a8f01`。分支：`perf/c-cpp-asm-shader-expansion-1220`。仅改隔离 worktree，不改 `main`。本 PR 与 #4231 不重复：不触碰其颜色矩阵 SIMD、移动端绑定、GLSL 生成器/`vector.glsl`、显示采样或 `byte-box-scan` 改动。

## 实现

1. **C11：JSON 前导空白 SIMD 扫描**
   - `design-native-accel/csrc/simd_scan.c` 新增 `futureox_simd_json_whitespace_prefix`：64 字节 NEON、AVX2/SSE2（运行时派发）及标量尾部，仅把 `0x20/0x09/0x0A/0x0D` 计为 JSON 空白。
   - `design-native-accel/src/lib.rs` 提供 `json_whitespace_prefix` 包装与 `scalar_json_whitespace_prefix`；WASM 保持标量路径。
   - `design-runtime/src/large_json.rs` 的流式空白跳过改走该扫描器，保持 `fill_buf` / `advance` 的原有边界与错误语义。
2. **C++17：紧致 RGBA32F 像素表面的精确 2×2 mip 下采样**
   - 新增 `csrc/image_mipmap_simd.hpp/.cpp` 与 `src/image_mipmap_simd.rs`：`futureox_cpp_simd_mipmap_byte_tight` 与 `linear_tight`，NEON 与 x86 SSE2 四通道向量路径、非有限输入逐像素标量精确回退。
   - 保持 `design-color::image_mipmap` 冻结的求和顺序、byte 域 `quantized_byte` 二次 scale/round 的非有限分支、ties-to-even 与 NaN/Infinity 位；`image_mipmap.rs` 仅在紧致表面上调用，偏移/WASM 继续走 Rust 标量参考。
   - 手工实现不依赖 MXCSR/libm 的 ties-to-even 舍入；alpha 及其余所有通道与标量逐位一致。
3. **AArch64 汇编：GPU 上传脏区首尾差异扫描**
   - 新增独立 `csrc/aarch64_diff_kernels.S`（不改 #4212/#4213 编辑的 `aarch64_kernels.S`），实现 `futureox_asm_aarch64_first_mismatch` 与 `last_mismatch_end`：64/16 字节 NEON 差异检测 + 单块字节定位，严格保持 `diff_span_4b` 的 first/end 语义。
   - `gpu_buffer_simd.cpp` 在 `FUTUREOX_HAVE_AARCH64_ASM` 时派发到汇编叶子，其余目标保持 NEON C++ 或 x86 路径；`build.rs` 与 `verify-native-accel-cross.mjs` 将新单元纳入 host/Zig 全目标 `-Werror` 检查。
   - `native_memory_smoke.cpp` 与 `check-native-memory-safety.mjs` 纳入新 C++ mipmap 单元与 JSON 空白扫描。
4. **共享着色器：前缀求解复用已加载前缀对**
   - `frontend/design-client/src/kernel/gpu/texture-prefix.wgsl` 新增 `prefixSumAt`，使 `prefixValueAt` 只读 sum 字段；`prefixRational` 复用 `afterCenter.sum - middle.sum` 作为 `pixel`；`prefixSolve`/`prefixSolveRgb` 复用 `center`/`before`/`after` 加载结果计算中心与两端 tap，不再重复调用 `prefixValueAt` 或读取 moment 字段。
   - 所有整数算术、分支与 `prefix_round_ratio` 调用保持不变；`prefix-scan64.test.mjs` 增加源约束断言，naga 校验组合后的 WebGPU 前缀着色器并生成 MSL/HLSL/SPIR-V。

## 已运行验证

环境：macOS arm64，Node 24.12.0，Rust 1.99.1，Zig 0.16.0，Chrome headless ANGLE SwiftShader WebGL2。

| 命令/范围 | 结果 |
| --- | --- |
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib` | 47 passed（含 JSON 空白扫描、AArch64 汇编 diff 路径） |
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-color --lib` | 52 passed（含 9 个 mipmap 测试与特殊位逐位对照） |
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-runtime --lib` | 55 passed（large_json 29 项含跨缓冲边界/流式索引） |
| `cargo check --locked --offline --profile desktop-dev --target wasm32-unknown-unknown -p futureox-design-color -p futureox-design-runtime` | 通过 |
| Rosetta x86_64 SSE2 临时 harness：mipmap byte/linear 1×1..11×11 | 完全逐位一致 |
| `node scripts/check-native-memory-safety.mjs`（ASan+UBSan） | 通过（含新 mipmap C++ 单元/空白扫描） |
| `node --test scripts/verify-native-accel-cross.test.mjs scripts/check-native-memory-safety.test.mjs` | 6 passed；`--require-zig` 105 checks；host 与 Zig 六目标/新 cpp/新 .S `-Werror` 通过 |
| Vitest：prefix-rgb-resolve/filter-source-window/texture-prefix-scan/tight-bound/linear + prefix-scan64 | 5 files / 68 tests passed |
| `node --test frontend/design-client/src/kernel/gpu/prefix-scan64.test.mjs` | 7 passed（含新增前缀复用源约束） |
| 独立 naga 30.0.1 校验组合后的 `texture-prefix.wgsl` + WGSL parse/validate + MSL/HLSL/SPIR-V | 通过 |

## 未运行/未验证范围

- 没有真实 GPU（Metal/D3D12/Vulkan/WebGPU）执行或帧时间；着色器修改只验证到源约束、naga 编译与前端单测，未做硬件像素对拍。
- AArch64 diff 汇编运行覆盖 host arm64 的 Rust 单测；未在 Linux/Android arm64 实机运行（仅 Zig 交叉编译）。
- x86 mipmap 只在 Rosetta SSE2 临时 harness 运行；未在真实 x86_64/Win/Linux 运行，也未运行 AVX2/AVX-512（新 mipmap 未用 AVX2）。
- 未测 C11 空白扫描的性能收益；未做整机大文档启动/流式索引计时；未跑 Electron 实窗、Windows/Linux 安装包或完整 workspace 测试。
- 未修改 C#/其他语言范围；本次按请求集中在 C、C++、AArch64 汇编与 WGSL。
