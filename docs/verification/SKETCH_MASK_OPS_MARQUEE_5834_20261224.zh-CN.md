# Sketch 蒙版操作与框选蒙版链（#5834）· 2026-12-24

- 平台：macOS darwin/arm64，jsdom / Vitest，真实 `Editor` 命令路径（`dispatchEditorCommand('mask-selection')`、`editor.flattenSelection` + `geometry_json` 桩）与纯函数 `canvasMarqueeSelection` + `scene()`。
- 待测源码：分支 `fix/sketch-mask-group-5834-1224`（基于已含 #5830 修复的 `fix/sketch-flip-mask-5830-1224`），基线 `origin/main @ 59c464799`。
- 改动与根因：
  1. **二次 ⌃⌘M 误升级外层蒙版**：`editor-commands.ts` Sketch 分支单选看到 `group.mask === false` 时无条件翻转。现当所选组是默认命名蒙版组（`蒙版组`/`Mask group`）且恰有一个 mask 子层时，走 `prepareSelectionUnwrap`/`applySelectionUnwrap` 拆解（applySelectionUnwrap 本就按 #2621 释放 mask 子层），多个 mask 子层时仅清除子层 mask 标记；无名/改名的普通组保留原「用作蒙版」翻转（桌面 Sketch 语义）。
  2. **Flatten 剥离蒙版属性**：`flatten-command.ts` `copyFlattenStyleMetadata`（两条展平路径共用）补拷 `mask`/`maskType`/`maskChain`（仅取自最上层 `named`，底层蒙版属性忽略，与桌面 Sketch「保留蒙版、忽略底层蒙版属性」一致）；`editor-geometry-actions.ts` 两个落盘回调在携带蒙版时把 `schemaVersion` 提到 ≥4（maskType/maskChain 的校验门槛）。
  3. **框选/套索沿用 `maskChild()`**：新增 `mask-chain.ts` 的 `owningSiblingMask`（自上而下取最近激活蒙版、隐藏 `shape` 蒙版仍生效、`maskChain: 'break'` 截断、页面级根视为容器），与引擎点击命中 `maskedBySibling` 及渲染蒙版链对齐；`selection-region.ts` `entryClipConstraints` 改用它并补 `isEmptyLeafAlphaMask` 空蒙版判定；`canvas-selection-workflows.ts` 的组级递归改用 `hasActiveMaskChild` + 按子层属主蒙版判断。`maskChild()`（model.ts）未改，Renderer/export 等其他调用方不受影响。
- 新增测试：`frontend/design-client/src/sketch-mask-ops-marquee-5834.test.tsx`（5 例）。main 上 3 例失败（二次 ⌃⌘M 未拆解、Flatten 丢 mask、多蒙版/隐藏蒙版/页面级/空 alpha 框选不符），2 例行为钉住（普通组仍可作蒙版、底层蒙版被忽略）改前即通过；改后 5/5 通过。
- 验证命令与结果（worktree 内）：
  - `bun run test --maxWorkers=2 src/sketch-mask-ops-marquee-5834.test.tsx` — 5/5 通过。
  - 既有蒙版套件 9 文件 80/80 通过（boolean-union-mask-selection、mask-picking、mask-alpha-picking、mask-selection-selects-3525…、mask-crop、empty-mask-proof-5541、mask-visible-default-5540、open-issues-2621…、render-outline-mask）。
  - 既有框选/展平套件：issue-4493、issues-5407、open-issues-4962-4988（含 #4968 maskChain break 框选契约）、spatial-marquee-2703、figma-basic-ops、flatten-selection（15）、sketch-flatten-outline-2616、open-issues-5260、figma-ui-parity-4643-4649、r5-strokes…flatten-a11y、canvas-utility-fresh（lasso）、electron-vector-utility-entry-next（lasso 15）、r5-masks…4581-4583、figma-component-mask-prototype-1915、sketch-mask-inspector-1525、figma-canvas-chrome-parity 全部通过。
  - 失败集合与 main 基线相同（均以补丁回退法在未改动 main 上确认）：`nested-operations-4863` 1 失败（#4863 flatten text union 用例，main 既有）、`canvas-selection-cpu` 1 失败（Alt duplication，main 既有）。
  - `bun run test:render-contracts` — 132 通过 / 0 失败；`bun run test:renderer-contracts` — 56 通过 / 0 失败；`bun run test:node-entries` — 273 通过 / 0 失败。
  - `bun x tsc --noEmit` — 0 错误；`node scripts/check-repo-contracts.mjs` — 0 违规；`node scripts/check-ratchets.mjs` — 15 项 held or fell（`client-non-null-assertion` 因移除一处 `!` 下降，未做 `--lower-baseline` 基线编辑）。
- 未验证：真实 Electron 实窗（Wave 23C 场景的二次 ⌃⌘M 实键操作与画布裁切视觉、真实框选手势）；本机无 Sketch.app/sketchtool，无法与桌面 Sketch 2026.4.2 直接对照。
