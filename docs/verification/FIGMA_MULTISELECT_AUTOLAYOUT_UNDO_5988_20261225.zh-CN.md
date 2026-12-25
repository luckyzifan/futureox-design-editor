# Figma 布局多选矢量 1/矢量 2、添加自动布局并撤销后画布空白回归（#5988，2026-12-25）

- **基础提交**：`origin/main`（`e770ce360`）
- **分支**：`fix/issues-5988`
- **平台**：macOS `darwin/arm64`，jsdom + Vitest 单测；**未**运行真实 Electron、Linux CPU 渲染、GPU 或像素对照。

## 问题与根因

Issue #5988 在构建 `59c464799` 上复现：Figma 布局、文档 `117`、9340% 缩放下先单选 `矢量 2`，再在图层树 Ctrl+点击同一 `组合 51` 内的 `矢量 1`。两者联合包围盒为 10×118 世界单位，在 9340% 下高 11021 CSS px，超过视口高度（约 1014 px）。当时 `canvas-camera.ts` 的 `revealInView` 对大于视口的选区按两轴联合包围盒重新居中，垂直轴把相机从 `矢量 2` 移到两层之间的空白区（约 54 世界单位 / 5043.6 CSS px），画布于是变成空白；随后「添加自动布局」与「撤销」都不会发布新的 `requestReveal`，相机留在空白区，所以图层树和检查器已恢复而蓝色 L 不再出现。

该根因与 #5807 相同，且 #5807 修复（`4602c260c`，逐轴判断：选区与视口相交的轴保持相机）已合入当前 `main`，晚于 #5988 报告的 `59c464799`。本分支未改动产品源码；新增回归把 #5988 的纵向超视口多选 + 自动布局 + 撤销完整链路固定下来，避免既有修复回退。

## 改动

- `frontend/design-client/src/figma-multiselect-autolayout-undo-5988.test.tsx`（新增）：用文档 `117` 的真实几何（画框 `117`、`组合 51` 与 `矢量 1/2/3`）和 9340% 缩放（1400×1014 画布上按 40px 边距缩放至 `矢量 2`）。经真实 `Layers` 行点击 `矢量 2` 后 Ctrl+点击 `矢量 1`，复用 `Canvas.tsx` 的 reveal 决策（消费 `requestReveal`、`revealInView`、不改变缩放），断言多选后、创建自动布局后、撤销后相机与缩放不变且 `矢量 2` 始终在画面内。同时断言「添加自动布局」创建名为「自动布局」的垂直画框（`组合 51` 子层、子层顺序 `矢量 1`、`矢量 2`、世界包围盒 `710,510,10×118`，对应画框内显示 X 1120 / Y 152）、撤销项为「创建自动布局」，以及撤销后画框移除、`组合 51` 子层顺序与三矢量变换恢复、选区恢复为两个矢量。

## 验证（实际命令与结果）

| 检查 | 结果 |
| --- | --- |
| 临时将 `canvas-camera.ts` 换回未含 #5807 修复的 `59c464799` 版本，运行新增回归 | **1 failed**：`afterMultiSelect.y` 为 `-52637.6`，期望 `-57681.2`（差 5043.6 px），复现相机落入两矢量间空白 |
| 恢复当前 `main` 的 `canvas-camera.ts` 后运行同一回归 | **1 passed** |
| 定向 Vitest（`--maxWorkers=1`）：`figma-multiselect-autolayout-undo-5988.test.tsx`、`figma-layer-multiselect-reveal-5807.test.tsx`、`canvas-camera.test.ts` | 3 文件 35 通过 0 失败 |
| `node scripts/check-repo-contracts.mjs` | PASSED（0 violations） |
| `node scripts/check-ratchets.mjs` | PASSED（15 ratchets held or fell；文件行数预算满足） |

## 未验证范围

- 真实 Linux CPU Electron 实窗、真实 117 文档导入后的像素呈现和帧时；jsdom 测试验证相机、图层树选择、自动布局文档结果与历史恢复，不渲染真实画布像素。
- 真实 Figma 桌面版在相同多选/自动布局/撤销下的相机与图层行为未逐一对照。
- 未运行全量测试、类型检查、GPU/WASM 渲染或 Rust 套件（本次无产品源码改动）。
