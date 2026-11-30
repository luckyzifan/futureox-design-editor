# 2026-12-01 Figma 与 Sketch 2025.1.3 操作与快捷键对齐验证报告（Issue #1529）

本报告记录 [#1529](https://github.com/luckyzifan/futureox-design-editor/issues/1529)（`[操作与快捷键] Figma 缺少对齐分布/轮廓/分离实例/换填色/布尔/富文本快捷键且 Cmd+D 零偏移、双击实例与画板标题受阻；Sketch 缺少 ⌃G/⌘L/⇧⌘Y/双位透明度及单层蒙版与剪刀路径操作`）在 `frontend/design-client` 上的源码实现与本机 `macOS arm64` 实测证据。本轮变更纯属前端快捷键映射、命令分发与画布交互契约，无 Rust 内核改动；渲染门槛 G0–G5/G7–G9 为 `NOT_APPLICABLE`，证据诚实边界与增量交付遵循 G6/G10。

## 验收范围与诚实边界（G6 / G10）

- **本轮已实测（`PASSED`）**：
  - 真实 `Editor` + WASM 内核（`VectorEngine`、`geometry_json`、`.fd` `forma_encode_json` / `forma_decode_json` 编解码闭环）与挂载式 React/JSDOM（`<App />`、`<Canvas />`、`<CanvasTextEditor />`）联合验证。
  - Figma 模式全部新增快捷键、macOS Option 组合字符映射（`å`/`∂`/`∑`/`ß`/`˙`/`√`/`†`/`∫`/`ø`/`¨`/`Í`/`ˆ`/`´` 等）及文本输入框焦点保护。
  - Figma 模式 `Cmd+D` 普通图层默认 `(+10, +10)` 偏移与重复步进、组件实例双击钻取子层与直接进入 `Text` 覆写编辑、画板/分区标题 `<text data-frame-title>` 双击行内重命名（`Enter`/`blur` 单步可撤销提交、`Escape` 无痕取消）、文字与带描边容器的 `⌥⌘O` 轮廓化，以及 `rotate-180` / `rotate-90-left` / `rotate-90-right` 旋转命令。
  - Sketch 2025.1.3 模式 `⌃G` 画布网格开关、`A` 画板、`U` 圆角矩形（默认 `radii = [8, 8, 8, 8]`）、`W` 热区工具、`C` 组件视图切换、`⌘L` / `⌥⌘L` 堆栈布局添加与移除、`⇧⌘Y` 分离实例、`⇧⎋` 选择包含控件、`⌥⌘1/2` 侧栏折叠与 `⇧⌘1/2` 设计/原型标签切换，以及 `0`–`9` 双位不透明度输入（`0`→`100%`、`00`→`0%`、`25`→`25%`）。
  - Sketch 单图层 `⌃⌘M` 原位切换形状蒙版（`maskType = 'shape'`）与多图层蒙版组、新增 `ignore-underlying-mask`（打断蒙版链 `maskChain = 'break'`）、放开 `cut`（剪刀，含矢量编辑下 `X` 键触发）/ `offset-path` / `text-path`、支持闭合路径与开放路径双向切换（`Open Path`），以及放宽 `.sketch` 导入路径的 `Join` 条件（兼容 `sketchNormalizedCoordinates`、`nodeMetadata`、非相邻同级图层及非重合开放端点的直线桥接合并）。
- **未在本轮执行（`NOT_RUN`）**：
  - 打包后的 Electron macOS 桌面应用真实物理键盘 IME 与原生窗口菜单人工回放（JSDOM `KeyboardEvent`/`PointerEvent` 不冒充原生窗口级 GUI 验收）。

## 主机与分支基线

| 项 | 值 |
| --- | --- |
| 系统 | macOS（`arm64`） |
| 基线提交（`origin/main`） | `180dcf176` |
| 工作分支 | `fix/ops-and-shortcuts-figma-sketch-1529` |
| Rust 内核改动 | 无（零 Rust 改动） |

## 核心改动说明

### Part A — Figma 模式快捷键与画布操作
1. **对齐、分布、Tidy Up 与 macOS Option 字符解析（`shortcut-profiles.ts`、`editor-commands.ts`、`Canvas.tsx`）**：
   - 在 Figma 模式下绑定 `Alt+A`（左对齐）、`Alt+D`（右对齐）、`Alt+W`（顶对齐）、`Alt+S`（底对齐）、`Alt+H`（水平居中）、`Alt+V`（垂直居中）、`Ctrl+Alt+H`（水平间距均分）、`Ctrl+Alt+V`（垂直间距均分）、`Ctrl+Alt+T`（`tidy-selection` 整理排列）。
   - 补齐 macOS US 键盘 `optionOutputs`（含 Shift 态符号）与 `physicalCode` 兜底，同时保持 `shortcutTargetOwnsKeyboard` 焦点守卫，不拦截输入框字符输入。
2. **轮廓视图、分离实例、交换填色/描边、布尔运算与富文本快捷键（`shortcut-profiles.ts`、`editor-shortcuts.ts`、`TextEditor.tsx`）**：
   - Figma 模式下绑定 `Shift+O` 与 `Mod+Y` 切换 `toggle-outlines`（保留 Sketch macOS 下 `Mod+Y` = `create-component`），绑定 `Mod+Alt+B`（`⌥⌘B`）执行 `detach-instance`。
   - 在 Figma 与 Sketch 双模式开放 `Shift+X`（`swap-fills-and-strokes`），并在 Figma 模式绑定 `Alt+Shift+U/S/I/E` 四种布尔运算（保留 `Alt+Shift+A` 移除自动布局）。
   - 在 `TextEditor.tsx` 与画布文本图层选区双通道开放 `⌘B`（加粗）、`⌘I`（斜体）、`⌘U`（下划线）、`⇧⌘X`（删除线），非文本选区下不消费事件且不污染历史栈。
3. **Figma 画布操作修复（`commands/duplication-command.ts`、`figma-basic-ops.ts`、`selection-hierarchy.ts`、`Canvas.tsx`、`editor-commands.ts`、`canvas-menu-model.ts`）**：
   - 普通非顶层画板图层执行 `Cmd+D` 且无自定义拖拽重复位移时默认平移 `(+10, +10)`（自动布局流式子项仍沿用容器间距，顶层画板仍沿用右侧 `+40` 排列）。
   - 含子节点的组件实例在画布双击时可钻取选中内部子图层或直接进入内部 `Text` 覆写编辑，仅无子节点的空实例提示分离实例。
   - 双击画布 `<text data-frame-title>`（含指针捕获重定位后的配对双击与直接双击）弹出 `<input data-testid="canvas-frame-title-input">`，`Enter` / `blur` 提交单步可撤销重命名，`Escape` 取消。
   - Figma 模式 `outline-stroke`（`⌥⌘O`）支持非空 `text` 图层（复用字形转贝塞尔轮廓管线）与带可见描边的容器节点；新增 `rotate-180`、`rotate-90-left`、`rotate-90-right` 命令及右键菜单项。

### Part B — Sketch 2025.1.3 快捷键与蒙版/路径操作
1. **Sketch 2025.1.3 快捷键与双位不透明度（`shortcut-profiles.ts`、`editor-commands.ts`、`Canvas.tsx`、`App.tsx`）**：
   - 绑定 `Ctrl+G`（`⌃G`）切换画布网格 `toggle-grid`；`A` 激活画框工具；`U`（`set-tool-rounded-rectangle`）激活默认 `radii = [8, 8, 8, 8]` 的圆角矩形绘制模式；`W` 激活热区工具；`C` 切换 Sketch 组件视图。
   - 绑定 `Mod+L`（`⌘L`）添加堆栈布局、`Mod+Alt+L`（`⌥⌘L`）移除堆栈布局（保留 `Shift+S` / `Alt+Shift+S` 兼容别名）；绑定 `Mod+Shift+Y`（`⇧⌘Y`）分离实例、`Shift+Escape`（`⇧⎋`）选择包含的控件；绑定 `Mod+Alt+1/2` 切换左右侧栏、`Mod+Shift+1/2` 切换设计/原型检查器标签。
   - 移除 `Canvas.tsx` 中 Sketch 单数字硬编码不透明度分支，统一路由至 `applyOpacityDigit`，支持 `1`–`9` = `10%–90%`、`0` = `100%`、连续 `00` = `0%`、连续双位数字（如 `25` = `25%`）。
2. **Sketch 蒙版与路径操作（`editor-commands.ts`、`engine.ts`、`canvas-menu-model.ts`、`interface-layout.ts`、`tool-registry.ts`、`sketch-path-commands.ts`）**：
   - 单图层执行 `mask-selection`（`⌃⌘M`）原位切换 `node.mask` 并写入 `maskType = 'shape'`（`schemaVersion >= 4`），多图层创建蒙版组时同样将底层蒙版设为 `maskType = 'shape'`；新增 `ignore-underlying-mask` 切换 `maskChain = 'break'`。
   - 在 `sketchToolMenu` 放开 `cut`（剪刀，支持矢量编辑态下按 `X` 激活）、`offset-path`、`text-path`。
   - `sketch-path-commands.ts` 新增 `open-path` 并使 `close-path` 在单闭合环路径上切换为开放路径（右键菜单动态显示“开放路径 / Open Path”）；放宽 `planJoin` 与 `joinSelectionPaths`，允许带 `sketchNormalizedCoordinates` / `sketch*` 元数据 / `nodeMetadata` / `constraints`、中间隔有其他同级图层以及端点未重合的开放路径通过最近端点直线桥接完成单步可撤销合并。

## 验证命令与实测结果

```bash
cd frontend/design-client
bun run typecheck
bun run test:render-contracts
bun run test:renderer-contracts
bun run test:node-entries

PYTHON=/Users/Apple/.gemini/antigravity/brain/5d932383-f3eb-479a-aff4-70c0a76d7c0b/scratch/font-venv/bin/python \
  node ../../scripts/run-test.mjs -- npx vitest run \
  src/shortcut-profiles.test.ts \
  src/figma-chrome-shortcuts.test.tsx \
  src/sketch-2025-ui-parity-1264.test.tsx \
  src/canvas-utility-fresh.test.tsx \
  src/app-operation-flows.test.tsx \
  src/ops-and-shortcuts-1529.test.tsx \
  src/figma-text-shortcuts.test.ts \
  src/figma-editing-shortcuts.test.ts \
  src/figma-text-editor-shortcuts.test.tsx \
  src/canvas-context-menu.test.ts \
  src/native-duplication.test.ts \
  src/commands/duplication-command.test.ts \
  src/automation/duplicate-ndjson.test.ts \
  src/sketch-path-commands.test.ts \
  src/figma-basic-ops.test.ts \
  src/selection-hierarchy.test.ts \
  src/tool-registry.test.ts \
  src/editor-action-routes.test.ts
```

| 验证套件 | 结果 | 明细 |
| --- | --- | --- |
| `bun run typecheck` | `PASSED` | `tsc --noEmit` 零错误 |
| `bun run test:render-contracts` | `PASSED` | `65 / 65` 通过 |
| `bun run test:renderer-contracts` | `PASSED` | `55 / 55` 通过 |
| `bun run test:node-entries` | `PASSED` | `130 / 130` 通过 |
| `src/ops-and-shortcuts-1529.test.tsx`（新增专项回归） | `PASSED` | `8 / 8` 通过 |
| 既有快捷键与操作 Vitest 套件（17 个文件，含 `app-operation-flows.test.tsx` 68 项、`shortcut-profiles.test.ts` 70 项） | `PASSED` | `307 / 307` 通过（合计 `18` 个测试文件、`315 / 315` 全部通过） |
