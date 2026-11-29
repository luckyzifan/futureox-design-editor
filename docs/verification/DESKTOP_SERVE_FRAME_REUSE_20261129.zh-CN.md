# 桌面 serve_frame 重复帧复用，2026-11-29

基线 `origin/main` `b8d76fb36872279a820eca4df212e7d7bafa28b7`。本记录只覆盖桌面 `design-render serve` 在重复、静态、直接视口上的编译与绘制决策。它不关闭 #72 或 #823，也不声称冷帧绘制次数、手形平移或硬件 GPU 已改善。

## 改动

`serve_frame` 先问 `TileCache::prepare_desktop_draw`。谱系和渲染选项都与上一帧已呈现的直接视口一致时，直接交回那一帧的字节，不再调用 `compile_gpu`，绘制次数为 0。否则仍先编译；编译出的场景若是直接视口，呈现之后保留。像素预览和导出产生的重采样裁切返回 `DesktopAdmission::Reject`，不进入直接视口缓存，也不清掉此前的直接视口帧。加载新文档时沿用原有的 `TileCache::clear`。

谱系是既有的 `static_scene_revision`：内容修订、字形原点量化、图像 mip。布局未完成或文档带动画时为 `None`，此时不保留。这不改 #814 已合并的源节点复用。

## 命令

Linux x86_64，无 `/dev/dri`，无 `vulkaninfo`。Rust 1.99.1。`LIBRARY_PATH` 含 `/usr/lib/gcc/x86_64-linux-gnu/13`，否则内核 cdylib 链接找不到 `libstdc++`。debug 测试配置，未做 release 计时。

```bash
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib tile_cache:: -- --test-threads=8
cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --bins
```

`tile_cache::` 15 项通过，0 失败，0 忽略。`design-render` 二进制检查通过。

同一 600×600 直接视口连续 4 次 `prepare_desktop_draw`：1 次编译（`DesktopAdmission::Present`），之后 3 次为 `Replay`。重放帧 `draw_calls = 0`、`submissions = 0`、`scene_compiles = 0`、`scene_reuses = 1`、`tiles_rendered = 0`，且 `tiles_cached > 1`（越过 512 像素瓦片边界）。重放前后 `gpu_compile_cache_stats().prepareReuses` 不变，说明没有再进入 `compile_gpu`。重放 RGBA 与所保留的呈现缓冲逐字节一致。短一字节的缓冲不会替换已保留帧。

另测：带线性缓冲的 16×16 重放逐值一致；像素预览（`presentation`）与 `figma` 导出（`resolve`）为 `Reject`，预览之后原来的直接视口仍可重放且 `prepareReuses` 不变；相机变化不交回上一相机的字节；`clear` 后未命中；布局未完成时 `gpu_scene_lineage()` 为 `None` 且不保留；带动画的文档两次都是 `Miss`。曲线缓冲超过分区阈值时，带 `presentation` 的场景在分区之前被拒绝。

## 未运行

| 项 | 状态 |
| --- | --- |
| 硬件 GPU、软件 GPU、GUI、Electron 手形平移 | NOT_RUN。本机没有 GPU 设备 |
| 冷帧绘制次数，包括 #72 的约 82 万次绘制 | NOT_RUN。重复帧绘制降为 0，不改变第一次 `gpu.render` 或分区合成的绘制数 |
| 平移中的帧 | 相机变化会未命中并重新编译、重新绘制。#823 的手形平移差距没有在本机复测 |
| WASM、真实 117、G2/G5 | NOT_RUN。桌面入口链的是原生 crate，本次没有重建 WASM |
