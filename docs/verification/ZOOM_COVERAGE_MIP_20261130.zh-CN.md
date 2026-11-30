# 离桶缩放保留桶层级，2026-11-30

基线 `b9dbd144ff3518612ababbc482742d20da8bab22`（#1411 合入后的 `main`）。本记录只覆盖 Linux x86_64 上的 CPU 瓦片测试，以及 [#131](https://github.com/luckyzifan/futureox-design-editor/issues/131) 对照当前开放议题的归属。它不关闭 #131、#59、#61、#72、#82 或 #1417。

## 改动

`Engine::assemble_tiled_frame` 在缩放不等于桶尺度、或相机平移不是整数时，仍返回未保留的精确视口。先前这条路径不调用瓦片更新，所以 1.0 之后的 1.4 合成帧没有透明洞，但 `exact_bucket_scale(1.4) = 2` 的层级 `tile_count` 为 0。现在先按该桶发布瓦片，再返回同一条未保留采样。显示字节仍是请求的采样格，不改成桶内整数贴图。`clear_other_levels` 仍为默认关闭，跨桶不会清掉上一层。

采样相位 `origin + i + 0.5` 没有改。归档上限没有改。

## 环境

Linux x86_64，Rust 1.99.1（`58cf8f9c3`，2026-10-13）。链接需要 `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`，否则 `rust-lld` 找不到 `libstdc++`。没有 `/dev/dri`，没有 Metal、Electron 或硬件 WebGPU。

## 命令与结果

未优化 `test` profile：

```bash
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --test zoom_coverage_hold --test tiled_renderer -- --test-threads=8
```

`tiled_renderer` 30 项通过，0 失败，0 忽略。`zoom_coverage_hold` 1 项通过。

同一夹具（8000×8000 纯色矩形，视口 512×384，analytic，相机 `(64, 32)`）在修复后的 `--nocapture` 输出：

| 缩放 | 桶 | 透明洞 | 可见瓦片 | 上一层 | 上一层瓦片 | raster_count |
| --- | ---: | --- | ---: | --- | ---: | ---: |
| 1.0 | 1 | 0 / 196608 | 4 | 无 | 0 | 4 |
| 1.4 | 2 | 0 / 196608 | 0 | 3 | 4 | 10 |
| 2.0 | 2 | 0 / 196608 | 4 | 3 | 4 | 10 |
| 0.7 | 1 | 0 / 196608 | 0 | 4 | 6 | 12 |
| 4.0 | 4 | 0 / 196608 | 4 | 3 | 6 | 16 |
| 1.0 | 1 | 0 / 196608 | 4 | 5 | 4 | 16 |

1.4 的可见瓦片仍是 0，因为返回的是精确视口，不是桶贴图。桶 2 已经有瓦片：`raster_count` 从 4 增到 10，随后 2.0 不再新光栅（`raster_count` 保持 10，wall 约 0.14 ms，这是未优化单次，不是性能门）。缩回 1.0 时 4× 层级仍有 4 块瓦片。`settled_tiled_frame_preserves_the_requested_sampling_lattice` 仍要求 0.9 与分数平移相对直接渲染逐字节一致，该项通过。

这些 wall 时间来自未优化 `test` profile，不能当作 #59 / #61 / #72 的停手或绘制次数。

同一测试在 `desktop-dev`（opt-level 1）上也通过。`--nocapture` 的 1.4 行是 `holes=0/196608`、`previous=Some(3)`、`previous_tiles=4`、`raster_count=10`；随后 2.0 的 `raster_count` 仍是 10。

```bash
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 \
  cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --test zoom_coverage_hold -- --nocapture
```

## Linux Electron 窗口

`node scripts/build.mjs --fast` 在本机完成，产物在 `frontend/design-desktop/dist`。然后用本机 Electron 44.7.0 打开开发窗口，参数是 `--desktop-gui-test --core-cpu-only`。`DISPLAY=:1` 可用。没有 `/dev/dri`。没有加 `--no-sandbox`。

窗口标题是「Futureox Design · 设计工作室」。从首页新建「未命名设计」，按 `R` 拖出矩形，把缩放比例写成 140 并回车。读数停在 `140%`。`.kernel-presentation` 的 `data-presentation-ready` 是 `true`，`data-presentation-backend` 是 `cpu`。画布 `canvas.kernel-surface` 的 `data-renderer` 是 `cpu`，`data-render-ms` 是 `25.90`，位图 894×865。中心像素 `(447,432)` 是 `(217,217,217,255)`，两角是 `(245,245,245,255)`。图层条写着矩形 245×238。页面脚本异常为空。画面是一块实心灰矩形，没有透明洞。

这条窗口走的是 `renderCpuFrame` → `render_rgba`。它证明 CPU 编辑窗口在 140% 能画出这块矩形。`assemble_tiled_frame` 的桶层级发布由上面的 `zoom_coverage_hold` 证明，不把这次窗口像素写成那条瓦片计数。

## #131 对照

对照日是 2026-11-30，读取的是当时的 GitHub 状态。下面只区分仍开放、已在跟踪器关闭、以及由别的开放票继续持有。没有在本机重放拓扑、`test.sketch`、FIG 或 117。

仍开放，并且仍是该项的主票：#59（连续放大模糊）、#61（缩小后立即平移）、#72（完整拓扑约 82 万次绘制）、#82（USWDS colors 文字像素）、#84、#85、#91、#131、#177、#179、#180、#282、#284。#180 里 #283 与 #285 已完成，#282、#284、#179 仍开放。

已在跟踪器关闭且原因为 completed 的原索引项：#58、#60、#62、#63、#64、#65、#66、#67、#68、#69、#70、#73、#74、#75、#76、#77、#78、#79、#80、#81、#83、#95、#103、#107、#110、#118、#120、#121、#122、#129、#130。#71 为 not planned（#1352 / #1348 复核后，8–10 万节点上下文没有稳定收益）。评论里后补的 #109、#114、#136、#140、#163、#164、#166–#176、#178、#181–#185、#196、#197、#199–#207、#210、#214、#222、#224、#286、#287、#296–#304、#324、#325 为 completed。#208 / #209 是 #206 / #207 的 duplicate。

另有开放票接住本索引不再单列的残留：#1417 记录本 SHA 上 `zoom_coverage_hold` 的 1.4 失败，本轮 CPU 修复对着它，不关闭它。#819 与 #823 仍是裁切位姿包和手形平移帧率，#1411 不关闭它们。#1416、#1265 接住已关闭 #178 之后的纹理和 group-blur 参考差。#1367 接住 `gold-preview.fig` 的组件展开拒绝。#1362 接住 64 MiB 归档门。本轮没有提高 512 MiB 归档上限。

2026-11-12 评论里的 E300 / E3000 / E20000 在 3200% 触发表面预算或停在预览，绑定的是 `c4b172d81` 与 `99c4e409d`。当前没有更新的开放产品票接管这三格。内核里超过 16,777,216 像素的表面拒绝仍是既有守卫，本轮没有放宽。

## 未运行

| 项 | 状态 |
| --- | --- |
| macOS Electron / Metal 上的拓扑、`test.sketch`、FIG、117 | NOT_RUN。本机没有这些目标，也没有那些私有原件 |
| G2 的 33 ms / 100 ms、P95、物理 scanout | NOT_RUN |
| G5 六格、REAL117×10、ICON100 的 600 张导出 | NOT_RUN。旧提交上的数字不是本 SHA |
| G7 设备丢失、取消、晚回 | NOT_RUN |
| 正式安装包与外部 AI 客户端 | NOT_RUN。仍由 #84、#85 持有 |
| macOS DMG、Windows ZIP、codesign、公证 | NOT_RUN。这台机器是 Linux |
