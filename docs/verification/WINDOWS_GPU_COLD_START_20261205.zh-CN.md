# Windows Electron 画布 GPU 冷启动与首帧回退（2026-12-05）

本记录只证明一台 Windows 11 机器、开发构建、冷着色器缓存路径上的几次运行：画布为什么到不了 GPU 呈现，以及宿主启动预算把首个精确 CPU 帧提前了多少。它不是 GPU 呈现的帧时间，**没有达到**“流畅度提升 4 倍”，也不代表 macOS、Linux 或打包安装包。

## 环境

- Windows 11（内核 10.0.22621）x64，远程桌面会话（装有虚拟显示驱动）
- 12th Gen Intel Core i9-12900H，20 逻辑核，64 GiB 内存
- 适配器：Intel Iris Xe Graphics（驱动 31.0.101.4502，Chromium 默认选择）；NVIDIA GeForce RTX 3070 Ti Laptop GPU（驱动 32.0.15.6607，只在宿主传入 `--force_high_performance_gpu` 时使用）
- Electron 44.7.0，Chromium 152.0.7977.130，Dawn D3D12 后端，DXC 1.9.2607.0；宿主 Node v24.23.0，Bun 1.4.5
- 首帧实测的测试窗口由 `check-sketch-performance.ts` 创建，`requestedPixelRatio` 1.5，CPU 请求视口 1340×1217，沙箱与上下文隔离开启
- 本机 `core.autocrlf=true`，工作区文本文件为 CRLF

## 源码、构建与夹具

| 项 | 基线 | 候选 |
| --- | --- | --- |
| 源码 | `659f01b`（`origin/main`）；首帧的基线运行在它的前一提交 `8907b19` 上 | 基线 + 本分支唯一提交 |
| 构建 | `node scripts/build.mjs --fast` | 同左 |
| 启动前校验 | `assertCurrentDesktopBuild` 通过 | 同左 |

- `8907b19` 到 `659f01b` 之间没有改动预览计时或回退路径，所以首帧基线沿用 `8907b19` 的那次运行。
- Rust 侧为 `desktop-dev` profile，WASM 为本机 release 构建。
- 夹具 `testing/fixtures/user-regression-20261109/117.sketch`：5,013,257 字节，SHA-256 `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`。
- 每次首帧实测使用全新的测试用户目录，Dawn 管线磁盘缓存为冷。
- 回归对比的基线用 `git archive 659f01b` 导出到仓库外的临时目录，复用同一份 `node_modules`、夹具和未跟踪的 WASM 产物；该目录没有 `dist`，依赖已构建 agent 二进制的测试在那里被跳过。

## 冷编译测量

方法：仓库的 `gpu-benchmark.html` 由 Vite 开发服务器提供，它创建真实渲染器的管线。Electron 使用全新的用户目录启动，在画布 worker 的脚本开始前给 `GPUDevice.prototype.createRenderPipelineAsync` 计时，按超时结束运行。每块适配器一次约 590 s 的运行，结果一致，另有一次较短的 Intel 运行。

| 程序（片元入口与常量 → 目标格式） | Intel Iris Xe | NVIDIA RTX 3070 Ti |
| --- | --- | --- |
| `fragment {"COMPOSITOR_MODE":12}` → `rgba32float` | 95.0 s（另两次 74.1 s、102.1 s） | 154.7 s |
| `analyticSolidFragment` → `rgba32float` | 13.5 s | 15.5 s |
| `exactNormal` → `rgba32float` | 5.5 s | 6.6 s |
| `exactSolidPaintOver` → `rgba32float` | 4.3 s | 5.5 s |
| `exactImageResolveStep` → `rgba32float` | 4.0 s | 4.7 s |
| `areaFragment` → `rgba32float` | 1.95 s | 1.94 s |
| `exactPresent` → `bgra8unorm` | 1.77 s | 1.88 s |
| `exactPresent` → `rgba32float` | 68 ms | 68 ms |
| `fragment {"COMPOSITOR_MODE":12}` → `rgba8unorm` | 67 ms | 67 ms |

两块适配器上都是 28 条开始、24 条结束。以下 4 条在窗口内没有结束：Intel 从 t+100 s 起等了 489.8 s，NVIDIA 从 t+160 s 起等了 430.1 s。

- `exactShadowOver` → `rgba32float`
- `fragment {"COMPOSITOR_MODE":20}` → `rgba8unorm`
- `fragment {"COMPOSITOR_MODE":17}` → `r32float`
- `fragment {"COMPOSITOR_MODE":20}` → `r32float`

其他观察：

- 同一用户目录再次启动（Dawn 磁盘缓存已热）：`COMPOSITOR_MODE=12` → `rgba32float` 为 3 ms，`exactNormal` 为 9 ms，其余已完成的程序 3–9 ms；`analyticSolidFragment` 仍为 5.7 s。那 4 条未完成的程序在该次 45 s 的运行里同样没有结束。
- 两个设备并行创建同一程序互不去重：98.6 s 与 98.7 s。
- 卡住阶段对 GPU 进程采样一次：只有一个线程满载，工作集 12.3 GB，已缓存的最大 DXIL 为 660 KB。

## 宿主启动开关

- 画布调用 `requestAdapter({ powerPreference: 'high-performance' })` 时 Chromium 打印警告：Windows 上忽略该选项（crbug 369219127）。默认适配器是 Intel。
- `--force_high_performance_gpu` 让画布设备落到 NVIDIA。自制合成计算微基准里独显快 1.4–1.7×，这不是画布帧时间；上表里它的冷编译更慢。因此 `CORE_GPU_PREFERENCE` 默认保持 `auto`。
- `--disable-dawn-features=use_dxc`（尝试改用 FXC）：约 2 分钟后 `GPU process exited unexpectedly: exit_code=2`，随后 `Failed to create WebGPU Context Provider`。不可行，未采用。

## 首帧实测

命令（`frontend/design-client` 下）：`bun scripts/check-sketch-performance.ts --electron --fixture=<117.sketch 的绝对路径> --output=<新目录>`。

| 运行 | GPU 预览请求 → 构建宣告 | GPU 预览请求 → CPU 请求 | GPU 预览请求 → CPU 首帧结果 | 状态条回退原因 |
| --- | --- | --- | --- | --- |
| 基线 `8907b19`（1 次） | 无宣告 | 30 005 ms | 30 943 ms | 画布预览超时，请重试或切换渲染后端 |
| 候选，默认预算（2 次） | 79 ms | 8 085 ms | 9 018 ms | GPU 画布程序准备超时，请重试 |
| 候选，默认预算 | 76 ms | 8 083 ms | 8 994 ms | 同上 |
| 候选，`CORE_GPU_COLD_START_FALLBACK_MS=off`（1 次） | 77 ms | 30 006 ms | 30 929 ms | 画布预览超时，请重试或切换渲染后端 |

- 数据取自各次 `results.json` 的 `diagnostics.probe.trace`。四次的 CPU 渲染耗时为 674–702 ms，状态条都是 `CPU · … ms · 162 图层`。
- 变基到 `659f01b` 之前的候选构建上另测过 3 次，结果一致：默认预算 9 035 ms、8 993 ms，`off` 30 922 ms。
- 同一路径上首个画面提前 3.4×（30.94 s → 9.01 s）。`off` 恢复基线行为，是阴性对照。
- **该检查本身七次都以 `status: failed` 结束**：它的 `settle()` 要求导入后 `presentation-backend=gpu` 且 `presentation-ready=true`，而本机基线与候选都在导入阶段回退到 CPU。上表比较的是同一检查里记录的时间，不是检查通过。

## 单元测试与回归

候选是变基到 `659f01b` 之后的分支工作区，基线是同一台机器上 `659f01b` 的导出目录。

| 命令 | 候选 | 基线 |
| --- | --- | --- |
| `node scripts/check-repo-contracts.mjs` | 通过，0 违规 | 未运行 |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 22 通过 | 未运行 |
| `test:render-contracts` | 70 通过 | 未运行 |
| `test:render-diagnostics` | 20 通过 | 未运行 |
| `test:renderer-contracts` | 55 通过 | 未运行 |
| `tsc --noEmit`（design-client） | 通过 | 未运行 |
| design-client `test`（Vitest） | 9497 通过，65 失败，43 跳过（9612） | 9485 通过，64 失败，45 跳过（9601） |
| design-client `test:node-entries` | 120 通过，11 失败 | 120 通过，11 失败 |
| design-desktop `test` | 622 通过，35 失败，16 跳过（673） | 613 通过，35 失败，16 跳过（664） |
| design-mcp `test` | 190 通过，1 失败 | 190 通过，1 失败 |

- `test:node-entries`、design-desktop、design-mcp 的失败集合与基线**逐项相同**。design-desktop 多出的 9 个测试是本次新增的宿主策略与预加载测试，全部通过。
- Vitest 共同失败 64 项，其中 8 项是 `tile-admission.test.ts` 在 `659f01b` 上新出现的 `editHistoryFrame is not defined`，基线自身就失败。候选独有的 1 项是 `design-ai/agent-page`：该文件用 `test.skipIf(!bin)` 门控，基线导出没有 `dist` 所以未运行；它在 Windows 上因 `URL.pathname` 的前导斜杠找不到 `.fig` 夹具。该文件与 `origin/main` 相同。
- 这次最终运行里，两边的 30 s 超时失败各 2 项且相同，候选没有多出超时项。变基之前的一轮满负载运行里，两个启动真实浏览器的布局测试 30 s 超时，在候选上单独重跑 2 次都通过（每次约 2 s）。
- `test:node-entries` 的 11 项既有失败里，10 项来自 `import-ownership.test.mjs` 的源码提取，1 项是 `render-failure-origin.test.mjs` 的字典哈希：它对工作区文件求哈希，CRLF 检出的哈希与字典记录的 LF 哈希不同。本次给失败码表新增了 code 146，并同步登记 `docs/RENDER_FAILURE_DICTIONARY_V2.json`；按测试逻辑对 LF 归一化后的源码复核，119 条字面量与 119 条登记一一对应，哈希一致，提交内的 blob 哈希也等于字典记录。基线导出在同一断言上同样失败。

## `profile-canvas.mjs`

`node scripts/profile-canvas.mjs <profile-win.fd 的绝对路径> <新目录>`，候选工作区，运行 3 次：

- 仓库里没有 `.fd` 夹具。第一次误传 `.sketch`，脚本按设计拒绝。
- 第二、三次用 `figmaFixture('rotated-curve')` 生成的文档。脚本越过了原先写死的 macOS Electron 路径、Vite 的动态导入和 Electron 启动，完成导入并核对文档名。
- 三次都没有跑完。第三次停在第 95 行一个与平台无关的既有断言：脚本期待保存状态为「已保存到本机」，而桌面会话在有本机库时显示「已自动保存到工作副本」。本次没有修改该断言，也没有运行到末尾的保存快捷键。

## 没有证明的内容

- Windows 上 GPU 呈现的画面：**NOT_RUN**。首帧需要的 4 条程序在 430–490 s 内没有编完，热缓存里也没有它们。
- 拖动、缩放的帧时间与“流畅度提升 4 倍”：**NOT_RUN**，未达到。本次改动不改变任何稳态渲染路径。
- 让 GPU 在本机完成首次编译：**未解决**。启动预算只缩短回退前的等待，需要在着色器或管线分组上另行处理。
- macOS / Metal、Linux、打包安装包：**NOT_RUN**。
- Biome lint：**NOT_RUN**，本检出没有安装 `biome`。
- 以上单元测试的失败是本机 Windows 的既有状态，不是本次引入，也没有在本次修复。
