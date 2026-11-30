# 分数相位手形平移复用上一帧，2026-11-30

基线 `b9dbd144ff3518612ababbc482742d20da8bab22`（`origin/main`，#1411 合并后）。本记录只覆盖这台 Linux 云主机。它不关闭 #823。

## 环境

Linux x86_64，Rust 1.99.1，`desktop-dev`（opt-level 1，无 LTO）。没有 `/dev/dri`。Electron 44.7.0 用 `--desktop-gui-test --core-cpu-only` 启动。窗口强制 `--force-device-scale-factor=1`，因为这台虚拟机默认 DPR 是 0.984375，缩放不是精确桶，整像素平移不会进入这条路径。

Mac DMG、Windows ZIP、codesign、notarization、Metal、ScreenCaptureKit、官方 Figma 桌面、硬件 WebGPU、原生 Sketch：NOT_RUN。这里的毫秒数不是 #823 的 120 Hz 同机对照，也不能写成 91 FPS 或 58 FPS 已经对齐。

## 内核

analytic 显示在同一分数相位上，相机只移动整数个设备像素时，复用上一张精确帧，只重画新露出的条带和效果外扩。半像素步、大跳、网格、色彩管理和过大的效果外扩仍整帧重画。整数绝对相机的 `render_cpu_frame` 仍走原来的瓦片路径。

`pan_residency`，64 个椭圆，960×540，analytic：

| 路径 | 子瓦片中位 | 子瓦片 p95 | 说明 |
| --- | ---: | ---: | --- |
| `render_unretained` | 8.460 ms | 8.552 ms | 对照，没有变慢 |
| `render` 基线（#1411 记录） | 8.6 ms | — | 每步整帧 |
| `render` 本轮 | 0.792 ms | 0.912 ms | 冷帧 8.435 ms，520 px 跳 2.415 ms |
| 单线程瓦片 | 0.195 ms | — | 没有变慢 |

棋盘格对照仍有 95416 个不同像素，这是基线上已有的差异。analytic 原点、半瓦片、分数相位、Figma 与 Figma subpixel 的 `render` 和瓦片帧像素相同。

```bash
design-studio/target/desktop-dev/deps/pan_residency-063a587ce0f04309
cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib renderer::exact_viewport_tests -- --test-threads=8
```

`renderer::exact_viewport_tests` 9 项通过。整数平移的像素与另一台引擎的 `render_unretained` 相同，图层计数也保持一致。

## Electron 窗口

CPU 呈现，`data-presentation-backend=cpu`，`data-renderer=cpu`。新建空白文档，画 6 个矩形，再点出一个 100×100 矩形。按住 Space，先把相机停在 x=40.5、y=40.5，然后每次 +24 CSS px。画布 743×762。状态芯片在平移后仍是「7 图层」。矩形向右移出，右侧被检查器裁切，画面没有抹花。

同一脚本、同一 `design-prepare` 构建方式，只换渲染器：

| 步骤 | 基线 backendMs | 本轮 backendMs |
| --- | ---: | ---: |
| 1 | 17.20 | 12.10 |
| 2 | 19.80 | 10.60 |
| 3 | 17.90 | 12.50 |
| 4 | 18.30 | 13.40 |
| 5 | 19.40 | 11.20 |
| 6 | 17.90 | 10.10 |
| 7 | 16.30 | 10.90 |
| 8 | 16.20 | 11.20 |

8 步中位从 17.90 ms 到 11.20 ms。这个时间包含原生帧往返和整帧上传，不是内核里的 0.79 ms。默认 DPR 0.984375 的窗口仍是整帧，大约 16 ms，因为缩放不在精确桶上。

G2 物理扫描和 G5 的 117.sketch 矩阵：NOT_RUN。
