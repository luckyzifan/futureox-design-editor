# 2026-12-21 Rust 模块抽取、编译资源均衡与有效测试整理验证

## 1. 范围与非重复边界

本次在纯本地离线桌面客户端约束下，完成 Rust 叶子模块深度抽取、编译并行/内存资源均衡、库与数据结构整理，以及低质量测试清理。不引入协作、云端、Web 后端或 PWA 能力；所有文档、权限、GPU/内存预算仍只由宿主可信配置决定；渲染与过滤路径保持逐位精确与 fail-closed。

已核对当前在途 PR 与已合入改动，避免重复：

- `#4266` 已清理 7 项低质量 Rust benchmark/timing 测试（`workspace_open_bench.rs`、`editing_latency.rs`、`worker_pool.rs`、`mask_picking.rs`、kernel `gpu/packet` 与 `program_cache_invalidation_tests.rs` 等）；本次**不触碰**这些文件与用例，只清理其余未覆盖的忽略型计时/打印基准或将其转为确定性断言。
- `#4419`（`design-gpu`、`design-native-accel`、`scene_store.rs`、client）与 `#4376`（`design-native-accel`、`design-runtime/document_transport.rs`、client）已被 `origin/main` 合入；本次不修改这些重点文件。
- 第一版分支基于 `dd23b616a`，随后合并 `origin/main` `198e9ea9b` 并继续深度抽取，最终再合并 `origin/main` `516af838c`（`#4425`/`#4427`，仅 `animation.rs`/`resident_strokes.rs` 测试断言格式冲突，沿用上游修复）；本次新增的 `heic/encode.rs`、`source_bitmap_pixels.rs`、`local_sources.rs`、`encode.rs` 与在途 `#4425`/`#4457` 等 PR 无文件重叠。
- 既有构建优化（`#4232` dev build-override、`#4233` cc jobserver、`#4141` WASM 输入图、`#4263`–`#4265` 叶子模块抽取等）保持不变，不重复实现。

## 2. 改动清单

### 2.1 模块抽取（减少 kernel 体量与增量编译面）

| 抽取模块 | 原位置 | 新位置 | 说明 |
| --- | --- | --- | --- |
| 可分离盒式过滤与高斯盒半径选择 | `design-kernel/src/effects.rs`（3583 → 2976 行）、`effects/box_alpha.rs`（466 行）、`effects/box_line.rs`（332 行） | `design-color/src/box_filter.rs` + `box_filter/box_alpha.rs` + `box_filter/box_line.rs` | 保留精确 dyadic 单除法、有理核回退、单通道 alpha 特化、垂直列分块与 `scanline_parallel` 有界并行；`effects.rs` 仅保留 kernel 侧 wrapper 与 dither/shadow 组合。`reference_box_pass` 通过既有 `test-support` 特性供 kernel 测试使用。 |
| 精确线盒测试 | `design-kernel/src/effects/exact_line_box_tests.rs`（492 行） | `design-color/src/box_filter_exact_line_tests.rs` | 7 项精确线/有理回退对拍测试随模块迁移，仍由 `design-color` 单元测试执行。 |
| 盒过滤内存/分块测试 | `design-kernel/src/effects/gaussian_scanline_memory_tests.rs` 中 6 项盒过滤用例 | `design-color/src/box_filter_extra_tests.rs` | 覆盖原地盒式与参考逐位一致、垂直列分块与 tight budget 回退、并行列分块预算回退、重复行/列复用；kernel 侧保留 shadow/tent 相关测试（其中 1 项显式 ignore 的大型回归保留）。 |
| 纹理捕获数值阶段 | `design-kernel/src/texture_capture.rs`（586 行，含 3 项单元测试） | `design-model/src/texture_capture.rs` | kernel 通过 `pub use futureox_design_model::texture_capture` 保持原有公开路径；`ByteSurface`、`render_effect`、`copyback_surface` 作为复放数值阶段公开，保留内存预算 / 原子失败 / Q4 采样断言。`design-model` 增加对已有叶子 crate `design-noise` 的路径依赖。 |
| HEIC 解码与共享帧封装 | `design-kernel/src/heic_decode/ipcm.rs`（589 行）与 `DecodedHeic` | `design-formats/src/heic.rs` + `heic/ipcm.rs`（feature `heic`） | kernel `heic-decode` feature 转发 `futureox-design-formats/heic`；kernel `heic_decode.rs` 保留 `heic-decode` 关闭时的 `DISABLED`/`require_decoder_for_uri` fail-closed 分支。新增 2 项格式层单测（对齐与拒绝畸形容器）。 |
| HEIC 编码器（深度抽取） | `design-kernel/src/heic_export.rs`（1223 → 549 行，生产编码约 689 行移出；kernel 仅保留公开 re-export 与导出集成/pixel oracle 测试） | `design-formats/src/heic/encode.rs`（feature `heic-export`） | kernel `heic-export` feature 转发 `futureox-design-formats/heic-export`；`design-gpu` sidecar 只开 `heic-decode` 时不再编译编码器。格式层新增 3 项测试：profile 字节断言、I_PCM RGBA+ICC 往返、非法 ICC/primaries/尺寸拒绝。 |
| 宿主位图源读取（深度抽取） | `design-kernel/src/source_bitmap_pixels.rs`（468 行生产代码） | `design-model/src/source_bitmap_pixels.rs`（580 行含 2 项新增单测） | kernel 通过 `pub use futureox_design_model::source_bitmap_pixels` 保持 `archive_key` / `Directory` / `Access` 等公开路径；生产读取 `Rows`/`Access`/`Asset` 方法公开；kernel `pose_cost` 集成测试迁移为 `source_bitmap_pixels_tests.rs`（233 行），`renderer/source_bands/tests.rs` 更新引用。保留 URI owner/文件名验证、symlink 拒绝、内存预算与 fail-closed 错误。 |
| 宿主字体发现与 OpenType name 表解析（深度抽取） | `design-kernel/src/font/local_sources.rs`（767 行）+ `local_sources/tests.rs`（223 行）；`font.rs` 中 `compact_font_name`/name 表解析约 207 行 | `design-text/src/local_sources.rs` + `local_sources/tests.rs`；`design-text/src/sfnt.rs` | `design-text` 通过 native-only 依赖 `design-native-accel` 保留系统字体匹配；`winreg` 目标依赖提升到 workspace 并复用；kernel `font.rs`（5308 → 5131 行）通过 re-export 保持 `crate::font::local_sources` 与公开 Windows 路径辅助函数；`local_sources` 7 项与 `mac_roman` name 表测试迁到 `design-text`，WASM 编译图不新增 native 依赖（模块按 `cfg(not(target_arch = "wasm32"))` 门控）。 |

合计额外从 `design-kernel` 移出约 2,600 行源码/测试；第一版与深度抽取累计移出约 5,600 行源码与测试（含约 3,500 行 shipped Rust 生产代码），`effects.rs`、`heic_export.rs` 等文件已明显收敛，新增模块均低于 3000 行预算。

### 2.2 编译资源均衡

- `design-studio/crates/design-noise/build.rs`：LUT deflate 并行压缩线程数统一受宿主 `available_parallelism()` 与 Cargo 注入的 `NUM_JOBS`（兼容 `CARGO_BUILD_JOBS`）共同约束；单 worker 或仅一个 stale 资源时走串行路径，不再在共享构建机上额外创建不受 jobserver 约束的压缩线程。输出文件字节与格式不变。
- `design-studio/Cargo.toml`：将 `rayon`、`foldhash`、`winreg` 提升/统一到 `[workspace.dependencies]`，`design-color`、`design-runtime`、`design-geometry`、`design-model`、`design-kernel`、`design-text` 统一使用 `workspace = true`，避免版本/特性声明漂移；`Cargo.lock` 仅因 `design-model` 新增 `design-noise` 路径依赖与 `design-text` 新增 `design-native-accel`/`winreg` 目标依赖增加 3 行依赖清单，无新增第三方包。
- `design-formats` 将 HEIC 解码与编码拆成 `heic` 与 `heic-export` 特性：只解码的 GPU/侧车构建不编译编码器；`design-text` 的 native-accel/winreg 依赖按目标平台门控，WASM 输入图保持精简。
- 现有 `desktop-dev`/`dev` profile 的 `opt-level`、`codegen-units`、`incremental`、`build-override = 0` 与 `split-debuginfo` 设置保持不变；本次不宣称未测量的完整 clean build 提速数字，只报告抽取后的模块化编译面收敛。

### 2.3 库、数据结构与并行整理

- `design-color/src/box_filter/box_line.rs`：`repeat_column` 去掉对 `bytemuck` 的跨 crate 位转换依赖，改用安全的逐通道 `to_bits()` 比较，保持 NaN/signed-zero 的逐位等价语义。
- `design-kernel/src/paint/phase_field.rs`：常量瓦片记忆表 `constants` 由默认 SipHash `HashMap<u32, u32>` 改为 `rustc_hash::FxHashMap<u32, u32>`（只做 get/insert/len/clear，不参与迭代顺序或序列化，输出字段仍由 tile 顺序与原始 float 位决定）。
- `design-kernel/src/font.rs` / `font/fallback.rs`：文本 shaping 的每个 cluster 覆盖缓存与 fallback de-dup 集合改用 `FxHashMap`/`FxHashSet`，保留 64 项清理规则与 fallback 优先顺序，输出 glyph 序列不变。
- 并行使用审计：盒过滤继续复用 `scanline_parallel` 持久有界 Rayon 池与调用线程末 band 取消探针；`scene_store/dense.rs` 与桌面后端 `large_document/index.rs` 的 `thread::scope` 是生产者/消费者流式管道，`opening.rs` 是会话级常驻缩略图 lane，均不改为通用 fan-out 池以免改变背压/取消语义。`design-noise/build.rs` 的构建期压缩并行改为受 `NUM_JOBS` 约束（见 2.2）。

### 2.4 测试用例整理

不与 `#4266` 重复的额外清理（第一版提交已包含）：

- `design-gpu/src/tile_cache/tests.rs`：删除忽略型计时对比 `time_exact_witness_reuse_against_full_node_key` 与 `time_2d_spatial_influence_and_tile_key_vs_legacy`（251 行）；功能/逐位对拍仍由未忽略的 `tile_key_2d_index_matches_reference_full_scan_and_backdrop_union_cull`、`many_nodes_reuse_unchanged_witnesses_and_recompute_the_edit` 等覆盖。
- `design-agent/src/operations.rs`：删除忽略型计时对比 `time_indexed_descendant_title_vs_linear_scan`（145 行）；确定性行为仍由未忽略的 `indexed_descendant_title_resolves_deep_hierarchy_fast_and_accurately` 覆盖。
- `design-gpu-packet/src/frame_wire.rs`：删除忽略型计时打印 `benchmark_node_resource_serialization`，保留 6 项线协议/字典/浮点编码正确性测试；按 CI 格式门禁同步 `rustfmt` 该触碰文件。
- `design-desktop-backend/tests/workspace_assets.rs`：将忽略型 CJK 字体体积/耗时基准改写为未忽略的确定性回归 `cjk_font_multiple_revisions_reuse_one_asset_and_keep_snapshots_small`（断言单 asset 与 snapshot/数据库体积上限，去除耗时收集与打印）。
- 为验证 kernel 单测而修复了 3 处既有 `#[cfg(test)]` 编译回归（不属于产品行为改动）：`gpu/packet/tests.rs` 补 `HashSet` 导入、`animation.rs` 测试补 `Pose.extrusion` 与借用读取、`resident_strokes.rs` 测试按 `LocalPaths::Owned(Box<...>)` 构造。
- 测试迁移（保留覆盖，不减少有效断言）：HEIC profile 单测迁至 `design-formats`；`mac_roman` name 表测试迁至 `design-text/src/sfnt.rs`；`local_sources` 7 项测试迁至 `design-text/src/local_sources/tests.rs`；`pose_cost` 2 项集成测试保留在 kernel `source_bitmap_pixels_tests.rs`；新增 HEIC 编码 3 项（含 profile 迁移）与 source bitmap 2 项确定性单测。
- 未删除的外部夹具/硬件/大预算 oracle 与显式 ignore 测试保留：Sketch/Karbon/USWDS 外部文件、Quartz/SKETCHTOOL、真实 GPU adapter、Metal/Sketch 117 夹具、8 MiB tmpfs/打包 sidecar、完整拓扑/5 GiB 磁盘存储验收、大型 CPU 高倍缩放回归等；这些是显式 opt-in 验收而非低质量计时断言。

静态有效测试清点（合并 `origin/main` 后，Rust `#[test]`/`#[tokio::test]`/`wasm_bindgen_test` 定义）：**4,253 项 / 633 文件**；其中 `design-kernel` 3,123 / 438、`design-desktop-backend` 368 / 46、`design-gpu` 179 / 27、`design-geometry` 117 / 18、`design-native-accel` 89 / 21、`design-color` 80 / 17、`design-agent` 71 / 14、`design-runtime` 61 / 7、`design-formats` 40 / 10、`design-model` 35 / 10、`design-foundation` 21 / 9、`design-raster` 19 / 4、`design-text` 18 / 4、`design-noise` 10 / 2、`design-mobile-ffi` 9 / 3、`design-display-probe` 6 / 1、`design-gpu-packet` 6 / 1、`splash-glyph` 1 / 1。JS/TS 测试文件 1,912，Python 测试文件 4，Go 测试文件 7。剩余 69 处 `#[ignore]` 均为上列外部/硬件/容量显式验收或大型回归，不纳入默认快速门禁。

## 3. 已执行验证

环境：macOS 26.3 arm64（Apple M2 Pro），Rust 1.99.1（`58cf8f9c3 2026-10-13`），Node v24.12.0，Bun 1.4.0；均使用 `--locked --offline --profile desktop-dev`、`CARGO_BUILD_JOBS=2`、`RUST_TEST_THREADS=2`（隔离 worktree 私有 `design-studio/target`）。

### 3.1 深度抽取后（合并 `origin/main` `198e9ea9b` 并完成新增改动）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 盒过滤全量单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-color --lib` | **80 passed / 0 failed**（含 14 项 `box_filter`：精确线 7、盒过滤 6、alpha 1） |
| 模型层全量单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-model --lib` | **35 passed / 0 failed**（含 `source_bitmap_pixels` 2 项与 `texture_capture` 3 项） |
| 格式层全量单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-formats --features heic-export --lib` | **40 passed / 0 failed**（含 `heic::encode` 3 项与 `heic` 解码/对齐 2 项） |
| 文本层全量单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-text --lib` | **18 passed / 0 failed**（含 `local_sources` 7 项与 `sfnt` `mac_roman` name 表测试） |
| kernel 字体/HEIC/位图单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-kernel --lib -- font heic_export source_bitmap_pixels_tests` | **129 passed / 0 failed**（含迁移后的 `source_bitmap_pixels_tests` 2 项、HEIC 导出/往返测试与 font/host catalog/fallback 测试） |
| kernel 效果/绘制/复放单测 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-kernel --lib -- effects:: paint:: texture_replay` | **65 passed / 0 failed / 1 ignored**（显式大型 CPU 高倍缩放回归） |
| 后端编译检查 | `cargo check --locked --offline --profile desktop-dev -p futureox-design-desktop-backend --lib` | 通过（验证 `archive_key` 经 `design-kernel` re-export 的跨 crate 路径） |
| kernel native 编译检查 | `cargo check --locked --offline --profile desktop-dev -p futureox-design-kernel --lib` | 通过（合并 `516af838c` 后复检通过，25.11s；既有 warning 不影响） |
| kernel WASM 编译检查 | `cargo check --locked --offline --profile desktop-dev -p futureox-design-kernel --lib --target wasm32-unknown-unknown` | 通过（18.86s；`design-text::local_sources` 与 `source_bitmap_pixels` 未引入 WASM 依赖） |
| kernel 无默认特性检查 | `cargo check --locked --offline --profile desktop-dev -p futureox-design-kernel --lib --no-default-features` | 通过（23.56s；`heic-decode` 关闭的 fail-closed 分支与目标门控通过） |
| 仓库契约 | `node scripts/check-repo-contracts.mjs` | 通过（0 violations） |
| 契约/入口测试 | `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | **28 passed / 0 failed** |
| 格式检查 | `rustfmt --edition 2024 --config skip_children=true --check <本次触碰的全部现有 .rs>` | **通过（exit 0）** |
| 棘轮检查 | `node scripts/check-ratchets.mjs` | 存在 **19 项既有基线漂移**（均不在本次触碰文件：client locale/empty-catch、测试 JSDOM/stub、`paint.rs` 参数数、`sketch_export.rs` 绑定键与多文件行预算）；`rust-stringly-error` 由 580 降至 572；未触碰 `scripts/ratchet-baseline.json`（`#4209` 在途修改该文件） |

### 3.2 第一版提交（`de021b731`）在合并前主线的验证记录

以下结果已在同一 PR 分支的第一版提交执行；合并 `origin/main` 后受影响域已在上表复跑：

- `design-color --lib`：**80 passed**；`design-model --lib`：33 passed（迁移前）；`design-formats --features heic --lib`：37 passed；`design-gpu-packet --lib`：6 passed。
- `kernel --lib` 影响域：38 passed / 1 ignored；`--test suite_image texture_capture`：10 passed；`design-gpu` 瓦片索引测试 1 passed；`design-agent` descendant 测试 1 passed；`desktop-backend cjk_font_multiple_revisions_reuse_one_asset`：1 passed。
- `python3 -m unittest discover -s design-studio/scripts -p test_build_web.py`：**24 passed**；`bun run --cwd frontend/design-client test:render-contracts`：**131 passed**（使用已有生成产物，未重建 WASM）。

### 诚实边界

- 未运行真实 Electron / WebGPU / Metal 实窗验证，未运行 Sketch/Figma/Windows/Linux/移动端实机验证；本次抽取不改变渲染与格式算术，但结构体/可见性变化只在本机 macOS arm64 编译与单元/集成测试范围得到验证。
- 未重建生产 WASM 绑定（`build:kernel` 耗时较长且本次未改 WASM 导出签名）；WASM 正确性仅由 `cargo check --target wasm32-unknown-unknown` 确认，`render-contracts` 使用的是工作树已有的生成产物。
- 未做完整 clean build 的耗时/峰值内存对照测量；编译资源均衡结论基于依赖图和构建脚本资源上限的静态/构建检查，不宣称具体编译时间下降百分比。
- `check-ratchets.mjs` 的 19 项既有基线漂移不属于本 PR 引入，未通过提高基线掩盖；待独立 PR/基线同步处理。
