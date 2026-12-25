# UI/导出/插件单测断言随近期重构同步（2026-12-24）

- 关联议题：`Refs #5818`（仅 B 部分；A 部分高内存容量阈值另案处理）
- 基线：`origin/main` @ `59c464799`
- 环境：macOS arm64（Apple Silicon），jsdom Vitest 与 Rust `desktop-dev` 定向测试；未使用真实 Electron 窗口

## 改动范围（全部为测试文件，产品源码零改动）

逐条结论（issue 说法 → 核实 → 处理）：

1. `src/fig-export-timeout-3747.test.tsx`：mock 缺 `supportsAvifEncode`（`ExportPanel.tsx:38` 静态导入）与 `selectedFigDocument`（`ExportPanel.tsx:607` FIG 流程动态导入，页面导出不调用但会加载模块）→ 均为测试 mock 陈旧。补上两个 mock 导出，`selectedFigDocument` 沿用原有「被误用时抛错」的守卫模式（保持哨兵语义）。
2. `src/figma-chrome-shortcuts.test.tsx:200,210`：Figma UI3 左侧栏标题 `图层`→`文件`、`组件`→`资源`（`Layers.tsx:1546`，提交 `bb0f6ec37` 有意改名；`aria-label`「页面与图层/组件资源」未变）→ 断言更新为 `文件`/`资源`，仍逐字精确匹配。
3. `src/figma-effects-menu-2984.test.tsx:112,158`：`Inspector.tsx:143` `figmaEffectKinds` 有意只保留 7 种 Figma 效果 + 3D 变换/透视（共 9 项），Sketch 专属效果（颜色调整/高斯/运动/缩放模糊、渐隐）只在 Sketch 档 → 菜单条目清单更新为 9 项；第二个测试因菜单变矮在 940px 窗口不再滚动，把 `layout()` 参数化为可指定视口高度（880px）继续覆盖整行滚动边界，几何数值（top 634px、maxHeight 231px、第 8 行整行结束）按 `menu-rows.ts`/`anchored-menu.tsx` 现行为重新推算并先经探针验证。
4. `src/figma-inspector-blend-fill.test.tsx:183`：混合模式触发器已迁移为 `AppSelect`（`Inspector.tsx:1402`，`button.app-select-trigger`）→ 类名断言 `menu-select-trigger`→`app-select-trigger`；后续 listbox/option 查询与 `AppSelect` 标记一致，保持不变。
5. `src/figma-view-tools.test.tsx:99`：本机未改动即通过（缩放输入 `125`/`125.5%` 共 9 用例全绿）→ 记录「本机已通过」，不修改。
6. `src/figma-draw-width-tool-3108.test.tsx:89`：`document.querySelector('[role="combobox"]')` 现在先命中 `AppSelect` 的 `button.app-select-trigger[aria-label="外观"]`（探针确认），对按钮调用原生 input value setter 抛 jsdom TypeError → 选择器收窄为 `input[role="combobox"]`（关闭后断言同步收窄）。
7. `src/ui-dialogs-settings-export-3174-3198.test.tsx:90,377`：`command-search.css` 的 `calc(100dvh - 12vh/10vh - 32px)` 已由提交 `2ea2a393f`（#4819 #4825）收紧为 `48px` → CSS 断言更新；`DocumentHistoryDialog` 恢复按钮对 `headRevision` 有意禁用（`DocumentHistoryDialog.tsx:288,588`，PR #5739）→ 测试改为断言当前版本按钮 `disabled`，点击第二个（历史版本 r1）打开确认框，确认正文与 retarget 守卫断言同步改为 r1。
8. `src/electron-remaining-vector-tools-next.test.tsx:180,196,238`：提交 `897d20324a` 有意改为 `utility-tools.tsx:531` `keepPointEdit = anchor.paths.length === 1` → 裁切拆分为 2 图层后工具为 `select`、撤销/重做不恢复已关闭的点编辑会话（`editingVertex` null、`editingVertices` []）；⌘X 剪贴板写入经动态 `import('./clipboard-export')` + Sketch 表现渲染，8 轮微任务不足 → 改为在 `act()` 内 `vi.waitFor(writeText 被调用 1 次)` 并补 20 轮冲刷，避免 act 外的 React 更新污染错误收集。
9. `src/layout-grid-overlay.test.ts:39,80`：`grid-overlay.ts` 有意把 gutter=0 的均匀网格渲染为 O(cols+rows) 边界线（`layoutGridRectangles` 内 `gutter > 1e-6` 才出格子）→ gutter=0 的 5×24px 用例改为断言 12 条边界线（垂直 x=0..120 步 24、水平 y 同、长度跨满对轴），新增 gutter=4 用例继续覆盖 25 个实格子（20.8px）路径；32px 密网格块同样并入边界线契约。
10. `src/fill-inspector-selects-*.test.tsx`：`PaintEditor.tsx:65` `PAINT_BLENDS` 新增 `plus-darker`/`plus-lighter`（共 20 项，`property-interface-messages.ts:1040`）→ 中英标签数组补齐两项，测试标题 18→20。
11. `src/stroke-inspector-selects-*.test.tsx:157,407`：端点标记新增 `reversed-triangle`（`Inspector.tsx:1834`，位于实心三角之后）→ 中英两处清单补 `反向三角`/`Reversed triangle`。
12. `src/inspector-misc-selects-*.test.tsx:254`：提交 `bcb349d56` 起 Sketch 档预设分类有意用 `sketchFrameCategories`（无 `plugin`，`FramePresetPanel.tsx:49`）→ Sketch 分支清单去掉 `plugin`/插件/Plugins；Figma 分支（含 plugin+archive）保持不变且通过。
13. `src/linux-image-exportrow-selects-*.test.tsx:178`：提交 `bb0f6ec37` 引入 `isPureRotatedImageTransform`（`image-editing.ts:42`），纯旋转/单位变换不再禁用「图片适应方式」，仅斜切等非轴对齐变换或平铺禁用 → 锁定夹具改用斜切矩阵 `[1,0.25,0,1,0,0]` 保持禁用断言，并新增纯旋转 `[0,1,-1,0,1,0]` 保持可用的正向断言。
14. `src/context-menu-whole-rows-2969.test.tsx:77`：右键菜单新增 `Rasterize Selection` 项（PR #5447，`canvas-menu-model.ts`）→ 计数 31→32；整行滚动几何断言全部保持。
15. `src/parity-proto-dev-*.test.tsx:712`：Sketch 导出行 AVIF 现按 `supportsAvifEncode()` 门控（`layer-export-choices.ts:32`，jsdom 无法编码 AVIF）→ 断言改为双向：`('png')` 不含 avif（fail closed）、`('avif')` 含 avif（已设为当前值时保留）、Figma 侧不变。
16. `src/plugins/plugin-codegen-select-5659.test.tsx:37`：PR #5768（提交 `8bdb01f5e`）在声明多语言时新增「Code generation language」下拉 → 计数 2→3，新增语言选择器断言（选项 css/html、默认 css），unit 选择改为按标签定位，不再依赖下标。
17. `src/plugins/plugin-ui-2168.test.tsx:139,183`：#5422 隔离后 Sketch 插件包仅在 Sketch 档运行（`PluginPanel.tsx:1808`）→ 两个 Sketch 插件用例开头设 `uiMode: 'sketch'`；同测试后半段的 Figma 参数表单用例改为重新挂载面板并切回 `uiMode: 'figma'`（面板会话内热切换会保留 sketch 目录状态，重挂载是确定性路径）。
18. `design-studio/crates/design-kernel/tests/sketch_gradient_borders.rs:191`：`pdf_export.rs` 的 `gradient_borders` 按描边逐项生成（`pdf_export.rs:1029-1047`），多条含感知渐变的叠层描边已支持导出（对照 `pdf_export/tests.rs:1979` 兄弟描边用例）→ `unwrap_err()` 改为断言成功且 PDF 恰好含 2 个 form XObject 调用（`" Do\n"` ×2）与 2 个 `/SMask` 透明组；同测试内 dashed（`pdf_gradient.rs` `!s.dash.is_empty()`→None）与半透明（`layer_opacity != 1.`）拒绝断言经核实仍有效，保持不变。

未发现「产品缺陷被测试掩盖」的情况：以上每一条都在当前源码找到有意的实现或提交记录。

## 验证证据

- 基线（未改动的 `origin/main` worktree，`--maxWorkers=2`）：17 个测试文件中 16 个失败，共 25 个失败用例；`figma-view-tools.test.tsx` 本机通过。
- 修后逐文件重跑：全部 17 个文件通过（44 + 50 + 34 = 128 用例，0 失败）。
- `bun x tsc --noEmit`（frontend/design-client）：通过。
- `node scripts/check-repo-contracts.mjs`：通过（0 violations）。
- `node scripts/check-ratchets.mjs`：通过（15 ratchets held or fell）。
- `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -j 4 -p futureox-design-kernel --test suite_sketch_1`：218 通过 / 2 失败 / 23 忽略。2 个失败为 `sketch_image_adjust_3646::*`（`NotAZip("canvas.fig marker missing")`），在未改动基线上同样失败，属既有失败、不在本议题 B 部分范围；`sketch_gradient_borders` 目标用例修后通过。

统计：Vitest 通过 128、失败 0、跳过 0；Rust 定向目标通过 4/4（过滤运行）与整套 218 通过 / 2 既有失败 / 23 忽略；tsc 通过；仓库契约与 ratchet 通过。

## 未验证范围（如实陈述）

- 全部断言同步仅在 jsdom/headless Vitest 与 Rust `desktop-dev` 测试进程中验证，未运行真实 Electron 实窗、GPU、Linux/Windows 或真实文档对照。
- `figma-view-tools.test.tsx` 的「缩放输入在真实实窗已验证」沿用 issue 作者的实窗记录，本机仅能确认 jsdom 通过。
- `suite_sketch_1` 中 `sketch_image_adjust_3646` 两项既有失败未处理（不属本议题范围，失败集合未扩大）。
- 未运行完整的 `bun run test`（全部前端套件）——仅运行了涉及的 17 个文件与仓库级检查。
