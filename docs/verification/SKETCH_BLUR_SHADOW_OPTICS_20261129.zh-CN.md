# Sketch 渐进模糊核与阴影矩阵（2026-11-29）

对照 issue #473、#177。基线是 `origin/main` `b8d76fb36872279a820eca4df212e7d7bafa28b7`。本机是 Linux x86_64、Rust 1.99.1、debug 构建。没有 Sketch 桌面、Sketch CLI、硬件 WebGPU 或 Electron Metal。

## 改了什么

径向和多停靠点渐进模糊以前用整条渐变里最弱的停靠点决定盒数。强度为 0 的停靠点会把强端也锁在三盒核上，强端局部半径已经大于等于 4 个设备像素时，平顶核还在。现在按最强停靠点安排第四对盒；局部半径仍低于 4 的采样把这一对当成恒等拷贝，两端线性渐变继续只用三盒。

四盒栈的单轴支撑长于原来的 `3σ+3` 捕获边。只有排到四盒的背景模糊和前景高斯才把读取范围抬到实际栈长，两端线性渐变的捕获边不变。

CPU、`design-gpu` 合成器和 WebGPU `sketchBlurBox` 使用同一套局部盒数。着色器的盒序号在 `u(12).w`；计算着色器的行晕仍占用 `u(12).z`。

17 格阴影的 CPU 路径没有改核、阈值或预算。外阴影在前、内阴影在后的组合格补进了同一套独立高斯对照。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| G1 Rust 核 | PASS | 盒数和捕获边在 `sketch_progressive_blur`；GPU/TS 只按这个数跑 pass |
| G3 精度 | PASS | 没有放宽 16/255、1% 筛查线、256MiB 账本或 sigma 上限 |
| 官方 Sketch 桌面 | NOT_RUN | 本机没有 Sketch 2026.3.1 |
| 硬件 WebGPU 回读 | NOT_RUN | 没有 Metal / 硬件 WebGPU 设备 |

## 实测

```
cargo test -p futureox-design-kernel --lib sketch_progressive_blur::tests
cargo check -p futureox-design-gpu
cargo test -p futureox-design-kernel --test progressive_background_blur --test sketch_blur_import
cargo test -p futureox-design-kernel --test sketch_shadow_matrix_measure measure_issue_177_cpu -- --nocapture
cargo test -p futureox-design-kernel --test sketch_shadow_matrix_measure outer_then_inner -- --nocapture
```

渐进模糊单测 5 项通过。含 0 强度停靠点时，强度为 1 的平台与强制四盒逐像素相同，并与三盒不同。椭圆比 0 与 1 重合；比 0.5 时主半径 48 的垂直位置 24 处场值为 1。半径场取像素中心：`x=0` 为 0，`x=0.5` 为 `0.5/192`。半径 16 的径向多停靠点背景捕获超过原来的 `3σ+3`。两端线性背景捕获仍是 `3σ+3`。`design-gpu` 检查通过。`progressive_background_blur` 9 项、`sketch_blur_import` 13 项通过。

阴影矩阵（512×512、2×、解析 CPU，对照零填充高斯 `sigma=blurRadius/2`、方形扩展、编码 sRGB source-over）：16 个精确覆盖格里，超过 16/255 的像素占比都是 0。最大通道差在 `drop-wide64`，为 8。硬阴影月牙是 `[128,128,128,255]`，显式线性管理是 `[188,188,188,255]`。半径 64 在 1×/2×/3× 导出的预算拒绝次数是 0，峰值低于 256MiB。外阴影加内阴影（spread 8）占比 0、最大通道差 2，并且与只有外阴影的画面不同。旋转 37° 格仍按面积覆盖另测，不把二值点采样的最大差 99 当成这道门。

## 未跑

Sketch CLI / 桌面 PNG、硬件 WebGPU 回读、Electron Metal、前端 vitest。着色器改动没有在设备上读回。
