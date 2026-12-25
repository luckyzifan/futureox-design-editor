# Sketch 布局 ⇧H/⇧V 保持画框/画板正立（#5830）· 2026-12-24

- 平台：macOS darwin/arm64，jsdom / Vitest，真实 `Editor` 命令路径（`dispatchEditorCommand` → `engine.transformSelection` 与 `multi-edit.multiFrameLocalTransform`）。
- 待测源码：分支 `fix/sketch-flip-mask-5830-1224`，基线 `origin/main @ 59c464799`。
- 改动：`engine.ts` `transformSelection` 的 `keepFramesUpright` 谓词去掉 `uiMode === 'figma'` 限制（等行替换，文件保持 5298 行），`multi-edit.ts` `multiFrameLocalTransform` 同步去掉该限制并移除失效 import。`uprightTransformPatches`/`mirrorAutoLayoutNode`（#5060 引入的 Figma 机制）自此同时覆盖 Sketch 布局：容器保持正立、子图层在容器内镜像、Stack 反转排列流（`reverseFlow`）、画框标题矩阵不再带镜像。
- 依据：PR #5083（#5060）当时显式把 Sketch 翻转排除在改动外（"Sketch flips keep existing reflection semantics"）；issue #5830 以本机桌面 Sketch 2026.4.2 实测确认桌面版 Sketch 从不对 Artboard/Frame 容器写入负行列式矩阵，属于遗漏而非有意语义差异。
- 新增测试：`frontend/design-client/src/sketch-flip-frames-upright-5830.test.tsx`（5 例：⇧H/⇧V 画板正立且子层镜像、二翻还原、Stack 反转排列流、独立形状仍镜像、多画框翻转各自正立）。main 上确认 4/5 失败（#5830.4 独立形状预期本就通过），改后 5/5 通过。
- 更新既有断言：`r10b-flip-check-guides-home-5060-5063.test.tsx` 第 8 步 Sketch 画框翻转期望由 `det < 0` 改为 `det > 0`（与 #5830 语义一致）。
- 验证命令与结果（worktree 内）：
  - `bun run test --maxWorkers=2 src/sketch-flip-frames-upright-5830.test.tsx src/r10b-flip-check-guides-home-5060-5063.test.tsx src/sketch-rotation-pivot-flip-axis-5378.test.tsx src/flip-controls-icons-3097.test.tsx` — 4 文件 29/29 通过。
  - 其余触及翻转的套件：`canvas-context-menu.test.ts`、`shortcut-dom.test.tsx`、`canvas-geometry-4386.test.ts`、`figma-5444-regressions.test.ts`、`electron-command-menu-positive-next.test.tsx`、`dual-layout-ui-popovers-2775-2778.test.tsx` 全部通过；`canvas-mac-ops-gaps3.test.tsx`（5 失败）、`electron-resize-rotate-boundaries.test.tsx`（1 失败）、`app-operation-flows.test.tsx`（1 失败）、`parity-proto-dev-multiedit-type-workspace-2115-2117.test.tsx`（1 失败）——均已在未改动的 `origin/main` 上用补丁回退法确认同集合既有失败，失败集合未扩大。
  - `(cd frontend/design-client && bun x tsc --noEmit)` — 0 错误（main 基线同为 0）。
  - `node scripts/check-repo-contracts.mjs` — 0 违规；`node scripts/check-ratchets.mjs` — 15 项 held or fell，`engine.ts` 行数预算 5298 保持。
- 未验证：真实 Electron 实窗（画布标题 `<text data-frame-title>` 视觉倒影、⇧H/⇧V 实键交互）、GPU/软件参考输出、与桌面 Sketch 2026.4.2 的本机对照（本机无 Sketch.app/sketchtool）。
