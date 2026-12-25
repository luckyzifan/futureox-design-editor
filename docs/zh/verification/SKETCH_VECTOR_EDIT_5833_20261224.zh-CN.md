# Sketch 2026.4.2 对齐：矢量点编辑、路径命令与缩放工具缺陷修复验证（#5833，2026-12-24）

## 1. 范围与基线

- **基线**：`origin/main` `59c464799`（`chore(ratchets): lock in lowered debt baseline after PR integration [skip ci]`），隔离 worktree 分支 `fix/sketch-vector-edit-5833-1224`。
- **参照**：本机未安装 Sketch 2026.4.2，也无法运行 `sketchtool`；除源码与 issue 描述外无原生对照。凡是按 issue 推断的行为，正文均已标注「按 issue 推断」。
- **已修复子项**：#5833 第 1–5 条全部，第 6 条中的跨画板旋转/`membersReachingFrame` 对 Sketch Group 使用陈旧宽高；**未解决**：第 6 条中 `CanvasSceneAnnotationsSvg` 网格 rebase（需真实窗口像素对照）与 `⌘Z` 恢复 `selectionPivot`（需要把 UI 状态纳入撤销历史的结构性改动）。

## 2. 修复内容与关键文件

1. **Path > Join 过度拒绝**（`sketch-path-commands.ts`）：`planJoin` 重写为对 2..N 个同层开放路径的自底向上折叠合并（一次 undo 步）；新候选优先共点匹配，其次全局最近端点搭桥；两个候选争抢同一端点（Y 形）时保持整体拒绝（失败关闭）。`plainPathStroke` 放宽两处可证明等价的情形：接受 `line` 图层（无 network 时以其精确渲染线段合成 2 点网络），去掉 `sizing` 拒绝（Join 已拒绝一切非 `none` 自动布局父级，字段此时无消费者）。仍保持拒绝并可理解的（菜单项由 `canJoinSelectionPaths` 置灰）：带可见填充的开放路径、`vectorGeometry`（烘焙偏移轮廓，渲染权威不可证等价）、虚线/箭头/非居中描边/多描边/阴影等外观不可合并情形。
2. **多顶点 Backspace 幽灵矢量**（`sketch-path-commands.ts` + `Canvas.tsx` 等行替换）：`deleteSketchInteriorAnchor` 支持多选中锚点——按有序链/环删除并在每个删除段两侧以保留切线的桥接边愈合；闭合轮廓余 3 点以上保持闭合、余 2 点成为一条开放线段、无法再承载任何边时整层删除（与 Canvas 既有「全锚点删除即删层」语义一致）。新增 `sketchDeletionLeavesNoEdge` 供 Canvas 回退路径（分支网络）兜底，等行数扩展 `removesEveryVertex` 条件，杜绝 0 边不可见幽灵 `vector`。`sketchPointCornerRadii` 随删除索引同步过滤。
3. **Offset Path 烘焙**（`vector-point-corners.ts` 新增 `withEditableCornerSource` + `engine.ts` 等行替换）：`bakePathOffset` 现在把内核派生的闭合轮廓（walk 排序、直线/三次混合校验失败则原样返回）作为 `vectorGeometry.cornerSource` 附上，渲染曲线逐字段不变；烘焙后的闭合图形可继续删除单点愈合、剪刀、逐点圆角。画布拖拽偏移松手改按「创建新图层」共享偏好烘焙（新模块 `offset-path-copy-preference.ts`，`SketchOffsetPathPanel` 复选框双向同步），蒙版图层保留原位烘焙回退。
4. **Scissors 未选中图形**（`utility-tools.tsx`）：Sketch 分支先 `editor.select([n.id])` 再校验，点击未选中的可剪图形不再静默无效（与 Figma 分支先选中的既有行为一致）。
5. **Scale 锁定子层与失败提交**（`selection-scale.ts` + `Canvas.tsx` 等行替换）：`scaleSubtreePatches` 去掉对锁定后代节点的跳过——矩阵规划器本就整棵子树缩放，烘焙必须一致，锁定子层不再 2× 组内保持 1× 错位；缩放手势松手烘焙抛错时补 `editor.cancel()`，非法相似矩阵预览不再落入 `commit()`。
6. **陈旧 Group 宽高**（`geometry.ts` 新增 `subtreeWorldBox` + `multi-edit.ts`/`engine.ts`）：普通 Sketch Group 的框在渲染期由子层联合推导，存储宽高可能过期；跨画板旋转 90°/翻转（`multiFrameLocalTransform`）与 `membersReachingFrame` 改测子树真实包围盒（engine 为等行替换）。**已实证陈旧**：探针显示子层移到 (200,200) 后组存储框仍为 100×100。

## 3. 测试与验证证据

- **main 上失败、改后通过**：一次性基线探针（7 项行为断言，仅引用 main 已有模块）在未改动 main 上 **7/7 失败**，修复后 **7/7 通过**（剪刀一项随后并入挂载 Canvas 的真实指针路径测试）。新增 `sketch-vector-edit-5833.test.ts`（12 项）覆盖：3 路径折叠合并（一次撤销）、Line 参与合并（保留层转 vector）、可见填充保持拒绝、对角双点愈合 + 圆角半径同步、跨删除段桥接保留切线、三点删除整层移除、`sketchDeletionLeavesNoEdge` 兜底、锁定子层跟随缩放、烘焙偏移可编辑轮廓 + 单点愈合、共享「创建新图层」偏好 + 新层烘焙、跨画板旋转陈旧组按子树中心、`subtreeWorldBox`。Canvas 指针路径测试并入既有 JSDOM 挂载套件 `electron-remaining-vector-tools-next.test.tsx`：剪刀命中未选中图形（真实工具路径）、偏好关闭时拖拽原位烘焙回归原行为。
- **既有测试更新（行为有意变更）**：`parity-2205-2206-2208.test.ts` 烘焙断言改为「内核轮廓逐字段一致 + cornerSource 存在且闭合」；`electron-remaining-vector-tools-next.test.tsx` 的 offset-path 拖拽用例改为「新建图层保留原图层」断言并保留精确偏移/撤销验证。
- **定向套件结果**（vitest `--maxWorkers=1`，均与 main 基线对比）：
  - `sketch-path-commands`(13)、`sketch-vector-edit-5833`(12)、`vector-delete-heal-3106`(3)、`issue-5259`(7)、`selection-scale`(18)、`parity-2205`(7)、`vector-editing-depth`(5)、`wave-b2-path-offset-simplify-2658`(2)、`issue-5584`(2)、`r5-…-4584`(5)、`canvas-vector-authority`(8)、`figma-vector-edit-1906`(7)、`figma-5444`(7)、`r10b-…-5060`(12)、`ops-and-shortcuts-1529`(8)、`ui-mode-isolation-5257`(10)、`vector-editing-depth-ui`(2)、`sketch-duplicate-offset-rename-5383`(2)、`wave-b2-sketch-style-grid-paths-2659`(5 中 1 失败)：全部通过，除下述既有失败。
  - `electron-remaining-vector-tools-next`(19)：16 通过，3 个失败（Figma Cut 0px/1px 锚点吸附、X 路由剪贴板）——**main 上同样失败**（已在 main 基线复跑确认），非本改动引入。
  - `electron-vector-utility-entry-next`(15) 全通过。
- **合约与检查**：`bun x tsc --noEmit` 通过；`test:render-contracts` 132 通过 / 0 失败；`test:renderer-contracts` 56 通过；`test:node-entries` 273 通过；`node scripts/check-repo-contracts.mjs` 通过；`node scripts/check-ratchets.mjs` 通过且 `client-non-null-assertion` 由 2409 **降至 2403**（Join 重写以显式收窄替代断言），已按规程 `--lower-baseline` 锁定；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 45 通过。
- **行数预算**：`engine.ts` 保持 5298 行、`Canvas.tsx` 保持 7255 行（等行替换），其余改动文件均低于 3000 行；ratchet 输出确认预算合规。

## 4. 未验证 / 未解决

- **未在真实 Electron 实窗、GPU 或真机文档上验证**；本机为 macOS arm64，无 Sketch.app 供对照。多锚点删除的「余 2 点成开放段」与 Join 多路径折叠顺序为按 issue 与源码语义推断，未与 Sketch 2026.4.2 实窗对照。
- **未解决（#5833 第 6 条其余两项）**：`CanvasSceneAnnotationsSvg.tsx:267,287` Sketch 网格/pixelGrid 的未 rebase 变换（大坐标 f32 精度）需要真实窗口像素对照才能安全修改，按「渲染精确性优先」未盲改；`⌘Z` 不恢复 `selectionPivot`（`Canvas.tsx:1076`）需要把选择会话 UI 状态纳入撤销历史的结构性改动，超出本次范围。
- `Canvas.tsx` 缩放烘焙失败即 `editor.cancel()` 的行为变更仅经代码审阅与等行替换核验，未构造自动化手势用例（需要人为注入 `scaleSubtreePatches` 抛错的真实手势）。
