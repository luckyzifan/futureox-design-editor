# Sketch 检查器样式区错位修复：Tint 不再泄漏进填充区、普通组隐藏填充区、多选检查器换用 Sketch 控件（#5838）

日期：2026-12-24 · 分支：`fix/sketch-inspector-5838-1224` · 基线：`origin/main @ 59c464799`

## 改了什么

issue #5838 报告两类 Sketch 2026.4.2 对齐缺陷，均在 jsdom 组件合同层修复（数据模型与序列化字节未改，`sketch-instance-tint` 占位仍按 #5150 的设计存于 `n.fills`）：

1. **容器色调（Tint）重复泄漏到填充区、普通组暴露填充区**
   - 新增 `frontend/design-client/src/sketch-tint-fills.ts`：`SKETCH_INSTANCE_TINT_ID`、`isSketchInstanceTintPaint`、`editableFillRows`（保留原始模型索引）、`isPlainSketchGroupTintHost`。
   - `Inspector.tsx`：填充列表改为遍历 `editableFillRows(n.fills)`（可见性/拖拽/删除仍按原始索引寻址，`sketch-instance-tint` 占位不再出现第二条可编辑填充行）；「无填充」空态按过滤后行数判断；Sketch 模式下普通 Group（`kind==='group'` 且无布尔运算/实例，与 `SketchStyleSections.plainGroupTintHost` 同口径）不再渲染填充区，其纯色填充由「色调」区独占管理。Figma 模式行为不变。
   - `style-stack.ts`：`styleSlots` 增加可选 `skip` 谓词；`MultiStylePanel` 对 fills 传入 `isSketchInstanceTintPaint`，多选填充卡不再为 Tint 占位生成槽位。
2. **Sketch 多选检查器换用 Sketch 控件**
   - `MultiStylePanel.tsx`：Sketch 模式不再渲染 `FigmaMultiSharedStylePicker`（填充/边框/效果标题栏的 4 个 Figma 四点样式按钮消失）；玻璃卡模糊字段标签 Sketch 语义用「模糊」（Figma 仍为「磨砂」）；generic glass 参数环在 Sketch 下只保留 `照明 %`（Sketch 专属字段由新组件渲染）。
   - 新增 `SketchMultiEffectFields.tsx`：
     - `SketchMultiColorAdjustFields`——颜色调整卡渲染色相 °/饱和度/亮度/对比度（共同值用带滑块的 `NumberField`，混合值用 `MixedNumberField`），写入保留 `colorControls.space` 并升级 schema 17，与单选 `SketchStyleSections.updateColorControl` 同口径；此前该卡是完全空白的 0 控件卡片。
     - `SketchMultiGlassFields`——扭曲、深度（Sketch 0..100 光学尺度，`glassDepthForDisplay/ForModel`，16 文档像素）、色差、材质（清透/染色/自定义）、染色颜色+不透明度；不再渲染 Figma 专属 `倒角宽度`/`光线扩散` 与原始 `Depth(1..1000)`。
   - 新增 `SketchMultiLayerStylePicker.tsx` 并挂载于 `MultiSelectionInspector`（三个样式面板之前）：Sketch 多选唯一的共享图层样式下拉框，应用/解除走 `applySketchLayerStyle`/`styleRefs.fills` + `sketchLayerStyleOverridden`/`sketchContainers` 元数据，与单选 `SketchLayerStyle` 的解除语义一致；文本/切片/实例不参与。
   - `GlassEffectPanel.tsx`：材质切换逻辑抽为导出的 `applyGlassMaterial`（单选面板与多选卡共用，行为不变）。
   - `property-interface-messages.ts`：`stylePropertyLabel` 英文 details 表补 6 个新后缀（色相/饱和度/亮度/对比度/扭曲/色差）——共享文件最小改动，其他调用点未用这些后缀。

## 测得的证据（命令与真实结果）

- 新增 `frontend/design-client/src/issues-5838.test.tsx`（7 用例）：改前在未改动 main 上 7/7 失败且失败原因即缺陷本身（填充区出现 `填充2`、2 个删除按钮、普通组有填充区、`shared-style-trigger-*` 泄漏、无图层样式菜单、颜色调整卡 0 个输入、无玻璃材质选择器）；改后 7/7 通过。
- `(cd frontend/design-client && bun x tsc --noEmit)`：通过（0 错误）。
- 定向回归（`--maxWorkers=2`，先在 main 拿基线再对比，失败集合完全一致、无新增）：
  - 与本 issue 直接相关：`issues-5150`、`sketch-glass-4803`、`glass-tint-optics-4791`、`sketch-glass-backdrop-2676`、`multiselect-inspector-selects` 全绿（27/27）。
  - 文件名含 `inspector`（33 个）、`tint`、`multi-style`、`MultiStylePanel`（引用它的 15 个）、`glass`、`color-adjust` 的现有测试共 50 个文件：改后 4+5+4=13 个失败，与 main 基线完全相同（`figma-inspector-blend-fill`×1、`fill-inspector-selects`×2、`inspector-misc-selects`×1、`sketch-inspector-pinning`×2、`stroke-inspector-selects`×3、`issues-2366-2610-2612-2728`×1、`linux-blend-mode-selects`×1、`workspace-ui`×2；其中三个 `*selects` 文件是 PR #5890 在同步的既有陈旧断言，`sketch-inspector-pinning`/`workspace-ui` 等失败也与本改动无关的既有失败）。
- 仓库级：`node scripts/check-repo-contracts.mjs` 通过（0 violations）；`node scripts/check-ratchets.mjs` 通过（15 ratchets held or fell——曾出现一次 `client-non-null-assertion` +1，系新组件内一处 `!`，已改为窄化后复跑通过）；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 45/45 通过。
- 客户端合同：`bun run test:render-contracts` 132/132、`bun run test:renderer-contracts` 56/56、`bun run test:node-entries` 273/273 通过。
- 行数预算：`Inspector.tsx` 2488（上限 3000）；`engine.ts`/`Canvas.tsx`/`App.tsx`/`import-fig.ts`/`sketch_export.rs` 零改动。

## 没有验证什么

- **未在真实 Electron 窗口验证**：本任务所有验证都在 jsdom 组件合同与 Node 合同层完成，未做 macOS 实窗 Electron 截图对照（issue 中的实窗截图来自报告者环境）。
- **未与桌面版 Sketch 2026.4.2 对照**：本机未安装 Sketch.app/`sketchtool`。「色调与填充严格分离、普通组无填充、多选提供共享图层样式菜单、玻璃材质/色调/0..100 光学深度」等 Sketch 语义均按 issue 描述与仓库内既有 Sketch 对齐代码（`SketchStyleSections`、`GlassEffectPanel` Sketch 分支、`sketch-layer-style.ts`）推断。
- 未改 Rust 内核/WASM，未跑 cargo；未测 Linux/Windows/GPU。
- 多选玻璃卡的「混合」状态输入（`MixedNumberField` 分支）未被新用例直接驱动（共同值分支已覆盖）；PR #5890 之外既有失败集合的根因未逐一排查（不属于本 issue）。
