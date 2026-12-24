# Sketch 制作网格拖拽预览丢弃与堆栈文本换行缺陷修复 #5840

日期：2026-12-24
基线：`origin/main` @ `59c464799624a04f50a2907ec23a6a6cbfdb1644`（隔离 worktree `fix_sketch-make-grid-5840-1224`）
环境：macOS 15.5 arm64（darwin 24.5.0）· Node v26.8.2 · Bun 1.5.0 · CPU WASM（`test-setup.ts` 打包内核）
参照版本：issue 描述中的桌面版 Sketch 2026.4.2（238559）。**本机未安装 Sketch.app / sketchtool，无法做原生对照**；Sketch 语义按 issue 正文、Wave 23B 实窗截图描述与仓库内 #5431 先例推断。

## 修复的缺陷

1. **`排列 > 制作网格` 画布拖拽预览在确认时被丢弃**
   - 根因：画布角柄/行列手柄拖动经 `VectorEditOverlay.tsx` 的 `MakeGridCanvasPreview` 调 `adjustMakeGridPreview` 更新预览通道，但 `SketchMakeGridDialog.tsx` 从未订阅 `subscribeMakeGridPreview`/`getMakeGridPreview`，本地 `fields`（行/列/间距）与「生成网格」提交的 options 始终是打开对话框时的初值（如 2×2），实测拖成 3×4 后确认只生成 4 格。
   - 修复：对话框经现成的 `useMakeGridPreview`（`VectorEditOverlay.tsx`，与 `SketchRotateCopiesDialog` 订阅旋转副本预览同一模式）订阅预览通道；画布拖动把 options 同步进四个数字输入（与 Rotate Copies 同步中心坐标一致），提交时优先使用 `preview.target === target` 的通道 options，画布与对话框两条输入路径在同一步撤销里收敛为同一格阵。
2. **堆栈内 `图层 > 宽度 > 填充`（Size to Fill）与面板 `相对尺寸 (%)` 未对自动宽度文本开启换行**
   - 根因：#5431 只修了 `sketch-width-fixed` 等菜单命令路径（`editor-commands.ts` 末尾 `applyWholeTextStyle(target, { wrap: nextSizing.width !== 'hug' })`）；`sketch-sizing-commands.ts` 的堆栈分支直接赋 `target.sizing` 后 `continue`，`LayoutPanel.tsx` 的 `setRelativeSize` 直接赋 `target.sizing`，两条路径都没有同步 `textStyle.wrap`，200px 水平堆栈内的自动宽度文本设为 `fill`/`relative` 后 `wrap` 仍为 `false` 并溢出堆栈。
   - 修复：堆栈分支在宽度轴变化时按 #5431 同款语义补 `applyWholeTextStyle(target, { wrap: nextSizing.width !== 'hug' })`（非文本层 no-op）；`setRelativeSize` 改走共享的 `applyNodeSizing`（`layout-sizing.ts` 已内置「文本宽度变化同步 wrap」契约，注释即此约定），比例计算与原实现逐字段一致。

## 改动文件

- `frontend/design-client/src/SketchMakeGridDialog.tsx`（订阅预览通道 + 字段同步 + 提交取通道值）
- `frontend/design-client/src/sketch-sizing-commands.ts`（堆栈分支宽度轴补 wrap）
- `frontend/design-client/src/LayoutPanel.tsx`（`setRelativeSize` 走 `applyNodeSizing`）
- 新增测试 `frontend/design-client/src/issue-5840-make-grid-dialog.test.tsx`（2 用例）、`frontend/design-client/src/issue-5840-stack-fill-wrap.test.tsx`（2 用例）

## 新增测试（main 失败 → 改后通过，均已先在未改动 main 上确认失败）

- `#5840 confirming Make Grid after a canvas handle drag commits the dragged lattice`：挂载真实 `SketchMakeGridDialog`，经 `adjustMakeGridPreview`（画布拖动的同一入口）拖到 3×4，断言对话框输入同步为 3/4、状态「新增 10 个副本」（12 格 − 2 已有）、提交后选区 12 个且格位正确、一次撤销还原。main 上失败（输入停留 2×2、提交 4 格）。
- `#5840 a canvas spacing drag syncs the gap fields and the committed gaps`：Option 拖拽只改水平间距，断言 gapX 字段同步 24.5 且提交列距 = 40 + 24.5。main 上失败（gap 字段停留 12）。
- `#5840 Size to Fill width on a stack child wraps an auto-width text`：真实命令 `sizeSelectionToFill(editor, ['width'])`，断言 `sizing.width === 'fill'` 且 `textStyle.wrap === true`。main 上 wrap 为 false，失败。
- `#5840 LayoutPanel relative width on a stack child wraps an auto-width text`：shallow 渲染真实 `LayoutPanel`（layout-command-ui.test.tsx 同款 hooks 桩），经宽度模式 `MenuSelect` 的真实 onChange 触发 `setRelativeSize`，断言 relative 后 wrap 为 true 且撤销还原。main 上失败。
- 说明：Sketch 模式下堆栈文本的「相对宽度」菜单命令（`sketch-width-relative`）已由 #5431 修好；`setRelativeSize` 是面板侧共享路径（Sketch 模式文本的尺寸模式控件受 `geometry` 门控，此处经真实组件 handler 驱动验证）。

## 已运行的验证

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 新增 #5840 测试 + 既有 make-grid 套件 | `bun run test --maxWorkers=1 src/issue-5840-make-grid-dialog.test.tsx src/issue-5840-stack-fill-wrap.test.tsx src/sketch-make-grid.test.ts src/issue-5431.test.tsx` | 4 files，12 tests 全部通过 |
| main 基线（同一组） | 改动前在 `origin/main` 工作区运行 | 新增 4 用例全部失败（预期），既有 8 用例通过 |
| 受影响回归 | `src/dual-layout-ui-popovers-2775-2778.test.tsx`（15）、`src/sketch-layout-parity-4615-4621.test.tsx` + `src/sketch-inspector-sizing-2937-2951.test.tsx`（10）、`src/sketch-style-layer-menus-2206-2208.test.ts` + `src/sketch-2026-parity-2243-2244.test.tsx`（13）、`src/layout-command-ui.test.tsx` | 全部通过，失败集合较 main 基线无扩大 |
| 类型检查 | `(cd frontend/design-client && bun x tsc --noEmit)` | 0 错误 |
| 渲染/Node 合约 | `bun run test:render-contracts`（132 通过）、`bun run test:renderer-contracts`（56 通过）、`bun run test:node-entries`（273 通过） | 全部通过 |
| 仓库级 | `node scripts/check-repo-contracts.mjs`（PASSED, 0 violations）、`node scripts/check-ratchets.mjs`（15 ratchets held or fell）、`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`（45/45） | 全部通过 |

## 未验证范围

- **未在 macOS 实窗 Electron 中验证**：本任务在隔离 worktree 内完成，未运行整窗 Electron；画布 SVG 手柄的真实指针拖动（`MakeGridCanvasPreview` 的 pointer 事件路径）未在 jsdom 中模拟，测试走 `adjustMakeGridPreview` 这一画布拖动的同一发布函数。
- **未与桌面版 Sketch 2026.4.2 对照**：本机无 Sketch.app。
- main 上已知既有失败（与本改动无关，均先取基线）：`src/wave4-handbook-parity-2715-2731.test.ts` 的 `#2727 eyedropper`（main 与改后同样失败）；桌面 `node --test` 全套中 live Rust design-agent 用例在 main 与改后同样失败（加载器/资源超时类）。
