# Sketch 内阴影窗口与整帧（2026-11-30）

对照 issue #177。基线是 `b9dbd144ff3518612ababbc482742d20da8bab22`。本机是 Linux x86_64、Rust 1.99.1、release 构建。没有 Sketch 桌面、Sketch CLI、硬件 WebGPU 或 Electron Metal。

## 改了什么

无色彩管理的解析路径上，单个内阴影的工作矩形以前只保住形状本身。三盒核的后两次会读到前一次已经扩出形状的中间值；窗口外被当成 0，整帧却还留着那些值。负扩展把这个缺口再撑开一圈。

现在单个解析内阴影使用和外阴影相同的读取边：三盒半径之和，加上扩展、偏移和 2 个设备像素。整帧的图层边界仍然更小，所以整帧矩形不变。预算、sigma 和 16/255 筛查线没有放宽。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| G3 精度 | PASS | 整帧对照独立高斯的最大差和占比与基线相同 |
| 显示窗口 | PASS | 17 格各 5 个 128×128 窗口与同一 512×512 解析帧逐字节相同 |
| 官方 Sketch 桌面 | NOT_RUN | 本机没有 Sketch |
| 硬件 WebGPU 回读 | NOT_RUN | 没有 Metal / 硬件 WebGPU |

## 实测

`LIBRARY_PATH` 指向本机 `libstdc++`。

```
cargo test --release --locked --offline --manifest-path design-studio/crates/design-kernel/Cargo.toml --test sketch_shadow_matrix_measure -- --nocapture --test-threads=1
```

9 项通过，4.43s。

基线同一命令在修复前：内阴影窗口与整帧不一致，其余整帧指标如下。修复后整帧指标相同。

| 格 | 修复前窗口 | 修复后窗口 | 整帧最大通道差 |
| --- | --- | --- | --- |
| inner-blur12 | (64,80) 最大 1、505 像素；(160,120) 最大 2、580 像素 | 最大 0 | 1 |
| inner-spread-negative | (64,80) 最大 4、1946 像素；(160,120) 最大 8、1482 像素 | 最大 0 | 1 |
| 其余 15 格 | 5 个窗口最大 0 | 最大 0 | 与基线相同，wide64 为 8 |

16 个精确覆盖格超过 16/255 的占比仍是 0。`drop-wide64` 1×/2×/3× 导出拒绝次数 0，峰值 5,710,976 / 20,527,872 / 41,145,088 字节，耗时 5 / 39 / 135 ms，与基线相同。硬阴影月牙仍是 `[128,128,128,255]`。

## 未跑

Sketch CLI / 桌面 PNG、硬件 WebGPU 回读、Electron Metal。这不是 17 格对原生 Sketch 的闭合。
