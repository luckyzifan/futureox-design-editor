# 画布与检查器交互回归修复（#5927）

2026-12-24。基线 `origin/main` `59c464799`，macOS arm64（Node/Bun jsdom + 开发态 WASM 内核）。本改动修复 #5927 的 6 项客户端交互回归与 `LayoutGuidePanel` 均匀网格默认值回归：

- `Inspector.tsx`：`useEditorPanelSlice` 订阅切片补入 `editingVertex`、`editingVertices`、`sketchPointSnap`、`snapPixels`，多选矢量顶点与点吸附不再冻结在旧闭包；未加入 `hover`/`message`/`view`，保持 `#4794` 隔离。
- `Canvas.tsx`：旋转热区单击在 Figma 模式不再穿透选中下层图层（命中任意图层时保持原选区，空白点击仍清除选区）；Sketch 保持穿透选择与 ⌘ 拖拽行为；恢复 `commandCropFrame` 对不可裁切实例的 `null` 语义，Sketch ⌘ 缩放实例回滚到完整 `before` 文档（含 `instance.overrides`）。
- `editable-network.ts`：矩形轮廓统一归一化为 Figma 顶右起点的顺时针顺序，Sketch 进入轮廓编辑时再切到左上起点，维持稳定顶点 ID 与边连接。
- `engine.ts`：预览发布补齐 `schemaVersion < 28` 的 `curveModes` 提升，Sketch 椭圆锚点拖拽提交时真正转为 `vector` 路径而不是验证失败回滚。
- `layer-order.ts`：恢复 `figmaFlow` 分支，Figma 自动布局按流顺序展示、Sketch 图层树按堆叠顺序展示，缓存按界面隔离。
- `command-search.ts`：填充/描边添加与禁用原因应用 16 层 UI 上限（不超过宿主资源预算）；`LayoutGuidePanel.tsx`：切换均匀网格保留/初始化 `sectionSize: 32`，均匀网格仍显示对齐下拉并禁用「拉伸」。

## 验证证据

在 worktree 未改动基线运行 6 个验收单测文件：`8 failed | 91 passed (99)`（与 issue 列出的失败一致）。修改后：

- `cd frontend/design-client && bun run test --maxWorkers=1 src/sketch-point-corners-3043.test.tsx src/sketch-rotation-hotspot-modifier-3005.test.tsx src/outline-edit-entry.test.tsx src/electron-resize-rotate-boundaries.test.tsx src/layer-tree.test.ts src/daily-tools-grids-darkmode-2640-2642.test.tsx src/editor-selectors.test.tsx`：`7 passed (7)`、`106 passed (106)`；其中 6 个验收文件 `99 passed (99)`，`editor-selectors.test.tsx` 的 `#4794` 隔离断言通过。
- 补充定向回归：`editable-network.test.ts`、`vector-editing-depth.test.ts`、`vector-editing-depth-ui.test.tsx`、`layer-tree-filter.test.ts`、`layer-drop.test.ts`、`sketch-delete-successor.test.ts`、`command-search.test.tsx`、`quick-actions-inspector-constraints-color-parity.test.tsx`、`sketch-shortcuts-5155.test.tsx`、`paint-row-clipboard.test.ts`、`resource-budget-enforcement.test.ts`、`issues-4387-canvas-clicks.test.tsx`、`figma-vector-edit-1906.test.tsx`、`vector-geometry.test.ts`、`native-shapes.test.ts`、`issues-5408-sketch-undo-chain.test.tsx`、`canvas-vector-authority.test.tsx`、`figma-vector-menu-2428.test.ts`、`open-issues-4962-4988.test.ts`、`open-issues-4989-5012.test.ts`、`figma-5444-rotation-fallback.test.tsx`、`rotation-realtime-chrome-2156.test.tsx`、`deferred-panel-release.test.tsx`、`figma-canvas-overlays-toasts-nudge-4719-4722.test.tsx`、`r10b-flip-check-guides-home-5060-5063.test.tsx`、`issues-4495.test.tsx`、`wave4b-5119-5120-5121.test.tsx` 通过；`selection-hierarchy.test.ts` 等除既有 Git LFS 指针夹具与快捷键基线失败外无新增失败。
- `cd frontend/design-client && bun x tsc --noEmit`：通过（无输出）。
- `node scripts/check-repo-contracts.mjs`：通过（0 violations）。
- `node scripts/check-ratchets.mjs`：通过（15 ratchets held，`Canvas.tsx` 7255 行、`engine.ts` 5298 行预算未增长）。

## 未验证范围

未运行完整 `frontend/design-client` 全量测试，未运行 Electron 实窗、真实 GPU/Metal、Linux/Windows，也未重新构建 WASM（未改动 Rust）。`electron-remaining-vector-tools-next.test.tsx` 的 3 个 Cut 失败在未改动基线上同样存在，`linux-ui-followups6-3483.test.tsx` 在导出格式列表的既有 AVIF 夹具差异处提前失败，均与本改动无关。
