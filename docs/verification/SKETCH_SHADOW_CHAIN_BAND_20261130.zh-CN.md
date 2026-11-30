# 叠影显示条与解析帧（2026-11-30）

对照 issue #177。基线是 `origin/main` `b9dbd144ff3518612ababbc482742d20da8bab22`。本机是 Linux x86_64、Rust 1.99.1、debug 构建。没有 Sketch 桌面、Sketch CLI、硬件 WebGPU 或 Electron Metal。

## 改了什么

一条阴影链的显示读取边以前只看最后一道阴影。半径 48 的外阴影后面再接半径 2 的内阴影时，256×256、缩放 1 的上半条（高 128）相对整幅解析帧有 486 个像素差 2 个色阶。两道外阴影、前宽后窄时，同一条上有 28 个像素差 1 个色阶。差都在条的下沿。

现在解析、无色彩管理、非文字的链取每一道阴影的三盒支撑，再和最后一道原来的 `blurRadius*2 + spread + |x| + |y|` 取较大值。单道阴影的公式不变。等半径的两道阴影仍停在原来的边上，导出帧不因此变大。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| G3 精度 | PASS | 没有放宽 16/255、1% 筛查线、256MiB 账本或 sigma 上限 |
| 官方 Sketch 桌面 | NOT_RUN | 本机没有 Sketch |
| 硬件 WebGPU / Metal | NOT_RUN | 没有 `/dev/dri`，也没有 Metal |

## 实测

```
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
cargo test --locked --manifest-path design-studio/crates/design-kernel/Cargo.toml \
  --test sketch_shadow_matrix_measure -- --test-threads=1 --nocapture
```

9 项通过，退出码 0，47.78s。修复后的叠影条与整幅解析帧逐字节相同。16 个精确覆盖格相对独立零填充高斯的超 16/255 占比仍是 0。`drop-wide64` 最大通道差仍是 8。同一 debug 构建上，`drop-multiple` 解析帧 155ms 变为 156ms，`drop-wide64` 239ms 变为 238ms。1×/2×/3× 导出相对单帧的最大差仍是 0。

Electron 44.7.0 用 `--desktop-gui-test --core-cpu-only` 直接启动，没有 `--no-sandbox`。窗口打开合成文档「Sketch shadow chain」：左侧半径 48 外阴影加半径 2 内阴影，中间两道半径 12 外阴影，右侧无阴影。状态栏是 `CPU · 294 ms · 3 图层`。这是整幅解析画面，不是 128 行显示条。

## 未跑

Sketch CLI / 桌面 PNG、硬件 WebGPU 回读、Electron Metal、macOS DMG、Windows ZIP、签名和公证。
