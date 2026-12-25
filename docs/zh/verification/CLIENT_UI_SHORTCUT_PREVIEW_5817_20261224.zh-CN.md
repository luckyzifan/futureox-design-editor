# 前端 UI 与快捷键/预览回归修复（#5817）· 2026-12-24

**集成结论**　分支 `fix/client-ui-5817-1224`（基线 `origin/main` `59c464799`）修复了 issue #5817 的三项客户端回归中的根因，并附带修复 #5818 B 部分清单中 `prototype-playback-shortcut.test.tsx` 起点播放用例的过期等待方式。三项回归的失败用例在未改动 main 上复现（3 个失败），修复后全部通过；`test:figma-view-tools` 中报告的 `check-figma-view-tools.ts:104` 严格模式冲突在真实有头浏览器运行中「main 复现、改后消失」，但该脚本在其之后仍因一个**与本次改动无关的既有漂移**（#4852 将悬浮 hand/zoom 组以 `false &&` 硬关闭，脚本仍要求该组）而失败，未在本 PR 处理。

## 改动

- [ShortcutReference.tsx](../../frontend/design-client/src/ShortcutReference.tsx)：`shortcutReferenceTitle` 在通用 `titles` 查找后增加 `sketchTitles` 兜底，使 `sketch-focus-layers`、`sketch-collapse-layers`、`sketch-show-comments`、`sketch-include-resolved` 这类仅存在于 Sketch 目录的命令在默认（figma）查找下不再回退成原始 slug；`titles` 补 `edit-parent-component`（编辑父组件 / Edit parent component）。局部变量 `english`/`sketch` 复用，ratchet `client-inline-locale-branch`、`client-non-null-assertion` 计数下降。
- [LocalHome.tsx](../../frontend/design-client/src/LocalHome.tsx)、[interface-messages.ts](../../frontend/design-client/src/interface-messages.ts)、[local-home.css](../../frontend/design-client/src/local-home.css)：列表空态的「新建设计」按钮改为独立契约——文案 `新建空白设计` / `New blank design`（新消息键 `newBlankDesign`）、`data-testid="home-new-design-empty"`、次要按钮样式（不再克隆主入口的 accent 填充），使 `getByRole('button', { name: '新建设计', exact: true })` 只命中主入口一个按钮。
- [SketchDesktopPreview.tsx](../../frontend/design-client/src/SketchDesktopPreview.tsx)：内联回退的 `window` 捕获阶段 `keydown` 监听在处理前先检查 `event.defaultPrevented`。同目标的 `PrototypePlayer` 捕获监听器先响应 Escape 并 `preventDefault()`，此前 `dismiss` 无视该标记再次 `close()`，导致关闭被调用两次。
- [prototype-playback-shortcut.test.tsx](../../frontend/design-client/src/prototype-playback-shortcut.test.tsx)：`oversized update` 用例的 Escape 改为可取消事件（与真实键盘输入一致，原事件不可取消导致 `preventDefault` 不生效），并断言事件被认领（`defaultPrevented`）且 `close` 恰好一次；新增 `waitForPlayer()` 用有界事件循环轮询等待 `DeferredPanel` 挂起 chunk 真正挂载后再断言（#5818 B 部分清单项），两个起点播放用例均改用。
- [issue-5817-home-new-design.test.tsx](../../frontend/design-client/src/issue-5817-home-new-design.test.tsx)：新增 jsdom 回归测试，镜像 Playwright 严格选择器契约——zh-CN 与 en 下精确同名（`新建设计`/`New design`）的按钮必须恰好一个，空态 CTA 拥有独立 testid、独立文案且点击触发 `onNew`。走共享 `test-dom` 安装器，不新增 ratchet 计数。
- [wave-b3-devmode-shortcuts-2687-2688.test.tsx](../../frontend/design-client/src/wave-b3-devmode-shortcuts-2687-2688.test.tsx)：泄漏扫描从仅 zh-CN 扩展为 zh-CN 与 en 两种界面语言下全部 profile/模式/平台/布局绑定命令，任何语言下都不允许出现原始 slug 形式的命令标题。
- 本记录及[验证索引](README.md)的一行入口。

## 证据（本机 macOS arm64，Apple M4，共享负载）

- **未改动 main 基线**（worktree 于 `59c464799`）：`bun run --cwd frontend/design-client test --maxWorkers=2 src/wave-b3-devmode-shortcuts-2687-2688.test.tsx src/prototype-playback-shortcut.test.tsx` → 3 失败 / 15 通过：泄漏扫描报出 5 个 slug（`edit-parent-component` + 4 个 sketch 命令）、起点播放用例在 `player()` 为 null 处崩溃、`oversized update` 中 `exit` 被调 2 次（期望 1）。
- **改后**：同命令 3 个文件 20/20 通过；`prototype-playback-shortcut.test.tsx` 单独连跑 3 轮均 9/9；泄漏扫描改后对未修复源码复跑确认在两种语言下都报出全部 10 条（zh/en × 5 slug），证明加强后的断言在 main 上必然失败。
- **真实有头浏览器**：`bun run --cwd frontend/design-client test:figma-view-tools`（Playwright 有头 Chromium/系统 Chrome + 本地 Vite，非 Electron 实窗）——
  - 未修复源码运行：在 `check-figma-view-tools.ts:104` 失败，报 strict mode violation：`getByRole('button', { name: '新建设计', exact: true })` 解析到 2 个元素（主入口 + 最近设计列表空态按钮），与 issue 描述一致；
  - 修复后运行：104 行通过（按钮唯一且可点击、成功进入编辑器），脚本随后失败于后续**既有**断言：`[data-testid="figma-view-tools"]` 组缺失。该组在 `AppDesignToolbar.tsx:378` 以 `false && figmaViewsFloat &&` 硬关闭（#4852 将 zoom 收进检查器/头部回退，脚本未同步），属 main 上既有漂移，被 main 上的 104 行冲突掩盖，与本次改动无关，未处理。
- **仓库级**：`node scripts/check-repo-contracts.mjs` 通过（0 违规）；`node scripts/check-ratchets.mjs` 通过（15 项 held or fell，其中 `client-inline-locale-branch`、`client-non-null-assertion` 下降；未动共享 `ratchet-baseline.json`）；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 45/45 通过；`(cd frontend/design-client && bun x tsc --noEmit)` 通过。
- **相邻回归**：`LocalHome.test.tsx`(36)、`issue-4862`(3)、`desktop-autosave-and-windows`(2)、`session-dialog-4392`(2)、`sketch-shortcuts-terms-4738-4742-4752`(4)、`issues-5047-5051-5052-5064`(9)、`sketch-shortcuts-5155`(4)、`electron-app-file-entry-boundaries`(6)、`electron-locale-viewport-entry-next`(15)、`electron-app-export-ownership-entry`(6)、`bundle-coldstart-4795`(8)、`brush-pressure-label-3588`(2)、`figma-ui3-parity-1527`(10)、`inspector-layout-parity-1907`(10)、`issue-5156-perf-hotspots`(7) 全部通过。
- **main 既有失败（补丁文件法核baseline，不属于本次改动，未修）**：`theme-hover-overlay-2734-2748.test.ts` 3 项（如断言 `PrototypePlayer.tsx` 含 `当前页 · `，HEAD 源码中不存在）、`english-terminology-1948.test.ts` 1 项（`tr()` 词条缺目录：`DesignTools/LayoutPanel/MultiSelectionInspector/SketchTemplateBrowser`）、`editor-lifecycle.test.tsx` 1 项（inspector 图像解码）、`residual-locale-205.test.tsx` 1 项（`figma-effects-menu` 选择器）——这些文件本次均未触碰，失败集合与 main 完全一致。

## 未验证范围

- 未在真实 Electron 桌面实窗中验证（`test:figma-view-tools` 是有头浏览器测量，脚本自带 `coreDesktop` 桩）；Escape 双重关闭的修复仅有 jsdom 层证据。
- `test:figma-view-tools` 整体仍红：根因是 #4852 之后脚本与产品的既有契约漂移（悬浮 hand/zoom 组硬关闭、docked zoom 菜单行为变化），需要产品/验收契约的单独决定，本 PR 只闭环了其中报告的严格模式冲突。
- 未验证 Linux/Windows、GPU、真实大文档；泄漏扫描覆盖的是标题映射逻辑，不涉及渲染。
- 并行多 agent 环境发生过一次共享 stash 竞态（本分支的三个文件改动一度被其他 agent 的 `stash pop` 套走后丢弃，已按内容重建并核对），已按调度规则停用 `git stash`；外来写入 `sketch-plugin.ts` 已还原到 HEAD 并另存补丁。
