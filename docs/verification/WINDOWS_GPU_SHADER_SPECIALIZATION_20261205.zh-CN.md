# Windows Electron 画布着色器入口特化与采样结构（2026-12-05）

本记录只证明一台 Windows 11 机器上的运行：合成器着色器模块新增的入口特化、以及采样结构重排，在两块适配器上与基线程序**逐位等价**，并把冷编译耗时降到了多少；外加真机桌面应用在开源 `.fig`/`.sketch` 上的冷启动时间线，以及 30 个开源文件的导入扫描。它**没有**得到 GPU 呈现的真机画面和帧时间，不代表 macOS、Linux 或打包安装包。前一记录见 [Windows Electron 画布 GPU 冷启动与首帧回退](WINDOWS_GPU_COLD_START_20261205.zh-CN.md)。

## 环境

- Windows 11（内核 10.0.22621）x64，远程桌面会话；运行时间 2026-12-05 晚间到 12-06 凌晨
- 12th Gen Intel Core i9-12900H，20 逻辑核，64 GiB 内存
- 适配器：Intel Iris Xe Graphics（`gen-12lp`，Chromium 默认选择）；NVIDIA GeForce RTX 3070 Ti Laptop GPU（`ampere`，只在宿主传入 `--force_high_performance_gpu` 时使用）
- Electron 44.7.0，Chromium 152.0.7977.130，Dawn D3D12 后端；宿主 Node v24.23.0，Bun 1.4.5
- 真机窗口 1280×820，`requestedPixelRatio` 1.5，每次启动使用全新的隔离用户目录（Dawn 管线磁盘缓存为冷）；另有一组四次启动复用同一个验收 profile
- 本机 `core.autocrlf=true`。差分用的模块统一为 LF；从运行中的产品捕获的模块保持 CRLF 原样
- 本机注册表 `TdrDelay=60`、`TdrDdiDelay=60`（Windows 默认 2 秒和 5 秒）。当晚系统事件日志里有 7 次显示驱动重置（`Display` 4101）：`igfxn`（Intel）4 次（20:59:00、21:18:24、23:22:33、23:54:15），`nvlddmkm`（NVIDIA）3 次（21:01:45、23:35:22、23:52:16），另有 10 条 `nvlddmkm` 153。**每一次都对应仓库外差分页正在执行的一个配对**，起因是差分页喂给着色器的对抗性输入，不是编译，也不是产品的改动（见“差分输入引发的驱动重置”）。之后的差分改用有界输入，由一个守护脚本在设备丢失后跳过该配对、换新进程续跑

## 源码、构建与夹具

| 项 | 基线 | 候选 |
| --- | --- | --- |
| 源码 | `3497984`（分支 HEAD） | 基线 + 本分支工作区差异 |
| 桌面应用 | 未单独构建 | `node frontend/design-desktop/scripts/build.mjs`（`release` profile），`assertCurrentDesktopBuild` 通过 |
| 着色器模块 | HEAD 的驱动入口模板与 `sampling.wgsl` | 工作区 |

差分用的模块不是手写的：一个仓库外的脚本用产品自己的拼装函数（`exact-filter.ts`、`image-resolve-step.ts`、`gradient-paint-over.ts`、`managed-background.ts`、`gradient-phase-field.ts`、`display-arithmetic.ts`、`image-coordinate-source.ts`、`scalar-coverage.ts`、`gradient-window-source.ts`、`wgsl-specialization.ts`）和驱动里的入口模板，构建四种模块变体——桌面默认的托管精确模块、浏览器端的显示数学模块及其关闭原生除法的版本、非托管的字节模块——以及它们的特化版本。“基线”模块用 HEAD 的入口模板和 `sampling.wgsl` 以同样方式构建，它与此前从运行中的基线产品捕获的模块在统一换行符后逐字节一致，说明构建脚本没有偏离产品。

真机夹具（均在 `testing/fixtures/` 下，均为仓库内公开来源的文件）：

| 文件 | 字节 | SHA-256 |
| --- | --- | --- |
| `fig-tools-public-20261106/fig2sketch/tests/data/vector.fig` | 29 836 | `3802d80f8581af7d4b1aa90ccf946dc1c656fb281daa22cd3eb4b8cad7cfc865` |
| `fig-tools-public-20261106/fig2sketch/tests/data/structure.fig` | 107 662 | `2625997d999ecec64de7f8f8c2e4c57a714f1006e362ba79a118ae9606113b50` |
| `fig-tools-public-20261106/fig2sketch/tests/data/sections.fig` | 39 451 | `7b2693f9bd69ddad2f91404a6bb1041931bd4744f5b52644b8fc74b4868fd768` |
| `fig-tools-public-20261106/fig2sketch/tests/data/corners.fig` | 31 478 | `2d1aa94b4fffa882bb229dfebd7c5e30ed6fc9ae3390071cb40c953ff2d942b6` |
| `sketch-official/file-format-series/color-library.sketch` | 5 261 | `78fb63a1e435ec4f1c042ef5e01ec6256a9023f1b3503a9fe82b72fc8b54b93a` |

每次运行后重新计算原件哈希，与打开前一致。

## 改动

- `design-studio/crates/design-kernel/shaders/sampling.wgsl`：`bsBilinear4` 用一个通道循环代替四份内联的通道程序。函数签名和数值不变。
- `webgpu.ts` 的 `exactShadowOver`：四个角的值用循环计算，代替四份内联调用。
- `wgsl-specialization.ts`（新）：对驱动绑定的每个管线常量和字面量实参，在模块末尾追加一份去掉了已判定分支的入口克隆；通用入口保留。只化简纯读取条件，循环和 `switch` 整体保留，有任何不认识的形状就不产出克隆。
- 驱动用 `compositorStage()` 为每条管线选择克隆；模块带克隆校验一次，校验失败就退回通用程序和常量。`VITE_DESIGN_SHADER_SPECIALIZATION=0` 关闭克隆。
- `constantCompositorModes`：所有会绑定到 `fragment` 入口的模式，特化按它申请克隆，测试检查它与 `compositorModes` 同步。
- 桌面真机检查脚本（`check-real-canvas-regression.mjs` 等 6 个）：应用目录改为 `path.resolve(...)`，去掉 `fileURLToPath(new URL('..', …))` 在 Windows 上的结尾分隔符（见“真机检查脚本的启动缺陷”）。

## 逐位差分

方法：仓库外的差分页为每对配对创建两条管线，使用与产品相同的显式布局（动态偏移的 uniform、四张浮点纹理、一张掩码纹理、一个只读存储缓冲）。300 组固定种子的输入覆盖页面矩形、纹理矩形、程序槽位，以及普通值、特殊值和非规格化浮点数；同一个全屏三角形画进 16×16 目标，回读后逐字节比较。每对同时统计基线输出的非零 64 位字数、NaN 个数和不同纹素取值数，证明输入确实到达了程序。阴性对照是模式 12 与模式 17 的两条特化管线：两块适配器上 300 组里都有 288 组不同。

### 捕获模块

模块来自运行中的基线产品（通用入口加常量）与候选（采样结构重排后的通用入口、特化入口），两块适配器各一个进程，各完成 21 对，全部 0 差异：

| 配对（通用 → 候选） | Intel 用时 | NVIDIA 用时 | 差异 |
| --- | --- | --- | --- |
| `exactSolidPaintOver` 通用 → 特化 | 2 478 → 849 ms | 2 920 → 806 ms | 0 / 300 |
| `exactGradientPaintOver` 通用 → 特化 | 3 189 → 1 797 ms | 3 685 → 1 616 ms | 0 / 300 |
| `exactShadowOver` 通用 → 特化 | 20 971 → 8 375 ms | 26 779 → 11 337 ms | 0 / 300 |
| 模式 12 → `rgba32float` | 85 645 → 2 ms | 113 944 → 9 ms | 0 / 300 |
| 模式 0 → `rgba32float` | 74 288 → 844 ms | 101 447 → 904 ms | 0 / 300 |
| 模式 1 → `rgba32float` | 74 911 → 783 ms | 115 510 → 1 002 ms | 0 / 300 |
| 模式 2 → `rgba32float` | 86 806 → 10 460 ms | 142 658 → 8 905 ms | 0 / 300 |
| 模式 3 → `rgba32float` | 113 037 → 25 662 ms | 105 097 → 24 061 ms | 0 / 300 |
| 旧采样 → 新采样：`exactPresent` | 2 278 / 900 ms | 1 802 / 794 ms | 0 / 300 |
| 旧采样 → 新采样：`exactNormal` | 3 960 / 1 509 ms | 3 582 / 1 248 ms | 0 / 300 |
| 旧采样 → 新采样：`exactNormalCorner` | 589 / 421 ms | 401 / 326 ms | 0 / 300 |
| 旧采样 → 新采样：`exactCopyCorner` | 222 / 206 ms | 173 / 169 ms | 0 / 300 |
| 旧采样 → 新采样：`exactSolidPaintOver` | 2 790 / 2 ms | 2 739 / 2 ms | 0 / 300 |
| 旧采样 → 新采样：`exactResolveStep` | 290 / 263 ms | 270 / 223 ms | 0 / 300 |
| 旧采样 → 新采样：`exactImageResolveStep` | 2 174 / 1 211 ms | 2 298 / 1 233 ms | 0 / 300 |
| 旧采样 → 新采样：`exactGradientPaintOver` | 2 910 / 2 857 ms | 3 439 / 3 ms | 0 / 300 |

这一轮在模式 5 处中止：执行该配对时设备被系统重置（原因见“差分输入引发的驱动重置”），当时的差分页还不处理设备丢失，进程一直等到被停止。此后的计划把模式 5 放在最后。该计划里的 4 对带目标格式的配对不作数：当时差分页用固定格式的渲染目标画另一格式的管线，渲染通道无效、两边都是清零值。

### 产品原样模块

四种变体（托管精确、显示数学、显示数学关闭原生除法、非托管字节）各自的：基线通用 → 候选通用（采样结构单独）、候选通用加常量 → 候选特化（特化单独）、基线通用 → 候选特化（两者合并），外加模式 12/17/20 在 `r32float`、`rgba8unorm` 目标上的配对，共 202 对。每块适配器同一时刻只有一个进程在跑。

输入分两段。每块适配器的前 39 对（阴性对照、字节模块全部 12 对、显示数学的 10 对采样结构配对，以及显示数学模式 12/0/1/2/3/6–11/15/17 的 16 对）用上面那套无界输入；在显示数学模式 18 上设备丢失之后（见下一节），其余配对改用有界输入：uniform 和存储缓冲只取有限的小数值（模糊半径 ≤ 3，降采样比例 0.25–4），纹理仍含 NaN、无穷和非规格化数。运动模糊（模式 61）的三对再进一步，纹素也只取 [0, 1] 里的普通值，因为它的采样数直接读自纹素。

| 适配器 | 变体 | 有结论的配对 | 有差异的配对 | 跳过 |
| --- | --- | --- | --- | --- |
| Intel Iris Xe | 非托管字节 | 12 | 0 | 0 |
| Intel Iris Xe | 显示数学 | 63 | 0 | 0 |
| Intel Iris Xe | 显示数学（关闭原生除法） | 63 | 0 | 0 |
| Intel Iris Xe | 托管精确 | 63 | 0 | 0 |
| NVIDIA RTX 3070 Ti | 非托管字节 | 12 | 0 | 0 |
| NVIDIA RTX 3070 Ti | 显示数学 | 63 | 0 | 0 |
| NVIDIA RTX 3070 Ti | 显示数学（关闭原生除法） | 63 | 0 | 0 |
| NVIDIA RTX 3070 Ti | 托管精确 | 63 | 0 | 0 |

两块适配器的 202 对全部有结论：除阴性对照外 **0 差异、0 跳过**，加界之后的运行里没有设备丢失（最后一次重置在 23:54:15）。每块适配器的输入分段相同：38 对无界、160 对有界、3 对（模式 61）用普通纹素，另加 1 对阴性对照。每组的构成也相同：字节模块 12 对（采样结构 8、特化 2、合并 2）；其余三种变体各 63 对（采样结构 10、38 个模式各 1 对、模式 12/17/20 的另外两种目标格式 5、特化 3、合并 7）。

编译耗时取自这些配对，两路差分和别的测试当时在并发跑，只看量级：

| 配对 | Intel | NVIDIA |
| --- | --- | --- |
| 托管精确：通用加常量 → 特化（38 个模式） | 72.8–142.4 s → 0.55–22.0 s | 92.6–285.8 s → 0.83–32.3 s |
| 托管精确：基线通用（旧采样结构）→ 特化（模式 12/17/20/3） | 131.8–269.4 s → 0.95–24.4 s | 212.9–373.1 s → 0.95–32.4 s |
| 托管精确 `exactShadowOver`：旧通用 → 新通用 → 特化 | 98.7 s → 40.5 s → 9.8 s | 99.2 s → 32.1 s → 22.0 s |
| 显示数学：通用加常量 → 特化（38 个模式） | 3.3–7.7 s → 0.37–1.66 s | 4.4–8.6 s → 0.36–1.86 s |
| 显示数学（关闭原生除法）：通用加常量 → 特化（38 个模式） | 7.0–17.1 s → 0.43–5.4 s | 9.5–26.1 s → 0.42–5.3 s |

特化后最慢的托管模式程序：Intel 是模式 3（22.0 s）、7（19.3 s）、25（18.3 s）；NVIDIA 是模式 67（32.3 s）、3（32.2 s）、25（28.6 s）。

### 差分输入引发的驱动重置

| 时间 | 适配器 | 正在执行的配对 | 距该配对开始 |
| --- | --- | --- | --- |
| 20:59:00、21:01:27–21:01:45、21:18:22–21:18:24 | Intel、NVIDIA、两者 | 捕获模块的模式 5（当时 2–4 个进程并发） | 119–152 秒 |
| 23:22:33 | Intel | 产品原样 · 显示数学 · 模式 18 | 66 秒 |
| 23:35:02–23:35:22 | NVIDIA | 同上 | 50 秒 |
| 23:51:55–23:52:16 | NVIDIA | 产品原样 · 显示数学 · 模式 61（uniform 已有界，纹素未界） | 45 秒 |
| 23:54:15 | Intel | 同上 | 85 秒 |

合成器有三个循环的次数直接取自数据而不设上限：模式 4/5 的模糊半径 `i32(u(9).x)`，模式 18 呈现降采样的比例 `u(9).z`（`for (y = floor(lo.y); y < ceil(hi.y); …)`），模式 61 运动模糊的采样数 `u32(header.x)`（读自 `sourceB` 纹理）。差分页的输入里有 `Inf`、`NaN`、`1e-40` 和 `-1`；`i32()`/`u32()` 对超出范围的值给出什么，WGSL 不规定，两块显卡上都得到了让循环达到约 2³² 次的值（由现象推断，没有单独验证转换结果）。管线创建在几秒内完成（有界输入下显示数学模式 18 的通用程序 4.8 秒、特化程序 0.7 秒），随后第一个这样的输入让 GPU 一直在循环里；本机 `TdrDelay=60`，所以设备在开跑后 45–85 秒被系统重置。

证据是同一对配对、同样的程序，只把输入改成有界，就完成 300 组、0 差异，系统事件日志里也没有新的事件。

这是差分页的问题，同时也暴露了原有代码的一处健壮性缺口：着色器如果收到非有限或极端的模糊半径、降采样比例或采样数，基线和候选在 Windows 上都会让显示驱动重置。宿主会不会给出这样的参数，本次没有检验（真机运行没有一个文件由 GPU 呈现，都在 CPU 回退上出图）。本分支没有改这些循环，列为后续事项。

为避免继续重置这台机器的驱动，差分页对这三类输入加了界；仓库外的守护脚本在设备丢失后记下该配对、换新进程续跑。加界之后只又在模式 61 上各丢失一次（上表最后两行），随后该模式改用普通纹素通过。

## 冷编译耗时

单条管线、冷缓存、Intel，仓库外的单管线计时页（候选的数值取自采样结构重排之后）：

| 程序 | 基线 | 候选 |
| --- | --- | --- |
| `fragment {"COMPOSITOR_MODE":12}` → `rgba32float` | 86.4 s（另两次 95.0、102.1 s） | 0.96 s |
| `exactNormal` | 约 5 s | 1.33 s |
| `exactPresent` → `rgba32float` | 约 1.7 s | 0.92 s |
| `exactSolidPaintOver` | 约 4 s | 0.88 s |
| `exactImageResolveStep` | 约 3.7 s | 1.42 s |
| `exactGradientPaintOver` | 480 s 内未结束 | 1.73 s |
| `exactShadowOver` | 480 s 内未结束 | 7.67 s |
| 模式 17、20 | 480 s 内未结束 | 1.42、1.54 s |
| `analyticSolidFragment`（不在本次改动内） | 12.6 s | 7.8 s |

Intel 上另有一次只编译的扫描：140 个特化程序逐条单独编译，全部编过，无跳过、无设备丢失。托管精确、显示数学、显示数学（关闭原生除法）三种变体各 46 个（38 个模式、3 个精确入口、5 个目标格式变体），字节模块 2 个。托管精确模块的 38 个模式程序合计约 126 s：26 个在 2 s 以内，7 个在 2–8 s，5 个在 8–18 s（模式 25 为 17.6 s、3 为 17.2 s、7 为 14.8 s、11 为 12.9 s、67 为 9.9 s）；连同 3 个精确入口是约 138 s。同一批通用程序按每条 75–140 s 估计要一个多小时，其中多数在 480 s 内没有编完。

产品内的管线追踪（仓库的 `gpu-benchmark.html`，开发服务器，Intel，冷缓存）：首条管线 `fragment_COMPOSITOR_MODE12_mode0` 1.33 s（基线同位置 86.4 s）；首批约 20 条里多数 1–3 s，最慢的 `exactShadowOver_mode0` 10.2 s、`analyticSolidFragment` 9.9 s；基准文档需要的模式程序到 t+41.7 s 全部完成。

开关的负对照：开发服务器带 `VITE_DESIGN_SHADER_SPECIALIZATION=0` 启动，同一页在 NVIDIA 上首条合成管线回到通用入口 `fragment` 加 `{COMPOSITOR_MODE: 12}`，模块 153 213 字符（默认是 `fragment_COMPOSITOR_MODE12_mode0`，267 443 字符）；`exactPresent` 不受影响。这条通用程序在随后 37 秒内没有编完，与上面的基线耗时一致。

## 真机桌面应用：冷缓存下的首个请求

构建为 `release` profile，Intel，每次启动使用全新的隔离用户目录。追踪器在应用的渲染 worker 启动时注入，只记录管线创建的墙钟时间。

| 阶段（`vector.fig`，1 个图层） | 时间 |
| --- | --- |
| 申请适配器 → 设备就绪 → 合成器模块（267 443 字符） | 2.8 s → 3.1 s → 3.2 s |
| 首条管线 `fragment_COMPOSITOR_MODE12_mode0` | 1.39 s |
| 首批（合成、实心、区域、二值与标量覆盖）多数完成 | 6.9 s |
| `exactShadowOver_mode0`、`analyticSolidFragment`、`exactAlphaResolve` | 14.0 s、14.6 s、14.6 s |
| 基础混合模式批次（1、2、15、19–30）开始 → 全部完成 | 14.6 s → 24.7 s（模式 2 用 10.1–10.3 s） |

| 运行 | 结果 |
| --- | --- |
| 默认启动预算（8000 ms），`vector.fig` | 构建宣告后 8 s 重置，状态条 `CPU · 38 ms · 1 图层`，原因 `GPU 画布程序准备超时，请重试` |
| 同一会话依次打开 `vector.fig`、`structure.fig`、`sections.fig`、`corners.fig`、`color-library.sketch` | 5 份文档都是上面的 CPU 回退。第 2–5 份文档的新渲染 worker 在窗口内**没有申请适配器**：回退之后同一会话里的后续文档直接走 CPU，不再尝试 GPU |
| `CORE_GPU_COLD_START_FALLBACK_MS=off`，`vector.fig` | 全部管线在 24.7 s 完成，其后直到 30 s 静默上限都没有瓦片；重置原因 `画布瓦片预览超时，请重试或切换渲染后端` |
| 同一个验收 profile 连续启动 4 次，`vector.fig` | 4 次都是 CPU 回退。热 profile 下首批被 `analyticSolidFragment`（4.2 s）和 `exactShadowOver_mode0`（3.5 s）拖住，模式 2、25、26 每次都在预算内编不完；在途编译随重置丢弃，下一次启动重复这一过程 |

结论：在这台机器上，着色器编译量不再是首位的原因，但**第一份文档仍然到不了 GPU 呈现**。首个画布请求在出第一块瓦片之前要等首批程序（冷 14.6 s）和全部基础混合模式（冷再 10 s，见 `compositorModes`：非空场景总是准备 `baseCompositorModes`），超过了 8000 ms 的启动预算；CPU 回退是单向交接，之后的文档不再尝试。本次改动没有改这两处设计，也没有改宿主预算。

### 开源文件扫描

构建同上（`release`，`assertCurrentDesktopBuild` 通过，构建清单与最终源码一致）。仓库外脚本对 `testing/fixtures/` 下 30 个公开来源的文件（12 个 `.fig`、18 个 `.sketch`）各做一次冷启动：全新的隔离用户目录，通过导入入口打开，然后最多等 12 s 的首个 GPU 帧。扫描时两路差分和 Rust 测试同时在跑，导入耗时偏高。“预算回退”指首个画布请求在 8000 ms 启动预算处回退到精确 CPU 画布，原因 `GPU 画布程序准备超时，请重试`。

| 夹具 | 文件（`testing/fixtures/` 下） | 字节 | SHA-256 | 结果 |
| --- | --- | --- | --- | --- |
| `fig-interop` | `design/fig-interop-v106.fig` | 30 746 | `ca9e375a20d1141747251d19f1f26f540ca22505547c967352792cd9bac3e4ef` | 导入 1 044 ms；预算回退；页面错误 0 |
| `fig-materials` | `design/figma-materials-native-2026-10-08.fig` | 46 667 | `5c9145494700f3784c967fd00c18442c57a3e7a65c722c4d2ea5b72ee13da4da` | 导入 1 094 ms；预算回退；页面错误 0 |
| `fig-broken_images` | `fig-tools-public-20261106/fig2sketch/tests/data/broken_images.fig` | 79 088 | `0f7534d05369a6739375e6245a9a51a80c30d34999f90d1c817cfcbef2559f79` | 导入器拒绝：FIG 缺少图片资源；页面错误 0 |
| `fig-corners` | `fig-tools-public-20261106/fig2sketch/tests/data/corners.fig` | 31 478 | `2d1aa94b4fffa882bb229dfebd7c5e30ed6fc9ae3390071cb40c953ff2d942b6` | 导入 867 ms；预算回退；页面错误 0 |
| `fig-noise_and_grain` | `fig-tools-public-20261106/fig2sketch/tests/data/noise_and_grain.fig` | 54 848 | `ee3b467033f20fde9255f200eca0cb92e23ee6feeb9087a0f5b47f3a90d0a957` | 导入 906 ms；预算回退；页面错误 0 |
| `fig-prototyping` | `fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig` | 39 495 | `90607b4ccea74b90da359b9888c57cb2e023832b67eefdf3d1c3493f16f6e818` | 导入 1 041 ms；预算回退；页面错误 0 |
| `fig-prototyping_components` | `fig-tools-public-20261106/fig2sketch/tests/data/prototyping_components.fig` | 40 058 | `e9d442674128cfdbd5ac4c5a74d329d9cefcd388fd16165d3e47550739cc01cb` | 导入 932 ms；预算回退；页面错误 0 |
| `fig-prototyping_swaps_and_instances` | `fig-tools-public-20261106/fig2sketch/tests/data/prototyping_swaps_and_instances.fig` | 57 356 | `ee6be08d435d833fa3c399b369acab370faa385ad6456fe2599fdfd1e6207315` | 导入 928 ms；预算回退；页面错误 0 |
| `fig-sections` | `fig-tools-public-20261106/fig2sketch/tests/data/sections.fig` | 39 451 | `7b2693f9bd69ddad2f91404a6bb1041931bd4744f5b52644b8fc74b4868fd768` | 导入 817 ms；预算回退；页面错误 0 |
| `fig-stacks_wrap` | `fig-tools-public-20261106/fig2sketch/tests/data/stacks_wrap.fig` | 30 054 | `92f15ff966fb78c2db369d4d2b2430a2f8eaae1642525916c693443f94eafa12` | 导入 818 ms；预算回退；页面错误 0 |
| `fig-structure` | `fig-tools-public-20261106/fig2sketch/tests/data/structure.fig` | 107 662 | `2625997d999ecec64de7f8f8c2e4c57a714f1006e362ba79a118ae9606113b50` | 导入 937 ms；预算回退；页面错误 0 |
| `fig-vector` | `fig-tools-public-20261106/fig2sketch/tests/data/vector.fig` | 29 836 | `3802d80f8581af7d4b1aa90ccf946dc1c656fb281daa22cd3eb4b8cad7cfc865` | 导入 799 ms；预算回退；页面错误 0 |
| `sketch-color-controls` | `design/sketch-color-controls.sketch` | 3 424 | `e0ba32165c025f9b90a55bd3f7ec1f42e5b791ccb58d103dd2cc39de3bff2deb` | 导入 759 ms；预算回退；页面错误 0 |
| `sketch-spatial-blur` | `design/sketch-spatial-blur-modern.sketch` | 10 184 | `36f0b28fb6e3f9c6c255ca3cb0d7716399adb9ea5bdd0054c6e859cf72e00090` | 导入 788 ms；预算回退；页面错误 0 |
| `sketch-canvas-blur` | `regression/canvas-spatial-blur.sketch` | 3 780 | `479a5f61dbdffb3b9294dbffd4553d68603fd2af8f4f64b11739e1d2d66a2fed` | 导入 642 ms；预算回退；页面错误 0 |
| `sketch-clipped-group` | `regression/sketch-explicit-clipped-group.sketch` | 4 171 | `8f55037e47db479be846da922ac757f04d0845104991af88039c59375fd1ca46` | 导入 672 ms；预算回退；页面错误 0 |
| `sketch-text-flow` | `regression/sketch-text-layout-flow.sketch` | 539 730 | `a03711afa291cd65ecd1ab17202ceb1ecc238285eb4cc6cce742f58e278b571b` | 导入 938 ms；预算回退；页面错误 0 |
| `sketch-text-foreign` | `regression/sketch-text-layout-flow/foreign-consumer.sketch` | 541 079 | `75fa305ed3bfb96018e39b97df00ebcf0073ec872e4e45b90404e13dce12236a` | 导入 977 ms；预算回退；页面错误 0 |
| `sketch-text-library1` | `regression/sketch-text-layout-flow/library-v1.sketch` | 537 783 | `b535b61545d7e091b50cedc7d70843e85c08e33f0f060f674325d7f5c879a7b1` | 导入 727 ms；预算回退；页面错误 0 |
| `sketch-text-library2` | `regression/sketch-text-layout-flow/library-v2.sketch` | 537 801 | `07cadd4d6f7cdf2a245deda0b2055382037370d43557a6a03f381fc4105424e4` | 导入 707 ms；预算回退；页面错误 0 |
| `sketch-color-library` | `sketch-official/file-format-series/color-library.sketch` | 5 261 | `78fb63a1e435ec4f1c042ef5e01ec6256a9023f1b3503a9fe82b72fc8b54b93a` | 导入被接受（主页关闭，没有错误提示）；文档 1 页 0 个图层，检查脚本自己的“至少 1 个图层”断言失败；页面错误 0 |
| `sketch-bootstrap5` | `sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch` | 42 065 426 | `2b37806da88e99cfed9869f72f5b1e7ee2f6bbfb03ef5463b18c2fc3ca0a37de` | 导入 12 545 ms；随后 12 s 的窗口内状态条停在 `WebGPU · 计算中`，既没有 GPU 帧，也没有回退记录；页面错误 0 |
| `sketch-semantic` | `sketch-public-20261105/semantic-ui-kit-for-sketch/semantic-ui-kit.sketch` | 115 891 | `1364a42f5c8ec1aac5e7188046a17c45cbbd043e6c024ad323173185e69d3332` | 导入 803 ms；预算回退；页面错误 0 |
| `sketch-wireframe` | `sketch-public-20261105/Simple-Sketch-Wireframe-Kit/wireframe_kit_chevalier.sketch` | 292 612 | `95f79ed080cd7b5257e09c4bd0370249dbf53e88a5324fc1f57c4d06d8450bfe` | 导入 1 845 ms；预算回退；页面错误 0 |
| `sketch-wfp-emergency` | `sketch-public-20261105/ui-design-kit/Emergency icons.sketch` | 12 774 | `2744e5dab4cfc649fde5c9b270973daebf2b1d7ac9d3d6bd910609fbf443593b` | 导入 663 ms；预算回退；页面错误 0 |
| `sketch-wfp-favicons` | `sketch-public-20261105/ui-design-kit/WFP Favicons.sketch` | 927 554 | `975b9b931f3de2f33eebefd2728ab6a429c3ad50956c34dc982379a9aaf80b6e` | 导入 1 131 ms；预算回退；页面错误 0 |
| `sketch-wfp-logos` | `sketch-public-20261105/ui-design-kit/WFP Logos.sketch` | 3 295 047 | `7153fd9e7c460fbc36fdeebb62e35289372db3e805cd4282148f227414f211cc` | 导入 5 607 ms；预算回退；页面错误 0 |
| `sketch-wfp-icons` | `sketch-public-20261105/ui-design-kit/[Legacy] WFP Icons.sketch` | 198 126 | `1285e22d5f77b244d8f3185778086bd3ba21baac1910443afc6c7eaa8171ed93` | 导入 1 052 ms；预算回退；页面错误 0 |
| `sketch-wfp-template` | `sketch-public-20261105/ui-design-kit/[Legacy] WFP Template.sketch` | 10 275 241 | `b99d75d3408919b6476e0088a5897ce8bd728ad19abb5d92d02dc4f28cc09b11` | 导入器拒绝：unsupported lossless conversion: Sketch symbol override requires an embedded master；页面错误 0 |
| `sketch-wfp-ui-kit` | `sketch-public-20261105/ui-design-kit/[Legacy] WFP UI Kit.sketch` | 1 484 681 | `016f75b56284d920a3eea18592eda13d129f2adf8a8c077a8889677246932b52` | 导入 4 896 ms；预算回退；页面错误 0 |

- 26 个文件导入成功，首个画布请求都是预算回退；页面错误全部为 0。其中 23 个在窗口结束时状态条已经是 `CPU · N ms · K 图层`（1–321 个图层），也就是精确 CPU 画布已经出图；另外 3 个（`fig-noise_and_grain`、`fig-prototyping_swaps_and_instances`、`sketch-wireframe`）回退已经发生，但 CPU 画布还没出图，状态条仍是 `正在初始化自研渲染内核…`。
- `sketch-bootstrap5`（42 MB）导入用了 12.5 s，之后 12 s 的窗口里状态条还停在 `WebGPU · 计算中`。没有观察到 GPU 帧，也没有等到回退，这个文件**没有结论**。
- `sketch-color-library` 是只有色板、没有图层的文件；导入被接受，失败的是检查脚本自己的“至少 1 个图层”断言。
- `fig-broken_images`、`sketch-wfp-template` 被导入器以结构化错误拒绝：前者缺图片资源，后者引用的外部库符号没有嵌入主组件。本分支没有改导入器；这两个文件没有在基线上重跑比对。

## 真机检查脚本的启动缺陷

`check-real-canvas-regression.mjs` 用 `fileURLToPath(new URL('..', import.meta.url))` 作为应用目录，在 Windows 上带结尾分隔符。Playwright 启动时该参数让 `electron.launch` 一直等到超时：45 s（仓库脚本）、70 s（复现脚本）。去掉结尾分隔符后 0.4 s 完成启动、1.6 s 编辑器就绪；嵌套的临时目录与之无关（复现脚本分别验证）。6 个脚本改为仓库里另外 4 个脚本已经在用的 `path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')`：

- `check-real-canvas-regression.mjs`：修改后实际启动通过，停在 `open` 阶段的“`Matching ready GPU presentation did not finish`”，即上面的预算回退。
- `check-sketch-file-workflow.mjs`、`check-sketch-layout-selection.mjs`、`check-startup-formats.mjs`、`check-sketch-png-export.mjs`、`check-figma-calibration-electron.mjs`：同一缺陷、同一改法，**修改后没有运行**。前两个使用 `--desktop-acceptance-profile`；宿主要求该目录“不可全局写”，而 Node 在 Windows 上把普通目录报告为权限 `666`，直接启动时抛出 `--desktop-acceptance-profile must not be world-writable`（只有带只读属性的目录报告为 `444`）。这是它们在 Windows 上的第二处启动障碍，本次没有处理。

## 单元测试与回归

基线一列取自前一记录在同一台机器、`659f01b` 上的运行。

| 项 | 基线 | 候选 |
| --- | --- | --- |
| `node scripts/check-repo-contracts.mjs` | 通过，0 违规 | 通过，0 违规 |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 22 通过 | 22 通过 |
| `test:render-contracts` | 70 通过 | 79 通过（多出的是特化模块的 9 项） |
| `test:render-diagnostics` | 20 通过 | 20 通过 |
| `test:renderer-contracts` | 55 通过 | 55 通过 |
| `tsc --noEmit`（design-client） | 通过 | 通过 |
| design-client `test`（Vitest 全量） | 65 失败，9497 通过，43 跳过（9605） | 84 失败，9478 通过，43 跳过，7 todo（9612） |
| design-client `test:node-entries` | 120 通过，11 失败 | 120 通过，11 失败 |
| design-desktop `test` | 622 通过，35 失败，16 跳过（673） | 622 通过，35 失败，16 跳过（673） |
| design-mcp `test` | 190 通过，1 失败 | 190 通过，1 失败 |
| Rust `cargo test --locked -p futureox-design-gpu` | 未运行 | 43 通过，0 失败，50 忽略 |
| Rust `cargo test --locked -p futureox-design-gpu --features hardware-tests --test sampling --test rational_filter` | 未运行 | 2 通过 |
| Rust `cargo test --locked --tests --no-fail-fast -p futureox-design-kernel -p futureox-design-desktop-backend` | 未运行 | 222 个测试二进制：2772 通过，39 失败，47 忽略 |

- Vitest 全量是在两路差分和 Rust 测试同时运行、6 个 worker 的条件下跑的，84 项失败里有负载造成的超时。把失败的 42 个文件在候选和基线（暂存本分支改动后的 `3497984`）上背靠背各重跑一次：候选 63 失败、基线 62 失败，两边都是 40 个文件失败。唯一不同的条目都在 `src/kernel/NativeSourceSurface.pipeline.test.tsx` 里；这个文件单独各跑 4 次，候选每次失败 3–5 项、基线 3–4 项，是同名的几项在两边轮流失败。失败的文件里没有本分支新建或修改的文件。
- `test:node-entries` 的 11 项、design-desktop 的 35 项、design-mcp 的 1 项与基线数量相同。逐项名称只对 design-mcp 核对过（`client rejects nonlocal endpoints and invalid configuration before connection`）；另外两套没有基线清单可比，只记录数量相同。6 个改了路径的桌面脚本不被任何单元测试读取（只有 `scripts/run-regression-suite.mjs` 登记它们），每个脚本 `node --check` 通过。
- design-gpu 的 `vector_shader_parse` 第一次运行时二进制无法执行（`拒绝访问 (os error 5)`，刚链接完），单独重跑通过；它直接解析改动后的 `sampling.wgsl`。`sampling.rs` 与 `rational_filter.rs` 不带 `hardware-tests` 特性时被忽略；带特性时两项各在真实 GPU 上通过，与 CPU 的精确有理数预言机比较。
- `cargo test -p futureox-design-kernel` 在 Windows 上默认还会编译示例 `benchmark_pose_packet`，它用了 `std::os::unix`，编不过。这个文件自 `bc9222b` 起如此，与本次无关；改用 `--tests` 只编译测试目标。
- Rust：本分支没有改任何 Rust 源码，唯一进入 Rust 构建的是 `sampling.wgsl` 的文本。design-kernel 的 10 项失败逐项看过，并只把 `sampling.wgsl` 换回基线重跑了这些测试：
  - 两边逐项相同的 9 项：4 项是本机没有 `dec265`（HEIC 解码器，`program not found`）；2 项与宿主字体有关（`second document reused the first host face`、字体描述符往返后 JSON 不等）；1 项是耗时上限（`selected 512 export took 44 s`，当时差分和别的测试在并发跑）；1 项报 `Expanded component document exceeds this session's resource allowance`；1 项的瓦片计数是 12 对 10。
  - 另 1 项 `sketch_progressive_blur::tests::steep_radial_plates_shrink_the_gaussian_residual` 是 CPU 耗时之比的上限断言，随负载波动：单独各跑 4 次，候选 2 次通过，基线 3 次通过。
  - design-desktop-backend 的 29 项失败（工作区、SQLite、自动保存恢复、`mklink` 联接点等）没有做基线对照；本分支没有改这个 crate 的任何文件。

## 没有证明的内容

- Windows 上 GPU 呈现的真机画面：**NOT_RUN**。在这台机器上，默认预算和 `off` 下首个画布请求都没有在界限内等到瓦片，见上表。
- 开源 `.fig`/`.sketch` 的 GPU 像素、以及基线与候选的真机画面对比：**NOT_RUN**。扫描的 30 个文件里 26 个导入成功并回退到精确 CPU 画布，其中 23 个在窗口内出图（见“开源文件扫描”）；没有一个是 GPU 呈现。
- 帧时间与“流畅度提升 4 倍”：**NOT_RUN**。本次改动不改变稳态渲染路径。
- 让第一份文档在本机用上 GPU：**未解决**。剩余的三个环节都已量化：首批里的 `analyticSolidFragment` 与 `exactShadowOver_mode0`（单独编译各约 8 s，且不进 Dawn 磁盘缓存）；非空场景首帧之前准备全部基础混合模式（模式 2 约 10 s）；8000 ms 的启动预算与 30 s 静默上限。它们属于首帧编排和宿主启动策略，不在本次着色器改动内。
- 显示数学与字节模块的 GPU 像素：只在差分页里比较过（见“产品原样模块”）。
- 循环次数不设上限的隐患（见“差分输入引发的驱动重置”）：**没有修**。本分支只验证了有界输入下的逐位等价，没有检验真实文档在 GPU 上会不会给出触发它的参数。
- 差分后段的输入是有界的：模式 18 之后的配对里，uniform 和存储缓冲不再含 `Inf`、`NaN`、`1e-40`，模式 61 的三对连纹素也不含。无界输入的覆盖只到每块适配器的前 39 对和捕获模块的 21 对。
- macOS / Metal、Linux、打包安装包：**NOT_RUN**。
- Biome lint：**NOT_RUN**，本检出没有安装 `biome`。
