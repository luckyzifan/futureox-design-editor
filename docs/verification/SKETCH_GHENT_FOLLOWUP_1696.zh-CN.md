# Sketch 2026.4.1 本地 Mac 编辑器的第二轮对照

[#1696 差异清单](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [#1700 修复 PR](https://github.com/luckyzifan/futureox-design-editor/pull/1700) · [初次对照](SKETCH_GHENT_20261203.zh-CN.md) · [快捷键](../../frontend/design-client/SHORTCUT_PROFILES.md)

## 比较方法

2026-12-03 以签名和公证通过的 [Ghent](https://www.sketch.com/changelog/ghent/) 2026.4.1（238420）为准。操作、坐标、状态和控件顺序取自 Mac 编辑窗口及其辅助功能树。文件和像素使用同一版本的 sketchtool 读取、修改和导出。对照样本在本地生成，未上传用户文件。2025 版本未替换。

复测使用 macOS 26.3、arm64、Apple M2 Pro、Metal/WebGPU、DPR 2、Electron 44.7.0、Node 26.0.0、Bun 1.4.0 和 rustc 1.99.1。布局主窗口为 1280 × 660 逻辑像素。每个 Electron 脚本使用单独的本地配置和工作区，实测当前 renderer、preload 和 Rust sidecar。文件对话框和下载路径定向到测试目录。CSS 拷贝仅在 Electron 写系统剪贴板前截取结果。

对照版本为 #1692 的 `fc099767092f1c3a86bdfc9eaf276274b2e75a93`。相同窗口与合成文件下，旧版整页倍率为 1.064516，界面仍能新选 EPS。在中间版本中还复现了[评论白屏 #1701](https://github.com/luckyzifan/futureox-design-editor/issues/1701) 和[点编辑丢失选区 #1702](https://github.com/luckyzifan/futureox-design-editor/issues/1702)。以下结论仅针对列出的实测场景。七组差异都有回归，**不等于所有功能和像素已经一致**。

## #1696 的逐项验收

| 原差异 | 实窗操作和结果 | 仍需区分的范围 |
| --- | --- | --- |
| #1682 界面与选择 | 230 / 262 pt 两栏、各 1 pt 分隔、786 pt 可用宽度、36 pt 工具和 25 pt 图层行。浅色、深色与独立画布底色，选中不同图层保留检查器滚动。Shift 右键按 Art、Chip、Panel 列出命中，悬停只预览，Esc 取消。核对透明度和颜色文字能否放入输入框，选区颜色可调透明度 | 保留 Futureox 布局切换、本地存储、导出与设置入口。第三方菜单、全部图标、字号和所有弹窗尺寸未逐像素比较 |
| #1693 布局和快捷键 | 画框内子层移入水平 Stack，Spot、Nest、Strip 的 X 为 10、73、216。可按排列方向换位，Shift 移至首尾，横向 Stack 按 ↓ 不移动。可在同一事务撤销或重做。隐藏 Nest 时 Strip 的 X 从 153 变为 10，启用「隐藏时留白」则保持 153。原生重开检查 flexItem | 非等比、嵌套换行与混合多选没有穷尽。网格不接收参与自动排列的子层 |
| #1677、#1685 变体与库 | 以原始属性和值的 UUID 显示重复项或缺值。点击画布虚线标签修复，覆盖普通分区中的源、自定义属性值、开关、多属性复制、匹配选区、撤销和保存。库更新、从模板置入、替换样式和组件保留位置与导出预设 | 变体集内的普通分区与一个集合嵌套另一个集合不同。跨集写回要求两个本地集完整可编辑且没有内容插槽或自定义覆写。不能改写未载入的源或假定未知库有对应组件 |
| #1688 原型 | 独立窗口、置顶、跟随选区、定位、起点、33 项菜单、自动连线、前一画框、按下和悬停显隐、覆盖层外部交互、嵌套滚动、固定图层和热区裁切。Electron 导出后由原生 diff 和 patch 修改，再重开，两个实例仅响应各自的交互 | 单次预览快照限 64 MiB。回弹曲线近似，复杂重叠目标和覆盖层定位未穷尽 |
| #1679、#1687 圆角 | 混合角型、最大圆角、旋转后的 Auto（样本为 22.28）、单角编辑、撤销、原生迁移、Electron 重开 | 非等比缩放与剪切保留原值。部分边缘抗锯齿不同，见下表 |
| #1686、#1689 Fade 和色彩 | 线性、径向、画布端点和色标、透明度、取消与单步撤销。文字、描边、阴影、普通组、组件与 Alpha/形状蒙版按作用范围合成。核对实际下载的位图、SVG、PDF 和原生文件 | 整组蒙版加 Fade 不支持无损 SVG，PDF 标记栅格化。P3 已对照原生导出的像素。HDR 屏幕显示与全链路浮点结果未逐位核对 |
| #1678、#1691 文件与颜色 | SVG 裁边开关、倍率与空图，旧 EPS 预设，单独导出受矩形蒙版裁切的兄弟层。源文件工作区内编辑颜色、撤销、修复变体和切换实例。另在 239,179,555 字节、4,421 个索引对象的原稿副本上选择嵌套子层并保存页面颜色。比较当前页全部图层和另外两页，原生重开后再核对颜色 | 旧 EPS 原生 CLI 返回 PNG，本项目保留预设并明确提示，避免输出伪装为 EPS 的文件。没有验证任意规模文件的全部编辑组合 |

## 易混淆的操作

- [Mac 快捷键](https://www.sketch.com/docs/shortcuts/mac/)中 3 和 4 的说明与 238420 实窗相反。原生按 3 高亮「镜像角度」，4 高亮「独立」。本项目依实窗处理。矩形上 Return、Tab 选 (40,54)，下一个点为 (150,54)。⇧→ 微移至 (50,54)，撤销仍在点编辑中。第一次 Esc 清空点选区，再按一次退出。另检查 5 种布尔组合和它们的撤销。
- ⌥⌘S 从 Figma 切入 Sketch，在 Sketch 画布上执行减去形状。⌥⇧⌘F 切回 Figma。命令栏可录入未占用的 ⌘ 字母组合，切回 Figma 后恢复其绑定。命令栏快捷键、评论显示、面板开合和外观仅在相应布局生效。
- ⌘1 与 ⌘2 在内容每侧加 25 文档单位后适配可用范围。页面为 111%，Strip、Art、Wash、Spot、Chip、Accent 分别为 320%、196%、238%、620%、491%、538%。
- 原生角型选择器作用于整层。本项目额外支持在单角输入框标题上右键设置角型。SVG 导出会保留可用的 Fade 遮罩，实测原生 SVG 省略了此效果。
- 原型窗口为独立渲染页，不能访问编辑器的完整桌面桥。设置起点需要匹配当前页面、版本和目标。图层评论为本地数据，提交、解决和重新显示不会向外发送消息。

## 像素比较

| 样本与方法 | 实测差值 |
| --- | --- |
| 64 × 48 三种透明渐变，Electron 下载后与原生在黑白背景上合成 | RGB、OKLab、OKLCH 最大差值 1、2、2 个 8 位色阶。WebGPU 窗口每种抽查 4 点 |
| 多色标 1×、2× 原生导出，比较透明度及合成色 | sRGB 最大差不超过 3，Display P3 不超过 5 |
| 形状蒙版和 Fade，1×、2×，整页预乘 RGBA | 最大差 1/255。单独导出遮罩保留渐隐，导出兄弟层只保留几何裁切，样本裁为 48 × 24 |
| 八个半径的圆角矩形，原生、Quartz 与内核整图比较 | Quartz 轮廓精度参数 0.6 与原生完全一致。内核 1× 有 884/41,472 像素的 alpha 不同，其中 128 个差值大于 16。2× 为 1,741/165,888，其中 102 个差值大于 16。两档最大差 43/255 |

没有为减小一个样本的抗锯齿差异更改全局渲染精度。以上色阶差值不代表 HDR 峰值亮度或所有色彩配置。

## 可复现入口

从仓库根目录执行。环境变量 `SKETCHTOOL` 指向已校验的 238420 可执行文件。需要已安装的前端依赖、完整的仓库测试样本和带 fontTools、Pillow 的 Python。

```sh
export CARGO_BUILD_JOBS=2 RUST_TEST_THREADS=1
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1 CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_INCREMENTAL=true
node frontend/design-desktop/scripts/build.mjs --fast
set -e
for test in paths variant-copy ui effects prototype-interop prototype properties variants replacement templates source copy-css
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-ghent-${test}.mjs"
done
for flag in --cross-set --large
do
  node scripts/run-test.mjs -- node frontend/design-desktop/test/check-ghent-source.mjs "$flag"
done
```

测试在启动时检查构建清单与源码是否匹配。附加的候选检查按当前源文件重新算清单并检查构建产物，包括原型入口。可设置 `SKETCH_SCREENSHOT_DIR` 保存合成图的截图。原件、用户工作区、剪贴板和原生偏好未用于写入测试结果。

### 构建和样本

源码候选为 `5cfb8edbd6e9601bae82afc1de0cdf04eb6e8585`。桌面选用 `desktop-dev`，未启用额外原生特性。文档后续单独提交，不改变构建输入。Rust 测试单独使用无增量缓存、无调试符号的 test profile。

| 构建物或文件 | SHA-256 |
| --- | --- |
| 基线 desktop-dev 清单 | `09e711efc0387b2fe5dbdeec445d024113c26d853026bfa7463c0b369677dac2` |
| 候选 desktop-dev 清单 | `59b754c472f5821cc113a47dc3a05fa4dfb8e366b813b0ce9dc05c0ce7271117` |
| WASM（client 和桌面 dist 一致） | `1cf960eabc1496abc2af75994fb1d898337fef045a2cf6904f5f0bf6ae3bc8ec` |
| 原型窗口 HTML | `048a6ace67ff10eed91b73af7b461510f5455181884fd23bbb4fbdcec6b6fcb3` |
| 本机 Rust sidecar | `e2c7b89ec91443081439471e705b27a047df004bb0a5410403c02b8a04fe6ae3` |
| Atelier 界面样本 | `85e9449b434d1e8a6aa7c0eb1b3632e32225167f5af5e0185553cc5e4155d189` |
| 蒙版和渐变样本 | `541ed42d0e91eda36d039edbef34051f5f30ccd4c237ae16e3dd94cbee23ca3b` |
| 原型互通的输入文件 | `8282c7106a415852056f956d636246ba94cb392ac563700b01f8a8eaca877918` |
| 跨集源文件 | `908400f38990868bcc9d47e0487135a43409a2fc42da2f6e35cb6a0cd48342a0` |
| `117.sketch` | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| `test.sketch` | `f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60` |
| 源文件与变体修复样本 | `067cf95121b4ecfa0438be53d9ccb3137baa5c2c90c188626b2707807a3d13cd` |

### 复测结果

| 检查 | 结果 |
| --- | --- |
| 新增 Electron 复测 | 14 组通过，包括同一源文件检查的普通、跨集和大型文件三种模式。实际核对 GPU 最终画面、手势取消、窗口开关和文件回读 |
| 已有 Electron 流程 | 11 项通过。含布局和编辑、描边、检查器导出、图层选择、Sketch 工具栏、117 原稿、本地库、117 的 PNG 下载、CPU 启动及产品流程。产品流程覆盖进程重启、SQLite 重开和 FD、FIG、Sketch、PNG 文件 |
| TypeScript / Vitest | 类型检查通过。154 个文件共 1,322 项通过。单独挂载的画布覆盖层 8 项通过 |
| Node | 136 项桌面模块测试和 1 项 Sketch 会话测试通过。client 的 node-entries、render-contracts 和 renderer-contracts 分别为 131、65 和 55 项通过 |
| 原生互通 | 74 个导入样本全部直接打开，含 77 页、93 个顶层图层。原生重开 75 个导出文件。对照脚本中的 21 个画板像素相同 |
| Rust、Metal 与大文件后端 | 51 组 `sketch*` 共 355 项全部通过，包含通常忽略的样本。硬件 Metal 5 项通过。互操作单元测试 69 项通过、1 项忽略。桌面后端库测试 148 项通过、14 项忽略 |
| 着色器生成 | Sketch 渐变片段的 WGSL → GLSL 翻译与已提交文件一致。生成整个 GLSL 的脚本在对照版本和本版均于数组类型解析时报 `KeyError: array<vec4<u32>,4>`，未通过 |

复测期间发现历史文字颜色在导入后从十六进制变为浮点颜色。针对与字节值吻合的历史不透明 sRGB 文字修复后重跑全部 51 组。已有描边测试仍按旧屏幕边距计算缩放。在 `5cfb8edbd` 按实窗数据修正测试的相机目标，原像素容差保留，重新实测通过。

图层和页面元数据在完整文件导出后、原生迁移前比较。迁移后再核对已编辑的颜色。未对整个 ZIP 做逐字节相等声明。

快捷键和主题切换后的图层拖动、矢量编辑、原型窗口在同一构建上重复运行。对界面底色与文档颜色不同的页面，手势使用当前可见场景生成最终画面。这样可以避免从原文档获取的背景盖住实时编辑结果。

<details>
<summary>扩展回归的命令和数据准备</summary>

客户端测试复用上方刚构建的 WASM。过滤器按文件名匹配。

```sh
cd frontend/design-client
node ../../scripts/run-test.mjs -- bun run test --maxWorkers=2 \
  src/sketch src/Sketch src/canvas-navigation.test.ts \
  src/canvas-selection-workflows.test.tsx src/page-frame-chrome.test.ts src/adaptive-panels.test.tsx \
  src/ui-mode.test.ts src/selection-hierarchy src/selection-blue.test.ts \
  src/app-operation-flows.test.tsx src/figma-chrome-shortcuts.test.tsx src/figma-individual-strokes-1508.test.tsx \
  src/chrome-acceptance.test.tsx src/shortcut-profiles.test.ts src/shortcut-dom.test.tsx \
  src/kernel/gpu/canvas-overlay.test.ts src/layer-find-panel.test.tsx src/selection-color-select.test.tsx \
  src/canvas-material-handles.test.ts src/components.test.ts src/grid-overlay.test.ts \
  src/layout-constraints.test.ts src/command-search src/clipboard.test.ts \
  src/prototype src/tool-registry.test.ts src/page-edit-scope.test.ts \
  src/node-export src/layer-export.test.ts src/figma-view-tools.test.tsx \
  src/paste-over-selection.test.ts src/selection-queries.test.ts src/figma-selection-chrome.test.ts \
  src/import-svg src/export-svg src/svg-import \
  src/import-heic src/import-gif src/import-tiff \
  src/export-heic src/export-tiff src/export-pdf-vector-selection.test.ts \
  src/native-export src/figma-frame src/kernel/spatial-pose-picking.test.ts \
  src/kernel/translation-preview.test.ts src/clipboard-ownership src/canvas-context-menu.test.ts \
  src/shape-creation.test.ts src/selection-hierarchy-return.test.tsx src/ImportNotice.test.tsx \
  src/ghent src/pen-geometry src/CanvasEditPreview \
  src/edit-preview.test.ts src/selection-handles src/engine.test.ts \
  src/SketchPointControls src/aria- src/point \
  src/vector src/keyboard-nudge.test.tsx src/canvas-view.test.ts \
  src/electron-resize-rotate-boundaries.test.tsx src/interaction-repair.test.ts src/all-assets-plan \
  src/source-scene-patch src/PrototypeWindow src/utility-tools \
  src/local-review src/layout- src/model-layout \
  src/all-assets-layout.test.ts src/canvas-color-picker.test.ts src/canvas-ops-paste.test.ts \
  src/canvas-workflow-shortcuts.test.ts src/clipboard- src/design-copy \
  src/features-grid-proto-data-fig.test.tsx src/import-fig-layout.test.ts src/inspector-label-layout.test.ts \
  src/pixel-grid.test.ts src/property-clipboard.test.ts src/property-units \
  src/shape-builder src/smart-paste.test.ts src/source-layout.test.ts \
  src/frame-presets src/effect- src/align- \
  src/selection-properties.test.ts src/selection-outline.test.ts src/selection-scale.test.ts \
  src/selection-handles.test.ts src/selection-size-label.test.ts src/selection-chrome-label.test.ts
node ../../scripts/run-test.mjs -- bun run test --maxWorkers=1 --config vitest.overlay-mounted.config.mts src/canvas-overlay-ui-ownership.mounted.test.tsx
for suite in test:node-entries test:render-contracts test:renderer-contracts
do
  node ../../scripts/run-test.mjs -- bun run "$suite"
done
node ../../scripts/run-test.mjs -- node scripts/check-sketch-native-import.mjs "$SKETCHTOOL"
node ../../scripts/run-test.mjs -- node scripts/check-sketch-native-export.mjs "$SKETCHTOOL"
cd ../..
```

Rust 全组需要原生 Sketch、macOS CoreGraphics、Poppler、[上一轮的公共样本目录](SKETCH_GHENT_20261203.zh-CN.md)和仓库中的回归稿。设置 `SKETCH_OFFICIAL_DIR` 和 `PYTHON` 后执行。

```sh
export SKETCH_CARBON="$SKETCH_OFFICIAL_DIR/Carbon_DataViz_Master_v2.sketch"
export FUTUREOX_TEST_RELATIVE_SKETCH="$PWD/testing/fixtures/user-regression-20261109/test.sketch"
node scripts/run-test.mjs -- sh -c 'set -e
export USWDS_PREVIEW_PNG="$FUTUREOX_TEST_RUN_DIR/samples"
mkdir -p "$USWDS_PREVIEW_PNG"
unzip -p "$SKETCH_OFFICIAL_DIR/uswds-colors.sketch" text-previews/text-previews.pdf > "$USWDS_PREVIEW_PNG/input.pdf"
pdftoppm -png -r 72 "$USWDS_PREVIEW_PNG/input.pdf" "$USWDS_PREVIEW_PNG/p"
cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel --no-fail-fast --test "sketch*" -- --include-ignored --nocapture'
node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests --test sketch_interpolation -- --include-ignored --nocapture
node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib interop::tests
node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend --lib
```

</details>

## 未做的验收

未修改 Figma 专用布局，也没有执行性能验收。Mac 原生系统菜单、字体全集、复杂路径、输入法、各类资源库、插件和 SketchAPI、云端协作、Web、iOS 和安装包发布均不在本轮通过声明中。

对照资料包括 [图层选择](https://www.sketch.com/docs/designing/layer-basics/selecting-layers/)、[Stack 布局](https://www.sketch.com/docs/designing/stack-layout/)、[变体](https://www.sketch.com/docs/components-and-styles/variants/)、[原型预览](https://www.sketch.com/docs/prototyping/previewing-prototypes/)、[原型链接](https://www.sketch.com/docs/prototyping/adding-links/)、[显隐](https://www.sketch.com/docs/prototyping/customizing-layer-visibility/)、[Fade](https://www.sketch.com/docs/components-and-styles/styling/effects/fade/)、[导入导出](https://www.sketch.com/docs/designing/importing-and-exporting/)和 [EPS 导入限制](https://www.sketch.com/support/troubleshooting/mac-app/import-eps-files/)。
