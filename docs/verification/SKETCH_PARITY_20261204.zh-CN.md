# Sketch 2026.4.1 换行、库、原型和渲染复测

[#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [修复 #1707](https://github.com/luckyzifan/futureox-design-editor/pull/1707) · [对照版本、公共样本与已有流程](SKETCH_GHENT_FOLLOWUP_1696.zh-CN.md)

2026-12-04 在 macOS 26.3、Apple M2 Pro、Metal、DPR 2 上以 Sketch 2026.4.1 (238420) 为准。默认编辑窗口为 1280 × 660。原生 UI、临时文档、sketchtool、Quartz 和真实 Electron 各有不同的验证范围。#1700 是本轮的对照版本。保留 Figma 的布局、键位和原有换行间距算法。

## 先复现，再比较

| 场景 | 原版问题与修复后的观察 |
| --- | --- |
| [Stack #1703](https://github.com/luckyzifan/futureox-design-editor/issues/1703) | 旧文件省略顺序，原生首次重排会把首项挪至末行。现在保留叠放顺序，分别编辑逐项对齐和行组分布。横排、竖排各比较六种模式的首、中、末项。在 230 × 176 的水平样本中，分散对齐时首末行 Y 为 12、124。包含单行、溢出、跨行按键、边框、单独和联动内边距、格式重开及布局切换。 |
| [变体库 #1704](https://github.com/luckyzifan/futureox-design-editor/issues/1704) | 旧版源文件改完覆写后 revision 仍为 0。现在能跨集保留同路径文字、显隐及嵌套符号，并撤销、保存、重开。原版 migrate 的可见性可能是 0/1，保留导回前的源类型。可按文档或选区预览两个已安装的本地库，取消或只替换唯一匹配项。导出 foreignVariantSets 保留原始库和覆写 ID，原生重开并比较实际像素。 |
| 原型 #1688 | 旧版把右下菜单放在 (110,200)，原生和修复版为 (212,380)。第二个浮层为 (261,400.5)。画框默认、链接覆盖、拖动取消和撤销、底色、点按切换、按压、悬停、回弹、嵌套与自动连接分别验证。八组重叠布局按视觉行跳转。展开后超过 64 MiB 的测试文档只发送 36,978 字节的预览快照。 |
| 兼容导出 #1686 #1689 | 旧版在整组导出 SVG 时明确拒绝 Fade。现在保留蒙版区间、断链、隐藏层、嵌套与颜色混合，在 PDF 检查软蒙版和着色对象，并确认没有嵌入图像。sRGB 比较 SVG、PDF，Display P3 比较 PNG、PDF。 |
| [色彩 #1705](https://github.com/luckyzifan/futureox-design-editor/issues/1705) | 调整生成的 Display P3 ICC 中的 CICP。Quartz 的 P3 纯绿从 (68,255,5) 恢复到 (0,255,0)。采用 [W3C 的 12/13/0/1](https://www.w3.org/TR/png-3/#11cICP) 和 [ICC.1 的 RGB 矩阵约束](https://www.color.org/specification/ICC.1-2022-05.pdf#page=60)。 |
| [着色器 #1706](https://github.com/luckyzifan/futureox-design-editor/issues/1706) | 旧版生成器因四平面数组失败，并漏掉独立的 sample-coverage 源。现在完整生成并核对 GLSL。在 Electron 内单独编译相同源文件的 WebGL2 驱动，用 ANGLE Metal 读回 (128,128,128,255) 和浮点 (1.5,0.25,0.75,1)。产品画布仍走 WebGPU。该读回不能证明 HDR 屏幕亮度。 |

## 曲线与透明度

[圆角](https://www.sketch.com/docs/components-and-styles/styling/corners/)的原生光栅化与通用矢量轮廓的边缘略有不同。独立验证时，Quartz flatness 0.6 与 Sketch 的八种圆角 PNG 逐字节相同。以设备空间三次曲线控制点的二阶差推算边缘覆盖率，在每个边缘像素积分。命中条件只有具备来源的、位置和半径对齐设备像素、等半径、等比例、无描边及特效的普通矩形。设备半径限 1–128。保留通用曲线、矢量文件、裁切规则和四个采样平面。

下表均为整张图比较，8 位值的分母为 255。画布比较前景与页面底色的合成色。PNG 比较透明度。

| 输出 | 对照版最大差 | 候选最大差 | 差大于 16 的像素数 |
| --- | ---: | ---: | ---: |
| Electron 实窗 DPR 2，1152 × 144 | 41 | 1 | 98 → 0 |
| Electron 下载 PNG 1×，576 × 72 | 43 | 1 | 128 → 0 |
| Electron 下载 PNG 2×，1152 × 144 | 43 | 1 | 102 → 0 |

整组蒙版的视觉基准取原生 PNG，因为同版本 Sketch 的 SVG 会省略 Fade。在 64 × 64 的样本中，普通形状和 Alpha 蒙版与 sRGB SVG 最大差分别为 1、4，PDF 为 2、1。**21° 嵌套圆角 SVG 边缘仍有 67 的最大差，内部最大差为 2。** 同样本 PDF 边缘为 29，内部为 3。另核对了原生与项目透明线性、径向 SVG 经同一个渲染器读回的结果，最大差为 0。与 Sketch PNG 比较时，径向 SVG 最大差为 15。

PDF 的早期 sips 读回引入了额外的显示器配置转换，线性渐变最大差为 11。改用 Quartz 在命名的文档色域直接读取预乘通道后，sRGB 和 P3 均为 8。保留原有阈值。混合模式内核测 12 类，实窗抽查 Multiply、Screen、Overlay、Color 四类。

## 实测清单

同一 desktop-dev 构建通过 40 组 Electron 实测，包含本轮 15 组、#1700 的 14 组以及 11 项既有工作流程。显式检查窗口最终画面、下载的文件、34 条原型菜单操作、SQLite 保存及进程重启。没有用硬件模拟器代替编辑器窗口。

- 163 个前端文件 1,404 项，单独挂载的覆盖层 8 项，桌面模块 136 项通过。类型检查及三个客户端入口和渲染契约测试通过。
- 51 组 `sketch*` 使用 `--include-ignored`，362 项通过。Metal 插值及蒙版 5 项通过。互操作模块 70 项通过、1 项忽略。桌面后端 150 项通过、14 项忽略。通用颜色及保真 22 项通过。
- 原生直接导入 74 个文件，重开 75 个导出文件，21 个控制画板像素相同。228 MiB 原稿以独立副本测试，未覆盖未载入图层的任意写回。
- GLSL 生成校验和三项翻译器测试通过。未重新生成或安装发布包。

| 来源 | SHA |
| --- | --- |
| 对照提交 | `e26ebad4af3b9684968e3c01dfd5740a44975c54` |
| 候选源码 | `bbae9da45521364202a3876a889bea9a5d9e0fc1` |
| Electron 构建清单 | `d2d1ff595eefba4bd2ed4166c14d7da1fe8d63e57418de64b961fe26363f36d8` |
| renderer 和浏览器 WASM | `b82a3d8173eee93f9e858e0032347d17de830454490776768c2e1dfa63d7ff8a` |
| 原生 sidecar | `e783d4d98f0bffc7b9be11432e501b8d05c86043b2a5cea778bb159619afea7a` |
| 独立预览 HTML | `a239903867eebfc79b56aa129607a836d2e15040d7163ed587f0ecb72ab3d4c6` |
| 圆角原生文件 | `cc84497bbdc70a9a380592adb7febb6d8d14b8489af1d787cb18979da160e98d` |
| sRGB 蒙版原生文件 | `b5bf72f4bdbd8e0b7a9a61e33c096182368c47e15cdda3f9929951e529267531` |

## 复现

从仓库根目录执行，与[上轮](SKETCH_GHENT_FOLLOWUP_1696.zh-CN.md)使用相同的构建选项。设置 `SKETCHTOOL` 指向 238420 可执行文件，安装 Swift、Poppler 和 `testing/font-fixtures-requirements.txt` 指定版本的字体工具。文件与下载只写入临时工作区。

```sh
set -e
export CARGO_BUILD_JOBS=2 RUST_TEST_THREADS=1
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1 CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_INCREMENTAL=true
node frontend/design-desktop/scripts/build.mjs --fast
python3 design-studio/scripts/generate-rational-glsl.py --check
node scripts/run-test.mjs -- python3 design-studio/scripts/test_generate_rational_glsl.py
for name in stack corners prototype libraries variants shaders
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-parity-$name.mjs"
done
for kind in '' --ramps --blends
do
  node scripts/run-test.mjs -- node frontend/design-desktop/test/check-parity-effects.mjs $kind
  node scripts/run-test.mjs -- node frontend/design-desktop/test/check-parity-effects.mjs $kind --p3
done
for flag in --overrides --numeric-visibility --nested-overrides
do
  node scripts/run-test.mjs -- node frontend/design-desktop/test/check-ghent-source.mjs "$flag"
done
```

[Stack API](https://developer.sketch.com/reference/api/)、[库替换](https://www.sketch.com/docs/libraries/renaming-and-replacing-libraries/)、[覆盖层](https://www.sketch.com/docs/prototyping/overlays/)、[蒙版](https://www.sketch.com/docs/designing/shapes/masking-shapes/)、[SVG 色标](https://www.w3.org/TR/SVG2/pservers.html#StopColorProperty)。

## 限制

- 有内容的自由插槽可保存到 FD。原生符号实例无法表示任意子树，导出会明确拒绝。源文件跨集写回不能更改未载入的依赖。多义、缺失、路径变化以及不兼容的覆写保留原组件。此版本的整库替换只处理符号实例。
- 预览需要的内容本身超过 64 MiB 仍拒绝。自动连接按默认从左至右的方向和原生实测的重叠阈值推算。回弹曲线近似。
- P3 SVG、HDR 和线性光的无损矢量效果、部分混合模式、复杂画笔和渐变描边有限制。一般仿射剪切、非等比 Auto 圆角和所有曲线边缘没有全范围一致的证据。
- 没有做性能或安装包验收。系统菜单、插件、所有字体和云协作均未穷尽。
