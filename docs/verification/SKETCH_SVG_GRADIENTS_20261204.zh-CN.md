# Sketch 2026.4.1 的 SVG 渐变与路径边界

2026-12-04，针对 #1738 和 #1743。使用本机 Sketch 2026.4.1（238420）的 `sketchtool` 处理合成文档。对照输出为图层的原生 PNG。没有修改 Sketch 偏好设置。

## 两个差异

- [Sketch 的渐变文档](https://www.sketch.com/docs/components-and-styles/styling/gradients/) 列出 Classic、Perceptual（Oklab）和 Vibrant（Oklch）。[SVG 2](https://www.w3.org/TR/SVG2/painting.html#ColorInterpolationProperty) 的 `color-interpolation` 只接受 auto、sRGB 和 linearRGB。Sketch 原生导出的三份线性 SVG 将图层名统一后逐字节相同，Perceptual 和 Vibrant 的原生 PNG 与 Classic 最大通道差分别为 46 和 50。仅比较两个 SVG 会漏掉插值丢失。
- 在 `07d648edb` 的 Electron 中，原始色标恢复后，线性样本的原生 PNG 最大通道差仍为 72 和 93。导入线程未初始化用于画布拾取的字体上下文，SVG 路径沿用了默认的 160 × 120 尺寸。修复后，导入线程直接调用同一个 WASM 几何函数计算曲线极值。分别在 Sketch 和 Figma 布局导入二次曲线路径 `M13 7 Q77 71 141 7 Z`，在 Sketch 布局导出。原生重开得到的边界均为 `(13, 7, 128, 32)`。

## 导出选择与精度

Sketch 图层导出默认拒绝不能严格表达的渐变。在未启用单独色彩管理的文档中，对有界 sRGB 的简单线性、径向填充，可勾选“用 sRGB 色标近似渐变”。Figma 无此选项。额外插入的标准 SVG 色标可以离线显示。去掉原始色标记录后，Chromium 渲染出的像素不变。

转换前核对颜色范围。内核用曲率和 sRGB 编码函数计算细分区间，对**渲染前**每个 RGB 分量设定 `0.5/255` 的插值误差上限。透明度独立线性插值。两种模式各检验 133 组颜色，每组 4097 个采样点，相对内核预乘通道的最大偏差分别小于 `0.443/255` 和 `0.437/255`。查看器取整、栅格采样和不同位置的像素可能产生更大差值。

下表按 1×、128 × 32 的 sRGB 图层统计全部 8 位预乘 RGBA 分量的绝对差。每格为最大值 / 平均值，参考均为同一层的原生 PNG。

| 样本 | 原始 / 兼容色标数 | 原生 SVG 在 Chromium | 兼容 SVG 在 Chromium | 兼容 SVG 在 librsvg | 往返原生 PNG |
| --- | ---: | ---: | ---: | ---: | ---: |
| Paint4 线性 Oklab | 3 / 76 | 47 / 10.188 | 3 / 0.399 | 2 / 0.358 | 0 / 0 |
| Paint5 线性 Oklch | 3 / 151 | 51 / 14.072 | 3 / 0.319 | 3 / 0.279 | 0 / 0 |
| Paint8 径向 Oklab | 3 / 76 | 48 / 10.374 | 9 / 0.813 | 9 / 0.780 | 0 / 0 |
| Paint9 径向 Oklch | 3 / 151 | 51 / 14.825 | 18 / 0.773 | 17 / 0.759 | 0 / 0 |

往返步骤为 Electron 导入兼容 SVG、导出 `.sketch`，再由 Sketch 迁移并导出 PNG。逐项核对插值类型、起止坐标、径向轴比、图层尺寸和三个原始色标，包括 `0.214123456789` 的红色分量、0.7 的透明度和全透明蓝色。独立比较四对原生 PNG，Pillow 解码 RGBA 原值和按 sRGB 标记通过 ImageCms 转换后的最大通道差均为 0。这些 PNG 都带 sRGB 标记，没有独立 ICC 数据。图层导出会重设局部原点，导回的轮廓路径和包裹它的组与原矩形结构不同。线性渐变未使用的 `elipseLength` 从 1 变成 0，径向样本保持 1。

SVG 中可见的色标、坐标或透明度与附加记录不符时，导入拒绝恢复。测试还验证了样式表、类和内联覆盖。实窗篡改透明度的反例保留了编辑器当前文档和磁盘原件。导出仍拒绝 P3 的非 Classic、HDR、角度渐变、非 Classic 渐变描边和复杂合成。原始色标最多 64 个，单个渐变生成至多 4096 个，单次 SVG 导出至多 12000 个。本次未验证物理 HDR 显示、打印输出或其他软件能否恢复原始色标。

## 构建与回放

macOS 26.3（25D125），Mac14,10，arm64。Electron 44.7.0，Node 26.0.0，Bun 1.4.0，Rust 1.99.1，wasm-bindgen 0.2.130，librsvg 2.58.3，Pillow 12.3.0。窗口 1380 × 880，DPR 2，比较的是导出文件和离屏画布。合并 `19db58d6e` 后，应用源码为 `7285f27a6`，实窗脚本为 `be403f924`。WASM 使用仓库 release 配置，原生后端使用 debug。

| SHA-256 | 值 |
| --- | --- |
| 构建 manifest | `b5c40025367e3d0039ed7969aa0120b8cc27aa4f6f56e109fe57989380c45c76` |
| 渲染器 WASM | `ed361da61bd10f96b3aa3685d7f2feda660bda3e7b3d2ec384dc7f81ee7b7720` |
| 原生后端 | `003c69463402e56e3644ac6497ec7e344fd090d1fa85a694b061bd5bdb9ed262` |
| 色彩样本生成器 | `8db6483008067b554c9a14d4c112f4654bd9ac96bbcfe290e5832cbeb33f593e` |
| 渐变实窗日志 | `69020fd80e18adaa4fdc8814f4bfbae117a8d8f7ef23cfe4023a20429b370808` |
| 路径实窗日志 | `f79f9b7886a92e59846d4af3b0ba1546fbc93c195f9d4fd07cf14cbe94d9dedb` |

Rust 专项 2 项、TypeScript 类型检查、前端 12 组 92 项通过。七组 Electron 实窗均通过。P3 的纯色和 Classic SVG 在同一 P3 画布上与原生 SVG 的最大差分别为 0、1。两种色域的扩展 RGB 编辑、撤销和原生重开通过。八个矢量 PDF 样本与原生 PNG 最大差为 7。九个导出选项核对中心像素，HEIC 蓝色分量相差 1，其余一致。

设置 `SKETCHTOOL` 为上述版本的可执行文件路径。在仓库根目录构建并逐项回放，`SKETCH_SVG_EVIDENCE_DIR` 可指向新建的空目录，保留四组原件、导出与重开结果。

```sh
set -e
export CARGO_BUILD_JOBS=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export CARGO_TARGET_DIR="$PWD/design-studio/target"
node scripts/run-test.mjs -- cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel --lib svg_gradient::tests -- --nocapture
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/build.mjs --debug
for check in --path-bounds --perceptual-svg --svg --svg-import --pdf --extended
do
  node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs "$check"
done
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-parity-formats.mjs
```

## 同一构建的 FIG 文字导出

在已合入桌面构建门禁的 `73577ce1b` 上复测，应用源码 `6de45e434`。Electron 44.7.0 的开发构建使用 `--fast`。WASM 使用 opt-level 1、16 个 codegen units 和关闭 LTO。

| SHA-256 | 值 |
| --- | --- |
| 构建 manifest | `4dff5f272db242fcada17398b67ca22d4d1c00ea0e37c87ade5dfb9bcd9258db` |
| 渲染器 WASM | `bf3b8813b9776c4e3e85a91501390bff467ebeab65be37d3cb5d45b164634509` |
| 原生后端 | `c8c049dae01d14880cd461f163f50d3bbc100866f4f6390eb9c1e3dab591866c` |

在实际 Sketch 布局的文件菜单导出 FIG，下载并通过编译归档附带的 Kiwi schema 解码。基线和候选的 117.sketch 都保留 106 个文字层，两个实际下载文件均为 2,983,792 字节，SHA-256 同为 `5552c3ddbe8a0fb77c32e44d5172bd907638fad802854aaa1ff92c32c807e38d`。基线导出合成的原生 FIG 样本时丢失平衡换行。候选实际下载的 `Caption-result.fig` 保留平衡换行、末尾截断、列表间距 6.5 及变量字体宽度值 90。产物 SHA-256 为 `b0c678949a8ac6799a7345bb33dcdebb726197dfe1e1bac04a9a66df29eabfda`。

同一份开发构建通过 10 组实际窗口回放，包含上文七组图像与文件检查、FIG 下载、布局切换和跨容器选择。合成 SVG 的四份原生重开结果独立复核，Raw RGBA 和 sRGB 解码逐字节相同。176 项前端互操作检查与 131 项宿主检查通过。

此项覆盖图层级字段和现有 Sketch 文件转换。区段字体轴、OpenType 开关、WebP/TIFF 预设以及外部 Figma 客户端重开继续跟踪于 #1741。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-typography.mjs
```
