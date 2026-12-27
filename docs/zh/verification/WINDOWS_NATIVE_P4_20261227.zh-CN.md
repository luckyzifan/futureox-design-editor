# Windows P4 双显卡、x86/x64 预览与 CUDA 实测

本次运行日期为 2026 年 12 月 27 日。使用 Rust 1.99.1、Node 24.23.0 和 Bun 1.4.5。

测试机使用 Windows 11 x64、Core i9-12900H、Intel Iris Xe（31.0.101.4502）和 RTX 3070 Ti Laptop（32.0.15.6607）。桌面用 `desktop-dev`，CUDA 用本机 12.4 和 VS 2022 的 MSVC 14.36。测试仅覆盖这台机器。测试期间还有其他构建和应用活动。

## 实现边界

- Win64 的缩小预览在运行时检查 AVX2，一次处理八个 RGBA8 像素。普通显示、导出和 HDR 各自保留原有舍入规则。处理器缺少所需能力时保留原分派。参考 Granlund 和 Montgomery 的[整数除法研究](https://blol.org/wp-content/uploads/2008/01/divcnst-pldi94.pdf)，这里按 8 位输入另行推导误差上界。透明度 a 非零时，用 n = 255 × min(c, a) + floor(a / 2)。向上取整的 Q24 倒数引入的误差严格小于 65152 / 2²⁴，小于 1 / 255，无法跨过下一个整数。a 为零时乘数为零。测试遍历所有 65,536 对输入，并验证非对齐首地址、尾部和保护字节。
- CUDA 沿用宿主开关和 1 到 16 MiB 限额。成功同步后才把输出移交 Rust，失败时不发布部分结果。普通安装无需 CUDA。按 [NVIDIA 的传输建议](https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html)将分配、双向传输和同步都计入路径时间。CPU 测试使用相同输入，计时外重置缓冲区，逐次比对标量输出。
- Windows 浮点表面按行写进最终的 `Vec<f32>`。映射与等待遵循 [Microsoft 的回读说明](https://learn.microsoft.com/en-us/windows/win32/direct3d12/readback-data-using-heaps)。紧凑布局整段复制，有行填充时逐行跳过填充。线性文件直接借用小端字节。1023 × 2049 的 RGBA32F 单个完整中间缓冲区约 31.98 MiB。回读和文件写出发生在不同阶段，不能把两次省下的拷贝相加当作峰值降幅。
- Windows 保留主线的 Vulkan 初始化与设备选择，保留 [Vulkan 原生管线缓存](https://docs.vulkan.org/guide/latest/pipeline_cache.html)的显式开关。DX12 在宿主已有缓存目录时扩大字节码覆盖范围，四目标与单目标由入口和源码分别确定缓存键。已取得像素着色器时，绑定无关的全屏三角形只创建一次。模板不匹配时保留完整 WGSL。
- [wgpu 30 的管线缓存](https://docs.rs/wgpu/30.0.1/wgpu/struct.PipelineCache.html)在当前 DX12 实现中无法导出原生 PSO。[D3D12 GetCachedBlob](https://learn.microsoft.com/en-us/windows/win32/api/d3d12/nf-d3d12-id3d12pipelinestate-getcachedblob)依赖原生管线状态对象。这里沿用驱动管理的最终 PSO，应用只保存经 DPAPI 保护的 DXBC 或 DXIL。FXC 字节玻璃中，设备捕获路径保留 FMA，本地路径维持单独舍入。
- MSVC x64 C++ 使用 [`/Zc:inline`](https://learn.microsoft.com/en-us/cpp/build/reference/zc-inline-remove-unreferenced-comdat?view=msvc-170)，保留 `/fp:precise` 及通用指令集基线。可选的 Windows 依赖预热脚本只在受信任、主目录闲置的新工作树中运行，默认不开启。需要额外磁盘空间，上限 10 GiB。禁止把来源不明的目标目录当作本地缓存。它复制第三方注册表依赖、指纹及其构建脚本，保留时间戳，由 Cargo 再核验。不会复制工作区模块、顶层可执行文件和增量目录。

## 固定版本下的对照

相同输入来自 `testing/fixtures/design/material-api-document.json` 及 `frontend/design-desktop/scripts/lib/windows-byte-glass.mjs`。基线为 `5904ad07c`，候选为在该提交上隔离构建的 `563637b1b`。核验过每个 `design-render.exe` 与桌面构建清单的 SHA-256。每次独立启动进程，私有应用缓存按设备、版本和后端隔离。冷目录初始为空，热启动用上一进程写入的目录。未清除系统和驱动缓存。进程峰值工作集不等于可用显存。每张卡逐次核对设备类型、实际 API 和编译器，要求没有 CPU 回退，RGBA、PNG 与同输入的 CPU 参考相同。色彩管理场景另比对线性 f32 全部字节。

### FXC 字节玻璃

48 × 48 的 Figma 透明画布，每卡按 A、B、B、A 各测一次冷、热进程，单位为 ms。A 为基线，B 为候选。单次差值不能作为分位数。宿主开启持久化时，两卡均从 9 个着色器文件增至 11 个。

| GPU | A 冷 | B 冷 | A 热 | B 热 | 热启动耗时降幅 | 四目标面积着色器热编译 A → B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RTX | 108264 | 106348 | 25292 | 2712 | 89.3% | 21458 → 50 |
| Iris Xe | 120024 | 101481 | 34947 | 2455 | 93.0% | 28056 → 14 |

首次处理玻璃模式 34 的编译记录，RTX 为 23218 → 19866 ms，Iris Xe 为 26227 → 13091 ms。两张卡的 FXC 冷启动仍然较长。RTX 冷启动工作集 283.2 → 286.9 MiB，Iris Xe 为 250.3 → 257.7 MiB。热启动为 279.7 → 274.4 MiB 和 247.0 → 211.0 MiB。

### 主机路径

Win64 Q12 预览单独测试原生 C++ 路径、AVX2 和 CUDA。每组预热后交替顺序各运行 12 次，单位为 ms。计时范围是单次像素转换，不能外推为桌面帧率。测试程序的 x64 反汇编包含 `vptest`、`vpgatherdd`、`vpminud`、`vpmulld` 和 `vzeroupper`。

| 输入 | 原 CPU 中位数 | AVX2 中位数 | CUDA 中位数 |
| --- | ---: | ---: | ---: |
| 512 × 512，混合透明度 | 0.887 | 0.214 | 1.782 |
| 1920 × 1080，混合透明度 | 9.220 | 1.733 | 6.087 |
| 1920 × 1080，不透明 | 11.088 | 0.919 | 6.192 |

RTX 的 CUDA 路径可用，但本机吞吐量低于 AVX2。因此将加速范围保持在宿主显式请求的预览场景。Intel 没有 CUDA 依赖。

用 MSVC 14.36 对同一组 13 个 C++ 文件以 ABBA、BAAB 的次序编译，在相同的 `/MT /O2 /MP2 /std:c++17 /fp:precise` 配置下仅切换 `/Zc:inline`。目标文件总计 525626 → 471421 字节，减少 10.3%。本轮耗时中位数 2774.5 → 2941.5 ms，波动较大，没有证实编译用时缩短。最初从头编译用时 32 分 41 秒，复用约 4.77 GiB 依赖的临时实验用时 19 分 16 秒。两者还存在并发负载和桌面多入口功能差异，不能将这个差额当作脚本的性能收益。预热脚本另有独立的 Windows 工作树测试。

### 验证期间发现的问题

基线 `5904ad07c` 的 Windows 原生加速测试中，`apply_tint_pixels_matches_scalar_bit_for_bit_across_all_regimes` 的 NaN 输入与 `Pixel::rgba8_quantized` 不一致。基线复现后用 `0d57afa34` 修正。仅在 Windows 的 RGBA8 量化边界把 NaN 归零，保留负零，非量化路径不变。复测全套原生加速单元测试，100 项通过，2 项手动测试单列。未实测 Windows ARM64。

第一次选用 2049 × 1153 的色彩管理场景在基线两张卡上均触发无效视口。直接调用同一渲染库得到视口错误，提高宿主预算无效。保留校验并改用 1023 × 2049。另直接上传 1025 × 2049 RGBA32F 纹理覆盖超过 32 MiB 的分段回读。

## 双显卡验收

主线 `0a918402a` 和包含上述修复的 `08a877c76` 分别构建了两个桌面包。后续同步的 `d72cd1058` 只更新说明和问题模板。下表为修复后的独立进程时间，单位为 ms。每行各一次，系统负载有变化。冷目录、热目录、损坏后的目录只在同一行复用。测试确认有界二进制落盘、DX12 热命中不重写、破坏测试目录中的产物后恢复，并逐次对照 CPU。色彩管理是 263 × 129 的玻璃纹理，线性数据也逐字节检查。

| 设备 | 画面 | 后端 | 冷启动 | 热启动 | 损坏后 |
| --- | --- | --- | ---: | ---: | ---: |
| RTX | 色彩管理 | FXC | 61040 | 2839 | 60026 |
| RTX | 色彩管理 | DXC | 21962 | 4669 | 33634 |
| RTX | 色彩管理 | Vulkan | 3123 | 2786 | 5668 |
| RTX | 字节玻璃 | FXC | 166988 | 2535 | 134847 |
| RTX | 字节玻璃 | DXC | 9502 | 1985 | 9264 |
| Iris Xe | 色彩管理 | FXC | 25741 | 2692 | 32664 |
| Iris Xe | 色彩管理 | DXC | 22357 | 2736 | 24126 |
| Iris Xe | 色彩管理 | Vulkan | 2168 | 5721 | 2801 |
| Iris Xe | 字节玻璃 | FXC | 101789 | 2082 | 80124 |
| Iris Xe | 字节玻璃 | DXC | 11389 | 2295 | 10468 |

加上两次 Vulkan 默认关闭的负向对照，共 32 次 GPU 验证。先前的独立 A/B 脚本中，Intel 基线 DXC 曾有一次退出码为 1，宿主未返回细分原因。单独按 B、A、A、B 重跑全部通过，上表的冷、热和损坏重建也全部通过。保留这次异常记录。

在合入后续主线前，`0d57afa34` 的硬件测试每卡另有 8 项通过，分别检查双缓冲与串行 RGBA8、双后端 RGBA32F、动态压力回收、分段池复用、DXC 和 FXC 四目标管线创建、DXC 和 FXC 的 HDR 色域与滤镜能量。直接浮点测试读回 96 × 73 紧凑数据和 1025 × 2049 带填充数据，包含负零、负通道和大于一的值，按位对照上传内容。压力通过预算注入，未实际耗尽系统显存。

## 同步 Windows 冷编译更新后的交替对照

主线 `9fbc193c4` 已经包含 #8160 的并发编译。候选 `5d993a6ad` 同时保留了该更新的滤镜调度和本次逐入口缓存。之后合入的 `306b05d9d` 只改变文档及仓库检查，不改变构建输入。两份新构建重复核对了实际后端、设备及无回退。以下新结果与前面的开发阶段分开计算。

### DX12 字节玻璃

各卡按 B、A、A、B 交替，每个版本只有一次空目录及一次复用目录的样本。单位为 ms。两个编译器均使用 Windows 本机实现，DXC 使用 SDK 动态库。缓存从 9 项扩至 11 项。

| GPU | 编译器 | A 冷 | B 冷 | A 热 | B 热 | 热耗时降幅 | 四目标面积着色器热编译 A → B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RTX | FXC | 75933 | 71353 | 8335 | 1654 | 80.2% | 6415 → 23 |
| Iris Xe | FXC | 95076 | 68763 | 10599 | 2127 | 79.9% | 8005 → 13 |
| RTX | DXC | 8427 | 7955 | 3268 | 1876 | 42.6% | 1342 → 18 |
| Iris Xe | DXC | 12539 | 9981 | 3414 | 2151 | 37.0% | 1660 → 5 |

FXC 冷启动模式 34 的记录分别为 14881 → 11685 和 18890 → 10290 ms。FXC 热启动工作集分别为 283.1 → 277.1 和 247.8 → 211.8 MiB。首轮仍然需要编译，无法由热启动数据推断首次性能。

### SDK DXC 色彩管理

263 × 129 的玻璃纹理。每张卡按 BAAB 交替，每次用空目录，每格两次独立测量。着色器 11 项，RGBA、PNG 和线性 f32 全部与 CPU 一致。

| GPU | A 进程 (ms) | B 进程 (ms) | A 峰值 (MiB) | B 峰值 (MiB) |
| --- | ---: | ---: | ---: | ---: |
| RTX | 10194、13413 | 12340、13083 | 320.2、320.3 | 316.9、317.5 |
| Iris Xe | 20009、16297 | 15365、13553 | 512.1、512.4 | 504.5、504.8 |

测量期间另有工作树在渲染。同组先后波动较大，RTX 两次的中位数增加了 7.7%。不能将 P2 的 1342.1 MiB 作为这次的直接比较基线。

### 大图和交互

Vulkan 指定设备，去除效果，1023 × 2049，sRGB 色彩管理，按 BAABABBA 交替，每卡每版 4 次，每次私有目录为空。线性 f32、RGBA 和 PNG 均通过 CPU 对照。表中为各项中位数，独显峰值工作集没有下降。

| GPU | 整个进程 A → B (ms) | 回读 A → B (ms) | 工作集峰值 A → B (MiB) |
| --- | ---: | ---: | ---: |
| RTX | 1487.5 → 1474 | 88.60 → 82.77 | 250.90 → 251.42 |
| Iris Xe | 1238.5 → 1229 | 136.76 → 124.76 | 815.34 → 783.41 |

真实 Electron 接电 240 Hz、DPR 1.5。按住 Ctrl，每轮 24 次独立缩放，RTX 按 ABBA、Iris Xe 按 BAAB 各运行 4 轮。试验版 B 在高刷新率且连续回调稳定时允许把等待下限从 64 ms 提前到 50 ms。表中每格列出两轮各自的统计，单位为 ms。呈现反馈来自 Chromium Viz，包含操作间空闲时间，不能推算物理扫描帧率。

| GPU | 版本 | 精确画面就绪中位数 | 呈现间隔中位数 | 呈现间隔 P95 |
| --- | --- | ---: | ---: | ---: |
| RTX | A | 171、167 | 18.029、18.015 | 107.568、106.975 |
| RTX | B | 168.5、181.5 | 18.026、18.012 | 106.192、107.657 |
| Iris Xe | A | 168、163.5 | 18.003、18.017 | 107.232、107.132 |
| Iris Xe | B | 178、169.5 | 18.035、18.029 | 123.098、123.209 |

未观察到稳定改善，核显的两轮间隔 P95 还增加了约 16 ms。最终保留 64 ms 下限，增加持续回调和反向恢复的回归测试。

### 同步后缓存验收

在 `5d993a6ad` 构建的色彩管理场景，两卡各跑 10 个 GPU 进程。单位为 ms，冷、热、损坏各一次。每轮都重新对照 CPU 三种输出。两张卡的 Vulkan 默认关闭测试也都没有生成二进制缓存。显式开启 Vulkan 缓存时，RTX 的热进程比冷进程更慢。保留原来的开关。

| GPU | API / 编译器 | 冷 | 热 | 损坏重建 |
| --- | --- | ---: | ---: | ---: |
| RTX | FXC | 27147 | 1993 | 15831 |
| RTX | DXC | 7887 | 1682 | 10598 |
| RTX | Vulkan | 1574 | 1749 | 1480 |
| Iris Xe | FXC | 32709 | 3017 | 17869 |
| Iris Xe | DXC | 9354 | 2442 | 16584 |
| Iris Xe | Vulkan | 1778 | 1631 | 1500 |

## 高刷与初始化复核阶段

`1ed15fdff` 试验版恢复主线的成功匹配顺序。其它 Vulkan 适配器在选定设备后即释放，创建逻辑设备期间仍持有 Vulkan 实例。此时仍在试验 DX12 优先的宿主按需初始化 Vulkan。高刷新率试验已撤回。

### 原生编译和预览

重复 MSVC 的 13 个编译单元测试，按 ABBABAABBAABABBA，各 8 次。只有 `/Zc:inline` 不同。目标文件从 525613 减为 471406 字节，减少 10.3%。耗时中位数由 1779 降至 1638.5 ms，最大值 4251 和 2610 ms。前一轮与这轮的耗时方向相反，体积缩减可复现。

Win64 的重复对照按相同的 12 轮计时，表中为中位数，单位为 ms。混合透明度 1080p 时间减少 81.5%，不透明减少 91.5%。数值包含 CPU 分派，CUDA 列使用同一张 RTX，输入均已在内存中。

| 输入 | 原 CPU | AVX2 | CUDA |
| --- | ---: | ---: | ---: |
| 512 × 512，混合透明度 | 1.1975 | 0.2035 | 1.3895 |
| 1920 × 1080，混合透明度 | 6.0345 | 1.1170 | 4.3790 |
| 1920 × 1080，不透明 | 5.3305 | 0.4525 | 4.2995 |

在同一台 Windows 11 x64 上以 WoW64 运行独立的 `i686-pc-windows-msvc` 测试程序。97 项原生加速测试通过，单列的手动计时也通过。32 位路径同样逐次对照标量。这里只验证了原生库，未打包 32 位 Electron。

| 32 位输入 | 原 CPU (ms) | AVX2 (ms) |
| --- | ---: | ---: |
| 512 × 512，混合透明度 | 1.4970 | 0.1650 |
| 1920 × 1080，混合透明度 | 11.3890 | 1.1345 |
| 1920 × 1080，不透明 | 11.7465 | 0.4820 |

### 主线 #8176 同步后的复核

主线 `ccf417636` 合入首页加载、显示回读和唤醒恢复，候选为 `91d160182`。重新构建了两个 Win64 桌面包。Windows 的软件参考、原生渲染器和着色器代码未随 #8176 改动。

以下为这次工作树中的文件 SHA-256，源文件哈希包含 Windows 工作树换行符。

| 输入或产物 | SHA-256 |
| --- | --- |
| material-api-document.json | `82c51cb6c32611d076d139da6886eb6df225745b86c6dbf005b59c4474ee7509` |
| windows-byte-glass.mjs | `70fd8bd8ebd34227c4059a799adc2a14e4d6446e4ed3698d1d31b7f3b20cec97` |
| A design-render.exe | `e793296d441fded7018a7505181f4b6c51e494013755620276f524c32f12883b` |
| B design-render.exe | `aba21b3d03c9317fc8586e8b19052790009a55cc48c7168ed7021daa743d8464` |

在 RTX 上按 ABBABAAB 追加 SDK DXC 色彩管理冷启动，主线 15331、13566、14173、12065 ms，候选 14124、12301、15525、13625 ms。中位数为 13869.5 → 13874.5 ms，相差 5 ms。工作集峰值中位数为 318.96 → 316.80 MiB。八次均与 CPU 的 RGBA、PNG 和线性 f32 一致。没有观察到稳定的冷启动提速。

### CUDA 直接对照

两版分别用 `--features cuda-preview` 编译原生加速库，用宿主环境变量 `FUTUREOX_CUDA_PREVIEW=1` 启用。按 ABBA 启动独立程序。每进程每类输入预热一次，再重复 12 次。每版每类共 24 个计时样本，每次按字节对照整数参考。输入采用 `compare_windows_preview` 的 1920 × 1080 测试图案。相同的输入复制在计时前完成。计时范围为主线的 `resolve` 或候选版的 `resolve_owned` 调用，包括主机输出分配、设备分配、传输、执行、同步和交回主机结果。

| 场景 | 原 CUDA 中位数 (ms) | 新 CUDA 中位数 (ms) | 耗时减少 |
| --- | ---: | ---: | ---: |
| 混合透明度 | 6.2975 | 4.9585 | 21.3% |
| 不透明 | 6.4035 | 4.6465 | 27.4% |

普通构建下显式请求不可用的 CUDA 会返回错误，原缓冲区不变。GPU 可用与不可用两条入口均已验证。CUDA 未用于普通缩放、导出和精确颜色转换。

### 撤回 Vulkan 初始化试验

自动后端玻璃纹理使用 263 × 129 的 analytic 场景，每次新建目录，要求实际后端为 Vulkan。此前尝试复用枚举结果，`5d993a6ad` 每卡每版 6 次。RTX 的中位耗时为 1218 → 1238 ms，Intel 为 833.5 → 931 ms。

`91d160182` 的两轮顺序分别为 ABBABAABBAABABBA 和 BAABABBAABBABAAB。每卡每版合计 16 个独立进程，64 个 GPU 结果均匹配指定设备，RGBA 和 PNG 与 CPU 一致。以下数据单位为 ms。样本最大值没有 P99 的统计含义。

| 设备 | 第一轮中位数 A → B | 反序中位数 A → B | 合并中位数 A → B | 样本最大值 A → B |
| --- | ---: | ---: | ---: | ---: |
| RTX | 1227.5 → 1223.5 | 1454.5 → 1591.5 | 1339 → 1420.5 | 1633 → 2760 |
| Iris Xe | 1139 → 1081 | 1000 → 994.5 | 1054 → 1024.5 | 3363 → 2334 |

独显没有获得可复现的收益，第二轮和整体中位数偏慢。测量包含其他应用负载，不能从进程启动时间单独归因到 Vulkan 实例。为避免风险，`dcd5274dd` 完整恢复主线的 `device/initialization.rs`。没有调整等待上限或移除慢样本。

## 恢复主线初始化后的原生复测

基线原生程序仍为 `ccf417636`，候选 `dcd5274dd` 包含 `2d3445fee` 文档整理。候选程序 SHA-256 为 `a0df11a341ba3dcbe8a5e6ecd084de5346ad45dee76c45d495a59e3ace040c33`。对照时两个版本的 `device/initialization.rs` 和 `navigation-zoom.ts` 内容相同。

自动 Vulkan 按 ABBABAABBAABABBA，指定 Vulkan 大图按 ABBABAAB，各版本每卡分别有 8 次及 4 次。共 48 个独立 GPU 进程，均在指定设备上完成。每次验证 RGBA、PNG 和有色彩管理时的全部线性浮点值。

| GPU | 画面 | 进程中位数 A → B (ms) | 样本最大值 A → B (ms) | 回读中位数 A → B (ms) | 峰值工作集中位数 A → B (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| RTX | 自动玻璃 | 1142.5 → 1132.5 | 1154 → 1466 | 13.87 → 14.16 | 214.43 → 214.51 |
| Iris Xe | 自动玻璃 | 781 → 772 | 804 → 803 | 62.66 → 62.87 | 226.88 → 226.96 |
| RTX | 1023 × 2049 | 1327 → 1342.5 | 1346 → 1355 | 101.33 → 87.52 | 250.71 → 250.91 |
| Iris Xe | 1023 × 2049 | 1027 → 1033.5 | 1038 → 1171 | 118.65 → 107.60 | 815.32 → 783.39 |

核显大图的峰值工作集再次减少约 32 MiB。两卡大图回读耗时分别降低 13.6% 和 9.3%。整进程大图中位耗时分别增加 1.2% 和 0.6%，前一轮分别减少 0.9% 和 0.8%。端到端提速没有复现。独显自动首启第一次出现 1466 ms 的样本，其余 7 次候选为 1117 至 1149 ms。长尾仍需跟踪。

### 逐设备的 Electron 检查

`test:windows-render` 在同步 #8176 后通过了 Windows 原生场景、外观、CPU 和硬件 WebGPU 验收。原脚本中采样和字节回读会另行请求默认设备，不能凭画布的首个标记确定这些测试用的显卡。补测时尝试从小夹具获取画布适配器，两卡都在 5 秒内未得到该标记。保留原有交互夹具的画布检查，给每个独立回读设备传入同一电源偏好，拒绝软件回退，并检查厂商和架构。缩放另用真实画布上的适配器描述验证。

`dcd5274dd` 的 Intel Gen-12LP 和 NVIDIA Ampere 两卡各通过 84 个浮点采样用例（21504 个浮点字）、20 个字节回读用例（908240 个通道）。两张卡接电时各复跑 24 次缩放，分别在画布上确认 Intel 和 NVIDIA。精确画面就绪中位数为 167.5 和 166.5 ms，Viz 反馈间隔中位数为 18.067 和 17.937 ms。该轮只是最终行为检查。

## 合入主线第 27 轮更新后

A 为 `c43ab5911`，B 为 `1c08c6464`。该次主线同步含 #8177 等改动。GPU 与原生加速库没有新的上游修改。上游降低了多项代码规模上限，候选相对这版主线只把 `design-gpu/src/device.rs` 的行数上限从 4083 降至 4056。

- 首次在 B 的 WASM 尚未生成时运行了 FIG 回归，109 项中有 3 项失败，分别涉及 117.sketch 输出哈希、高斯模糊标签及解码。该次使用的是上一版 38988072 字节的 WASM。新构建的 A 和 B 分别为 39109457 和 39103635 字节，五个测试文件在两边均为 109 项全部通过。未调整期望值。
- Windows 依赖预热、仓库契约与运行入口共 47 项通过。渲染契约 149 项通过。此前高刷新率缩放 97 项、显示与电源 36 项、宿主电源和加载 27 项通过。完整验收流程只进行了七阶段预演。
- x64 原生加速库启用 `windows-adapter` 的单元测试 100 项通过，2 项手动测试单列。启用 `cuda-preview` 的独立构建 98 项通过，2 项手动测试单列。没有测试 ARM64、其它操作系统或正式发布安装包。本机没有随项目附带的 Windows FFmpeg，视频导出未验证。

本轮 `design-render.exe` 的 SHA-256 如下。使用相同的两份输入，应用缓存按设备及版本隔离。两个构建的任务并发度和其它进程负载不同，未比较它们的构建总时长。

| 构建 | SHA-256 |
| --- | --- |
| A | `bc12525b2c9c9e5144b8ca513429d9c325369aa48f13729137064f0b685f37ab` |
| B | `73729c233bbdc34a318123363695b594093eaea6b9d82f3a3c3f56526f0e96a4` |

本轮原生 GPU 单元测试 157 项、native 测试 3 项、着色器测试 17 项通过，63 项标记为手动运行，未计入通过数。自动 Vulkan 与大图 Vulkan 各按 BAABABBA 交替，每卡每版 4 次，结果均与 CPU 对照通过。

| 设备 | 画面 | 进程中位数 A → B (ms) | 样本最大值 A → B (ms) | 回读中位数 A → B (ms) | 峰值工作集中位数 A → B (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| RTX | 自动玻璃 | 1381 → 1394 | 1757 → 1647 | 14.24 → 14.35 | 214.73 → 214.70 |
| Iris Xe | 自动玻璃 | 1011 → 954 | 1033 → 990 | 65.71 → 65.90 | 227.04 → 226.56 |
| RTX | 1023 × 2049 | 1442 → 1382 | 1502 → 1561 | 65.45 → 57.28 | 250.84 → 250.81 |
| Iris Xe | 1023 × 2049 | 1128 → 1122.5 | 1190 → 1156 | 130.95 → 115.11 | 815.39 → 783.42 |

大图回读耗时分别减少 12.5% 和 12.1%。独显的自动 Vulkan 首启中位耗时增加 13 ms，独显大图最慢样本增加 59 ms。两版已使用相同的初始化代码。不能保证所有文档或环境没有耗时波动。

两卡重新运行 `check-render-backends.mjs --check-byte-box --check-windows-samplers`，各自通过 CPU 参考、硬件 WebGPU、84 项浮点采样以及 20 项字节回读，未发生软件回退。快速回归的两个选定阶段通过，其余五个阶段未运行，输入夹具未变化。早期快速回归曾在并发编译时碰到超时，最终在原期限下通过。

### 字节玻璃的冷、热启动

按 ABBA 交替，每版各一次冷、热进程。单位为 ms。两张卡的缓存均从 9 项增为 11 项。

| GPU | 编译器 | A 冷 | B 冷 | A 热 | B 热 | 热耗时降幅 | 四目标面积着色器热编译 A → B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RTX | DXC | 7552 | 7509 | 4571 | 1634 | 64.3% | 1750 → 18 |
| Iris Xe | DXC | 11410 | 12930 | 5386 | 2021 | 62.5% | 1947 → 5 |
| RTX | FXC | 149246 | 122400 | 9742 | 2087 | 78.6% | 7734 → 32 |
| Iris Xe | FXC | 98964 | 129263 | 21047 | 3199 | 84.8% | 17681 → 11 |

独显 FXC 的模式 34 为 39171 → 15240 ms。核显同一模式为 29502 → 19973 ms，但其它程序出现较大波动，单目标面积着色器为 5378 → 15418 ms，四目标面积着色器为 12562 → 22382 ms，模式 16 为 23986 → 41604 ms。核显 FXC 单次空缓存样本增加 30.6%。

Intel DXC 首轮空缓存用时增加 13.3%，随后用每次独立的空目录按 ABBABAAB 追加 8 次，A 为 11140、10771、14579、11475 ms，B 为 13069、9368、11656、11943 ms。中位数 11307.5 → 11799.5 ms，增加 4.4%。均值 11991.25 → 11509 ms，最大值 14579 → 13069 ms。各组工作集峰值中位数 272.49 → 268.96 MiB。冷启动的中位数有变慢风险，无法从这组结果认定冷编译提速。

Intel FXC 另建空目录改用 BAAB，冷启动 A 115725 ms、B 80770 ms，热启动 A 21891 ms、B 3113 ms。热启动四目标面积着色器 17924 → 14 ms。两轮合计每版各 2 次冷启动，平均 107344.5 → 105016.5 ms。冷启动方向反转，不据此声称稳定收益。每版各 2 次热启动，平均 21469 → 3156 ms，耗时减少 85.3%。两轮都读到对应硬件、编译器和 11 份缓存产物，所有画面通过 CPU 逐字节对照。

## 复测

在主目录用 `node scripts/prepare-worktree.mjs --worktree=<绝对路径>` 准备独立工作树。以下命令在新工作树根目录运行。预热必须在首次构建之前执行。

```powershell
# 可选，要求主目录有相同 Cargo.lock、工作区配置和闲置的 desktop-dev 产物
powershell.exe -NoProfile -File scripts/seed-windows-registry.ps1
node frontend/design-desktop/scripts/build.mjs --fast --if-stale
node --test scripts/seed-windows-registry.test.mjs
cargo test --locked --manifest-path design-studio/Cargo.toml --profile desktop-dev -p futureox-design-gpu --lib --test native --test suite_gpu_shaders
cargo test --locked --manifest-path design-studio/Cargo.toml --profile desktop-dev -p futureox-design-native-accel --features windows-adapter --lib
$x86 = @('test','--locked','--manifest-path','design-studio/Cargo.toml','--profile','desktop-dev','-p','futureox-design-native-accel','--target','i686-pc-windows-msvc','--lib')
cargo @x86
cargo @x86 -- --ignored --exact preview_q12::windows_avx2::tests::compare_windows_preview --nocapture
foreach ($card in 'discrete','integrated') {
  $env:CORE_GPU_PREFERENCE = $card
  $env:FUTUREOX_TEST_GPU_PREFERENCE = $card
  $env:FUTUREOX_TEST_REQUIRE_AUTO_VULKAN = '1'
  $env:FUTUREOX_TEST_GPU_VENDOR = if ($card -eq 'integrated') { 'intel' } else { 'nvidia' }
  node frontend/design-desktop/scripts/check-render-backends.mjs --check-byte-box --check-windows-samplers
  node frontend/design-desktop/scripts/check-windows-native-gpu.mjs --byte-glass
  node frontend/design-desktop/scripts/check-windows-pipeline-cache.mjs
  node frontend/design-desktop/scripts/check-windows-pipeline-cache.mjs --byte-glass
  cargo test --locked --manifest-path design-studio/Cargo.toml --profile desktop-dev -p futureox-design-gpu --lib -- --ignored --exact device::readback_rows::tests::windows_float_readback_matches_padded_and_tight_uploads --nocapture
  $env:FUTUREOX_TEST_HOLD_CTRL = '1'
  node frontend/design-desktop/scripts/check-windows-zoom-cadence.mjs
}
```

CUDA 测试另开与 Toolkit 兼容的 VS 2022 x64 开发者 PowerShell。在本机 CUDA 12.4 拒绝自动选择的 MSVC 14.52，切到 14.36，保留版本检查。使用独立的 Cargo 目录，避免污染桌面构建。

```powershell
$env:CXX = Join-Path $env:VCToolsInstallDir 'bin\Hostx64\x64\cl.exe'
$env:CC = $env:CXX
$env:NVCC = Join-Path $env:CUDA_PATH 'bin\nvcc.exe'
$env:CARGO_TARGET_DIR = Join-Path $PWD 'design-studio\target\windows-cuda'
$base = @('test','--locked','--manifest-path','design-studio/Cargo.toml','--profile','desktop-dev','-p','futureox-design-native-accel','--lib')
cargo @base --features cuda-preview preview_q12
cargo @base --features cuda-preview -- --ignored --exact preview_q12::windows_avx2::tests::compare_windows_preview --nocapture
$env:FUTUREOX_CUDA_PREVIEW = '1'
cargo @base --features cuda-preview -- --ignored --exact preview_q12::tests::requested_cuda_is_exact_or_explicitly_unavailable
cargo @base -- --ignored --exact preview_q12::tests::requested_cuda_is_exact_or_explicitly_unavailable
```
