# 拖拽帧预算门禁（基准阈值与变体）

本文说明 `frontend/design-client/scripts/benchmark-nested-drag.mjs` 的阈值门禁与基准变体：指标怎么测、阈值来自哪里、如何运行、如何判定。阈值表来自性能报告 §8 的建议值；没有实测依据的指标一律输出 `NOT_ASSERTED`，不会编造目标。

## 指标定义

| 指标 | 含义 |
| --- | --- |
| rAF 间隔 P50 / P95 / max | 拖拽手势期间页面内 `requestAnimationFrame` 时间戳的相邻差值（毫秒）。P50/P95 为合并样本上的线性插值次序统计量（R type 7）。 |
| >25ms 计数 | 合并样本中严格大于 25ms 的间隔数（停顿计数；等于 25ms 不计）。 |
| `releaseMs` | 每轮从指针松开（Node 侧时钟）到「精确帧」契约达成（原生密度 `detailReady` GPU 瓦片 revision 前进，`assertNativeZoomFrame` 校验）的耗时；门禁取非预热轮次的最差值。 |
| 像素哈希 | 松手精确帧上 `canvas.kernel-compositor` 的 SHA-256（要求画面中存在彩色目标像素）。 |
| `firstReleaseMs` | 适合视图后的第一次手势，单独报告松手到原生密度精确帧的耗时。20,000 图形的 `hand-pan` 独立检查 ≤400 ms，避免预热掩盖首次平移停顿。 |
| `displayHz` | Electron 宿主 `screen.getPrimaryDisplay().displayFrequency`；宿主未上报或非正有限数时视为未知，只断言 60Hz 档并打印提示。 |

每个变体跑 3 轮手势，每轮 24 步真实指针移动。第 1 轮单列，第 2–3 轮合并计算 rAF 统计与最差热态松手耗时。详见脚本内 `SAMPLING_METHOD` 常量（`frontend/design-client/scripts/drag-benchmark-gates.mjs`）。

## 阈值来源（§8 建议值与大画布首轮平移）

| 指标 | 目标 | 生效范围 |
| --- | --- | --- |
| rAF 间隔 P95（60Hz） | ≤ 16.7ms | `single` 变体、3000 节点、60Hz 档 |
| >25ms 间隔数 | = 0 | `single` 变体、3000 节点、60Hz 档（§8 该行标注 60Hz） |
| rAF 间隔 P95（120Hz） | ≤ 8.3ms | `single` 变体、3000 节点、仅当采集到的刷新率 ≥ 100Hz |
| `releaseMs` | 3000 节点 ≤ 150ms；20000 节点 ≤ 400ms | 全部变体 |
| `firstReleaseMs` | ≤ 400 ms | 仅 20000 图形 `hand-pan`，在同一松手预算内单独检验首次平移 |

不在表内的组合（例如 300 节点、非 `single` 变体的 rAF P95、120Hz 档的停顿计数）没有已发表的实测依据，阈值保持 `null`，输出 `NOT_ASSERTED`，不参与判定。每变体汇总结果为 `PASS`（存在已断言且全部通过）、`FAIL`（任一已断言项超阈值）或 `NOT_ASSERTED`（本轮没有任何可断言项）。

## 运行方式

```bash
bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> {300|3000|20000} \
  [--variant=…] [--thresholds=off|report|strict] [--display-hz=60|120] [--json-out=/abs/report.json] [--trace-json]
```

- 需要 `<checkout>` 下有与源码指纹一致的 `frontend/design-desktop/dist/build-manifest.json`。脚本通过 `buildInputs` 校验本次检出的桌面构建。
- `--thresholds`（默认 `report`）：`report` 只计算并打印 `PASS/FAIL/NOT_ASSERTED`，从不因阈值失败；`strict` 超阈值以退出码 1 结束；`strict` 下若本轮没有任何已断言的检查（全部 `NOT_ASSERTED`），以退出码 3 结束——零断言的 strict 运行不能当作门禁通过；`off` 完全不计算门禁。`report` 模式下 `NOT_ASSERTED` 仍只打印未断言数量，不算失败。
- `--display-hz=60|120` 显式选档：强制 120Hz 而宿主未上报或上报 < 100Hz 时，收敛到 60Hz 档并打印原因（fail closed）。
- `--json-out` 写入结构化 JSON（变体、节点数、`nodesTotal`、`displayHz`、`tierHz`、rAF P50/P95/max、>25ms 计数、逐轮与最差 `releaseMs`、像素哈希、采样说明、逐项门禁结果），不含本机路径。
- 无参数打印用法并以退出码 2 结束；`--variant=bogus`、未知参数、非法计数同样报错退出 2。纯函数（阈值表、分位数、预热丢弃、档位选择、判定、退出码、变体方案）由 `frontend/design-client/scripts/drag-benchmark-gates.test.mjs` 单测覆盖，无需桌面构建。

## 变体

默认 `single` 保持原行为（输出格式向后兼容，仅新增键）。其余变体共用同一合成文档生成器（10 画板 × 编组 × 彩色标记 + 填充形状，均为原创内容，可公开再分发）：

| 变体 | 文档与选择 | 交互 | 松手断言 |
| --- | --- | --- | --- |
| `multi-10` / `multi-100` / `multi-500` | 同 `single`；程序化选中首画板编组内 1 标记 + N−1 填充 | 3 轮 × 24 步拖动选区 | 选区整体位移、选择保持 |
| `flow-dragout` | 额外一个独立竖排 Auto Layout 画框（96×260，4 子项），先选中画框做「适合选择」，再程序化选中最后一个子项 | 3 轮把子项推出画框左缘并拖回 | 退出轮子项离开布局流（绝对定位或重新挂父），回拖轮回到布局流 |
| `alt-copy` | 同 `single` | 按住 Alt 进行 3 轮 Option 复制拖拽 | 每轮节点数恰好 +1、选中跟随副本、原件不动 |
| `cross-parent` | 节点密度同 `single`，标记直接属于画板 0。视口适合起点和目标画板 | 3 轮把标记拖到画板 1 中心再拖回 | 落点在画板 1 时挂入画板 1、拖回时回到画板 0 |
| `resize` | 同 `single`，视口适合标记所在画板 | 3 轮拖动右下缩放手柄（对角 [40, −40, 40] 屏幕像素） | 宽高随拖拽方向增减 |
| `hand-pan` | 同 `single`（大文件建议 20000 节点）；无选择、画布聚焦 | 按住空格 3 轮 × 24 步平移 | 相机视角变化；松手计时到精确帧 |

`hand-pan` 与 `resize` 的交互分别参照 `frontend/design-desktop/test/desktop-review/views.mjs` 与画布 `resize-2` 手柄的既有自动化写法。

## 已知实测记录（引用既有仓库记录，非本文脚本的 strict 通过记录）

- [CPU 叶子拖拽跟手（2026-12-04）](CPU_LEAF_DRAG_FOLLOW_20261204.zh-CN.md)：Linux 虚拟机、软件 CPU 呈现、117.sketch 单文本叶子，rAF 间隔 P50 16.7ms / P95 16.8ms、1 次 66.6ms 停顿。这不是 WebGPU/Electron 桌面路径，也早于本门禁脚本。
- [整视口原子精修等验证（2026-12-07）](FAST_ATOMIC_REFINEMENT_20261207.zh-CN.md)：macOS arm64（M2 Pro，Metal WebGPU）ABBA 实测，缩放/平移精修 `pSwaps = 1`、14/14 帧 SHA-256 逐比特一致。这是缩放精修路径的记录，不是本脚本变体的运行结果。

Mac arm64 上已用 Electron 44.7.0、Metal WebGPU 和 120 Hz 显示器复测九种变体。每种变体执行真实指针步骤，验证松手后的操作结果并记录精确帧哈希。

## 验证范围和复跑命令

本次实窗记录使用 `main` 的 `17bd6a4fb` 构建和 release SIMD128 WASM。操作结果与性能门禁分别显示。超过建议阈值的运行会在 `report` 模式下保留完整数据，`strict` 模式会将同一判定作为退出状态返回。

在有真实 GPU 的桌面机上运行以下命令。

```bash
node frontend/design-desktop/scripts/build.mjs --fast   # 若 dist 与源码指纹不一致
for variant in single multi-10 multi-100 flow-dragout alt-copy cross-parent resize hand-pan; do
  bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> 3000 \
    --variant=$variant --thresholds=report --json-out=/abs/path/drag-3000-$variant.json
done
bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> 20000 \
  --variant=multi-500 --thresholds=report --json-out=/abs/path/drag-20000-multi-500.json
bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> 20000 \
  --variant=hand-pan --thresholds=strict --json-out=/abs/path/drag-20000-hand-pan.json
```

先 `report` 收集数据核对阈值，再切换 `strict` 作为回归门禁；120Hz 采集需在 ≥100Hz 显示器上确认 `displayHz` 字段后运行 `single` 变体。

## 新视角、多选边界和可选加速构建

`hand-pan-forward` 连续向右移动三次，每次 64 CSS 像素。它和往返的 `hand-pan` 分开报告。在 20,000 个叶节点时，第一轮松手和后两轮最慢松手分别检查 400 ms 上限。每轮均检查相机发生变化、原生密度 WebGPU 精确帧到达且有可见内容，再记录合成器 RGBA 的 SHA-256。报告中的 `frameHashes` 保留全部三轮，原 `pixels` 字段仍为末帧。不要用帧回调间隔代替画面更新延迟。

`multi-16`、`multi-17` 在同一组的前 100 个对象上适合选择，然后只改变选择个数。若该组少于 100 个则按组内数量适合。多选驱动会验证每一个目标的位移方向和完整选择。为保证可比，两个构建应固定硬件、刷新率、DPR、窗口和测试数据，每个场景分别执行 A、B、B、A，记录超时与失败。

下列示例从仓库根目录运行。默认构建保留已有总览分块、精确帧和所有关停开关。加速组是显式实验。构建清单分别记录原生特性和启用的渲染实验，WASM 输入指纹包含特性。切回默认时应清除自行设置的实验环境变量并重新执行默认构建。

```sh
mkdir -p .local/render-check
node frontend/design-desktop/scripts/build.mjs --fast --if-stale
bun frontend/design-client/scripts/benchmark-nested-drag.mjs "$PWD" 20000 --variant=hand-pan-forward --thresholds=report --json-out="$PWD/.local/render-check/base.json"
node frontend/design-desktop/scripts/build.mjs --fast --if-stale --render-accel
bun frontend/design-client/scripts/benchmark-nested-drag.mjs "$PWD" 20000 --variant=hand-pan-forward --thresholds=report --json-out="$PWD/.local/render-check/candidate.json"
(cd tools/rendercheck && go run . ../../.local/render-check/base.json ../../.local/render-check/candidate.json)
```

### 逐项隔离实验

| 控制项 | 影响范围 | 退出条件 |
| --- | --- | --- |
| `VITE_DESIGN_ADAPTIVE_PAN_TILES` | 一次完整视口精修达到 150 ms 后，同设备同版本的低倍率整数设备像素平移优先复用世界瓦片 | 缩放、相位、设备、尺寸变化或滤镜、色彩管理内容沿用原有选择 |
| `VITE_DESIGN_RIGID_SIBLING_SELECTION` | 同父级、画序连续的 17–128 个简单叶节点共享一个移动区间，原画板裁剪保持固定 | 非共同平移、重排、混合依赖、缺失纹理、非原生画布继续走既有预览 |
| `VITE_DESIGN_SPATIAL_SOLID_BATCH` | 只在已有解析纯色绘制入口，最多向前查找四批，跳过互不影响的扩展边界 | 重叠、整面通道、分组笔刷和渐变保留顺序约束 |
| `VITE_DESIGN_SPARSE_TRANSFORM_UPLOAD` | 持久化变换缓冲区最多分八次写入，合并小间隙 | 密集写入合并为一次，部分写入失败后强制全镜像修复 |
| `VITE_DESIGN_PARALLEL_TILE_COMPILE`、`VITE_DESIGN_SPARSE_VERTEX_UPLOAD` | 复用已有的有界预编译和稀疏顶点上传 | 原有后端、寿命、取消和精度约束保持有效 |
| `--incremental-frame-plan` | 原生与 WASM 仅对拓扑相同、无图像和额外依赖的平铺叶节点复用场景计划 | 仍逐节点校验几何、画笔和传输身份。缓存计入宿主限制，作用域变化或超出预算时放弃复用 |
| `--fast-rgba8`、`--native-rgba8` | 前者使用 Rust 行编码。后者在原生 arm64 和 x86_64 使用 C NEON 或 SSE2，尾部及其他平台走 Rust。WASM 使用 Rust | 现有标量函数为逐字节对照，未启用时仍调用原函数 |

前六个 Vite 开关单独使用时只认字符串 `1`。桌面命令 `--render-accel` 组合这些实验、原生 SIMD 和增量场景计划，显式设置单项为 `0` 可将其关闭。组合只供对照测试。默认关闭全部新增实验。产品没有新增 JIT、Go 服务或跨进程协议。C++ 对照与手写 ARM64 汇编只用于离线实验，避免在产品里增加未证实的运行时路径。

### 可复现的局部检查

```sh
node --test frontend/design-client/scripts/drag-benchmark-gates.test.mjs
(cd tools/rendercheck && go test ./...)
tools/rendercheck/rows/run.sh
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib --features native-rgba8
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --features incremental-frame-plan,native-rgba8 gpu::packet::tests
```

Go 工具并行读取最多 64 对本地基准报告，单份上限 96 KiB。只输出编号、基线耗时除以候选耗时的比值和候选门禁结果。退出码 0 表示全部候选通过已断言项，1 表示至少一组未通过或未断言，2 表示输入错误、环境不匹配或任一轮像素不一致。仅比较相同变体和相同环境的报告。

行编码实验覆盖随机浮点位模式、不透明和混合 alpha，使用可复现合成数据。Apple Silicon 可另运行 `tools/rendercheck/rows/run.sh x86_64`，需要 Rosetta。微基准不代表完整渲染速度。正式发布还需对复杂滤镜、跨画板、撤销、设备丢失、导出和 HDR 做独立的像素及内存验证。

### 本机渲染器对照记录

macOS 26.3 / Apple M2 Pro / Electron 44.7.0 / DPR 2 / 主屏 120 Hz。在同一源码树分别重建默认和实验 Vite 渲染器，二者共用同一份预构建的原生进程和 WASM。使用隔离工作区、真实指针输入和 WebGPU 原生密度精确帧门禁。此轮用于检查渲染器改动，未替代完整加速版桌面的构建验证。采样起始的系统负载约 40–43，分别每组一次。

| 场景 | 构建 | 首次松手 | 第二次松手 | 第三次松手 | 像素及门禁 |
| --- | --- | ---: | ---: | ---: | --- |
| 3 千叶节点选 100 个 | 默认 | 448 ms | 549 ms | 329 ms | 三轮像素均与实验组一致，松手未达 150 ms |
| 3 千叶节点选 100 个 | 实验 | 896 ms | 798 ms | 417 ms | 三轮像素均与默认组一致，松手比默认组慢 |
| 2 万叶节点连续平移 | 默认重试 | 564 ms | 325 ms | 386 ms | 三个位置均与实验组逐字节一致，首次超过 400 ms |
| 2 万叶节点连续平移 | 实验 | 143 ms | 150 ms | 1,404 ms | 三个不同位置均取得精确帧，第三次超过 400 ms |

连续平移的首个默认组在等待首个图层行时超时，重试后取得完整对照。Go 工具确认百选与连续平移两组的所有对应画面哈希一致，并因候选未通过延迟门禁返回 1。组合实验没有通过交互性能门禁。默认行为保持不变，暂不推广这组开关。应在负载稳定时用独立开关复测，再判断多选准备开销及低倍率平移的收益。

独立硬件 WebGPU 探针将同一份 512 槽变换数组上传到设备。两端各改一个槽后，默认组上传 131,072 B，稀疏组上传 512 B。整个 GPU 缓冲区逐字一致。该探针同时报告 4 MiB 顶点缓冲的已有负向对照，修改两端时上传 8 B，双三角形画面哈希一致。探针不计编辑器交互时延。
