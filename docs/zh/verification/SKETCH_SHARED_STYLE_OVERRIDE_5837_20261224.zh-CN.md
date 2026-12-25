# 2026-12-24 Sketch 共享图层样式编辑与覆写缺陷修复（#5837）

- 日期：2026-12-24；平台 macOS arm64（无 Sketch.app、无 Electron 实窗、无 GPU 验收）。
- 待测源码：分支 `fix/sketch-shared-style-5837-1224`（基于 `origin/main` @ `59c464799`）工作区改动；基线为同 worktree 未改动状态。

## 改了什么

1. `frontend/design-client/src/engine.ts`（等行替换，5298 行不变）：`Editor.update` 内 `keepSketchLayerStyleEdit` 不再以 `source === 'properties'` 为前提，只要 Sketch 布局就标记本地覆写——菜单 / ⌘K（`editor-commands.ts` 的 `style-add-fill` / `style-add-border` / `style-add-tint` / `style-add-shadow` / `style-add-inner-shadow` / `sketch-remove-unused-styles` 等都走 `editor.update`）与检查器一致，提交不再被内核 `design_system.rs` 解析回弹，也不再留下视觉上为空的撤销步骤。`source==='properties'` 条件来自 #603 的初始实现（ba9e36f23），#5463（#5431）未触及该门控，属于遗漏菜单/⌘K 路径而非有意限制。
2. `frontend/design-client/src/sketch-paint-commands.ts`：`toggleSketchPaintVisibility` 不再把 `styleRefs.fills` 未覆写的图层排除在 F 键目标外；切换可见性经 `updateProperties` 路径自动写 `sketchLayerStyleOverridden`。
3. `frontend/design-client/src/command-search.ts`：⌘K 应用 paint 共享样式在 Sketch 布局改走 `applySketchLayerStyle`（整栈替换 + 单一 `styleRefs.fills`），Figma 布局保持原 `applySharedStyleInDraft` 路径。
4. `frontend/design-client/src/ComponentPanel.tsx`：组件实例「图层样式」覆盖在选中样式时把 `strokes` / `effects` 以字面量写进覆盖（克隆自样式或空数组），纯填充样式不再继承主件边框阴影；`fills` 仍由 `styleRefs.fills` 活解析。
5. `SketchReplacementDialog.tsx` / `sketch-replace-selection.ts` / `sketch-library-replacement.ts`：`applySketchLayerStyle` 补传第 4 参 `doc`，替换图层样式时拷贝/清除 `sketchFade`。

## 证据（均在同 worktree 先跑未改动基线、再跑改动后）

- 新增 `frontend/design-client/src/issue-5837.test.ts` 6 用例：main 上 6/6 失败（覆写标记缺失、F 键无效果、⌘K 残留旧边框阴影 fade、替换样式丢 fade），改动后 6/6 通过。
- 定向既有测试（改动后全部通过）：`shared-style-apply` / `shared-style-parts` / `shared-style-value` / `sketch-shared-style` / `sketch-shared-corners` / `sketch-library-links` / `sketch-library-replacement` / `sketch-replace-selection` / `sketch-detach` / `sketch-layer-style-admission`（10 文件 26 用例）、`sketch-text-shared-wrap-413`、`inspector-style-edit`、`sketch-default-style`、`sketch-style-layer-menus-2206-2208`、`command-search`、`command-search-app`、`components`、`component-override-fields`、`component-instance-sync-1465`、`ComponentSlotsPanel`、`issue-5431`、`parity-2205-2206-2208`、`parity-styles-components-variables-2113-2114`、`sketch-2026-parity-2240-2245-2246`、`sketch-find-color`、`issue-5262`、`issue-5151`、`dual-layout-ui-popovers`、`html-css-handoff-2158`、`issues-3145-3164`、`issues-4413.styles`、`sketch-pencil-style`、`issue-5261-text-style-roundtrip`、`shortcut-profiles`、`sketch-shortcuts-terms-4738-4742-4752`。
- 与 main 相同的既有失败（非本次引入，已用补丁文件回退后在 main 复核）：`wave-b2-sketch-style-grid-paths-2659.test.tsx` 1 例、`daily-tools-grids-darkmode-2640-2642.test.tsx` 2 例、`app-operation-flows.test.tsx` 1 例（Command-T）、`inspector-misc-selects-3535-3536-3539-3560.test.tsx` 1 例。
- `(cd frontend/design-client && bun x tsc --noEmit)`：0 错误。
- `node scripts/check-repo-contracts.mjs` 通过（0 违规）；`node scripts/check-ratchets.mjs` 15 项 held（engine.ts 5298 行不变）；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 45/45 通过。
- 内核侧「覆写标记 → 本地填充在 resolve 后保留」契约已有既有 Rust 测试覆盖（`design-kernel/tests/sketch_shared_resources.rs::native_local_fills_keep_their_shared_style_link`），本次未改内核。

## 没有验证什么

- macOS 实窗 Electron、真实 GPU、桌面版 Sketch 2026.4.2 对照（本机无 Sketch.app）；issue 第 1 条的实窗复现结论引用 issue 正文。
- 内核 `design_system.rs`、`font.rs` 本次未改动；未重建 WASM（前端未依赖新内核符号）。
- Linux / Windows 平台。
