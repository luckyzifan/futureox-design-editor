# Sketch 2026.4.1 的界面、选区、文件和渲染对照

[修复 PR #1692](https://github.com/luckyzifan/futureox-design-editor/pull/1692) · [未闭合差异 #1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [布局和快捷键](../../frontend/design-client/SHORTCUT_PROFILES.md)

2026-12-03 在 macOS 26.3 arm64 上对照 [Sketch 2026.4.1](https://www.sketch.com/releases/mac/)（238420）。本机原有 2025.1.3 保留。以独立下载、签名和公证校验通过的 2026.4.1 编辑窗口和同版本 sketchtool 为准。没有用旧版的界面或像素替代新版。核验范围是本地 Mac 编辑器。**Sketch 2026 的全部功能与 UI 尚未达到完全一致。**

## 从界面差异到回归

原生窗口的逻辑尺寸为 1280×660，屏幕缩放为 2。Electron 的布局比较使用同一逻辑尺寸。工具栏另在 1440×960、1180×800、1000×640 下逐项检查点击中心及相邻按钮是否重叠，中英文各一次。页面和选择回放另覆盖 1040×660。

| 操作 | Sketch 2026.4.1 的观察 | Futureox 的验证或差异 |
| --- | --- | --- |
| 空选区和图层选区 | 左栏宽 230 pt，三段依次是文档、页面、图层。搜索在底部。右栏宽 262 pt，顶部工具随选区变化 | 原版回放在文档位置断言处失败。现核对默认宽度、25 px 行高、36 px 置入按钮、命中、画布色开关和十六进制输入 |
| 父子层 | 选择子层后父边界虚线、子层蓝紫色选框。⌃F 保留同画框内其他子层，回到顶层后恢复列表 | 核对兄弟图层和画框外图层的可见性。⇧⌘J 展开并定位选区。⌥⌘F 可重新打开隐藏的左栏 |
| 导航与视图 | fn← / fn→ 循环选择顶层画框和图形，倍率不变。⌘. 隐藏工具栏和两侧面板 | 从子层出发切换，中心避开顶部工具。分区标题菜单定位，折叠列表，方向键和 Tab 操作保留原有层级行为 |
| 绘制与编辑 | F、S、E 各画一次后点空白没有增加对象。短按 X 松手后拖动矩形仍会移动它 | 修复绘图工具未复位。铅笔可连续绘制。支持“移到画框”与跨画框一次撤销 |
| 编辑器切换 | ⌥⌘F 在 Sketch 中归图层查找使用 | 项目自定义 ⌥⌘S 进 Sketch，⌥⇧⌘F 回 Figma。旧版隐藏 Sketch 左栏后 Figma 左栏也消失。现按布局保存面板宽度和开合状态，分别保留当前文档的图层展开记录。对照画布、选区、相机、文档、撤销和重做 |
| 本地文档 | 文档可改名、拖动排序，⌃Tab 和 ⌃⇧Tab 切换 | 旧版两个已编辑文档不能用 ⌃Tab 切换。现回放切换、完成和取消改名、重排与切回 Figma。顺序只保存在当前 Sketch 窗口会话 |
| 分区与组件 | ⌃S 包裹单个测试图层时四侧各 50 pt，子层副本横向间隔 50 pt。⌘Y 根据选择创建组件、组合为变体或添加变体 | 回放分区绘制、转换、子层复制、变体属性、实例切换及撤销。固定的 110×130 文本用 ⇧⌘F 在原生变为自动宽高 276×30，位置不变 |
| 原型 | 选中图层后按 I 可直接连到目标，Esc 取消。原型控件显示在检查器左侧，⌘P 从当前画框预览 | 实测导航、连线、起点、取消、预览方式和撤销。预览沿用应用内窗口 |
| 颜色与样式 | 图层颜色有排序、悬停高亮和定位操作。分边描边和角型属于可编辑样式 | 高亮不改选区和历史，按层核对画布标识。实际窗口逐点抽查导入、改第二条边框、撤销、重做、自定义和切回布局后的颜色 |

界面和按键参考 [工具栏](https://www.sketch.com/docs/interface-and-settings/the-mac-app-interface/the-toolbar/)、[图层列表](https://www.sketch.com/docs/interface-and-settings/the-mac-app-interface/the-layer-list/)、[选区](https://www.sketch.com/docs/designing/layer-basics/selecting-layers/)、[选区颜色](https://www.sketch.com/docs/components-and-styles/selection-colors/)及 [Mac 快捷键](https://www.sketch.com/docs/shortcuts/mac/)。

## 2026 版本覆盖

| 版本 | 有独立验证的范围 | 未完成或尚未对照 |
| --- | --- | --- |
| [Dublin](https://www.sketch.com/changelog/dublin/) | 独立边框、角、选区颜色、部分填充与描边 | 吸管的变量识别、文字虚线、全部复杂形状 |
| [Edinburgh](https://www.sketch.com/changelog/edinburgh/) | 编组内粘贴、布局与检查器、画框编辑 | 全套插入、对齐、键盘配置和样式菜单 |
| [Florence](https://www.sketch.com/changelog/florence/) | 既有 Stack、间距、尺寸和效果回归 | 嵌套 Stack、混合选择、额外阴影与全部效果组合的原生逐项比较 |
| [Ghent](https://www.sketch.com/changelog/ghent/) 和 [2026.4.1](https://www.sketch.com/changelog/2026-4-1/) | 分区、原生变体 ID、组件操作、移到画框、部分 Fade、渐变、裁边和小数像素导出提示 | 变体冲突面板、动态 Auto Link、独立预览窗口、所有菜单与控件状态 |

## 文件和像素

- 74 份官方旧格式样本直接导入及经原生回存后导入均通过，核对 77 页、93 个顶层图层和编辑后的参考线。75 个导出文件经原生读取和首次迁移均通过。历史文件的通过不能替代现代格式，所以另测分区、变体、独立边框、圆角和效果。
- 5 份文件的 21 个画框或母版，比较原文件与 Futureox 导回件经同版本 Sketch 工具渲染的 RGBA，完全一致。旧输入有 4 条 hotspot/date 解码诊断，退出码为 0。这里不推断编辑器内部画布与原生全图一致。
- 真实 117 与 library-v1 均在桌面打开、改名、导出为新文件，通过原生读回并核对原件哈希。117 的 1×、2× PNG 尺寸是 1922×1080、3844×2160。
- 64×64 透明画框裁边后为 48×36，撤销恢复原尺寸。指定 50w、50h 时分别为 50×38 和 67×50。切换选区后按自己的规格导出。另核对 16 位颜色、ICC、全透明及小数尺寸。
- UI 输入走现有 Editor 事务、Rust/WASM 准入与布局、共享渲染和导出。现代样式沿用 Schema 38。Fade 的临时遮罩仅用于绘制，文档 ID 和变体引用仍由现有模型管理。

| 原生像素对照 | 1× | 2× |
| --- | ---: | ---: |
| 直角独立边框，CPU 最大通道差 | 0 | 0 |
| 画框圆角，通道差大于 16 的像素 | 17 / 16384 | 75 / 65536 |
| 圆角加独立边框，通道差大于 16 的像素 | 138 / 16384 | 203 / 65536 |
| 特殊角，通道差大于 16 的像素 | 24 / 16384 | 56 / 65536 |
| Auto 同心角，通道差大于 16 的像素 | 0 / 16384 | 32 / 65536 |
| RGB / OKLab / OKLCH 红蓝线性渐变最大通道差，预设上限 3 | 1 / 3 / 3 | 1 / 2 / 3 |
| 线性与径向 Fade 最大 alpha 差，预设上限 5 | 5 | 3 |

表中差值来自 8 位测试图像。原稿与兼容导回件分别经原生绘制，边框、角型、渐变和 Fade 样本在两档的 RGBA 相同。Metal 另对照 CPU 的 6 组渐变与 4 组 Fade，最大通道差为 0。窗口截图采用预设容差 8 对避开抗锯齿边缘的内部点采样。

[原生文件 API](https://developer.sketch.com/plugins/updates/new-in-sketch-20264) · [渐变](https://www.sketch.com/docs/components-and-styles/styling/gradients/) · [Fade](https://www.sketch.com/docs/components-and-styles/styling/effects/fade/) · [边角](https://www.sketch.com/docs/components-and-styles/styling/corners/)

## USWDS 和 Carbon 外部样本

[#182](https://github.com/luckyzifan/futureox-design-editor/issues/182) 中的 USWDS 工程缺少真实外部母版。单独的库还有 [#1697](https://github.com/luckyzifan/futureox-design-editor/issues/1697) 的嵌套替换问题。两者在测试中分别处理。

原生回存保留了缺失的替换 ID。先在副本上临时去掉 60 条无效替换，原生分别绘制 48 个实例在两档倍率的图像，96 张逐像素相同。项目基线在首个缺失替换 ID 处拒绝导入。修复限定于没有声明外部依赖、原始嵌套母版已解析、替换目标为无对应母版的有效 UUID 的情形。编辑器显示原组件、列出提示并保留原始替换记录。缺失顶层母版、未核实的外部库、无效类型和循环仍须拒绝。

在 WASM 和原生文件之间实际往返整个公开库。改第一页名称，兼容导出，Sketch 再存，再导入。核对 36 页、6530 个输入节点，逐条比较 60 个实例 ID、覆盖路径和替换值，核对原件哈希。桌面改名回放首次等待首页图层时超时。该档打开时停在上次保存的 elements/icons 页。按同一脚本的流程先切回 avatars 页，搜索目标名称，再改名、导出和原生重开，通过并保留全部页面。附加测试还验证了 Carbon 图层样式和 USWDS 的 952 个字体预览。对照 Poppler 的颜色页局部像素，475258 个中有 467 个通道差大于 16，满足原测试的 1% 上限。

```sh
node scripts/run-test.mjs -- node frontend/design-client/scripts/check-sketch-library-swaps.mjs
```

## 核验结论

| 用例 | 结果 | 层级与范围 |
| --- | --- | --- |
| 内核的 51 个 Sketch 集成套件 | PASS，337 项，0 忽略 | 含默认跳过的原生、公共库及字体图像测试 |
| 内核定向与 Metal 回归 | PASS | 裁边 2 项、源编辑 8 项、后端保存重开 1 项、Metal 2 项共 10 种效果 |
| 客户端 | PASS | Vitest 137 组 1185 项，选区覆盖层另有 8 项。TypeScript、Node 入口 131 项、渲染契约 65 项、渲染器契约 55 项通过 |
| 桌面主进程与菜单单测 | PASS | 127 项。这组使用宿主替身，键鼠和显示另在 Electron 实窗核对 |
| 文件和真实窗口 | PASS | 本文中的实际 .sketch 往返、画布编辑与选择、检查器、原型、双布局切换和两种后端冒烟 |
| 主线产品回归 | PASS | 通过真实文件、绘图、自动布局、SQLite 保存和独立进程重开，以及 FD、FIG、Sketch 和 PNG 导出读回，原件未变 |
| Sketch 工具栏 | PASS | 六组语言和窗口尺寸，点击中心可达，无重叠 |
| Figma 视图与完整双布局工具栏 | 部分通过 | Figma 的 1440 px 视图工具通过。宽 1000 px 两种语言的 Move、Design、Dev Mode 被面板遮挡。改前改后同样失败，未修改 Figma 布局 |
| 整份 GLSL 生成一致性 | FAIL | 基线和候选均在现有 `array<vec4<u32>,4>` 翻译时报错。新渐变函数单独翻译与仓库 GLSL 完全相同，Metal 及实窗已验。WebGL 逐像素尚未验证 |
| 全应用像素、功能和性能 | NOT_RUN | 深色和全部弹窗状态、全流程逐帧像素、所有导出格式、签名安装包和性能矩阵未覆盖 |

在较早的联合构建上，图层边框截图在切换文档时读取了旧视口。回放现等到指定的完整文档视口与当前纹理就绪再取样。原有两个 Rust 用例要求把规范矩形转为网络并拒绝圆角，已更新为断言矩形原语和具体半径，继续拒绝非恒等页面变换。一次插件菜单的异步单测超时，原配置复跑通过。上述情况没有放宽像素阈值。

本次只验证 G1、G2、G3、G6 和 G10 中所列出的操作和样本。按本轮范围，性能、完整 G0–G8、G9 美术工具与正式发布验收均未作通过声明。

## 尚未一致的部分

- 保留了 Futureox 的布局切换、本地保存、设置和导出控件。原生图标、弹窗、动画、图层列表的全部细节及检查器在多选等状态下仍有差异。
- 变体组合要求唯一。缺失、重复组合和嵌套变体集的编辑受限。会改变层位置的 Stack 目标禁用“移到画框”。
- 原型预览没有独立窗口、置顶、跨窗口跟随或动态自动链接。触发器和自定义滚动视口尚未全面对照。
- Auto 同心角覆盖完全包含、只有平移的子层和中间组。一个图层混用多种角型、任意仿射变换的自动半径及圆弧抗锯齿未完全一致。
- Fade 覆盖普通形状、图像与裁剪画框的部分组合。带复杂效果的图层、文字和组件可保留源记录，但编辑及渲染受限。画布上的 Fade 拖柄、非位图输出、SVG 透明裁边、EPS、多色标和 P3/HDR 还需验证或实现。
- 大型源文件的局部修改不能像整份兼容文档那样编辑页面颜色或所有变体字段。第三方插件、云端协作、Web 和 iOS 未在本地 Mac 版中逐项验收。

[完整度清单](https://github.com/luckyzifan/futureox-design-editor/issues/1696) 保留未解决问题。

## 复现与构建来源

基线为 `4b4b26404084262a627a0732cb3e893a343481cf`，合并前同步到主线 `05eac4ead9e472fcd2df9545401b450ca578c5b2`。联合版本含 2026.4.1 修改及最终文件测试，源码为 `85c02c60a1e20b9de4cb88ea3164b3281ab508c9`。随后在 `4fbcdef382f3b8c39ec7860eebd4ff6fa5b8c871` 同步主线 `3640514aba554b205cfe40611021a0f6c6d622f1` 的端到端测试入口。重建后 WASM 和原生程序哈希相同，JS 入口哈希改变，因此重跑桌面工作流和新增的产品回归。完整改动清单可用 `git diff --name-status 3640514aba554b205cfe40611021a0f6c6d622f1 HEAD` 复核。撤回时可在新分支对合并提交执行 revert。若已保存含新属性的文档，应保留原件及能识别该属性的构建。

Node 26.0.0、Bun 1.4.0、cargo 1.99.1、Electron 44.7.0。原生构建使用 desktop-dev，WASM 采用 release profile 的以下显式覆盖。桌面实窗以源码清单比对构建产物，使用真实主进程、preload、Rust sidecar 和独立临时工作区。硬件 WebGPU 和 CPU 冒烟分别执行。测试使用带 fontTools 4.61.1、Pillow 13.0.0 的 Python。运行前设置 `SKETCHTOOL` 指向 2026.4.1 的可执行文件，`PYTHON` 指向测试环境。

从仓库根目录运行以下命令。完整 337 项内核回归需要外部库及其字体参考图，先设置本节下方列出的四个样本变量。

```sh
export CARGO_BUILD_JOBS=2 RUST_TEST_THREADS=1
export CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_OPT_LEVEL=1
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 CARGO_PROFILE_RELEASE_INCREMENTAL=true
node frontend/design-desktop/scripts/build.mjs --fast
"$SKETCHTOOL" --version

kernel() {
  node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml \
    -p futureox-design-kernel "$@"
}
kernel --no-fail-fast --test 'sketch*' -- --include-ignored --nocapture
kernel --test sketch_document_metadata --test sketch_sections --test sketch_container_pixels \
  --test sketch_color_interpolation -- --include-ignored --nocapture
kernel --lib export::trim
kernel --lib interop::source_edit_tests
node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --features hardware-tests --test sketch_interpolation -- --nocapture
node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-desktop-backend new_source_supported_ui_insertions_export_and_reopen

dt=frontend/design-desktop
desktop() { node scripts/run-test.mjs -- node "$@"; }
desktop "$dt/test/check-sketch26-workspace.mjs"
desktop "$dt/test/check-sketch26-editing.mjs"
desktop "$dt/test/check-sketch-border-electron.mjs"
desktop "$dt/test/check-sketch26-export.mjs"
desktop "$dt/scripts/check-sketch-layout-selection.mjs"
desktop "$dt/scripts/check-sketch-file-workflow.mjs"
fixture="$PWD/testing/fixtures/user-regression-20261109/117.sketch"
desktop "$dt/scripts/check-sketch-file-workflow.mjs" "$fixture"
desktop "$dt/scripts/check-sketch-png-export.mjs" --fixture="$fixture"
desktop "$dt/scripts/smoke.mjs"
desktop "$dt/test/check-e2e-product-regression.mjs"
node scripts/run-test.mjs -- node --test "$dt"/test/{sketch-menubar-1264,sketch26-display-contract,sketch-preview-contract,keyboard-shortcuts,preload,main}.test.mjs
node scripts/run-test.mjs -- bun frontend/design-client/scripts/check-sketch-toolbar-hits-electron.ts --sketch-only
node scripts/run-test.mjs -- bun frontend/design-client/scripts/check-sketch-toolbar-hits-electron.ts

cd frontend/design-client
node ../../scripts/run-test.mjs -- node scripts/check-sketch-native-import.mjs "$SKETCHTOOL"
node ../../scripts/run-test.mjs -- node scripts/check-sketch-native-export.mjs "$SKETCHTOOL"
node ../../scripts/run-test.mjs -- bun run test --maxWorkers=2 src/sketch src/Sketch \
  src/canvas-navigation.test.ts src/canvas-selection-workflows.test.tsx \
  src/page-frame-chrome.test.ts src/adaptive-panels.test.tsx src/ui-mode.test.ts \
  src/selection-hierarchy src/selection-blue.test.ts src/app-operation-flows.test.tsx \
  src/figma-chrome-shortcuts.test.tsx src/figma-individual-strokes-1508.test.tsx \
  src/chrome-acceptance.test.tsx src/shortcut-profiles.test.ts src/shortcut-dom.test.tsx \
  src/kernel/gpu/canvas-overlay.test.ts src/layer-find-panel.test.tsx \
  src/selection-color-select.test.tsx src/canvas-material-handles.test.ts \
  src/components.test.ts src/grid-overlay.test.ts src/layout-constraints.test.ts \
  src/command-search src/clipboard.test.ts src/prototype src/tool-registry.test.ts \
  src/page-edit-scope.test.ts src/node-export src/layer-export.test.ts \
  src/figma-view-tools.test.tsx src/paste-over-selection.test.ts \
  src/selection-queries.test.ts src/figma-selection-chrome.test.ts src/import-svg \
  src/export-svg src/svg-import src/import-heic src/import-gif src/import-tiff \
  src/export-heic src/export-tiff src/export-pdf-vector-selection.test.ts src/native-export \
  src/figma-frame src/layer-export.test.ts src/kernel/spatial-pose-picking.test.ts \
  src/kernel/translation-preview.test.ts src/clipboard-ownership \
  src/canvas-context-menu.test.ts src/shape-creation.test.ts \
  src/selection-hierarchy-return.test.tsx src/ImportNotice.test.tsx \
  src/layout- \
  src/model-layout src/all-assets-layout.test.ts src/canvas-color-picker.test.ts \
  src/canvas-ops-paste.test.ts src/canvas-workflow-shortcuts.test.ts src/clipboard- \
  src/design-copy src/features-grid-proto-data-fig.test.tsx src/import-fig-layout.test.ts \
  src/inspector-label-layout.test.ts src/pixel-grid.test.ts src/property-clipboard.test.ts \
  src/property-units src/shape-builder src/smart-paste.test.ts src/source-layout.test.ts \
  src/frame-presets src/effect- src/align- src/selection-properties.test.ts \
  src/selection-outline.test.ts src/selection-scale.test.ts src/selection-handles.test.ts \
  src/selection-size-label.test.ts src/selection-chrome-label.test.ts
node ../../scripts/run-test.mjs -- bun run test --maxWorkers=1 --config vitest.overlay-mounted.config.mts \
  src/canvas-overlay-ui-ownership.mounted.test.tsx
node ../../scripts/run-test.mjs -- bun run test:node-entries
node ../../scripts/run-test.mjs -- bun run test:render-contracts
node ../../scripts/run-test.mjs -- bun run test:renderer-contracts
```

额外硬件冒烟与 Figma 视图回放采用仓库 `1d9f03de1b4385611d3081afcd04a1a1e4f48c92` 的 `smoke-gpu.mjs`、`check-figma-view-tools.ts --electron` 和 `assertCurrentDesktopBuild`，将应用路径指向候选。没有从该提交引入 Figma 样式。USWDS/Carbon 手动附加测试要指定 `SKETCH_OFFICIAL_DIR`、`SKETCH_CARBON`、`USWDS_PREVIEW_PNG` 与 `FUTUREOX_TEST_RELATIVE_SKETCH`。参考文字图由公开 USWDS 的 text-previews.pdf 以 `pdftoppm -r 72 -png` 生成。

以下命令从公开 USWDS 库生成本轮使用的 Poppler 字体参考，然后跑全部 Sketch 套件。临时图像由测试包装器清理。

```sh
export SKETCH_CARBON="$SKETCH_OFFICIAL_DIR/Carbon_DataViz_Master_v2.sketch"
export FUTUREOX_TEST_RELATIVE_SKETCH="$PWD/testing/fixtures/user-regression-20261109/test.sketch"
node scripts/run-test.mjs -- sh -c 'set -e;export USWDS_PREVIEW_PNG="$FUTUREOX_TEST_RUN_DIR/samples"
mkdir -p "$USWDS_PREVIEW_PNG";unzip -p "$SKETCH_OFFICIAL_DIR/uswds-colors.sketch" text-previews/text-previews.pdf > "$USWDS_PREVIEW_PNG/input.pdf"
pdftoppm -png -r 72 "$USWDS_PREVIEW_PNG/input.pdf" "$USWDS_PREVIEW_PNG/p"
cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel --no-fail-fast --test "sketch*" -- --include-ignored --nocapture'
```

渐变的 GLSL 局部比对在仓库根目录运行。整份生成器的检查结果单列。

```sh
python3 design-studio/scripts/generate-rational-glsl.py --check
python3 - <<'PY'
from pathlib import Path
from runpy import run_path
translate = run_path('design-studio/scripts/generate-rational-glsl.py')['translate']
wgsl = Path('design-studio/crates/design-kernel/shaders/vector.wgsl').read_text()
glsl = Path('frontend/design-client/src/kernel/gpu/vector.glsl').read_text()
source = wgsl[wgsl.index('fn sketchDecode('):wgsl.index('fn linearGradient(')]
result = glsl[glsl.index('float sketchDecode('):glsl.index('vec4 linearGradient(')]
assert translate(source).strip() == result.strip() and 'sketchPerceptual' in result
print('Sketch perceptual gradient translation matches')
PY
```

## 样本、产物与日志摘要

以下 SHA-256 对应本次本地运行。日志按用例编号列出退出码。没有把本地原稿、工作区数据或原始图片提交到仓库。构建后只增加此验证记录和索引。

| 产物或输入 | SHA-256 |
| --- | --- |
| build-manifest.json | `09e711efc0387b2fe5dbdeec445d024113c26d853026bfa7463c0b369677dac2` |
| design_kernel_bg.wasm | `dd23483e12daf58fea69f7d9f4417b3e58f06f5f6f73fe39fbf6a9b94dc6702a` |
| index-BM_8cetO.js | `a2348a7076453779e6874cbe2f029fea2f6a0267c27214d34bf251060c63b9f9` |
| design-render | `ca382705b128b7e4128b7a85bf4c0cdb2e95eb8f05293942596959cd8f8d9b9b` |
| design-prepare | `015692ab001cf4ec16ac73b42ed4baee6ecb04cffdfc59a38eb76efc8e78d4a8` |
| futureox-design-desktop-backend | `09e63744347fd2bda5568646289a40ed8141694293ce56321a314d995e7385d8` |
| design-studio/Cargo.lock | `37276f1e52b42a9ba0eaa28bdfcc7e0e9615fe8cc9a1b416cff1f24f9a7fdd71` |
| frontend/design-client/bun.lock | `4c35adcf2dcbe6169e858649897a4d2a23febaf3795fe7aef72a474fc8051168` |
| frontend/design-desktop/bun.lock | `4e5e1e8dfd7e301e2ad350f4caaee33e1ae67d1d5eac3bdda3ad98e9db2ff7ce` |
| testing/fixtures/user-regression-20261109/117.sketch | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| design-studio/crates/design-kernel/tests/sketch_container_pixels.rs | `b297fb403edeadd3bacc08e5e165f0d6db8398c91cd95ab1101ad54c925e1935` |
| design-studio/crates/design-kernel/tests/sketch_color_interpolation.rs | `dd0ad17edd1b1682d90e495bb4b12c846f3ef50af579ebb4a4bb4cffc63aef5b` |
| frontend/design-desktop/test/check-sketch26-workspace.mjs | `f3f1fea10ca2fb1fa18db6650540b0e7a8bc5076cd76c8e27312f57d88a469d2` |
| sketchtool 238420 | `4ef39c2feef45273810f90955ed4bf55aec7a78224eb0f771601164f4282008c` |
| 公开 USWDS 库 | `e0d8642c959245b013d7dcc44ec61b461ae5de6a277aad328eb4c305d22ab33f` |
| USWDS 桌面改名辅助脚本 | `0c85989a8a26950c677383912ca04fd27146e616b695faf962a407f8bf1ca830` |
| 选中子层窗口截图 | `4f3c0c8cc17b42c8e6b03d9b42968260583a5bdccba8a46bc799a83fefe85b00` |

| 日志用例 | 退出码 | SHA-256 |
| --- | ---: | --- |
| backend6 | 0 | `59ffb622a1ef8abb889077ae6478ba927f5388bffa0fc32af9266963e2956eb1` |
| build7 | 0 | `76e7fc386069531faa0c72d4eed0e3c57e5d069382ece4111be89e3ba4a70fd9` |
| cpu-smoke7 | 0 | `85d71cb43dcb7354b1b52ff42c24f7e168268b8e4b3564d70887ed966ac6881a` |
| editing7 | 0 | `9e5b0360b66b169b61ac45669e06abe0584a6cad7ec53cea70484be744ceda7b` |
| entries6 | 0 | `335b31408a316d5052f95551eb4f3b0a93509a941e5f205c3fa746d0890ee140` |
| exports6 | 0 | `08c32fda9f0d1c43e1eafe87e3da492e7334c80b2e6a27aefa4e17f85d6007a6` |
| figma7 | 0 | `629d5d20a1b5e6813dba0a3c6955cebce4daf52c4b53d53f1fabe1adf7ad6c21` |
| file1177 | 0 | `373adba6911d1c55e09adca48c576afe75469a94fc2d369c940ea8a3c884b320` |
| glsl | 1 | `39b635ef65e6328aafa1e4c0fec13e8dc5cd79de6fed2e678bf38bd335105db4` |
| gpu-smoke7 | 0 | `be4ce16a55aecd003494ef3a28b4600dc4727da2716716c775f224784df82636` |
| imports6 | 0 | `ae0af517a0d464e9939ac0c15bb5782571be224a38057c09612bf772abf79974` |
| inspector7 | 0 | `4b491d995b0aa52473c68b535bd73ae58137dc656e087ddc1400bcd8f3074fcc` |
| layout7 | 0 | `237dac16ab55ad348b62f165bf71b53ffb535184a06f4c611d1b22168a726a4c` |
| library7 | 0 | `e8e9a31042eb497996db05813fdfeac1c1afdb40958ed967d9d9b87bd8746ba9` |
| menu6 | 0 | `31f0d2e218ecc945a8b9b1e8820f860f838b09c7147005a922678961777c3997` |
| metal6 | 0 | `710e7d86f83035c2d0dab0d992baf5a5cd69a62f145b2e55c0c79d609e68349e` |
| negative-layout | 1 | `47f1a1b32ee8186810b23df1cdcc4f15f99c1d0133af25f82dd30df7811ea37c` |
| negative-tabs | 1 | `2080c77c3144098dbb5eab15500feb88fc28313cab87f68d192dc74186aa2bf0` |
| negative-uswds | 1 | `232d3f47fe46c2b740f059e9250b7fca6587cdb6b5d32b1de75e2fe55f1084d1` |
| overlay6 | 0 | `fe961f2bec0810da06b5971001a6554f267f41cd609e71cd794af1259c021dfb` |
| png1177 | 0 | `8cd263bb61d0d07de8c4c30a149a511c9f4bbe70bdadfb2a47456e5ff3cb41fd` |
| product7 | 0 | `cba0c15842edbd9662fb30fb0a336f20c7ada41d0843ac5eb24ca639cb0fa3f6` |
| render6 | 0 | `4ddfd12fa556b940d4af9e957abb5b34ba0ca0b3e71fcad9cd181c30faba8003` |
| renderer6 | 0 | `9e6d8d1b17e31b426910790da98a8a692cfb8999fd1d0618f197b3b27498eb77` |
| rs-entire | 0 | `38c580e430e29bd232e33ec5b245a7e3e78aecbc9401cf4bec0f98201ed03358` |
| rs-source6 | 0 | `1135216d8f1475e4e61d3b4011f51dc14ed62b57a90677b1969d655b7ac247f3` |
| rs-trim6 | 0 | `e0c96edda36811a91a9589de38c14ee36c544247d58367a3c2f0e0dba00b306c` |
| styles7 | 0 | `1f35b5ae2969cd6e64ab73ecc6114532d3b0fa36ff5bd0f60f38d68988719c2c` |
| toolbar-sketch7 | 0 | `15b1b7edf6e87253375b0b14415fc8582fb004826e9790d26be0adbdfe6d361a` |
| toolbar7 | 1 | `c31727c4ebf4e3968709b8716e300eee31eb6abf31e693f691857d242d6cfe6a` |
| usdesktop2 | 0 | `d021a90fc11423e40768ced904e6ca467c9850bfe154cbfe99d467306fbd1672` |
| uswds6 | 0 | `c5050dd4a6a05ba03a288ad849d473cbb0db09332f97933fa2b90d65bdcdd5f0` |
| vitest6 | 0 | `a57098d2d69736b2eff3768099b8628ecf6d1014015cf933b62aa3ec1f73565d` |
| workspace7 | 0 | `22f05d5a29848d52d832a8e38e9370fa0c80b1c28d8d96ba5bdd1ed5c797b2e2` |
| workspace7captured | 0 | `22f05d5a29848d52d832a8e38e9370fa0c80b1c28d8d96ba5bdd1ed5c797b2e2` |
