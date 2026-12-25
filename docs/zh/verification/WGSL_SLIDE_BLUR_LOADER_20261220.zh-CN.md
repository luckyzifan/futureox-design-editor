# 滑窗盒式模糊：无除法分块装载与 8 KiB 工作组数组 · 2026-12-20

**集成结论**　把 `loadSlideTile` 从扁平下标 `idx / apron_len`、`idx % apron_len` 改为“每线程固定一行、沿行按 16 步进 taps”的映射，并把行跨度从 132 收窄到最大 apron 宽度 128（`array<u32, 2048>` = 8,192 B）。在 Apple M2 Pro 的真实 Metal 上，wgpu/Naga 的 tiled 与 tiledBlocks 路径从约 22–100 ms/次降到约 0.5–4 ms/次（18 组配对 ABBA 中位数改善 94.4%–98.0%），Electron/Chromium（Tint）路径改善 1.9%–36.6%；旧/新输出逐字节一致。原因有两部分：一是去掉每个 tap 的运行时 u32 除法/取模并上提行相关计算（在避开下述 8 KiB 陷阱后单独仍约 4%–11%）；二是旧 `shared_rgba8` 为 132×16=2,112 个 u32（8,448 B），单个工作组数组跨过 8 KiB 后在 Metal/Naga 路径落入约 20 ms 的慢路径，收窄到 8,192 B 即恢复。

## 范围

- 分支 `perf/wgsl-slide-blur-loader-1220`，基线 `origin/main` `dd23b616a`。工作期间 `origin/main` 被其他独立 PR（#4419、#4376 等）推进到 `3a802f391`；本分支只改下列文件，没有包含其他 PR 的改动。
- 去重检查：`slide-blur.wgsl` 上已有并已合入的改动为 #4073（16-tap block sums）、#4130（Dawn/Electron 对照与 vec2 压缩 block sums）、#4139（倒数盒式均值）；最近的 #4364 只改 solid-batch/vector 等，没有触碰本文件。检查时打开的 #4419/#4376/#4220/#4209 也不改 `slide-blur.wgsl`；未发现覆盖本装载映射或 8 KiB 工作组数组边界的 open PR/issue。
- 修改文件：
  - [slide-blur.wgsl](../../design-studio/crates/design-gpu-packet/shaders/slide-blur.wgsl)：`loadSlideTile` 映射与行内不变量上提；`TILED_STRIDE` 132→128，`shared_rgba8` 2112→2048。
  - [slide_blur_shader.rs](../../design-studio/crates/design-gpu/tests/slide_blur_shader.rs)：新增源码形状/工作组数组预算断言，以及真实 GPU 上 `slideBox`/`slideBoxTiled`/`slideBoxTiledBlocks` 对 CPU oracle 的逐字节对拍测试。
  - [cross_backend_shaders.rs](../../design-studio/crates/design-gpu/tests/cross_backend_shaders.rs)：既有 CPU 模拟器同步到“每行固定线程 + stride 128”的新映射。
  - 本记录及[验证索引](README.md)入口。
- 未修改公共 WGSL 绑定、uniform 布局、入口点名称、workgroup 尺寸、`slideBox` 回退路径、`blur_tap_1d`、`exact_box_mean`、`paired_bytes`、`store_tile_mean`、`shared_block_sums` 的 16-tap 分块算法和任何调度/管线选择逻辑。`device.rs`、`compositor.rs`、前端和构建脚本无需改动。

## 映射与等价性

旧装载函数把所有样本压平为 `flat_lane = ly * 16 + lx`，每次迭代 `idx += 256`，再对运行期非定值 `apron_len = 16 + 2 * radius` 做 `line_slot = idx / apron_len`、`tap_slot = idx % apron_len`；同一线程跨迭代对应不同行，所以每个 tap 都重复做 `line < lines_limit`、`fixed_q` 的 clamp/floor、`fixed_texel` 范围检查。新函数：

```wgsl
let line_slot = local_id.y;
let line = tile_fixed_base + line_slot;
// line 只依赖 line_slot：clamp/floor/fixed_texel/fixed_valid 在循环外一次算好
for (var tap_slot = local_id.x; tap_slot < apron_len; tap_slot = tap_slot + 16u) {
  // fixed_valid 时调用完全相同的 blur_tap_1d(...) 与 pack_rgba8_u32(...)
  shared_rgba8[line_slot * TILED_STRIDE + tap_slot] = packed;
}
workgroupBarrier();
```

- **覆盖恰好一次**：旧下标 `0..16*apron_len-1` 在 256 个 lane 与 `+256` 步长下每个整数恰好出现一次，故每个 `(line_slot, tap_slot)` 对恰好写一次。新映射中每线程固定 `line_slot = ly ∈ [0,15]`，`tap_slot = lx + 16k < apron_len`（`lx ∈ [0,15]`）；任意 `(line_slot, tap_slot)` 唯一对应 `ly = line_slot`、`lx = tap_slot mod 16`、`k = floor(tap_slot / 16)`。不再有任何运行期除法/取模，也没有遗漏或重复槽位。
- **写入值与零填充不变**：`line >= lines_limit`（`lines_limit` 仅由 uniform 的宽高/轴决定）或 `fixed_texel` 越界时旧代码写 0；新代码令 `fixed_valid = false` 并仍写 0。有效时调用参数与旧代码逐项相同，`fixed_q`/clamp/floor/`fixed_texel` 只是从循环内移到循环外（行相关、tap 无关），算术表达式顺序未改；`shared_rgba8` 的索引在 `TILED_STRIDE=128` 下仍按 `line_slot * stride + tap_slot`。
- **屏障与一致性**：入口在 `radius <= 0 || radius > 56 || width == 0 || height == 0` 时直接 return；该判断只读 uniform，整个工作组一致。`loadSlideTile` 内所有 256 个 invocation 都执行到同一个 `workgroupBarrier()`；循环内部没有屏障，循环后的读取仍被屏障隔开。按 [WGSL 规范](https://www.w3.org/TR/WGSL/#sync-builtin-functions)（`workgroupBarrier` 对 workgroup 地址空间提供 acquire-release 控制屏障，且必须在 uniform control flow 调用，见 [§17.11.3](https://www.w3.org/TR/WGSL/#workgroupBarrier-builtin) 与 [§15.2.10.4](https://www.w3.org/TR/WGSL/#uniformity-example4)），语义保持。
- **stride 128 不越界**：`radius <= 56` 时 `apron_len = 16 + 2 * radius <= 128`，装载写 `tap_slot ∈ [0, apron_len)`；tiled 计算读 `line_slot * 128 + (var_offset + k)`，最大 `15*128 + 15 + 112 = 2047`；tiledBlocks 的块和读 `block_start + k <= 7*16 + 15 = 127`，每行内均落在 0..127，且最大 `var_offset + window - 1 = 15 + 2r = apron_len - 1`，永不读到未装载的补零区。`shared_rgba8` 2,048×4 B = 8,192 B，加上 `shared_block_sums` 128×8 B = 1,024 B，总计 9,216 B，仍在 WGSL/WebGPU 最小保证的 16 KiB `maxComputeWorkgroupStorageSize` 以内（见 [WGSL Limits](https://www.w3.org/TR/WGSL/#limits) 表中 16384 字节一项）。
- **u32 除法/取模与边界检查**：WGSL 规定 `u32 /` 与 `%` 是精确整数商/余数（[算术表达式](https://www.w3.org/TR/WGSL/#arithmetic-expr)）。Dawn/Tint 的[整数范围分析文档](https://dawn.googlesource.com/dawn/+/refs/heads/chromium/8153/docs/tint/integer_range_analysis.md)说明其 robustness 边界检查消除只对已知范围/常量除数等特定形态生效，且非单值除数的 `%` 无法给出范围；Chrome 141 的 [Tint IR 与整数范围分析更新](https://developer.chrome.com/blog/new-in-webgpu-141?hl=en) 也把范围分析描述为减少昂贵边界检查的方向。因此把运行期 `idx / apron_len`、`idx % apron_len` 从每个 tap 移除、把行相关的 `floor`/clamp/范围判断移出 tap 循环，既减少算术也让索引形态更易分析。Naga 生成的旧 MSL 确认装载循环里存在 `naga_div(_e87, apron_len)` 与 `naga_mod(_e89, apron_len)`；新 MSL 中该循环已无这两个调用。

### 8 KiB 单工作组数组观测（真实 Metal，Naga MSL）

在本机 `Apple M2 Pro`（19 核 GPU，macOS 26.3，`wgpu 30.0.1`，`naga 30.0.1`，`--profile desktop-dev`）上，用同构的 16×16 微基准（每线程写/读 `array<u32, N>` 一次、一次 `workgroupBarrier`、写一张 1024×1024 输出）测得单个 `var<workgroup>` 数组大小与每次 dispatch 时间的关系（同进程内旧/新配对；原始日志 `array-cliff-microbench.log` 保留在 `.local/perf-wgsl-slide-blur-1220/`）：

| 单数组声明 | 字节数 | 新变体中位时间（ms/dispatch） |
| --- | ---: | ---: |
| `array<u32, 2047>` | 8,188 | 0.254 |
| `array<u32, 2048>` | 8,192 | 0.249 |
| `array<u32, 2049>` | 8,196 | 20.464 |
| `array<u32, 2112>`（旧 `shared_rgba8`） | 8,448 | 20.598 |
| `array<u32, 4096>` | 16,384 | 60.056 |
| 两个 `array<u32, 2048>`（各自 ≤ 8 KiB，总计 16 KiB） | 2×8,192 | 0.429 |

边界精确落在单个数组 > 8,192 B；两个各自 ≤ 8 KiB 的数组合计 16 KiB 仍快，说明触发点不是总共享内存量。Naga 生成的 MSL 对每个 workgroup 变量发射 `if (__local_invocation_index == 0u) { shared_rgba8_ = {}; }`（WGSL 规范要求 workgroup 变量默认零初始化，见 [WGSL 变量初始值](https://www.w3.org/TR/WGSL/#var-decls)），本机 Metal 栈对该聚合清零/线程组参数在超过单数组 8 KiB 时出现上述数量级慢路径；旧 `shared_rgba8` 2,112 字（8,448 B）正好超过边界，而 132 的额外 4 字 padding 是唯一超出 128 最大 apron 的部分。128 是 `radius <= 56` 时 apron 的精确最大宽度，因此收窄 stride 不改变任何访问范围或结果，只避免单个数组越过 8 KiB。旧 132 padding 原意是缓解 32-bank 共享内存冲突（见 [GPU Gems 3 第 39 章银行冲突与 padding](https://developer.nvidia.com/gpugems/gpugems3/part-vi-gpu-computing/chapter-39-parallel-prefix-sum-scan-cuda) 与 [NVIDIA NVISION 2008 CUDA 图像处理讲稿](https://www.nvidia.com/content/nvision2008/tech_presentations/Game_Developer_Track/NVISION08-Image_Processing_and_Video_with_CUDA.pdf) 的 tile apron/滚动盒式滤波讨论）；我们也在临时分支试验了保持 stride 128 的异或 bank swizzle（本机 wgpu tiled 慢约 5%–7%、Electron 无一致收益）与拆分带 padding 的数组（复杂度更高），均未优于当前实现。**其他 GPU/驱动（尤其 32-bank 共享内存架构）未实测**，是明确的后续验证边界。

## 真实验证

环境：`rustc 1.99.1`、`cargo 1.99.1`、macOS 26.3（25D125）、Apple M2 Pro（19 核集成 GPU，Metal）。Cargo 使用 `--locked --offline --profile desktop-dev`。共享主机上其他 agent 同时编译/测试，基准前后 `uptime` 负载均值达到 104.64 / 67.13，故所有对比都在同一进程内以 ABBA 交替顺序配对，原始样本保存在 `.local/perf-wgsl-slide-blur-1220/`。

### 宿主机 / 跨后端测试与源码

```sh
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --test suite_gpu_shaders
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --features hardware-tests --test suite_gpu_shaders slide_blur
```

- 无 `hardware-tests`：**15 passed / 0 failed / 17 ignored**；包含 Naga 解析、`all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv`（MSL/HLSL/SPIR-V 三后端生成）、更新的 CPU oracle 模拟与新增源码预算断言。
- `--features hardware-tests` 过滤 `slide_blur`：**5 passed / 0 failed**，其中 `slide_blur_shader::slide_blur_tiled_and_blocks_match_slide_box_and_oracle_on_metal` 在真实 Metal 上跑 1×1、5×3（分数 origin）、17×19（平移 origin）、37×33（越界 origin/裁剪源）、64×48 五种图像，半径 1/8/23/24/56/57，横/竖轴与 clamp 开关，逐字节对比 CPU oracle 与三个入口（约 0.64 s）。
- 独立旧/新对照程序（临时 example，不提交）在 Metal 上跑 1,064 次 dispatch、6,087,648 字节读回：覆盖 1×1..64×48 与 129×97、半径 1..56 及 57/64 回退、横/竖、clamp 开/关、整数/分数/越界 origin，三个入口的旧 WGSL 与新 WGSL 输出及 CPU oracle 全部逐字节一致（`parity-old-vs-final-metal.log`）。
- 静态 Naga 输出（`inspect-old.txt` / `inspect-new.txt`）：新/旧入口的 SPIR-V 字数分别约为 `slideBox` 3,232→3,205、`slideBoxTiled` 2,597→2,574、`slideBoxTiledBlocks` 3,299→3,308；`slideBoxTiledBlocks` 因上提分支后 Naga 未优化 IR 形态略增。Naga 不是优化编译器，字数变化不能单独证明性能；真实收益由下面的 Metal 执行数据与 8 KiB 微基准佐证。

### 1) wgpu / Naga（Metal）旧 vs 新

同一进程编译旧、新两个 shader 模块，`1024×1024` 与 `2048×2048`，半径 8（`slideBoxTiled`）与 24/56（`slideBoxTiledBlocks`），横/竖轴；每个测量在一个 compute pass 内连续 dispatch 4 次，计 `submit → device.poll(Wait)` 墙钟并除以 4（含提交与等待，不含读回；适配器不支持 pass 内 timestamp，无 GPU-only 时间戳）。10 轮 ABBA 交替顺序，每变体 20 个样本；训练/预热 3 次后计时；计时后各跑一次全画幅读回并断言旧/新输出完全相等。中位数、均值 ± 95% CI（t，df=19）与标准差（ms/dispatch）：

| 尺寸 | r | 轴 | clamp | 入口 | 旧中位 | 旧均值 ± 95% CI | 旧 σ | 新中位 | 新均值 ± 95% CI | 新 σ | 中位改善 |
| --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1024² | 8 | 横 | 关 | Tiled | 22.986 | 23.520 ± 0.634 | 1.356 | 0.653 | 1.051 ± 0.388 | 0.829 | 97.16% |
| 1024² | 8 | 横 | 开 | Tiled | 23.190 | 23.412 ± 0.520 | 1.111 | 0.678 | 1.114 ± 0.380 | 0.811 | 97.08% |
| 1024² | 8 | 竖 | 关 | Tiled | 22.831 | 22.855 ± 0.286 | 0.611 | 0.497 | 0.559 ± 0.058 | 0.125 | 97.82% |
| 1024² | 8 | 竖 | 开 | Tiled | 23.039 | 23.097 ± 0.350 | 0.748 | 0.495 | 0.561 ± 0.055 | 0.117 | 97.85% |
| 1024² | 24 | 横 | 关 | Blocks | 23.417 | 23.412 ± 0.318 | 0.680 | 0.887 | 0.971 ± 0.076 | 0.163 | 96.21% |
| 1024² | 24 | 横 | 开 | Blocks | 24.079 | 23.878 ± 0.341 | 0.729 | 0.961 | 1.598 ± 0.984 | 2.102 | 96.01% |
| 1024² | 24 | 竖 | 关 | Blocks | 24.413 | 24.207 ± 0.319 | 0.682 | 0.894 | 0.903 ± 0.068 | 0.145 | 96.34% |
| 1024² | 24 | 竖 | 开 | Blocks | 22.531 | 22.570 ± 0.528 | 1.128 | 0.913 | 0.939 ± 0.095 | 0.203 | 95.95% |
| 1024² | 56 | 横 | 关 | Blocks | 22.007 | 22.347 ± 0.582 | 1.244 | 1.236 | 1.508 ± 0.274 | 0.586 | 94.38% |
| 1024² | 56 | 横 | 开 | Blocks | 22.197 | 22.130 ± 0.267 | 0.570 | 1.108 | 1.225 ± 0.149 | 0.318 | 95.01% |
| 1024² | 56 | 竖 | 关 | Blocks | 22.350 | 22.575 ± 0.395 | 0.844 | 1.036 | 1.202 ± 0.208 | 0.444 | 95.36% |
| 1024² | 56 | 竖 | 开 | Blocks | 21.700 | 21.783 ± 0.254 | 0.542 | 0.925 | 1.054 ± 0.178 | 0.381 | 95.74% |
| 2048² | 8 | 横 | 开 | Tiled | 99.853 | 100.163 ± 2.325 | 4.967 | 1.975 | 2.095 ± 0.253 | 0.542 | 98.02% |
| 2048² | 8 | 竖 | 开 | Tiled | 99.956 | 98.964 ± 1.176 | 2.513 | 2.146 | 2.218 ± 0.272 | 0.582 | 97.85% |
| 2048² | 24 | 横 | 开 | Blocks | 103.684 | 103.347 ± 1.807 | 3.862 | 4.053 | 4.319 ± 0.465 | 0.994 | 96.09% |
| 2048² | 24 | 竖 | 开 | Blocks | 93.922 | 93.740 ± 0.922 | 1.969 | 3.181 | 3.304 ± 0.179 | 0.382 | 96.61% |
| 2048² | 56 | 横 | 开 | Blocks | 86.091 | 87.530 ± 1.858 | 3.970 | 3.742 | 3.912 ± 0.270 | 0.576 | 95.65% |
| 2048² | 56 | 竖 | 开 | Blocks | 86.167 | 86.970 ± 1.207 | 2.578 | 3.515 | 3.656 ± 0.203 | 0.434 | 95.92% |

中位改善范围 **94.38%–98.02%**，中位数 **96.21%**。主机负载导致个别新样本离群（例如 1024² r24 横 clamp 开的新均值被少数高值抬高），因此同时保留中位数、均值/CI、标准差和原始样本。仅做 stride 128（保留旧装载）与最终版本的同进程 8 轮对照显示，装载映射/上提在已避开 8 KiB 慢路径后仍带来约 4%–11% 的额外收益（2048² 六组均改善 4.1%–11.5%，1024² 受共享主机噪声影响部分为 0%–8%，原始 `contribution-old-stride128-vs-final.json`）。

### 2) Electron 44.7.0 / Chromium 152 WebGPU（Tint）旧 vs 新

用临时 Electron 脚本（隐藏窗口、sandbox、`device.createComputePipelineAsync`、真实硬件 adapter）在相同 M2 Pro Metal 上对 67×53 奇数尺寸跑 11 个半径 × 两轴 × clamp 开关 × 两 tiled 入口 = 88 组旧/新逐字节对拍，全部一致。随后在 1024²/2048²、半径 8/24/56、横/竖轴、clamp 开、batch 8/2（dispatch-to-map 含 queue/copy/map）做 8 轮 ABBA 旧/新对比（每变体 16 样本）：

| 尺寸 | r | 轴 | 入口 | 旧中位 ms | 新中位 ms | 中位改善 |
| --- | ---: | --- | --- | ---: | ---: | ---: |
| 1024² | 8 | 横 | Tiled | 0.669 | 0.500 | 25.23% |
| 1024² | 8 | 竖 | Tiled | 0.644 | 0.631 | 1.94% |
| 1024² | 24 | 横 | Blocks | 1.194 | 0.969 | 18.85% |
| 1024² | 24 | 竖 | Blocks | 1.150 | 0.763 | 33.70% |
| 1024² | 56 | 横 | Blocks | 1.575 | 1.050 | 33.33% |
| 1024² | 56 | 竖 | Blocks | 1.163 | 0.737 | 36.56% |
| 2048² | 8 | 横 | Tiled | 4.525 | 3.800 | 16.02% |
| 2048² | 8 | 竖 | Tiled | 5.075 | 4.075 | 19.70% |
| 2048² | 24 | 横 | Blocks | 5.550 | 4.125 | 25.68% |
| 2048² | 24 | 竖 | Blocks | 4.750 | 4.100 | 13.68% |
| 2048² | 56 | 横 | Blocks | 7.000 | 5.700 | 18.57% |
| 2048² | 56 | 竖 | Blocks | 8.475 | 5.450 | 35.69% |

中位改善范围 **1.94%–36.56%**，中位数 **25.23%**；Tint 路径的旧实现本来没有 8 KiB 慢路径，说明新的装载映射/上提本身在浏览器 WebGPU 编译路径也带来收益；单次 0.5–8 ms 含拷贝与映射，主机高负载下方差较大。

## 限制 / 非结论

- **不是端到端帧时间或 FPS**：以上只测独立 compute dispatch 到 `poll`/readback 的 GPU 计算吞吐；没有测 Electron 实窗呈现、画布帧时、物理刷新率或显示器延迟，不能从本微基准推出编辑器/FPS 结论。
- **平台范围**：真实 GPU 执行只在 macOS arm64 的 Apple M2 Pro Metal（wgpu/Naga 与 Electron/Tint）验证；未运行 Windows DX12、Linux Vulkan 或 NVIDIA/AMD/Intel GPU。`stride 128` 去掉了原先的银行冲突 padding，在 32-bank 架构上可能改变共享内存冲突表现；本机数据与 Electron 对照未出现退化，异或 swizzle 试验也未更快，但其他硬件仍需单独测量。
- **8 KiB 现象边界**：8 KiB 慢路径是在本机 macOS 26.3 / Apple M2 Pro / wgpu-Naga MSL 栈观测到的经验现象；是否由 Metal 编译器版本、驱动或 GPU 型号决定未定位到源码级根因。收窄到 8 KiB 是保守的共享内存预算优化，不依赖该现象在任何其他平台复现。
- **未运行 Dawn C++ `tools/webgpu-compare`**：本 worktree 没有构建好的 `compare-blur` 可执行文件与 Dawn SDK；Electron/Tint 对照和新增 wgpu 硬件对拍覆盖了真实 GPU 读回，但没有重跑 #4130 的 Dawn C++ 基线。
- **整数除法本身贡献有限**：在避开 8 KiB 慢路径后，无除法映射/上提的独立收益约 4%–11%（2048²）；大部分 94%–98% 改善来自把单个工作组数组从 8,448 B 收到 8,192 B。文档与 PR 不把总收益误归因于去除除法。
- 未修改也未重新验证其他模糊路径、窗口尺寸/调度、导出格式或前端代码；`slideBox` 回退与 >56 半径行为保持不变。
