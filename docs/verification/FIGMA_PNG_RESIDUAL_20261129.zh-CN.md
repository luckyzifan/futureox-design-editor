# 2026-11-29 Figma PNG 残留：50% 蒙版、圆角与 Products

基线 `b8d76fb36872279a820eca4df212e7d7bafa28b7`。本记录只覆盖这次 Linux CPU 运行。官方 Figma 桌面检查器、Electron 和硬件 WebGPU 均为 **NOT_RUN**。

## #1364 50% Alpha 蒙版

CPU `figma` / `figmaSoftware` 曾把 0.5 蒙版因子保持为精确一半，最终量化成 128。官方 WebGPU 四采样路径的 mode 29 使用 `round(opacity * 65535)`，0.5 的权重是 32768，蓝叠白得到 127。仓库固定 MCP PNG `mask-half-overlap.png`（SHA-256 `0ca5df99aa33e09635247e9e0f85abb78030762e7c3727abe960a985da936c19`）整块 64×64 都是 `[127,127,255,255]`。Chrome UI 导出 `browser-2026-10-07/alpha-mask.png` 则是 `[128,128,255,255]`。

本次让 SDR CPU 导出走与 mode 29 相同的字节权重。透明背景上的半透明蓝仍是 alpha 128。带色彩管理的路径不走该字节权重。

实测命令（exit 0）：

```sh
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --test figma_software_profile_gap --test mask_precision --test figma_mask \
  --test figma_rounded_boolean_coverage official_alpha_mask_and_smooth_corner_frames_stay_exact
```

`official_alpha_mask_and_smooth_corner_frames_stay_exact`：两种 figma 配置与 MCP PNG 逐字节一致；相对 Chrome PNG 恰好 4096 个像素、最大通道差 1。平滑圆角参考仍逐字节一致。

## #1331 圆角矩形 1× / 2×

输入 FIG 与检查器 PNG 不在仓库中，无法对 issue 里的 39 / 91 个像素做对照。已有 1× `figmaSoftware` 区域导出摘要 `5df57cd348ab7b4b2c3888c296c9b9a5af6a61987e721a6a2543a98a44c121e2` 仍通过。

在同一 184×96、圆角 12、`#D9D9D9` 矩形上，1× 的 16 个采样与 2× 再盒式缩回 1× 的 64 个采样不嵌套。角点 (6,1) 的 1× alpha 为 191，2× 缩回为 159。该差来自采样格点，不是蒙版量化。把圆角改成面积覆盖会破坏已与 Figma PNG 逐字节一致的 1× 曲线参考，因此这次不改几何。

## #1363 Products 整板

`Figma-817-native-original.fig` 与 `Figma-817-native-1x.png` 不在仓库中。issue 中的像素仍只作为未复现的描述：顶栏 (1316,45) 从白变成石板色，状态点相对白色的色差大约是参考的四分之一。没有原件就不能判断缺层、图标缩放还是文字抗锯齿。
