# 2026-12-24 本地自动化与 MCP 安全策略修复（#5978）

- **基线**：`origin/main @ 59c464799624a04f50a2907ec23a6a6cbfdb1644`，隔离 worktree 分支 `fix/automation-policy-5978-1224`
- **平台**：macOS arm64（jsdom 单测 + Node 宿主模块测试；未启动真实 Electron）

## 修复内容

- **Figma 开发模式只读豁免改为宿主操作类型白名单**：新增 `editor-mutation-policy.ts`，`Editor.change` 只接受内部代码传入的 `dev-status` / `annotation` / `comment` 操作类型，且标签必须与该类型匹配；移除 `FIGMA_DEV_ALLOWED_LABELS` 字符串放行。`batch.apply` 的调用方 `params.label`、自动化历史条目和伪造标签不再能写入或绕过撤销/重做门禁。DevInspector、ReviewsPanel、dev-status、utility-tools 的合法标注/评论/交付状态调用统一走受信任辅助函数，并在历史记录中保留对应豁免。
- **AutomationPanel 保留天数与错误脱敏**：输入上限与后端 IPC/SQLite 统一为 `1–90`（`min=1 max=90 step=1`），保存前本地校验并显示本地化「保留天数必须是 1–90 的整数」；原始 Electron IPC 包装与 `Invalid automation preferences` 等后端文本不再直接显示，改为本地化提示。`task()` 支持取消竞态并静默抑制主动取消，异步操作在恢复前检查中止信号，不再写入过期结果。
- **首页隔离与 Linux Sketch 菜单**：`showHome` 期间不挂载桌面自动化桥、不注册隐藏文档，禁用并关闭残留 `automation-settings` 弹窗；Linux Sketch 应用菜单在插件/MCP 分组补上 `automation-settings`（`app-menu-bar.ts` 与 `linuxCommandMenu` 的惰性模板行保持一致）。
- **`workspace.open` / `workspace.restore` 会话切换回报协议**：导航成功后返回新编辑器会话的 `sessionContext`，渲染桥不中止自己的导航请求但严格校验新会话/文档/修订；`workspace-automation.mjs` 用新上下文生成响应；主进程自动化桥在收到新会话注册后立即撤销旧授权、阻止新请求，仅保留该导航回复刷新完成后再关闭连接。确认框中的工作区文档名同步清洗控制符与 BiDi 覆盖/隔离符。
- **`plugin.run` / `use_figma` 边界**：`plugin.run` 在启动 QuickJS 前检查活动手势、未提交输入与 busy 状态；`use_figma` 增加同样的内部守卫，并使用每次运行独立的 `memoryPluginStorage()`，不再把 `clientStorage.setAsync` 写入页面 `localStorage` 或跨脚本哈希持久化。`figma.afterEnable()` 更新发布状态后触发 `onChange()` 通知。

## 验证命令与结果

- 客户端类型检查：`cd frontend/design-client && bun x tsc --noEmit` — **通过**
- 客户端定向 Vitest（`--maxWorkers=1`，覆盖 #5978 新回归与相关自动化/UI/菜单用例，共 16 个文件）：**16 files / 125 tests 通过**。包含：
  - `src/automation/automation-policy-5978.test.ts`（4）
  - `src/automation/bridge.test.ts`（27）
  - `src/automation/workspace-bridge.test.ts`
  - `src/figma-dev-readonly.test.ts`
  - `src/plugins/use-figma.test.ts`
  - `src/AutomationPanel.test.tsx`、`src/automation-panel-5978.test.tsx`
  - `src/sketch-plugin-actions-4754.test.tsx`、`src/linux-desktop-shell-3399-3430.test.tsx`
  - `src/dev-status.test.tsx`、`src/devmode-4445-4446.test.tsx`、`src/wave3c-history-reviews-2165.test.tsx`、`src/automation/figma-compatibility.test.ts`、`src/automation/core.test.ts`、`src/automation/permissions.test.ts`、`src/automation/workspace-session.test.ts`
- 桌面宿主语法检查：`cd frontend/design-desktop && bun run build:host` — **通过**（209 个模块）
- 桌面宿主 Node 定向测试（13 个文件：自动化桥/套接字/存储、工作区自动化、Figma MCP、Figma/Sketch/Linux 菜单）：**84 通过，1 跳过，0 失败**（跳过项为需要 `FUTUREOX_BACKEND_TEST_BINARY` 的真实 SQLite 持久化测试）
- 仓库合约：`node scripts/check-repo-contracts.mjs` — **通过（0 violations）**
- 行数/债务 ratchet：`node scripts/check-ratchets.mjs` — **通过**（15 项全部 held；`App.tsx` 4302 行、`engine.ts` 5296 行均未增长）
- 脚本测试：`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` — **45 通过，0 失败**
- 未改 Rust：未运行 `cargo`，也未重编 WASM。

## 既有失败与基线对照

- **main 上复现的新回归**：在未修改的 `origin/main` 上先运行新增 `automation-policy-5978.test.ts` 的 2 个 Dev Mode 绕过用例，结果为 **2 失败**；新增 `use-figma.test.ts` 与 `bridge.test.ts` 的 `plugin.run` 围栏/存储用例在改动前也为 **2 失败**。修复后全部通过。
- `src/localization-structure-alignment.test.ts` 的 Linux 菜单标签一致性测试在基线上已有多处既有标签失配（`appearance-*`、部分 Object/Text 条目等共 34 条），与本 issue 无关；本次新增的 Sketch `automation-settings` 菜单项已与原生模板同步，不在失败列表中。
- `src/automation/workspace-import-copy.test.ts` 与 `workspace-fig-import-copy.test.ts` 的 3 个字体夹具用例因本机缺少 Python ≥3.10 / fonttools 失败，属于既有环境依赖失败，与本次改动无关。

## 未验证范围

- 未启动真实 Electron 窗口验证 Dev Mode 只读实窗、AutomationPanel 原生 IPC 错误展示、真实操作系统原生菜单或图钉拖拽。
- 未运行真实 SQLite 后端 sidecar（`FUTUREOX_BACKEND_TEST_BINARY` 未设置，相关测试跳过）；Rust `automation.rs` 未改动。
- 未验证 Linux/Windows 实机原生菜单、未做 GPU/渲染验收（本 issue 不涉及渲染输出）。
