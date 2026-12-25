# 2026-12-24 Sketch 原生框架加载 fail-closed（#5785，A Lion 0.1.1）

## 改了什么

- `frontend/design-client/src/plugins/rich-host/sketch-plugin.ts`：`Mocha.sharedRuntime().loadFrameworkWithName_inDirectory` 由静默返回 `true`（假装加载成功）改为抛出结构化 `unsupported_api` 错误，明确说明本隔离宿主不支持原生框架加载、包内 macOS Mach-O 二进制永远不会被执行，并给出受限本地 JS 适配的迁移方向；错误消息包含框架名。`context.plugin.url()` 新增为只读虚拟 bundle 根 URL（`Contents`），使 A Lion 原脚本 catch 块中的 `NSBundle.bundleWithURL(context.plugin.url()).resourceURL().path()` 参数链能求值到真正的框架加载入口。
- `frontend/design-client/src/plugins/rich-host/sketch-guest-foundation.ts`：`NSBundle.mainBundle()` 补 `resourceURL()`（虚拟 `Contents/Resources` URL 元数据，与既有 `resourcePath()` 一致）与 `bundlePath()`。均为只读路径元数据，不加载、不执行任何东西。

## 根因

原脚本先调用 `AlignTo.go(context)`（原生框架注册的全局，本宿主不存在，抛错并被 try 捕获），随后在 catch 中调用 `Mocha.sharedRuntime().loadFrameworkWithName_inDirectory(...)`。旧 shim 对该调用静默返回 `true`，随后 `AlignTo.go` 再次以裸 `TypeError: not a function` 失败，用户只能看到含糊错误。旧 shim 中 `context.plugin.url` 与 `NSBundle...resourceURL` 亦缺失，会在到达框架入口前抛同类含糊错误。

## 定位到的确切失败调用

`script.js`（原包逐字）catch 块中 `Mocha.sharedRuntime().loadFrameworkWithName_inDirectory('AlignTo', ...)`——本宿主对该入口返回 `true` 后，第二次 `AlignTo.go(context)` 抛 `TypeError`（surface 为 `PluginApiError: not a function`）。

## 新增测试

`frontend/design-client/src/plugins/rich-host/sketch-native-framework-5785.test.ts`（3 项）：

1. 原包逐字 `go` 脚本以 `AlignTo_Main` 命令运行 → 拒绝并匹配 `unsupported_api` + `Native framework loading is not supported…loadFrameworkWithName_inDirectory("AlignTo")`，文档字节不变；该测试在未改动的 main 代码上失败（stash 验证 2/3 失败）、改后通过。
2. 直接调用 shim 入口（含存在性检查）→ 精确消息含框架名与 `never executed here`；main 上失败、改后通过。
3. `Mocha.sharedRuntime()` 作为惰性 runtime 令牌（`MOStruct.structureWithName_memberNames_runtime`）保持可用，证明仅框架加载被拒。

## 验证命令与结果（worktree @ fix/sketch-a-lion-5785-1224）

- `bun run test --maxWorkers=2 src/plugins/rich-host/sketch-native-framework-5785.test.ts src/plugins/rich-host/sketch-plugin.test.ts src/plugins/rich-host/real-plugin-compat.test.ts`：62 通过 / 0 失败 / 0 跳过（main 基线 68 通过 / 0 失败，两文件集合一致；新测试文件在 main 代码上 2/3 失败，改后 3/3 通过）。
- `bun x tsc --noEmit`：通过（0 错误）。
- `bun run test:render-contracts`：132 通过 / 0 失败。
- `node scripts/check-repo-contracts.mjs`：PASSED（0 违规）。
- `node scripts/check-ratchets.mjs`：PASSED（15 项 held，文件行预算合规；sketch-plugin.ts 2986 行 < 3000）。

## 未验证 / 范围

- 未运行真实原包 ZIP（不可信数据，仅按规程读取并以内联脚本复现同一 API 调用模式）；未做真实 macOS Sketch、Electron 实窗、Linux Dot 云或对齐功能等价实现——后者属 issue 的可选项，本 PR 未实现「对齐到关键对象」等价功能。
- Startup / SelectionChanged action 路径：本宿主对 A Lion 这类 action-only 声明按 listener 准入处理、不自动启动，二者与本命令共用同一 `go` 处理函数，失败调用相同；未单独跑 action 分发。
- 原生二进制按仓库原则从未被执行。
