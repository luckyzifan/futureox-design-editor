# Sketch 2026.4.1 广色域渐变描边、区段字重与文件回读

2026-12-04，macOS 26.3（25D125），Mac14,10 arm64，Electron 44.7.0。Sketch 2026.4.1（238420）。基线 `f7eaad98dcf3ba095b1f89d664ab6a5f276b0497`。

## 渐变描边矢量 PDF

#1762 在基线 Electron 中，画框和子图层的矢量 PDF 选项均阻断了 P3 渐变描边。候选覆盖 sRGB 与 Display P3、单条闭合矩形描边、直角或统一圆角、纯色填充和三种描边对齐。每组包含经典、感知和鲜艳的线性与径向渐变，色标具有不同透明度。导出的 PDF 保留 ICC、矢量路径、颜色着色和单独的透明度蒙版。复杂轮廓、未覆盖的蒙版、HDR 和非经典 P3 SVG 仍待完整验证。[Sketch 导出说明](https://www.sketch.com/docs/designing/importing-and-exporting/) [Sketch 渐变说明](https://www.sketch.com/docs/components-and-styles/styling/gradients/)

同一构建在 Electron 下载四份 PDF，每份画框有 18 个描边。逐份检查 ICC、24 个 PDF calculator function、18 个透明度蒙版和零图像对象。下表使用同一 Quartz 阅读器，数值为最大预乘色阶差，满刻度 255。四份项目写回的 Sketch 文件原生重开后，PNG 文件哈希与原稿相同。原生实窗也显示 P3、8 点外侧描边及选中的径向和鲜艳（Oklch）。

| 色域 | 圆角半径 | 项目 PDF 对原生 PDF | 项目 PDF 对原生 PNG | 原生 PDF 对原生 PNG |
| --- | ---: | ---: | ---: | ---: |
| sRGB | 0 | 4 | 7 | 5 |
| sRGB | 8 | 4 | 18 | 17 |
| Display P3 | 0 | 4 | 5 | 6 |
| Display P3 | 8 | 4 | 18 | 17 |

## FIG 区段字重

#1761 的基线真实检查器把 510.25 显示为 400。候选沿用文本的可编辑字重，保留来源里明确给出的 wght 和同组已支持的其他轴。试件包含继承、清空、覆盖、UTF-16 区段、固定 Bold 与显式 700。字重的来源信息随原文、区段和字体身份核对。117.sketch 的 FIG canvas.fig 校验使用上一轮哈希。[Figma 字体变体 API](https://developers.figma.com/docs/plugins/api/FontName/)

最终构建对同一文本检查 510.25、675.5、400、固定 Bold 和显式 700。图层 510.25 改为 559.5 后撤销。下载 `.fig` 后直接重新导入，及分别导入原始 Sketch 下载和原生重存副本，再次下载 FIG 后都保持预期的轴与样式表。另有 Rust 回归核对原生值改成 621.25 后以当前原生值为准。实窗打开最终下载的原始 Sketch 文件，文字可进入编辑，属性面板显示混合字体与可变字体设置。117 的 106 个文本层均保留，`canvas.fig` SHA-256 为 `c6aaf72cc2b6bbb12ceca3625b2ae68aafe1045b30a385d23f51cad0c260e4c6`。

## 原生文件验证

离线测试合成 FIG 中的图像、文字、变体组件源和实例引用。Sketch 的转换器把测试变体集拆为独立原生组件，实例仍指向正确的变体。#1763 的 UTF-16 样本在 Emoji 后发生字号错位，ASCII 与 BMP 对照通过。#1764 跟踪 FIG 写出的来源字体族。[Figma 本地文件的导入与保存](https://help.figma.com/hc/en-us/articles/8403626871063-Save-a-local-copy-of-files)

官方 Figma Desktop 回读等待桌面版下载确认及登录。离线样本只包含合成内容，可用下方的脚本复现。

## 布局切换与仓库检查

同一构建通过 7 组 Electron 回放，包括布局反复切换、选择快捷键、分栏、选区和剪贴板，及既有 P3 SVG 和 PDF 填充与 sRGB SVG 描边。另通过 129 项桌面宿主、253 项前端和一次独立的 release WASM 双路径字重预检。

按工作区 `AGENTS.md` 执行检查。仓库契约检查器来自工作区分支，分别扫主干基线与候选，既有 14 项结果相同。22 项契约和入口、65 项渲染契约、190 项 MCP 测试通过。两份隔离实现另有 60 项描边与色管、52 项文字的 Rust 定向回归通过。

## 构建与复现

候选源码 `ee50b815d88cefd928853f0162bcbaece7eb3cc8`。同一构建的工具链为 Rust 1.99.1、Bun 1.4.0、Node 26.0.0。

| 构建产物 SHA-256 | 值 |
| --- | --- |
| 构建清单 | `b64ca3f16b8ef5a878680aa2cb173df9ea21f955605c478007d6625eb3e6c99d` |
| 实际加载的 WASM | `ad3d1d77ebbd9d53ae4fa39b8333442448ec1391b706baae207ff4a85c586a74` |
| 原生后端 | `c22324831cf9abb46c54fd80b272919d02c506f779efcd854f4663f6f556f325` |

在仓库根目录执行。设置 `SKETCHTOOL` 为 238420 的工具，`FIG_117_CANVAS_SHA256` 为上文哈希。保留证据时，`SKETCH_GAMUT_EVIDENCE_DIR` 指向尚未创建的目录，`FIG_WEIGHT_EVIDENCE_DIR` 指向已存在的空目录，`FIG_SYNTHETIC_OUT` 指向尚不存在的合成 FIG 文件。

```bash
set -e
export CARGO_BUILD_JOBS=1
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
export CARGO_PROFILE_RELEASE_LTO=false
export CARGO_PROFILE_RELEASE_INCREMENTAL=true
node frontend/design-desktop/scripts/build.mjs --fast
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-gamut-borders.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-typography.mjs --weight-axes --range-axes --sketch-toggles
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-fig-synthetic-transfer.mjs --unicode
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-selection-routing.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-figma-isolation.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --svg
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --pdf
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs --perceptual-borders
node scripts/run-test.mjs -- node --test frontend/design-desktop/test/{keyboard-shortcuts,main,preload,sketch-menubar-1264,figma-menubar-1527,window-state}.test.mjs
(
  cd frontend/design-client &&
  node ../../scripts/run-test.mjs -- bun run test --maxWorkers=2 src/{shortcut-profiles,selection-queries,import-fig-text,import-fig-fidelity,svg-perceptual,import-svg-compatibility,sketch-pdf-gradient-border}.test.ts src/{canvas-selection-workflows,figma-chrome-shortcuts}.test.tsx
)
```
