# Sketch 历史返回链接、资源和渲染验证

[问题 #1714](https://github.com/luckyzifan/futureox-design-editor/issues/1714) · [PR #1715](https://github.com/luckyzifan/futureox-design-editor/pull/1715) · [资源视图](SKETCH_ASSETS_20261204.zh-CN.md) · [组件库与文件](SKETCH_LIBRARY_OPERATIONS_20261204.zh-CN.md) · [Stack、原型和渲染](SKETCH_PARITY_20261204.zh-CN.md) · [界面和快捷键](SKETCH_GHENT_FOLLOWUP_1696.zh-CN.md) · [总清单 #1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696)

2026-12-04，Sketch 2026.4.1（238420）、macOS 26.3、M2 Pro、Metal、DPR 2、Electron 44.7、desktop-dev。

## 热区的返回动画

四份历史测试稿在原生工具读入时提示不认识 `hotspot` 或 `date`。查阅归档后，前者是两份原稿的热区类名，后者位于四份原稿的 `meta.json` 创建信息。比较项目输出时另发现，旧版把返回动画改为无动画。静态画框像素没有变化，交互已发生变化。

| 条件 | 原稿 / 原生迁移 | #1713 下载文件 | 修复后下载 / 原生重开 |
| --- | --- | --- | --- |
| 前往目标画框 | 动画 1，0.3 秒 | 1，0.3 秒 | 1，0.3 秒 |
| 返回上一画框 | 动画 0，0.3 秒 | −1，0.3 秒 | 0，0.3 秒 |

旧链接在 `transition.duration` 里保存时长。识别显式动画的依据是 `animationType`。旧返回链接未指定动画时仍保留预览按前次导航推断动作的规则。单元测试分别覆盖 0、1、2、3、4、−1 和缺省值。

1. 独立启动 Electron，打开原稿。重命名目标画框并下载 .sketch，比较热区 ID、目标、动画类型和时长。用原生 `diff` 确认可读，再用 `migrate` 输出新文件，核对同样的字段。
2. 从 home 打开独立预览窗口。用画框选择器直接进入 destination，以免把前一次滑动的反向动画当成返回链接的设置。点 Go back，在两份稿中都观察到 300 ms 的滑动配置和实际横向偏移 240 → 0 pt，目标为 home。
3. 作为额外对照，仅在原生参考副本中把旧热区类名改为 `MSImmutableHotspotLayer` 并删除 `meta.created` 的旧 date 对象。项目仍直接读原始字节。把项目输出交给原生迁移，两端再由原生导出全部 1× 画框，核对按 ID 命名的 PNG 及解码后的 RGBA。两份文档和两个库分别为 8、7、1、1 个画框，全部相同，迁移与渲染的标准错误输出为空。17 个画框包含在下述 21 个对照画框内。

## 各项回归

- 52 组不同的 Electron 实测均通过。上一轮 45 组，加两份热区稿、第二版库和四组新增混合模式。相同组合复跑只计一次。桌面产品流程包括 GPU 画面、SQLite 保存与进程重启，页面异常为 0。
- 74 个原稿直接导入，75 个 .sketch 导出文件由原生工具首次重开，21 个画框通过按 ID 对照。批量工具的历史输入诊断按上一节单独复核。
- 173 个前端文件中 1,530 项通过。独立覆盖层 8 项、桌面 Node 142 项、客户端 Node 131 项、两组渲染合约 65 和 55 项通过。
- 内核 Sketch 集成测试 51 组 364 项通过，含原本忽略的样本。格式互操作单元测试 71 项通过，1 项默认忽略。后端 150 项通过，14 项默认忽略。
- 色彩、渐变、混合、蒙版和画质另有 37 项通过。硬件 Metal 5 项蒙版和插值、3 项阴影及渐进模糊测试通过。浮点与字节着色器的解析、完整 GLSL 生成核对和生成器测试通过。

## 渲染复核

下表以原生 PNG 为参考。列出的最大差来自 8 位通道。对齐设备像素的圆角和旋转变换分开测量。

| 样本 | 实测差异 |
| --- | --- |
| 普通圆角矩形，八种半径 | 1×、2× PNG 整图最大透明度差均为 1。DPR 2 实窗红色通道最大差 1。第三轮修复前分别为 43、41 |
| 自动圆角实例在不同画框中 | 两次原生渲染的最大差均为 0，原始主组件不变 |
| 21° 旋转、蒙版与渐隐 | SVG 内部最大 2，边缘最大 67。矢量 PDF 内部最大 3，边缘最大 29 |
| 透明渐变与蒙版 | 四个线性、径向和蒙版样本中，SVG 最大 15，P3 PNG 最大 14，PDF 最大 8 |
| 有底色和渐隐的混合模式 | 12 种模式、48 份下载文件。SVG 和 P3 PNG 全图最大差 2，PDF 最大差 3，最大值在 Hue。单份文件最大平均差 0.202。矢量文件内无嵌入位图。 |
| 九种导出选项 | 110 × 65 纯色图中心，HEIC 蓝色差 1。其余选项与原生值一致 |
| 117 原稿的文字裁切区域 | 对比原生参考，使用 Mac 字体替换后，差大于 16 的像素从 11,512 减至 8,421（1×），从 33,876 减至 22,790（2×）。这项测的是现有字体路径。 |

在含背景、渐隐和形状或 Alpha 蒙版的样本上对照了 Multiply、Screen、Overlay、Color、Darken、Lighten、HardLight、Difference、Exclusion、Hue、Saturation、Luminosity。其中无裁切的首项用于检查单层的混合作用范围。每种模式测试 sRGB SVG、sRGB PDF、Display P3 PNG 和 Display P3 PDF。四类格式的像素采样和解码分别保留对应色域。

剩余差异见 [#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696)。旋转曲线、字体、未支持的复杂混合及渐变、有界 P3 SVG、物理 HDR、任意历史原稿、所有菜单和外部库操作没有全量一致的证据。此轮没有更改 Figma 布局或做性能验收。

## 复现

使用[前一轮](SKETCH_ASSETS_20261204.zh-CN.md)的构建与公共样本环境。新增的针对性检查如下。

```sh
set -e
node scripts/run-test.mjs -- cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel --lib legacy_back_link_keeps_explicit_slide_direction_and_nested_duration
f="$PWD/testing/fixtures/regression/sketch-text-layout-flow"
for input in "$f.sketch" "$f/foreign-consumer.sketch"
do
  node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-sketch-file-workflow.mjs "$input" --legacy-flows
done
f=frontend/design-desktop/test/check-parity-effects.mjs
for set in '' --contrast --channels
do
  node scripts/run-test.mjs -- node "$f" --blends $set
  node scripts/run-test.mjs -- node "$f" --blends $set --p3
done
```

基线 `19fb21390ac6abf462052f6fb79a04c02cf104c9`。运行代码为 `674c6d0fd6857bcbf6e35d093355b0ff470b8b57`。混合模式测试扩展提交为 `013e178c133efaef4c62a4c050cac55bafdec938`，不影响桌面构建输入。首次构建期间有桌面脚本修改，清单检查拒绝输出。重新构建并确认清单和源码一致后才执行验收。

| 构建物或原稿 | SHA-256 |
| --- | --- |
| 桌面清单 | `4791f33deeb561320920d1b7d89153a40f450b14396a3681fd05d77dc4febe3b` |
| WASM，客户端和桌面相同 | `c59911c6832b3dd7f87f5f74f51be4e865dd3cffa0dbc94912488bc5b14cb3f0` |
| 原型 HTML | `3929cc5ded130c24bbe788f3ad616408691d26a2efd6ec8a5fbef2e7c002a848` |
| 原生后端 | `f4ce9d11db3a1275b354b291da3d872330a247717ead1f4df18d6b1c12e9584b` |
| sketch-text-layout-flow.sketch | `a03711afa291cd65ecd1ab17202ceb1ecc238285eb4cc6cce742f58e278b571b` |
| foreign-consumer.sketch | `75fa305ed3bfb96018e39b97df00ebcf0073ec872e4e45b90404e13dce12236a` |
