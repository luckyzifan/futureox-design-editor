# Grid 跨行 Hug 轨道等份额、旋转层叠 Relative 授权轴与 compact JSON justifySelf 剥离 · 2026-12-24

**结论**　基于 `main` `59c464799624a04f50a2907ec23a6a6cbfdb1644` 的隔离分支 `fix/layout-serialization-5813-1224`，修复 issue #5813 记录的三项回归：1) `uniform_grid_tracks` 跨行项对 Hug 行轨道由"deficit 均摊叠加"恢复为"等份额下限"（`3b9e6331e` 两阶段重排引入的语义漂移，`layout::grid_spans_and_hug_rows` 第 2 行子项 `y` 64 → 59）；2) `relative_size_with_mode` 非 Sketch 分支恢复授权局部轴语义，层叠路径不再把旋转子层的 Relative 值写进正交 Fixed 轴（`issue_4617_...` 宽度 57.6923 → 100），同时约束路径（#4941/#4947 `quarter_turn_relative_children_keep_visual_width_and_height_ratios`）恢复旧的 `size` + 未交换 min/max 映射保持视觉轴比率语义；3) compact JSON 补 `justifySelf === null` 省略规则与 `SIZING_DEFAULTS` 的 `justifySelf: null`，清除后的空值不再泄漏且不含该字段的文档字节不漂移。本轮只有定向 Rust/Vitest 单测、共享仓库检查与 WASM 重建后的前端定向测试，没有 Electron/GPU 实窗、Linux/Windows 或真实文档验收。

## 改动

- [`design-studio/crates/design-kernel/src/layout/grid_solver.rs`](../../design-studio/crates/design-kernel/src/layout/grid_solver.rs)：`uniform_grid_tracks` 的跨行阶段由 `need = (intrinsic − current − gaps) / span` 逐行 `+=` 改为 `share = (intrinsic − gaps) / span` 逐行 `max` 下限；保留两阶段（单行优先）扫描与 `grid_intrinsic_extent`（Fill 子项取 `min_height`），#4940/#4946 的 Fill 棘轮修复不变。`grid_node_tracks` 全量求解器（显式轨道/显式占位）的 `distribute_hug_span_deficit` 语义未动——它在 `3b9e6331e` 前后一致，非本次回归。
- [`design-studio/crates/design-kernel/src/layout.rs`](../../design-studio/crates/design-kernel/src/layout.rs)：
  - `relative_size_with_mode` 非 Sketch 分支删除 `3b9e6331e` 加入的 `local_axis = 1 − axis` 交换与 `(available*ratio − outset)/coeff` 换算，恢复 `local_axis == axis`、`size = (available*ratio − local_border).clamp(min,max)`、`extent = coeff*size + |b|*other + outset`（投影 extent 仍按旋转 AABB 计入占位，但改写目标永远是授权相对轴）。
  - 约束路径（`relative_in_frame`）恢复 ed663760e 时代的 `rw/rh = (size, s.min_*, s.max_*)` 映射（不再取 `extent`、不再交换 min/max），其后的四分之一转视觉盒换算自行完成视觉轴→局部轴回写，#4941/#4947 与 #4619 语义保持。
  - `relative_size` 包装签名同步为 4 元组透传。
- [`frontend/design-desktop/src/document-compact-json.mjs`](../../frontend/design-desktop/src/document-compact-json.mjs)：sizing 省略规则 `alignSelf === null` 扩展为 `alignSelf === null || justifySelf === null`（恢复 `4b8499731`（#4368/#4371）引入、被 `dc60de35b`（#5445）移除的规则；共享 wire 规则，桌面 codec worker 同步生效）。
- [`frontend/design-client/src/document-compact-json.ts`](../../frontend/design-client/src/document-compact-json.ts)：`SIZING_DEFAULTS` 补 `justifySelf: null`（水合形状与内核 `Sizing::justify_self: Option<Align>` 的 None 默认对齐；instance override 的 sizing 保持 exact/partial 不水合，raw sketch containers 不受影响）。
- **与 #5445 的冲突裁决**：`dc60de35b`（#5445，2026-12-23）在"optional zero/false/null 字段保留原样"的改动中把 `justifySelf === null` 从 sizing 省略规则移除并在 `issue-5445-export-roundtrip.test.ts` 固化了 `"justifySelf":null` 逐字节保留——这正是 #5813 报告的拖拽用例回归的引入点。代码库中没有任何行为区分 `justifySelf` 的 null 与缺失（内核 serde `Option` 两者等价、`schema-features.ts`/`model.ts` 均 null-safe、`engine.ts` 清除操作直接 `delete`），#5813（更晚、去重时明确核对过 #5445）将其定性为回归并要求恢复剥离。本次恢复剥离，同时保留 #5445 用例的其余固化（`format:fig`、`reverseFlow`/`bordersAffectLayout`、`paragraphSpacing/Indent`），仅把 `justifySelf` 逐字节断言翻转为剥离；其"再水合后 `Object.hasOwn(justifySelf)` 为真且值为 null"断言改由 `SIZING_DEFAULTS` 水合默认满足，无需改动。
- 测试：[`tests/layout.rs`](../../design-studio/crates/design-kernel/tests/layout.rs) 新增 `grid_span_hug_rows_share_floor_keeps_taller_single_row_sibling`（单行兄弟高于份额时行高保持自身、第 2 行子项 `y=78`、总高 129，main 上为 deficit 的 79/110）；[`tests/sketch_layout_parity_4615_4619.rs`](../../design-studio/crates/design-kernel/tests/sketch_layout_parity_4615_4619.rs) #4617 用例补"Relative 高度落在授权局部高度轴（75）且宽度保持 100"断言；[`src/layout-grid-drag.test.ts`](../../frontend/design-client/src/layout-grid-drag.test.ts) 清除用例补"再水合恢复显式 null、再序列化字节相等"断言；[`src/document-compact-json.test.ts`](../../frontend/design-client/src/document-compact-json.test.ts) 水合契约期望补 `justifySelf: null`；[`src/issue-5445-export-roundtrip.test.ts`](../../frontend/design-client/src/issue-5445-export-roundtrip.test.ts) 仅翻转 `justifySelf` 逐字节断言（见上）。

## 实际验证

- main 定向复现（未改动 `59c464799`）：`layout::grid_spans_and_hug_rows` → `64 != 59`；`issue_4617_...` → `Fixed width must never be mutated (sibling_relative=true): 57.69230769230769`；`bun run test --maxWorkers=2 src/layout-grid-drag.test.ts` → `"sizing":{"justifySelf":null}` 泄漏 1 failed / 4 passed。
- 修复后定向：三条用例全部通过；新增 Rust 测试在 main 引擎（仅回退两处源文件、保留新测试）上失败（deficit 的 79/110，断言 78/129），修复后通过。
- 修复期间发现并纠正了一次自身引入的回归：约束路径单测 `layout::wrap_tests::quarter_turn_relative_children_keep_visual_width_and_height_ratios`（#4941/#4947）在第一版修复下失败（`local height should double: 50`），随后恢复约束路径的 `size` + 未交换 min/max 映射后通过；该单测在干净 main 上验证过通过。
- `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_layout --test suite_sketch_2 --test suite_domains_2`（最终代码）：main 基线 26P / 223P+1F+2I / 136P+1F → 修复后 26P / 224P+2I / 138P（新增测试计入），失败集合未扩大。
- 全内核 `cargo test ... -p futureox-design-kernel --no-fail-fast` 与干净 main 逐目标对拍：main 31 项失败、修复后 28 项，**零新增失败**；差集仅为本 PR 修复的两条用例与既有 flaky `large_doc_io_limits_4624_4650::issue_4624_...`（main 复跑仍失败，属 main 既有失败，三次运行中出现一次通过的资源相关波动）。
- `bun run --cwd frontend/design-client build:kernel:reuse` 重建 WASM（desktop-dev，37,245,437 字节）后复跑 `layout-grid-drag` / `document-compact-json` / `issue-5445-export-roundtrip` / `schema-feature-scan` → 4 files / 28 tests passed；`deep-file-io`、`desktop-session`、`document-capacity`、`workspace-session`、`source-scene-patch`、`resident-document-encoder`、`append-document`、`clipboard-semantics`（8 files / 158P+2 skipped）、`components`、`import-export-compat-5142-5143`、`file-formats-comprehensive`、`kernel-mutation`、`paged-projection`、`topology-reuse`（6 files / 56P）均通过。
- `bun x tsc --noEmit`（design-client）→ 通过。
- `node scripts/check-repo-contracts.mjs` → 0 violations；`node scripts/check-ratchets.mjs` → 15 ratchets held or fell；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` → 45 passed。
- `bun run --cwd frontend/design-client test:render-contracts`（132P）/ `test:renderer-contracts`（56P）/ `test:node-entries`（273P）→ 通过。
- `bun run --cwd frontend/design-desktop test` → `sketch-legacy-catalog-resources-5344-5346` 以 `PLUGIN_GRANT` 失败，干净 main 上单跑同样失败（插件目录授权环境问题，与本改动无关）；其余套件行为与 main 相同。

## 未验证

- 真实 Electron 实窗布局交互（画布 Grid 拖拽、Sketch/Figma 导入的端到端表现）、GPU/软件渲染参考输出、Linux/Windows、真实用户文档往返。
- 全内核套件中 main 上既有的失败未顺手修复（见下）。

## main 既有失败（本轮对拍确认，与本改动无关）

- `--lib`（10 项，#5818/#5161 相关域）：`export::png_records_srgb_and_preserves_every_byte_of_a_ramp`、`fig::wave_1217::paragraph_formatting_survives_a_fig_round_trip`、`fig_open_capacity::synthetic_over_64_mib_...`、`font::figma_typography_fidelity::youliao_underline_matches_fig_decoration_rect`、`gpu::analytic_regions::sketch_backdrop_...`、`gpu::page_predicate_cache_tests::backdrop_samples_...`、`optics::opaque_spectral_tests::fill_grid_and_sdf_dedup_...`、`preparation::source_hit::source_hit_follows_paint_hierarchy_...`、`scene::storage_layout_tests::frozen_vector_capacity_...`、`components::resolved_document_tests::thousand_instance_shared_component_set_matches_linear_oracle`。
- `fig_interop_contract` 3 项、`figma_partial_gradient` 1 项、`issue_2904_sketch_srgb_16bit` 1 项、`suite_core_2` 2 项、`suite_core_3` 3 项、`suite_domains_1` 1 项、`suite_export` 2 项、`suite_fig` 3 项、`suite_sketch_1` 3 项、doctest 1 项（逐目标对拍与 main 相同）。
