# 裁切位姿曲线包与手形平移测量，2026-11-30

基线 `91d59264b3f068030d8f5af3e4d7d186e924e078`（当时的 `origin/main`）。本记录只覆盖这台 Linux 云主机上能跑的 CPU 路径。它不关闭 #819 或 #823。

## 环境

Linux x86_64，Rust 1.99.1，`desktop-dev`（opt-level 1，无 LTO）。没有 `/dev/dri`，没有 `perf`，没有 Metal、Electron、硬件 WebGPU，也没有官方 Figma 桌面。这些层级都是 NOT_RUN。这里的帧时间不能当成 #823 的同机 Figma 对照。

采样相位 `origin+i+0.5` 没有改。曲线包只在每个 `f32` 都是 `0..=65535` 的精确整数时改成小端 `u16`，展开后与原来的 `f32` 位模式相同。带符号零或任何非整数仍走原来的 `f32`。

## #819 场景包

`benchmark_pose_packet` 是原生 CPU 计时：编译、编码、线程管道。不是 GUI，也不是硬件 GPU。两次重复的字节数相同。

| 场景 | 路径 | 原始 FGSC | LZ4 后 | 已确认拖动包 | 逻辑几何 | 线上几何 | 松手 LZ4 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 40 个椭圆 × 4 画板，164 节点 | 基线 | 474529 | 145820 | 127052 | 447776 | 294160 | 187814 |
| 同上 | `curveU16` | 293425 | 94328 | 84901 | 447776 | 147740 | 121452 |
| 8 个 200×280 多边形 × 4 画板 | 基线 | 2284350 | 1221791 | 681291 | 2259760 | 1230032 | 1223752 |
| 同上，重复 | 基线 | 2284350 | 1221791 | 681291 | 2259760 | 1230032 | 1223752 |
| 同上 | `curveU16` | 1154526 | 833448 | 464003 | 2259760 | 615220 | 834660 |
| 同上，重复 | `curveU16` | 1154526 | 833448 | 464003 | 2259760 | 615220 | 834660 |

顶点字节都是 0。曲线词全是精确整数（`other=0`）。多边形松手包从 1.22 MB 降到 0.83 MB（约 32%）。线上几何正好减半，因为 `u16` 是 `f32` 的一半；LZ4 之后仍更小，因为原来的 `f32` 余数块压不干净。逻辑几何字节不变。

编码变长：多边形松手编码中位从约 8–11 ms 到约 10–11 ms，多出来的是打包。编译时间没有下降。这台机器上的编译中位大约 1.5–2.2 ms，不是 #819 在真实 FIG 上记录的 30 ms 以上。真实 FIG、Electron IPC 和松手到屏幕像素的时间是 NOT_RUN。

```bash
POSE_PACKET_PROFILE=1 POSE_PACKET_COUNT=8 POSE_SHAPE_KIND=polygon \
  POSE_SHAPE_W=200 POSE_SHAPE_H=280 POSE_SHAPE_POINTS=9 POSE_SHAPE_PHASE=1 \
  design-studio/target/desktop-dev/examples/benchmark_pose_packet
POSE_CURVE_U16=1 POSE_PACKET_PROFILE=1 POSE_PACKET_COUNT=8 POSE_SHAPE_KIND=polygon \
  POSE_SHAPE_W=200 POSE_SHAPE_H=280 POSE_SHAPE_POINTS=9 POSE_SHAPE_PHASE=1 \
  design-studio/target/desktop-dev/examples/benchmark_pose_packet
cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib curve_u16_keeps_every_geometry_bit -- --test-threads=1
cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib clipped_board_pose_reuses_confirmed_curves -- --test-threads=1
```

两项 Rust 测试都通过。`curve_u16` 断言展开后的曲线字与未打包包逐位相同，拖动 PNG 与另一台引擎的同姿态 PNG 相同，已确认范围仍能少发未改曲线。

前端在本地 `desktop-dev` WASM 绑定下 `bun run typecheck` 通过。`page-translation.test.ts`、`scene-packet-u16.test.ts`、`scene-packet.test.ts`、`render-kernel.test.ts`、`frame-pose.test.ts` 共 55 项通过。这些绑定没有提交，生成目录仍被忽略。

生产请求在非 `exact` 传输和裁切原生位姿上带 `curveU16: true`。`exact` 传输仍是原来的 `f32` FGSC 版本 1。

## 裁切拖动画面

分数设备像素上，认证裁切仍盖住当前位姿时，拖动中的位块贴到最近的整设备像素。原生仍收到真实变换。画出裁切或与静止画板重叠时不贴。这是 #1389 的画面行为，类型上避开了可空 `pageTranslation.current` 和只声明一个参数的 mock 元组。

## #823 手形平移

`pan_residency`，64 个椭圆，960×540，analytic。整数平移的驻留瓦片在子瓦片步上中位约 0.19 ms，新光栅多为 0。同一视口的 `render` 每步仍约 8.6 ms。棋盘格对照有 95416 个像素不同，这是这条基线上已有的差异，本轮没有改显示路径。

官方 Figma 桌面、ScreenCaptureKit、Metal、Electron 和硬件 WebGPU：NOT_RUN。没有把这台机器的 CPU 时间写成 91 FPS 或 58 FPS。
