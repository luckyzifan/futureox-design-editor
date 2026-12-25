# Figma Desktop 字号区段、字体来源与 Drafts 往返

2026-12-04，macOS 26.3（25D125），Mac14,10 arm64，Electron 44.7.0。基线 `d490a38e31f4bb0137ab98acd9a4a390d9f32dc9`。官方对照用 Figma Desktop 126.12.8 和 Sketch 2026.4.1（238420）。所有放入 Figma Drafts 的文件均为合成试件。

## Unicode 字号区段

#1763 原生对照 `A🙂éZ` 的插件区间为 [0,1)、[1,3)、[3,5)、[5,6)，字号为 32、34、36、40 pt。Figma 桌面导出、导入 Drafts、再保存后，两个原生版本 101 文件都用 `[0,1,2,2,3]` 按 Unicode 码点记录样式。按 UTF-16 写入六项样式的已接受旧控制在原生 Figma 将末字显示为 36 pt。基线 Electron 读取原生五项时，末字变成 32 pt。修复把单位转换放在 FIG 文件边界，并继续读取旧的 UTF-16 长数组。ASCII 与 BMP 控制均覆盖。[Figma 文字区段 API](https://developers.figma.com/docs/plugins/api/properties/TextNode-getstyledtextsegments/)

## 字体来源

#1764 基线实窗写回了 Inter，选择替换字体后还把字体资源 ID 写成字体族。候选保存图层和区段的真实 family、style、postscript。项目实际下载与 Sketch 2026.4.1 重开核对 Kefa III Regular、Kefa III Bold 和 Times New Roman Bold。换成内嵌 Poppins Bold 后检查实际字体名与 PostScript 名称，撤销后恢复原样。官方合成对照的 Poppins Regular、Poppins Bold 和 Roboto Italic 原样往返，包括原生留空的 PostScript 字段。[Figma 字体名称 API](https://developers.figma.com/docs/plugins/api/FontName/)

## 正式 Figma Drafts 导入

#1767 原合成输出和只更换公开原生 Schema 的控制都返回 `Internal error during import`。同批的官方原生文件可打开。保留项目 Schema 和全部图层，仅改为 `NODE_CHANGES` 和消息 `sessionID=0` 的 C0 通过 Drafts 和 Sketch 原生回读。Zstd 与 raw Deflate 的独立对照都可导入。相同消息的 GUID 排序控制也可导入。[Figma 本地文件导入与保存](https://help.figma.com/hc/en-us/articles/8403626871063-Save-a-local-copy-of-files)

从同一最终 Electron 构建下载的合成 FIG 为 11,820 字节，SHA-256 为 `702a840e6c1955cb47c2309af5f6d260bea6062dfd8f8c583f02a66cd5e44702`。它在官方 Desktop 的 Drafts 以 1/1 导入。四个文字图层可编辑，末字 Z 是 40 pt，Poppins 和 Roboto 三个原样式由插件 API 确认。官方再次保存的副本 SHA-256 为 `cea5a6555b31ae815a681370e7a115583bfbaf121cf3798bab89cb85f63f89c4`。解析该副本，逐层确认字号与字体表。

## 内部画布

#1768 官方原件含 Kiwi `NodeChange.internalOnly` 布尔字段 142，并给内部画布记录 `visible:false`。项目读取时已隐藏其页面标签。上一候选写回时漏掉了标志，官方实窗因此多出一页。修复从既有页面 ID 记录写回两项原生状态，保留页面的内容和组件引用。同名用户页面由 Rust 对照验证保持可见。

最终下载由官方 Desktop 打开后，页面列表和官方 API 仅显示 Page 1。官方重存的 `.fig` 仍含 `internalOnly:true`、`visible:false` 的内部 CANVAS。另在 Sketch 2026.4.1 实窗打开项目导出的混合字体 `.sketch`，确认启用可变字体设置，原生描述由回放逐段核对。

## 布局与快捷键

#1766 官方 Figma Desktop 的 ⌥3 打开 Manage libraries，搜索获得焦点，Escape 返回画布。空选的最小化可恢复原页面。项目基线 ⌥3 打开变量和主题。修复将资源入口和 ⌥3 接到同一个本地组件库标签。Electron 实测 Figma 页面与资源状态、1000/1280 内容宽、最小化、关闭后焦点、选区和 Sketch 切换。[Figma 当前导航与左侧栏文档](https://help.figma.com/hc/en-us/articles/360039831974-Explore-the-navigation-bar-and-left-sidebar)

## 同一构建回归

117.sketch 只在本地复测。实际 Electron 下载的 `canvas.fig` 由 `c6aaf72cc2b6bbb12ceca3625b2ae68aafe1045b30a385d23f51cad0c260e4c6` 改为 `838f18f6d5367d5ab7308a38e9e1b8d393be2f5389faa561f82bf8503fe8ea9b`。解压消息 356,064 字节，只有消息类型与会话值两个字节不同。754 条消息节点、106 个文字层、两张图片、缩略图、Schema 和归档元数据保持一致。下载用 Sketch 2026.4.1 重开为 1 页、752 个图层和 2 张图片。

最终构建通过 6 组真实 Electron 回放、1 组独立 Sketch FIG 转换、129 项桌面宿主和 225 项前端测试。按工作区 AGENTS.md 通过 22 项契约与入口、65 项渲染契约和 190 项 MCP 测试。仓库契约脚本由工作区分支提供，分别核对主干和候选，既有 14 项结果相同。

## 构建与复现

应用源码 `8a6f11e7e8875bc4e26451d0b435c869965646c6`。使用 Rust 1.99.1、Bun 1.4.0、Node 26.0.0。构建清单已与实际源文件及加载的 WASM 核对。

| 构建产物 SHA-256 | 值 |
| --- | --- |
| 构建清单 | `09a2771de5763b25a14437b1b0a05f2d86aa845657d18ed29b06100530711651` |
| 渲染器 WASM | `4749f081bd1e2a77775db77a4ff663ba53e6ebcfd03388fb8c16483d8d67bfd9` |
| 原生后端 | `d7df620dcae7b8181706d88e477f1682cbcf1353cd7db32ca0f2fbeec0341e10` |

在仓库根目录执行。设置 `SKETCHTOOL` 指向 238420。可选 `FIG_NATIVE_UNICODE` 指向官方 32/34/36/40 pt 的合成测试文件，`FIG_SOURCE_EVIDENCE_DIR` 指向尚不存在的证据目录。基线用同一回放脚本的 `--baseline` 将旧 117 下载的摘要写到 `FIG_117_ENVELOPE_REFERENCE` 指定的新文件。候选把该路径作为只读比较依据。

```bash
set -e
export CARGO_BUILD_JOBS=1
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_LTO=false
export CARGO_PROFILE_RELEASE_INCREMENTAL=true
export FIG_117_CANVAS_SHA256=838f18f6d5367d5ab7308a38e9e1b8d393be2f5389faa561f82bf8503fe8ea9b
node frontend/design-desktop/scripts/build.mjs --fast
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-source-fonts.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-typography.mjs --weight-axes --range-axes --sketch-toggles
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-synthetic-transfer.mjs --unicode
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-figma-navigation.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-selection-routing.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-figma-isolation.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-compact-window.mjs
node scripts/run-test.mjs -- node --test frontend/design-desktop/test/{keyboard-shortcuts,main,preload,sketch-menubar-1264,figma-menubar-1527,window-state}.test.mjs
(
  cd frontend/design-client &&
  node ../../scripts/run-test.mjs -- bun run test --maxWorkers=2 src/{shortcut-profiles,selection-queries,import-fig-text,import-fig-fidelity}.test.ts src/{canvas-selection-workflows,figma-chrome-shortcuts,figma-ui3-parity-1527,figma-view-tools,chrome-acceptance}.test.tsx
)
```
