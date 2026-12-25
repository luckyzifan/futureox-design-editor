# 文本 ending truncation 的两处索引化扫描 · 2026-12-19

## 范围与修订

- 基线：`origin/main` `edafa9229`；候选：隔离 worktree 的分支 `perf/algo-truncation-scan-20261219`（基线加本 PR）。
- 平台：Apple M2 Pro、macOS 26.3 (25D125)、arm64，Rust 1.99.1；`--profile desktop-dev`、`--locked --offline`。验证时宿主 load average 约 23，本轮只做功能验证，没有计时结论。
- 未做可选的旧/新 CPU 微基准。本文不声称耗时、加速比、Electron 实窗帧时、GPU 时间或像素输出；只声明下方命令实际跑过的范围。

## 改动

只改 [`font/caret_and_truncation.rs`](../../design-studio/crates/design-kernel/src/font/caret_and_truncation.rs) 的两处扫描；`apply_ending_truncation` 的 `keep`/`hidden`/`single_line_overflow`、RTL 分支、ellipsis shaping/放置、宽度/高度/measurement 更新都没有语义变化。

| 位置 | 旧 | 新 |
| --- | --- | --- |
| `apply_ending_truncation` 的可见行 glyph 过滤（原 `glyphs.retain` 中 `lines.iter().take(keep + 1).any(...)`） | 每个 glyph 从第 0 行扫到 `keep`，O(G·L)（L = `keep + 1` 条可见行） | 先对 `lines[..=keep]` 做一次 O(L) 端点有序检查；有序时对每个 glyph 用 `partition_point(|line| line.end <= cluster)` 二分，再检查 `line.start <= cluster`，O(G log L + L) |
| LTR 分支尾部空白 trim（原 `while keep_glyphs > 0` 内对每个空白 cluster 调 `shaped[..keep_glyphs].iter().position(|glyph| glyph.cluster == cluster)`） | 每轮从 index 0 正向扫描找 cluster 首个 glyph，W 个尾随空白 cluster 时 O(W·G) | 一次正向遍历建 `HashMap<cluster, first_index>`，每轮 O(1) 取旧 `.position` 的首个匹配，O(G) 期望（`std::collections::HashMap`，随机哈希） |

### 1. 可见行过滤：O(G·L) → O(G log L)

行过滤的语义仍是半开区间 `line.start <= glyph.cluster && glyph.cluster < line.end`。布局按文本顺序生成段落（[`font.rs`](../../design-studio/crates/design-kernel/src/font.rs) 的段落切分）、`greedy_wrap_ranges` 的连续升序 range，并经单调的 `utf16` 字节→UTF-16 映射写入 `lines`；所以这些 `TextLine` 的 `start` 和 `end` 都非递减。`line_ranges_are_ordered` 每次调用用 O(L) 复核这两个端点序列。

有序时，`partition_point(|line| line.end <= cluster)` 返回第一条 `end > cluster` 的行；由 `start` 非递减可证明它就是旧 `any` 的唯一候选：更早的行不满足 `cluster < end`，更晚的行 `start >=` 该行的 `start`。返回的 index 若存在，检查 `line.start <= cluster` 即可；`cluster < line.end` 已由 `partition_point` 保证。

- `cluster == line.start`：保留。
- `cluster == line.end`：该行不保留（半开区间）；若它同时是下一行的 `start`（相邻行共享边界），由下一行保留；段落分隔造成的空隙不保留。
- 空行（`start == end`）不匹配任何 cluster。可见行区间中的空行、相邻边界和空隙都在单测里覆盖。

调用点另有 `debug_assert!(lines_ordered)` 暴露意外顺序；若未来布局顺序变化，release 运行期走旧的线性 `any` 扫描作为 fallback，避免静默换语义。单测直接调用该 fallback，与旧谓词逐 cluster 对比。

### 2. LTR 尾空白 trim：O(W·G) → O(G)

旧的尾部循环每一轮都要从第 0 个 glyph 开始 `.position` 找当前末尾 cluster 的首次出现；空白 cluster 连续被删时，同一个前缀被反复扫描。新的 `first_glyph_index_by_cluster` 一次正向遍历 `shaped`，只记录每个 cluster 第一次出现的 index（`entry(...).or_insert(index)`），之后每轮从 map 查 `start` 的复杂度为 O(1)。`shaped` 由 `shape` 按 `unicode_bidi::BidiInfo::visual_runs` 的视觉顺序产生（[`font.rs`](../../design-studio/crates/design-kernel/src/font.rs)），LTR 段落中的混排 bidi 片段可以让同一 cluster 非相邻重复，所以不能换成“从尾向前找连续重复 cluster”的游标；正向首次出现的 map 才与旧 `.position` 完全一致。

每轮 `keep_glyphs = start` 后，下一轮检查的 range `[start_next..keep_glyphs)` 与上一轮 `[start..keep_glyphs_old)` 不相交，因此 `whitespace` 的 `.all` 检查（仍用原来的 `text.get(glyph.byte..)` 和 `' '`/`'\t'` 判定）总工作量也是 O(G)。`keep_glyphs` 仍是“保留的 glyph 前缀长度”；循环结束后仍有相同的 `shaped[..keep_glyphs]` advance 求和、`lines[keep].end = shaped[keep_glyphs].cluster`（或 paragraph end）、ellipsis 的 cluster/cluster_end 取自最后一个保留 glyph、定位循环、`width`/`height`/`measurement.baseline_y` 更新。RTL 分支在进入这段代码前已 `return`，尾空白逻辑不适用，保持原样。

## 正确性不变量与输出对拍

- `glyphs.retain` 的稳定过滤顺序、`lines.truncate(keep + 1)`、`list_markers`/`list_marker_glyphs` 过滤、`split_off`、重新 `shape` 的预算循环、ellipsis 的 advance/ink、对齐与 measurement 更新全部保持原顺序和原表达式。
- 基线输出对拍：在基线提交预编译的 rlib 上、以及改动后的测试里，对同一布局的 `lines` + `glyphs` 公开序列化结果算 FNV-1a。下面这些摘要两侧相同；多行 fixture 还在测试里断言了 `node_layout` 与 `node_measure` 的摘要一致：
  - 多行（2 行 `maxLines`）布局：`0x001943938a8888d6`；`lines.len() == 2`、`glyphs.len() == 16`。
  - 单行不可断溢出：`0xdd7c0740106767ec`；`lines.len() == 1`、`glyphs.len() == 9`。
  - 尾随空格和尾随 `\t` 的两种段落（`maxLines=1`，后一段仍有隐藏文本）：均为 `0xdb2899c0d80286a2`；`lines[0].end == 11`、`glyphs.len() == 12`、最后的 ellipsis 与最后一个保留字符共享 cluster。
  - RTL 两行（DejaVuSans）：`0x320b0c59d6e3669e`；`lines.len() == 2`、`glyphs.len() == 20`，cluster 0 保留。
  - 空文本和只含 `\n` 的布局：`0xbc9a74a7a9134c72`；单空行、无 glyph、未添加 ellipsis。尾部空段落（`"Hi\n"`）：`0x9b9e8f2bf1fb0f8c`；只有一行、两个 glyph、不添加 ellipsis。
- 单测覆盖：多行 ending truncation 的保留行首尾与边界 cluster（`cluster == line.start` 保留、相邻行边界由下一行保留、`cluster == line.end` 不保留）；单行溢出；RTL；空文本/尾部空段落；空格与 Tab 尾随空白 trim；以及有序/非单调 lines 的二分与 fallback 等价、非相邻重复 cluster 下尾空白循环在每个前缀都与旧 `.position` 循环一致。测试文件在 [`font/tests/ending_truncation_tests.rs`](../../design-studio/crates/design-kernel/src/font/tests/ending_truncation_tests.rs)。
- 未覆盖：可选的旧/新 CPU 微基准（未做，无中位数）、Electron/GPU 实窗帧时、wasm / `--no-default-features` 构建、对所有 Unicode 文本的穷举或 fuzz。验证只在本机 macOS arm64 `desktop-dev` profile 上运行。

## 测试与结果（2026-12-19，本 worktree）

- 基线先跑（改动前）：`cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib font` → **114 passed; 0 failed**（1304 filtered）。
- 新增测试 `ending_truncation_tests`（6 个）：
  - `ending_truncation_line_lookup_matches_linear_scan_at_half_open_boundaries`
  - `ending_truncation_tail_trim_uses_forward_first_cluster_occurrence`
  - `ending_truncation_multiline_output_matches_baseline_and_line_boundaries`
  - `ending_truncation_single_line_overflow_output_matches_baseline`
  - `ending_truncation_trims_trailing_space_and_tab_clusters`
  - `ending_truncation_rtl_and_empty_inputs_keep_baseline_output`
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib ending_truncation_tests` → **6 passed; 0 failed**（1418 filtered）。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib font` → **120 passed; 0 failed**（1304 filtered）。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test suite_text` → **44 passed; 0 failed**（0 ignored、0 filtered）。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib` → 成功（退出码 0；`Finished desktop-dev profile [optimized] target(s) in 41.23s`；3 个既有 warning，均不在本次改动文件）。
- `node scripts/check-repo-contracts.mjs` → `PASSED: all repository contract checks succeeded (0 violations)`。
- `node scripts/check-ratchets.mjs` → `PASSED: 15 ratchets held or fell, file line budgets respected`。
- `rustfmt --check --edition 2024 --config skip_children=true` 对三个改动/新增 `.rs`（`caret_and_truncation.rs`、`tests.rs`、`ending_truncation_tests.rs`）→ clean。格式化时同时重排了 `caret_and_truncation.rs` 既有的 `let Some(bounds)` 一行换行，仅为格式，无逻辑变化。
