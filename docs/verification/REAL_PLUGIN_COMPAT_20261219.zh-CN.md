# Figma / Sketch 真实插件安装与兼容性 · 2026-12-19

## 基线、来源与夹具

- 基线：`origin/main` `5b2da8463`（在 #4169 / #4191 / #4192 的夹具与 DataSupplier 工作之上重放，并对齐
  #4195 的 `EllipseNode.arcData` 实现）。
- 夹具：`testing/fixtures/regression/plugin-compat-20261219/`。
  - Figma：`figma/plugin-samples` @ `03131bef561eb25ee2b704e3b39e40acc70330e0` 的
    `piechart`、`create-rects-shapes`、`png-crop`、`svg-inserter`、`barchart`；
    `kawamurakazushi/figma-sort-it` @ `40ac606...`、`thomas-lowry/nester` @ `5c23340...`。
  - Sketch：`sketch-hq/sketchapi` @ `5e8981d07be030512b2f9db7765112843fb059a2` 的
    `hello-world`、`text-utilities`、`selection-changed`、`resources`、`svgo-export`；
    `sketch-hq/date-time-sketchplugin` @ `3803aec919d893f2bf01675e4a61b3b6e70f850f` 的上游
    `skpm-build` 产物；`DWilliames/paddy-sketch-plugin` @
    `6d2d3371bef49fa3cbfccc90bb60c6711320b899` 的原样 `Paddy.sketchplugin`。
  - 上游 MIT 许可证随夹具保留；来源/提交/文件列表见夹具根目录 `README.md`。
  - `resources` 使用上游 `resources/assets/World.pdf` 和本地构建产物；`svgo-export` 使用上游构建脚本，
    其 1240 文件 / 8.1 MiB 的 `node_modules/svgo` 目录在提交夹具中用一个很小的确定性 CLI stub 代替，
    完整依赖树的安装与读取另行实测（见下文）。
  - 未修改插件源码。Figma 的 `.ts` 入口由产品的有界 TypeScript stripper 编译，
    走 `pluginBundleFromFiles`；zip 路径由 `pluginBundleFromZip` 验证。

## 实现改动

1. **`EllipseNode.arcData`（Figma，继承自 #4169 / #4195）**：节点快照将模型
   `arc.{startAngle,sweepAngle,innerRadius}` 映射为 `{startingAngle, endingAngle, innerRadius}`；
   写入时反向映射并校验 `|ending-start| <= 2π`、innerRadius 0..1、仅 ellipse 可用。
   未设置时读取为完整椭圆 `0..2π, innerRadius 0`。模型/渲染继续复用已验证的椭圆 arc 几何。
2. **`figma.on('drop')` 注册兼容**：允许注册 `drop` listener，当前宿主不合成文件拖放事件（coverage 中保持说明）。
3. **Sketch skpm bundle 兼容**：CommonJS `this` 绑定、`fromNative(context.document)`、`centerOnLayer`
   保持保持视图缩放只平移；`DataSupplier` 支持文本与包内 raster 图片的一次性事务写入。
4. **Sketch `NSLocale` / `NSThread` / action context / `util.toArray`**：
   - 宿主 locale 可注入；`NSLocale.currentLocale().localeIdentifier()` 将 `en-US` 转成 `en_US`。
   - `NSThread.mainThread().threadDictionary()` 使用单一隔离对象。
   - `SketchActionContext` 可由 host hook 注入，`exports[].request.format()` 兼容
     `@skpm/child_process`/svgo-export 的 actionContext 形状，`util.toArray` 兼容数组、NSArray 形状和
     `length`。
5. **`@import`（CocoaScript）**：`sketch-imports.ts` 在构建命令前按文本展开 `@import 'file.js'`，
   每个根模块只包含一次依赖，循环回边加注释跳过，拒绝逃出 `Contents/Sketch` 和缺失模块；
   Paddy 的多层 `@import` 链可以装载。
6. **安装与资源上限**：插件文件夹/归档上限从 200 个文件、4 MiB 解压、8 MiB 压缩改为
   4096 个文件、16 MiB 解压、16 MiB 压缩；Sketch 资源单独限制 4096 个文件、单文件 8 MiB、
   合计 16 MiB。真实 svgo-export 的 1240 文件 / 8.1 MiB 归档可以通过桌面归档、桌面文件夹扫描，
   以及 renderer 的 zip/folder 装载路径。
7. **Sketch 包资源管线**：
   - `sketch-resources.ts` 统一资源名称校验/规范化：统一 `/`，兼容 Windows `\` 输入，拒绝绝对路径、
     盘符/冒号、控制字符、`.`/`..`/`__MACOSX`/`._*`、重复名称和越界路径；路径拼接在
     Windows/Linux/macOS 上使用同一规范。
   - `load-folder.ts` / `load-zip.ts` / `buildSketchPluginBundle` 传递 `sketchResources` 并纳入文件夹指纹；
     缺失 `arrayBuffer` 的资源 fail-closed。
   - 桌面 `plugin-package.mjs` 枚举 `Contents/Resources`（跳过符号链接/AppleDouble）、在 grant 中返回
     `sketchResources`、新增 `readResources`（白名单校验、64 路径/批、响应 16 MiB 上限、O_NOFOLLOW
     读取并复核 inode/size）和 `exec`（仅允许 grant 名单中的资源，不传 shell）。归档资源复制到独立内存
     map；执行归档资源时只在临时目录物化、执行后删除；无 shell 执行，参数/超时/输出有界。
   - 桌面 IPC/preload/`desktop.ts`/`catalog.ts`/`PluginPanel.tsx`：新增 `plugins-read-resources`、
     `design-desktop:plugins-exec`（同步 IPC，校验 sender === 主窗口 webContents 且 renderer ready）、
     preload 桥接；面板按批读取资源并传给插件，同时把同步进程桥包装为 `runSketchCommand`。
     `PluginPanel` 启动 Sketch 包时不再丢失 `sketchResources`。
   - `import-design-bytes.ts`：`rasterizePdfFirstPagePng` 复用内核
     `import_pdf_report_json` + `render_region_png` 把包内 PDF 第一页转换成透明 PNG（不依赖 macOS
     PDF 原生桥），并做图像数据解码头校验；损坏 PDF 与缺失资源 fail-closed，不留下空 Group。
8. **Sketch 进程与常用原生 shim**：
   - `sketch-process.ts`：离线 Node/Vitest fallback 只物化已准入资源到临时目录运行，限制参数/输出/超时，
     清理环境变量与临时目录；Electron/生产环境由桌面同步 IPC 策略执行，浏览器无 Node builtins 时
     fail-closed。
   - `sketch-plugin.ts`：`@skpm/child_process` / `child_process` 的 `execSync`、`execFileSync`、
     `spawnSync`、`exec` 走同一 host allowlist；拒绝 shell 管道/重定向/命令替换以及任意宿主命令。
     为 skpm 打包的 `@skpm/child_process` 与 `cocoascript-class` 补齐 `NSTask`、`NSPipe`、
     `NSString`/`NSData`/`NSArray`/`NSDictionary`/`NSMutableDictionary`/`NSNumber`/`NSBundle`/
     `NSFileManager`/`NSProcessInfo`、`MOBridgeSupport*`/`MOPointer`/`MOStruct`/`AppController`
     等最小桥接；`NSTask` 的 `/bin/bash -lc`、`which` 和 `afplay` 兼容路径仍映射到同一 host
     进程策略，不允许绕过资源白名单。
   - 额外补齐 `NSUserDefaults`（单次运行内存对象）、`NSDate`、`NSAlert`、`NSImage`、`NSSavePanel`、
     `Mocha`、`COScript`/`coscript`、`MSRect`、`object.plugin` 资源方法、`Document.documentData()`；
     Paddy 的 `toggleAutomaticUpdating` 和空选择 `SelectionChanged.finish` action 可以执行完；
     `context.api().getStringFromUser` 同步输入明确抛出 `unsupported_api` 错误。

## 实际测试（本 worktree，离线 QuickJS / Node）

```sh
bun run --cwd frontend/design-client typecheck
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
bun run --cwd frontend/design-client test -- --maxWorkers=2 --reporter=dot src/plugins/rich-host
bun run --cwd frontend/design-client test -- --maxWorkers=1 --reporter=dot \
  src/plugins/plugin-panel.test.tsx src/plugins/plugin-panel-host.test.tsx \
  src/plugins/plugin-panel-coverage-3982-3983.test.tsx \
  src/plugins/plugin-panel-coverage-4011-4013.test.tsx src/plugins/plugin-ui-2168.test.tsx
node --test frontend/design-desktop/test/plugin-host.test.mjs frontend/design-desktop/test/plugin-resources.test.mjs
```

- `src/plugins/rich-host`：**27 files / 258 tests passed**，包括：
  - 官方 Figma piechart、create-rects-shapes、png-crop、svg-inserter、barchart 与社区 sort-it/nester；
  - Sketch hello-world、text-utilities、date-time、selection-changed、resources（`World.pdf` 转 PNG 图片层）、
    svgo-export（资源 URL 路径 + actionContext + 内嵌 `@skpm/child_process` + 进程桥）；Paddy（@import 链、
    NSUserDefaults、AppController、空选择 action、同步输入明确拒绝）；`@import` 循环保护；
  - 1240 文件 Sketch bundle 同时通过 zip 和 folder loader；
  - PDF 正常栅格化、损坏 PDF fail-closed 无空 Group、缺失资源返回 null；
  - 资源裁剪（zip/folder）、文件名只读拒绝、资源路径规范化与越界拒绝；
  - 离线进程执行、host-owned `runSketchCommand` 注入、任意命令/管道拒绝。
- 插件面板/覆盖/UI 5 个文件：**28 passed**；新增 Sketch 资源批量读取、grant 同步进程桥和面板关闭消息验证。
- 桌面 `plugin-host.test.mjs` + `plugin-resources.test.mjs`：**21 passed**；覆盖文件夹/归档资源枚举、
  1238 资源归 grant 读取、越界/符号链接/未声明路径/过大请求拒绝、桌面 IPC sender 校验、同步进程执行、
  任意路径与额外字段拒绝。
- `tsc --noEmit` 通过；`check-repo-contracts.mjs` 0 violations；`check-ratchets.mjs` 15 项全部 held/fell，
  `session.ts` 行预算满足。
- 另在临时研究目录用完整上游 `svgo-export` 构建产物实测：1240 文件、8.1 MiB 解压，
  `createPluginDirectoryHost().takeArchive` 可直接安装并读取 `node_modules/svgo/package.json`，
  `pluginBundleFromZip` 装载后得到 1237 个 `sketchResources`（其余为 manifest、脚本与 sourcemap）。
  该上游依赖当前解析到 svgo 4.1.0，其 CLI 选项/可执行文件名与老插件脚本不一致，因此没有把“真实 svgo
  压缩命令”作为通过项；提交夹具用确定性 CLI stub 验证插件脚本、资源路径和进程桥本身。

## 未覆盖 / 保留的边界

- 全部验证为离线 QuickJS / Node / Vitest；没有在真实 Electron 窗口、Windows/Linux 实机、
  Sketch 应用或 Figma 应用中运行，不声称真实 GPU/原生窗口验收。
- Sketch 的 `sketchActionContext` 目前由 host hook 注入；桌面面板尚未接入编辑器真实导出/选择事件的
  自动派发。`drop` 事件可以注册但没有文件拖放合成器。
- Sketch `getStringFromUser` 同步输入不可用，会明确抛出 `unsupported_api`；`NSUserDefaults` 为单次运行
  内存对象，不持久化到磁盘。
- Paddy 只验证了装载、`@import`、NSUserDefaults/AppController 和空选择 action；真正编辑选中图层时
  仍需要大量私有 `MSDocument`/`MSLayer` 原生方法，不在本轮范围内。
- `print-export` 依赖 Xcode 构建的原生 framework/nib 和 sketch 自定义 framework require 加载器；
  本轮补齐了 `NSAlert`/`NSImage`/`NSString` 等通用 shim，但不会加载或伪造原生 framework，
  该插件仍应在原生桥/宿主替代实现完成后再声称可用。
- 资源路径、文件名只读、PDF/图片栅格化均在离线宿主验证；Windows 的反斜杠/盘符拒绝路径有单元测试，
  但没有 Windows 实机运行结果。
