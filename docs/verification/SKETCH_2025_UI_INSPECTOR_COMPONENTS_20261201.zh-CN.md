# Sketch 2025.1.3 工具栏、组件视图、图层类型筛选与独立样式分区复刻验收（2026-12-01）

对应 Issue `#1528`，基线为 `origin/main`（`180dcf176`）。本变更仅涉及 TypeScript/React 渲染端与 Electron 主进程菜单项配置，无 Rust 内核改动。

## 修改内容

1. **顶部工具栏与 `+` 置入菜单（`SketchWindowTools.tsx`、`frontend/design-desktop/src/main.mjs`、`preload.cjs`、`native-locale.mjs`）**
   - 移除 `SketchWindowTools.tsx` 中 `{!selected.length && ...}` 对核心插入组（`画框 / 图形 / 字符 / 形状 / 矢量`）的隐藏逻辑，选中图层时保留核心插入入口与上下文动作并存。
   - 从 Sketch `+` 置入菜单剔除 Figma 专属 `分区（Section）`，新增 `圆角矩形（Rounded Rectangle，快捷键 U，默认圆角 12）` 与 `三角形（Triangle，3 边形）` 插入动作（同时补齐 `形状` 下拉与 Electron `Insert` 菜单栏项及中英本地化）。

2. **左侧边栏：折叠页面、图层类型筛选栏与 `SketchComponentsView`（`PageList.tsx`、`Layers.tsx`、`SketchComponentsView.tsx`）**
   - 在 Sketch 模式下移除 `Layers.tsx` 内重复切往 Figma `AssetsPanel` 的第二套 `图层 | 组件` 标签栏；在 `PageList.tsx` 页面标题栏新增 Sketch 页面列表折叠/展开切换按钮。
   - 在 Sketch 图层底部过滤栏补齐 7 类图层类型筛选胶囊（`文字 / 形状 / 图像 / 编组 / 控件 / 原型 / 可导出`），支持多选组合、深入折叠编组匹配、与文本搜索叠加及一键清除。
   - 升级 `SketchComponentsView.tsx`：新增网格/列表视图切换，支持 `符号`（插入实例）、`文本样式`（应用到选中文本层或插入新文本）、`图层样式`（应用到选中图层或插入新图形）、`颜色变量`（新建色板变量并应用填充或插入色块）、`画框模板` 与 `图形模板`（克隆插入非模板画板/图形）。

3. **右侧检查器：消除空选双标签栏、4 大独立样式分区、Smart Layout 方向编辑与导出增强（`Inspector.tsx`、`SketchStyleSections.tsx`、`LayoutPanel.tsx`、`SketchSmartLayoutEditor.tsx`、`NodeExportPanel.tsx`、`export-metadata.ts`、`all-assets-plan.ts`）**
   - 移除 `Inspector.tsx` 空选时重复渲染的 `设计 | 属性` 标签栏，仅保留 `SketchPropertiesWorkspace` 顶部的 `设计 | 原型` 标签栏。
   - 新增 `SketchStyleSections.tsx`，在 Sketch 模式下将原单一 `效果` 下拉拆分为可折叠的 `阴影`、`内阴影`、`模糊`（支持高斯/动感/缩放/背景模糊及线性/径向渐进模糊，隐藏 Figma 专属 `噪声 / 纹理`）与 `色彩调整`（色相按 `-180°..180°` 角度制读写并换算弧度，提供饱和度/亮度/对比度滑块与 `重置` 按钮），同时对编组与控件实例暴露 `色调（Tints）` 分区。
   - 新增 `SketchSmartLayoutEditor.tsx` 并挂载于 `LayoutPanel.tsx`，支持在 Sketch 模式下对编组/控件设置与撤销 `无 / 从左到右 / 水平居中 / 从右到左 / 从上到下 / 垂直居中 / 从下到上` 方向（写入 `sketchContainers.nodeMetadata` 的 `sketchInferredGroupLayout` 与 `sketchSmartLayout`）。
   - 升级 `NodeExportPanel.tsx`：新增 `iOS / Android / Web` 导出预设、每行 `后缀 / 前缀`（`namingScheme`）切换、`创建切片` 按钮，以及画板 `导出中包含背景色`（`sketchOmitFrameFillInExport`）开关。

## 验证结果

| 检查项 | 状态 | 说明 |
| --- | --- | --- |
| `tsc --noEmit` | PASS | 0 错误 |
| `test:render-contracts` / `test:renderer-contracts` / `test:node-entries` | PASS | 渲染契约与 130 项节点模型/Schema 准入测试全部通过 |
| `sketch-menubar-1264.test.mjs` + `build:host` | PASS | Electron 主进程语法检查及 Sketch 2025.1.3 原生菜单栏 + preload 白名单 + 中英本地化通过 |
| `sketch-2025-ui-inspector-1528.test.tsx` | PASS | 5 项端到端测试（含 `.fd` 编解码、`.sketch` 往返与 `VectorEngine` PNG 导出画板背景剔除校验）全部通过 |
| 回归测试集（`sketch-2025-ui-parity-1264`、`blur-canvas-edit`、`app-operation-flows` 等 9 套） | PASS | 112 项回归测试全部通过 |

### 执行命令

```bash
(cd frontend/design-client && bun run typecheck && bun run test:render-contracts && bun run test:renderer-contracts && bun run test:node-entries)
(cd frontend/design-desktop && bun run build:host && node --test test/sketch-menubar-1264.test.mjs)
PYTHON=/Users/Apple/.gemini/antigravity/brain/5d932383-f3eb-479a-aff4-70c0a76d7c0b/scratch/font-venv/bin/python \
  node scripts/run-test.mjs -- bun --cwd frontend/design-client test \
  src/sketch-2025-ui-inspector-1528.test.tsx \
  src/sketch-2025-ui-parity-1264.test.tsx \
  src/blur-canvas-edit.test.tsx \
  src/app-operation-flows.test.tsx \
  src/sketch-smart-layout-readback.test.tsx \
  src/layer-export.test.ts \
  src/chrome-acceptance.test.tsx \
  src/sketch-insert-pencil.test.tsx \
  src/sketch-layer-find-shortcut.test.tsx \
  src/all-assets-run.test.ts
```

## 未运行项

- 真实 macOS Sketch.app 2025.1.3 窗口人工像素级对比、Electron 硬件 GPU 实窗截图、安装包打包签名与公证未在本自动化任务中执行（本任务验证边界为 React/jsdom 组件交互 + WASM `.fd`/`.sketch` 往返 + CPU 导出像素与 Electron 菜单宿主单测）。
