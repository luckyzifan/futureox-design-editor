# 2026-12-19 渐变模糊混合层复合 / 端点插值 SIMD 内核

## 范围与基线

- 工作树：`perf/simd-gradient-blur-20261219`，基于 `origin/main` 的
  `bf6cb442ec93414355da8cac25f410eaf1493f1d`；改动仅在隔离 worktree。
- 目标函数：`design-studio/crates/design-kernel/src/effects.rs` 的
  `gradient_blur_composite_at` 与 `gradient_endpoint_mix_at`。二者原本对每个像素
  走 Rust 标量循环，经 `gradient_blur::CompositeField` 计算强度场。
- 新内核放在既有 C++17 单元
  `design-studio/crates/design-native-accel/csrc/pixel_simd.cpp/.hpp`；Rust 侧在
  `design-native-accel/src/pixel_simd.rs` 提供接受 `&mut [Pixel]` / `&[Pixel]`
  的 safe wrapper，因此调用方没有新增 `unsafe`。未新增依赖，也未改变
  `build.rs` 的编译文件列表（两个 kernel 位于已编译的 `pixel_simd.cpp`）。
- 主机：Apple M2 Pro（arm64），macOS 26.3，rustc 1.99.1，Cargo profile
  `desktop-dev`。

## 实现

`CompositeField::composite_native` / `endpoint_native` 先检查完整矩形与有限性，
只有全部满足时才调用 native；C++ 返回 `0` 表示“未处理”，Rust 在不改变行为的
前提下继续原有标量循环（native 在所有返回 `0` 的路径上都不写缓冲区）。

- **调用条件**：`target.rect == blurred.rect`（端点版为 `start.rect == end.rect`）、
  两个像素缓冲区长度相等且等于 `width * height`、`checked_right()/checked_bottom()`
  存在、场系数与 start/end count（复合版）有限、`origin.x/y as f32` 有限。
  任一不满足即使用原 Rust 循环。因此任意矩形不匹配、长度不匹配、rect 越界、
  非有限字段或 origin 的结果都与旧标量实现完全一致。
- **坐标顺序**：C++ 按行（y 外层、x 内层）遍历，坐标严格写成
  `(static_cast<float>(x) + 0.5f) + origin_x`，与 Rust 的
  `(x as f32 + 0.5) + origin.x as f32` 保持相同转换与舍入顺序。
- **复合公式**：场投影只用显式 FMA 链：每行的内层
  `fmaf(field_b, py, field_c)`，外层的 NEON 四像素 `vfmaq_f32`（x86 为
  `fmaf(field_a, px, inner)`）。随后严格按 Rust 顺序执行
  `t.clamp(0., 1.)`、`start_count + (end_count - start_count) * t`、`b < 1`
  直接保留 sharp、`d = b - 1`、`q = d*d + (d+d)`、
  `w = smooth ? q+q : q`、`wb = w*w`、`ws = b*b`、`total = wb+ws` 以及
  `(wb * blurred[c] + ws * sharp[c]) / total`。除 FMA 链之外没有 FMA
  contraction（`build.rs` 的 `-ffp-contract=off` 保持生效）。
- **Clamp 语义**：NEON 用 `vcltq_f32` / `vcgtq_f32` + `vbslq_f32` 选择，标量
  C++ 用有序比较；NaN 比较为假而原样保留，`-0.0` 也原样保留，等价于 Rust
  `f32::clamp(0., 1.)`。
- **端点公式**：`t` 同样由 FMA 投影后 clamp，四通道向量使用
  `left[c] + (right[c] - left[c]) * t` 的原顺序（先减、再乘、后加），不重排、
  不在通道上使用 FMA。
- **ARM64 NEON**：每行按 4 个相邻像素成块（各通道分别装入 4 个 `float32x4_t`
  后做逐通道运算）；宽度不足 4 的尾部逐像素用 C++ 标量同一运算序列。
  若块内任一像素通道为非有限值（指数全 1 的位检测），整块退回逐像素 C++ 标量
  运算序列，保持 NaN/payload 与带符号零的逐位结果；尾部和 `b<1` 混合块中的
  sharp 通过 `vbslq_f32` 精确写回原 bits。
- **x86_64**：仅当 `futureox_cpu_features()` 报告 `FUTUREOX_CPU_X86_FMA` 时
  才进入带 `target("fma")` 的 SSE/FMA kernel；使用有界有限准入（坐标、场系数、
  counts、origin 及全部像素绝对值 ≤ 1e6，任一 NaN/inf/越界都返回 `0` 回退），
  以保证中间量不溢出；通道乘加除用 SSE 向量指令，非 FMA 运算保持源顺序。
  其他 x86_64（无 FMA）及未知架构返回 `0`，保持 Rust 标量路径。
- **WASM / 便携 fallback**：`pixel_simd.rs` 的 wrapper 在 wasm32 下直接返回
  `false`，由 Rust 标量循环处理；没有新增未定义符号。

参考背景（仅语义与工程方法参考，未复制外部代码）：W3C Compositing and
Blending <https://www.w3.org/TR/compositing-1/>、Skia SIMD 说明
<https://skia.googlesource.com/skia.git/+/cd7f03597475ea423aa819bdae03996b26874dd5/site/dev/contrib/simd.md>、
ARM Neon 指南 <https://documentation-service.arm.com/static/6530e5163f12c06bc0f740ef>。

## 精确性不变量与测试覆盖

不变量：在 native 处理路径上，每个输出 float 的 32 位模式（包括 NaN payload、
无穷、`-0.0`）与旧 Rust 标量逐像素循环相同；任何不满足完整矩形/有限性契约的
输入都回到未改动的原 Rust 循环。新增 bit-level parity 测试位于
`design-studio/crates/design-kernel/src/effects/gradient_blur_pipeline_tests.rs`，
所有比较都使用 `f32::to_bits()`：

- 随机有限输入（HDR、负值、alpha 0/1/半透明），smooth true/false，非单位
  inverse transform，非整数/负的 origin，同时覆盖 `b < 1` 与 `b >= 1`；
- 复合与端点的尺寸矩阵含 `1x1`、`3x1`、`4x1`、`4x4`、`5x3`、`7x2`、`13x9`、
  `64x17`、`100x3`（含非 4 倍数），rect 原点 `(0,0)`、`(7,-5)`、`(-9,11)`；
- rect 不匹配时 `composite_native` / `endpoint_native` 返回 `false` 且不写，
  并验证公开函数与标量参考结果逐位一致；
- 非有限像素（各种 NaN payload、SNaN、±inf、`-0.0`、`MIN_POSITIVE`、
  `f32::MAX/MIN`）、非有限场 counts、NaN/inf/转 f32 溢出的 origin；
- 通过随机非有限位模式筛选出的 extreme finite float（含极大有限值/次正规数）
  的复合与端点逐位对照；
- aarch64 上显式断言完整矩形调用确实进入 native wrapper。

## 实际验证命令与结果

均在本 worktree、上述主机上执行；未跑 GPU / Electron 全量套件。

| 命令 | 结果 |
| --- | --- |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib gradient_blur` | 通过：24 passed，0 failed（1400 filtered out） |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib` | 通过：40 passed，0 failed |
| `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib` | 通过（Finished） |
| `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib` | 通过；3 条既有未使用/可见性 warning |
| `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown` | 通过（WASM fallback 可编译；7 条既有 warning） |
| `node scripts/check-repo-contracts.mjs` | 通过：all repository contract checks succeeded（0 violations） |
| `node scripts/check-ratchets.mjs --json` | `ok: true`，0 violations；`effects.rs` 仍为 3689 行（未上涨） |
| `node scripts/verify-native-accel-cross.mjs --require-zig --json` | `ok: true`；host 及 zig 的 aarch64/x86_64 macOS/Linux/Windows 低层 C++17 单元交叉编译检查通过（仅编译） |

## 1024×1024 微基准

被测对象仅为两个 CPU 函数：1024×1024 的 RGBA `Surface`，lead 提供的
`measure_gradient_blur.rs` 例程（未跟踪文件，本次不纳入 commit），参数
`start=[0,100]`、`end=[1024,924]`、`start_count=0`、`end_count=12`、
`smooth=true`、单位 inverse、默认 origin，像素为固定 xorshift 序列生成的
`[0,1)` 数据。基线二进制是 lead 提供的
`.local/perf-mixed-20261219/measure_gradient_blur-base`（SHA-256
`11745e1d03434a0732623c7f63d8e29f64857568b7d5570eb3666b86ccc5d051`）；候选由本
worktree 用 `cargo build --locked --offline --profile desktop-dev --manifest-path
design-studio/Cargo.toml -p futureox-design-kernel --example measure_gradient_blur`
构建。这里只报告该 CPU 微基准（每次调用平均毫秒），不是 Electron 帧时或 FPS。

方法：两个二进制交替 A/B 运行（每轮交换先后顺序），每次进程内先各跑 5 次
warmup，再取 `composite 30` / `endpoint 30` 的平均值；独立重复两轮（分别为 10
轮与 8 轮交替）。最终复测（8 轮交替）的中位数：

| 函数 | 基线中位数 | 候选中位数 | 中位数加速 | 降幅 |
| --- | ---: | ---: | ---: | ---: |
| `gradient_blur_composite_at` | 8.984 ms | 2.759 ms | 3.26× | 69.3% |
| `gradient_endpoint_mix_at` | 6.369 ms | 1.755 ms | 3.63× | 72.4% |

复测（8 轮）基线区间为 composite 8.560–9.399 ms、endpoint 6.171–7.741 ms，
候选区间为 2.627–3.602 ms、1.689–2.228 ms；其中后几轮出现主机负载抖动。较早
的 10 轮交替复测中位数为 composite 9.053→2.658 ms（3.41×，−70.6%）与
endpoint 6.244→1.706 ms（3.66×，−72.7%），与 lead 给出的基线约 8.5 / 6.1 ms
量级一致。未对 GPU、Electron 界面或整帧时间作推断。

## 未覆盖 / 未验证

- 本机为 Apple M2 Pro arm64：NEON 路径只在本机 macOS arm64 实际运行验证；
  Linux/Android/Windows arm64 及 iOS 未在设备上执行。
- x86_64 FMA 路径已通过 zig 交叉编译检查（含 SSE/FMA 代码路径可编译），但未在
  x86_64 硬件上运行、未验证运行时 `futureox_cpu_features()` 的 FMA 与否分支的
  真实执行结果；无 FMA 时设计为返回 `0` 保持 Rust 标量。
- WASM 仅做 `--no-default-features --target wasm32-unknown-unknown` 编译检查，
  未运行 wasm 测试；其 wrapper 恒返回 `false`。
- 没有 GPU 渲染、Electron 应用内帧时、FPS 或真实文件导出验证；以上数字仅为该
  两个函数的单线程 CPU 微基准，不替代画面/帧时验收。
- 没有提交 lead 的 `measure_gradient_blur.rs` 例程；是否提交由 lead 决定。
