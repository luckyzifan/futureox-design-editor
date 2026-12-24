# 拖拽/旋转松手后 gestureFollow 覆层忽略后续 edit 提交的修复验证（#5829，2026-12-24）

## 范围与基线

- **基线**：`origin/main` @ `59c464799624a04f50a2907ec23a6a6cbfdb1644`（与 issue 记录一致），隔离 worktree 分支 `fix/canvas-gesture-follow-5829-1224`。
- **平台**：macOS arm64（Apple M 系列），Vitest jsdom 环境 + 真实 `Editor`/WASM，仅渲染设备边界（`./kernel/Surface`）以测试替身呈现受控 CPU 帧；无真实 Electron 窗口、无 GPU、无像素级断言。
- **问题**：拖拽/旋转松手后 `gestureFollow.current` 进入保持态 `waitFor(doc1)`（CPU 后端 `holdMs` 20,000 ms），而 `Canvas.tsx` 的 `editor.subscribeEdits` 处理器只对 `undo`/`redo` 释放覆层；后续 `edit` 提交（方向键微移、删除、翻转、对齐等产生 doc2）后 `releaseIfPresented` 的 `frame.document === waiting`（doc1）永不再匹配，冻结的拖拽位图与被隐藏的实时选框最长保持 20 秒，并使 #5761 的 `staleCpuCommitFrame` 因 `gestureFollow.current` 存在而失效。

## 改动

- `frontend/design-client/src/gesture-follow.ts`：新增导出 `retargetGestureFollowHold(layer, event, sessionGeneration, document)`——仅当 `event.kind === 'edit'`、`event.session === editor.sessionGeneration` 且覆层处于 `holding` 时调用 `layer.waitFor(当前文档)`，把保持态重新瞄准活文档；不触碰拖拽中（未 holding）的覆层。
- `frontend/design-client/src/Canvas.tsx`（等行数替换，7255 行不变）：`subscribeEdits` 处理器的 `undo`/`redo` 分支改为 `} else retargetGestureFollowHold(...)`，并在 `./gesture-follow` 导入中加入该函数。
- 语义：保持态本身保留——覆层仍只在当前文档的精确帧呈现时才撤掉，预览位图不会在精确帧到来前提前撤除（不引入闪烁）；undo/redo 仍按原行为立即释放。四种 `GestureFollowLayer` 实现（gesture-follow / group-drag-preview / rotation-source-preview 两处）共享同一 `waitFor` 协议，GPU、编组拖拽与旋转路径一并覆盖；`heldGpuRelease` 的 GPU 覆盖由既有的 `syncHeldGpuRelease`（`state.doc` 变化即恢复）负责，未改。

## 证据

### main 上复现（修复前）

- `frontend/design-client/src/canvas-gesture-follow-edit-commit-5829.test.tsx`：挂载 Canvas + 真实 Editor/WASM，替身 Surface 在挂载时呈现一份滞后一版的 CPU 帧（`computeBackend: 'cpu'`），真实指针拖拽 50 px 松手进入保持态（覆层 `[data-testid="gesture-follow"]` 存在、选框 outline `visibility: 'hidden'`），随后真实键盘 `ArrowRight`（keydown+keyup，走 `createKeyboardNudgeGesture`）提交 doc2，再依次呈现「被取代版本的滞后续帧」与「doc2 精确帧」。main 上在第 161 行断言失败：doc2 精确帧呈现后覆层仍不释放（1 file / 2 tests：1 failed、1 passed；第二个「无后续 edit 时按 doc1 帧释放」的保持-释放契约用例在 main 上通过）。

### 修复后

- 同一测试文件 2/2 通过：edit 后覆层继续持有（不会被提前撤掉）、滞后续帧不释放、doc2 精确帧呈现即释放且选框恢复可见；无 edit 时 doc1 帧照常释放。
- `frontend/design-client/src/gesture-follow.test.ts` 新增单元用例：`waitFor(doc1)` 后同 session 的 `edit` 重瞄准到 doc2、`undo` 与异 session `edit` 不重瞄准、doc1 帧不释放、doc2 帧释放、未 holding 的拖拽中覆层不被重瞄准（11/11，main 上该文件 10/10）。

### 命令与结果（均在 `frontend/design-client` 或仓库根目录）

| 命令 | 结果 |
| --- | --- |
| `bun x tsc --noEmit` | 通过（0 错误） |
| `bun run test --maxWorkers=1 src/canvas-gesture-follow-edit-commit-5829.test.tsx` | 修复前 1 failed / 1 passed（复现）；修复后 2/2 通过 |
| `bun run test --maxWorkers=1 src/gesture-follow.test.ts src/group-drag-preview.test.ts src/rotation-source-preview.test.ts src/cpu-gesture-chrome.test.ts src/pointer-gestures.test.ts src/canvas-touch-gestures.test.tsx src/wheel-camera-gesture.test.ts src/issues-5408-canvas-gestures.test.tsx src/figma-align-selection-chrome-5761.test.tsx` | main 基线 9 文件 85/85 通过；修复后（含新测试）10 文件 88/88 通过，失败集合未变大 |
| `bun run test --maxWorkers=1 src/canvas-selection-workflows.test.tsx src/rotation-realtime-chrome-2156.test.tsx src/canvas-fallback-submission.test.tsx src/selection-content-lockstep.test.tsx src/figma-5444-canvas.test.tsx` | main 基线 5 文件 109/109 通过；修复后同集合通过（72+37） |
| `node scripts/check-repo-contracts.mjs` | PASSED（0 violations） |
| `node scripts/check-ratchets.mjs` | PASSED（15 ratchets held or fell；`Canvas.tsx` 保持 7255 行） |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 45/45 通过 |
| `bun run test:render-contracts` / `test:renderer-contracts` / `test:node-entries` | 132/132、56/56、273/273 通过 |

- 基线获取方式遵守规程：修复补丁存 `/tmp/fox-issues/patches/fix-canvas-gesture-follow-5829-1224.patch`，`git checkout -- .` 后在未改动 main 上跑基线，再 `git apply` 恢复；未使用 `git stash`。
- 本机运行的既有套件未发现既有失败（未运行 `figma-canvas-chrome-parity.test.tsx` 等已知存在预存失败的套件）。

## 未验证范围

- **未在真实 Electron 窗口验证**：拖拽松手后紧接着微移/删除/翻转/对齐的真实画面表现、20 秒冻结的实际观感、CPU/GPU 后端真实帧时序，均未实测。
- 无真实 GPU（WebGPU/Metal）、无 Linux、无 HDR/软件渲染参照验收；测试替身只替代呈现边界，像素级正确性不在本次断言范围。
- 大稿（如 `117.sketch`）上精确帧收敛 > 100 ms 的真实场景未复现，仅以「滞后一版的呈现帧」在测试中等价模拟。
