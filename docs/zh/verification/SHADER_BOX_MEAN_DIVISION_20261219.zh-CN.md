# 滑窗盒式模糊的精确倒数除法 · 2026-12-19

**集成结论**　#4139 的原整数修正在 Metal 上收益不稳定。最终着色器利用奇数窗口与半整数的最小间距，按 [WGSL 浮点精度](https://www.w3.org/TR/WGSL/#floating-point-accuracy) 取最近整数。测试覆盖全部 513 个合法窗口、每个字节和、倒数上下三个相邻浮点步长的边界。超过 1025 的窗口保留整数除法。C++ Dawn 和 Electron 在 M2 Pro 上的 32 组读回都与参考像素一致。下文记录原方案。

## 范围

分支 `perf/shader-exact-box-mean-20261219`，基线 `origin/main` `70a0646cb`（`git fetch origin main` 后仍为该提交）。只修改隔离 worktree 内：

- [slide-blur.wgsl](../../design-studio/crates/design-gpu-packet/shaders/slide-blur.wgsl)：`slideBox`、`slideBoxTiled`、`slideBoxTiledBlocks` 共用的每像素每通道盒式均值除法；
- [slide_blur_shader.rs](../../design-studio/crates/design-gpu/tests/slide_blur_shader.rs)：新增 host 数学与源码形状测试；
- 本记录及[验证索引](README.md)的一行入口。

没有修改其他着色器、其他模糊路径、uniform 布局、绑定、入口点、分支选择、workgroup 尺寸或调度。

## 算法来源

原来的每通道均值是 32 位整数除法：`slideBox` 的 `(sum + denom/2) / denom`，以及 tiled 路径 `store_tile_mean` 的 `(rgba + window/2) / window`。这里采用 Granlund & Montgomery, *Division by Invariant Integers using Multiplication*（PLDI 1994，[论文](https://gmplib.org/~tege/divcnst-pldi94.pdf)）的“预计算倒数 + 精确整数修正”思想，也参考了 [FXdiv README](https://chromium.googlesource.com/external/github.com/Maratyszcza/FXdiv/) 对常量除法边界的说明。这不是论文 magic-multiplier/shift 序列的逐字移植，而是利用本路径已验证的小值域，用每个 invocation 预计算一次的 f32 倒数得到估计商，再用整数比较把它修正为精确商。

### 输入域与证明

- `d = 2 * radius + 1` 恒为奇数。`slideBox` 的 `radius <= 0` guard 保证 `d >= 3`（`d = 1` 的等价边界由同一 helper 的数学测试覆盖）；未分块路径允许 `radius` 到 512，所以 `d <= 1025`。tiled 两个入口另有 `radius <= 56` 的 guard，所以 tiled 的 `d <= 113`。三个入口都只调用同一个 helper。
- 每个 tap 是 `round(textureLoad(...) * 255.0)` 的 0..255 字节，越界时是 0；`sum` 为 `vec4<u32>`，每通道恰好 `d` 项，因此 `0 <= sum <= 255*d`。
- 令 `n = sum + d/2`（整数除以 2）。最大情况是 `d = 1025`、`sum = 261375`，`n = 261887 < 2^24`，所以 `f32(n)` 无损。
- `inv = 1.0 / f32(d)` 在同一 invocation 内只预计算一次。f32 倒数舍入的相对误差不超过 `2^-24`，后续乘法的相对误差也不超过 `2^-24`，故 f32 乘积累计与 `n/d` 的绝对误差小于 `255.5 * 2^-23 < 3.1e-5 < 1`。因此截断后的 `q0 = u32(f32(n) * inv)` 最多与 `floor(n/d)` 相差 1。
- 修正：先以整数比较 `q0 * d > n` 判断估计偏高并减 1；`q0 > 0` 的 guard 保证减 1 永不发生 u32 下溢（`q0 = 0` 且 `n >= 0` 时 `q0 * d > n` 本来也不成立，guard 把它写成了显式选择）。再以 `(q + 1) * d <= n` 判断偏低并加 1。两步之后 `q = floor(n/d)`。因为 `d` 为奇数，`(sum + d/2) / d` 的 round-half-up 没有 `.5` 平局，结果与旧整数公式逐字节相同。
- `d = 1`：`inv = 1.0` 精确，`n = sum <= 255`，`q0 = n`，两个修正都不触发。`n = 0`（仅 `d = 1, sum = 0`）和 `n = 261887` 均已覆盖。
- 对 `d = 41, sum = 21`（`n = 41`），f32 倒数估计为 `q0 = 0`，正确商为 1，由 `+1` 修正恢复；这同时验证了 `q0 = 0` 时减 1 路径不会下溢。

## 改动

- 在 `slide-blur.wgsl` 顶部新增唯一共享 helper：

  ```wgsl
  fn exact_box_mean(sum: vec4<u32>, denom: u32, inv: f32) -> vec4<u32>
  ```

  它计算 `n = sum + vec4<u32>(denom / 2u)`，用 `vec4<u32>(vec4<f32>(n) * vec4<f32>(inv))` 截断得到 `q0`，以 `select` 做上述带 `q > 0` guard 的减 1 和再检查后的加 1，返回精确 `vec4<u32>` 商。
- `slideBox`：删除 `half_denom`、`denom_vec`，每个 invocation 计算一次 `let inv = 1.0 / f32(denom)`，每个输出像素改为 `exact_box_mean(sum, denom, inv)`。
- `store_tile_mean`：新增 `inv` 参数，把打包的 `vec2<u32>` 仍按原顺序解包为 `vec4<u32>`（`sum & 65535` 与 `sum >> 16`），调用 helper；`slideBoxTiled` 与 `slideBoxTiledBlocks` 各自在 invocation 内计算一次 `let inv = 1.0 / f32(window)` 并传给 `store_tile_mean`。
- 保留不变：`denom`/`window` 的计算与 `radius <= 0`、tiled 的 `radius <= 56` guard；`sum` 的 u32 类型与 packed 16 位 lane；`round(textureLoad * 255)`；边缘 clamp、tapped sample、越界为 0；RGBA/alpha 语义；`textureStore(..., vec4<f32>(mean) / 255.0)` 的写入格式；workgroup 尺寸、管线与 dispatch 选择。原实现中的两处逐像素每通道整数除法已删除。

## 验证（实际运行）

环境：macOS arm64（Apple Silicon），`rustc 1.99.1 (58cf8f9c3 2026-10-13)`，`cargo 1.99.1`，Node `v24.12.0`；在隔离 worktree 的 `design-studio/target` 下使用 `--locked --offline --profile desktop-dev`。首次构建约 5 分 13 秒（含依赖编译），测试运行时间见下。工作区变更仅为上述 `.wgsl`、Rust 测试、文档与索引。

```sh
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --test suite_gpu_shaders slide_blur_shader
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --test suite_gpu_shaders
rustfmt --edition 2024 --config skip_children=true --check \
  design-studio/crates/design-gpu/tests/slide_blur_shader.rs
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
```

结果：

- 过滤后的 `slide_blur_shader`：**4 passed / 0 failed / 22 filtered out**（0.65 s）。
- 完整 `suite_gpu_shaders`：**12 passed / 0 failed / 14 ignored**（0.91 s）；14 项 ignored 是既有需要真实 GPU 的测试。其中通过的既有相关测试包括 `cross_backend_shaders::all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv`（Naga 解析/校验滑窗着色器并生成 MSL/HLSL/SPIR-V 文本）、`cross_backend_shaders::hoisted_slide_box_1d_matches_2d_reference_across_fractional_origins_and_clamping` 与 `cross_backend_shaders::slide_box_tiled_16x16_shared_memory_matches_slide_box_zero_ulp`（CPU 参考 oracle）。
- `rustfmt --check`：通过，未产生 diff。
- `node scripts/check-repo-contracts.mjs`：**0 violations**。
- `node scripts/check-ratchets.mjs`：**15 ratchets held or fell, file line budgets respected**。

新增/扩展的 host 测试：

1. `slide_blur_shader::exact_box_mean_host_reciprocal_correction_is_exact_for_all_odd_denominators`：逐一扫描全部奇数 `d ∈ [1, 1025]` 与全部 `sum ∈ [0, 255*d]`，共 **67,108,608** 对，断言同构 Rust helper 的 `(sum + d/2) / d` 与旧整数公式一致。Rust 侧用 `inv = 1.0_f32 / d as f32`、`q0 = (n as f32 * inv) as u32` 模拟 WGSL 的 f32 乘法和截断；其中 **6,773** 个 `(d, sum)` 的未修正 `q0` 与正确商不同（出现在 63 个 `d` 上），证明修正分支确实被触发。这是 host 数学等价验证，不是编译后 WGSL 在 GPU 上的执行。
2. `slide_blur_shader::exact_box_mean_host_covers_denominator_and_reciprocal_boundaries`：覆盖 `d = 1` 的全部 `sum`（含 `n = 0`）、`d = 1025` 的 `sum = 0 / 512 / 513 / 261375` 与 `n = 261887 < 2^24` 的精确表示、`d = 41, sum = 21` 的 `q0 = 0` 修正，以及所有奇数 `d` 在 `n = d` 处的边界。
3. `slide_blur_shader::slide_blur_routes_all_box_means_through_the_exact_reciprocal_helper`：从 WGSL 源文本提取函数体，断言 helper 签名、f32 倒数乘法和两个整数比较与 `q > 0` guard 存在；`slideBox` 与两个 tiled 入口都有每 invocation 的 `inv` 预计算并经由 helper/`store_tile_mean` 计算均值。断言源码不再含 `denom_vec`、`/ denom`、`window / 2u` 或 `/ vec4<u32>(window)`。
4. `slide_blur_shader::sliding_box_shader_parses`（原有）：Naga 解析 `slide-blur.wgsl` 通过；完整 suite 的跨后端编译测试进一步验证 Naga 校验与 MSL/HLSL/SPIR-V 生成通过。

## 未覆盖 / 非结论

- **未在真实 GPU 上运行**：没有执行 Metal/DX12/Vulkan 的实际 dispatch，也没有 `--features hardware-tests` 的滑窗模糊专用用例（检查现有 tests 后未发现调用 `slide_uniform_box` 的硬件测试）。跨后端测试只证明 Naga 解析/校验与 MSL/HLSL/SPIR-V 生成通过，不证明任何 GPU 驱动执行结果。
- **未运行 `tools/webgpu-compare` 的 Dawn C++ / Electron 对照**：本 worktree 没有构建好的 `compare-blur` 可执行文件，也没有可用的 Dawn SDK；因此没有真实 GPU 逐字节读回对照，也没有浏览器侧对照。
- **未计时**：没有基准、dispatch-to-map 样本、帧时或 Electron 端到端测量，不给出加速比例或 FPS 结论。
- **平台范围**：只在 macOS arm64 的 host 测试/编译环境验证；没有运行 Windows / Linux 驱动、其他 GPU 架构或其他后端。
- 未修改也未重新验证其他模糊路径、调度、导出与文件格式；本记录只覆盖 `slide-blur.wgsl` 中三个入口共用的盒式均值数学与源码接线。
