# 托管 8-bit 行解码的精确 sRGB8 LUT · 2026-12-19

## 范围与修订

- 基线：`origin/main` `edafa9229`；候选：本 worktree 的分支 `perf/image-row-srgb-lut-20261219`。
- 平台：Apple M2 Pro（arm64）、macOS 26.3 (25D125)、Rust 1.99.1；profile `desktop-dev`，`--locked --offline`。
- 范围只包括 [`design-studio/crates/design-kernel/src/image_rows.rs`](../../design-studio/crates/design-kernel/src/image_rows.rs) 的托管 8-bit 行解码与其 band/window 入口，以及同目录的位级对拍测试。没有修改 ICC、非 sRGB 源 profile、encoded-P3 跨通道矩阵、16-bit、PNG 编码、尺寸/预算上限或 protocol。
- 本文只声明列出的命令实际运行的范围。性能数字是 1024×1024 的 **CPU 单函数微基准**（沿用实现前审计的临时基准，见下），**不是** Electron 实窗帧时、GPU 时间或 wasm 端到端结果。

## 改动

| 位置 | 改动 |
| --- | --- |
| [`image_rows.rs` `Decoder::convert`](../../design-studio/crates/design-kernel/src/image_rows.rs#L590-L613) | 托管设置下的 8-bit RGB/RGBA 行在满足门槛时改用现有 `srgb8_channels()` 表逐通道写出预乘 `[f32; 4]`，不再经过 `into_rgba32f()` + 逐像素 f64 `WorkingTransform::apply`。未托管（`settings == None`）的直通路径保持不变。 |
| [`image_rows.rs` `managed_srgb8_lut_eligible`](../../design-studio/crates/design-kernel/src/image_rows.rs#L655-L676) | 新快路径的完整条件：`BitDepth::Eight`、`profile.is_none()`、`transform.is_none()`、`space` 为 `None` 或 `Srgb`、通道为 `Rgb`/`Rgba`、`settings` 存在且 `!uses_encoded_p3()`。 |
| [`image_rows.rs` `srgb8_band_window`](../../design-studio/crates/design-kernel/src/image_rows.rs#L746-L849) | 该函数前面的校验仍要求 `document_space == Srgb` 且 `!uses_encoded_p3()`；表分支的门槛从 `s == ColorSettings::default()` 放宽到 `!s.uses_encoded_p3()`，其余仍走原 `WorkingTransform` 回退（在该函数当前校验下不可达）。 |
| [`image_rows/tests.rs`](../../design-studio/crates/design-kernel/src/image_rows/tests.rs#L892-L1199) | 新增全部 256 灰阶、RGBA alpha 阶梯、确定性随机 RGB/RGBA/GrayscaleAlpha、不同宽度/行步长/多 strip 的位级对拍，以及 encoded-P3 负对照；所有比较使用 `f32::to_bits()`。 |

## 精确性

- sRGB 源且 `space` 为 `None` 或 `Some(ColorSpace::Srgb)` 时，`WorkingTransform::new(settings, space, None)` 将源空间视为 `ColorSpace::Srgb`。`ColorSettings::to_working(rgb, Srgb)` 在 `!uses_encoded_p3()` 时等于 `rgb.map(srgb_decode)`：`to_linear_srgb(rgb, Srgb)` 只做逐通道 sRGB 解码，`linear_srgb_to_working` 则原样返回。`reference_white_nits`、`peak_luminance_nits` 只在 PQ/HLG 等源空间分支参与，`document_space`/`compositing_space` 也不参与这条分支（`compositing_space` 只通过 `uses_encoded_p3()` 起作用）。因此所有非 encoded-P3 设置（包括非默认 reference/peak 与 `document_space: DisplayP3` 但未启用 encoded-P3 合成的设置）在这条路径上共享同一个逐通道映射。
- `srgb8_channels()` 由同一套转换生成：256 个 `ImageRgba8` 像素 `[v, v, v, v]` 经 `into_rgba32f()`（RGBA8→RGBA32F 同布局转换用 `FromPrimitive<u8> for f32`，即 `v as f32 / 255.0`）后调用 `ColorSettings::default().to_working([f64::from(pixel[0]); 3], ColorSpace::Srgb)[0] as f32`，alpha 表直接取 RGBA8 的 `pixel[3]`。它与 `WorkingTransform::apply` 的 `f64::from(f32)` → `srgb_decode` → `as f32` 顺序相同；默认设置与非默认但非 encoded-P3 设置得到相同的 f32 位。
- **灰度/灰度 alpha 不进入快路径**：`image` 0.25.10 将 `Luma8`/`LumaA8` 扩到 RGBA32F 时走 CICP 回退，其 `ColorComponentForCicp::expand_to_f32` 用 `v as f32 * (1.0 / 255.0)`，而 RGBA8 同布局及 RGB8→RGBA32F 快路径用 `v as f32 / 255.0`。二者在部分值上差 1 f32 ulp：例如灰阶 3 经表得到 `980333582` bits，经完整 `WorkingTransform` 路径得到 `980333583` bits。因此快路径显式排除 `Grayscale`/`GrayscaleAlpha`，继续走原路径；回归测试锁定资格为 false 且输出仍与 `WorkingTransform` 逐位一致。
- 源字节布局：8-bit `Rgb`/`Rgba` 经 PNG `EXPAND` 后，`decoded.into_rgba8()` 产生与输入一致的 RGBA8（RGB 的 alpha 补为 255），随后查 `srgb8_channels()` 并用与慢路径相同的 `Pixel::rgba` 预乘。RGBA8/RGB8→RGBA32F 的数值转换与表构造相同，alpha 表覆盖 0..=255（含 0、255），所以 alpha 语义逐位保持。查表输出均为 `[0,1]` 的有限 f32，原 `WorkingTransform::apply` 的有限/65504 检查在此类输入上不会拒绝任何值，未丢失拒绝语义。
- 门槛保留：`depth` 非 8、`profile.is_some()`（ICC 或其它源 profile）、`transform.is_some()`（包括首个 strip 建立 transform 后 `profile` 被清空的 ICC 源）、`space` 为其它色彩空间、非 RGB/RGBA 通道、`settings` 为 `None`、以及 `uses_encoded_p3()` 为 true 时，都不会进入新快路径，保持原逻辑。encoded-P3 需要 `inverse(P3) * SRGB` 的线性跨通道矩阵后再 `srgb_encode`，无法用逐通道表表示；测试确认其输出等于 `WorkingTransform` 参考、且不等于逐通道表输出。
- `srgb8_band_window` 的前置校验已拒绝 `document_space != Srgb` 或 `uses_encoded_p3()`；对剩余的任意设置，上面的逐通道证明同样成立，所以 `s == ColorSettings::default()` 可以放宽为 `!s.uses_encoded_p3()`。`straight_srgb8_band` 的既有门槛（`document_space == Srgb`、`!uses_encoded_p3()`、仅 RGB/RGBA）不变；非 sRGB 文档设置仍返回空表带，测试覆盖了这一点。

## 测试与结果（2026-12-19，本 worktree）

运行命令（`--profile desktop-dev`，`--locked --offline`，未跑 Electron/GPU 套件）：

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib image_rows`：**16 passed, 0 failed**（1404 filtered out）。包含新增的 `managed_srgb8_lut_matches_working_transform_bits_for_non_encoded_p3_settings` 与 `encoded_p3_rows_stay_on_the_working_transform_path`；原有 `streamed_rows_match_full_native_color_and_premultiplication_bits`、`band_reads_keep_baseline_bytes_and_rejections`、`straight_srgb8_band_and_window_match_decoder_window_bits`、ICC 与 16-bit 用例也全部通过。
- 新测试的输入/设置/路径：`Grayscale` 256×1（0..=255 全部灰阶，验证被排除但仍与 `WorkingTransform` 逐位一致）、RGBA 256×1 全 256 灰阶（R=G=B = 0..=255，走 LUT）、RGBA 256×1 alpha 阶梯、确定性随机 RGB 37×19、RGBA 29×23、GrayscaleAlpha 41×7、RGB 1025×257（跨 `ROW_PIXELS` strip 边界）；设置为 `ColorSettings::default()`、`Srgb` + `reference_white_nits: 250` + `peak_luminance_nits: 1600`、`DisplayP3` + `80/4000` 且 `compositing_space: None`。每个组合对比完整 `next_rows()`、非原点 `window()`（13×9 裁剪）、乱序/重复的 `linear_grid()`，以及 sRGB 文档 RGB/RGBA 的 `straight_srgb8_band` + `srgb8_band_window`；参考值由 `image` 完整解码 + `WorkingTransform::new(settings, None, None).apply` + 同 `Pixel::rgba` 预乘构造，逐 `f32::to_bits()` 比较。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib paint::tests`：**24 passed, 0 failed**。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib`：成功（既有 dead-code/private-interface 警告，非本次改动引入）。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --target wasm32-unknown-unknown`：成功（仅编译检查，未运行 wasm 测试）。
- `node scripts/check-repo-contracts.mjs`：`PASSED: all repository contract checks succeeded (0 violations)`；`node scripts/check-ratchets.mjs`：`PASSED: 15 ratchets held or fell, file line budgets respected`。
- `rustfmt --edition 2024 --config skip_children=true --check` 对两个改动 `.rs` 文件：通过。

实现过程中首轮对全部 8-bit 通道类型启用 LUT 时，既有 `streamed_rows_match_full_native_color_and_premultiplication_bits` 与 `row_stream_has_no_whole_image_pixel_or_8192_dimension_quota` 暴露了灰度通路的 1 ulp 差异；最终版本按上面“精确性”收窄到 RGB/RGBA，原有测试与新增位级测试均通过。

## 基准数据

沿用实现前审计的临时 1024×1024 微基准（`WorkingTransform::apply` 中位约 **43.9 ms** → 表循环约 **2.65 ms / 1MP**，包含输出分配）：这是 **1024×1024 CPU 单函数微基准**，非 GPU/Electron，也不是完整解码或端到端帧时。**本次 worktree 没有重新计时**；新增代码的收益机制与已存在的 `paint`/完整解码快路径相同。没有提交任何临时基准文件。

## 未覆盖 / 风险

- 未在 Electron、真实 GPU、wasm 运行时或导出/PNG 端到端流程中验证，也未做跨平台原生运行；只做了 macOS arm64 下的 Rust 单测/检查和 wasm32 的编译检查。
- 8-bit 的 `Grayscale`/`GrayscaleAlpha` 因上述 1 ulp 归一化差异仍走较慢的 `WorkingTransform` 路径（正确性优先）；16-bit、ICC、非 sRGB 源空间、encoded-P3 合成也保持原路径。
- 未重新测量新代码的实际耗时；性能结论只引用审计的 CPU 微基准，不能推断实窗或所有负载的加速比。
- 未改变图片尺寸、准入/预算、行带 `ROW_PIXELS` 或 protocol；`srgb8_band_window` 对非 sRGB 文档设置仍按既有语义拒绝。

颜色转换的公开背景参考（未复制代码）：[W3C CSS Color 4 — Color conversion](https://www.w3.org/TR/css-color-4/#color-conversion-code)、[Skia — SkColorSpaceXformSteps](https://skia.googlesource.com/skia/+/main/src/core/SkColorSpaceXformSteps.h)。
