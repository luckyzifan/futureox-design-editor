# Sketch 2026.4.1 选择、原型起点、渐变描边和 FIG 区段轴

2026-12-04，基线 `49ea29eb57187ac1f666136aef2b42c7141af452`，macOS 26.3（25D125），Mac14,10 arm64，Electron 44.7.0。原生对照为 Sketch 2026.4.1（238420）。证据范围为这些交互和文件样本。

## 选择与布局交接

- #1754 在真实 Electron 中，Sketch 画布生效后以同一应用的合法 IPC 复现旧 Figma 菜单仍在的状态。基线从 Art 按 ⇧⌘A 选到 Stack 和 Wash。修复后，实际窗口让当前画布处理三个选择相关键。Sketch ⇧⌘A 选 Art 和 Stack，⌥⌘A 能组合两形状且可撤销，⇧⌘M 匹配图层。Figma 的反选和匹配按原键运行。两套原生「编辑」菜单仍可点击。[Sketch Mac 快捷键](https://www.sketch.com/docs/shortcuts/mac/)
- #1758 从 Sketch 的自动名 First heading 发起匹配时，原生选中同样式的 Second heading、同级重复项和手动名 Manual label。不同字号和额外编组中的文字均排除。从固定名 Manual label 发起仍按名称。基线 Electron 选中同名的另一字号并漏掉同样式文字。候选保留相对父路径与当前匹配范围。Figma 对照仍按名称。[Sketch 选择图层](https://www.sketch.com/docs/designing/layer-basics/selecting-layers/)

## 多个原型起点

- #1755 独立原生文件两页共有 Cart、Welcome、Profile 三个起点。基线只留 Cart。项目用现有 flows 保存和回写额外 isFlowHome，原生取消过的标志决定当前成员。检查器显示当前页的起点，可在已开的独立窗口立即重播，也可在画布定位。画框选择菜单依照起点、编辑器当前页、其他页分组。
- 238420 实窗中，空选时默认本页图层列表前方的起点。跟随选择开启时，选中非起点画框或其子层可直接播放所属画框。关闭跟随的普通启动按已有的起点选择；显式播放独立于跟随。超过 64 MiB 的场景在内联预览使用同一已经解析的起点。[Sketch 原型预览](https://www.sketch.com/docs/prototyping/previewing-prototypes/)

## 导入导出

- #1756 简单 sRGB 直角矩形、无填充、单条无虚线居中描边，可用可移植色标近似导出 Oklab 和 Oklch 的线性、径向渐变。沿用显式选择及严格默认行为。查看器色标为近似，SVG 回导校验后恢复原始描边、色标以及原生几何。复杂描边、P3 和 HDR 非经典描边仍留在兼容范围之外。[Sketch 渐变](https://www.sketch.com/docs/components-and-styles/styling/gradients/) [SVG 颜色插值](https://www.w3.org/TR/SVG2/painting.html#ColorInterpolationProperty)
- #1759 原生 FIG 的 TextData 样式覆盖中的字体区段轴现在能够按 UTF-16 边界读写。缺省值继承，空列表显式清空。大写自定义标签保持区分大小写，数值按 Kiwi float32 精度。试件跨代理对和组合字符，且包含默认、清空与覆盖。旧 Electron 导出这组试件时没有区段轴。继续跟踪区段 wght、无效混杂属性以及外部 Figma 客户端。保留已有的 117 FIG canvas.fig 回归测试。[Figma 文字区段 API](https://developers.figma.com/docs/plugins/api/TextNode/)

## 组合构建和实际回放

源码 `d4eb6041c99f248e8557649139bc01b2524a5d0c`。本轮实窗使用 `--fast`，release WASM 采用 opt-level 1、16 个 codegen unit 且关闭 LTO。Rust 1.99.1、Bun 1.4.0、Node 26.0.0。检查了构建清单的全部输入和实际加载的 WASM。

| 产物 SHA-256 | 值 |
| --- | --- |
| 构建清单 | `8468618dc4d1653fed8538e7c2b6cdcfc3b61085da0da2560c7afebfcca7b417` |
| 渲染器 WASM | `f42fbc6754611d1910aaf4f1fc3689c5534f545389b9de74850b8f98f4274987` |
| 原生后端 | `80465d51ee4ee37b4827359cbb132c60aae2d2a72ed4e0a5fa6a288fbe9979cf` |

组合构建通过 14 组实际 Electron 工作流、130 项桌面宿主测试、302 项前端测试，以及一次单独的 release WASM 和原生原型文件往返。外部可编辑库的打开、存储、消费者刷新、解除关联与撤销通过。五类资源的复制、删除确认、撤销及重做通过。导出的库与文档用原生 Sketch 检查了标识、位置和定义。

原生 SVG 和项目 SVG 均以 Sketch 原生 PNG 为参照，下表为最高的预乘分量差。Electron 使用 1380 × 880 的 SVG 查看器，DPR 2。按项目 SVG 回导并重新输出 Sketch 文件，四份原生 PNG 样本的 RGBA 解码一致。

| 渐变描边 | 原生 SVG 最大差 /255 | 项目 SVG 最大差 /255 | 色标 |
| --- | ---: | ---: | ---: |
| 线性 Oklab | 46 | 3 | 76 |
| 线性 Oklch | 51 | 3 | 151 |
| 径向 Oklab | 41 | 7 | 76 |
| 径向 Oklch | 51 | 12 | 151 |

现有 117.sketch 下载包含全部 106 个文本层。包内 `canvas.fig` 的 SHA-256 仍为 `c6aaf72cc2b6bbb12ceca3625b2ae68aafe1045b30a385d23f51cad0c260e4c6`。另一份 6,759 字节 FIG 试件保留区段缺省、清空和覆盖。该样本在 Electron 中导回并编辑、撤销，下载的 Sketch 文件经 238420 重开，核对原生区段描述。

从仓库根目录执行。把 `SKETCHTOOL` 指向本机 Sketch 238420 里的可执行文件。Pillow 由 `PYTHON` 指定，`FIG_117_CANVAS_SHA256` 设为上面的 117 哈希。测试脚本使用各自的临时用户资料目录。

```bash
set -e
export CARGO_BUILD_JOBS=1
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_LTO=false
export CARGO_PROFILE_RELEASE_INCREMENTAL=true
node frontend/design-desktop/scripts/build.mjs --fast
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-selection-routing.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-auto-text-matching.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-figma-isolation.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-compact-window.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-preview-starts.mjs --kernel-only
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-preview-starts.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-ghent-prototype.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-parity-prototype.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-large-preview.mjs --rtl --pinned
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --perceptual-borders
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --perceptual-svg
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --svg
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-typography.mjs --range-axes --sketch-toggles
node scripts/run-test.mjs -- node --test frontend/design-desktop/test/{keyboard-shortcuts,main,prototype-window,preload,sketch-menubar-1264,figma-menubar-1527,window-state}.test.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-library-edit.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-resource-actions.mjs
(
  cd frontend/design-client &&
  node ../../scripts/run-test.mjs -- bun run test --maxWorkers=2 src/{shortcut-profiles,selection-queries,prototype-flows,prototype-snapshot,sketch-prototype-actions,import-fig-text,import-fig-fidelity,svg-perceptual,ghent-vector-export,import-svg-compatibility}.test.ts src/{canvas-selection-workflows,prototype-playback-shortcut,ExportPanel.options,adaptive-panels,figma-chrome-shortcuts}.test.tsx
)
```
