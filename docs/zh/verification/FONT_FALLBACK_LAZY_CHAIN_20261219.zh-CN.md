# 字体 fallback 候选惰性解析 · 2026-12-19

## 范围与修订

- 基线：`origin/main` `edafa9229`（#4144）。候选：本 worktree 分支 `perf/algo-fallback-chain-20261219`（基线加本次提交）。只改该隔离 worktree，未改主工作区，也未 push。
- 平台：Apple M2 Pro、macOS 26.3 (25D125)、arm64，Rust 1.99.1，profile `desktop-dev`，`--locked --offline`。
- 本文只声明下列命令实际运行到的范围。**没有运行 CPU 微基准，不提供毫秒、加速比或实测比较次数数字。**

## 改动

| 位置 | 改动 |
| --- | --- |
| [`font.rs`](../../design-studio/crates/design-kernel/src/font.rs) | 删除 shape 入口的 `chain: Vec<&str>` 预分配和每个 primary-miss cluster 的完整链构造；保留 #4075 的 primary coverage 快路、Sketch UI 候选准入、per-shape `coverage_faces` 缓存与 64 项清空规则。`has_preferred_ui` 改为保存候选 id 的 `preferred_ui: Option<&str>`；miss 时调用同一个有序解析入口。 |
| [`font/fallback.rs`](../../design-studio/crates/design-kernel/src/font/fallback.rs) | 新模块实现 `resolve_fallback_faces`、候选覆盖探测和 platform family 的惰性尝试。以 shape 级复用的 `HashSet<&str>`（每个 fallback cluster 进入 platform 阶段前 `clear`）做旧 `chain.contains` 等价的 platform face 去重；不新增跨调用的持久状态或缓存。 |
| [`tests/issues_2150_2223_regressions.rs`](../../design-studio/crates/design-kernel/src/font/tests/issues_2150_2223_regressions.rs) | 新增 3 个回归测试；其中一个在测试内保留旧链构造和旧覆盖选择作为 oracle。 |
| [`scripts/ratchet-baseline.json`](../../scripts/ratchet-baseline.json) | 把 `font.rs` 行数上限从 5254 锁低到 5186（`--lower-baseline`）。 |

## 复杂度

记 `B ≤ 16` 为 `style.fallbacks` 条数，`M ≤ 40` 为 platform faces 数，`K = 1 + B + M + 1`（primary、authored fallbacks、platform faces、default；script preference 与全量 host 循环会再次指向同一批 family，但旧链按 id 去重，候选不超过 K）。`P ≤ K` 为命中前实际探测的候选数。

| 项 | 旧实现 | 新实现 |
| --- | --- | --- |
| primary 命中 | 已在 #4075 快路直接选中，不进入 fallback 构造 | 同一条快路保持不变 |
| primary miss、每个 cluster | 先物化完整 `chain`；`push_family_faces` 对每个 family 的每个 face 用 `chain.contains` 线性扫已累积链，最坏约 O(K²) 次 `&str` 比较；再按序探测到首个覆盖 face（≤ P 次，仍最多 K 个候选）。 | 按原顺序惰性产出/探测，命中第一个覆盖 face 立即返回；platform face 的去重改用期望 O(1) 的 `HashSet<&str>`，去掉 O(K²) 扫描。最坏仍需检查 K 个候选，期望时间与 `B + K` 同阶（family 查找、最近 weight 计算与旧版相同，另有最多 K 次覆盖探测/缓存查找）。 |
| 空间 | shape 入口按 `style.fallbacks.len() + 2 + ...` 预分配 `chain`，每个 fallback cluster 清空后重新填满，最坏 O(K) 个引用；`coverage_faces` 最多 64 项。 | 删除 `chain` Vec；primary 命中的 shape 不分配 fallback 集合。miss 时才填充一个 shape 内复用的 `HashSet<&str>`，最坏 O(K) 个引用（哈希表常数开销），`coverage_faces` 仍最多 64 项。最坏临时空间同为 O(K) 引用。 |

## 顺序不变量

- 候选顺序：可选的已准入 Sketch UI face（仅原条件满足时）、primary `font_id`、`style.fallbacks` 原序逐项、`local_source_fonts` 为真时的 script preference 命中 family、全部 platform families 按 host 声明顺序、最后在 `!self.data.is_empty()` 且此前没有 `"default"` 候选时追加 `default`。
- `style.fallbacks` 保留原顺序和重复项，从不去重或跳过；即使某一项等于 primary、之前的 fallback 或 platform face id，也会按原位置探测。`HashSet` 只供 platform face 的去重查询使用，其初值包含 `preferred_ui`（若有）、`font_id` 和全部 `style.fallbacks`，等价于旧 `chain.contains` 在压入 platform face 时的成员检查。
- `cluster_platform_script_preference` 的 `Ordered(keys)` / `CjkHan` / `None` 规则、`is_cjk_han_platform_family` 名单与 `platform_families` 顺序未改。
- 每个 platform family 的产出次序：先找最近 weight 的 face（`distance < nearest_distance`，平手取编号更早的 face），再按 family 内原序产出除该 face 外的其余 face。weight 比较和解析逻辑未改。
- 每个候选必须让整个 grapheme cluster 的每个字符都通过 `face_covers_char`（控制字符/默认可忽略字符与 COLR/位图准入规则未改）；失败/缺失 face 继续下一个候选，找到第一个覆盖 face 即停。
- `default` 追加条件等价于旧 `!chain.iter().any(|id| *id == "default")`：本实现用 `default_seen`（含 `preferred_ui`、`font_id`、`style.fallbacks`）加 platform 阶段结束后的 `platform_seen.contains("default")` 判断。`default` 作为显式 fallback 或 platform id 出现后不会再次追加。
- `coverage_faces` 是单次 `shape` 共享的缓存；所有候选仍用 `(id, weight.to_bits())` 键，并在 `len() >= 64 && !contains_key(&key)` 时先清空再插入。primary 快路和旧回退探测的 64 项清空规则一致。没有覆盖 face 时仍走 `chosen.unwrap_or(font_id)`，不回退到 default id。
- 未改 glyph、metrics、字重解析、导出或渲染路径；没有新增持久分配（`fallback_seen` 是 shape 栈上的临时 scratch，只在本 cluster 的 platform 阶段前清空）。

## 测试与结果（2026-12-19，本 worktree）

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib font`：**117 passed，0 failed，1304 filtered out**。新增用例：
  - `fallback_preferred_family_wins_over_a_later_covering_family`：用 patched family 名构造两个都覆盖 `😀` 的 script-preferred family，且后一个 preferred family 在 host 安装顺序中更早；断言第一个 preferred family 胜出。
  - `fallback_style_duplicates_default_and_empty_candidates_stay_stable`：覆盖 `style.fallbacks` 重复的缺失 id、重复的 `default`、重复且命中的命名 fallback、无覆盖候选与空 fallback 列表；均不 panic 且结果符合旧语义（最后回退到 primary id）。
  - `primary_miss_mixed_cjk_emoji_matches_legacy_chain_oracle`：primary miss 的 `"A你😀Ж"` 混合文本，覆盖 primary、CJK platform fallback、emoji fallback 与 script preference，逐 cluster 与测试内的旧链构造 + 旧覆盖选择 oracle 比对 glyph `font_id`，并断言实际选中 primary / Noto Sans SC / DejaVu Sans。
  - 既有的 `issue_2223_windows_platform_fallbacks_route_by_unicode_script_and_text_presentation`、`platform_family_uses_the_face_nearest_the_requested_weight` 等 fallback 测试也在本次运行中通过。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test suite_text`：**44 passed，0 failed**。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib`：成功（只有既有的 3 条 warning）。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown`：成功（只有既有 warning）。这是编译检查，不是 wasm 运行时测试。
- `node scripts/check-repo-contracts.mjs`：`PASSED: all repository contract checks succeeded (0 violations)`。
- `node scripts/check-ratchets.mjs`（`--lower-baseline` 之后）：`PASSED: 15 ratchets held or fell, file line budgets respected`；`kernel-use-super-glob` 为 27/27（新模块使用显式导入）。
- `rustfmt --edition 2024 --config skip_children=true --check` 对 `font.rs`、`font/fallback.rs`、`font/tests/issues_2150_2223_regressions.rs`：通过。

## 未覆盖 / 不做的事

- **未做 CPU 微基准**，也没有测量旧/新毫秒数、加速比或比较次数；上面的复杂度是静态分析，不能当作实测性能数字。
- 没有运行真实 Windows 字体目录的 `windows_system_fallback_chain_resolves_regular_faces`（该测试本身是 `#[ignore]` 的 Windows 专用测试），也没有用真实 Segoe/微软雅黑字体文件验收；script preference 回归用 patched DejaVu family 名和既有合成测试夹具验证。
- 没有跑 Electron、GPU、真实画布帧时、导出/PNG 端到端或 wasm32 运行时；wasm 只到 `cargo check`。
- 未为 Sketch UI 准入候选单独新增 oracle 用例；既有 `local_sketch_regular_han_uses_coretext_advances_without_exporting_the_face` 在本次 `--lib font` 运行中通过。
- 未测试跨文档/并发场景下的性能变化；本次没有修改字体资源、缓存所有权或持久状态。
