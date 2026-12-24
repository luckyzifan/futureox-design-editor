# 自定义快捷键方案隔离、保留键、全部重置与报错修正 · 2026-12-24

**结论**　基于 `origin/main` `59c464799624a04f50a2907ec23a6a6cbfdb1644` 的隔离分支 `fix/shortcut-profile-5943-1224`，修复 #5943 的 5 项自定义快捷键设置缺陷：覆盖表按 `figma` / `sketch` 方案分槽位持久化并兼容迁移旧扁平数据；补齐原生窗口/标签/系统保留键及本地化冲突来源；设置面板新增「重置全部快捷键」并接入 `resetAllShortcutOverrides()`；录制到当前方案默认键时清除冗余覆盖；`⌘Enter` 区分不支持主键错误与缺少修饰键错误。仅修改客户端 TypeScript 与测试，不改渲染、导出、GPU、桌面宿主协议或 Rust 内核。

## 根因与改动

- [`shortcut-overrides.ts`](../../frontend/design-client/src/shortcut-overrides.ts)（新增）：定义按方案分槽位的 `ShortcutOverridesByScheme = { figma, sketch }` 类型与 `shortcutSchemeForProfile` / `shortcutSchemeForUiMode` / `shortcutOverridesForScheme` / `shortcutOverridesForProfile` / `withShortcutOverrides` 纯函数。
- [`interface-preference.ts`](../../frontend/design-client/src/interface-preference.ts)：持久化字段 `shortcutOverrides` 改为 `{ figma: Record, sketch: Record }`；旧版扁平 `shortcutOverrides` 在 `sanitize` 时整体迁移到当时 `uiMode` 对应的单一方案槽位（不复制到两个方案，避免把 Figma 中的自定义键带入 Sketch 默认键冲突）。每个槽位仍限制 256 项并逐项校验合法组合键。
- [`shortcut-profiles.ts`](../../frontend/design-client/src/shortcut-profiles.ts)：`shortcutBindings()` 按当前 `profile` 只读取对应方案槽位，并增加可选第二参数以便在不改动持久化状态的情况下计算某交互上下文下的默认绑定（用于默认键自录判定）；缓存键同步使用当前槽位覆盖签名。
- [`shortcut-customization.ts`](../../frontend/design-client/src/shortcut-customization.ts)：
  - `applyShortcutOverride` / `resetShortcutOverride` 只读写当前 `context.profile` 对应方案槽位；`resetAllShortcutOverrides` 清空全部方案。
  - 录制组合等于该命令在当前上下文中的任一默认绑定（规范化修饰键后比较）时删除覆盖项而不写入冗余覆盖。
  - 保留键清单补齐：`Mod+Shift+W`（关闭窗口，全平台）、`Mod+Shift+T`（重新打开关闭的标签页）、Sketch `Mod+Shift+O`（打开文档）、Sketch `Ctrl+1/2`（画布/资源视图，非 macOS 仅 Sketch；macOS 所有布局）、`Alt+F4`（非 macOS 关闭窗口）、`F11`（非 macOS 全屏）以及 macOS `Mod+Shift+Q`、`Mod+Alt+H`、`Mod+Ctrl+F`、`Mod+Ctrl+Q`；未占用的既有 Figma/Sketch 默认键（如 `Mod+Shift+P`、非 macOS Figma 的 `Mod+1/2`）保持可用，并补充中英文冲突来源标签。
  - 新增 `recordShortcutComboDetailed()`，返回 `modifier` / `unsupported-key`（含按键名）/ `ignored` / `ok`；保留 `recordShortcutCombo()` 返回 `string | undefined` 的兼容包装。
- [`KeyboardProfileSettings.tsx`](../../frontend/design-client/src/KeyboardProfileSettings.tsx)：读取当前方案覆盖；Sketch 命令栏覆盖更新限定当前槽位；新增 `data-testid="shortcut-reset-all"` 的「重置全部快捷键 / Reset all shortcuts」按钮（无覆盖时也可点击，点击清空两个方案并退出录制）；单行重置传入当前上下文；渲染 `unsupportedKey` 本地化文案（中文 `${key} 不可作为自定义快捷键主键。`，英文 `${key} cannot be used as the main key of a custom shortcut.`）。
- [`App.tsx`](../../frontend/design-client/src/App.tsx) / [`all-assets-shortcut.ts`](../../frontend/design-client/src/all-assets-shortcut.ts)：桌面宿主仍接收扁平覆盖表，但发送/判定时取当前快捷键方案槽位；`App.tsx` 维持原 4302 行预算。
- 测试更新：新增 [`shortcut-profile-5943.test.tsx`](../../frontend/design-client/src/shortcut-profile-5943.test.tsx) 覆盖 5 项缺陷（方案隔离、旧扁平迁移、保留键与 UI 冲突提示、重置全部按钮、自录默认清除自定义标记、`⌘Enter` 中英文报错）；同步既有测试对分槽位持久化的断言/夹具（`shortcut-dom.test.tsx`、`sketch-shortcuts-5155.test.tsx`、`shortcut-profiles.test.ts`、`sketch-hold-shortcut.test.ts`、`linux-desktop-shell-3399-3430.test.tsx`、`layout-switch-5258.test.tsx`）。

## 验证（真实命令与结果）

基线未改动 `origin/main` @ `59c464799`（macOS arm64，Vitest `--maxWorkers=1`）：

- 新增 `src/shortcut-profile-5943.test.tsx`：**6 failed / 0 passed**（6 项缺陷全部复现失败）。
- 相关既有 6 个测试文件 `src/shortcut-profiles.test.ts`、`src/shortcut-dom.test.tsx`、`src/sketch-shortcuts-5155.test.tsx`、`src/issues-5047-5051-5052-5064.test.tsx`、`src/sketch-hold-shortcut.test.ts`、`src/open-issues-4962-4988.test.ts`：**6 files / 128 passed**。

修改后：

- `cd frontend/design-client && bun run test --maxWorkers=1 src/shortcut-profile-5943.test.tsx src/shortcut-profiles.test.ts src/shortcut-dom.test.tsx src/sketch-shortcuts-5155.test.tsx src/issues-5047-5051-5052-5064.test.tsx src/sketch-hold-shortcut.test.ts src/open-issues-4962-4988.test.ts src/all-assets-plan.test.ts src/layout-switch-5258.test.tsx src/wave2c-layout-color-home.test.tsx src/SettingsDialog.test.tsx src/shortcut-reference-selects-3510-3511.test.tsx src/sketch-shortcuts-4802.test.tsx`：**13 files / 187 passed**。
- 追加定向：`linux-desktop-shell-3399-3430.test.tsx -t "#5155.3"`：**1 passed / 11 skipped**；`settings-linux-3308-3369.test.tsx`、`settings-locale.test.tsx`、`sketch-shortcuts-5155.test.tsx`：**3 files / 20 passed**。
- `cd frontend/design-client && bun x tsc --noEmit`：**通过（无输出）**。
- `node scripts/check-repo-contracts.mjs`：**PASSED（0 violations）**。
- `node scripts/check-ratchets.mjs`：**PASSED（15 ratchets held or fell，文件行数预算满足）**；`App.tsx` 仍为 4302 行。
- 注：首次运行 ratchet 因新增测试使用 `vi.stubGlobal` 令 `test-vi-stub-global` 2063→2064 而失败，已改为直接设置 `IS_REACT_ACT_ENVIRONMENT`，重跑后 15 项全部 held。

## 未验证范围

- 未在真实 Electron 窗口、真实系统级快捷键（macOS/Windows/Linux 原生菜单与窗口快捷键）、Sketch/Figma 原生应用或真实 GPU 上验证；仅做 Node/jsdom/Vitest 组件与解析器级验证。
- 未运行完整 `frontend/design-client` 全量测试、`test:render-contracts` / `test:renderer-contracts` / `test:node-entries`、桌面宿主测试、MCP 测试、Rust/WASM 构建；本次未改 Rust/WASM 或渲染输出。
- 方案切换时的真实桌面宿主菜单同步（`setShortcutOverrides`）仅通过单元测试与 `layout-switch-5258` 同步测试验证；未在 Electron 实窗中核对菜单加速键更新后行为。
- 旧扁平覆盖仅按保存时 `uiMode` 迁移到单一槽位；若历史上跨布局覆盖已与目标布局默认键冲突（例如在 Sketch 布局保存了此前在 Figma 布局设置的 `duplicate=Mod+Shift+P`），迁移不会自动重新归类到另一方案，需用户在设置中重新录制或重置；未新增跨方案自动冲突迁移。
