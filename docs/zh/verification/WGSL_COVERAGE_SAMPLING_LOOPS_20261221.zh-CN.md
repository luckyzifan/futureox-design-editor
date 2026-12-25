# 精确覆盖与采样 WGSL 的固定循环展开和常量位运算 · 2026-12-21

**集成结论**　`coverage64.wgsl` 与 `sampling.wgsl` 中固定宽度循环、常量无符号除法/取模和有序边界检查已展开为等价的直线代码或位运算。Apple M2 Pro / Metal 上，旧（`origin/main` `198e9ea9b`）和新 WGSL 在所有硬件 oracle 语料和基准输入上逐字节一致；配对 compute 基准中覆盖微基准约 **2.40–2.55×**、完整解析覆盖约 **1.31×**、精确双线性常规权重/细 dyadic 路径约 **1.66–1.71×**、混合路径约 **1.18×**。这些是 compute 微基准，不是物理屏幕 FPS 或应用端到端帧时；未在 Windows/DX12、Vulkan 实机或 WebGL 实窗上计时。

## 范围

分支 `perf/wgsl-coverage-loops-1221`，基线 `origin/main` `198e9ea9b`。仅修改：

- [coverage64.wgsl](../../design-studio/crates/design-gpu-packet/shaders/coverage64.wgsl)：`cvShl128`、`cvAdd128`、`cvSub128`、`cvRound128`、`cvWidth` 尾部位生成/清零、`cvProduct`；
- [sampling.wgsl](../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl)：`bsCompactAdd`、`bsCompactRound`、`bsPositiveWeighted`、`bsWindowed`、`bsBilinearWide` 常量位运算、`bsBilinearWithWeights`、`bsBilinear`；
- [coverage64.glsl](../../frontend/design-client/src/kernel/gpu/coverage64.glsl) 与 [sampling.glsl](../../frontend/design-client/src/kernel/gpu/sampling.glsl)：由现有生成器重新生成；
- [coverage64.rs](../../design-studio/crates/design-gpu/tests/coverage64.rs)：新增固定循环/常量除模的源码形状回归契约；
- 本记录及[验证索引](README.md)的一行入口。

没有修改 `slide-blur.wgsl`、`vector.wgsl`、rational-filter/prefix-int256 文件、公共函数签名、绑定、入口点、工作群尺寸或 DX12 的 `dx12/coverage64.wgsl` 覆盖函数名。

## 背景与依据

Naga 和 Tint 在 WGSL 层保留循环，不主动展开；实现和驱动会为循环注入有界性计数/保护。Naga 30.0.1 的 MSL/HLSL/SPIR-V 后端默认启用 `force_loop_bounding` 与 `emit_int_div_checks`，会为每个循环生成 `uint2 loop_bound` 递减检查，并把常量 `/ 32`、`% 32`、`/ 2` 也经过带零除保护包装的 `naga_div`/`naga_mod`（见 [Naga MSL Options 文档](https://wgpu.rs/doc/naga/back/msl/struct.Options.html) 与 [Naga README](https://github.com/gfx-rs/wgpu/blob/trunk/naga/README.md)）。Dawn/Tint 的架构是读者/变换/写者分层且默认不做驱动级优化（[Tint 架构文档](https://github.com/google/dawn/blob/main/docs/tint/arch.md)）；WGSL 社区也记录了 Tint/Naga 不展开常量循环及动态数组下标导致寄存器溢出到局部内存的问题（[gpuweb #4110](https://github.com/gpuweb/gpuweb/issues/4110)、[gpuweb #11073](https://github.com/gpuweb/gpuweb/issues/11073)）。因此，在共享 WGSL 源里显式展开固定 trip count 的小循环、用寄存器 select 代替动态向量下标、把常量无符号除法/取模改为精确位移/掩码，能直接消除后端循环保护、辅助函数调用和动态索引开销。

WGSL 规范（[W3C WGSL，2026-11-28 CRD](https://www.w3.org/TR/WGSL/)）保证：u32 加减乘按模 2^32 回绕（§8.8/§8.10），向量和标量选择可由 `select` 表达（§17.3.3），`for`/`loop` 是结构化控制流（§9.4.3/§9.4.4），浮点舍入和融合规则见 §15.7。128 位宽整数由多个 32 位字用进位链合成、宽乘法拆成 16/32 位部分积，是通用做法（[Algorithmica：Integer Numbers](https://en.algorithmica.org/hpc/arithmetic/integer/)；[The CUDA Handbook §8.2](https://www.cudahandbook.com/book/ch8/integer-support)）。本次变换没有改变任何浮点运算、舍入边界或操作数顺序。

## 精确变换

### `coverage64.wgsl`

- **`cvShl128`**：删除 4 字循环，按 `words = shift >> 5` 的 0/1/2/3/≥4 分支直接构造四个字；`bits == 0` 时不执行 `32 - bits` 移位，`bits != 0` 时才计算前一字右移进位；`words >= 4` 返回零向量，覆盖原循环所有输入范围（包括 shift ≥ 128）。
- **`cvAdd128` / `cvSub128`**：展开 4 字进位/借位链，逐字保持 `s0 = a + b; s1 = s0 + carry; carry = (s0 < a) || (s1 < s0)` 与 `d0 = a - b; d1 = d0 - borrow; borrow = (a < b) || (d0 < borrow)` 的原表达式与回绕语义。
- **`cvRound128`**：固定 `j < gw` 的 sticky 检查展开为 `gw > 0/1/2` 三次标量检查；`gw` 来自 `topLocal <= 128` 的 128 位最高位，范围 0..2，保留原短路顺序与布尔结果。
- **`cvWidth` 尾部**：两处 4 字循环改为 `select` 构造 `tail` 向量和清零后的 `ab`。对每个字 `j` 保持 `j < gw` 取整字、`j == gw` 取低 `gb` 位掩码/保留高位、`j > gw` 取零；`lowMask = (1 << gb) - 1` 只在 `gb ∈ [0,31]` 构造，不触发越界移位。
- **`cvProduct`**：删除 `array<u32,4>`、2×2 嵌套循环、`part` 循环和 `while` 进位循环。四个 `wideMultiply` 部分积直接按模 2^128 相加：`w0 = p00.lo`；`w1 = p00.hi + p01.lo + p10.lo`；`w2 = p01.hi + p10.hi + p11.lo + carry1`；`w3 = p11.hi + carry2`。所有溢出只保留低 128 位，与原逐部分字回绕加法在结合律下逐位相同；后续 `top/offset/lo/hi/guard/sticky` 与 `cvScaled` 逻辑原样保留。

### `sampling.wgsl`

- **常量无符号除模**：`bsCompactAdd` 的 `shift % 32u` 改为 `shift & 31u`；`bsCompactRound` 的 `/32u`、`%32u` 改为 `>> 5u`、`& 31u`；`bsBilinearWide` 的 `/32u`、`%32u`、`/2u` 改为 `>> 5u`、`& 31u`、`>> 1u`。因为操作数都是 u32（`bsCompactRound` 中 `shift > 0` 已在前一分支保证），这些恒等式对所有 u32 精确成立，不改变任何舍入或符号语义。
- **`bsPositiveWeighted`**：固定 4 lane 的指数扫描和项累加循环展开。先按原顺序检查四个 lane 的指数是否为 255；按原 `(raw & 0x7fffffff) != 0` 规则求 min/max；四个诊断项按 lane 0..3 顺序逐个判断 `mantissa != 0 && (weight.x | weight.y) != 0` 后累加，保持原 `bsMultiply`、`middle` 进位和 `bsCompactAdd` 顺序与参数。
- **`bsWindowed`**：9 项的两轮循环（指数范围扫描、带符号单项累加）展开为显式 9 项。每项的三元组 `(aa, bb, cc)`、活动条件、指数和、符号翻转（项 1/2/5/7 翻转）、移位和累加顺序与原循环逐项一致；共享的单项积/加进位链提炼为 `bsWindowTerm` 辅助函数（内部仍调用原 `bsMultiply` 和 `bsCompactAdd`）。四个 lane 的指数 255 检查也展开为一次逻辑或检查，返回相同的 `(0,0)`。
- **`bsBilinearWithWeights` / `bsBilinear`**：4 邻居非有限检查循环展开为 x→y→z→w 四个顺序 `if`；仍按原顺序返回第一个非有限邻居的原始位模式（保留 NaN payload、符号和 ±0）。
- **保持兼容**：`bsBilinear4` 的直写四通道调用文本未改，保证前端 `translatorSamplingSource` 的 Windows DXC 压缩替换模板与 `sampling-shared-weights.test.ts` 的调用计数不变；`// BEGIN/END BOUNDED BILINEAR` 标记和 `bsBilinearChannelAlpha` 提取点保持。

生成的 GLSL 由 `design-studio/scripts/generate-rational-glsl.py` 与 `generate-bounded-sampling-glsl.py` 重新生成并 `--check` 通过；`bsWindowTerm` 在同一 `BOUNDED BILINEAR` 生成块内同步翻译。

## Naga 代码生成对比（`desktop-dev`，Naga 30.0.1）

用临时 Naga dump 工具将生产组合着色器解析/校验后生成 MSL 2.1、HLSL SM 5.1、SPIR-V 1.3，统计循环（`while(true)`/`for`）和 `loop_bound` 引用：

| 模块 | 变体 | WGSL 字节 | MSL 字节/行 | 循环 | `loop_bound` 引用 | HLSL 字节 | SPIR-V 字数 | SPIR-V `OpLoopMerge` | SPIR-V 分支/条件分支 | SPIR-V `OpAccessChain` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 完整 area 着色器 | 旧 | 28171 | 83345 / 2819 | 21 | 84 | 80536 | 21274 | 21 | 464 / 296 | 125 |
| 完整 area 着色器 | 新 | 29301 | 76256 / 2607 | 10 | 40 | 73084 | 20525 | 10 | 375 / 279 | 119 |
| sampling.wgsl + 采样入口 | 旧 | 17797 | 52666 / 1735 | 14 | 56 | 51501 | 12849 | 14 | 347 / 193 | 78 |
| sampling.wgsl + 采样入口 | 新 | 20151 | 49799 / 1640 | 7 | 28 | 48241 | 13076 | 7 | 295 / 189 | 57 |
| 完整 vector 着色器 | 旧 | 150363 | 448223 / 12413 | 70 | 280 | 409178 | 100783 | 70 | 1770 / 1131 | 438 |
| 完整 vector 着色器 | 新 | 152717 | 445852 / 12338 | 64 | 256 | 406430 | 101089 | 64 | 1726 / 1126 | 417 |

`exact-filter`（只使用 sampling 头部的 `bsHigh`/`bsMultiply`）代码生成不变。完整 vector 的 SPIR-V 字数因展开 9 项窗口路径而略增约 0.3%，但 MSL/HLSL 源更小、循环/循环保护/分支/动态访问链均减少；完整 area 的剩余 10 个循环来自未改动的 `divideRN`/`sqrtRN`/`areaCoverage`/`sampleCoverage` 等其他函数，`coverage64.wgsl` 本身已无循环。

## 验证（实际运行）

环境：macOS arm64，Apple M2 Pro（Metal），`rustc 1.99.1` / `cargo 1.99.1`，Node `v24.12.0`，`bun`；使用隔离 worktree 的 `design-studio/target` 与 `--locked --offline --profile desktop-dev`。

### 真实 Metal 精确 oracle

```sh
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --features hardware-tests \
  --test coverage64 --test sampling --test area --test rational_filter -- --nocapture
```

结果（Adapter: `Apple M2 Pro`, backend `Metal`）：

- `coverage64`: 3654 coverage vectors，0 bit differences（覆盖 `cvWidth`、`cvScaled`、`cvProduct`）；
- `sampling`: 56749 sampling values（标量、四通道、channel/alpha），0 bit differences；
- `area`: 83028 area pixels，0 bit differences（解析覆盖完整 GPU 路径）；
- `rational_filter`: 644 filter vectors，0 bit differences。

### 其他检查

- `cargo test ... -p futureox-design-gpu --test coverage64`：新增源码契约通过（1 passed，硬件项在无 `hardware-tests` 时既有 ignored）。
- `cargo test ... -p futureox-design-gpu --test suite_gpu_shaders`：14 passed / 0 failed / 16 ignored（ignored 均为既有需 GPU/fixtures 项）；其中 `cross_backend_shaders::all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv` 通过，证明所有生产 WGSL（含 full vector/area/DX12 override）在 Naga 下解析、校验并生成 MSL/HLSL/SPIR-V。
- `cargo test ... -p futureox-design-kernel --test suite_domains_1 coverage64`：CPU oracle 通过。
- `python3 design-studio/scripts/generate-rational-glsl.py --check`、`python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check`：通过；`python3 design-studio/scripts/test_generate_rational_glsl.py`：6 tests OK。
- `bun run --cwd frontend/design-client test:render-contracts`：131 tests passed；`bunx vitest run src/kernel/gpu/sampling-shared-weights.test.ts src/kernel/gpu/shader-module-isolation.test.ts src/kernel/gpu/sample-only-area-programs.test.ts src/kernel/gpu/dense-source-bytes.test.ts src/kernel/gpu/display-image-source.test.ts`：5 files / 48 tests passed（含 GLSL/WGSL 共享权重与 `wgsl-specialization` 模板检查）。
- `node scripts/check-repo-contracts.mjs`：0 violations；`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：28 passed；`git diff --check`、`rustfmt --check`：通过。`node scripts/check-ratchets.mjs` 仍报告 20 项既有 ratchet 基线漂移（均位于未改动的 frontend/design-kernel 文件，如 `client-inline-locale-branch`、`rust-sketch-binding-key-literal` 等），与本次改动文件无关，本次未修改 ratchet 基线。
- 临时精确模型对拍（Python，未提交）：`cvShl128` 500k 次随机 v/shift（shift 0..299）、`cvAdd128`/`cvSub128`/`cvProduct` 各 500k 次随机与边界字对拍全部一致；`cvWidth` 尾部位/清零 select 与 sticky 展开各 200k 次对拍一致。

## 真实 Metal 基准（旧 vs 新）

使用临时配对 compute 基准（未提交；源码与原始日志保存在本地审计目录）：同一进程内编译旧/新 WGSL 为 wgpu compute pipeline，预热两批后校准内层重复次数使每批约 50 ms；每轮按 ABBA/BAAB 交替（奇数轮反转），共 9 轮、每工作负载 36 次计时；每次计时后读回并逐字节比较旧/新输出（并断言输出未在轮次间变化），`coverage64_micro` 还逐项比对 `testing/fixtures/design/coverage-vectors.json` 的 `expected`。所有 36 次检查均为 0 字节差异。两次独立运行（Run 1 / Run 2）的中位数（每 dispatch 毫秒）：

| 工作负载 | 输入/重复 | 旧 Run1 / Run2 (ms) | 新 Run1 / Run2 (ms) | 中位数加速 Run1 / Run2 | 配对加速 Run1 / Run2 |
| --- | --- | ---: | ---: | ---: | ---: |
| `coverage64_micro`（fixture 重复 64×，233856 项） | repeats 49 / 33 | 0.31085 / 0.35845 | 0.12946 / 0.14067 | 2.4010× / 2.5481× | 2.5431× / 2.5407× |
| `area_coverage`（7 个形状 × 2 填充规则 = 14 个解析程序生成 196216 像素，含曲线/孔/64 组细条） | repeats 69 / 52 | 0.58143 / 0.59041 | 0.44228 / 0.44954 | 1.3146× / 1.3134× | 1.3170× / 1.3119× |
| `sampling_weights`（65536 项，典型分数坐标 positive-weighted 路径） | repeats 150 / 103 | 0.13812 / 0.14071 | 0.08088 / 0.08451 | 1.7076× / 1.6649× | 1.6948× / 1.6504× |
| `sampling_fine_windowed`（65536 项，细小 dyadic 迫使 9 项 windowed 路径） | repeats 183 / 97 | 0.13622 / 0.13975 | 0.08149 / 0.08434 | 1.6715× / 1.6569× | 1.6766× / 1.6542× |
| `sampling_mixed`（65536 项：56% weights、28% fine/windowed、8% 宽指数回退、8% 角点/NaN/±0/subnormal） | repeats 15 / 19 | 2.41665 / 2.41655 | 2.05027 / 2.05261 | 1.1787× / 1.1773× | 1.1787× / 1.1771× |
| `sampling_weights_alpha`（65536 项，`bsBilinearChannelAlpha` 入口） | repeats 179 / 122 | 0.06889 / 0.07127 | 0.04435 / 0.04666 | 1.5534× / 1.5274× | 1.4654× / 1.5190× |

`sampling_mixed` 中约 8% 的输入仍走未改动的 19-limb `bsBilinearWide` 回退，主导该工作负载的总时间，因此混合加速低于纯 bounded 路径；诚实记录约 1.18×。所有时间均来自共享主机的 compute 微基准，受后台负载影响（例如 Run1 与 Run2 的绝对时间有几百分点波动），不能推导为物理显示 FPS、Electron 实窗帧时或特定 GPU 驱动汇编指令数。

## 未覆盖 / 非结论

- 只在 macOS arm64 / Apple M2 Pro / Metal 上做了真实 GPU 执行与计时；**未运行 Windows DX12 (FXC/DXC)、Vulkan 或其它 GPU 的硬件执行/计时**。Naga 跨后端测试证明解析/校验/生成 MSL/HLSL/SPIR-V 文本通过，不等价于这些驱动上的 GPU 语义或性能验收。
- GLSL 生成器 `--check` 与前端单测/渲染契约通过，但**未在真实 WebGL2 浏览器/GPU 上执行新生成的 `sampling.glsl`/`coverage64.glsl`**，也未做 WebGL 实窗像素读回或帧时比较。
- 基准是独立 compute 微基准与合成解析覆盖程序，不是完整应用场景、Electron 实窗或显示呈现；未测 shader 编译时长（仅比较了 Naga 产物大小与结构）。
- `bsBilinearWide` 的运行时 `wordLimit`/`termCount` 循环保留（其固定 `/32`、`%32`、`/2` 已替换为精确位运算，混合基准包含该回退路径）；`sampling.wgsl` 之外的其他着色器未改动。
- 128 位乘法的重排只依赖无符号模 2^128 加法结合律，已在随机/边界字模型和 GPU oracle 上验证；若未来修改 `cvProduct` 的输入范围或符号约定需重新做位级证明。
