# WGSL 有理滤波与精确前缀的加载/商估计优化 · 2026-12-21

**结论**　在不改变任何精确整数语义、舍入、NaN/±0 规则、协议下降级与绑定布局的前提下，基于 `origin/main` `198e9ea9b` 分支 `perf/wgsl-rational-loads-1221`：

- `rational-filter.wgsl`：每次通道只查询一次系数纹理维度，系数/分母连续字改为增量 2D 坐标读取；24 位长除改为 f32 提议商 + 精确多字乘减认证，最多 8 次修正，超出/估计无效时回退原 24 步长除。
- `certified-rational.wgsl`：对称 ±距离抽头共享一次系数加载与范围校验；新增维度 helper 供嵌入与探针统一使用。
- `certified-prefix.wgsl`：固化系数维度/2D 地址，连续读取距离 0..2 的 6 个字，去掉重复系数加载和 `prefixValueAt` 重复前缀存储读取，并展开 `prefixRoundDyadic` 的取负/最高位/保护位/低位粘滞位。
- `prefix-int256.wgsl`：每次像素只读取一次头/维度，缓存重复系数，去掉重复的 `prefixValueAt` 存储读取；`wide_round` 增加 f32 归一化提议商 + 256 位精确认证/修正与 24 步回退。

Apple M2 Pro / Metal 真机 wgpu 微基准（配对 ABBA，两次独立运行，输出逐字节一致）：精确滤波 1.15–1.79×（认证快速路径 1.27–1.30×），`prefixRational256` 1.81–2.32×，`prefixCertified` 1.017–1.023×。所有结论限于微基准与列出的验证范围，不是显示 FPS 或 Electron 端到端延迟。

## 1. 去重与边界

- 基线 `origin/main` `198e9ea9b`；`git fetch origin --prune` 后仍为该提交。
- 开放 PR 中 #4456 仅改 `slide-blur.wgsl`，#4419 为 gradient-phase-field，#4258/#4302/#4308 为已关闭未合并的前缀/认证着色器尝试；当前没有开放 PR 修改本次四个 WGSL 文件或其生成 GLSL。
- 未触碰其他 agent 的 worktree/branch（包括 `perf/wgsl-coverage-loops-1221`、`perf/native-opaque-fill-1221`），未触碰 #4456/#4457 等分支。
- 只修改：`rational-filter.wgsl`、`certified-rational.wgsl`、`certified-prefix.wgsl`、`prefix-int256.wgsl` 及其生成 GLSL（`rational-filter.glsl`、`certified-rational.glsl`）、嵌入探针（`filter-probe.ts`、`certified-filter-probe.ts`）、`rational_filter.rs`、新增前端单测与本文/索引。
- 保持不变的契约：`rfLoad(index)`、`rfChannel(point,axis,channel)`、`rfCertifiedLoad(index,dimensions)`、`prefixCertifiedLoad(index)`、`prefixCertifiedCoefficient(distance)`、`prefixCertified(base,x,length,interior,minimum,maximum)`、`prefixRational256(...)`、`wide_round(...)` 的名称/参数；`texture-prefix.wgsl` 的绑定布局、workgroup 尺寸、模式/下降级条件与 `u(48/49/50)` 协议；`exact_filter_shader()` 无模块级 `var<private>` 数组；纹理格式与上传路径不变。

## 2. 改动与精确性论证

### 2.1 `rational-filter.wgsl` / `rational-filter.glsl`

- **系数维度与连续字地址**：`rfChannel` 入口调用一次 `rfDimensions()`（`textureDimensions(sourceB,0)`），头字、分母字与每 tap 的 `cw` 个系数字通过 `rfPoint/rfNextPoint/rfLoadPoint/rfLoadAt` 读取；连续字只在起点做一次 2D 取模/除法，之后递增 `x` 并在行末回绕。`rfLoad(index)` 保留原单参实现供其他调用方使用。
- **精确商认证**：阶段 0/1 仍用原方式确定 `height` 与对齐除数（阶段 1 得到 `D_eff << 23`）。随后右移 23 位得到 `D_eff`；取分子最高非零字与除数最高字附近的 4 个字按 2^-32 权重转成 f32 得到提议 `candidate`。候选商最多修正 8 次：用 `bsMultiply` 做 `D_eff * candidate` 并从 `words` 精确多字相减（同时记录乘进位与借位）；若超调则把乘积加回恢复原分子并减 1，若余数仍 ≥ 除数则恢复后加 1。若 8 次内不满足 `0 ≤ 余数 < D_eff`，恢复原分子并把 `D_eff` 左移 23 位，走原 24 步逐位长除。认证成功后 `words` 就是精确余数、`quotient` 就是精确商，后续 RNE 比较与归一化代码原样保留。
- **语义不变**：所有大整数运算仍是精确 u32 多字模运算；f32 只用于提议商，任何偏离都被精确认证纠正或回退。除数/模板边界、NaN/Inf 的 tap 顺序规则、±0 规范化、舍入到最近偶数均未改变。生成器 `generate-rational-glsl.py` 继续逐字生成同一整数程序。
- **负对照记录**：还评估过在 `rational-filter.wgsl` 中配对 ±tap 共享系数加载；独立对比（pair vs no-pair）显示 1D 回退路径反而慢约 2.5%（2D 折叠仅 +3.4%），因此未纳入最终实现。

### 2.2 `certified-rational.wgsl` / `certified-rational.glsl`

- 新增 `rfCertifiedDimensions()`（内部调用 `textureDimensions(sourceC,0)`），`rfCertifiedChannel` 只查询一次维度；同时修复了既有 `certified-filter-probe.ts` 与当前 2 参加载签名不一致的问题（WGSL/GLSL 探针分别提供线性存储替代和 `rfCertifiedDimensions`）。
- 第二遍累加按 `distance=0..reach` 配对 `+distance/-distance`：先读两侧样本并跳过零尾数，再加载/校验一份 Q48/Q64 系数；负侧用上端点、正侧用下端点，宽度累加沿用 `cfAddWidth`。两遍循环中的第一遍（非有限值拒绝、同值检测、最小/最大指数与准入检查）保持不变，第二遍仅在已确认有限且准入后运行；模 2^128 整数加/减满足交换结合律，且注释中的绝对上界保证不发生溢出，故结果逐位一致。
- 非有限输入（NaN/Inf）在后台探针和硬件测试中按原规则下降级；真机 251 条认证向量（含 3 条非有限拒绝用例）185 accepted / 66 declined，0 差异。

### 2.3 `certified-prefix.wgsl`

- 新增 `prefixCertifiedPoint/Next/Word/LoadAt`，`prefixCertified` 入口只取一次 `size=textureDimensions(sourceC,0)`。距离 0..2 的 6 个字以一次除法定位后线性步行读取，`slope`/`intercept` 复用同一份 `first`，去除原重复的系数 1 加载；尾段 `d=interior+1..reach` 维护增量 `tailAt`，每个尾系数只在起点做一次除法。
- `prefixValueAt(base,x)` 原来重新读取 `prefixes[x]` 与 `prefixes[x+1]`；改为已在场的 `prefix_sub(afterCenter.sum,middle.sum)`，存储读取减少两次且值逐位相同。
- `prefixRoundDyadic` 展开 128 位取负、最高有效字/位查找、按字提取尾数与 guard bit/低位粘滞位判断（与 `1u << bit`、WGSL 移位模位宽语义一致），去掉内部的 `prefix_neg`/`prefix_high`/`prefixAnyLow` 循环与动态 vec4 下标。使用独立 BigInt RNE 预言机 `roundFraction` 对比 5512 个输入/量子组合全部一致。

### 2.4 `prefix-int256.wgsl`

- `prefixRational256` 每次像素只调用一次 `rfDimensions()`，并从源 B 头一次读取 `cw` 与 `reach`；`wide_coefficientAt(index,cw,dimensions)` 用增量 2D 坐标读取最多 6 个字，替代每次 `wide_coefficient` 重读 `rfLoad(0)` 并为每个字重复取模/除法；`wide_coefficient(index)` 保留单参包装。
- 缓存 `first=wide_coefficientAt(2)`/`second=wide_coefficientAt(3)` 后计算 `slope=first-second`、`intercept=first+slope`，消除重复加载系数 1；用 `prefix_sub(afterCenter.sum,middle.sum)` 取代重复的 `prefixValueAt`。
- `wide_round`：保留原 `dh/quantum/exponent/shift/对齐/溢出` 守卫及 24 步长除回退。新增 `wide_scaled_float`（按最高非零字归一化读取最多 4 个字为 f32）与 `wide_scale_pow2_words`，产生 f32 提议商（[0, 16777216] 才尝试，截断到 24 位）；`wide_mul_u32` 精确乘积与 `wide_add/sub/compare` 做最多 8 次逐 1 修正并认证 `residual < divisor`，否则进入原 `for(bit=23..0)` 长除。修正成功时 `remainder/mantissa` 与长除定义完全相同，后续 RNE/指数归一化不变。
- 新增 `prefix-int256-round.test.ts` 将生产 WGSL 函数转译为 JS 执行，输入覆盖 `divisionCases()`、边界位宽/量子/溢出/零/负值/拒绝守卫及 800 个随机 256 位案例（>10000 例），逐例对比强制回退版本与独立 BigInt 预言机；另用强制估计值覆盖 ±100/NaN/Inf/负值证明认证与回退行为。

## 3. Apple M2 Pro / Metal 微基准

环境：macOS arm64，Apple M2 Pro（19 核 GPU），`wgpu 30.0.1` Metal 后端，`rustc 1.99.1`，`cargo 1.99.1`，`desktop-dev` profile。仓库内不保留基准程序，复现所需源文件与原始 JSON 存于 `/Users/Apple/project/design-kernel/.local/perf-wgsl-rational-loads-1221/`（`bench_rational.rs`、`dump_wgsl.rs`、`old/`、`new/`、`bench_final*.json`）。

方法：基线为修改前 `origin/main` 组合出的 WGSL，候选为当前工作树；同一进程/设备内编译两套管线。每组先 2 轮预热，再执行 6 轮 ABBA（每轮 A B B A），即每组 12 个样本；每个样本重复足够多批次使单样本约 20–100 ms，取样本中位数、bootstrap 95% CI 与加速比；每次计时前后读回并逐字节比较两版输出（含 exact filter 的 RGBA32F 四通道合成结果与 prefix 结果/元数据缓冲），全部 0 字节差异。计时不含编码前的分配与读回，不是显示 FPS 或端到端时间。

工作负载：exact filter 使用前端 `exactFilterWgsl(true)` 组合（4 个 `FILTER_CHANNEL` 管线绘制到 `Rgba32Float` 目标），源 A 为平滑低跨度为 0 或宽指数交替高对比为 1 的 RGBA32Float，源 B/C 为 `RationalKernel::tent(radius)` 的 rational/certified 包解包为 RGBA32Float；`r38_2d` 把 127 字包按 width=92,height=2 折叠以覆盖 2D 寻址。prefix 使用 `prefixModule(true)` 组合（`prefixScan` + `prefixSolveRgb`，源 512×256，length=512，count=256，outputLength=384，即 98,304 像素/通道），wide 模式 bound=100 强制进入 `prefixRational256`，certified 模式 bound 取 `certified_prefix_plan` 的实际值；每例 256 行均被准入。

| 工作负载（每次迭代 ms） | 旧中位数 (95% CI) | 新中位数 (95% CI) | 加速比 | 第二次运行加速比 |
|---|---:|---:|---:|---:|
| exact certified 平滑 r=38.259 128² 1D | 1.823 (1.788–1.848) | 1.439 (1.412–1.443) | **1.267×** | 1.296× |
| exact 回退宽指数 r=33.755 64² 1D | 13.314 (13.259–13.348) | 11.597 (11.562–11.620) | **1.148×** | 1.152× |
| exact 回退宽指数 r=38.259 64² 2D 折叠 | 8.464 (8.456–8.481) | 7.179 (7.163–7.192) | **1.179×** | 1.178× |
| exact 回退宽指数 r=12.375 128² 1D | 2.701 (2.699–2.706) | 1.520 (1.508–1.551) | **1.776×** | 1.789× |
| prefix wide rational256 r=48.123 (cw=5) | 3.357 (3.348–3.384) | 1.856 (1.846–1.873) | **1.809×** | 1.816× |
| prefix certified tent r=48.123 | 0.539 (0.538–0.541) | 0.527 (0.525–0.528) | **1.023×** | 1.017× |
| prefix wide rational256 r=64.25 (cw=1) | 2.962 (2.953–2.980) | 1.282 (1.278–1.288) | **2.311×** | 2.318× |
| prefix certified tent r=127.999 | 0.521 (0.519–0.524) | 0.509 (0.508–0.510) | **1.023×** | 1.023× |

> 共享机器同轮 ABBA 对照；早期短批次（样本 <5 ms）噪声达 ±4–5%，表中为加长批次后的两次独立运行。绝对值在不同负载下会漂移，结论按同轮 A/B 比值为准。

Naga 30 生成的 MSL（组合模块）观察：`exact_filter_web` 1524→1986 行、`texture_prefix` 4897→5695 行；旧 MSL 中 `rfLoad`/`prefixCertifiedLoad` 每次调用内部都有 `sourceB/sourceC.get_width/get_height` 与 `naga_mod/naga_div`，新代码把维度提升到每通道一次、连续字以坐标递增；`prefixRational256` 旧 MSL 可见重复 `wide_coefficient(2)` 与重复 `prefixValueAt` 读取，新 MSL 只保留一次。源码体积上升是精确修正/回退分支的代价，不计入编译时间结论。

## 4. 验证（实际运行）

验证环境：隔离 worktree `/private/var/folders/.../perf-wgsl-rational-loads-1221`，`design-studio/target` 缓存构建，`--locked --offline --profile desktop-dev`；Metal 测试实际适配器均为 `Apple M2 Pro`。

| 检查 | 结果 |
|---|---|
| `cargo test --offline --locked --profile desktop-dev -p futureox-design-gpu --features hardware-tests --test rational_filter -- --nocapture` | **通过**：709 个 rational filter 向量（644 既有 + 65 新随机/次正规/±0/NaN/Inf）0 bit 差异；251 个 certified 向量（含 3 条非有限）185 accepted / 66 declined、0 差异 |
| `cargo test --offline --locked --profile desktop-dev -p futureox-design-gpu --test suite_gpu_shaders` | **通过**：14 passed / 0 failed / 16 ignored（含 `all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv`，Naga 校验并生成 MSL/HLSL/SPIR-V） |
| `vitest run` 定向 GPU/exact/prefix 测试（新 `prefix-int256-round.test.ts`、`certified-prefix-round.test.ts` 等 11 文件） | **通过**：11 files / 97 tests |
| `bun run --cwd frontend/design-client test:render-contracts` | **通过**：131 tests |
| `bun run --cwd frontend/design-mcp test` | **通过**：249 tests |
| `node frontend/design-client/src/kernel/gpu/prefix-scan64.test.mjs` | **通过**：6 tests |
| `python3 -m unittest discover -s design-studio/scripts -p 'test_generate_rational_glsl.py'` | **通过**：6 tests |
| `generate-rational-glsl.py --check` 与 `generate-certified-rational-glsl.py --check` | **通过**：生成 GLSL 与 WGSL 同源 |
| `node scripts/check-repo-contracts.mjs` | **通过**：0 violations |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | **通过**：28/28 |
| `rustfmt --edition 2024 --config skip_children=true design-studio/crates/design-gpu/tests/rational_filter.rs`、`git diff --check` | **通过**：无格式/空白差异 |
| 无头 Chromium（ANGLE Metal，WebGL2）编译检查 | **通过**：`exactFilterGlsl(true)` 与 `filter-probe` 组合片元着色器均编译成功（仅编译，未执行读回） |

基线与未覆盖/未通过说明（诚实边界）：

- `bun run --cwd frontend/design-client typecheck` 在未改动的 `src/kernel/graph.ts` / `module.ts` / `transform-delta.test.ts` 因生成绑定缺失既有成员失败（错误文件均不在本次改动内）。
- `bun run --cwd frontend/design-client test:node-entries` 在未改动的生成绑定/导入测试上失败；`node scripts/check-ratchets.mjs` 在当前 main 工作区报告 20 项既有基线与行数超限，全部位于未改动文件（`DesignAgentPanel.tsx`、`compositor.rs`、`Canvas.tsx` 等），本次修改文件不在违规列表中。
- 未在 Windows DX12 / Linux Vulkan / NVIDIA / AMD / 其他 Apple GPU 上执行；跨后端仅验证 Naga 解析/校验与 MSL/HLSL/SPIR-V 生成。WebGL2 GLSL 只做编译检查，未执行认证/滤波向量读回；原有 `check-certified-filter.ts` 依赖的 Playwright 浏览器版本与缓存不匹配未运行。
- 微基准是真实 Metal 上的隔离 compute/render pass 计时，非完整 Electron 窗口帧率、端到端延迟或显存结论；改动会增加源码/MSL 行数，可能增加首次管线编译开销。WGSL 规范对 f32 舍入与次正规冲刷不作跨实现固定保证，因此提议商只用于性能，正确性由两条精确整数认证/回退路径保证。

## 5. 参考资料（均已抓取验证）

- W3C, *WebGPU Shading Language* (Candidate Recommendation Draft, 2026-11-28)，[§17.7.1 textureDimensions](https://www.w3.org/TR/WGSL/#texturedimensions)、[§17.7.4 textureLoad](https://www.w3.org/TR/WGSL/#textureload)、[§8.8 整数除法/余数](https://www.w3.org/TR/WGSL/#arithmetic-expr)、[§8.10 移位按位宽取模](https://www.w3.org/TR/WGSL/#bit-expr)、[§17.5.52 round 最近偶数](https://www.w3.org/TR/WGSL/#round-builtin)、[§15.7.2 Finite Math/舍入与次正规说明](https://www.w3.org/TR/WGSL/#floating-point-evaluation)。
- Google Dawn/Tint, *Tint: Integer Range Analysis*，[文档原文](https://raw.githubusercontent.com/google/dawn/main/docs/tint/integer_range_analysis.md)（区间分析当前用于 robustness；textureLoad/textureDimensions 参数始终做边界钳制，说明不能依赖驱动消除运行时纹理维度操作）。
- gfx-rs wgpu/Naga 文档：[Naga crate 文档](https://wgpu.rs/doc/naga/index.html)、[naga::proc 模块（BoundsCheckPolicies 等）](https://wgpu.rs/doc/naga/proc/index.html)。
- Torbjörn Granlund & Peter L. Montgomery, *Division by invariant integers using multiplication* (PLDI 1994) 算法与正确性摘要，[算法页](https://algorithm.tamnd.com/granlund-montgomery-division)；Daniel Lemire et al., *Faster Remainder by Direct Computation*，[arXiv HTML](https://arxiv.org/html/1902.01961v3)（整数除法昂贵的背景与精确商/余数修正思想；本项目使用精确整数乘积认证而非逐字移植 magic-multiplier）。
- NVIDIA *GPU Gems 3*，[Chapter 39: Parallel Prefix Sum (Scan) with CUDA](https://developer.nvidia.com/gpugems/gpugems3/part-vi-gpu-computing/chapter-39-parallel-prefix-sum-scan-cuda)（前缀扫描/求和面积表与循环展开开销）；[Chapter 40: Incremental Computation of the Gaussian](https://developer.nvidia.com/gpugems/gpugems3/part-vi-gpu-computing/chapter-40-incremental-computation-gaussian)（对称核系数复用与纹理查表/重算权衡）；*GPU Gems* [Chapter 24: High-Quality Filtering](https://developer.nvidia.com/gpugems/gpugems/part-iv-image-processing/chapter-24-high-quality-filtering)（卷积核与纹理读取复用）。
