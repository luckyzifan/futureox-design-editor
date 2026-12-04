# Sketch 跨容器选择、共享样式圆角和自动链接顺序

[PR #1734](https://github.com/luckyzifan/futureox-design-editor/pull/1734) · [完整度跟踪 #1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [组件库与渲染验证](SKETCH_LIBRARY_RENDER_20261204.zh-CN.md)

原生参考为 Sketch 2026.4.1（238420），使用独立的合成测试稿。项目测试使用同一版 Electron 构建及隔离工作区。

## 跨容器选择

在包含 Art、Stack、Nest 的样本中，选中 Chip 和 Spot。原生实窗按 Tab 得到 Panel 和 Accent。⌘A 扩展为 Panel、Chip、Spot、Accent。再按 Tab 选 Chip 和 Accent。Esc 选 Art 和 Nest。此时 ⌘A 选中三个顶层图层，因为选区包含 Art。⌃Esc 清空选区。

同时选择 Strip 和 Spot 时，⌘A 选中 Strip、Accent 与 Spot。Nest 是选中图层的祖先，因此不进入选区。Tab 只选 Accent。用相同测试脚本复现基线的第一处差异，基线在两个嵌套容器里的 ⌘A 会选中整个页面的顶层。新构建走真实层级列表和键盘分发，比较图层名集合，并单独核对切换 Figma 后页面级的选择仍然有效。

## 共享样式圆角

同一个矩形分别应用开关关闭与开启的样式。关闭时保留图层原先的斜角和半径。开启时跟随共享角型、四个半径和光滑度。编辑、复制、置入、应用、撤销和重做时核对样式定义和引用图层。原生重开比较 `skipCorners`、`corners`、引用 ID 及名称。安装库的回归还验证了未知原生字段在刷新后的归档内容。

共享圆角通过 Futureox 的检查器编辑。适用范围为矩形和画框，每份样式包含一个角型。关闭时保留参数。未知字段保留为原生数据，保持其只读状态。

## 原型画框顺序

桌面设置选择从左到右或从右到左。画布和连线面板按当前偏好计算下一帧。已经打开的独立预览接收新的方向。编辑器内的大文档预览采用同一个方向。显式链接的目标继续由文档指定。来回切换布局、撤销和文件重开后，原生归档仍使用 `automatic`，方向保存在本机设置。

Sketch 原生脚本在既有从左到右偏好下对照九个布局。工程里的从右至左行为依据官方顺序说明及镜像布局回放验证。未变更桌面 Sketch 的用户偏好。

## 验收

- 16 组 Electron 工作流通过，包括四组新增和十二组相关回归。两条新增原型回放分别检查小文档独立窗口和 64 张位图超限时的编辑器内预览。
- 前端 191 个文件、1,608 项通过。客户端 Node 入口 131 项、覆盖层 8 项、渲染合约 65 和 55 项、桌面 Node 142 项均通过。
- Sketch 51 组内核集成、374 项通过。硬件 Metal 6 项、共享圆角原始字段测试 1 项、互操作 72 项、桌面后端 150 项通过。互操作和桌面后端分别有 1 项、14 项默认忽略。
- 仓库中的 74 个原稿直接导入，75 个导出文件由 Sketch 首次重开，21 张画框逐像素相同。
- 原型新增测试先后修正窗口关闭时的抬键竞态和撤销后编辑浮层消失的断言。最终通过时，撤销与重做还分别核对了两个实际下载文件。既有覆盖层回放第一次等待启动按钮超时，在同一构建上重跑完整通过。

| 构建物 | 标识 |
| --- | --- |
| 基线 | `fe0f327903caeae7a2349ec16044242436a3ac57` |
| 候选 | `855e33102ec69f2eac333c0d11640a92756ef2bc` |
| 桌面构建清单 SHA-256 | `accb034f7ae14ae01c4355d6d70751e83d0d5deeda965ca120ef88012f1c682f` |
| WASM SHA-256 | `fd39ab239d200aaae3bc2c65cc86dad63dc3101dac116af9f71e64cbb65c86e1` |
| 原型入口 SHA-256 | `7344a508fcb7e6f38bfc874e176ee4ffa541a89347fe3720d98977c1829a9abd` |
| 本地后端 SHA-256 | `661e2eb2fc50462453b7f18ceb235d70e234702ff2f456be2ef602e7a38cda90` |

## 复现

先按[前一轮指南](SKETCH_LIBRARY_RENDER_20261204.zh-CN.md)构建 desktop-dev，并设置 `SKETCHTOOL`。

```sh
set -e
for test in sketch-cross-container-selection ghent-style-corners sketch-prototype-order
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-$test.mjs"
done
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-large-preview.mjs --rtl
```

参考 [选择图层](https://www.sketch.com/docs/designing/layer-basics/selecting-layers/)、[图层样式](https://www.sketch.com/docs/components-and-styles/text-and-layer-styles/layer-styles/)、[图层设置](https://www.sketch.com/docs/interface-and-settings/mac-app-settings/layers/)和[原型链接](https://www.sketch.com/docs/prototyping/adding-links/)。
