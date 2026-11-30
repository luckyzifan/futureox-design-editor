# Figma UI3 工作区配色与顶底栏收口、检查器对等补齐与桌面原生菜单栏验证（2026-12-01）

对照 issue #1527。基线 `180dcf176`（`origin/main`）。本机为 macOS，通过 TypeScript `tsc --noEmit`、前端渲染/节点入口契约、Vitest（真实 WASM 内核 + JSDOM 挂载交互）及 `design-desktop` Node 测试集完成验证；未在本子代理内启动 Electron 真窗 GUI。

## 改了什么

1. **Figma UI3 中性浅色工作区、`#0d99ff` 主色、底部工具胶囊与组件集资源面板（`figma-editor-workspace.css`、`App.tsx`、`AssetsPanel.tsx`）**
   - `figma-editor-workspace.css`：在 `.editor-shell[data-ui-mode="figma"]` 作用域内将遗留暖白/青绿配色（`#fcfbf7` / `#216a5e` / `#233632`）收口为 Figma UI3 中性表面（面板 `#ffffff`、输入底 `#f5f5f5`、边框 `#e6e6e6`、正文 `#1e1e1e`、次级文本 `#666666`、强调色 `#0d99ff`），并将 Figma 模式画布右键菜单限定为深色 `#1e1e1e` 面板配 `#0d99ff` 高亮；`chrome-polish.css` 基础 `--workspace-accent: #3459d4` 与画布选框常量保持不变。
   - `App.tsx`：Figma 模式下移除主工具栏更多工具菜单中的禁用 `"已解码但尚未提供"` 占位分组；闲置状态下折叠底部非 UI3 全宽快捷键提示栏（保留状态无障碍钩子及画布提示激活时的回显），并接入桌面菜单 `toggle-ui`（显示/隐藏两侧面板 UI）。
   - `AssetsPanel.tsx`：按 `componentSet` 容器及共享 `SetName/...` 前缀聚合变体主组件，展示组件集折叠卡片、变体数量徽章（`N 个变体` / `N variants`）与迷你 SVG 几何缩略图预览。

2. **Figma UI3 右侧检查器对等能力（`Inspector.tsx`、`FigmaSharedStylePicker.tsx`、`ColorPickerPopover.tsx`、`MultiSelectionInspector.tsx`、`LayoutPanel.tsx`）**
   - **选区头部快速动作**：单选（`Inspector.tsx`）与多选（`MultiSelectionInspector.tsx`）头部在 Figma 模式下补齐紧凑图标动作——创建组件（`◇`）、设为蒙版（`◐`），以及多选时的布尔运算下拉菜单（`◫`：联集 / 减去顶层 / 交集 / 差集）。
   - **四点共享样式选择器（`∷`）**：新增 `FigmaSharedStylePicker.tsx` 与已绑定样式胶囊 `FigmaLinkedStyleBadge`，挂载于 Figma 模式检查器的 `排版`、`填充`、`描边` 与 `效果` 区块，支持检索并应用已有共享样式、基于当前图层属性创建并绑定新共享样式、以及一键解除共享样式引用。
   - **描边实时取色、行内 Hex 输入、变量绑定与斜接限制**：扩展 `PaintColorTarget` 支持 `solid-stroke`（`property-preview.ts`、`engine.ts`、`color-edit-session.ts`、`ColorInput.tsx`、`ColorPickerPopover.tsx`），使纯色描边行具备与填充一致的行内 Hex / 不透明度 `<DraftInput>`、无“取消/应用”按钮的实时色板拖拽预览、`strokes.${i}.paint.color` 颜色变量绑定及 `+` 新建本地颜色样式；当 `stroke.join === 'miter'` 时在描边明细中暴露 `miterLimit`（斜接限制）数值输入。
   - **多选混合模式汉化**：`MultiSelectionInspector.tsx` 复用 `blendModeLabel`（并在 `property-interface-messages.ts` 补齐 `plus-lighter` -> `线性减淡（添加）`），消除多选检查器混合模式下拉框英文裸露。
   - **自动布局双轴内边距折叠**：`LayoutPanel.tsx` 新增 `AutoLayoutPaddingFields`，在 Figma 模式下当左右与上下内边距对称（`left === right && top === bottom`）时默认展示紧凑双输入 `[水平内边距] [垂直内边距]`，并提供 `[独立内边距]` 切换按钮展开/收起四边独立输入。

3. **Electron 桌面原生菜单栏 Figma 模式补齐（`frontend/design-desktop/src/main.mjs`、`preload.cjs`、`native-locale.mjs`、`editor-commands.ts`、`desktop.ts`）**
   - 在 `interfaceMode === 'figma'` 下补齐完整 Figma 桌面原生菜单栏：`Object`（画框选区、编组/解组、创建组件、分离实例、设为蒙版、锁定/解锁、显示/隐藏、水平/垂直翻转、轮廓化描边、布尔运算子菜单）、`Text`（加粗、斜体、下划线、删除线、左/中/右对齐）、`Arrange`（置于顶层/上移一层/下移一层/置于底层、六向对齐、水平/垂直间距分布、整理排列）、`Vector`（拼合矢量、连接/闭合路径、轮廓化描边）及扩展后的 `View`（像素网格、布局网格、标尺、轮廓模式、显示/隐藏界面、缩放至 100%/适应画布/适应选区、上一页/下一页）。
   - 同步更新 `preload.cjs` 桌面命令白名单、`native-locale.mjs` 中英文菜单词条及前端 `dispatchEditorCommand` 命令分发，保持 Sketch 原生菜单集（`sketch-menubar-1264`）与非 macOS 宿主测试完全兼容。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| TypeScript 类型检查（`tsc --noEmit`） | PASS | 0 类型错误 |
| 前端渲染与节点入口契约（`test:render-contracts` / `test:renderer-contracts` / `test:node-entries`） | PASS | 全部契约集（含 130 项节点入口契约）0 失败 |
| 前端 Vitest UI3 对等与回归集 | PASS | 23 个测试文件共 247 项全部通过（含新增 `figma-ui3-parity-1527.test.tsx` 8 项及 `app-operation-flows.test.tsx` 68 项） |
| 桌面宿主语法检查与原生菜单契约（`design-desktop`） | PASS | `build:host` 通过；`sketch-menubar-1264`、`figma-menubar-1527`、`preload`、`main` 共 102 项全部通过 |
| Electron 真窗 GUI 交互录屏 | NOT_RUN | 子代理环境未拉起桌面 Electron 真窗，菜单与 UI 行为由宿主单测与 JSDOM 挂载测试覆盖 |

## 实测命令与结果

```bash
# 1. 前端类型检查与契约测试
cd frontend/design-client
bun run typecheck
bun run test:render-contracts
bun run test:renderer-contracts
bun run test:node-entries

# 2. 前端 Vitest UI3 专项与回归测试（含真实 WASM 内核）
cd ../..
PYTHON=/path/to/font-venv/bin/python node scripts/run-test.mjs -- sh -c \
  'cd frontend/design-client && bunx vitest run --maxWorkers=2 \
    src/figma-ui3-parity-1527.test.tsx \
    src/figma-chrome-shortcuts.test.tsx \
    src/figma-canvas-chrome-parity.test.ts \
    src/figma-canvas-chrome-parity.test.tsx \
    src/figma-inspector-blend-fill.test.tsx \
    src/figma-view-tools.test.tsx \
    src/figma-selection-chrome.test.ts \
    src/multiselection-cpu-runtime.test.tsx \
    src/inspector-label-accessibility.test.tsx \
    src/inspector-navigation-cpu.test.tsx \
    src/center-dashes-inspector.test.tsx \
    src/ColorPickerPopover.mounted.test.tsx \
    src/ColorPickerPopover.native-text.test.tsx \
    src/color-controls.test.tsx \
    src/color-edit-session.test.ts \
    src/color-preview-boundaries.test.ts \
    src/variable-inspector.mounted.test.tsx \
    src/layout-command-ui.test.tsx \
    src/property-units.test.tsx \
    src/property-locale-batch3.test.tsx \
    src/residual-locale-205.test.tsx \
    src/chrome-surface.test.ts \
    src/app-operation-flows.test.tsx'

# 3. Electron 桌面宿主构建检查与原生菜单测试
cd frontend/design-desktop
bun run build:host
node --test \
  test/sketch-menubar-1264.test.mjs \
  test/figma-menubar-1527.test.mjs \
  test/preload.test.mjs \
  test/main.test.mjs
```

## 未跑

Electron 桌面真窗手点录屏、macOS 系统级菜单栏视觉截图及硬件 WebGPU 回读。
