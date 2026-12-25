# 2026-12-24 Sketch 热区禁止进入矢量点编辑并拒绝实例内部/含主源图层转换（#5835）

- 平台：macOS arm64（darwin 24.5.0），分支 `fix/sketch-hotspot-5835-1224`，基线 `origin/main @ 59c464799`。
- 变更：
  1. `frontend/design-client/src/figma-basic-ops.ts`：`canEnterOutlineEdit`/`enterKeyEditsOutline`/`doubleClickFollowUp` 新增可选 `doc` 参数，持有文档时排除 `isSketchHotspot(doc, node)`——热区（`sketchSourceHotspot` 标记的 rectangle）不再进入矢量点编辑，拖动锚点退化为 `kind: 'vector'` 从而永久破坏点击命中（`engine.ts` 严格 `kind === 'rectangle'`）与导出排除（`export.tsx`）的链路被切断。
  2. 调用点（等行数替换，`Canvas.tsx` 保持 7255 行）：`Canvas.tsx` 两处 Enter/双击、`SketchWindowTools.tsx` 编辑入口、`LargeDocumentWorkspace.tsx` 双击。
  3. `frontend/design-client/src/sketch-prototype-actions.ts`：`hotspotSource` 与 `convertSelectionToHotspot` 内层守卫补 `!node.instanceOrigin`（对齐同文件 `sketchWireSources`）、补 `!node.component && !node.componentSet`；`frontend/design-client/src/sketch-hotspot.ts` 新增 `subtreeHasComponentSource`——子树含被引用组件主源/set 的图层不可转热区（转换会删除全部后代，破坏实例引用）。
- 证据：新增 `src/sketch-hotspot-5835.test.ts` 3 例（内核物化的实例子层 `BtnBg` 复现 wave-23D：main 上 `canConvertToHotspot=true` 且转换后可见矩形被摘除填充并挂上 `sketchSourceHotspot`；含主源的编组在 main 上转换会删除主组件）与 `src/sketch-hotspot-vector-entry-5835.test.tsx` 2 例（挂载真实 Canvas + 真实 Editor：main 上对热区按 Enter/双击进入 `tool: 'vector'` 并出现矢量锚点）。改动前同一工作区对未修改 tracked 文件运行：4 例失败、1 例通过（通过例为不回归守卫）；改后 5/5 通过。
- 回归对比：83 个相关测试文件（`outline`/`hotspot`/`flatten`/`prototype` 命名 + 引用本次改动模块的全部测试，609 用例）在未修改代码上基线失败 11（其中 4 例为上述新测试）；改后失败 7，与基线中的既有失败集合完全一致（`outline-edit-entry` 2、`prototype-playback-shortcut` 2、`sketch-rotation-hotspot-modifier-3005` 1、`app-operation-flows` 1、`sketch-insert-pencil` 1），失败集合未变大。注意：该对比运行完成于调度者降速令发布前后，机器内存紧张但无超时/被杀签名；降速令后已用 `--maxWorkers=1` 对 4 个直接相关文件复跑（24/24 通过）。
- 其他验证：`bun x tsc --noEmit` 通过（降速令后单独复跑一次）；`node scripts/check-repo-contracts.mjs` 通过；`node scripts/check-ratchets.mjs` 15 项 held（新测试按共享 `test-dom` harness 改写以不抬高 `test-jsdom-*` 计数；`subtreeHasComponentSource` 用显式 undefined 收窄避免抬高 `client-non-null-assertion`）；`Canvas.tsx` 行数保持 7255。
- 未验证：未在真实 Electron 窗口复测（issue 的 Wave 23B/23D 实窗现象未在本机重演）；本机未安装桌面版 Sketch 2026.4.2，热区语义依据 issue 正文的对照结论。
