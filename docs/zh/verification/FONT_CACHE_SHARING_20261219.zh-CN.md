# 字体启动状态与字形覆盖缓冲共享 · 2026-12-19

## 范围与修订

- 基线：`origin/main` `edafa9229`。候选：本 worktree 的分支
  `perf/font-cache-sharing-20261219`（同一基线加本改动，实现提交见分支历史）。
- 平台：Apple M2 Pro、macOS 26.3 (25D125)、arm64，Rust 1.99.1，profile
  `desktop-dev`，`--locked --offline`。
- 本文只声明文中命令实际运行的范围。本轮没有计时基准，不声明 FPS、启动毫秒数或内存
  数字；下面的结论来自单元测试、编译检查和静态的指针/预算断言。

## 改动

| 位置 | 改动 |
| --- | --- |
| [`preparation.rs`](../../design-studio/crates/design-kernel/src/preparation.rs) | 新增 `Lane::pristine_for_shared_fonts` 与 `Preparation::pristine_font_sharing`。只有会话尚未经历任何文档/来源操作（`sequence == 0`）且两条 lane 都没有 `receipt`、`source`、`reusable`、`source_storage`、非 wasm 的 `source_access`、`engine.doc` 或 authored document 时，`enable_local_sketch_ui`、`enable_local_source_fonts`、`install_platform_fallbacks_json` 才只配置 lane 0，然后把 lane 0 的 `Fonts` clone 赋给 lane 1。其余情况保持原逐 lane 配置循环。`install_platform_fallbacks_json` 在共享路径返回 `installed * 2`，非共享路径仍返回两条 lane 的安装数之和。 |
| [`preparation/tests.rs`](../../design-studio/crates/design-kernel/src/preparation/tests.rs) | 新增 pristine 共享正对照与非 pristine 负对照；覆盖派生缓存/字体字节的 Arc 指针相等、资源戳相等、平台 fallback 计数与结果、两条 lane 与旧逐 lane 配置基线之间的字形和 PNG 逐字节一致。 |
| [`host_font_catalog.rs`](../../design-studio/crates/design-kernel/src/font/host_font_catalog.rs) | 新增 `#[cfg(test)] Fonts::shares_font_allocations`，观察默认/命名/本地面字体字节、`outlines`、`text_paths`、`rich_text_spans`、`faces`、`shaped_runs`、`shape_plans`、`measures` 的 `Arc::ptr_eq` 以及 `resources_stamp` 相等。没有改变运行期 API。 |
| [`splash-glyph/src/lib.rs`](../../design-studio/crates/splash-glyph/src/lib.rs) | `GlyphBitmap.coverage` 与 `CachedGlyph.coverage` 从 `Vec<u8>`/`Box<[u8]>` 改为不可变 `Arc<[u8]>`。缓存命中 `Arc::clone`；首次写入 `Arc::clone` 进缓存，不再 `clone().into_boxed_slice()`。首次栅格化通过 `Arc::new_uninit_slice` 直接写入一次 Arc 分配（每行覆盖全部像素后才 `assume_init`），不先建 `Vec` 再复制到 Arc。FreeType 调用、加载 flags、变换、亚像素 phase、像素填充与逐行拷贝顺序、LRU 年龄、`MAX_GLYPH_ENTRIES`/`MAX_GLYPH_BYTES`/单 glyph 预算都没有改。测试加入旧 `Vec` 输出的逐字节基线、四个 `x_frac` 的原始度量以及两次 rasterize 的 `Arc::ptr_eq`。 |
| [`font_splash.rs`](../../design-studio/crates/design-kernel/src/font_splash.rs) | `Stamp.coverage` 改为 `Arc<[u8]>`，直接承接 `GlyphBitmap.coverage`；mask 合成与像素累计逻辑不变。 |

## 共享 / 不共享边界

- `Preparation::new` 原有 lane 1 字体 clone 会共享 `Fonts` 的字体字节与所有 `Arc` 派生缓存。
  但 `enable_local_sketch_ui` 和 `enable_local_source_fonts` 都会调用
  `Fonts::clear_derived_path_caches`，让 `text_paths`、`rich_text_spans` 变成两个独立
  `Arc`；`install_platform_fallbacks_json` 还会逐 lane 重扫目录。共享路径把配置合并在
  lane 0 上完成，再 clone `Fonts`，所以字体字节与全部派生缓存重新指到同一分配。
- 只有以下条件同时成立才共享：`sequence == 0`；两条 lane 的 `receipt`、`source` 为空，
  `reusable == false`、`source_storage == false`，非 wasm 时 `source_access` 为空，
  `engine.doc` 与 `engine.authored_document()` 都为空。`sequence == 0` 表示本会话
  从未成功载入/派生过文档或来源快照；`reset_interaction_document` 之后即使 lane 字段被
  清空，只要历史上载入过文档 `sequence` 也不为 0，仍走逐 lane 配置，不会把 lane 0 的
  文档字体（`named`）或派生状态重新灌回 lane 1。
- 任何一条条件不满足（已载入/派生文档、已有 receipt/source/source_access/source_storage，
  或已有 lane 自己的状态）时，三个方法都保持原有逐 lane 行为：两条 lane 分别调用
  `enable_*`/`install_platform_fallbacks_json`，不替换对方 `Fonts`。负对照使用带内嵌
  字体的 interaction 文档，确认配置后 `receipt`/`source`/`reusable`/authored document
  仍在、内嵌字体的 glyph `font_id` 与 PNG 不变、两条 lane 的 source stamp 不同且分配不
  共享、平台 fallback 仍各装一次（返回值 2，两条 lane 的平台字体 payload 一致）。
- 不改变 fallback 家族顺序、平台字体选择、字体 metrics、字体资源输出、文本 shaping 或
  任何协议/平台 API 语义。WASM 没有 `source_access`/`install_platform_fallbacks_json`
  分支，共享条件在 WASM 上同样编译通过（本轮只做 `wasm32-unknown-unknown` 的编译检查）。

## 测试与结果（2026-12-19，本 worktree，`desktop-dev`）

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib preparation`
  **33 passed**（含新增
  `pristine_lane_font_configuration_shares_allocations_and_matches_per_lane_baseline`、
  `non_pristine_interaction_lane_keeps_embedded_fonts_and_configures_each_lane`）。
- 同一命令把过滤词换成 `font`：**116 passed**（覆盖 font/font_splash/preparation 中的
  font 名称测试与新增测试）。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p splash-glyph --lib`
  **1 passed**：`glyph_bitmap_lru_preserves_exact_subpixel_bitmaps_and_bounds`
  断言冷/热 `coverage` 的 `Arc::ptr_eq`、四个 `x_frac` 的旧输出逐字节数组与旧度量，
  并保留缓存条数/字节预算断言。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib`
  **成功**；同命令加 `--target wasm32-unknown-unknown` **成功**（只代表编译检查）。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib`
  **成功**（没有改对外 API；确认 `GlyphBitmap.coverage` 变更后的公开调用方编译通过）。
- `node scripts/check-repo-contracts.mjs`：**PASSED: all repository contract checks succeeded (0 violations)**；
  `node scripts/check-ratchets.mjs`：**PASSED: 15 ratchets held or fell, file line budgets respected**。
- 对本次改动的 5 个 `.rs` 执行
  `rustfmt --edition 2024 --config skip_children=true --check`：**通过**。为让检查通过，
  对 `font_splash.rs` 与 `splash-glyph/src/lib.rs` 运行了 rustfmt，其中包含原文件已有的
  纯格式差异（无语义改动）；没有触碰有行预算的 `font.rs`。

以上是单元/合成范围；没有测 Electron 实窗、GPU、导出端到端或真实启动时间。

## 未覆盖 / 不做的事

- 未在真实 macOS CoreText、Linux fontconfig 或 Windows DirectWrite 的字体目录与
  platform fallback 规格下运行；测试只用了仓库自带字体和临时目录中的
  Noto Sans SC 合成 fallback。未测系统字体链的真实目录扫描次数、实际读取字节峰值或
  启动延迟，也不把这些结构性的零复制/少扫描断言外推为 FPS 或启动收益。
- 未执行 wasm32 及移动端运行时；只做了编译检查，没有真机 ABI/链接测试。
- 未覆盖 `source_access` 非空的独立负对照（该条件已写入共享资格判断，已有载入文档
  负对照覆盖 receipt/source/reusable/doc 分支；没有额外构造原生来源快照场景）。
- 没有跑全量 workspace/Electron/GPU 测试，也没有做计时微基准。

参考资料（仅作背景，未在本轮检索或复制外部实现）：[Apple CoreText](https://developer.apple.com/documentation/coretext)、
[Android NDK 图形与字体 API](https://developer.android.com/ndk/guides)、
[FreeType 基础接口与 glyph 管理](https://freetype.org/freetype2/docs/reference/ft2-glyph_management.html)。
