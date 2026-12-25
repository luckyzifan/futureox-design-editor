# 离桶精确视口的有界稳定复用 · 2026-12-15

## 范围

对应 issue #3112：原生 CPU tiled 路径在 1.25× 等离桶缩放下，静止相机每帧重新走
`render_unretained`；同时 `TiledFrameHost` 把 mip bucket 的 `NoChange` 计入
`unchanged_frames`，把实际重绘说成未变化。

本次只改 `design-kernel` 与 `design-gpu` 的 native CPU 路径，不涉及 Electron 窗口、
真实 GPU、Linux/Windows 实机或物理帧率。之前的 PR #3201 在每次离桶 miss 都复制整帧到
exact viewport cache；本轮改为有界准入，避免连续缩放/平移每个新相机都产生整帧缓存拷贝。

## 改动

- `Engine::exact_viewport_residency` 提取 exact viewport 共用的资格门槛（原
  `integer_bucket_residency` 的采样/动画/交互/文件图像源/尺寸限制），保留 x/y 有限、
  zoom 有限且大于 0 的检查；`integer_bucket_residency` 与
  `off_bucket_analytic_exact_display` 在其上分别检查 exact-bucket 与离桶条件。
- `Engine` 新增 `settled_off_bucket_exact` 相机键候选：离桶 analytic 的首次 cache miss
  只记录镜头、仍走 `render_unretained`，不复制整帧；同一 exact camera key 连续第二次
  miss 才准入（可走现有整数像素 shift 或重新栅格后 `remember_exact_viewport`）。相机键
  任一位（revision/page/width/height/x/y/zoom bits/profile/transparent/grid）不同即为
  新相机，再次从只渲染开始。连续变化 zoom/x 的新相机因而完全不向 exact/pan cache 写入
  整帧。准入后再次请求从 exact viewport cache 直接 recall。
- 保留 2 槽/32MiB 共享预算与取消时的 staging 预算检查；预算拒绝仍返回精确视口结果，
  不回退到重采样预览。damage/edit 的 revision 变化令旧 cache 失配；`set_image_mips`
  切换（不 bump content revision）现在清空 `exact_viewports`、`pan_tiles` 与准入候选，
  `set_text_quantization` / `set_source_bitmaps` 也清候选。
- `AssembledFrame` 新增 `exact_viewport_reused`：仅在从 exact viewport/pan tile 缓存直接
  recall、无栅格化时为 true。`TiledHostStats` 新增 `exact_viewport_reused_frames` 与
  `exact_viewport_rasterised_frames`（保留现有字段），`serve_frame` JSON 同时输出两键。
- off-bucket 帧在 viewport 实际重栅格化时返回 `UpdateStatus::Completed`，不再暴露 mip
  bucket 的 `NoChange`；exact 缓存复用才返回 `NoChange` 并由 host 计入
  `unchanged_frames`。aligned bucket 的普通 tile residency 路径与统计保持原行为。

## 测试

新增/更新的聚焦测试：

- `renderer_tests/exact_viewport.rs`：`stationary_off_bucket_camera_settles_into_the_exact_viewport_cache`、
  `off_bucket_exact_viewport_key_tracks_camera_flags_and_edits`、
  `continuous_off_bucket_camera_changes_never_write_exact_viewport_frames`（连续 zoom 与连续整数
  pan 期间断言 `exact_viewport_bytes()` 不增长、cache 为空/保持 1 槽）、
  `off_bucket_admission_keeps_the_existing_residency_gates`、
  `off_bucket_admission_respects_the_exact_viewport_byte_budget`、
  `toggling_image_mips_clears_exact_and_pan_viewport_caches`。
- `design-gpu/tiled_host.rs`：静止 1.25× 从第三次请求开始复用并分别计数、不可缓存模式
  （checkerboard / FigmaSubpixel / pixel preview）不计 `unchanged_frames`、离桶 backdrop
  复用、aligned bucket 统计不变。
- `design-gpu/bin_entry.rs`：`serve_frame` 的 stats JSON 覆盖首次/第二次栅格化与第三次复用。

## 验证

在 macOS arm64（darwin）、Rust 1.99.1、`desktop-dev` profile，分支
`perf/off-bucket-exact-viewport-3112-v2`（基线 `origin/main` `2593f3ac6`）上实际运行：

```sh
cargo check --locked --offline --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib --no-default-features
cargo check --locked --offline --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --lib
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib exact_viewport
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --lib tiled_host
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --lib serve_frame_reports_exact_viewport_reuse_and_rasterised_stats
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --test suite_core_3 tiled_renderer
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --test suite_core_3 zoom_coverage_hold
node scripts/check-repo-contracts.mjs
```

结果：两个 `cargo check` 通过；`exact_viewport` **19 passed / 0 failed**（1273 filtered；
首次运行时新增边界测试误把 8193×1 交给 `render_unretained`，被其正常
"Invalid render size or view" 拒绝，已改成只验证资格门槛并对 checkerboard 离桶相机
复查只渲染路径）；`tiled_host` **4 passed / 0 failed**；`serve_frame` 统计测试 **1 passed**；
`suite_core_3 tiled_renderer` **32 passed / 0 failed**；`zoom_coverage_hold` **2 passed**；
仓库契约 **0 violations**。

另在本地 `desktop-dev` 构建 `design-render` 并用合成 request（960×672、analytic、
360 个图元、frame 1400×900、`view {x:-81,y:-93}`；生成脚本为本次临时文件，未提交）复现
issue 的静止重复场景，分别运行 `--backend cpu --cpu-tiled --repeat 8` 与非 tiled
`--backend cpu --repeat 1`：

| zoom | frames | full_frames | exact_viewport_rasterised_frames | exact_viewport_reused_frames | unchanged_frames | `timingsMs` | 与单帧非 tiled 的 RGBA 差异 |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| 1× | 8 | 0 | 0 | 0 | 7 | 17.72, 0.10, 0.10, 0.09, 0.09, 0.09, 0.09, 0.09 | 0 / 2,580,480 |
| 1.25× | 8 | 8 | 2 | 6 | 6 | 46.84, 17.52, 0.09, 0.10, 0.10, 0.07, 0.08, 0.08 | 0 / 2,580,480 |

两次 `cmp`（RGBA 与 PNG）均为 0。1× 保持原 aligned tile 统计（`full_frames=0`、
`unchanged_frames=7`）；1.25× 前两次 miss 栅格化（第二次为准入渲染），第三次起从 exact
viewport cache 复用，`unchanged_frames` 与 `exact_viewport_reused_frames` 都为 6，不再
把重绘记成未变化。上述毫秒数是本机 CLI 合成观测，不是 Electron 窗口、物理帧率或
1598×1524/1024 层连续缩放基线的性能验收。

## 未覆盖

- 未运行 Electron 真窗口、真实 GPU、Linux/Windows 实机；未测物理帧时或 FPS。
- 未运行全量 Rust/JS/Electron 测试；只运行与 exact viewport / tiled host 相关的聚焦用例。
- 未在 1598×1524、1024 层连续缩放基准上复测绝对耗时；本次用确定性 cache 状态断言证明
  连续变化相机不写整帧缓存，而不是计时回归断言。PR #3201 的连续缩放回归防护依赖该不变量。
- 非 tiled 的 `render_exact` / `render()` 离桶 byte path 未加入缓存，保持原
  `render_unretained` 行为（也不会新增整帧拷贝）；本轮覆盖的是 #3112 的原生 CPU
  tiled / `TiledFrameHost` 路径。
