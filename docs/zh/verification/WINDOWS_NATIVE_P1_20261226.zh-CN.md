# Windows 适配 · 精确材质、显存压力和 Vulkan 启动

## 三项改动

### DX12 的 FXC

在 Windows 的浮点程序中，纹理剪裁两次采样共用同一处四点采样器，两个透明度的五次方根共用同一处整数搜索。精确玻璃变体仅适用于三个颜色通道、八次采样和精确采样标志同时满足的绘制。未色散和零位移情况保留原来的直接取透明度规则，色散光线仍取最大透明度。保留逐分量的乘、加、除、染色、遮罩顺序。精确滤镜仍执行原有有理数运算。

在该编译器中，嵌套循环内的动态向量写入可能触发 X3511。用按通道选择写回限制展开，循环边界使用宿主已有的 9 项和 19 字。检查覆盖 WGSL 验证和真机 FXC 编译。DXC、Vulkan、浏览器与字节着色器不使用这两段 FXC 专用材质代码。

### 运行时预算

每台设备在帧边界最多每 250 毫秒采样一次。[DXGI](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_4/nf-dxgi1_4-idxgiadapter3-queryvideomemoryinfo) 取本进程的预算减当前用量，低于零按零计算。Vulkan 在驱动启用 [VK_EXT_memory_budget](https://docs.vulkan.org/refpages/latest/refpages/source/VkPhysicalDeviceMemoryBudgetPropertiesEXT.html) 时按堆读取预算和用量。相同堆只算一次，按本地和主机可见的非本地两类分别选择最大的可用堆，避免用小映射窗口代表整块显存。跨 API 取更紧的约束。核显合并本地和共享约束，独显将回读缓冲和本地纹理分开控制。共享部分同时受[可用物理内存和提交余量](https://learn.microsoft.com/en-us/windows/win32/api/sysinfoapi/nf-sysinfoapi-globalmemorystatusex)约束。没有可用采样时维持当前级别。

| 可用余量 | 跨帧纹理池 | 常驻图像目标 | 空闲回读池 | 单次回读分带上限 |
|---|---:|---:|---:|---:|
| 常态 | 64 MiB | 96 MiB | 32 MiB | 32 MiB |
| 低于 256 MiB | 16 MiB | 24 MiB | 8 MiB | 8 MiB |
| 低于 64 MiB | 0 | 0 | 0 | 2 MiB |

这些水位是本次选择的缓存策略。严重压力后至少回到 96 MiB，一般压力后至少回到 320 MiB，连续三次满足恢复条件才放宽。回收只发生在两帧之间，正在使用的资源与宿主的硬上限不变。分带至少容纳一行合法数据。回收量代表可释放的缓存上限，驱动仍可延迟释放底层分配。

### Vulkan 启动

只在宿主没有固定编译器、无表面绑定的原生自动渲染进程中尝试轻量枚举。依照 DXGI 顺序和宿主的显卡偏好，用系统目录的 [DXCore](https://learn.microsoft.com/en-us/windows/win32/api/dxcore_interface/ne-dxcore_interface-dxcoreadapterproperty) 检查物理硬件、D3D12 图形能力与集成类型。找到第一张最高优先级的卡时即可停止，后面的别名不会覆盖它。Vulkan 必须唯一匹配有效的 LUID、厂商、型号、显卡类别和默认节点。旧系统、无法判定的身份或匹配失败继续原有完整枚举，设备创建失败保留 DX12 恢复路径。Windows 按模式生成着色器时推迟完整模块解析，通用合成与四平面入口仍可按需取用完整模块。

## 双卡实机对照

A 为 `e511f9c30`，B 为 `cd2f3f02f`。Windows 11 x64，Intel Iris Xe 与 NVIDIA RTX 3070 Ti Laptop GPU，`desktop-dev`。不清空系统驱动缓存。每次以新进程调用本地渲染器，应用计时目录按卡、版本和后端独立。以 `material-api-document.json` 为输入，缩放 2.75，关闭瓦片缓存。纯色用例移除效果，尺寸 129×99。材质用例保留玻璃和纹理，尺寸 263×129。核对适配器类别、后端、编译器、回退数、CPU 参考 RGBA 和 PNG。

表中耗时是渲染子进程的墙钟时间，包含初始化、管线创建、绘制、回读和文件写出。工作集是进程峰值，包含驱动及 CPU 侧内存，不能用它计算显存节约或屏幕显示帧率。

### 强制 DX12 / FXC

按 B、A、A、B 交替，每卡每版两次。列出每次实际秒数和中位数。工作集单位为 MiB。

| 显卡 | A 两次 | B 两次 | 耗时中位数 A → B | 耗时下降 | 峰值工作集中位数 A → B |
|---|---|---|---|---:|---|
| NVIDIA | 124.931、155.111 | 36.576、53.048 | 140.021 → 44.812 | 68.0% | 369.1 → 300.0 |
| Intel | 170.305、149.096 | 60.743、49.404 | 159.701 → 55.074 | 65.5% | 381.1 → 305.1 |

以下为管线日志的创建时间中位数，单位为秒。单独记录的管线时间是首帧的一部分。总计还包含表中没有单列的其他绘制模式。

| 显卡 | 玻璃 A → B | 纹理 A → B | 精确滤镜 A → B | 全部记录管线 A → B |
|---|---|---|---|---|
| NVIDIA | 62.250 → 17.896 | 35.494 → 5.975 | 25.998 → 2.365 | 137.915 → 42.375 |
| Intel | 71.735 → 20.244 | 37.842 → 6.407 | 30.735 → 3.653 | 156.360 → 48.511 |

本次使用同一主线基线重新测量。此前报告的 88.848 至 129.117 秒保留为历史观察，不用作本表的分母。机器上有其他工作区进行编译，冷启动绝对数值有波动，样本量不足以判断长尾分布。

### 原生 Vulkan 首帧和内存

纯色场景按 A、B、B、A、B、A、A、B 交替。每卡、每版、每种请求各四次，均实际使用指定类别的物理 Vulkan 设备。耗时为毫秒，工作集为 MiB。

| 请求 | 显卡 | A 四次 | B 四次 | 耗时中位数 A → B | 下降 | 峰值工作集中位数 A → B |
|---|---|---|---|---|---:|---|
| 自动 | NVIDIA | 2509、2203、2141、2412 | 1260、1206、1164、1290 | 2307.5 → 1233 | 46.6% | 181.09 → 154.05 |
| 自动 | Intel | 1968、1877、2009、2096 | 1028、892、803、861 | 1988.5 → 876.5 | 55.9% | 361.18 → 336.32 |
| 强制 Vulkan | NVIDIA | 1390、1159、5485、1414 | 1184、1367、1266、1246 | 1402 → 1256 | 10.4% | 165.79 → 153.96 |
| 强制 Vulkan | Intel | 971、954、971、910 | 820、833、865、843 | 962.5 → 838 | 12.9% | 348.19 → 336.20 |

核显自动模式比同版基线少约 24.9 MiB，仍比 [P0 中旧版 DX12 的 333.2 MiB](WINDOWS_NATIVE_P0_20261226.zh-CN.md) 高约 3.1 MiB。保留所有观测值，包括强制 Vulkan 下独显 A 的 5485 毫秒。进程时间缩短，部分按需管线计时有增加。纯色自动模式下日志记录的管线时间之和中位数，NVIDIA 为 17.5 → 29 毫秒，Intel 为 18 → 23.5 毫秒。强制 Vulkan 为 NVIDIA 21.5 → 31.5 毫秒、Intel 17 → 16.5 毫秒。

完整玻璃与纹理场景也按 A、B、B、A 测了自动模式，两张卡上每次都选择 Vulkan。

| 显卡 | 首帧中位数（毫秒）A → B | 峰值工作集中位数（MiB）A → B |
|---|---|---|
| NVIDIA | 2417 → 1310 | 234.17 → 207.79 |
| Intel | 2200 → 998.5 | 426.37 → 404.44 |

## 精度与预算验证

- 以上对照的 48 次硬件渲染全部通过 CPU 参考 RGBA 和 PNG 逐字节比较，无回退。另在两张卡上各验证了一次无色散、关闭纹理剪裁的 FXC 变体。托管色彩用例在两个版本、两张卡上的线性浮点输出、RGBA 和 PNG 均与 CPU 一致。
- 运行时探针在两张卡上都观测到 Vulkan 扩展启用，DXCore 排序结果分别只匹配一个相同身份的 Vulkan 适配器。本机另有一个同型号的低优先级 DXGI 条目，不能通过 DXCore 查询。两个可执行文件的 PE 导入表均无 DXCore 静态依赖。
- 以下为实机单次采样的可用余量，单位为 MiB，会随驱动与系统负载变化。真实预算采样后，在同一真实设备中注入充足、100 MiB 和 0 三组余量，检查 1023×1050 纹理的逐字节回读、压力下的 2 MiB 分带与宿主硬上限。恢复水位用单元测试覆盖。没有把系统显存压满，不能据此推断系统耗尽内存时的稳定性。

| 显卡 | DX12 本地 / 回读 | Vulkan 本地 / 回读 |
|---|---:|---:|
| NVIDIA | 7079 / 28259 | 7052 / 28297 |
| Intel | 28846 / 28846 | 28590 / 28590 |

- Rust GPU 库默认测试 143 项通过，原生集成测试默认 3 项通过。显式执行两项默认忽略的库测试，覆盖上述预算及串行、流水线回读一致性。双卡分别使用 FXC 和 Windows SDK 的 DXC 运行 HDR、广色域、透明度与滤镜能量检查，四组共八个浮点比较的差异均为 0。没有执行全部默认忽略的原生语料。

### 同步主线后的标准验收

在 `5db9e4c12` 同步 `75df7d9ed`，与 B 的 `design-studio` 完全相同。独显执行 `test:windows-render`，核显执行 `check-windows-native-gpu.mjs`。每组以 `FUTUREOX_TEST_GPU_PREFERENCE` 固定所需显卡类别并开启 `FUTUREOX_TEST_REQUIRE_AUTO_VULKAN=1`。下表是 30 次独立进程的单次数据，格式为毫秒 / 峰值工作集 MiB。不同于交替对照，这里用于检测后端、精度和超时。所有 GPU 格子都通过同组 CPU 的 RGBA、PNG 精确比较，自动模式均为 Vulkan。

| 显卡 | 场景 | CPU | DX12 FXC | DX12 DXC | Vulkan | 自动 |
|---|---|---:|---:|---:|---:|---:|
| NVIDIA | 纯色 | 111 / 12.6 | 4139 / 233.7 | 3491 / 241.6 | 922 / 153.7 | 1217 / 153.8 |
| NVIDIA | 渐变 | 131 / 12.6 | 9528 / 236.6 | 6009 / 241.6 | 6587 / 153.8 | 1506 / 153.9 |
| NVIDIA | 玻璃与纹理 | 667 / 48.4 | 61561 / 293.9 | 17044 / 366.9 | 1641 / 208.3 | 1976 / 207.0 |
| Intel | 纯色 | 141 / 12.6 | 12065 / 174.2 | 4932 / 208.1 | 837 / 335.9 | 749 / 335.9 |
| Intel | 渐变 | 69 / 4.1 | 10094 / 175.0 | 10096 / 208.8 | 793 / 336.2 | 848 / 336.4 |
| Intel | 玻璃与纹理 | 241 / 48.4 | 49255 / 300.6 | 12513 / 378.2 | 1078 / 403.6 | 734 / 403.2 |

标准 Windows 外观、Electron CPU 和 NVIDIA 硬件 WebGPU 验收通过，DPR 为 1.5。硬件窗口完成 20 组字节回读（908240 个通道），以及 68 组采样器回读（17408 个浮点字）。这些是内容验证，不代表物理呈现速率。

在 `8210470cd` 再同步 `4ab3ed552` 后，原生代码与 B 仍相同。用两个独立的 Electron 临时配置导入 `fig-interop-v106.fig` 并执行缩放。Intel gen-12lp 与 NVIDIA Ampere 均匹配请求，导入后和缩放后都为硬件 GPU 呈现，无回退，无页面错误，两张卡各通过 20 组字节回读与 68 组采样器回读。没有在其他品牌的 GPU、旧版 Windows 或打包发行版上执行本次测试。

## 复核入口

在 Windows x64 上准备 Vulkan 驱动和 Windows SDK 的 DXC。工作区使用 `node scripts/prepare-worktree.mjs` 初始化。以下命令从项目根目录启动。执行两种显卡偏好前应分别确认硬件存在。

```powershell
$env:FUTUREOX_TEST_REQUIRE_AUTO_VULKAN = '1'
$env:FUTUREOX_TEST_GPU_PREFERENCE = 'discrete'
bun run --cwd frontend/design-desktop test:windows-render
$env:FUTUREOX_TEST_GPU_PREFERENCE = 'integrated'
node frontend/design-desktop/scripts/check-windows-native-gpu.mjs
Push-Location design-studio
foreach ($preference in 'discrete', 'integrated') {
    $env:CORE_GPU_PREFERENCE = $preference
    cargo test --locked --profile desktop-dev -p futureox-design-gpu --lib live_headroom_and_banded_readback_under_pressure -- --ignored --nocapture
}
Pop-Location
```

交替性能对照在相同输入下复用 `frontend/design-desktop/scripts/lib/windows-render-process.ps1` 和 `windows-native-gpu.mjs` 的进程与输出检查。视图原点为 (13.5, 12.25)，原生请求使用 analytic，`--no-tile-cache`，FXC 的进程测量上限为 210 秒和 1536 MiB，标准验收仍使用仓库原有阈值。
