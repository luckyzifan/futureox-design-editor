# 2026-12-24 Sketch 受限本地面板补齐 web-view 插件构造链（#5788，Resize 2.1.0）

## 改了什么

`frontend/design-client/src/plugins/rich-host/sketch-cocoa-panel.ts`（既有 #5303-#5305 有界面板桥内的三处缺口，均不新增任何原生/文件/网络权限）：

1. `MOClassDescription` 动态类描述补 `addInstanceMethodWithSelector_function_`（尾下划线选择器形式）——与既有 `addInstanceMethodWithSelector_function` 同一实现，仅多一个别名。这是 `cocoascript-class`（sketch-module-web-view 的委托基座）在 `ObjCClass(defn)` 里使用的形式。
2. `registerClass()` 由返回 `undefined` 改为返回已注册的动态类（幂等）——真实 Mocha `registerClass` 返回类对象，`cocoascript-class` 直接 `return cls.registerClass()` 再以 `.new()` 构造委托实例；旧 shim 返回 undefined 使插件拿到 undefined。
3. `NSPanel` 根 `contentView.superview()` 由 `null` 改为有界根视图——AppKit 中 contentView 的 superview 是窗口主题框架视图、从不为 null；frameless web-view 窗口（`titleBarStyle: 'hiddenInset'` 使 `options.frame = false`）的 `fitSubviewToView` 会对它做 `addConstraint` 约束管线。

`frontend/design-client/src/plugins/rich-host/sketch-plugin.ts`：`NSThread.mainThread().threadDictionary()` 补 `removeObjectForKey`（NSMutableDictionary 兼容删除）——`BrowserWindow.on('closed')` 处理器在窗口关闭时调用它清理标识符。

## 定位到的确切失败调用（issue 要求先定位再改）

按原包编译产物（`Sketch Resize.sketchplugin/Contents/Sketch/main.js`，81 KB webpack bundle，含 sketch-module-web-view + cocoascript-class）逐模块核对本宿主 shim，第一个失败点是 `new BrowserWindow(options)` → `set-delegates.js` → `ObjCClass({classname:'WindowDelegateClass',…})` → 对每个委托方法调用 `cls.addInstanceMethodWithSelector_function_(selector, fn)`——shim 只有非尾下划线形式 → `TypeError` → `PluginApiError: not a function`。与 issue 附注的「失败于 cocoascript-class 的 ObjCClass 构造 WindowDelegateClass → BrowserWindow」一致。修掉后依次暴露并修复同链上的 `registerClass` 返回值与 `contentView.superview()` 为 null 两处；`threadDictionary.removeObjectForKey` 只影响关闭路径。

## 新增测试

`frontend/design-client/src/plugins/rich-host/sketch-resize-panel-5788.test.ts`（3 项，内联逐调用复刻原包 BrowserWindow/set-delegates/resize 流程，不提交第三方源码）：

1. 完整流程：合法选区 → 480×316 隐藏面板发布 → `ready` 分发触发 `didFinishNavigation → ready-to-show → show` → 面板提交 `%w*2` / `%h+5` → 两图层各自按原 resize 语义更新（30×40@(10,20) → 60×45@(10,20)；8×6@(100,50) → 16×11@(100,50)，x/y 保持）→ `Resized 2 layer(s)` 通知 → `Editor.undo()` 回原文档。main 代码上失败（`PluginApiError: not a function`，与 issue 报告一致）、改后通过。
2. 取消 → 面板关闭、零写入、零通知；空选区 → 原守卫 `No layer(s) selected!`、不建面板（main 上已通过，作为基线保持）。
3. 直接钉住原失败调用：尾下划线形式注册委托方法 + 实例变量 → `registerClass()` 返回类 → `.new()` 实例带 utils/panel → `panel.setDelegate` + `performClose` 分发 `windowWillClose:`；同时断言根 contentView 有非 null superview。

## 验证命令与结果（worktree @ fix/sketch-resize-5788-1224）

- 定向 Vitest：5788 新文件 **3 通过 / 0 失败**（main 代码上 3/3 失败，补丁文件法验证：main 失败信息恰为 issue 的 `not a function`）；与 sketch-panel-5303-5304-5305、sketch-plugin、real-plugin-compat、plugin-host 同批 **173 通过 / 0 失败**；sketch-legacy-plugin-apis-5108-5132-5070 + qa-5579-coscript-virtual-path + sketch-os-module-5410 **16 通过 / 0 失败**。
- `bun x tsc --noEmit`：通过。
- `node scripts/check-repo-contracts.mjs`：PASSED（0 违规）；`node scripts/check-ratchets.mjs`：PASSED（15 项 held，行预算合规）。

## 事故披露

本 worktree 在 #5787 验证时因并行共享 stash 竞态被套入其他 agent 的未提交改动（LocalHome.tsx / interface-messages.ts / local-home.css），已存盘 `/tmp/fox-issues/results/foreign-stash-race-client-ui-changes-dropped-by-5788-agent.patch` 后丢弃、未提交；本分支改名后未再使用 stash，基线对照改用补丁文件（`/tmp/fox-issues/patches/fix-sketch-resize-5788-1224.patch`）。

## 未验证 / 范围

- 未运行原包 ZIP/编译产物（不可信数据未执行；按其 webpack bundle 逐模块核对 shim 覆盖并以最小内联脚本复现同一调用序列）。
- 面板交互由宿主 `onUi`/`run.deliver` 回调桩驱动；未做真实 Electron 插件 UI 窗口、真实 macOS Sketch、Linux Dot 云或 GPU 验收。
- 原作者面板 HTML 的 CSS 布局、键盘交互与 `webContents.send` 回传通道未逐项验证（本 PR 只保证受限面板桥的构造、就绪、事件与关闭路径）。
- design-desktop 宿主套件（`bun run build:host && bun run test`）未运行：改动全部在 design-client 客户端 shim，未触碰 Rust/宿主代码。
