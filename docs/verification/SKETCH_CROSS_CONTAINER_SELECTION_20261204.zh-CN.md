# 2026-12-04 Sketch 跨容器 ⌘A 与 Tab

对应 [issue #1733](https://github.com/luckyzifan/futureox-design-editor/issues/1733)。基线 `fe0f327903caeae7a2349ec16044242436a3ac57`。官方 Sketch 2026.4.1（238420）在这台 Linux 上 **NOT_RUN**，下面没有官方桌面的帧率或像素对照。

## 改动

Sketch 全选不再把不同容器的选区退回页面。每个嵌套父层贡献自己的直接子层；若某个兄弟层是另一选中层的祖先，则跳过它。页面的直接子层仍参与时，全选仍是当前页顶层。Tab 在得到候选子层后去掉它的祖先，因此不会同时留下 Nest 和 Accent。选择不写文档，也不产生撤销步骤。

Figma 预设仍使用原来的单一容器范围。框选范围没有改。

## 本机运行

平台 Linux x86_64。Node v22.23.5，Bun 1.4.5，rustc 1.99.1。前端测试先用 `python3 design-studio/scripts/build-web.py --profile dev` 的 WASM。随后 `node frontend/design-desktop/scripts/build.mjs --debug` 重新构建 release WASM、调试版 Rust sidecar，以及 `frontend/design-desktop/dist` 里的 Electron 渲染器。

| 命令 | 结果 |
| --- | --- |
| `bun run typecheck`（`frontend/design-client`） | 通过，退出码 0 |
| `bun run test src/canvas-workflow-shortcuts.test.ts src/canvas-selection-workflows.test.tsx` | 通过。覆盖 Chip+Spot、Strip+Spot、顶层参与、隐藏/锁定、Figma 仍退回页面，以及挂载画布上的 Tab、Ctrl/Cmd+A、Esc、⌃Esc |
| `bun run test src/selection-hierarchy.test.ts` | 18 项通过。`01_Dashboard` 的 `.fig` 仍是 Git LFS 指针，这一项沿用既有失败，与本次选择无关 |

Electron 使用 `frontend/design-desktop` 的调试构建，Playwright 以 sandbox 打开 1280×660 窗口，界面切到 Sketch，导入合成的 Atelier（Art / Panel / Chip、Stack / Nest / Spot / Accent、Strip、Wash）。Linux 上全选键是 Ctrl+A。导入提示仍留在画布上方，图层列表和检查器可读。控制台错误为空。选中名称来自图层行 `aria-selected`：

| 操作 | 选中 |
| --- | --- |
| Chip 与 Spot 后 Tab | Panel、Accent |
| 再 Ctrl+A | Panel、Chip、Spot、Accent |
| 再 Tab | Chip、Accent |
| Esc | Art、Nest |
| Ctrl+Esc | 空 |
| Strip 与 Spot 后 Ctrl+A | Strip、Spot、Accent（没有 Nest） |
| 再 Tab | 只有 Accent |
| Art 与 Spot 后 Ctrl+A | Art、Stack、Wash |

## 门槛

G0–G2、G4–G8 与官方像素对照为 NOT_RUN。这次不改渲染、几何或存储。G1 不适用迁移：选择仍走现有 UI 路径 `Canvas` / `dispatchEditorCommand` → `selectAllCanvasIds` / `navigateSelection` → `Editor.select`，没有新的文档事务。G3 只确认上述命令不改变文档身份、不增加撤销；没有做保存重开或导出。
