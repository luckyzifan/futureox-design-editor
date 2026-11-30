# 裁切位姿曲线分车道，2026-11-30

基线 `b9dbd144ff3518612ababbc482742d20da8bab22`（`#1411` 合入后的 `main`）。本记录只覆盖这台 Linux 云主机。它不关闭 #819。

## 环境

Linux x86_64，Rust 1.99.1，`desktop-dev`。没有 `/dev/dri`。Electron 44.7.0 用 `--core-cpu-only` 在 `DISPLAY=:1` 上打开过窗口。没有 Metal、硬件 WebGPU、官方 Figma 桌面、真实 FIG 或 ScreenCaptureKit。

`#1411` 已经把精确整数曲线收成 `u16`。同一份 8 个 200×280 多边形 × 4 画板的合成，松手 LZ4 仍是 834660 字节。曲线词按 12 字一组交错存放，LZ4 对高熵余数压不干净。矩形和小椭圆的包已经很小，整包改道会让它们变大。

现在只对不少于 2048 个词、至少一半词 ≥ 256、并且前 2048 词的样本 LZ4 至少再小 5% 的扫描段改成车道。FGSC 版本 3 和 `FGCU` 版本 2 记下这些段。解码先还原成交错 `u16`，再展开成原来的 `f32`。不满足条件的包仍是版本 2 / `FGCU` 版本 1。

## 同一输入

`POSE_CURVE_U16=1 POSE_PACKET_PROFILE=1`，`benchmark_pose_packet`。字节两次重复相同。

| 场景 | 基线松手 LZ4 | 本轮松手 LZ4 | 基线已确认拖动 | 本轮已确认拖动 |
| --- | ---: | ---: | ---: | ---: |
| 8×200×280 多边形 × 4 画板 | 834660 | 621896 | 464003 | 345589 |
| 40 椭圆 | 121452 | 121452 | 84901 | 84901 |
| 40 矩形 | 18286 | 18286 | 15105 | 15105 |
| 400 矩形 | 153885 | 153885 | 128851 | 128851 |

多边形松手包少 212764 字节（约 25%）。未压缩场景只多了车道目录，1154582 → 1154818。椭圆和矩形的线上字节不变。多边形展开后的曲线字与未改道的包一致。矩形包不记录车道。

多边形松手编码：基线三次是 11.05、11.44、13.20 ms；本轮暖机两次是 11.75 和 12.25 ms。拖动编码中位从 5.37–5.81 ms 到 5.89–5.98 ms。编译中位仍约 1.5 ms。这是 CPU 编译和编码，不是屏幕帧。

## 命令

```bash
POSE_CURVE_U16=1 POSE_PACKET_PROFILE=1 POSE_PACKET_COUNT=8 POSE_SHAPE_KIND=polygon \
  POSE_SHAPE_W=200 POSE_SHAPE_H=280 POSE_SHAPE_POINTS=9 POSE_SHAPE_PHASE=1 \
  design-studio/target/desktop-dev/examples/benchmark_pose_packet
cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib rectangles_keep_interleaved -- --test-threads=1
cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib curve_u16_keeps_every_geometry_bit -- --test-threads=1
cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib clipped_board_pose_reuses_confirmed_curves -- --test-threads=1
```

三项 Rust 测试通过。前端 `scene-packet-u16.test.ts` 与 `scene-packet.test.ts` 共 12 项通过，包含版本 3 车道目录还原。

## Electron 窗口

`--desktop-gui-test --core-cpu-only`，未打包的 Electron 44.7.0。首页是「最近的设计」，没有已保存文件。新建设计后，CPU 画布画出画板、灰色矩形和 180×180 椭圆。图层为画板、椭圆、矩形。状态行是「CPU · 25 ms · 3 图层」。这是 CPU 画面，不是硬件 GPU 位姿包计时。
