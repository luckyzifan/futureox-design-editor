# Figma UI3 全量布局紧凑化、样式修复与桌面原生菜单对齐验证报告（2026-12-01）

## 1. 背景与目标

针对 `bb31e4168` 基线在真实 macOS Electron 桌面窗口（`1440 × 900`、`DPR = 2`、WebGPU 硬件渲染）下与 Figma Desktop / Web UI3 对照暴露的全部 P0 / P1 / P2 差距，完成结构收敛、样式修复、桌面原生菜单对齐与真窗复测闭环。

## 2. 修复范围清单

### 2.1 P0：真窗样式破损与文本截断修复
- **多选布尔运算菜单字号失控修复**：在 `frontend/design-client/src/figma-editor-workspace.css` 中提升 `.editor-shell[data-ui-mode="figma"] .properties-content .panel-tabs .multi-boolean-menu button` 选择器权重并锁定 `font-size: 11px`、`font-weight: 500`，消除继承 `.panel-tabs button` 的 `20px` 粗体裁切问题。
- **资源面板组件集双列变体卡片防溢出**：在 `AssetsPanel.tsx` 中剥离组件集内变体卡片重复的组名前缀（如 `Button / Primary` 展示为 `◇ Primary`，完整名称保留于 `aria-label` 与 `title`），并在 CSS 中为 `.component-set-variants > .component-asset` 与 `.component-asset-meta strong/small` 增加 `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`。
- **窄数值框前缀截断消除**：在 `MixedNumberField.tsx`、`MultiSelectionInspector.tsx`、`LayoutPanel.tsx`、`Inspector.tsx`、`TextStylePanel.tsx`、`StrokeProfilePanel.tsx` 中支持紧凑图标/短标签前缀（`∠`、`⇳`、`↵`、`T/R/B/L`、`上/右/下/左`、`Wt/Sz`、`↕`、`|A|`、`Miter`），消除 `Wrap ...`、`Top p...`、`Botto...`、`透...` 截断。
- **左导航轨背景色、折行与英文徽章残留修复**：匹配 `chrome-polish.css` 媒体查询权重将 `.workspace-rail` 锁定为 `#f5f5f5`（`rgb(245, 245, 245)`）与 `54px` 紧凑轨宽，`设计助手` 与 `Variables` 单行完整显示；`ProgressiveSurface.tsx` 按语言本地化 `.kernel-status`（英文为 `WebGPU · Sharp`），并在 Figma 常态画布下隐藏非错误渲染徽章。

### 2.2 P1：右侧检查器（Inspector）信息密度对齐 Figma UI3
- **选中头栏与 Design/Prototype 切换栏扁平化**：Figma 模式下选中头栏收敛为 `38px` 单行类型标题（`Rectangle` / `Frame` / `Text`），`Design | Prototype` 改为无阴影 `#f5f5f5` 胶囊激活态，右上角第 1 行左侧补齐本地身份头像。
- **约束控件去重与折叠**：在 `Position` 分区通过 `<details class="figma-constraints-disclosure">` 按需展开十字约束盒与水平/垂直下拉框，并在 `LayoutPanel.tsx` 内抑制重复渲染的第二份 `Parent frame constraints`。
- **外观（Appearance）单行两列合并**：通过 `CornerRadiusFields` 的 `leadingField` 将 `[◐ 不透明度]`、`[⌜ 圆角]` 与 `[⊞ 独立圆角开关]` 合并至同一行（`.figma-appearance-row`），混合模式与圆角平滑收进折叠项。
- **填充与描边（Fill & Stroke）无框单行化**：`StylePropertyRow.tsx` 新增 `figmaFlat` 扁平模式（保留 `.property-card` 语义类名兼容历史操作流契约，视觉上去除外框卡片与 `Fill1`/`Stroke1` 标题，删除按钮改为 `−`）；描边主视图仅保留 `[位置] [≡ 粗细]` 双列，端点/连接/斜接限制（带 `Miter` 标签）/虚线/单边权重收进 `<details class="figma-stroke-advanced">`。
- **效果（Effects）、自动布局与文字排版紧凑化**：`Effects` 标题栏内联 `∷` 共享样式触发器与紧凑 `+` 添加控件；自动布局将九宫格对齐盘与间距框并排、尺寸模式双列化并折叠次级排列下拉；文字排版将 `[字重] [字号]`、`[行高] [字间距]`、`[水平对齐图标组] [垂直对齐]` 双列/单行化，并将字体导入与管理面板收进 `<details class="figma-type-advanced">`。

### 2.3 P2：工作区外壳、浮动工具栏、画布浮层与桌面原生菜单对齐
- **顶栏标签化与单点侧栏折叠**：Figma 模式下顶栏改为 `#f5f5f5` 文档标签栏（激活标签 `#ffffff`），收起冗余品牌文字/保存长句/设置文字；界面折叠按钮 `[◧]` 唯一归位至左栏顶部 `.layers-document-title` 文档名右侧；`PageList` 在导航轨模式下默认展开显示页面列表。
- **画布净空与底部浮动工具栏瘦身**：画布左右边缘 `.canvas-panel-toggle` 在面板展开时透明隐藏（悬停/聚焦或面板收起时显现）；浮动工具栏高度收敛至 **`40px`**（总宽由 `699px` 降至 `519px`），动效入口归入排列与编辑菜单；画布右下角新增 `32 × 32px` 圆形 `?` 键盘快捷键按钮（联动 `ShortcutReference`）。
- **Electron 原生菜单栏对齐与汉化**：Figma 模式下顶层菜单调整为 `File | Edit | View | Object | Text | Arrange | Vector | Plugins | Automation | Window | Help`（`View` 紧随 `Edit` 之后，新增 `Help > Keyboard Shortcuts / Run Command…` 并通过 `preload.cjs` 白名单透传 `shortcut-reference`）；macOS 应用菜单与窗口菜单补齐 `关于/隐藏/退出 Futureox Design` 及 `最小化/缩放/前置全部窗口` 中文翻译。

## 3. 验证命令与门禁结果

| 门禁项 | 执行命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `cd frontend/design-client && bun run typecheck` | PASS |
| 渲染与节点契约套件 | `cd frontend/design-client && bun run test:render-contracts && bun run test:renderer-contracts && bun run test:node-entries` | PASS（`50 + 55 + 131` 全绿） |
| Figma UI3 与快捷键/视图契约单测 | `node scripts/run-test.mjs -- sh -c 'cd frontend/design-client && bunx vitest run --maxWorkers=2 src/figma-ui3-parity-1527.test.tsx src/figma-chrome-shortcuts.test.tsx src/figma-view-tools.test.tsx src/chrome-acceptance.test.tsx'` | PASS（全部通过，含新增 UI3 紧凑布局/布尔字号/组件卡片/折叠入口单测） |
| 跨布局与操作流回归单测 | `node scripts/run-test.mjs -- sh -c 'cd frontend/design-client && bunx vitest run --maxWorkers=1 -t "Figma|figma|mounted App|layout" src/app-operation-flows.test.tsx'` | PASS（`22/22` 通过） |
| Electron 宿主与原生菜单测试 | `cd frontend/design-desktop && bun run build:host && node --test test/figma-menubar-1527.test.mjs test/sketch-menubar-1264.test.mjs test/preload.test.mjs test/settings-entry.test.mjs test/main.test.mjs` | PASS（`125/125` 全绿） |
| 桌面端完整构建与隔离冒烟 | `CARGO_BUILD_JOBS=4 node frontend/design-desktop/scripts/build.mjs --fast && node scripts/run-test.mjs -- node frontend/design-desktop/scripts/smoke.mjs` | PASS（`DESKTOP_SMOKE` `ready: true`、`presentationReady: true`、`sandbox: true`） |
| Electron `1440×900` 真窗实测对比 | Playwright `_electron.launch` 实测采样（单选、多选布尔下拉、自动布局、文字排版、组件集双列卡片、`.fig` 真实导入与中英原生菜单树） | PASS（`header` `#f5f5f5` `38px`、`rail` `#f5f5f5` `54px`、`floatingToolbar` `519×40px`、`helpTrigger` `32×32px`、`canvasPanelToggle` 常态 `opacity: 0`） |
