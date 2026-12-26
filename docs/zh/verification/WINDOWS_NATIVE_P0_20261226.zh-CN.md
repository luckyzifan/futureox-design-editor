# Windows 适配 · 原生双显卡与精确覆盖

本次仅调整 Windows 本地桌面渲染。三个问题分别用跨 API 设备身份、启动预算边界和 FXC 管线编译时间验收。没有改文档格式、浏览器 WebGPU 着色器、HDR 映射、CPU 参考实现或输出容差。

## 行为与边界

- 自动选择仍从 DX12 的宿主偏好排序开始。在无表面绑定的原生渲染进程中，只考虑厂商、设备 ID 与显卡类别一致的物理设备。双方都给出 PCI 地址时必须一致。缺失 PCI 时要求有效、非零、相同的 LUID。可用的 PCI 与 LUID 不得互相矛盾。匹配必须唯一，否则保留 DX12。指定 DX12、Vulkan 或编译器的请求以及有表面互操作要求的库调用保持原路径。
- 直接通过 wgpu 持有的两个后端适配器句柄分别读取 [DXGI 的 AdapterLuid](https://learn.microsoft.com/en-us/windows/win32/api/dxgi/ns-dxgi-dxgi_adapter_desc) 和 [Vulkan 的 deviceLUID](https://docs.vulkan.org/refpages/latest/refpages/source/VkPhysicalDeviceIDProperties.html)。Vulkan 只在实例和硬件都支持 1.1、驱动标记有效且节点掩码为 1 时使用该值。标识只用于本次枚举，不写入日志和缓存。
- Windows 宿主、两个预加载入口和原生进程按 256 至 4096 MiB 的范围校验。可用内存、窗口需求和电池策略可以进一步收紧自动值。预算限制资源准入，不能据此推算驱动的实际显存驻留量。非法预算在自动恢复前报错。硬件初始化失败、超时的原有恢复路径保留。
- 只有 DX12 的 FXC 使用紧凑的覆盖计算。使用宿主已写入的统一参数 9 约束 4 个采样点、2 个轴和 8 行扫描，避免重复展开。保留每个采样点的原始分类函数、128 位宽度计算、乘积、区间累加顺序与舍入。DXC 和 Vulkan 保留各自的原着色器。着色器源码继续参与缓存键。

## 实机条件与交替对照

性能对照使用两个独立工作区，A 为 `aaf98c35a`，B 为同基线上的 `db6794318`。合入更新的 `6cdecd306` 后补充桌面共用程序的固定预算提示，最终验收构建为 `da3a7eb38`，设备匹配和着色器代码与 B 相同。Windows 11 x64（22621），`desktop-dev`，接通电源，系统显示输出 2560×1440、240 Hz。Intel Iris Xe 驱动 31.0.101.4502，NVIDIA RTX 3070 Ti Laptop 驱动 32.0.15.6607。测试不清空系统驱动缓存。

原生首帧使用同一纯色输入，129×99、缩放 2.75、关闭瓦片缓存。每卡每后端按 `ABBA BAAB` 启动全新进程。每个版本独立使用空的应用计时目录。分别记录第一次和随后三次的中位数。进程时间包含初始化、渲染和写出。管线创建时间来自应用计时日志。峰值为子进程工作集，含 CPU 侧内存。下表的时间单位为毫秒。这里没有测屏幕实际呈现帧率。

| 设备 | 请求 | 版本和实际后端 | 首次进程 / 后三次中位 | 首次 area_float / 后三次中位 | 峰值工作集 MiB 首次 / 后三次中位 |
|---|---|---|---:|---:|---:|
| Intel | auto | A DX12/FXC | 20873 / 32765 | 15800 / 27237 | 334.8 / 333.2 |
| Intel | auto | B Vulkan | 2070 / 1596 | 1 / 1 | 376.0 / 360.6 |
| Intel | fxc | A DX12/FXC | 51018 / 43052 | 42301 / 37362 | 302.9 / 306.3 |
| Intel | fxc | B DX12/FXC | 18292 / 17727 | 11582 / 11693 | 221.1 / 224.0 |
| Intel | vulkan | A Vulkan | 925 / 907 | 2 / 2 | 348.0 / 348.1 |
| Intel | vulkan | B Vulkan | 992 / 901 | 3 / 3 | 348.1 / 348.2 |
| NVIDIA | auto | A Vulkan | 2534 / 2489 | 2 / 2 | 182.3 / 180.2 |
| NVIDIA | auto | B Vulkan | 2586 / 2530 | 4 / 4 | 182.0 / 179.8 |
| NVIDIA | fxc | A DX12/FXC | 53207 / 56805 | 47414 / 50180 | 307.4 / 307.5 |
| NVIDIA | fxc | B DX12/FXC | 16218 / 21568 | 11924 / 16420 | 253.3 / 245.5 |
| NVIDIA | vulkan | A Vulkan | 1114 / 1081 | 3 / 3 | 167.9 / 165.7 |
| NVIDIA | vulkan | B Vulkan | 1226 / 1250 | 3 / 3 | 167.8 / 165.8 |

48 次 GPU 输出分别对照同一 CPU 基准，原始 RGBA 和 PNG 均逐字节一致。硬件进程均有绘制和提交，没有 CPU 或瓦片回退。每次的计时日志只有 5 项，包含 `area_float`，没有字节批次管线。每个进程限制 60 秒、1536 MiB。保留了驱动缓存，测量期间机器上有其他工作区的后台编译活动，绝对耗时存在波动。

- Intel 的自动路径从 DX12/FXC 转到同卡 Vulkan。进程中位数降低 95.1%，峰值工作集中位数上升 27.4 MiB。显式 Vulkan 仍更快，自动模式还需要先选卡并验证设备身份。
- 保留 DX12/FXC 时，Intel 和 NVIDIA 的 `area_float` 管线创建中位数分别下降 68.7% 和 67.3%，峰值工作集中位数分别降低 82.3 和 62.0 MiB。
- 两张卡的显式 Vulkan 使用原有着色器。独显显式 Vulkan 的首轮进程中位数从 1081 ms 变为 1250 ms，管线创建中位数均为 3 ms。不能从这组数据推断 Vulkan 编译提速。

独显自动模式又追加两轮，按 `BAAB ABBA` 和 `ABBA BAAB` 交替，16 次均为 NVIDIA Vulkan 且字节一致。三轮各去掉各版本首样后的进程中位数分别为 A/B **2489/2530、2179/2380、2371/2192 ms**。合并这九对重复样本后，A 为 2371 ms，B 为 2405 ms，B 高约 1.4%。相同后端的差异方向随轮次改变，未观察到独显自动模式稳定提速。

## 启动预算

在两张卡上分别对照宿主选择、实际桌面渲染程序的显式 Vulkan 批处理以及自动 FRB1 服务启动。非法值用测试进程直接传给子程序，以核实绕过主进程校验后仍会拒绝。

| 输入 MiB | 原版 | 最终版 |
|---|---|---|
| 256、4096 | 两端均接受 | 两端均接受，批处理分别命中指定物理 GPU |
| auto | 接受 | 接受，未指定窗口大小的预检值为 512 MiB |
| 255 | 宿主拒绝，直接启动自动服务会转到 CPU | 宿主拒绝，批处理和服务均以 1 退出 |
| 4097、8192 | 本机宿主接受，批处理失败，自动服务转到 CPU | 宿主拒绝，批处理和服务均以 1 退出 |

桌面共用可执行文件只显示固定预算范围，不回显配置值、文档、路径或驱动错误。显式上限是启动时准入边界。运行时按 DXGI 驻留、UMA 压力或 Vulkan 各堆预算调整资源的策略未包含在本次变更中。

## 精度与回读

- Electron 44.7.0，1280×820 内容窗口，DPR 1.5。在改动前后分别指定核显与独显启动全新隔离配置。四次均验证实际瓦片适配器、相机变化、缩放后 GPU 精确帧、无回退、进程退出。每次都通过 20 组字节回读共 908,240 个通道和两种编译顺序的 68 组采样共 17,408 个浮点字。宿主在此窗口下选择 512 MiB。WebGPU 与原生渲染进程是两个独立路径。
- 两卡分别执行 `pipelined_readback_is_byte_identical_to_serial`，都与串行回读一致。两卡分别指定 DX12/FXC 与 SDK DXC 执行 `managed_float_preserves_hdr_gamut_alpha_and_filter_energy`，均只选中一条用例，过滤前后各零个不同浮点字。两次 DXC 均确认 SDK 动态库实际加载。
- 用色彩管理的 Figma 采样输入单独验证两卡原生自动模式，逐字节对照 129×99 的 RGBA、PNG 和线性浮点输出，每卡 51,084 个浮点字均相同。
- 补充同场景的负坐标、倾斜椭圆、镜像矩形、细矩形与平滑圆角。两卡的强制 FXC 和自动 Vulkan 在解析覆盖与色彩管理的 Figma 采样下共 8 次均通过 RGBA 和 PNG 对照，其中 4 次色彩管理输出另逐位核对线性浮点值。

## 最终桌面包验收

每张卡 15 个独立进程，其中 3 个为 CPU 参考，另 12 个为物理 GPU。两卡的自动模式均要求命中同类 Vulkan 设备。DXC 行均在进程中观察到 Windows SDK x64 的 dxcompiler.dll。所有 GPU 行均与对应 CPU 的 RGBA、PNG 逐字节相同，关闭瓦片缓存且无回退。纯色和渐变上限 60 秒，玻璃与纹理为 263×129、上限 180 秒。每进程工作集上限 1536 MiB。下表均为单次验收读数。

独显运行完整 `test:windows-render`，同时检查 Windows 外观和独立 Electron CPU / 硬件 WebGPU 窗口。最终版本的硬件窗口还通过了 20 组回读和 68 组采样器检查。核显另用同版 `check-windows-native-gpu.mjs` 强制指定硬件类别。

### NVIDIA GeForce RTX 3070 Ti Laptop

| 样例 | 请求 | 实际后端 | 进程 ms | 峰值工作集 MiB |
|---|---|---|---:|---:|
| plain | cpu | cpu | 50 | 5.1 |
| plain | fxc | Dx12 | 16503 | 246.4 |
| plain | vulkan | Vulkan | 1310 | 167.8 |
| plain | dxc | Dx12 | 8584 | 253.9 |
| plain | auto | Vulkan | 2349 | 181.9 |
| gradient | cpu | cpu | 110 | 12.7 |
| gradient | fxc | Dx12 | 15879 | 247.6 |
| gradient | vulkan | Vulkan | 980 | 167.7 |
| gradient | dxc | Dx12 | 6461 | 253.7 |
| gradient | auto | Vulkan | 2399 | 182.6 |
| glass-texture | cpu | cpu | 181 | 49.5 |
| glass-texture | fxc | Dx12 | 129117 | 370.8 |
| glass-texture | vulkan | Vulkan | 1305 | 219.7 |
| glass-texture | dxc | Dx12 | 8960 | 377.8 |
| glass-texture | auto | Vulkan | 2133 | 234.0 |

### Intel Iris Xe

| 样例 | 请求 | 实际后端 | 进程 ms | 峰值工作集 MiB |
|---|---|---|---:|---:|
| plain | cpu | cpu | 128 | 12.6 |
| plain | fxc | Dx12 | 17419 | 224.7 |
| plain | vulkan | Vulkan | 1054 | 348.1 |
| plain | dxc | Dx12 | 5059 | 222.5 |
| plain | auto | Vulkan | 1700 | 355.1 |
| gradient | cpu | cpu | 87 | 10.2 |
| gradient | fxc | Dx12 | 21828 | 224.5 |
| gradient | vulkan | Vulkan | 596 | 348.3 |
| gradient | dxc | Dx12 | 4189 | 222.1 |
| gradient | auto | Vulkan | 2163 | 360.7 |
| glass-texture | cpu | cpu | 148 | 49.5 |
| glass-texture | fxc | Dx12 | 88848 | 380.0 |
| glass-texture | vulkan | Vulkan | 774 | 415.8 |
| glass-texture | dxc | Dx12 | 11570 | 388.1 |
| glass-texture | auto | Vulkan | 1822 | 424.6 |

玻璃与纹理在强制 FXC 下仍是长耗时样例。两卡分别为 129.117 秒和 88.848 秒，自动 Vulkan 为 2.133 秒和 1.822 秒。这是完整进程时间。尚未分解其中各材质管线的成本。

## 复测方法

在安装了 Vulkan 驱动和 Windows SDK x64 DXC 的 Windows x64 双显卡机器上，从仓库根目录执行。每个测试都在独立 PowerShell 进程里指定适配器。仅在有同卡 Vulkan 身份证明的机器上要求自动 Vulkan。脚本会清除继承的渲染选项，并校验实际运行的设备类别。

```powershell
pwsh -NoProfile -Command '$env:FUTUREOX_TEST_GPU_PREFERENCE="discrete"; $env:FUTUREOX_TEST_REQUIRE_AUTO_VULKAN="1"; bun run --cwd frontend/design-desktop test:windows-render'
pwsh -NoProfile -Command '$env:FUTUREOX_TEST_GPU_PREFERENCE="integrated"; $env:FUTUREOX_TEST_REQUIRE_AUTO_VULKAN="1"; node frontend/design-desktop/scripts/check-windows-native-gpu.mjs'
```

计时复测按 [Windows 实机测试流程](../../../.agents/skills/futureox-windows-ai-testing/SKILL.md) 保留系统驱动缓存，在每版的私有目录设置 `FUTUREOX_PIPELINE_CACHE_DIR`。按 `ABBA BAAB` 顺序启动两个版本的 `design-render`，使用与 [Windows 验收脚本](../../../frontend/design-desktop/scripts/check-windows-native-gpu.mjs) 相同的纯色请求、`--no-tile-cache`、`--rgba` 和 `--output`。每个进程退出后立即读取该版的 JSON，记录 `area_float`。宿主偏好使用 `CORE_GPU_PREFERENCE=integrated` 或 `discrete`，不指定编译器且显式请求 `dx12` 即为 FXC 对照。
