# Sketch Run Script 弹窗与运行器五缺陷修复（#5976）

日期：2026-12-24
基线：`origin/main` @ `59c464799624a04f50a2907ec23a6a6cbfdb1644`（隔离 worktree `fix/sketch-run-script-5976-1224`）
环境：macOS arm64 · Bun 1.5.0 · Vitest 5.1.2 · jsdom 26.1.0（`Editor`/WASM 真实编辑内核，QuickJS host 运行时；非真实 Electron 窗口）

## 改动

1. `SketchRunScriptDialog.tsx`
   - 运行结束后读取 `session.logs`，在弹窗内展示有界（最多 80 行、每行 240 字符）且由 React 文本转义的「控制台输出」区域，支持复制与清空。
   - 为 `openPlugin` 传入 `signal`、`isModeCurrent`、`onPromptInput`、`locale`、`systemFonts`、`storageScope`；运行中提供「停止」按钮，点击「停止」、切换布局或卸载时立即 `AbortController.abort()`，中止运行时并丢弃未提交状态；迟到的 Promise 不再写状态或画布。
   - 通过现有 `PluginPromptDialog` 与 `onPromptInput` 桥接 `require('sketch/ui').getInputFromUser`，支持确认/取消及 Escape 优先取消输入提示。
   - 接入 `useModalOwnership` / `useModalEscape`：运行按钮禁用导致焦点掉到 `BODY` 时仍把焦点拉回弹窗，运行结束后从 `BODY` 按 Escape 也能关闭且恢复打开前焦点。
   - 接入稳定存储作用域 `local.sketch.run-script`；持久化编辑草稿（有界、存储失败保持内存可用）。
2. `sketch-run-script-source.ts`（新增）
   - 非 `onRun` 脚本包进异步入口：支持顶层 `await`，兼容 `module.exports = function () {}`、`module.exports = { onRun }`、`exports.onRun = ...` 调用语义；保留已有 `onRun` 声明脚本的插件运行时直接导出路径。
3. `sketch-run-script-storage.ts`（新增）
   - 固定 Run Script 插件 ID 与存储作用域、草稿读写及 localStorage 清理：只删除旧版内容哈希作用域 `futureox.plugin.clientStorage.v2:pkg%3A<40 hex>%3Alocal.sketch.run-script`。
4. `sketch-run-script-5976.test.tsx`（新增）
   - 7 个聚焦回归：日志展示/转义/复制/清空、Stop 中止且延迟定时器不提交、切回 Figma 布局卸载即中止且无迟到提交、脚本改字后配置保持且旧键清理、草稿关闭重开保留、`module.exports`/`exports.onRun`/顶层 `await`、`getInputFromUser` 提示桥、运行中焦点陷阱与 Escape 关闭。

## 验证证据

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 新增聚焦回归（修复前，未改动 `main` 仅保留新增测试） | `(cd frontend/design-client && bun run test --maxWorkers=1 src/sketch-run-script-5976.test.tsx)` | **0/7 通过（7 失败）**：日志缺失、无 Stop、旧键未清理、`module.exports` 未执行、无 prompt 弹窗、运行中无焦点回收 |
| 新增聚焦回归（修复后） | `(cd frontend/design-client && bun run test --maxWorkers=1 src/sketch-run-script-5976.test.tsx)` | **7 tests passed / 1 file passed** |
| 既有相关插件/布局/对话框回归（修复前基线） | `(cd frontend/design-client && bun run test --maxWorkers=1 src/sketch-plugin-actions-4754.test.tsx src/ui-mode-isolation-5257.test.tsx src/plugins/plugin-layout-isolation-5422.test.tsx src/plugins/rich-host/sketch-plugin.test.ts src/plugins/rich-host/sketch-plugins-5017-5028.test.ts)` | **5 files passed；47 tests passed** |
| 同一批既有回归（修复后） | 同上命令 | **5 files passed；47 tests passed** |
| 客户端类型检查 | `(cd frontend/design-client && bun x tsc --noEmit)` | **通过（0 错误）** |
| 仓库契约 | `node scripts/check-repo-contracts.mjs` | **PASSED（0 violations）** |
| 棘轮与行数预算 | `node scripts/check-ratchets.mjs` | **PASSED（15 ratchets held or fell，file line budgets respected）** |

## 未验证 / 不声称

- 未运行真实 Electron 桌面窗口/打包版，未实测真实 Chromium 中按钮禁用后的焦点转移、真实系统剪贴板复制或原生菜单入口；只验证了 jsdom + 真实 QuickJS/Editor 内核行为，不能替代实窗验收。
- 未运行整窗 Electron、GPU/WebGPU/Metal、Rust/WASM 全量测试或客户端全量测试套件。
- 本机无 Sketch.app / Figma.app / `sketchtool`，未做与原生 Sketch/Figma 对照；未验证 Linux/Windows/Android/iOS。
- 未实现已保存脚本列表 UI（现有仓库无同类列表模式）；仅保留草稿持久化、稳定 `sketch/settings` 存储作用域和旧孤立键清理。
- 日志在正常结束（含关闭插件）后展示；若脚本异常抛错或中止，运行时当前不返回 `session.logs`，不会显示异常前日志。
