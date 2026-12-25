# LayerRenamer 1.3 原包三条命令的受限本地支持（#5579）

日期：2026-12-24；平台：macOS 24.5.0 arm64；分支 `fix/sketch-layer-renamer-5579-1224`（叠加在 `fix/sketch-guides-5773-1224` 的 PR #5918 提交之上，基线 `origin/main` @ `59c464799`）。未重新编译 WASM（改动全部在 design-client 插件宿主 TS 层）。

## 结论

对不可信原包（leonardpauli/LayerRenamer 固定提交 `f1ba7ed`，包不入库）的探针逐层定位到每条命令的真实缺失调用（与 issue 「精确缺失调用尚待定位」对应）：

1. **第一条缺失调用（三条命令共同）**：`NSUserDefaults.standardUserDefaults().objectForKey_("…")` —— 宿主只提供 `objectForKey`，缺少 CocoaScript 下划线选择器拼写 `objectForKey_` / `setObject_forKey_`。
2. **showAlert 链路**（helpers.cocoascript）：`COSAlertWindow.layout()`、rawAlert 的 `accessoryView()`（读取型调用）、`buttons()`、按钮对象的 `setKeyEquivalentModifierMask` / `setKeyEquivalent`、MOClassDescription 的 `addInstanceMethodWithSelector_function_`（下划线拼写）、字段值包装对象上的 `split` 等 String 方法。
3. **选择命令**：层的 `select_byExtendingSelection_`（下划线拼写）、`indexOfLayer_`。
4. **大纲命令**：`NSPasteboard` 全局未定义（ReferenceError），改为显式 unsupported_api 失败关闭。
5. 另补 `NSStringFromClass`（类 token → 类名）。

实现：`sketch-plugin.ts` 补 NSUserDefaults 下划线选择器（同一 run 级内存默认值存储）、层包装器 `select_byExtendingSelection_`/`indexOfLayer_`；`sketch-guest-foundation.ts` 补 `NSStringFromClass`；`sketch-cocoa-dialog.ts` 补 COSAlertWindow `layout()`（挂到 rawAlert 的 pre-run-modal hook，修复 showAlert 直调 rawAlert.runModal 时附件视图未布局的问题）、alert 的 `accessoryView()` 双重访问器、`buttons()`（返回按钮对象并带 `count()`）、按钮 `setKeyEquivalent*` 无害 setter、`NSCommandKeyMask` 等 4 个修饰键常量、legacy 文本值的 String 方法转发、以及带尾部 Cancel 按钮的多按钮表单的取消映射；`sketch-cocoa-panel.ts` 补 `addInstanceMethodWithSelector_function_` / `addInstanceVariableWithName_typeEncoding_` 别名；`sketch-cocoa-bridge.ts` 把 `NSPasteboard` 加入显式拒绝列表（带 `generalPasteboard` 入口）。

三条命令结果：**Rename Layers**（正则 + %N 等表达式旗标）与 **Select Layers**（正则/表达式递归选择）真实生效；**Copy page outline** 在完成大纲文本生成后于系统剪贴板写入处失败关闭，错误明确指向 `NSPasteboard` 不支持（本地等价实现未做，属 issue 验收的「或清晰旧 API 错误」分支）。

## 实测证据

- `bun run test --maxWorkers=1 src/plugins/rich-host/sketch-layer-renamer-5579.test.ts`：4/4 通过（zip+目录两条装载路径的正则重命名断言 `第2层`/`第1层`、单次撤销还原双名、重做、FD 冷开字节往返、跨编辑器隔离；取消不动文档；空选 Filter All 正则过滤选中 2 层；大纲命令明确 fail-closed）。
- 原包探针（不提交）：Rename 全流程 `Renamed all 2 layers`、Select `Selected 2 layers`、Outline 明确 `unsupported_api: Native macOS … "NSPasteboard" …`。
- `bun run test --maxWorkers=1 src/plugins/rich-host`（本分支）：1151 通过 / 8 失败 / 3 跳过（191 文件）；失败集合是 main 既知 9 例（#5818/#5161）的子集（92 秒的 plugin-compat-r11 用例本次未触发，属时长敏感波动），**未新增失败**。
- `bun x tsc --noEmit`：0 错误；`node scripts/check-repo-contracts.mjs` 0 违规；`node scripts/check-ratchets.mjs` 15 ratchet 通过（sketch-plugin.ts 恰 3000 行）；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 45/45 通过。

## 未验证范围

- NSUserDefaults 记忆仅为单次运行内存态（跨运行持久化未做，原包在 Sketch 中跨运行记忆上次的查找/替换串）。
- 带字段且 ≥3 个按钮的弹窗在受限表单提示里只有首按钮与取消可达（原包 Select 的中间选项「Filter selected」在带选区时不可达；空选区的「Filter All」两按钮路径完整可用）——已在测试与 shim 注释中说明。
- 大纲命令的剪贴板写入无本地等价实现（未扩系统权限、未接桌面剪贴板桥）。
- 未做真实 Electron 窗口、Linux、GPU、真实 .sketch 文档或原厂 macOS 对照；帮助弹窗里的 GitHub/Regexr 外链按钮路径依赖 NSWorkspace，保持显式拒绝（未验收）。
