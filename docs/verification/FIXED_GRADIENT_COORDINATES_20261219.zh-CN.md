# 固定渐变 locate 跳过未使用的仿射坐标映射 · 2026-12-19

## 范围与修订

- 基线：`origin/main` `edafa9229`。候选：本 worktree 的分支 `perf/fixed-gradient-locate-20261219`（同一基线加本提交；提交 hash 见分支历史）。
- 平台：Apple M2 Pro、macOS 26.3 (25D125)、arm64，Rust 1.99.1，profile `desktop-dev`（opt-level=1，LTO off）。基准运行时主机 load average 约 12–35（同机并行构建），绝对毫秒数噪声较大，故用交替进程、每轮中位数再取中位数比较。
- 本文只声明文中列出的命令实际运行的范围。性能数字全部是 1024×800 的 **CPU 单函数微基准**，**不是** Electron 实窗帧时、GPU 时间或端到端 FPS。
- 背景资料（仅用于确认“固定渐变直接使用 device 参数，仿射局部坐标不参与结果”的方向，以及常量除法的背景；不参与实现与验证）：Skia [`SkGradientShader.cpp`](https://chromium.googlesource.com/skia/+/063675ba374cb520fe58bbcdaf5afeea0aa0ad60/src/effects/gradients/SkGradientShader.cpp)、Granlund & Montgomery [Division by Invariant Integers using Multiplication](https://gmplib.org/~tege/divcnst-pldi94.pdf)。

## 改动

| 位置 | 改动 |
| --- | --- |
| [`paint.rs`](../../design-studio/crates/design-kernel/src/paint.rs) | `GradientCoordinates::locate` 的固定渐变分支改为调用 `FixedGradient::gated_parameter(device, &inverse, projection.as_ref())`，不再每像素先做 `inverse.point(device)`、投影与 `local.finite()`；非固定渐变分支保持原公式原样。顺带把该文件里一处既有的 `use rotated_window::{...}` 按 rustfmt 规范为无花括号（纯格式）。该文件从 3641 行减到 3640 行，仍满足 ratchet。 |
| [`fixed_gradient.rs`](../../design-studio/crates/design-kernel/src/fixed_gradient.rs) | 新增 `FixedGradient.inverse_limit`（`#[serde(skip)]`，不改变 wire shape）、`inverse_device_limit(&Transform)` 与 `#[inline] gated_parameter(device, &Transform, Option<&PaintProjection>)`。`new` 在固定系数构造成功后保存该 limit。`parameter` 的舍入、整数算术与 limiter 完全未动。 |
| [`paint/tests.rs`](../../design-studio/crates/design-kernel/src/paint/tests.rs) | 新增旧公式逐位对拍与边界测试（见下）。 |

## 精确性不变量

修改前的 `locate` 对**所有**渐变先做：`point = inverse.point(device)`；`local = projection.map_or(point, |p| p.point(point))`；`if !local.finite() { return None; }`。之后固定渐变使用 `f64::from(fixed.parameter(device))`，非固定渐变才把 `local` 转成 `uv`、经过 `paint_inverse` 与 `gradient_t`。也就是说固定渐变里 `point`/`local` 的**唯一**用途就是有限性 gate。

旧逻辑在固定渐变分支返回 `None` / 拒绝的情形与旧 gate：

- `offsets.is_empty()` 先返回 `None`；这条判断保持原位。
- 构造期 `matrix.inverse_composed(bounds)?` 已拒绝非有限矩阵并保证返回的逆矩阵 6 个系数全部有限（快路径逐项 `is_finite`，回退路径也检查），`FixedGradient::new` 在 `values` 非有限时返回 `Err` 而不是 `Option::None`。因此通过构造的正常输入不会带非有限 inverse 系数。
- 固定渐变只在 `active_paint_projection().is_none()` 时构造；`with_projection(Some)` 也会把 `fixed_gradient` 清成 `None`。所以正常固定渐变路径里 `projection` 必为 `None`、`local == point`。唯一可能让旧代码返回 `None` 的是 `inverse.point(device)` 非有限：device 是 NaN/±Inf，或有限 device 在仿射乘法/加法中溢出成 ±Inf/NaN。
- 对防御性直接构造出来的非有限 inverse 系数，`inverse_device_limit` 返回 NaN；任何绝对值比较都不成立，因此必走原 gate（`point` 非有限时仍为 `None`）。

有限性证书（用于在方形内跳过免用的 `inverse.point`）：

- 令 M 为 inverse 六个系数绝对值的最大值（构造保证全部有限）。若 M == 0，则对任意有限 device，`inverse.point` 恒为 (0, 0)（非有限 device 的绝对值比较失败，仍走回退），limit = `f64::MAX`。
- 否则 `L = min((f64::MAX / 64) / M, f64::MAX)`；除法溢出成 Inf 时取后者。对任意 `|device.x|, |device.y| ≤ L`：每个积 `|m_i * device| ≤ f64::MAX/64 · (1+2^-53)`，两次加法后的部分和与结果 `< 3/64 · f64::MAX · (1+ε) < f64::MAX`，所以两个点坐标必有限，旧 gate 必通过。若除法溢出而 L 被钳到 `f64::MAX`，则 M < 1/64，乘积 ≤ `f64::MAX/64`，同样有限。
- `gated_parameter` 只在 `projection.is_none() && |device.x| ≤ L && |device.y| ≤ L` 时省略 `inverse.point`；其余任何情形（包括 `|device|` 超过方形但旧 gate 仍可能成功、NaN/±Inf、防御性的非有限 inverse）都逐字执行原来的 `point`、投影、`.finite()` gate，再调用同一个 `parameter(device)`。因此没有任何旧代码返回 `None` 而被新代码接受的输入，也没有成功路径的数值或 f32 bit 变化。
- 固定分支返回 `Option<f32>`（来自原 `parameter(device)` 的 `f32` 再 `f64::from`）；`spread_parameter`、`partition_point`、重合 stop 规则、linear/radial/angular/diamond 的 `gradient_t`、`gradient_sampling_axes`、`phase_field`、预算/错误与 host policy 都没有改。
- `FixedGradient` 的序列化形状不变：`inverse_limit` 是 `#[serde(skip)]`，wire 上仍只有 `bits` 与 `words`（既有测试核对 `values` 不出现、`words` 存在）。`gated_parameter` 是 `pub(crate)`，不新增公开 API。

## 测试与结果（2026-12-19，本 worktree）

命令均在 worktree 根目录执行（`--profile desktop-dev`，`--locked --offline`，未跑 Electron/GPU 套件）：

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib paint`：**95 passed; 0 failed; 0 ignored**（1328 filtered out；0.33 s）。包含下面 4 个新增 `paint::tests` 测试以及其他名称/模块路径含 `paint` 的单测。
- `cargo test ... --lib -- paint::tests::gradient_locate_matches_legacy_for_fixed_and_general_paths paint::tests::gradient_parameters_and_grid_match_legacy_bits paint::tests::fixed_gradient_inverse_domain_limit_matches_legacy_gate_boundaries paint::tests::fixed_gradient_certified_samples_skip_the_affine_mapping fixed_gradient::tests::nonfinite_inverse_coefficients_never_certify_the_affine_gate`：**5 passed**（0.52 s）。
- `cargo test ... -p futureox-design-kernel --test gradient_3881_3876`：**4 passed**（0.01 s）。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib`：成功（仅既有 3 个 warning：`CachedTextSpan` private-interface、`patch_damage_with_fonts`/`resolved_material_damage` dead-code）。
- `node scripts/check-repo-contracts.mjs`：`PASSED: all repository contract checks succeeded (0 violations)`。
- `node scripts/check-ratchets.mjs`：`PASSED: 15 ratchets held or fell, file line budgets respected`（`paint.rs` 3640 ≤ 3641）。
- `rustfmt --edition 2024 --config skip_children=true --check design-studio/crates/design-kernel/src/paint.rs design-studio/crates/design-kernel/src/paint/tests.rs design-studio/crates/design-kernel/src/fixed_gradient.rs`：通过。

新增测试覆盖：

- `gradient_locate_matches_legacy_for_fixed_and_general_paths`：17 个 fixture（linear 角度 0/37.5/220、repeat/reflect、radial、angular、diamond，以及 linear 的 identity/rotate/non-uniform/skew transform 和另外三种 kind 的 transform 版本）× 4 个 device→paint 矩阵（单位、平移、旋转、非均匀/斜切）× 4 个 bounds（含负坐标与 ±40000 的远 bounds；远 bounds 走一般路径）× 2 个 size；对 bounds 外围像素网格以 6 个亚像素偏移逐点比较旧公式与 `locate` 的 stop 索引和 `f32` 位，并额外覆盖 `±32768`、`±100000` 有限大坐标与 NaN/±Inf device。测试断言 sweep 同时覆盖了 fixed 与 general 两条路径。
- `gradient_parameters_and_grid_match_legacy_bits`：上述 fixture × 3 个 rect/矩阵/size 组合 × 5 个 sample offset，逐 f32 bit 比较 `gradient_parameters` 与旧公式参考，并把 `gradient_sampling_grid` 的返回逐 bit 对拍；空 stops 时两条路径都为 `None`/`-1`。
- `fixed_gradient_inverse_domain_limit_matches_legacy_gate_boundaries`：用 composed-inverse fallback 构造 inverse=diag(1e10)、size=1e10 的固定渐变（angle 90/0 使对应轴系数为 0，允许把大坐标送到 inverse 溢出边界而不先让整数分子溢出）：1e297 超过证书方形但旧 point 仍有限 → 新旧都成功且 bit 相同；1e299 使 point 非有限 → 新旧都 `None`；NaN/±Inf device → 都 `None`。并直接用 `inverse_device_limit` 检查多个 inverse（含 1e10、`f64::MIN_POSITIVE`、全零）方形边界角点映到有限点，且 NaN/Inf 系数返回 NaN。
- `fixed_gradient_certified_samples_skip_the_affine_mapping`：白盒地把 `inverse` 改成 NaN 后，证书方形内的样本结果不变（证明热路径确实不再读取它，旧公式此时会拒绝）；方形外样本仍走原 gate 并被拒绝。
- `nonfinite_inverse_coefficients_never_certify_the_affine_gate`（`fixed_gradient::tests`）：`parameter(device)` 有限，但从非有限 inverse 算出的 limit 为 NaN，`gated_parameter` 仍为 `None`。

未运行/不可用的相关 target：`gradient_grid` 与 `far_gradient_axes` 在 `design-studio/crates/design-kernel/Cargo.toml` 中**没有**声明为 `[[test]]`（该包 `autotests = false`）；`cargo test ... --test gradient_grid --test far_gradient_axes --test gradient_3881_3876` 报 `error: no test target named 'gradient_grid' in 'futureox-design-kernel' package`（文件存在于 `tests/` 但未注册），故按“若这些 target 可用”跳过，未声称通过。

## 基准数据（1024×800，CPU 单函数微基准）

方法：临时 example `design-studio/crates/design-kernel/examples/zz_tmp_fixed_gradient_bench.rs`（未提交，用后删除）。夹具为 `kind=linear`、angle 0、pad、2 stops（#000000→#ffffff）、identity matrix、size 1024×800；对照为同尺寸 radial（非固定路径，不应有收益）。每个进程先 warmup 3 次，再计时：grid/axes/radial 21 次、phase-field builder 9 次；输出 median 与所有样本、输出 FNV 摘要。基线二进制由同一 example 在临时 revert 两个生产文件到 `edafa9229` 后构建（sha256 `cde0c5a8…98f6e4`），候选二进制 sha256 `15a9733d…3f1f`；7 轮交替进程顺序，每轮取该二进制进程内 median，再取 7 个轮 median 的中位数：

| 用例 | 基线 ms | 候选 ms | 候选/基线 | 变化 | 摘要 |
| --- | ---: | ---: | ---: | ---: | --- |
| `gradient_sampling_grid` linear pad 1024×800 | 32.118 | 30.466 | 0.949× | **−5.14%** | 相同 `08139e52b2f8a325:3276800` |
| `gradient_sampling_axes` linear pad 1024×800 | 0.040 | 0.038 | 0.949× | −5.09% | 相同 `ec6bcb62c59f9b54:4100` |
| `gradient_sampling_grid` radial 1024×800（非固定对照） | 35.144 | 35.165 | 1.001× | +0.06% | 相同 `751c53457ef00345:3276800` |
| `phase_field::Builder` linear pad 1024×800 | 80.796 | 78.967 | 0.977× | −2.26% | 相同 `b74fde11ef48523d:1521664` |

解释与边界：本轮主机 load average 约 12–35，同一台机还跑着多个构建，所以基线 grid 32.1 ms 是审查原型在较空主机上 12.6–12.8 ms 的约 2.5 倍；绝对节省约 1.65 ms / 819200 像素 ≈ **2.0 ns/像素**，与原型约 2.0–2.1 ns/像素的绝对节省一致。radial 对照在噪声内（+0.06%），表示未改动路径没有可辨认回退。`phase_field::Builder` 省约 1.8 ms（约 −2.3%），低于审查原型在空载机上的约 5%。这些只是该夹具的 CPU 微基准，**不是 FPS**，也不代表真实 GPU/Electron 画布帧时；基准原始每轮样本与汇总保留在 worktree 的未跟踪路径 `.local/perf-fixed-gradient-20261219/bench-results.json`（不提交）。

初始未加 `#[inline]` 且按值传入 `Transform`/`Option<PaintProjection>` 的候选曾测得 grid 仅约 −0.8%；改为引用并按 `#[inline]` 内联后重测才有上表的约 −5%（说明这种逐像素调用的参数拷贝会吃掉大部分收益）。没有保留任何原型或临时 benchmark 源文件进提交。

## 未覆盖

- 未运行完整测试套件、Electron、真实 GPU、WASM 运行时或导出/PNG 对比；仅跑了上面列出的 CPU 单元/集成测试。WASM 目标未单独 `cargo check`（代码是纯 Rust 的 f64 比较与方法调用，没有平台条件编译），需后续 CI 覆盖。
- `gradient_grid`、`far_gradient_axes` 两个未注册的 test target 没跑；远坐标/负坐标由新增的 `locate` sweep 与 `gradient_parameters` 测试在 CPU 单测中覆盖，但不是原来的 `far_gradient_axes` 用例。
- 未测其他平台（x86_64/Windows/Linux）；未测真实画布帧时、GPU shader 数值或 FPS；未做灰盒内存/分配测量（本次改动不改分配，只少算一次仿射点）。
- 未对 `spread_method != Pad` 的固定渐变（`FixedGradient::new` 本来返回 None）、paint 投影与非线性渐变做性能基准（仅做了 bit-level 正确性与 radial 对照）。
