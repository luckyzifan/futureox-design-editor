# Figma / Sketch 真实插件安装与兼容性 · 2026-12-19

## 基线、来源与夹具

- 基线：`origin/main` `edafa9229`。
- 夹具：`testing/fixtures/regression/plugin-compat-20261219/`。
  - Figma：`figma/plugin-samples` @ `03131bef561eb25ee2b704e3b39e40acc70330e0` 的
    `piechart`、`create-rects-shapes`、`png-crop`、`svg-inserter`、`barchart`；
    `kawamurakazushi/figma-sort-it` @ `40ac606...`、`thomas-lowry/nester` @ `5c23340...`。
  - Sketch：`sketch-hq/sketchapi` @ `5e8981d...` 的 `hello-world`、`text-utilities`、
    `selection-changed` 和 `sketch-hq/date-time-sketchplugin` @ `3803aec...` 的上游
    `skpm-build` 产物 `plugin.sketchplugin`（只保留 `Contents/Sketch/manifest.json` 与 bundle）。
  - 上游 MIT 许可证随夹具保留；来源/提交/文件列表见夹具根目录 `README.md`。
  - 未修改插件源码。Figma 的 `.ts` 入口由产品的有界 TypeScript stripper 编译，
    走 `pluginBundleFromFiles`；zip 路径由 `pluginBundleFromZip` 验证。

## 实现改动

1. **`EllipseNode.arcData`（Figma）**：`session.ts` 的节点快照将模型已有的
   `arc.{startAngle,sweepAngle,innerRadius}` 映射为
   `{startingAngle, endingAngle, innerRadius}`；写入时反向映射并校验
   `|ending-start| <= 2π`、innerRadius 0..1、仅 ellipse 可用。
   未设置时读取为完整椭圆 `0..2π, innerRadius 0`。模型/渲染本身不改，
   继续复用已验证的椭圆 arc 几何。`coverage.ts` 增加 supported 条目。
2. **`figma.on('drop')` 安装兼容（Figma）**：注册器增加 `drop` listener 类型和
   session 允许事件。持久化 `figma.on('drop', fn)` 的成功路径不再在装载时抛
   `unsupported_api`；当前宿主没有合成文件拖放事件的桥（见 coverage 说明），
   所以不声称拖放已工作。内部 `PluginEditorEvent` 联合类型包含 `drop`。
3. **Sketch skpm bundle 的 CommonJS `this`**：`sketch-plugin.ts` 以
   `__modules[resolved].call(mod.exports, ...)` 调用模块。skpm 产物顶部的
   `var that = this; ... that['onRun'] = __skpm_run.bind(this, 'default')` 现在
   正确挂到 `module.exports`；否则已构建的真实 Sketch 插件会报
   “handler ... was not exported”。
4. **Sketch `fromNative(context.document)`**：`makeDocument()` 的 wrapper 同时
   带 `_figmaNode` 与 `type === 'Document'`，原先先判 `_figmaNode` 会把
   Document 误包成 layer，随后 `document.selectedLayers.forEach` 为 undefined。
   现在 Document 先于 layer 分支返回自身。
5. **Sketch `Document.centerOnLayer(layer)`**：官方 hello-world 需要；调用现有
   `figma.viewport.scrollAndZoomIntoView([node])`（该 API 的既有语义不变，
   不会伪造缩放）。
6. **Sketch `NSLocale` / `DataSupplier`**：宿主可选 `locale`（桌面面板传
   `navigator.language`，默认 en-US），`meta` 传给 QuickJS；sketch shim 的
   `NSLocale.currentLocale().localeIdentifier()` 把 `en-US` 转成 `en_US`，
   `preferredLanguages()` 返回该值。`sketch.DataSupplier` 提供有界的
   `registerDataSupplier` / `deregisterDataSuppliers` 注册入口（没有插入数据 UI，
   这点仍是部分兼容）。因此 date-time 插件的 onStartup 可真实执行。
7. **Sketch `NSThread` / action context / util.toArray**：`NSThread.mainThread().
   threadDictionary()` 使用单一隔离 JavaScript Map（供 skpm debugger 探测，不暴露
   原生线程）；Sketch command context 带 `actionContext`；在不改变可枚举属性的前提
   下补上 Sketch 原生 `util.toArray` 形状，选择变化回调（selection-changed）可完成。
8. **`@import`**：`sketch-imports.ts` 在构建命令前按文本展开 CocoaScript
   `@import 'file.js'`，每个根模块只包含一次依赖，循环回边加注释跳过，拒绝逃出
   `Contents/Sketch` 和缺失模块。Paddy 的 `@import` 链现在可被装载与执行到其
   Objective-C API；后续见边界。
9. **安装上限**：插件文件夹/归档上限从 200 个文件、4 MiB 解压、8 MiB 压缩改为
   4096 个文件、16 MiB 解压、16 MiB 压缩（renderer 与 desktop 的
   `plugin-package.mjs` 同步）；真实 svgo-export 的 1240 文件/8.1 MiB 解压
   Sketch 归档现在可通过文件夹与 zip 安装路径。

## 实际测试（本 worktree）

```sh
bun run --cwd frontend/design-client vitest run --maxWorkers=1 \
  src/plugins/rich-host/real-plugin-compat.test.ts
bun run --cwd frontend/design-client vitest run --maxWorkers=2 src/plugins/rich-host
bun run --cwd frontend/design-client typecheck
```

- 新增 `real-plugin-compat.test.ts`：**14 passed**，包括 piechart（3 个椭圆 arc，
  sweep 和=2π）、create-rects-shapes（5 个矩形）、png-crop（drop listener
  注册且 notify 正常）、svg-inserter（声明参数 + JSDOM DOMParser）、barchart
  （宿主 systemFonts 提供 Inter 后生成文本）、Sketch hello-world（生成
  “Hello World” 文本，走 centerOnLayer）、Sketch text-utilities `baselines`
  （走 `fromNative` + CommonJS `this`）、Sketch date-time（NSLocale/DataSupplier）、
   Sketch selection-changed（NSThread/actionContext/util.toArray）、社区 sort-it /
   nester、CocoaScript @import 循环边、400 资源归档、以及真实夹具 zip 安装。
   arcData 还单独验证默认值、写入回读、一次转弯限制、非 ellipse 拒绝。
- 整个 `src/plugins/rich-host` 套件：**19 files / 227 tests passed**。
- 插件面板/覆盖/UI 4 个文件：**23 passed**；`tsc --noEmit` 通过。
- 另跑过官方 Figma 插件语料烟雾（未提交探针）：32 个目录中 29 个非 FigJam/非
  外网样本的 main 可载入且无 API 异常；2 个 FigJam-only（create-shapes-connectors、
  vote-tally）因没有 FigJam 编辑器而跳过；`capital` 需要远程 API，按 web 后端排除。
  8 个交互样本（barchart、piechart、resizer、svg-inserter、text-search、stats、
  document-change、post-message）在注入 DOMParser / Inter 字体后均覆盖到操作路径。
  社区 figma-sort-it、nester、sorter 也实际执行了命令；design-lint、content-buddy、
  feather 的仓库没有已提交的构建产物（只有 TS/JSX 源码），需要另行 webpack bundling。

## 未覆盖 / 保留的边界

- Sketch Paddy 在 @import 展开后仍依赖 Objective-C/MSDocument 原生对象
  （`NSUserDefaults` 等）；没有实现这些 Sketch 私有原生文档对象，因此只到装载/展开层。
- `print-export` 需要 Xcode 构建、`@skpm/child_process` 与原生框架，本轮仍未实现。
- Sketch `resources` 示例的 `context.plugin.urlForResourceNamed` 资源路径 API 仍
  未实现；bundle 的 `Contents/Resources` 还没有传递给 QuickJS。
- svgo-export 现在可通过 1240 文件/8.1 MiB 的安装路径；实际执行还需要上述资源路径
  API 与 `@skpm/child_process.execSync`（任意本地命令执行需要单独的主机权限模型，
  本轮不加宽沙箱）。
- `drop` 事件可以注册但不能由画布合成；真正投递文件拖放是后续宿主工作。
- 未在 Electron 实窗、Windows/Linux、Sketch 应用或 Figma 应用里跑；全部是
  Vitest/QuickJS 的离线宿主测试。

参考：[Figma EllipseNode.arcData](https://developers.figma.com/docs/plugins/api/properties/nodes-arcdata/)、
[Figma Plugin API](https://developers.figma.com/docs/plugins/api/api-reference/)、
[Sketch plugin manifest](https://developer.sketch.com/plugins/plugin-manifest)、
[SketchAPI examples](https://github.com/sketch-hq/sketchapi/tree/develop/examples)。
