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

`hand-pan-25` 先用缩放控件取得 25% 的原生密度精确帧，再拖动到三个新位置。20,000 个叶图层的首次和后续两次松手到精确帧均须在 400 ms 内。JSON 报告包含每帧的 RGBA 哈希、输入耗时和用于核对负载的缓存计数。开启候选需用 `VITE_DESIGN_ADAPTIVE_PAN_TILES=1` 构建桌面版本，构建清单会记录该开关。

```bash
bun frontend/design-client/scripts/benchmark-nested-drag.mjs /absolute/checkout 20000 --variant=hand-pan-25 --thresholds=strict --json-out=/absolute/hand-pan-25.json
```

`multi-100` 的 3,000 图层用例另外单独检查首次松手到精确 WebGPU 帧，首次和后续都须在 150 ms 内。报告同时记录每次拖动的帧间隔、输入耗时、100 个节点统一位移和稳定帧哈希。用 `VITE_DESIGN_RIGID_SIBLING_SELECTION=1` 构建后与默认构建交错运行。

```bash
bun frontend/design-client/scripts/benchmark-nested-drag.mjs /absolute/checkout 3000 --variant=multi-100 --thresholds=strict --json-out=/absolute/multi-100.json
```
