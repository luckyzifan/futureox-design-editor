# CPU 叶子拖拽跟手（2026-12-04）

本记录只证明这台 Linux 虚拟机上、软件 CPU 呈现路径里的一次真实指针拖拽。它不是官方桌面帧时间。

## 环境

- 基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`
- 无 `/dev/dri`。Chrome 无可用 WebGPU 适配器（`navigator.gpu.requestAdapter()` 为 null）
- 视口 1280×800，devicePixelRatio 1
- 内核是本机 release WASM（约 44.9 MiB，低于 64 MiB 装载上限）。debug WASM 约 96.8 MiB，被现有装载上限拒绝，因此没有用它跑编辑器
- 启动桥 `coreDesktop.renderPolicy.cpuOnly = true`，状态条走 CPU

## 夹具

| 文件 | 字节 | SHA-256 | 结果 |
| --- | --- | --- | --- |
| 上传的 `117.sketch` | 5,013,257 | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` | 已打开并拖拽 |
| `testing/fixtures/user-regression-20261109/test.sketch` | 239,179,555 | `f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60` | LFS 已取到真实 zip。同一 CPU 编辑器打开约 10 分钟，状态条仍未出现，没有做指针拖拽 |

## 117.sketch 上的拖拽

Figma 布局。图层搜索选中文字 `87,859`，指针在画布上按下并移动 24 步，再松开，然后点「撤销」。

| 阶段 | 观察 |
| --- | --- |
| 打开后状态条 | `CPU · 187 ms · 136 图层` |
| 按下前位置 | X 613.84，Y 165 |
| 拖拽中 | `data-leaf-follow="true"`。每次放置约 0–0.1 ms。主线程 rAF：52 帧，P50 16.7 ms，P95 16.8 ms，超过 25 ms 的间隔 1 次（66.6 ms）。状态条停在按下前的 `CPU · 187 ms`，没有按指针步重画整屏 |
| 松开后位置 | X 759，Y 261.02。精确帧状态条 `CPU · 207 ms · 136 图层` |
| 撤销 | 回到 X 613.84，Y 165，提示「撤销：移动图层」 |

拖拽中数字离开原来的卡片并跟着指针，旁边的 `560,230` 和「指标名称」留在原处。松手后的精确画面与检查器坐标一致。撤销后数字回到卡片上。

这是 CPU 呈现上的状态条时间和主线程帧间隔，不是官方 Figma Desktop、Sketch 2026.4.1、Electron、Metal 或硬件 WebGPU 的帧时间。那些运行时：**NOT_RUN**。

`test.sketch` 的指针拖拽：**NOT_RUN**。文件已在本机，编辑器没有画出可拖的 CPU 画面。
