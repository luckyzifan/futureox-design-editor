# 2026-11-30 圆角矩形 1× / 2× PNG 边缘

基线 `b9dbd144ff3518612ababbc482742d20da8bab22`（当时的 `origin/main`，含 #1411）。本记录是 Linux x86_64、Rust 1.99.1、`desktop-dev` CPU。没有 `/dev/dri`。Mac 桌面 Figma 原 PNG、Electron 硬件 GPU、Metal 均为 **NOT_RUN**。

## 问题

#1331 的图层检查器导出是 `figmaSoftware`。同一 184×96、圆角 12、`#D9D9D9` 矩形上，软件采样和已经与官方曲线 PNG 逐字节一致的有序 Figma 求和不一致。差异只在圆角边缘。

| 倍率 | 软件相对有序求和的不同像素 | 白底合成 | 最大通道差 | 最大 alpha 差 |
| --- | --- | --- | --- | --- |
| 1× | 39 / 17,664 | 37 | 16 | 1 |
| 2× | 89 / 70,656 | 85 | 16 | 1 |

1× 的 39、37、最大 alpha 1 与 issue 表一致。2× 的 issue 表是 91 像素、最大 alpha 17。这份 CPU 对照里最大 alpha 差是 1。issue 里的 Mac 检查器 PNG 不在仓库中，不能把那 2 个像素或 alpha 17 再对上原文件。

## 改动

透明背景上的不透明灰或彩色实色，软件导出改走与有序求和相同的四次抖动累加，并用同一套反预乘。黑白 0/255 邻域、白底彩色曲线和材质字节路径不变。

改完后 1× 与 2× 的软件导出和有序求和逐字节相同。1× 摘要 `8305cbc36227c585200d899cde37a155123968b85c4540bdbda76fa31009f8d6`。2× 摘要 `ebee5dd6bc1468317a66182d1260ba00b7e123e21af736335dfd59b8d04a49d1`。中心像素是 `217,217,217,255`。角点 (6,1) 是 `218,218,218,191`。2× 的 184×96 半径 12 与 1× 的 368×192 半径 24 逐字节相同。

## 命令

```sh
cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --lib figma_software_region_matches_the_figma_rounded_rectangle_export \
  --test figma_rounded_boolean_coverage --test figma_software_profile_gap \
  --test glass_software_profile_gap --test smooth_corner_coverage
```

退出码 0。官方曲线、布尔、半透明蒙版和玻璃软件对照仍逐字节通过。

同一矩形的软件区域导出，预热 2 次后：

| 路径 | 1× ×20 | 2× ×8 |
| --- | --- | --- |
| 基线 | 486–521 ms | 777–786 ms |
| 候选 | 495–518 ms | 789–824 ms |

三次重复的区间重叠，没有可分开的变慢。

## Electron 窗口

`frontend/design-desktop` 用 `bun run build -- --fast` 构建。窗口命令是 `electron . --desktop-gui-test --core-cpu-only`，`DISPLAY=:1`。状态栏为 `CPU · 26 ms · 1 图层`，Figma 模式，画布上有一个选中的灰色矩形。Mac DMG、Windows ZIP、签名和公证未运行。
