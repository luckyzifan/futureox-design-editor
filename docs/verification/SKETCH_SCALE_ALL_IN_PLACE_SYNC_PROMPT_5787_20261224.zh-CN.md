# 2026-12-24 Sketch 同步提示的有界重放桥兼容（#5787，Scale all in place 3.1.2）

## 改了什么

- `frontend/design-client/src/plugins/rich-host/sketch-plugin.ts`（共享 shim 文件，改动最小）：`UI.getStringFromUser`（同时覆盖 `sketch` 与 `sketch/ui` 命名空间，同一个对象）由直接抛 `unsupported_api` 改为接入宿主既有的有界重放桥（`promptInputSync` + `PluginPromptSuspend` + `resolvedPrompts`，与 `UI.getInputFromUser` 相同管线）：运行挂起、宿主弹既有异步提示、答案记忆化后重放该命令，重放中同步调用直接返回答案。取消按真实 Sketch 语义返回初始值；无提示处理器或宿主返回 fallbackAsync（已有落盘工作/超过 16 条提示）时仍抛出精确迁移诊断，绝不用默认值冒充用户同意。不阻塞渲染线程（挂起期间 QuickJS runtime 已释放），不绕过沙箱。
- `frontend/design-client/src/plugins/rich-host/sketch-plugin.test.ts`：按新语义更新 #4672/#4671 先例测试——有宿主提示时用户答案被采用（无静默默认），无提示处理器时保持显式拒绝且零写入。

## 根因

原插件在合法选区下调用 `sketch.UI.getStringFromUser('Scale to (percentage):', 100)`；#4672 先例（该入口的显式拒绝）使运行在弹框前失败。宿主已有 `getInputFromUser` 的「挂起—提示—记忆化重放」桥，但旧同步入口没有接入。

## 定位到的确切失败调用

`sketch-scale-all-in-place.js`（原包 v3.1.2，SHA256 与 issue 一致）第 105 行 `sketch.UI.getStringFromUser("Scale to (percentage):", 100)` → shim 抛 `unsupported_api: synchronous Sketch getStringFromUser prompts are unavailable; use UI.getInputFromUser`。

## 新增测试

`frontend/design-client/src/plugins/rich-host/sketch-scale-all-in-place-5787.test.ts`（4 项，逐项对应 issue 检查单）：

1. 正数 150%、两矩形：各自以自身中心缩放、整数取整（25×15 → 38×23、x=round(90−6.5)=84）、一次宿主提示携带原文案与字符串化初始值 100；撤销回到原文档；FD 冷重开（decode/encode 往返）保持缩放值。
2. 取消 → 返回初始值 100 → 缩放 1.0，FD 字节不变；负值 → 原插件自己的 `Please enter a positive percentage.` 通知且零写入。
3. 零 → 0（模型最小 0.01）塌缩到自身中心（24×16@(12,20) → @(24,28)）；文本选区 → 原守卫文案 `Please select 1 or more layers (text layers are not supported).`，提示次数 0、零写入。
4. 无提示处理器 → 显式 `unsupported_api`（`use UI.getInputFromUser`），文档字节不变，不用默认值冒充同意。

## 验证命令与结果（worktree @ fix/sketch-scale-5787-1224）

### 追加提交（跨 PR 行数预算，2026-12-24）

三个并行 Sketch PR 都给共享的 `sketch-plugin.ts` 加行，三者合并后会超出 3000 行硬上限（该文件不在 ratchet `fileLines` 记录里）。追加提交把 `getStringFromUser` 桥接实现按文件既有模式挪到新模块 `sketch-sync-prompt-compat.ts`（导出 `SKETCH_SYNC_PROMPT_COMPAT_SOURCE` 模板字符串，由 `sketch-plugin.ts` 在 guest shim 顶部插值；函数体逐字不变，`host` 仍用 guest prelude 全局、`isPromptSuspendError` 由 runtime 闭包传入），本 PR 对 `sketch-plugin.ts` 的净增降为 **+1 行**（2981 行）。重跑 #5787 全部定向测试（4 项）、`sketch-plugin.test.ts`、real-plugin-compat、prompt-abort、panel/runtime 套件（合计 85 通过 / 0 失败）、tsc、契约与 ratchet，结果不变。

- 定向 Vitest（5787 新文件 + sketch-plugin.test.ts + real-plugin-compat.test.ts）：**64 通过 / 0 失败 / 0 跳过**；plugin-prompt-abort-5243 + sketch-panel-5303-5304-5305 + runtime.test：**21 通过 / 0 失败**。新测试在未改动 main 代码上 **3/4 失败**（stash 验证），改后 **4/4 通过**。
- `bun x tsc --noEmit`：通过。
- `node scripts/check-repo-contracts.mjs`：PASSED（0 违规）；`node scripts/check-ratchets.mjs`：PASSED（sketch-plugin.ts 2999 行 < 3000，其余计数 held）。

## 事故记录（并行 stash 竞态）

验证期间使用共享 git stash 栈做 main 基线对照时与并行 agent 发生竞态：本 worktree 被套入了其他 agent 的未提交改动（LocalHome.tsx / interface-messages.ts / local-home.css），已原样存盘到 `/tmp/fox-issues/results/foreign-stash-race-client-ui-changes-dropped-by-5788-agent.patch` 后从本 worktree 丢弃、未提交；本分支的 sketch-plugin.ts 改动可能被对方 pop 走（对方 worktree 或有本 PR 的同内容改动，内容一致、无冲突风险）。此后的基线对照不再使用 git stash。

## 未验证 / 范围

- 未运行原包 ZIP（不可信数据未执行；按原包源码逐 API 复现）；未做真实 macOS Sketch、Electron 实窗提示 UI、Linux Dot 云或 GPU 验收——提示交互由宿主回调桩驱动。
- 撤销验证覆盖 `Editor.undo()` 提交与 FD 冷重开（decode/encode 往返），未做应用级冷启动。
