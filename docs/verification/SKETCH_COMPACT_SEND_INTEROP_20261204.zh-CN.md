# Sketch 2026.4.1 紧凑窗口、发送至、蒙版和文字兼容

2026-12-04，macOS 26.3（25D125），Mac14,10 arm64，Electron 44.7.0，DPR 2。起始主干 `6cc72fd2241cf6eedc90da28edc3e88b13bb87a8`。原生对照为 Sketch 2026.4.1（238420）。原生界面观察使用隔离的 Atelier 与 SendTransfer 样本。

## 紧凑窗口

原生 Sketch 接受 840 × 660，并把继续缩小的窗口限制在 800 × 660。最小窗口的两栏为 230、264 点，中间画布 306 点。从资源页按 ⌃1 可回到画布，⌃2 可重新进入资源。基线 Electron 请求 840 × 660，实际回到 1000 × 660。

候选的停靠分栏、视图控件、选区与布局切换验证如下。Figma 测试窗口回到 1120 宽，两栏回到 240 和 241。切回 Sketch 恢复 800 宽与各自显示设置。检查器收起和恢复以及窗口首选项原子写入均验证。验证涵盖原生尺寸和可点击中心。

| 内容区宽度 | 图层栏 | 画布 | 检查器 |
| ---: | ---: | ---: | ---: |
| 1280 | 230 | 786 | 262 |
| 1000 | 230 | 506 | 262 |
| 900 | 230 | 406 | 262 |
| 840 | 230 | 346 | 262 |
| 800 | 230 | 308 | 260 |

## 发送至

先在 Sketch 实窗核对同页分区、跨页分区、页根和新页面。基线 Electron 的右键菜单缺少「发送至」。候选在画布和图层列表直接列出目标，顶部「排列」打开页面或分区选择器。页面名称由编辑器持有。

同页与跨页都留在源页。点击操作结果的「转到图层」才导航并选中图层。已有分区中的 50 点间距、已有页根中的 100 点间距、空页原点、创建和单次撤销均在 Electron 复测。组件源及其放置实例的各自 ID 与共同 symbolID 由原生重开核验。已安装库的管理页不作为移动目标。Figma 原有移到页面菜单继续可用。[Sketch 移动图层文档](https://www.sketch.com/docs/designing/layer-basics/moving-layers/)

## 父画框中的旋转蒙版

测试把 21° 旋转从圆角蒙版移至父画框，并对蓝色兄弟画框施加反向旋转。原生 PNG 对照在三档缩放的两种材质下相同。项目基线的嵌套 SVG 最大差 44/255，平直边最大 11/255，超出既有阈值。候选用合成变换决定共享边缘覆盖，保持原有局部坐标。

下表与同一份原生 PNG 比较预乘分量最大差。直接旋转的两种 sRGB 对照与对应父画框案例的测量值相同。

| 场景 | PNG 1× / 2× / 4× | SVG | 矢量 PDF |
| --- | ---: | ---: | ---: |
| 父画框 sRGB | 3 / 2 / 3 | 40 | 26 |
| 父画框 sRGB 不透明兄弟 | 2 / 2 / 3 | 40 | 26 |
| 父画框 Display P3 | 3 / 2 / 3 | 未执行 | 26 |

PNG 渲染保持相同的采样与导出精度。原先的 SVG/PDF 栅格化曲边差异继续可见。这里的通过条件为具体父画框样本与原直接旋转用例。

## FIG 和原生 OpenType

基线导出 FIG 的 ZIP 压缩方式被 Sketch 自带转换器拒绝。候选将 canvas.fig 与 thumbnail.png 以 Stored 方式写入。117 的下载包从 2,983,792 增至 3,006,054 字节，包内 canvas.fig 的 SHA-256 仍为 `c6aaf72cc2b6bbb12ceca3625b2ae68aafe1045b30a385d23f51cad0c260e4c6`。首屏缩略图为 128 × 72。无法生成有界预览时，元数据明确记录 32 × 32 应用图标。下载原件通过本机禁网的 Sketch 转换器验证，重开为 1 页、752 个图层、106 个原文字串、2 张图。[Sketch 导入 FIG 文档](https://www.sketch.com/docs/designing/importing-and-exporting/)

FIG 使用原生 Kiwi 枚举写入可表示的整层 OpenType 开关。Sketch 导入原生字体描述时，三项测试开关在基线的检查器为空。候选为 30 个实证的双向标签支持整层编辑和原生两个字体描述位置的写回。不同区段或未知开关只在原文、区段与 PostScript 字体名一致时按原生数对保留。每层记账上限为 64 KiB，整份文件为 1 MiB，无法保留时展示原文件提示。外部 Figma 客户端与全部字体组合仍待验证。[Apple AAT 特性表](https://developer.apple.com/fonts/TrueType-Reference-Manual/RM09/AppendixF.html)

## 当前组合构建和回放

应用源码 `6345d53eee03829f62d51fb98af374f9377c5586`，核对源码 manifest、渲染器 WASM 与实际运行产物。Rust 1.99.1、Bun 1.4、Node 26。实窗使用 `--fast`，release WASM 使用 opt-level 1、16 个 codegen unit 与关闭 LTO。

| 产物 SHA-256 | 值 |
| --- | --- |
| 构建 manifest | `c525dca25db30e916117b8481edac0fb684c315e308bcc7d3682694b78d23a66` |
| WASM | `f4d938714ea6491256ef6fd968d3e1e3edfe76a9280f601ab41d58338b751213` |
| 原生后端 | `e681be166fae77cbde9b0df119dbc67e0153994c03b0535936c926b8d666d5a1` |

同一构建通过 12 组真实 Electron 回放、317 项前端及 133 项桌面宿主回归。原生 OpenType 样本在修改、撤销、重做后写回预期的三个数对。另一份混合区段样本保持逐区段原值并提示。既有格式和 SVG 渐变回归一并通过。

分别设置 `SKETCHTOOL` 为本机 238420 里的可执行文件，`FIG_117_CANVAS_SHA256` 为上文基线哈希。通过统一临时 profile 运行。

```sh
set -e
export CARGO_BUILD_JOBS=1
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_LTO=false
export CARGO_PROFILE_RELEASE_INCREMENTAL=true
node frontend/design-desktop/scripts/build.mjs --fast
for test in sketch-compact-window sketch-send-to sketch-figma-isolation parity-formats
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-$test.mjs"
done
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-sketch-layout-selection.mjs
effect=frontend/design-desktop/test/check-parity-effects.mjs
node scripts/run-test.mjs -- node "$effect" --parent-rotation
node scripts/run-test.mjs -- node "$effect" --parent-rotation --opaque
node scripts/run-test.mjs -- node "$effect" --parent-rotation --p3
node scripts/run-test.mjs -- node "$effect" --rotated
node scripts/run-test.mjs -- node "$effect" --opaque
export FIG_117_CANVAS_SHA256=c6aaf72cc2b6bbb12ceca3625b2ae68aafe1045b30a385d23f51cad0c260e4c6
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-typography.mjs --sketch-toggles
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --perceptual-svg
```
