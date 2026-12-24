# Sketch 布局布尔交集后撤销画布不重绘（#5957，2026-12-24）

- **基线**：`origin/main` @ `59c464799624a04f50a2907ec23a6a6cbfdb1644`（与 issue 记录一致）。
- **分支**：`fix/sketch-boolean-blank-5957-1224`。
- **平台**：macOS arm64（Apple M4），Vitest jsdom + 真实 `Editor`/WASM；未运行真实 Linux CPU Electron、原生 preparation 进程或 GPU。

## 问题与根因

Linux CPU Electron、Sketch 布局、文档 117（1766%）下对 `组合 51` 的 `矢量 3`、`矢量 4` 执行 `图层 › 结合 › 交集` 后画布呈深色空白且无选框；撤销恢复图层和选区后画布仍空白，切回 Figma 布局后蓝色 L 重绘。

1. **交集后的空白本身是空几何结果**：在真实 117（仅下载到 `/tmp` 做本地诊断，未提交）中，`矢量 3`/`矢量 4` 是分处 `组合 51` 右缘上下两端（世界坐标 y≈510 与 y≈618）的两个 10×10 开放 L 形描边。执行交集后新 `形状结合` 节点的 scene 派生 bounds 为 0×0，因此该处不再有蓝色 L，也没有可见选框；深色区域是其后方的 `矩形 22` 深蓝填充/纸面背景，布尔文档操作与 revision 记录正确。
2. **撤销后不重绘是 Sketch 纸面投影与历史失效栅栏的身份不匹配**：Sketch 布局把文档包成纸面投影对象（`paperDocument`：`{...doc, pages: projectedPages}` 并登记 `authoredPageDocument(projected) === authored`）传给 `ReferenceSurface`；而 `Canvas` 的 `subscribeHistoryChanges` 在 undo/redo 时回调的是 authored 的 `editor.state.doc`。`ReferenceSurface` 的历史监听用原始对象身份判断「外部 store 是否已率先渲染恢复后的快照」：`latest.current.document === nextDocument`。Sketch 下前者是纸面投影、后者是 authored 文档，恒不相等，于是已经排队的恢复帧请求被误判为旧请求，递增 `historyEpoch` 并取消；由于 `document` prop 不再变化，不会补发新请求，精确 CPU 帧永远不呈现，画布停在撤销前的空白交集帧。切回 Figma 布局时纸面投影发生切换，文档 prop 身份变化触发新请求，才重新画出蓝色 L。
3. **与并行改动的区分**：开放 PR #5958 为 #5932 放行 `gaussian-blur` 的实时 SVG 编辑预览，可能在预览激活时从视觉上遮住本问题（预览长期停留），但没有修复这里的历史失效栅栏，精确帧仍被取消、`data-detail-ready` 保持 false；#5923 仅重瞄准 gestureFollow 保持态对后续 `edit` 提交的等待，不涉及 undo/redo 的纸面投影身份。本次根因独立。

## 改动

- `frontend/design-client/src/kernel/Surface.tsx`：`ReferenceSurface` 的历史监听改为比较 authored 文档身份：`authoredPageDocument(latest.current.document) === authoredPageDocument(nextDocument)`；真正不同 authored 文档（或未传文档）仍使 `historyEpoch` 递增并取消旧请求。非草稿/未投影文档上 `authoredPageDocument` 原样返回，不改变 Figma 布局行为。
- `frontend/design-client/src/kernel/paper-layout-reference-identity.test.tsx`：新增回归用例 `Sketch paper history fence keeps the restored undo request live (#5957)`，使用真实 `paperDocument`（Sketch 暗色纸面 `#121212`）与 `ReferenceSurface`：先展示旧投影，再让外部 store 在历史监听器前渲染恢复后的纸面投影，随后以 authored 恢复文档触发历史监听器，断言恢复请求仍存活并呈现、`data-detail-ready=true`；负向对照用不同 authored 文档触发历史事件，断言在途请求仍被丢弃、不会呈现该帧。

## 验证（实际命令与结果）

| 命令 | 结果 |
| --- | --- |
| 未改动 main 上 `bun run test --maxWorkers=1 src/kernel/paper-layout-reference-identity.test.tsx`（含新增用例） | **1 failed / 2 passed**：新增 #5957 用例在 `presented.at(-1)?.document` 仍为旧投影处失败（恢复帧被取消） |
| 未改动 main 上相关既有 8 个测试文件（`paper-layout-reference-identity`、`turnover-reference-identity-5528-5511`、`reference-document-identity`、`prepared-document-serialization`、`authored-patch-transition`、`canvas-fallback-submission`、`boolean-union-mask-selection`、`issues-5567-undo-paste-selection-chrome`，`--maxWorkers=1`） | 8 files / **36 passed** |
| 修复后同一 8 文件集合（`--maxWorkers=1`） | 8 files / **37 passed**（既有 36 + 新增 1，无失败） |
| `cd frontend/design-client && bun x tsc --noEmit` | 通过（0 错误） |
| `node scripts/check-repo-contracts.mjs` | PASSED（0 violations） |
| `node scripts/check-ratchets.mjs` | PASSED（15 ratchets held or fell，文件行数预算满足） |

诊断脚本（真实 117 临时导入，未提交）只用于核对 `组合 51` 几何与交集后 scene 派生 bounds（0×0），不是像素或真实 Electron 验收。

## 未验证范围

- **未在真实 Linux x86_64 CPU Electron 窗口验证**：`doc 117` 在真实桌面原生 preparation 路径下的帧时序、真实屏幕像素、1766% 交互与截图对照均未复现；本机无法访问该环境。
- 未运行真实 GPU/WebGPU、真实 Electron 窗口、完整客户端/桌面/MCP/Rust 测试套件或全量 Vitest。
- 测试只验证 `ReferenceSurface` 调度/历史失效与 DOM 就绪状态（替身渲染设备边界），不验证真实像素；未改 Rust/WASM，未重建内核。
- 与 #5958 的实时 SVG 预览、#5923 的 gestureFollow 重瞄准的交互组合未在本分支实测（本分支不包含二者的改动）。
