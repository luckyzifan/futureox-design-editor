# Sketch 多选混合数值框方向键微调后 ⌘Z/⇧⌘Z 被吞（#5831，#5381 遗漏混合输入）

- **日期**：2026-12-24
- **分支**：`fix/sketch-mixed-number-5831-1224`（含前置 PR 分支 `fix/shader-glsl-5827-1224` 的提交，基于 `origin/main` `59c464799`）
- **关联 Issue**：Closes #5831

## 1. 问题与根因

`#5381` 只给单值 `NumberField`（`fields.tsx`）加了 `data-document-number`、注册 `ownsTarget` 并在干净草稿态把 ⌘Z/⇧⌘Z 转发给 `editor.undo()/redo()`。多选 2 个及以上数值不同的图层时检查器渲染 `MixedNumberField` 的混合分支（`value === undefined` 时的 `<DraftInput key="mixed">`）：既无 `data-document-number`（菜单/原生 Edit 命令走 `dispatchEditorCommand` 时 `numericHistory` 判定失败、`editable` 路径吞掉 undo/redo），也没有键级转发（原生 ⌘Z keydown 到达输入框后无任何处理，`editableOwnsKeyboard(active)` 为 true 导致全局快捷键路径提前返回）。按 ArrowUp 立即提交 `onExpression('+=1')` 且焦点留在空草稿输入框里，随后所有 ⌘Z/⇧⌘Z 撤销重做全部被吞（issue 实窗数据：`X=[100,220]` → ArrowUp×3 → `[103,223]` → ⌘Z×3 无效）。

## 2. 改动

1. `frontend/design-client/src/DraftInput.tsx`：新增 opt-in 属性 `forwardHistoryKeys`（默认关，不影响其它 58 处 `DraftInput` 用法）：
   - 开启且存在 editor 时在 input 上输出 `data-document-number`（供 `dispatchEditorCommand` 的 `numericHistory` 判定使用）；
   - pending edit 注册 `ownsTarget: target => target === input.current`（草稿非空时 `pendingEditOwnsTarget` 命中，`numericHistory` 判假，undo/redo 仍归输入框文本撤销）；
   - `onKeyDown` 在干净草稿态（`!dirty()`，即无输入、非组字）按 `#5381` 的完全相同条件（`!altKey && ctrlKey !== metaKey && key==='z' && !modalOwnsKeyboard && !interactionActive && !busy`）把 ⌘Z/⇧⌘Z 转发给 `editor.undo()/redo()` 并阻止默认行为。
2. `frontend/design-client/src/MixedNumberField.tsx`：混合分支 `<DraftInput key="mixed">` 传入 `forwardHistoryKeys`，与单值 `NumberField` 行为对齐。

## 3. 新增测试

`frontend/design-client/src/issues-5831-mixed-numberfield-undo.test.tsx`（真实 KeyboardEvent 走 issue 实窗数据）：
1. ArrowUp×3 → `X=[103,223]` → ⌘Z×3 → 回到 `[100,220]`（main 上失败：3 次撤销 0 生效）；
2. 随后 ⇧⌘Z×3 → 重做回 `[103,223]`（main 上失败）；
3. 焦点留在混合框时 `dispatchEditorCommand(editor,'undo')`（Edit 菜单路径）撤销一步文档并提示「撤销：修改 X」（main 上失败）；
4. 草稿非空（已输入 `2`）时 ⌘Z 不被 preventDefault、文档版本不变、输入保留（改前改后都通过，锁住「不抢」语义）。

## 4. 测得的证据

| 检查 | main 等价状态（补丁往返取得） | 改后 |
| --- | --- | --- |
| 新测试 `issues-5831-mixed-numberfield-undo.test.tsx`（4 用例） | 3 失败 / 1 通过 | 4/4 通过 |
| 单值框既有测试 `issues-5499-numberfield-undo.test.tsx`（#5381/#5499） | 2 通过 | 2 通过（不受影响） |
| 14 个渲染 `DraftInput`/`MixedNumberField` 的相关测试文件（含 `multiselect-inspector-selects-3551-3553-3556-3557`、`workspace-ui`、`inspector-label-accessibility`、`property-input-diagnostics.mounted` 等） | 143 通过 / 3 失败（`FontManagementPanel.test.tsx` 文件级、`editor-lifecycle` 图像解码 1 例、`workspace-ui` 2 例——均为 main 既有失败） | 147 通过 / 3 失败（失败集合与 main 完全相同） |
| `bun x tsc --noEmit`（frontend/design-client） | — | 0 错误 |
| `node scripts/check-repo-contracts.mjs` | — | PASSED（0 violations） |
| `node scripts/check-ratchets.mjs` | — | PASSED（15 项 held，无增长） |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | — | 45 通过 / 0 失败 |

main 既有失败未计入本改动，也未顺手去修。vitest 均加 `--maxWorkers=2`。

## 5. 没有验证什么

- **未在真实 Electron 实窗里验证**：issue 中的实窗数据（Wave 23B：两矩形 `X=[100,220]` → ArrowUp×3 → ⌘Z×3）只能在本机真实 Electron + 真实键鼠下复现；本测试以真实 KeyboardEvent 事件流 + 与单值框相同的判定路径（`numericHistory`/`ownsTarget`/`dirty` 条件逐条对齐 #5381）在 jsdom 层等价覆盖，未做 macOS 实窗像素/焦点验证。
- 未验证 Windows/Linux 的 Ctrl+Y 重做键在混合框内的行为（与单值 `NumberField` 一致：输入层只转发 z 键系列；Ctrl+Y 走菜单路径时由 `data-document-number` 判定接管，本改动未改变该路径的既有语义）。
- 未跑 `test:render-contracts`/`test:renderer-contracts` 以外的大范围全量套件；未跑桌面宿主与 Rust（本改动仅触碰 design-client TS 渲染层组件）。
