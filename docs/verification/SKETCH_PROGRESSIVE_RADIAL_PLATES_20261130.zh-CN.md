# 陡峭径向渐进模糊的按像素半径采集（2026-11-30）

对照 issue #473。基线是 `b9dbd144ff3518612ababbc482742d20da8bab22`（#1411 的合并提交）。本机是 Linux x86_64、Rust 1.99.1。没有 Sketch 2026.3.1、Sketch CLI、Metal 或硬件 WebGPU。

## 改了什么

径向模糊的半径沿两个轴变化。可分离的盒栈在每一遍都用输出像素自己的半径去读已经被邻居半径模糊过的图，所以陡峭椭圆比上，内核和逐像素高斯不一致。

半径坡度超过每像素 0.35、并且最强停靠点的 sigma 至少为 4 时，径向路径改为从原图采集一组恒定半径的板，再按该像素的半径做线性混合。板从 0、2 起按二倍间距排到最强 sigma；sigma 不小于 4 的板在缩小网格上计算后再放大。缓变径向、线性多停靠点和两端线性渐变仍走原来的可分离栈。画面超过约 100 万像素，或账本放不下额外表面时，也退回可分离栈，不记一次预算拒绝。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| G1 Rust 核 | PASS | 盒数、坡度阈值和板间距都在 `sketch_progressive_blur` |
| G3 精度 | PASS | 没有放宽 16 码筛查、sigma 上限或 256MiB 账本 |
| 官方 Sketch 桌面 | NOT_RUN | 本机没有 Sketch 2026.3.1 |
| 硬件 WebGPU 回读 | NOT_RUN | 着色器仍是可分离栈，没有设备回读 |

## 实测

120×90 条纹、椭圆比 0.5、四停靠点、sigma 8。只统计离边 `3σ+1`、局部 sigma 不小于 2 的像素。对照是同一函数里的逐像素二维高斯。可分离四盒是改前的生产路径。

| 路径 | 平均最大通道差 | 最大差 | 超过 16 码的像素 |
| --- | --- | --- | --- |
| 可分离四盒 | 7.264 | 28 | 148 |
| 半径板 | 1.916 | 5 | 0 |

缓变径向（椭圆比 1.5、sigma 12、192×144）生产结果仍与强制四盒逐像素相同。四盒相对三盒的内核收益仍在：mean 0.126 / max 1 对 mean 0.000 / max 0。

Release 时间，同一进程里先跑板再跑可分离栈：

| 画面 | 板 | 可分离栈 | 比值 |
| --- | --- | --- | --- |
| 120×90 | 4.87 ms | 4.64 ms | 1.05 |
| 256×192 | 22.20 ms | 21.00 ms | 1.06 |

Debug 构建里 256×192 的比值是 2.83。生产比较用 release。

```
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13
cargo test --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib sketch_progressive_blur::tests
cargo test --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test progressive_background_blur --test sketch_blur_import
cargo test --release --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib sketch_progressive_blur::tests::steep_radial_plates_shrink_the_gaussian_residual -- --nocapture
```

库内 6 项通过。`progressive_background_blur` 9 项通过。`sketch_blur_import` 13 项通过。Release 陡峭用例通过。

Electron 44.7.0 在本机 `DISPLAY=:1` 以 `--desktop-gui-test --core-cpu-only` 打开一份合成 `.fd`（蓝/橙条纹、椭圆比 0.5 的径向背景模糊、三停靠点线性背景模糊）。窗口 `renderPolicy.cpuOnly` 为 true，`data-presentation-ready` 为 true。状态行是 `CPU · 103 ms · 18 图层`。图层列出 Steep radial、Multi-stop linear 和 16 根条。画面左侧是压扁的径向模糊，右侧是从清晰过渡到模糊的线性渐变。这不是官方 Sketch PNG 对照。

## 未跑

Sketch 2026.3.1 桌面和 Sketch CLI。硬件 WebGPU 回读、Electron Metal、Mac DMG、Windows ZIP、签名和公证。WebGPU `sketchBlurBox` 仍是可分离栈，没有在设备上读回。
