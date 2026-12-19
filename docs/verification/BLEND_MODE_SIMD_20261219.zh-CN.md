# 常见非 Normal 混合模式的 C++17 SIMD 合成 · 2026-12-19

## 范围与修订

- 基线：`origin/main` `bf6cb442e`。候选：本 worktree 的分支 `perf/simd-blend-modes-20261219`（同一基线加本 PR；实现提交见分支历史）。
- 平台：Apple M2 Pro、macOS 26.3 (25D125)、arm64，Rust 1.99.1，profile `desktop-dev`，`-ffp-contract=off`。基准运行时主机 load average 约 4–8，绝对毫秒数有噪声，故用交替顺序与多轮中位数比较。
- 本文只声明文中列出的命令实际运行的范围。所有性能数字都是 1024×1024 的 CPU 合成微基准，**不是** Electron 实窗帧时、GPU 时间或端到端 FPS。

## 改动

| 位置 | 改动 |
| --- | --- |
| [`csrc/pixel_simd.cpp`](../../design-studio/crates/design-native-accel/csrc/pixel_simd.cpp)、[`csrc/pixel_simd.hpp`](../../design-studio/crates/design-native-accel/csrc/pixel_simd.hpp) | 新增 `futureox_cpp_simd_composite_over_mode_f32x4` 与 `..._masked_f32x4`。NEON 用 `vld4q_f32`/`vst4q_f32`，x86_64 SSE2 用 `_mm_loadu_ps` + `_MM_TRANSPOSE4_PS`；其余 native 目标使用同文件内的 portable scalar 逐像素路径。每 4 个像素一组计算，尾部用标量。所有加载都是非对齐安全加载（`Pixel` 只有 4 字节对齐）。 |
| [`src/pixel_simd.rs`](../../design-studio/crates/design-native-accel/src/pixel_simd.rs) | 新增 FFI 声明、稳定的 `BLEND_MODE_*: u32` 标签、`blend_mode_code(BlendMode) -> Option<u32>`，以及 `composite_pixels_over_mode` / `composite_pixels_over_mode_masked`。包装函数把支持的标签交给 C++；C++ 标出不能证明逐位一致的四像素组（`retry_flags`，`dst` 保持原值），包装函数对标记像素调用 Rust `over_mode`。每 1024 像素一个块，用栈上的 1024 字节 retry 缓冲，不新增堆分配。 |
| [`src/lib.rs`](../../design-studio/crates/design-native-accel/src/lib.rs) | 重导出上述两个包装函数和 `blend_mode_code`；`BLEND_MODE_*` 常量通过 `pixel_simd` 模块公开。 |
| [`src/blend.rs`](../../design-studio/crates/design-color/src/blend.rs) | `Surface::composite_unmasked`：支持的模式经现有 `paint_rows` 并行入口调用 native（小区域仍走串行循环）；`Surface::composite`：支持的模式沿用 Normal 的 256 项 mask 缓冲逐 row 调用 masked native，mask 闭包仍是每个像素恰好一次、行主序；其余模式（Normal 的既有优化、Hue/Saturation/Color/Luminosity、unknown、color-dodge/color-burn/soft-light）完全保留原来的 Rust 路径。 |
| [`src/blend_simd_tests.rs`](../../design-studio/crates/design-color/src/blend_simd_tests.rs) | Surface 层的逐位对拍：各支持模式、opacity 1/0.73、mask 0/部分/1、1..20 宽的尾部、任意起始位置与 clip、非有限输入、mask 回调顺序、串行/并行一致性；未覆盖模式仍走标量。native-accel 侧也有直接内核测试（长度 1..20/大块、对齐偏移、非有限值、未知标签返回 false 且不改 `dst`）。 |

支持的模式（标签与 `csrc/pixel_simd.cpp` 的 `FutureoxBlendMode` 一致）：

| 标签 | 模式 | 标量参考公式要点 |
| --- | --- | --- |
| 1 | multiply | `b * s` |
| 2 | screen | `(b + s) - (b * s)` |
| 3 | overlay | `b <= 0.5 ? (2*b)*s : 1 - (2*(1-b))*(1-s)` |
| 4 | darken | `min(b, s)` |
| 5 | lighten | `max(b, s)` |
| 6 | hard-light | 条件看 `s <= 0.5`，其余同上 |
| 7 | difference | `abs(b - s)` |
| 8 | exclusion | `(b + s) - (2*b)*s` |
| 9 | linear-burn、plus-darker | `max((b+s)-1, min(min(b,s), 0))`；两者故意共用标签 |
| 10 | linear-dodge | `b > 1 || s > 1 ? b+s : min(b+s, 1)` |
| 11 | plus-lighter | 直接对预乘通道 `src' + dst`（任一 >1 时保留加法结果，否则 `min(...,1)`），alpha 为 `min(sa+da, 1)`；不经过 `blend_rgb` |

`color-dodge`、`color-burn`、`soft-light` 本轮保持标量并在最终范围说明中列出；`Normal` 仍走原来的 `composite_pixels_over_normal*` 内核；Hue/Saturation/Color/Luminosity/unknown 也保持标量。

## 精确性不变量

- 参考语义是 [`design-foundation/src/pixel.rs`](../../design-studio/crates/design-foundation/src/pixel.rs) 的 `over_mode`、`Pixel::rgb()` 与逐通道公式；`blend.rs` 的调用形状不变：未掩码是 `over_mode(dst, src.opacity(opacity), mode)`，掩码是 `over_mode(dst, src.opacity(opacity * mask(x,y)), mode)`。C++ 掩码路径按同样的 `opacity * mask` 先算 alpha，再乘 `src` 的四个通道。
- 所有表达式保持 Rust 的操作数结合顺序（例如 `2. * b * s` 是 `(2*b)*s`，`src * (1-da) + sa * da * mixed + dst * (1-sa)` 是先加前两项再加第三项）。C++ 用分开的向量乘/加/减，构建已有 `-ffp-contract=off`，没有 FMA，也没有近似倒数指令。
- alpha 语义逐位复刻：`src.a <= 0` 返回 `dst`，`dst.a <= 0` 返回已按 opacity 缩放的 `src`；`rgb()` 在 `a <= 1e-10` 时返回 0，否则分量除以 alpha（`a == 1` 且 RGB 有限的快速路径与除以 1 对所有有限值逐位相同）；`a == NaN` 时比较为假、走除法，与 Rust 相同。PlusLighter 在早退判断之后、`blend_rgb` 之前单独走 `over_mode` 的加法分支。
- `min`/`max`：Rust 的 `f32::min/max` 对带符号零的取舍不保证跨目标一致。向量辅助函数用显式比较/选择与 NaN-ignoring 选择复现 `minNum/maxNum`；遇到 `a == b` 但位模式不同（±0 并列）时把当前四像素组标记为 retry，C++ **不写**该组并令 `retry_flags[i..i+4] = 1`。若任一输出通道非有限（NaN、±Inf、溢出），同样标记 retry。Rust 包装函数只对标记像素重新调用 `over_mode`，从真正的原始 `dst` 计算，因此这些像素与 Rust 标量逐位一致（NaN 位模式也由同一 Rust 实现决定）。
- 长度、尾部、对齐：Rust 包装函数取 `min(dst.len(), src.len())`（masked 再取 mask 长度）；C++ 只读写 `count` 范围内的像素，4 像素向量循环之后的尾部走标量逐像素，同样有 retry 机制。`Surface` 继续负责 clip/任意起始位置和行步长，原生函数只处理传入的等长切片。测试覆盖 1..20 及 1030/4099 长度、4 字节对齐偏移与前后哨兵。
- 并行与 mask 顺序：`composite_unmasked` 的 native 分支仍调用同一个 `paint_rows`，所以大区域会像原来一样分带并行；`composite` 的 masked native 分支完全复用 Normal 的 256 项 mask 缓冲填充方式，闭包逐像素按行主序触发一次，顺序与旧标量循环一致。测试用 4096×64 的 overlay 对比强制串行与默认并行结果，并对 1/5/17/257/300 宽度核对回调序列。
- wasm32：`blend_mode_code` 在该目标返回 `None`，`Surface` 继续走原有标量循环；FFI 声明只在非 wasm32 编译，包装函数在 wasm32 有返回 `false` 的空桩，不引用 native 符号。
- 未覆盖的模式不会进入新 native 分支：`blend_mode_code` 只映射上表并让 `plus-darker` 复用 linear-burn 标签；测试确认 Hue 等返回 `None`，未知标签调用 native 包装函数返回 `false` 且 `dst` 未变。

## 测试与结果（2026-12-19，本 worktree）

运行的命令（`--profile desktop-dev`，`--locked --offline`，均未跑 Electron/GPU 套件）：

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`：**45 passed**。新增 `cpp_simd_blend_modes_match_scalar_for_tails_alpha_and_opacity`、`cpp_simd_masked_blend_modes_match_scalar_for_masks_and_tails`、`cpp_simd_blend_modes_fall_back_to_scalar_for_nonfinite_values`、`cpp_simd_blend_mode_codes_only_cover_supported_modes`、`cpp_simd_blend_modes_accept_four_byte_aligned_buffers`。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib`：**51 passed**。新增 `blend::blend_simd_tests` 下的 `native_blend_modes_match_scalar_for_tails_alpha_and_clipping`、`masked_native_blend_modes_preserve_mask_order_and_values`、`uncovered_modes_remain_on_the_scalar_reference_path`、`native_blend_modes_match_scalar_for_nonfinite_inputs`、`native_unmasked_blend_rows_match_serial_and_parallel_results`。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`：成功。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib --target wasm32-unknown-unknown`：成功（wasm32 仍编译旧的标量路径）。
- 交叉语法/对象检查：`clang++ -target x86_64-apple-darwin -std=c++17 -ffp-contract=off -fsyntax-only -I csrc csrc/pixel_simd.cpp` 成功，`-O3 -c` 也成功生成 x86_64 Mach-O object；arm64 同口径语法与对象检查也成功。另用临时 C++ harness（未提交）把同一 `pixel_simd.cpp` 的 SSE2 内核与同文件 C++ scalar port 对比，在 Rosetta 下运行 **36,080 个像素检查通过**（含 1..40 尾长、masked/unmasked、1/0.73/0 opacity、有限扩展值与特殊值）；C++ scalar port 本身已由 arm64 上的 Rust `over_mode` 逐位对拍测试覆盖。**没有安装 x86_64 Rust 标准库，所以未在 x86_64 上跑 Rust 测试/cargo test，未在真实 x86_64 主机的原生环境验证。**
- `node scripts/check-repo-contracts.mjs`：通过（`PASSED: all repository contract checks succeeded (0 violations)`）；`node scripts/check-ratchets.mjs`：通过（15 ratchets held or fell，file line budgets respected）。

测试输入覆盖：随机有限预乘输入（HDR > 1、负值、扩展范围、alpha 0/±0、1e-12/1e-10/1e-8、1、半透明、负 alpha、极大/极小有限值）、opacity 1/0.73/0、mask 0/部分/1、多个尾长度与裁剪区域、NaN/±Inf/NaN payload 等非有限值、非有限 opacity/mask，以及未覆盖模式和未知标签。逐位比较忽略双侧同为 NaN 时的 payload（与仓库既有 `assert_f32x4_bits_eq` 口径一致），其余所有位（包括 -0.0）严格比较。

## 基准数据（1024×1024，opacity 0.73，CPU 单进程合成微基准）

方法：复用 lead 的临时 `design-studio/crates/design-color/examples/measure_blend.rs`（未跟踪，不在本次提交中）。基线二进制是同一输入下预先构建的 `.local/perf-mixed-20261219/measure_blend-base`（sha256 `4dd7e1a1…8a7de04`），候选是本 worktree 用相同 profile 构建的 `design-studio/target/desktop-dev/examples/measure_blend`（sha256 `e803fbe3…6f6c540`）。每个模式每轮以全新进程测 10 次重复的平均毫秒；7 轮中交替候选/基线先后顺序（每轮顺序对调），取每轮平均值的**中位数**。下表为 `base → cand` 中位数与倍数：

| 模式 | 基线 ms | 候选 ms | 加速比 |
| --- | ---: | ---: | ---: |
| multiply | 3.207 | 0.717 | 4.48× |
| screen | 3.567 | 0.875 | 4.08× |
| overlay | 6.009 | 0.894 | 6.73× |
| darken | 3.231 | 0.860 | 3.76× |
| lighten | 3.243 | 0.888 | 3.65× |
| hard-light | 7.049 | 0.885 | 7.96× |
| difference | 3.323 | 0.732 | 4.54× |
| exclusion | 3.348 | 0.775 | 4.32× |
| linear-burn | 3.190 | 1.142 | 2.79× |
| linear-dodge | 3.011 | 0.896 | 3.36× |
| plus-lighter | 1.461 | 0.657 | 2.22× |

同一轮、同一二进制里未接入的模式（仍是旧标量路径）作为对照：color-dodge 0.99×、color-burn 0.96×、soft-light 0.97×、hue 1.01×、unknown 0.97×（均在噪声范围内，没有变快也没有明显回退）。原始每轮样本与汇总保存在 worktree 的 `.local/perf-mixed-20261219/blend-simd-bench-results.json`（本地未跟踪）。这些数字是矢量算术替换标量逐像素循环的吞吐收益，**不能**当作 Electron 画布帧时间或 GPU 合成开销的证明。

## 未覆盖 / 不做的事

- `color-dodge`、`color-burn`、`soft-light` 本轮不接入原生内核，保持 Rust 标量；`Hue`/`Saturation`/`Color`/`Luminosity`、unknown、`Normal` 同样保持原路径（Normal 仍用已有 SIMD 内核）。
- 未在真实 x86_64 主机或 x86_64 Rust 测试目标上运行正式测试；只有交叉编译/语法/对象检查和 Rosetta 下的临时 SSE2 harness（与 C++ scalar port 对比，不含 Rust `over_mode`）。portable scalar 分支在本机不会实例化（本机是 NEON），其逐像素函数被 NEON 内核尾部路径测试覆盖，但没有以独立目标运行整条 scalar 架构路径。
- 没有测 wasm32 的运行时行为/性能，只做了 wasm32 `cargo check`；没有跑真实 Electron、GPU、导出/PNG 端到端验收，也没有做 masked 的单独基准（masked 只有逐位对拍和 mask 顺序测试）。
- 未改 `measure_blend.rs`，也未把它纳入提交；它是 lead 的临时基准。

参考资料（只作语义与 SIMD 写法的公开背景，没有复制外部代码）：[W3C Compositing and Blending Level 1](https://www.w3.org/TR/compositing-1/)、[Skia SIMD design](https://skia.googlesource.com/skia.git/+/cd7f03597475ea423aa819bdae03996b26874dd5/site/dev/contrib/simd.md)、[Agner Fog optimization manuals](https://www.agner.org/optimize/)。
