# C/C++ 库复用、C++17 内核与 AArch64 汇编扩展 · 2026-12-23

## 1. 调研结论（多 agent 并行只读分析）

基线为 `origin/main` `50df0c585`，已排除当时全部 open PR 认领的路径。

### 1.1 仓库已有的 C/C++ 资产

- **自研原生加速库** [`design-native-accel`](../../design-studio/crates/design-native-accel/build.rs)：C11（CPU 特性、位图扫描/Base64/JSON 空白、PNG unfilter、SHA-1/SHA-256、平台 mmap/DMA-BUF/Android 字体、surface/HEVC DCT）、C++17（像素混合、颜色矩阵、颜色转换、双线性/缩放/模糊转置、空间索引/视差 SIMD、图像 mipmap、着色器辅助）与 7 个 AArch64 `.S` 单元；均采用 Rust scalar/WASM 回退 + 逐位差分测试。新增源文件自动纳入 `frontend/design-desktop` 构建指纹；`wasm32` 不读取 `csrc/**`。
- **已链接的 C/C++ 外部库**：mimalloc（各原生可执行文件全局分配器）、libdeflate（FIG/PDF zlib 解压）、FreeType（`splash-glyph` 字体栅格化）、SQLite（本地工作区）、macOS/iOS CoreText/CoreGraphics/CoreFoundation/IOSurface 与 `libcompression`（现有 LZ4 raw block）、Windows DirectWrite、可选 CUDA `preview_q12.cu`。
- **离线/锁定约束**：仓库 `vendor/` 只有三个补丁 Rust crate（`moxcms`、`flo_curves`、`ttf-parser`）；`--locked --offline` 下新增第三方 C/C++ registry 依赖需要引入 vendored 源码、锁文件、许可证清单与 Windows/Linux/macOS 交叉验证。直接替换 pure-Rust 编解码器还会改变压缩字节或数值舍入，不符合精确输出要求。因此本 PR **不新增第三方依赖**，优先复用已链接的 `libcompression` 并把明确可逐位验证的 Rust 热点下沉到 C++17/AArch64 汇编。
- **候选筛选**：三个并行调研分别覆盖原生加速缺口、C/C++ 库可用性、Rust 侧可下沉内核与基准。最终选择“图像行转换（含 PNG 16 位）、Figma 实测线性渐变稠密场、已有 `libcompression` LZ4 传输扩展”三项：均文件冲突为 0、行为有明确定义、可做 differential/ASan 验证、且不需要新依赖。其他候选（raster 扫描线、大 JSON number 状态机、rational blur、byte compositing、shadow linear）因边界更复杂或风险更高留待后续 PR。

## 2. 改动

### 2.1 新 C++17 + AArch64 汇编图像行内核

- 新增 [`csrc/image_row_simd.hpp`](../../design-studio/crates/design-native-accel/csrc/image_row_simd.hpp)、[`csrc/image_row_simd.cpp`](../../design-studio/crates/design-native-accel/csrc/image_row_simd.cpp)、[`csrc/aarch64_image_row_kernels.S`](../../design-studio/crates/design-native-accel/csrc/aarch64_image_row_kernels.S)、[`src/image_row_simd.rs`](../../design-studio/crates/design-native-accel/src/image_row_simd.rs)：
  - `futureox_cpp_simd_rgb8_to_rgba8`、`futureox_cpp_simd_ga8_to_rgba8`、`futureox_cpp_simd_gray8_to_rgba8`：纯字节复制/常量 alpha 填充；AArch64 汇编使用 `ld3/ld2/ld1` + `st4`（16 像素/次），C++ 保留 NEON/SSSE3（运行时 CPU 特性分派）/SSE2/标量尾部。
  - `futureox_cpp_simd_u16be_to_native`：大端 16 位 PNG 样本 → 本机 `u16`；AArch64 汇编 `rev16`（8 样本/次），C++ NEON `vrev16q_u8`、x86 `_mm_slli/srli_epi16` 交换字节。
  - `futureox_cpp_simd_rgba8_to_rgba16be`：RGBA8 → 16 位大端 `(v * 257)` 等价字节复制；AArch64 汇编 `zip1/zip2`（16 字节输入 → 32 字节输出），C++ NEON/x86 SSE2 回退。
- 接入：
  - [`design-model/src/image_rows.rs`](../../design-studio/crates/design-model/src/image_rows.rs)：`write_srgb8_row` 的 RGB/GrayscaleAlpha/Grayscale 分支与 16 位 PNG 样本 BE→u16 转换改走安全包装；`wasm32` 使用同文件 Rust scalar 参考。
  - [`design-kernel/src/export.rs`](../../design-studio/crates/design-kernel/src/export.rs)：PNG 8→16 位转码展开改走 `rgba8_to_rgba16be`，输出字节与 `(u16::from(channel) * 257).to_be_bytes()` 完全一致。

### 2.2 C++17 Figma 实测线性渐变稠密场内核

- 新增 [`csrc/figma_gradient_simd.hpp`](../../design-studio/crates/design-native-accel/csrc/figma_gradient_simd.hpp)、[`csrc/figma_gradient_simd.cpp`](../../design-studio/crates/design-native-accel/csrc/figma_gradient_simd.cpp)、[`src/figma_gradient_simd.rs`](../../design-studio/crates/design-native-accel/src/figma_gradient_simd.rs)。
- [`design-kernel/src/figma_gradient.rs`](../../design-studio/crates/design-kernel/src/figma_gradient.rs) 的 `Coordinates::dense_field` 在 native 目标上由 C++ 内核按行写入 `[t, noise, 0, 0]`：保持原 8 个方向的 binary32 运算顺序（`-ffp-contract=off`/`/fp:precise`）、原 dither 表索引、非有限参数拒绝与分配错误文本；`wasm32` 保留原 Rust `parameter_grid` 路径。输出与原有 `at(x,y)` 逐像素参考已有 `to_bits()` 全量对拍测试覆盖，并新增 native 内核的 8 方向/边界/非有限差分测试。

### 2.3 复用已有 Apple `libcompression` C 库（LZ4 线协议/场景包）

- [`design-native-accel/src/lib.rs`](../../design-studio/crates/design-native-accel/src/lib.rs) 新增 `macos_lz4raw_compress_prepend_size`，复用已链接的 `compression_encode_buffer(LZ4_RAW)` 并写入与 `lz4_flex::compress_prepend_size` 相同的 4 字节小端原长前缀。
- [`design-kernel/src/protocol.rs`](../../design-studio/crates/design-kernel/src/protocol.rs) 新增 `compress_lz4_prepend_size`（macOS/iOS ≥1024 字节走 C 库，其它目标/失败回退 `lz4_flex`）；`encode_ops_frame` 与 [`design-kernel/src/gpu/packet.rs`](../../design-studio/crates/design-kernel/src/gpu/packet.rs) 的 `compress_scene_packet` 改走共享入口。解码端、尺寸收缩门控、错误路径与线协议格式不变；现有 protocol roundtrip、corrupt frame、GPU packet LZ4 几何往返测试均通过。

### 2.4 构建/验证清单更新

- [`build.rs`](../../design-studio/crates/design-native-accel/build.rs)：新 header/translation unit 加入 `rerun-if-changed`、C++/汇编 archive 编译列表（汇编 archive 保持在 C/C++ archive 之后）。
- [`scripts/verify-native-accel-cross.mjs`](../../scripts/verify-native-accel-cross.mjs)、[`scripts/verify-native-accel-cross.test.mjs`](../../scripts/verify-native-accel-cross.test.mjs)、[`scripts/check-native-memory-safety.mjs`](../../scripts/check-native-memory-safety.mjs)：登记新单元/头文件、汇编单元与 AArch64 汇编分发消费者、更新 portable unit 计数断言；[`tests/native_memory_smoke.cpp`](../../design-studio/crates/design-native-accel/tests/native_memory_smoke.cpp) 增加行内核与渐变场边界/非有限/哨兵测试。

## 3. 实际验证结果（2026-12-23，本机 macOS arm64）

环境：Darwin 24.5.0 arm64，rustc 1.99.1，Apple Clang 17.0.0，Rosetta 2 可用；Zig 未安装。所有 Cargo 命令加 `--locked --offline --profile desktop-dev`。

| 检查 | 结果 |
| --- | --- |
| `cargo test -p futureox-design-native-accel --tests` | **通过**：lib `91 passed`；integration `leak_accounting` 1、`pixel_composite_simd` 3、`raster_oracles` 1 全部通过（含新增 `image_row_simd` 4 项、`figma_gradient_simd` 2 项） |
| `cargo test -p futureox-design-model --lib image_rows` | **通过**：10 passed（PNG 行/带/window/16 位/管理色彩路径） |
| `cargo test -p futureox-design-kernel --lib protocol::tests` | **通过**：7 passed（含 libcompression LZ4 帧往返/损坏帧拒绝） |
| `cargo test -p futureox-design-kernel --lib figma_gradient::` | **通过**：2 passed（全方向/矩阵/尺寸/采样相位逐位对拍） |
| `cargo test -p futureox-design-kernel --lib export::png_depth` | **通过**：4 passed（PNG 8/16 位深度往返） |
| `cargo test -p futureox-design-kernel --lib gpu::packet` | **通过**：31 passed（含场景 LZ4 压缩往返） |
| `cargo check --target wasm32-unknown-unknown --lib -p futureox-design-native-accel -p futureox-design-model -p futureox-design-kernel` | **通过**（退出码 0；验证所有 `cfg(target_arch = "wasm32")` 回退路径） |
| `node scripts/check-native-memory-safety.mjs` | **PASSED**：ASan+UBSan 覆盖全部 portable C/C++ 单元（含新 C++ 单元）与扩展 smoke harness；空指针/零长度/哨兵/越界检查通过 |
| `node --test scripts/verify-native-accel-cross.test.mjs scripts/check-native-memory-safety.test.mjs` | **6 passed, 1 skipped**（skip 项为 Zig 未安装；host C/C++ `-Werror` 编译、汇编单元与分发消费者、MSVC ARM64 NEON 头文件规则均通过） |
| x86_64 Rosetta C++ harness | **通过**：`arch -x86_64` 运行 `image_row_simd.cpp` 与 `cpu_features.c`，对 0..599 全部长度 + BE16/RGBA16BE 逐字节对拍（输出 `x86 parity OK`）；`figma_gradient_simd.cpp` x86_64 `-Wall -Wextra -Werror` 语法编译通过 |
| 宿主 Clang `-Wall -Wextra -Werror` 单编译 | `image_row_simd.cpp` 在 `-arch arm64` / `-arch x86_64` 均通过 |
| `node scripts/check-repo-contracts.mjs` | **PASSED**（0 violations） |
| `node scripts/check-ratchets.mjs` | **PASSED**：15 ratchets held or fell，file line budgets respected |
| `git diff --check` | **通过** |
| `python3 design-studio/scripts/test_build_web.py` | 24 项中 22 项通过；2 项失败断言 `design-kernel/src/font/local_sources.rs` 与 `source_bitmap_pixels.rs` 存在，但这两个文件在基线与当前 checkout 均不存在，与本次 diff 无关（未修改该测试/脚本） |

## 4. 未运行/未验证范围与诚实边界

- 未运行 Zig 六目标交叉编译（本机无 `zig`）；未在 Windows MSVC/ARM64、Linux、Android、iOS 真机或真实 x86/AVX2 机器上运行；x86 仅通过 Rosetta 2 的 SSE2/SSSE3 路径与源码编译检查，未验证 AVX2/AVX-512（本次未新增 AVX2 内核）。
- 未做 Electron/GPU 实窗帧时、CPU 端到端耗时或微基准对比；上述结论只声明测试通过、逐位对拍与回退/安全边界，不声称端到端加速比。
- 未新增第三方 C/C++ 库或 Cargo 依赖；未改 `docs/verification/README.md`（该文件被 open PR #5537 认领，留待合入后统一登记）。
- `build_web.py` 的两个基线失败与未安装 Zig 的跳过项均保持可见，不纳入本 PR 的修复范围。
