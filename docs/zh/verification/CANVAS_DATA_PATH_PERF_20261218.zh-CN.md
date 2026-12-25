# 画布数据通路性能分析与三平台优化 · 2026-12-18

## 范围

- 基线：main `12cfb6265`。候选：`perf/canvas-data-path-12cfb6265`，即同一基线加本 PR。最初的分析在 `5d51c2019` 上完成，变基后逐项复核；其间 main 合入的相关改动在下文单独标出。
- 方法：五路只读静态分析（线程间搬运、CPU↔GPU 传输与资源反复创建、着色器、缓存与调度算法、Windows / Linux / macOS 配置差异），结论逐条回到源码核对。能在 Node 里量测的做交替 A/B，像素一致性在真实 GPU 上做基线/候选逐字节比较。
- 本文把结论分成三类，引用时请勿混用：**已实测**、**静态阅读（未实测）**、**需在目标机实测后才能决定**。
- 分析和实测都在 Apple M2 Pro、macOS arm64 上完成。没有 Windows 或 Linux 实机数据。

## 结论

1. **线缆上的搬运已经基本是零拷贝。** 帧与瓦片的 `ImageBitmap`、`OffscreenCanvas`、`MessagePort`、编译包回复都走 transfer；`SharedArrayBuffer` 只承载 4 字节取消标志，不承载像素或数据包；主线程没有阻塞等待。读回瓦片在 transfer 前的 `.slice(0)` 已由 #4077 去掉，显示编码的拷贝已由 #4076 推迟到派发时。剩余拷贝是字符串（文档 JSON 逐跳克隆）和 worker 内部的解码拷贝。
2. **剩下的大项都是结构性的**，各自需要对应平台的实测：默认呈现方式每帧一次整帧 GPU blit、一次 GPU 队列排空和一次位图交接；呈现器瓦片纹理没有池；精确路径的 `rgba32float` 中间纹理与重复读；着色器里按像素重复加载的滤波系数。本 PR 不改这些。
3. **本 PR 只动“按构造逐位等价”的地方**：删除结果必然被覆盖的计算，以及重复的字符串构建和上传。真实 Metal 上，原生渲染覆盖了完整语料，网页渲染覆盖了定向输入和语料中的 22 例，这些范围内基线与候选的原始像素逐字节相同；网页侧其余语料没有完成对拍，原因见“验证”。
4. **三平台的证据不对等。** macOS 是唯一有实机 GPU 记录的平台；Windows 只有冷编译记录，GPU 首帧验收仍未通过；Linux 没有 GPU 路径验证，GPU 预算固定 1024 MiB，GPU 预检只探测内核设备节点。

## 本 PR 的改动

| # | 位置 | 改动 | 为什么不改变输出 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | [`gpu/mask-key-plan.ts`](../../frontend/design-client/src/kernel/gpu/mask-key-plan.ts)、[`gpu/renderer.ts`](../../frontend/design-client/src/kernel/gpu/renderer.ts) 的 `mask()` | 每条路径每帧、每个采样都要重建的两条查找字符串改为按路径对象缓存 | 字符串与原模板逐字符相同；缓存项记录全部输入字段，任何原地修改都会重算；不参与相等判断的哈希 | 单测对 5 种路径形态 × 8 个采样值比对原模板；16 种原地修改各自重算 |
| 2 | [`gpu/webgl.ts`](../../frontend/design-client/src/kernel/gpu/webgl.ts) 的 `begin()` | 同一批次里每个瓦片都重新分配并全量上传曲线纹理和顶点缓冲；改为与已上传内容比较，相同则跳过 | 上传的字节与原先逐字节相同，包括程序末尾补零的尾部；数组原地修改会被比较发现 | 单测用记录型 GL 替身核对上传内容、纹理形状、GL 状态残留和跳过路径 |
| 3 | [`vector.wgsl`](../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl) 的 `blendRN`，以及生成的 GLSL | 色相、饱和度、颜色、明度四种混合仍先算三次逐通道混合，再整体覆盖 | 模式 12–15 的四个赋值都在使用前覆盖全部分量；`channelRN` 是纯函数 | 源码约束测试；真实 GPU 上的像素对拍见“验证” |
| 4 | [`source-tile-retirement.ts`](../../frontend/design-client/src/kernel/source-tile-retirement.ts) | 淘汰排序在比较器内部反复计算保留等级；改为每个键只算一次 | 比较语义不变，稳定排序下顺序相同 | 单测 300 轮随机输入与原比较器输出逐项相等 |
| 5 | [`ProgressiveSurface.tsx`](../../frontend/design-client/src/kernel/ProgressiveSurface.tsx) 的 `onCutoff` | 平移期间每帧一次的 `console.debug` 改为仅开发构建输出 | 计数器照常更新，只去掉生产构建里的控制台调用 | 渲染路径不变 |
| 6 | `gpu/webgl.ts` | 上下文上限 `MAX_TEXTURE_SIZE` / `MAX_SAMPLES` 与 `filterChannel` 位置改为每上下文读取一次 | 同一上下文内这些值不变 | 单测 |

另外几点说明：

- **测过后放弃**：精确瓦片键 `coordinateSlot` 的逐字节十六进制拼接看起来低效。在 Node 24.12.0 上与三种等价写法交替对比，现有实现每次调用约 0.75–0.8 µs，最快写法只快 7–12%。每次瓦片只调用几次，不值得改。
- **已被 main 先行解决**：分析时还发现 `gradientT` 对线性、角度、菱形渐变多算一次 `sqrtRN`。#4070 已在 main 上完成同类且更彻底的删减，本 PR 不再重复。
- **生成物漂移（既有，与本 PR 无关）**：`design-studio/scripts/generate-rational-glsl.py --check` 在未改动的 main 上就报告 `vector.glsl` 过期，因为生成器输出的 `vec4 sample=…` 使用了 ESSL 3.00 的保留字，生成区块被手工修过而生成器没有回写。本 PR 只把 `blendRN` 一个区块按生成器输出手工同步，其余差异没有带入。
- **蒙版键缓存的收益（已实测，单线程微基准）**：2000 条路径 × 20 轮，原写法每路径约 0.94–1.7 µs，缓存后约 0.05–0.12 µs。主机当时负载 30–50，绝对值有噪声，差距在每个轮次都成立。着色器删减节省的指令数来自静态阅读，**没有**在 GPU 上计时。

## 线程间搬运（静态阅读）

| 通道 | 内容 | 现状 | 频率 |
| --- | --- | --- | --- |
| 渲染 worker → 主线程 | 每帧一个 `ImageBitmap` | transfer，零拷贝 | 每个呈现帧 |
| 主线程 → 渲染 worker | 文档 JSON、补丁、本机字体字符串 | 结构化克隆 | 每次文档同步 |
| 渲染 worker → 准备 worker / 原生准备 | 参数字符串；原生路径依次经过窗口、主进程、utility 进程、stdin 管道 | 多次克隆 | 每次编译 |
| 准备 worker → 渲染 worker | 编译包 | transfer，零拷贝 | 每次编译 |
| 渲染 worker → 主线程 | 读回瓦片 | transfer，零拷贝（#4077 起不再先复制） | 每个读回瓦片 |
| CPU 瓦片 | worker 编码 → 主线程 → 再导回 worker | 位图两次过界，最多四次整瓦片复制 | 每个 CPU 瓦片 |

`SharedArrayBuffer` 只用于取消标志（`kernel/preparation-channel.ts`、`native-preparation.ts`）。`kernel/gpu/worker-offscreen-presenter.ts` 里的相机邮箱没有生产调用方，对应的 `VITE_DESIGN_WORKER_OFFSCREEN_PRESENT` 也只在开关表、模块和测试里出现。

可做但需要先定契约的候选：

- 字符串改成 UTF-8 字节传输，需要内核提供接收字节的入口。
- CPU 瓦片像 GPU 瓦片一样在 worker 内自导入，省掉 worker → 主线程 → worker 的往返。

## CPU↔GPU（静态阅读）

| 类别 | 位置 | 说明 |
| --- | --- | --- |
| 等待 | [`gpu/resident-presenter.ts`](../../frontend/design-client/src/kernel/gpu/resident-presenter.ts) `present()` | 默认的原子呈现每帧 `onSubmittedWorkDone()` 后才 `transferToImageBitmap()`，CPU 与 GPU 串行；`VITE_DESIGN_CAMERA_REPROJECTION='0'` 分支和 opt-in 的 worker 呈现才去掉 |
| 等待 | [`gpu/webgpu.ts`](../../frontend/design-client/src/kernel/gpu/webgpu.ts) `finish()` | 交互呈现和每 4 次呈现提交等待一次队列；内存吃紧时的准入检查点会排空队列 |
| 整帧 blit | 同上 `present()` | 每次呈现把后台缓冲整帧复制到画布纹理 |
| 反复创建 | 呈现器 `capture()` / `release()` / `replace()` | 每次重栅格化新建纹理、视图、绑定组，释放时 `destroy()` |
| 反复创建 | [`gpu/renderer.ts`](../../frontend/design-client/src/kernel/gpu/renderer.ts) `reapCompletedFreeTextures()` | 每帧开头把空闲池裁到每种尺寸两个；这是有意的驻留策略，调整属于预算策略 |
| 反复创建 | `webgpu.ts` 的 MSAA 蒙版暂存 | 每帧新建 |
| 已在 main 处理 | `gpu/texture-prefix.ts` | #4080 已复用前缀绑定组与纹理视图 |
| 已良好 | 统一块单缓冲加动态偏移、曲线与顶点增量镜像、图像与核缓存、`GpuBindingCache` | 无需处理 |

**需在目标机实测后才能决定**：双后台画布让第 N+1 帧与第 N 帧的 GPU 执行重叠；呈现器纹理池（须等拥有它的提交完成后再复用）；空闲池按预算保留高水位。纹理分配与释放的开销在 Vulkan（Linux）和 D3D12（Windows）上通常比 Metal 高，但本机没有量过。

## 着色器（静态阅读，均未在 GPU 计时）

| 发现 | 位置 | 类别 | 需要的验证 |
| --- | --- | --- | --- |
| 精确有理滤波器每像素每抽头从 4 倍膨胀的 `rgba32float` 纹理重新加载系数字 | `design-gpu-packet/shaders/rational-filter.wgsl` 的 `rfLoad` | 提升为 uniform 或 u32 存储缓冲，整数为同一个值 | 绑定布局变更；多厂商 GPU 对拍 |
| RGBA 精确滤波跑 4 个通道遍，每遍读整份系数 | `webgpu.ts` 的 `FILTER_CHANNEL` 管线 | 合并或共享系数缓存 | 每线程约 1.4 KB 私有暂存，可能溢出 |
| 前缀扫描每个纹素读两次、只用一个通道 | `gpu/texture-prefix.wgsl` 的 `prefixScan` | 合并每行每通道的最小/最大遍 | 不改算术即可 |
| `prefixSolve` 重复读取已有的前缀对；窄扫描仍存 32 字节 | `gpu/texture-prefix.wgsl` | 相同操作数复用，窄扫描存 16 字节并翻倍每频带行数 | 编译器可能已做公共子表达式消除 |
| 模式 65 的分数帐篷权重每像素每抽头用 128 位整数推导 | `vector.wgsl` 的 `tentSideQ24` | 半径为 uniform 时改为 CPU 预计算的同一整数表 | CPU 移植与对拍 |
| 整数中心采样为探测非有限邻居多读三个纹素 | `design-gpu-packet/shaders/sampling.wgsl` | 上传已证明有限时省 6 次读取 | 需要生产者到消费者的有限性证明 |
| 字节帐篷前缀每元素存 16 字节、`.y` 通道无用；每步两次屏障 | `gpu/byte-tent-prefix-scan.wgsl` | 存 12 字节；乒乓数组只需一次屏障（opt-in 路径） | 对拍 |
| 呈现器用隐式导数 `textureSample` 采样单级纹理 | `resident-presenter.ts` | `textureSampleLevel(…, 0)` | 显示路径需要单独的呈现对拍，本 PR 未改 |
| WebGL 回退：`rfLoad` 从纹素读取循环边界与数组下标 | `gpu/rational-filter.glsl` | 改为 uniform，帮助 ANGLE/D3D | 值相同 |

采样方面没有发现问题：合成器只用 `textureLoad` / `texelFetch` 加手工双线性，没有非均匀分支里的采样，手动双线性是有意为之（硬件插值的量化会破坏 SDR 一致性）。

## 缓存与调度（静态阅读）

| 缓存 | 键 | 淘汰 | 上限 | 记账字节 |
| --- | --- | --- | --- | --- |
| `ExactTileCache` | 26 字段 JSON 命名空间 + 112–160 位十六进制坐标 | Map 上的 LRU | 128 MiB | 是，另计 witness 副本 |
| `OwnerTileCache` | 画布与交互两个所有者共用同一 LRU | 同上 | 同上 | 同上 |
| `PageResidencyCache` | 9 字段 JSON 作用域 | 按页 | 32 / 96 / 192 MiB | 是，每次读取重新估算 |
| `TileCache`（LOD 快照） | 5 个原始浮点 | Map 上的 LRU | 16 MiB | 是 |
| `DecodedImageCache` | URI + 变体 | Map 上的 LRU | 64 MiB | 是 |
| `CoverageCache` | 9 字段字符串 + 内核指纹 | 单遍游标，钉住当前帧 | 64 MiB / 4096 | 是，CPU 与 GPU 合计 |
| `GpuBindingCache` | 资源编号的 FNV 哈希 + 动态偏移 | 侵入式 LRU，回收条目 | 2048 条 | 否 |
| `NativeSourceSurface` 瓦片表 | 瓦片键 | 带等级排序到恰好 `keep` | 仅按个数，`max(32, 3 × 计划)` | **否** |

调度本身不贵，开销在外围：

- `ProgressiveSurface.tsx` 的 `receive()` 每收到一个瓦片都做多遍 O(N) 扫描；两个无依赖的 `useLayoutEffect` 每次 React 提交重算驻留；`compositeCacheUse()` 同一次提交内结果相同却按瓦片重算。
- `coverage-priority.ts` 的 `prioritizeUncoveredTiles` 是 O(T×R)，每个分块调用两次。
- 没有二叉堆：`RenderMailbox`、`render-work-queue.ts` 是线性扫描；规模小，影响有限。
- 过期工作的取消链路（所有者票据、代次、`RenderMailbox`、`CpuTileWorkerPool`）与“可见先于预取”的次序已经完备。

候选：驻留估算改为增量账本；按提交而不是按瓦片做准入；`NativeSourceSurface` 瓦片表加字节上限与低水位；所有者分表避免拖动期间的姿态瓦片挤掉已稳定的画布瓦片。这些都会改变驻留结果，需要先在目标机量命中率与峰值内存。

## 三平台差异与建议

| 方面 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| 实机 GPU 记录 | 有（Apple M2 Pro，120 Hz，Metal） | 只有冷编译；GPU 首帧验收仍为失败 | 无 |
| 画布程序冷编译 | 秒级 | Dawn D3D12 + DXC：`COMPOSITOR_MODE=12 → rgba32float` 74–155 s，4 个程序 430–490 s 未完成（见 [Windows 记录](WINDOWS_GPU_COLD_START_20261205.zh-CN.md)） | 未测 |
| 宿主 GPU 预算 | arm64 且内存充足时 2048 MiB | 按内存与视口计算 256–2048 MiB，窗口创建时采样一次 | 未派生，渲染器默认 1024 MiB |
| GPU 预检 | 无 | 显示探针（DisplayConfig + GDI） | 只探测 `/dev/dri`、`/dev/dxg`、`/dev/nvidia*`，不探测 Vulkan ICD |
| 冷启动回退预算 | 无 | 8 s + CPU 参考首帧 | 无，等满 30 s 静默上限 |
| WebGPU 后端 | Dawn Metal | Dawn D3D12 | Dawn Vulkan；无 Vulkan ICD 时回退 WebGL2 或 CPU |
| 原生后端 | Metal | DX12（FXC 默认，DXC opt-in） | 仅 Vulkan |

按平台的建议（都**需在目标机实测后才能决定**）：

- **Windows**：在当前构建上重跑 `check-sketch-performance.ts --electron`（冷/热缓存、两块适配器），补上 GPU 呈现的端到端记录；度量跨显示器移动后的预算是否需要随 `display-metrics-changed` 刷新；着色器冷编译仍需在管线分组或循环结构上处理，本 PR 的删减不解决它。
- **Linux**：先建立第一份真实 GPU 基线（Intel / AMD / NVIDIA，X11 与 Wayland）；在没有 Vulkan ICD 的主机上量首帧时间，再决定是否把冷启动预算和 CPU 参考首帧扩展为 Linux 的宿主启动决定。本 PR 的 WebGL 回退上传镜像对“有渲染节点但没有 Vulkan”的主机直接有效。
- **macOS**：`fast-rgba8` 行编码器已编译但未启用（`build.mjs` 的 `nativeFeatures` 不含它），启用前需要 arm64 上的基准与混合一致性测试。2026-12-22 已在 Apple M4 上完成实测并按目标启用，见[`fast-rgba8` 行编码器实测](FAST_RGBA8_M4_20261222.zh-CN.md)。另外本次验证发现系统 Chrome 159 的 ANGLE Metal 后端在本机渲染部分语料时会出现 Metal GPU Hang（见“验证”）；产品运行时自带的 Chromium 是否同样受影响没有验证，建议单独立项排查。

## 验证

主机 Apple M2 Pro、macOS arm64；Node 24.12.0、Bun 1.4.0、Rust 1.99.1。像素对拍通过系统 Google Chrome 159 的无头模式运行仓库 `scripts/check-gpu-parity.ts` 的逻辑：仓库固定的 Playwright Chromium 构建在本机未安装，因此用一个临时入口改为 `channel: 'chrome'`，该入口没有提交。适配器报告为 `apple / metal-3`；WebGL2 走 ANGLE 的 Metal 后端（对拍入口在 darwin 上传入 `--use-angle=metal`）。

| 命令或检查 | 结果 | 验证范围 |
| --- | --- | --- |
| `bun run test --maxWorkers=2`（受影响的 30 个 Vitest 文件：蒙版、覆盖率、渲染器、瓦片调度、原生源表面等） | 349 项通过 | JS 单测与 jsdom；main 自身另有 6 个与本分支无关的失败用例，见下文 GitHub Actions 一项 |
| `bun run typecheck` | 通过 | `tsc --noEmit` |
| `node scripts/check-repo-contracts.mjs` | 0 违规 | 仓库契约 |
| `node scripts/check-ratchets.mjs` | 15 项棘轮保持或下降，文件行数预算满足 | 仓库棘轮（CI 的 `repo-contracts` 作业会跑同一脚本） |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 28 通过 | 仓库契约 |
| `bun run --cwd frontend/design-client test:render-contracts` | 125 通过 | 渲染契约 |
| `bun run --cwd frontend/design-mcp test` | 243 通过 | MCP |
| `python3 -m unittest design-studio/scripts/test_generate_rational_glsl.py` | 5 通过 | GLSL 生成器 |
| `bun run --cwd frontend/design-client build:kernel:reuse` | 两边各自重建；基线命中共享缓存 | WASM 与生成绑定对齐各自的 Rust 源 |
| `cargo test --locked --profile desktop-dev -p futureox-design-gpu --test suite_gpu_shaders` | 9 通过 / 0 失败 / 14 忽略 | naga 解析共享 WGSL，并编译到 MSL、HLSL、SPIR-V |
| `cargo test --locked --profile desktop-dev -p futureox-design-gpu --features hardware-tests --test native -- --test-threads=1`，独占 GPU，先基线后候选，开启 `DESIGN_GPU_TEST_ARTIFACTS` | 基线 34 通过 / 5 失败 / 1 忽略；候选 35 通过 / 4 失败 / 1 忽略；两边各 1406 个产物文件逐字节相同，其中含共享语料 265 例 × 2 档的 CPU 与原生输出 | 真实 Metal 上的 Rust 原生渲染（wgpu） |
| 定向对拍：4 种渐变 × 4 个角度 × 4 种底色 × 透明度，另一组渐变上叠 6 种混合 | 18 个原始输出文件逐字节相同（每边各跑两次，同一构建的两次运行也相同）；GPU 对 CPU 的比较结果与绘制调用数两边一致：analytic 与 figma 档 0 字节差异，figmaSubpixel 档两边同样有 92 与 46 个字节相差 1 | 真实 Metal，WebGPU 与 WebGL2，三档采样 |
| 完整语料 265 例（分块） | **未完成**。已完成 22 例：198 个原始输出文件逐字节相同，GPU 对 CPU 的比较结果与绘制调用数两边一致；其余 243 例没有完成，原因见“对拍说明” | 真实 Metal，WebGPU 与 WebGL2，三档采样 |

### 对拍说明

- 网页侧对拍比较的是基线与候选的**原始输出文件**（每个场景、每个后端一份 RGBA，受管理文档另有线性浮点），逐字节比较，并核对 GPU 对 CPU 参考的比较结果与绘制调用数两边一致。
- 原生套件两边各有 4 个用例在**未改动的 main** 上稳定失败，失败数值两边相同，这里没有修复：`dirty_tile_cache…` 是 wgpu 的缓冲区 unmap 断言；弧线与拐角 (16, 131)、描边端点 (16, 176)、Sketch 组着色 (255, 2909) 是原生与 CPU 的差异数。
- 两边唯一的通过/失败差异来自 `progressive_background_blur…`，这个用例本身不稳定：整套运行里基线失败、候选通过；单独重跑 8 轮（两边交替）后基线 8 次失败，候选 6 次失败、2 次通过，每次都是同一个原因（`tests/native.rs:1838` 的 `gpu.render` 返回 `Non-finite GPU float output`）。它导出的产物（`977-*`）两边逐字节相同。所以这项差异不是本 PR 引入的回归，但非有限输出是 main 上既有的问题，本 PR 没有处理。
- 比较的 1406 个产物文件是：1066 个 RGBA、336 个线性浮点、4 个 JSON。其中共享语料 265 例 × figma、figmaSubpixel 两档的 CPU 与原生输出全部在内。
- 网页侧完成的是语料第 24–47 例（19 例）和第 50–53 例（3 例），共 66 个场景、198 个原始输出文件。其中 figma 档第 26 例在两边同样未过严格对拍（WebGPU 与 WebGL2 各有 46 个字节相差，最大 3）。
- 其余 243 例没有完成。系统 Chrome 159 在本机渲染一部分语料时，Metal 命令缓冲区返回 `kIOGPUCommandBufferCallbackErrorHang`，ANGLE 报 context lost，GPU 进程重启，页面崩溃（日志位置 `mtl_command_buffer.mm:705`、`ContextMtl.mm` 的 `checkCommandBufferError`）。基线同样如此，同一个用例也不是每次都崩：基线在同一个 18 例分块上先通过、后崩溃；第 59 例两边交替各跑 4 次，各崩溃 1 次。
- 验证期间主机两次因 GPU 驱动内核崩溃重启（`panic-full-2026-12-19-000932`、`panic-full-2026-12-19-105244`，均为 `GFX DATA ABORT … agx_interrupt(4)`）。两次发生时对拍都在运行，机上同时还有其他会话的进程，无法单独归因。考虑到这个风险，没有继续在网页侧补跑语料。
- 网页侧缺的是其余 243 例在 WebGPU 与 WebGL2 上的基线/候选比较，以及 analytic 档的完整语料；原生侧的语料覆盖不受影响。

## 未验证的范围

- **没有 Windows / Linux 实机运行**：没有 DXC 编译时间，没有 Vulkan 路径，没有这两个平台的帧时间。
- Rust 原生渲染只在 macOS 的 Metal 上做过像素对拍，没有在 Windows（DX12）或 Linux（Vulkan）上渲染；三后端的着色器只验证到 naga 编译通过。
- 原生硬件套件在本机没有全绿：4 个用例在**未改动的 main** 上稳定失败（弧线与拐角、描边端点、Sketch 组着色的原生/CPU 像素差异，以及一个 wgpu 缓冲区 unmap 断言），另有 1 个用例不稳定（渐进背景模糊，读回的浮点输出含非有限值）。基线与候选的失败数值逐项相同，这里没有修复，详见“对拍说明”。
- 原生硬件套件对并发 GPU 负载敏感（最初在 `5d51c2019` 上观察到）：与 Chrome 对拍同时运行时，语料用例在基线上出现数百处失败且每次数字不同。只有独占 GPU 的那次运行有效。
- Electron 的真实窗口没有跑；对拍用的是系统 Chrome 159，不是产品运行时，也不是仓库固定的 Chromium 构建。
- **网页侧的完整语料对拍只完成了 22 例。** 系统 Chrome 159 在本机渲染一部分语料时出现 Metal GPU Hang，页面崩溃（基线即如此）；验证期间主机还两次因 GPU 驱动内核崩溃重启。其余 243 例需要在不会触发这个问题的机器或仓库固定的 Chromium 构建上补跑，补跑之前不能说网页侧的完整语料逐字节相同。
- 呈现路径（`present()` 的 blit、栅栏、位图交接）不在对拍覆盖内，本 PR 没有改它。
- 没有测帧时间。本文所有性能数字要么是 Node 单线程微基准，要么是静态阅读的指令估计。
- WebGL 回退的上传镜像有记录型 GL 替身的单测，网页侧已完成的部分（定向输入与 22 例语料）覆盖它在真实 WebGL2 上的上传路径，但只在 macOS 的系统 Chrome（ANGLE Metal 后端）上跑过；Windows 的 ANGLE/D3D 与 Linux 的 ANGLE/Vulkan、Mesa 没有运行。没有单独计时。
- 原生套件在未改动的 main 上并非全绿。本 PR 的原生结论是“与基线逐字节相同”，不是“套件通过”。
- 像素对拍跑在去掉两行注释之前的候选上：`ProgressiveSurface.tsx` 里为 `console.debug` 改动加的两行注释后来为了满足文件行数棘轮被删除，其余源码与本分支相同。
- GitHub Actions 由 PR 自动触发，本机没有另行触发。`repo-contracts`（Linux）的行数棘轮曾因上述两行注释失败（4931 行，上限 4929），删除后通过。去掉注释后的提交上，`desktop-linux`、`desktop-macos`、`frontend-typecheck`、`frontend-tests (4)`、Linux 与 macOS 的 `repo-contracts`、`rust-format`、`wasm-kernel-windows` 通过；`wasm-kernel` 有一次因 crates.io 下载超时失败，同一提交的另一次运行通过。其余失败的作业都与本分支无关：
  - `rust-test`、`rust-clippy`：main 上既有的 `design-native-accel/csrc/pixel_simd.cpp:439` 在 x86_64 GCC 下编译错误（`cannot convert 'const __m128' to '__m128i'`）。本分支没有改动该文件，当天其他分支同样失败。
  - `frontend-tests (1)(2)(3)`：6 个用例，分布在 `stroke-normalization`（三个精度契约）、`wave3c-perf-hygiene-2170`、`import-fig-issues-2817-2820`、`theme-hover-overlay-2734-2748`。其他分支的 CI 上同样失败；本机在未改动的 main `12cfb6265` 和本分支上运行这 4 个文件，结果相同（各 6 个失败、34 个通过，失败位置一致）。
  - `repo-contracts-windows`、`repo-contracts-windows-2022`：`design-desktop` 宿主套件里一个关于语法错误信息的断言失败；同一作业里的行数棘轮通过。
