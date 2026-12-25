# 热路径分配削减、代码瘦身与共享抽象 · 2026-12-21

**范围**　分支 `perf/slim-hotpaths-1221`，基线 `origin/main` `30bb3ae9d3e5de22bb807134f02a6acfec569e18`。本轮只改未出现在开放 PR 路径集合中的文件；未修改纯本地离线桌面边界、文档语义、错误码或诊断字段。GPU/着色器与实机 GPU 验收不在本轮修改范围内。

## 主要改动

### 1. 热路径分配与重复计算削减

- [design-kernel/src/fig/export.rs](../../design-studio/crates/design-kernel/src/fig/export.rs)：单页导出路径 `scope_page` 已在裁剪后完整 `Document::validate()`，跳过 `encode_canvas` 的第二次相同校验；整文档与兼容导出仍完整校验。
- [design-formats/src/heic/encode.rs](../../design-studio/crates/design-formats/src/heic/encode.rs)：`assemble()` 只构建一次 `iprp`/ICC `colr` box，并用各子 box 长度计算 `meta_len`，删除重复构造与数组 `concat`；输出字节不变。
- [design-model/src/image_rows.rs](../../design-studio/crates/design-model/src/image_rows.rs)：已完整校验的 PNG 源 memo 命中时，`window()` 与 `linear_grid()` 只膨胀到目标最后一行，跳过尾部重复校验/膨胀；未认证源仍完整膨胀并校验尾部 chunk，失败源不写入 memo。`rows_inflated` 统计保持真实。
- [design-runtime/src/large_json.rs](../../design-studio/crates/design-runtime/src/large_json.rs)：流式索引对象不再预先分配 `json:start`、label、`"object"` 字符串，仅在缺失对应元数据字段时回填；显式空 `id`/`name`/`kind` 仍被保留。`Changes::compose_spans` 不再克隆整个 piece 向量；`splice` 在校验通过后移出旧 piece 向量，仅对跨编辑点的 piece 克隆。新增缺省元数据测试。
- [design-kernel/src/graph_api.rs](../../design-studio/crates/design-kernel/src/graph_api.rs)：`apply_ops_json` 直接按首字节反序列化数组/信封，不再先构造完整 `serde_json::Value` 再 `from_value`；标量输入仍保留 `Error::Protocol` 与 `Error::Json` 的原有区分。
- [design-agent/src/presets.rs](../../design-studio/crates/design-agent/src/presets.rs) 与 [providers.rs](../../design-studio/crates/design-agent/src/providers.rs)：内置 provider preset 目录改为 `OnceLock` 静态切片，`find_preset`/`provider_presets` 返回借用，避免每次查找重建 21 个 preset；调用方只克隆需要的字段。`secret_count` 不再通过 `effective_secrets()` 分配字符串向量。自动故障转移候选条件删除恒真判断和每次 provider 的 `effective_secrets()` 分配。
- [design-agent/src/lib.rs](../../design-studio/crates/design-agent/src/lib.rs) 与 [turn.rs](../../design-studio/crates/design-agent/src/turn.rs)：只有候选或当前 provider 为 CC Switch 时才读取默认 CC Switch SQLite 路径，普通请求不再承担该探测。
- [design-desktop-backend/src/workspace_snapshot.rs](../../design-studio/crates/design-desktop-backend/src/workspace_snapshot.rs) 与 [plugin_storage.rs](../../design-studio/crates/design-desktop-backend/src/plugin_storage.rs)：嵌入资源/插件存储字节的规范 Base64 校验改用现有 SIMD 校验器 `canonical_base64_decoded_len`；插件存储不再为了测量长度而解码和分配数 MiB 字节。保持原有空串、填充位与非法输入规则。
- [design-desktop-backend/src/large_document/symbol_index.rs](../../design-studio/crates/design-desktop-backend/src/large_document/symbol_index.rs)：大符号索引流式哈希改用现有硬件加速 `Sha256Stream`，摘要仍为标准 SHA-256。
- [design-kernel/src/pdf_import.rs](../../design-studio/crates/design-kernel/src/pdf_import.rs) 与 [pdf_export.rs](../../design-studio/crates/design-kernel/src/pdf_export.rs)：反向 cmap 的值由每字形 `String` 改为 `char`，单字节/复合字体文本收尾逻辑合并。
- [design-kernel/src/scene.rs](../../design-studio/crates/design-kernel/src/scene.rs)：重复 raster URI 计数不再为每次出现构造临时 `Arc<str>`；只在首次插入时分配。
- [design-kernel/src/effects/tint.rs](../../design-studio/crates/design-kernel/src/effects/tint.rs) 与 [optics.rs](../../design-studio/crates/design-kernel/src/optics.rs)：删除重复的 tint-atop 实现，统一委托 `Pixel::tint_atop(tint, Normal)`（算术语序与零 alpha 短路保持一致）。
- [design-desktop-backend/src/lib.rs](../../design-studio/crates/design-desktop-backend/src/lib.rs)：两个逐字节相同的受限写入器合并为 `BoundedWriter`；UUID 形态校验复用 `design-foundation::id::is_uuid_shaped`；十六进制摘要复用 `design-foundation::hex::encode_lower`。
- 前端 [shared/encoding.ts](../../frontend/design-client/src/shared/encoding.ts)：新增零分配 `utf8ByteLength` 与 O(1) 规范 Base64 校验 `canonicalBase64DecodedLength`，并在约 30 个未与其他开放 PR 冲突的文件中替换 `new TextEncoder().encode(...).byteLength` 或 `btoa(atob(...))` 全量重编码；新增 [encoding.test.ts](../../frontend/design-client/src/shared/encoding.test.ts) 覆盖 UTF-16/孤立代理项/随机字符串与 781 个短 Base64 组合。
- [automation/core.ts](../../frontend/design-client/src/automation/core.ts)：删除每个暂存操作结果的冗余 `JSON.parse(JSON.stringify(result))`，保留不可序列化结果的 fail-closed 报错与 8 MiB 预算。
- [import-svg-core.ts](../../frontend/design-client/src/import-svg-core.ts) 与 [svg-values.ts](../../frontend/design-client/src/svg-values.ts)：SVG transform/数值列表分隔符改为 sticky regex，消除每次循环 `source.slice(at)` 造成的二次方字符串复制；空白字符类、前导逗号与尾逗号规则不变。
- [import-fig.ts](../../frontend/design-client/src/import-fig.ts)：删除每次 FIG 导入都执行但结果从未使用的 `fig_stroke_caps_json()` WASM 调用、`JSON.parse` 与 `Map` 构造。
- 共享编解码复用：`export-frames-pdf.ts`/`svg-artifact.ts`/`bitmap-pixel-edit.ts`/`clipboard-adapter.ts`/`image-import.ts` 复用 `shared/encoding` 的 Base64/DataURL 实现；`automation/sketch.ts` 与 `automation/workspace-import-copy.ts` 使用 O(1) 规范校验避免整包 encode 再比较；`abeezee_font.rs`/`lut_resource.rs` 删除重复哈希/hex 包装；`automation/clipboard.ts` 等改用零分配 UTF-8 字节计数。

### 2. 代码瘦身与无用代码删除

- [design-kernel/src/ops.rs](../../design-studio/crates/design-kernel/src/ops.rs)：删除未使用的 `OpLog`/`Batch`/`EditSource::as_str`，测试改为直接调用 `Op::apply`/`invert_against`。
- [design-kernel/src/snapshot.rs](../../design-studio/crates/design-kernel/src/snapshot.rs)：删除未使用的 `History`/`DocVersion`/`HISTORY_LIMIT` 及其专属测试。
- [design-kernel/src/protocol.rs](../../design-studio/crates/design-kernel/src/protocol.rs)：删除未使用的 `PROTOCOL_VERSION`/`FEATURES`/`envelope_json`/`parse_envelope`。
- 删除未引用常量/方法/包装与仅测试可见项：`CORE_TEXT_RENDERING`、`GPU_OVERLAY`、`NARROW_CONTAINER`、`SPATIAL_BUCKET_PAD`、`RESIDUAL_BITS`、`RESIDUAL_MAX`、`paragraph_coverage`/`utf16_prefix`、`rounded_polygon_radii`、`into_arc`、`set_background`、`flatten_cubic`、`texture_field`、`calculate_node_measurements`、`sine_table_bytes`、`rasterize_msaa4`、`clear_degraded_scopes`、`image_at_level`、`with_cache_capacity`、`enqueue_renderable_tiles_for_visible_band`、`telemetry_mut`、`set_force_sync_first_frame`、`export_network`、`aligned_bounds_blocks`、`cluster_count`、`skrifa_font`、`has_axis`、`serve_with_stdin_watch`、`discard_open_rasterisations`。
- [design-agent/src/router.rs](../../design-studio/crates/design-agent/src/router.rs)：删除从未接入生产调用的 `ProviderHealthTracker`/`resolve_candidates_with_health` 及其测试。
- [design-runtime/src/render_telemetry.rs](../../design-studio/crates/design-runtime/src/render_telemetry.rs)：删除只增不读的全时计数与未调用方法；报告仍只基于有界环计算。
- 前端删除孤儿模块 `plugins/rich-host/sketch-resource-images.ts`、过时重复模块 `pen-constraints.ts`/`corner-radius.ts`/`rich-host/sketch-imports.ts` 及其重复测试；删除二十余个全仓零引用的导出函数/类型/常量（含 `canvas-overlay.ts` 的 `clipPolygonToViewport`、`gpu/types.ts` 的 `fillParameters`、`motion-tracks.ts` 的 `hasMotionTracks`、`paper-page-projection.ts` 的 `projectPreparedPageBackground` 等），并清理随删除失效的 import。桌面 `gpu-crash-policy.test.mjs` 从 `src/` 移到 `test/` 以恢复 `node --test test/*.test.mjs` 覆盖。
- 清理 desktop/scripts/MCP 未使用本地 helper 与导出（`writeSigningObservation`、`indexByHash`、`MEMORY_PRESSURE_LEVELS`、`SurfaceMembership`、`isLocalWeaveId`、`FORCE_FRAME_POINTERS`、`SIMD_SCAN_ZIG_TARGETS`、`nearestWithin`、`check-local-workflows.ts` 中的未使用 helper）；删除 `design-desktop-backend` 未使用的直接 `flate2` 依赖与锁文件边（`zip`/kernel 侧仍保留实际压缩实现）。

## 验证记录（诚实范围）

公共 WASM 产物未在本轮重新构建；本记录只覆盖实际运行过的本机检查，不外推到真实 GPU/Electron 验收。

- `node scripts/check-repo-contracts.mjs`：通过（0 违规）。
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：28/28 通过。
- `node scripts/check-ratchets.mjs`：仍报告与基线一致的 21 项既有违规（未触及的既有文件行数/存量计数），本轮无新增项；两项存量计数下降：`client-non-null-assertion` 2422 → 2363，`rust-stringly-error` 580 → 571。未修改 ratchet baseline。
- `cargo check --locked --offline --profile desktop-dev`（kernel、formats、desktop-backend、agent、runtime、color、model、text、geometry、noise、raster、gpu）：通过。
- Rust 定向测试：`design-formats --lib` 38/38 通过；`design-runtime --lib` 59/59 通过（含新增 `indexed_metadata_defaults_only_fill_missing_fields`）；`design-text --lib` 18/18、`design-agent --lib` 71/71、`design-noise --lib` 10/10、`design-raster --lib` 19/19、`design-model --lib` 36/36、`design-geometry --lib` 119/119 通过；`design-kernel --lib` 定向运行通过 `graph_api` 36、`ops` 8、`snapshot` 16、`protocol` 8、`pdf_import` 5、`pdf_export` 35、`fig::tests::wave_1217` 12、glass/tint 相关 2；`design-desktop-backend --lib` 在跳过下述既有失败用例后 237/237 通过（15 ignored；测试二进制与最终源码仅差 `digest_hex`→`encode_lower` 等价别名替换，后者已通过 `cargo check`）。
- 既有环境失败：`design-kernel` 的 `optics::opaque_spectral_tests::fill_grid_and_sdf_dedup_match_unaccelerated_reference_bit_for_bit` 报 `fast=-0 ref=0` 符号零差异；相同失败在修改前预编译的两个旧测试二进制上同样复现（与 `map_or`/tint 改动无关），本轮未改该快速场/SDF 计算路径。
- 前端 `frontend/design-client`: `tsc --noEmit` 通过；新增 `src/shared/encoding.test.ts` 2/2 通过；定向 Vitest（SVG 值解析、自动化 core/sketch、剪贴板、SVG artifact、FIG 导入等）除本机缺失测试字体/夹具外均通过。`automation/workspace-import-copy.test.ts` 中 2 个用例因环境缺少 Python ≥3.10/fonttools 字体夹具而失败（与改动无关）；`import-fig-fidelity.test.ts` 中 2 个依赖 `117.sketch` 夹具的用例报 ZIP 夹具不可用（其余 213 个用例通过）。
- `bun run --cwd frontend/design-client test:render-contracts`：131/131 通过。
- `bun run --cwd frontend/design-mcp test`：249/249 通过。
- `frontend/design-desktop` 定向 `node --test`：`workspace-automation` 15/15、`memory-policy`/`render-surface-ledger`/`gpu-crash-policy`/`figma-weave` 合计 47/47 通过；`node --check` 对所有编辑过的 `.mjs` 通过。
- 已知既有限制：`design-desktop-backend` `large_document::tests::scene_layout_can_be_saved_removed_and_saved_again_without_losing_source_members` 在本分支失败（导出页多出 `userInfo.com.futureox.design-kernel.originalId`）。该路径不经过本轮修改的代码（失败行为由未改动的 Sketch layer 导出与 `raw_object_units` 合并逻辑决定）；本轮单测其余用例通过（见上方记录）。
