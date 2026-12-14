# Futureox Design 下一步计划

2026-12-14 · 产品、内核、桌面与移动端开发共用 · [前次审查](futureox-cross-platform-rendering-audit.zh-CN.md)

**先把高刷新率正确送到调度器，确保测试的包确实来自本次源码，再决定在哪个库上投入。** 这台 Mac 上，界面回调能接近 120 Hz，但实际传入策略的刷新率缺失。C、C++ 已经有可测收益。Zig 提供编译覆盖，Bun 缩短开发反馈时间。四者均有改进空间，各自需要不同的验收指标。

| 读者 | 直接关注 |
| --- | --- |
| 维护者 | [交付顺序](#4-按依赖推进的交付计划)和[发布条件](#5-验证和回退) |
| 画布开发 | [帧率实测](#2-帧率控制和实机结果)及刷新率读数被忽略的复现方式 |
| 原生与工具链开发 | [C、C++、Zig、Bun 的投入判断](#3-语言和工具链的实际收益) |
| 手机端和界面开发 | 第 4 节的移动阅读器、触控、字体和第三语言任务 |

## 2026-12-15 复核：P0 已落地，本次补上 Electron 上传项

当前 main（`5d238316e`）与本文快照已不同：工作区、内核和移动库已按独立 crate 拆分，§4 的 P0 交付已在主线实现，并在本机复核：

| 条目 | 当前 main 的证据与本机复核 |
| --- | --- |
| 0.1 桌面打包 | `frontend/design-desktop/scripts/build.mjs` 显式传入 `--bin design-display-probe` |
| 0.2 构建输入 | `frontend/design-desktop/scripts/build-inputs.mjs` 覆盖 `design-model`、`design-text` 及新拆分 crate 的 `src` 与 `Cargo.toml`；相应脚本测试通过 |
| 0.3 内核独立构建 | `heic-decode` 与 `heic-export` 已分离，`sourceWeightAxes` 移入 `design-kernel/src/text_model.rs` 共享键。本机三条独立检查均通过：`mobile-ffi --lib`、`design-gpu --lib`、`kernel --lib --no-default-features --target wasm32-unknown-unknown` |
| 0.4 显示读数 | `display-policy.mjs` 的 `selectDisplayFrequencyHz` 已按 `DISPLAY_FREQUENCY_NOISE_HZ` 归一化小数读数 |
| 0.5 帧测量 | `frame-measurements.ts` 已用 4.17/6.95/8/8.34/11.12/16.67/… 分桶并标记 `FRAME_STATS_VERSION=2`，输入关联计数独立 |

本次继续实现的是 §4.2 的 Electron 非托管上传重复拷贝：普通 `ArrayBuffer` 视图直接交给 `writeTexture`，`SharedArrayBuffer` 仍保留私有快照，上传字节不变。验证记录见[WebGPU 上传视图复用](../docs/verification/WEBGPU_UPLOAD_VIEW_20261215.zh-CN.md)。

仍按本文「先测量再扩展」的边界、本次未改：原生 GPU 驻留图片短句柄/图片键（需保留 #2863 的调整参数语义并重测）、原生 `floats` 临时数组借用、`query_page_viewport_nodes` 索引复用（当前无桌面调用方）、两条精确导出候选，以及 P2 的移动阅读器和第三种界面语言。

## 1. 两个代码版本分别交付什么

- **当前工作区**基于 `73e6fada5`，与此次主线相差 771 个提交。这里更新了三个项目技能、贡献者入口和中英文 README，并清理了两条重复执行路径。保留原来的未提交工作。这个分支的 `design-native-accel/csrc` 只有两个 C 文件，不能按此判断新主线 C++ 的覆盖。
- **此次主线**为 [50162aab8](https://github.com/luckyzifan/futureox-design-editor/commit/50162aab859c04376a63d8f8bd9f244ac3d5ca32)。在临时目录提取干净源码，复用通过指纹校验的 WASM，重新构建桌面端。主线快照用于测量和检验计划，没有覆盖工作区。上一份审查列出的 #2863–#2867 均已合入。图像缓存键还要保留新合入的图像调整语义。
- **前次报告**的 CPU 数据来自 `d03c8572e` 的临时对照。64 个矩形共用长 data URI 时约 43–44 ms 降至 25 ms。这个结果只说明该合成场景值得优化，不能视作此次工作区或新主线的整帧收益。

### 本次清理范围

| 文件 | 删除的工作 | 不能丢的行为 |
| --- | --- | --- |
| [paint.rs](../design-studio/crates/design-kernel/src/paint.rs) | 同一个普通内嵌图片填充已取到 `base`，选中第 0 层后直接用它，省一次长字符串查表 | 仅 `data:` 且 `level == 0` 复用。文件来源继续解析授权，缩小层级按原规则构建，预算和颜色不变 |
| [tile-scheduler.ts](../frontend/design-client/src/kernel/tile-scheduler.ts) | 删除从未被读取的 250 次目标切换常量，以及在可见批次中打开又关闭、期间无人查询的预算旁路。逐瓦片扣减改成按批次长度扣减 | 可见工作仍可超额提交，消耗的时间和块数都计入同一帧。屏外补图只花剩余额度，取消后不再提交 |

当前分支编译器提示的部分未使用测试入口在新主线已有负对照调用，例如 `pose_geometry.rs` 中的两个测试覆盖开关。保留这些入口、跨平台条件分支、标量参考和 FFI 导出。后续删除候选需先核对平台、功能开关和外部链接消费者。

## 2. 帧率控制和实机结果

### 用户实际会遇到的情况

主线先从 Electron 显示器读刷新率，经过 [主进程过滤](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-desktop/src/display-policy.mjs#L58-L77)、[预加载桥](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-desktop/src/preload.cjs#L58-L68)和 [显示器变化订阅](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/tile-schedule-source.ts)交给调度器。启动时取主屏，窗口移动、缩放及显示配置变化后重新取窗口所在屏。

本机 Electron 44.7.0 多次报告 **120.00000762939453 Hz**。当前过滤只接受 `Number.isSafeInteger`，测试窗口的 `coreDesktop.displayFrequencyHz` 为空。分别调用实际策略函数得到下表。除标明实机的一行外均为函数输入对照，单位为毫秒。

| 输入 | 宿主采纳值 | 屏外填充预算 | 导航精修预算 | 接电时后台维护等待 / 悬停刷新 |
| --- | ---: | ---: | ---: | ---: |
| 60 | 60 | 16 | 16 | 250 / 32 |
| 90 | 90 | 11.11 | 11.11 | 167 / 23 |
| 120 | 120 | 8.33 | 8.33 | 125 / 17 |
| **120.00000762939453（实机）** | **缺失** | **16** | **16** | **250 / 32** |
| 144 | 144 | 6.94 | 6.94 | 105 / 14 |
| 240 | 240 | 4.17 | 4.17 | 63 / 9 |

[屏外填充](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/tile-scheduler.ts#L362-L378)默认上限为 16 ms，默认一帧计 2 块。可见块先提交，允许超额。`CORE_TILE_FRAME_BUDGET_MS` 可由宿主固定在 1–34 的整数范围，影响填充预算。[导航精修](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/navigation-refinement.ts#L17-L78)另用 4–16 ms、最多 4 次的循环。两者都只决定是否继续派工，无法打断已开始的慢任务。把它们设为 8 ms 也不能保证每帧准时。

[电池策略](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/power-policy.ts#L46-L104)限制可选预取，一批最多 2 块，取消轮询从 4 ms 调到 16 ms。高刷时要独立测停止旧工作的延迟。[GPU 队列](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/gpu/raster-queue-pacer.ts)在序号差达到 2 时等待最早的观察点，分片参考值为 2,048 条命令。这些机制不构成全画布固定帧率上限。

旧工作区和这里不同。它的 [填充配置](../frontend/design-client/src/kernel/tile-scheduler.ts)仍有读取本地存储的旧入口，[导航精修调用](../frontend/design-client/src/kernel/ProgressiveSurface.tsx)使用 16 ms。集成时沿用主线受信宿主策略，禁止把旧存储入口带回主线。已有 [#2136](https://github.com/luckyzifan/futureox-design-editor/pull/2136) 和 [#2264](https://github.com/luckyzifan/futureox-design-editor/pull/2264) 覆盖刷新率派生，当前要补的是实机小数读数与严格整数协议的衔接。

### 高刷显示器上的隔离测试

**实机环境**

Apple M2 Pro、16 GiB、macOS arm64，接电，1280 × 800 内容区、DPR 2。使用主线 `desktop-dev` 构建，Electron 44.7.0、Playwright、独立临时配置，启用沙箱。报告的适配器为 Apple，`isFallbackAdapter=false`，编辑器状态为 `gpu / webgpu`。测试的是开发构建的真实桌面窗口，输入来自自动化，未测物理显示器逐帧输出，也未对安装包做发布验收。

**测量方法**

先导入仓库的 [4 节点样例](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-desktop/test/desktop-review/sibling-scene.fd)，再测用该样例矩形生成的 32 × 32 网格。每格矩形 18 × 13，步长 22 × 17。一个方向持续约半秒后反向。每个动作约 4 秒。每次 requestAnimationFrame（rAF）回调采样一次，直接用时间戳计算间隔 P95，同时统计 [画布重投影视图](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/camera-reprojection.ts#L175-L193)的 `data-projected-camera` 变化次数。后者包含同一张底图的平移或缩放。输入停止后确认预览结束、相机与请求相同且细节就绪。这里只比较软件节奏。

| 输入方式 | 场景 | UI 回调 Hz | rAF 间隔 P95 | 预览相机变化次数/秒 |
| --- | --- | ---: | ---: | ---: |
| Playwright 滚轮 240 次 | 4 节点平移 | 119.98 | 9.14 ms | 59.86 |
| 同上 | 4 节点缩放 | 120.00 | 9.11 ms | 59.87 |
| 同上 | 1,024 节点平移 | 120.00 | 9.18 ms | 60.12 |
| 同上 | 1,024 节点缩放 | 120.00 | 9.21 ms | 59.75 |
| 每次 rAF 合成一次滚轮事件，共 480 次 | 4 节点平移 | 119.99 | 9.13 ms | 119.74 |
| 同上 | 4 节点缩放 | 120.03 | 9.07 ms | 116.78 |
| 同上 | 1,024 节点平移 | 119.98 | 9.13 ms | 119.98 |
| 同上 | 1,024 节点缩放 | 119.97 | 9.19 ms | 117.47 |

**界面回调、预览、GPU 提交有不同含义。** 逐次等待 Playwright 滚轮的 480 次测试约用 8 秒，即使请求按 120 Hz 发送，实际输入也只到约 60 Hz。逐 rAF 合成输入可单独验证前端跟随能力。第二种模式下，1,024 个矩形平移时中间窗口约有 237–241 次软件提交/秒，其中相机变化约 120 次/秒。缩放时提交约 47–50 次/秒，仍能通过重投影更新预览。不能把提交数、DOM 变化或 rAF 称为每秒独立渲染出的精确新画面。

**部分长帧和测量缺口仍需排查。** 上表开启 `CORE_RENDER_DIAGNOSTICS=1`。另一次开启诊断的 480 步 Playwright 平移，1,024 节点下出现 2 次超过 25 ms 的间隔，最大 75.06 ms。关闭诊断的对应单轮最大 16.77 ms。次数不足以归因给诊断。当前 [测量器](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-client/src/kernel/frame-measurements.ts#L1-L16)用固定分桶，8.33 ms 会计入 16.7 ms 桶，HUD 不足以判定 120 Hz 达标。本次所取完整窗口的 `inputPresentCount` 为 0，输入到提交的延迟无有效数据。测试在停止后额外等待了 100 ms 才检查就绪，不能把检查用时当成松手延迟。

## 3. 语言和工具链的实际收益

**还没有用尽。** 优先找反复做的工作，再考虑增加 SIMD 内核。以下均为此次主线快照上的本地测量，不能把局部倍数乘到整帧上。

| 技术 | 已测结果 | 下一步决策 |
| --- | --- | --- |
| C11 | 1 MiB 连续 ASCII 前缀扫描，Rust 标量参考 797.63 µs，原生 49.96 µs，约 16 倍。16 字节输入约 4.15 倍 | [扫描入口](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/design-studio/crates/design-native-accel/src/lib.rs#L443-L467)至少 16 字节才走原生。补测短键、中文、转义、前 8 字节即中断和完整文件打开。先确认扫描占总耗时的比例 |
| C++17 | [普通预乘合成](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/design-studio/crates/design-native-accel/src/pixel_simd.rs#L410-L439)在 512 像素时，含相同目标重置，两侧约 921 ns 和 709 ns，约 1.30 倍。8 像素约 1.13 倍 | 按实际行长、透明比例、遮罩和内存带宽评估。跨 crate 检索未见 `composite_pixels_over_normal_masked`、`color_matrix_pixels_3x3` 的直接生产调用。先验证混合语义和位相等，再考虑接入 |
| Zig 0.16 | 交叉验证脚本 54 项通过、0 跳过，其中 44 项跨目标、10 项宿主。只编译了所列文件，并含一次 Swift 类型检查 | 把 [build.rs](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/design-studio/crates/design-native-accel/build.rs) 与 [检查器](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/scripts/verify-native-accel-cross.mjs)的差集变成自动测试。Zig 用于编译覆盖。真实 SDK 负责链接和运行验收 |
| Bun 1.4 | 主线 168 个宿主模块，`build:host:bun` 中位 92.4 ms，`build:host` 中位 1,830.6 ms | 本地编辑后先用 Bun。Node、Electron 运行测试继续保留。Bun 加快开发反馈，不能解决 GPU 帧间隔 |

C 与 C++ 数据来自 `cargo build --locked --offline --release --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel` 的实际库。临时 Rust 调用方使用优化级别 3 和 Thin LTO，比较同库标量参考，预热 4 轮、交替顺序测 31 轮，取每次调用的中位数。扫描输入为重复 ASCII 字母，合成输入的 alpha 循环从 0 到 1，比较了结果位型。只代表这台 arm64 主机，不说明 x86、WASM 或手机的相对收益。

Bun 与 Node 通过 `bun run --cwd frontend/design-desktop build:host:bun` 和 `bun run --cwd frontend/design-desktop build:host` 交替执行，预热各一次，计时各五次，包含进程启动。主线的 [Bun.build](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-desktop/scripts/check-host-syntax.mjs#L25-L42)检查本地依赖解析，Node 并发逐文件 `--check`。两者覆盖不同。旧工作区用的是 `Bun.Transpiler`，不能套用上面的数字。

### 下一轮性能实验的先后顺序

1. **重复图片和上传。** 用相同可见像素，改变内嵌图编码长度、引用次数及不可见驻留图数量。先测 [原生帧注册](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/design-studio/crates/design-gpu/src/device.rs#L2386-L2434)的字符串字节和 CPU 耗时。若确有影响，再试引擎分配的短句柄，身份包含资源代次、mip、颜色域和调整参数。保留相等性校验、权限、回收和失效条件。
2. **分离分配与复制。** 分别记录准备数据、上传和等待。对普通非共享且稳定的连续缓冲做借用对照，测试子数组偏移、大端转换、同帧改写、取消和设备丢失。队列生命周期未经证明时继续保留拷贝。
3. **精确导出另做实验。** 沿用上份报告中的未裁剪纹理表和轴向渐变分解候选。先验证参数位型，再覆盖 CPU 与 GPU 最终像素、软件参考、PNG、HDR 和读回。单独列出导出节省的时间和内存，不算进拖动 FPS。确认实际调用之前不常驻第二份空间索引。

## 4. 按依赖推进的交付计划

以下是建议的顺序和验收标准，按任务拆分即可。每个阶段指派一个负责模块，上一项完成后才采用依赖它的结论。时间以实际构建和设备资源为准。

### P0 · 可复现构建与高刷校准

| 顺序与负责模块 | 要改什么 | 验收及失败处理 |
| --- | --- | --- |
| 0.1 桌面打包 | 在 [build.mjs](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-desktop/scripts/build.mjs#L161-L191)给 `-p design-display-probe` 补上 `--bin design-display-probe`。验证默认合并二进制和 `--separate-binaries` 两种组合 | 独立目标目录没有预制探测器时完成构建，校验目标架构及清单。缺少产物时明确失败，不从旧目录借文件 |
| 0.2 构建输入 | 把 `design-model`、`design-text` 的 `src` 和 `Cargo.toml` 加入 [桌面清单](https://github.com/luckyzifan/futureox-design-editor/blob/50162aab859c04376a63d8f8bd9f244ac3d5ca32/frontend/design-desktop/scripts/build-inputs.mjs#L10-L71)，核对打包检查。用 Cargo 的依赖图检查后续漏项 | 独立改动上述模块、C++、着色器，预期受影响的缓存键改变。还原后回到原摘要。验证前所有性能比较用独立目录 |
| 0.3 内核编译 | 将 `sourceWeightAxes` 键移到共享模块，解耦 HEIC 解码和导出。分进程检查移动库、GPU 库和精简 WASM | 三条检查独立通过。未带解码能力的包要原子拒绝不支持的文件，保留旧会话。不能靠带桌面后端一起构建来掩盖缺失依赖 |
| 0.4 桌面显示策略 | 只在 Electron 主进程读取可信显示器数据时处理浮点误差。启动和换屏使用同一个函数。预加载与客户端仍只接受合法整数 | 实机读数传成 120，填充和精修都派生 8.33 ms。额外覆盖未知、0、越界、非数值、热插拔和主副屏切换。异常数据不扩大预算 |
| 0.5 性能测量 | 给高刷新率单列 8.33、11.11、16.67 ms 附近的区间，保留历史统计的版本信息。沿 `recordNavigationInput → correlation → present → submit` 追踪缺失关联 | 分开记录接受输入数、关联数、提交数和无样本状态。不能凭相机数值相等把两次请求强行关联。零样本显示不可用。用同一合成轨迹复测开关两态 |

**临时验证过的两处主线改法**

现有构建在 Cargo 已成功后复制探测器时报 `ENOENT`。先单独构建 `cargo build --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p design-display-probe --bin design-display-probe` 可完成桌面组装。随后移走独立目标目录根部的探测器，在临时副本给 Cargo 参数补 `--bin`，脚本重新生成并装入了可执行文件。该复测复用了依赖缓存，后续还要做全新机器构建。已有 [#2259](https://github.com/luckyzifan/futureox-design-editor/pull/2259) 实现探测能力，本项处理的是构建时二进制选择。

同一副本在主进程 `selectDisplayFrequencyHz` 中做了下列小范围对照。当前工作区缺少这版显示桥和探测器，因此这里记录的是主线候选修改，尚未在工作区启用。

```js
const hz = display?.displayFrequency
if (!Number.isFinite(hz) || hz < MIN_DISPLAY_FREQUENCY_HZ || hz > MAX_DISPLAY_FREQUENCY_HZ) {
  return undefined
}
const nearest = Math.round(hz)
return Math.abs(hz - nearest) <= 0.001 ? nearest : undefined
```

0.001 Hz 是本次建议的误差界限。14 个边界输入和原有宿主测试通过，重新启动 Electron 后预加载桥实际读到 120。119.88、59.94 这类真实分数频率仍不在该误差带内，需要另定协议和兼容策略。临时副本同时含瓦片计数清理和打包修正，不能把帧耗时变化归给其中一项。此轮 1,024 节点缩放仍出现一次 25.9 ms 间隔，证明正确传值后还需测长帧。

### 在主线 `49c00ca36` 上复核

先比对了正在验收的 PR。#2868 修改空间变换、格式和蒙版；#2869 修改文件会话、页面菜单与图层列表；#2870 修改发布验证与清单；#2871 修改原生背压、电源策略和缩放收敛；#2872 补齐旧渲染修复及 CI；#2873 修改排版与字体回退。显示读数规范化、桌面 Cargo 目标选择、构建输入和 HUD 统计是本轮的独立切入点。仅对照它们的补丁，不把它们的代码或验收结果计入本轮。

在该主线运行 `buildInputs`、`selectDisplayFrequencyHz` 和独立包的 `cargo tree --locked --offline -e normal,build`，仍然查不到 `design-model` 和 `design-text` 的桌面指纹条目，`120.00000762939453` 仍返回 `undefined`。WASM 指纹已覆盖这两个 crate。报告里的 0 号 mip 复用、瓦片计数清理、共享未变节点和连续 mip 行访问均已在这个基线。

本轮显式选择 `design-display-probe` 二进制，把两个 crate 的源码和 manifest 加入桌面指纹，并在宿主统一规范化启动和后续显示器读数。基线构建在 Cargo 返回成功后复制探测器时报 `ENOENT`。修复后默认多角色二进制与 `--separate-binaries` 各在没有预置探测器时构建，通过清单预检；两份探测器均为 arm64，可正常执行并在 macOS 如实声明不支持 Windows 显示能力查询。默认构建重复执行时复用清单，独立构建确认各可执行文件分开。测试逐项修改 `design-model`、`design-text`、原生 C++ 与 WGSL 输入，桌面预检均拒绝已有清单；还原文件后清单恢复可用。真实构建也暴露了清单测试漏数探测器的问题，补齐后 `test:release-inventory` 28 项通过、1 项跳过。

用锁定依赖、同一份经指纹校验的 `desktop-dev` WASM、Electron 44.7.0，在接电的 macOS 26.3 / Apple M2 Pro 上对照。基线为未改源码，在单独补建探测器后启动。两边用独立配置、1280 × 800 内容区、DPR 2、1,024 MiB 宿主 GPU 预算、Apple 非回退 WebGPU，打开仓库的 `sibling-scene.fd`，适合画布后发 12 个滚轮缩放事件，并等待精确帧。

| 实窗及策略核对 | 基线 | 本轮 |
| --- | --- | --- |
| Electron 宿主读数 | 120.00000762939453 Hz | 120.00000762939453 Hz |
| 沙箱预加载桥 | 未上报 | 120 Hz |
| 用实际桥读数调用填充 / 精修策略 | 16 / 16 ms | 8.333 / 8.333 ms |
| 适合画布后的精确画布 RGBA（SHA-256 前 12 位） | `349cb21eaf14` | `349cb21eaf14` |
| 滚轮缩放后的精确画布 RGBA（SHA-256 前 12 位） | `150842810f33` | `150842810f33` |

本轮诊断默认关闭，开启和关闭时两张 1598 × 1524 精确回读的完整哈希、相机和尺寸均与基线一致。新的 `frameStatsVersion: 2` 帧窗口区分 rAF、软件队列提交及输入关联，旧字段仍作为兼容别名。实窗有一个窗口记录 12 次已接受导航输入、5 次提交，但 0 次输入关联，HUD 如实显示「输入→提交 P95 —」。`savedCamera()` 在编辑器中规范化时重建相机对象，现有对象身份关联无法跨这条边界；以后应传递明确的请求关联，不能用坐标相等补算延迟。本轮只跑了一块显示器，没有换屏实测，也没有测物理呈现、输入到 GPU 完成或松手到精确帧的长尾性能。

另启动了实际打出的未签名 arm64 开发 `.app`。第一次严格 GPU 就绪检查超时；默认预算重跑和固定 16 ms 对照均收到 120 Hz，两张精确帧的哈希均与上表相同。完整包校验确认了探测器和 WASM 的字节身份，包内 MCP 的 stdio/HTTP 子进程检查通过。该开发构建省略 source map，后续发布归属校验仍报 13 个 `runtime_artifact_unverified`；未签名、未公证，不作正式发布验收。

复跑实窗刷新率和精确帧检查（使用能上报接近 120 Hz 的显示器；其他整数刷新率可替换参数）：

```sh
node frontend/design-desktop/scripts/build.mjs --fast --if-stale
node frontend/design-desktop/test/check-display-refresh.mjs --expect-hz=120
```

独立 feature 组合也在此基线按第 5 节三条命令复跑，退出码均为 101。移动库和独立 GPU 库仍缺 `fig` 与 `heic_export`，精简 WASM 仍缺 `heic_export`。桌面两种二进制组合的成功不能覆盖这些失败；0.3 保留为独立内核修复。

### 独立内核构建（0.3，主线 `c3a6cee61`）

在 `97add5b05` 重新对照时，移动库另有一处编译错误：PNG 填充的准入额度引用了受 Sketch 文件交换功能限制的内核模块。改为直接读取格式库已有的宿主内存额度，计算规则不变；`sourceWeightAxes` 则由共享文字模型提供，格式适配与渲染快照读写同一个键。

HEIC 的已有无损 I_PCM 解码器现在能独立启用。原生 GPU 库只启用解码，默认内核的 `heic-export` 继续包含解码。移动默认和 `--minimal-core` 遇到内嵌 HEIC 会在文档或补丁准入时明确拒绝，保留原会话。拒绝范围包括节点填充与描边、共享样式、组件覆盖及动画画笔；已有格式范围、ICC 与像素计算沿用原实现。

四组独立编译通过。分进程复跑，避免桌面后端统一 Cargo features；精简构建的 5 项图片缓存和准入测试也通过：

```sh
cargo check --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib
cargo check --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib
cargo check --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown
cargo check --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --features pdf-interop
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --no-default-features --test suite_image -- image_cache::
```

macOS arm64 和 iOS 模拟器均用 C 调用方链接静态库并实际执行。模拟器库用 Xcode iOS SDK 26.5 构建，在 iOS 26.3 的 iPhone 17 模拟器运行。两边都核对了 ABI 布局、48 × 36 RGBA 的填充与背景像素，以及实际 HEIC 内嵌图被拒绝后旧图逐字节一致。未运行手机真机或 Android。

单独构建的 `design-render` 在 macOS 26.3 / Apple M2 Pro 上以 `--backend metal --compare-cpu` 渲染同一 PNG 样例，1,728 个像素与 CPU 参考逐字节一致。另链接该二进制所用的内核依赖，仅开启 `extra-raster-formats` 和 `heic-decode`：120 × 90 的 HEIC 与 TIFF 画笔 RGBA 一致，同时确认 HEIC 导出仍明确报告不可用。这是原生二进制验证，未覆盖 Electron。

用 `python3 design-studio/scripts/build-web.py --profile desktop-dev --minimal-core --output-dir .local/minimal-wasm` 生成精简 SIMD WASM（28,321,590 字节）。Node 24 实际加载 bindings 和 WASM，验证同一 PNG 文档能绘制、含 HEIC 的载入和补丁均被拒绝、拒绝前后 RGBA 逐字节一致。默认内核的 7 项 HEIC 测试通过，包括 I_PCM 的 RGBA、ICC 往返和 macOS ImageIO 的容器与 alpha 对照。

### P1 · 分别优化渲染和验证工具

1. **内核与画布维护者**把本次工作区的两处清理逐项迁移到已确认的主线版本。先跑 `paint::tests`、`suite_image`、瓦片调度测试。再用重复图、不同图、纯色、带透明度的混合页面、缩小图、Sketch 来源和内存拒绝做对照。逐帧比较可见结果和精确输出，不能以缓存命中代替像素验证。
2. **GPU 维护者**按第 3 节每次只选一个候选点。用不同图像规模、同一相机和颜色域量化编码、上传、提交及等待。先测 1、8、64 次引用与混合场景，再测持续 30 秒的交互。命中率低、总时延无改善或峰值内存升高时停止扩展。
3. **工具链维护者**把 `spatial_simd.cpp` 六目标、`linux_dmabuf.c` 两个 Linux 目标、`win_dxgi_shared.cpp` 两个 Windows GNU 目标纳入 Zig 检查。六目标检查 C ABI 的结构尺寸和字段偏移。清单缺项和必需工具缺失应单独失败。Windows 使用 MSVC 与实际 CRT 链接，Linux 记录最低 glibc，Apple 各依赖统一部署目标。每个平台至少完成打开、绘制、保存、重开。
4. **桌面与自动化维护者**把 Bun 用作日常快速检查，保留 Node 语法及 Electron、MCP 实际运行测试。先量冷启动、增量重建、类型检查和宿主打包的占比。已有 `Bun.build` 的路径不再做第二层同类打包。避免把构建提速写成渲染提速。

### P2 · 移动阅读器、第三语言和编辑闭环

| 交付阶段 | 依赖 | 交付与退出条件 |
| --- | --- | --- |
| 移动 SDK 样例 | 0.3、P1 的 ABI 检查 | 保留共享 Rust 内核，手机应用单独维护。iOS 真机与模拟器分别构建静态库组成 XCFramework，Android 用真实 NDK 和 JNI 链接 Kotlin 需要的共享库。各自从干净项目调用创建、载入、渲染、销毁，验证 16 KB 页兼容、错误码及重入限制 |
| 离线只读首版 | SDK 样例 | 复用文件准入，消除桥层重复解析，提供活动页选择。两页不同背景、图片和多语文字稿都可打开。缩放、平移、旋转屏幕、后台恢复和内存压力后不可发布过期帧。测冷开、峰值内存和每帧复制字节 |
| 触控与笔 | 阅读器 | 将手指相机与活动笔分开，预测点仅用于预览。取消、切页和换文档后原笔迹与预测不串到新会话。先测输入到提交，再在设备侧核查呈现，不能用触控采样率代替帧率 |
| 第三种界面语言 | 可与 SDK 样例并行 | 用支持列表生成偏好、IPC 校验和词典类型，首条流程覆盖打开、修改尺寸、导出和错误提示。先用日语作工程样例，另测 RTL、长文案、输入法、原生菜单和重启。用户选择和文档内容保持独立 |
| 移动文本和编辑 | 阅读器与触控通过 | Android 字体样本不能截断代理对或字符簇。核对字体来源、字形、混排与基线。之后接入共享编辑事务、撤销、原子保存和失败恢复。文件往返及跨端回放一致后再扩充工具 |

## 5. 验证和回退

- **建议验收标准**　同机同版本同输入，固定视口、DPR、供电、刷新率和后端。每个候选用独立进程按 ABBA 至少重复三组，冷启动单列。报告 P50、P95、最大间隔、超过 1.5 倍刷新周期和 50 ms 的次数，以及峰值内存。达到目标负载时，先要求预览相机变化频率跟上有效输入速率与屏幕刷新率中较低者的 95%。这是下一轮目标，本次短跑不代表通过。
- **质量底线**　交互实验由受信宿主显式启用，默认关闭，保留关闭状态对照。精准帧、PNG、读回、HDR 和软件参考分开核验。任一精确输出差异、范围扩大、取消后污染新帧或资源未释放，都阻止启用。撤回该项改动后重跑同一组样例。
- **记录边界**　常规运行关闭诊断。实验只保留有限数量的聚合值，禁止记录文档、节点标识、坐标、路径、载荷或原始错误。界面 rAF、预览变换、工作线程提交、最终精确帧、物理显示五项分开。缺测写明原因。

### 本轮验证清单

| 范围 | 命令或方法 | 结果 |
| --- | --- | --- |
| 工作区的技能和文档 | 三个技能分别运行 `skill-creator` 的 `quick_validate.py`，检查 Markdown 本地链接、计划目录及主线源码行号，运行 `node scripts/check-repo-contracts.mjs` | 三个技能有效，仓库检查 0 违规 |
| 脚本与协议 | `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`，客户端 `test:render-contracts`、`test:renderer-contracts`，MCP `test` | 分别 25、108、55、210 项通过 |
| 工作区帧调度 | Vitest 运行 `tile-scheduler`、`navigation-refinement`、`raster-queue-pacer`、`frame-measurements`，再运行客户端 `typecheck` | 48 项通过，类型检查通过 |
| 工作区原生内核 | `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --test suite_image`，使用默认功能 | 内核 1,108 项通过、9 项按原有设置忽略，图片集成测试 87 项通过 |
| 工作区宿主 | `build:host:bun` 和 `build:host` | 两者均通过，共用同一批 145 个模块 |
| 主线快照 | 以上 4 个帧调度测试文件另加 `frame-hud`、`power-source`、`power-policy`。宿主测试覆盖 `display-policy`、`tile-frame-budget`、`power-policy` | 客户端 66 项通过，宿主 24 项通过。临时对照带入瓦片清理和两项主线候选修改后，分别 68 项、24 项通过 |
| 主线原生加速 | `cargo test --locked --offline --release --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`，另运行 `node scripts/verify-native-accel-cross.mjs --require-zig --json` | 20 个宿主测试通过，跨编译脚本 54 项通过 |
| 主线 `49c00ca36` 独立编译 | 下列三条命令各自执行，未混入桌面后端 | **三条均失败**。移动库和 GPU 库缺 `fig` 与 `heic_export`，精简 WASM 缺 `heic_export`。见 `sketch_gradient.rs:158` 和 `paint.rs:305` |

```sh
cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib
cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib
cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --target wasm32-unknown-unknown --no-default-features
```

本轮使用本地已安装依赖和隔离的 Cargo 目标目录。桌面端用 `node frontend/design-desktop/scripts/build.mjs --fast --if-stale` 构建，Rust 依赖缓存与 WASM 缓存复用，宿主和客户端重新打包。未运行远端 CI、Windows / Linux 实机、手机 SDK 构建、手机真机或发布包验收。桌面实测未包含前述旧分支 Rust 图片改动。
