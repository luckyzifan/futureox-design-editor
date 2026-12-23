# 布尔轮廓提取改用稠密索引 · 2026-12-23

## 范围与基线

- 分支 `perf/geometry-boolean-contour-index-1223`，基线 `origin/main` `50df0c5858726f0874ee99f36ed41edca607704d`；实现、测试与本文档在同一提交，基准由本文列出的命令产生。
- 平台：macOS 26.3（arm64）、Apple M2 Pro（12 核）、16 GiB；rustc 1.99.1 / cargo 1.99.1；`desktop-dev` profile（本 crate `opt-level = 1`，依赖 `opt-level = 2`）；`CARGO_BUILD_JOBS=3`、`RUST_TEST_THREADS=2`。机器是共享的：基准期间 1 分钟负载均值在 7–20 之间，其它代理同时在编译和跑测试，所以本文的毫秒数只用于同一时间窗内的两侧对比。
- 改动只有 `design-studio/crates/design-geometry/src/boolean.rs` 里 `boolean_with_rules` 的一段：端点焊接与 slit 抵消之后、面积过滤与输出之前的轮廓游走。`design-kernel` 有 11 个源文件调用 `boolean` / `boolean_with_rules`（矢量布尔节点求值、曲线布尔、偏移、描边、空间材质、PDF 导出等），每次调用都经过这一段。
- 没有改任何浮点表达式：比较器里的 `atan2`、`rem_euclid`、`total_cmp` 与它们的操作数逐字不变。

## 改动

改动前，游走每走一条边要做一次 `BTreeSet::insert`（`visited`）、一次 `BTreeMap` 查找取这条边、一次 `BTreeMap` 查找取离开其终点的边、每个候选一次 `BTreeSet::contains`、每次比较两次 `BTreeMap` 查找；另外 `outgoing` 先为每个有出边的顶点分配一个 `Vec`，再逐个插进树里。设 E 为输出边数，这一段是 O(E log E)，每一步访问 4–7 个树节点。

改动后，`edges` 仍然负责排序、slit 抵消和输出顺序，然后只索引一次：

1. `order`：`edges.keys()`，同一排序，所以轮廓的起点与顺序不变。
2. `edge_points`：`edges.values()`，与 `order` 逐项对应。
3. `leaving`：前缀和。键是焊接顶点的名次（落在 `0..roots.len()` 内），而键按（起点，终点）排序，所以离开顶点 `v` 的边是 `order` 里连续的一段 `leaving[v]..leaving[v + 1]`，顺序与原来 `outgoing[&v]` 里的键顺序一致。
4. `visited`：`Vec<bool>`，每条边一个标志。

游走改为按下标进行。这一段降为 O(E + V)，每一步只有常数次数组读取，不再按顶点分配。

与任务书建议有一处不同：任务书建议保留 `outgoing: BTreeMap<Key, Vec<usize>>`。这里用上面的前缀和代替，它同时去掉了每步一次树查找和每个顶点一次 `Vec` 分配。两种写法都实现并量过（见“性能”），提交的是前缀和。

另加了一个 `#[cfg(test)]` 计数器 `TURN_COMPARISONS`（做法同文件里已有的 `INDEXED_SCANS`、`CLEARANCE_LEAVES`），只让差分测试能断言语料确实走到了有多个候选的岔口；非测试构建里不存在这段代码。

## 等价性

逐条读代码核对：

- 轮廓起点：`order` 就是 `edges.keys()`，外层循环访问的起点序列相同。
- 已访问集合：原来的 `visited` 只会被插入边键（`at` 要么是起点，要么取自 `outgoing`），与 `order` 的下标一一对应；`insert` 返回 false 对应“先查后置位”。
- 候选序列：离开同一顶点的边在 `order` 里连续且按键升序，与原来逐个 `push` 的顺序相同；`min_by` 看到的是同样的元素、同样的顺序。
- 比较器：读的是同一组 `(Point, Point)`，`atan2` / `rem_euclid` / `total_cmp` 的每一步取值逐位相同。
- 错误、输出顺序、点坐标与 `closed` 所在的语句没有改动。

### 仓库内差分测试（`contour_index_tests::indexed_contours_match_the_tree_walk_bitwise`）

参考实现 `boolean_reference` 是改动前整个 `boolean_with_rules` 的逐字拷贝：用 `git show origin/main:…` 机械提取，只去掉 `pub`、改了名字、随模块嵌套多缩进一层（其中两行由 rustfmt 重新折行）；去掉空白后与基线的 token 序列相同。新的一侧走公开的 `boolean_with_rules`。

语料固定，**20,166 个用例**（每个用例 = 一组输入 × 一种操作 × 一组填充规则；测试断言了这个精确数量）。两侧结果必须逐位相同：轮廓数、顺序、`closed`、每个坐标的位；出错时错误字符串也相同。

| 族 | 规模 | 用例 |
| --- | --- | --- |
| 基准 `rings` | 1/2/3/8 环 × 5/16/64/180/720 边，单操作数 | 120 |
| 基准 `stack`、`columns` | 1/2/5/25/150/300 根，另加 `stack` 1500 根 | 78 |
| 基准 `stripes` | 1/2/5/25/100/300 条 | 36 |
| 基准 `pair` | 两个 128 边形、8 个相对位置；同属一个操作数与各为一个操作数 | 288 |
| 平铺方格与错缝砖 | 2×2 到 6×6；单操作数与每格一个操作数 | 96 |
| 准入上限与无边输入 | 恰好 12,000 边、12,001 边、无操作数、无轮廓、空/单点/双点/开放/零面积轮廓 | 54 |
| 无法度量的尺寸与顶点 | 1e300、1e-9 的正方形，`∞`、`−∞`、`NaN` 顶点 | 30 |
| 微偏移扫掠 | 4 个原点 × 25 个偏移（±1.2e-7）× 6 种操作 | 600 |
| 单个随机多边形 | 凸、自交（圆上乱序）、散点 × 5 种退化变体（重复顶点、共线中点、短于长度过滤的碎步、首点重复）× 3 组规则 | 12,960 |
| 两个多边形 | 内含、重叠、相同、微偏移、分离；两操作数与单操作数 | 1,296 |
| 共边矩形 | 整条边、部分边、角、共线的半边、贴着边的细缝 | 4,320 |
| 三个多边形 | 复合规则 | 288 |

操作覆盖全部 6 种（Union、Subtract、Intersect、Exclude、CompoundNonzero、CompoundEvenodd）；填充规则覆盖缺省、全 even-odd、全 nonzero，以及两个操作数的全部 4 种组合。随机部分用固定种子的 xorshift，并整体随机旋转、平移，让起点顶点与 epsilon 随坐标变化。

结果：**0 差异**。6 个用例两侧都返回错误（12,001 边超过上限 × 6 种操作），952 个用例两侧都返回空。277,443 次转向比较，即语料大量走到了有多个候选的岔口（测试断言多于 10,000）。这一项测试 3.6–3.9 s。

### 反向对照

向新实现逐个注入 9 处缺陷，每次只留一处，跑上面的测试，然后恢复（恢复后文件哈希与提交版相同）：

| 缺陷 | 结果 | 首个差异 |
| --- | --- | --- |
| `visited` 改在候选扫描之后置位 | 抓住 | 第 1 例 `rings Union`：`Boolean boundary did not close` 对 Ok |
| 比较器反向（取最宽的转向） | 抓住 | `pair in one operand Union`：contour 0 有 164 点对 158 点 |
| 候选取自边的起点而不是终点 | 抓住 | 第 1 例：`Boolean boundary did not close` 对 Ok |
| 起点顺序反转 | 抓住 | `rings Union`：contour 0 的点 0 为 (1040, 1000) 对 (967.639320225002, 976.488589908301) |
| 去掉候选的已访问过滤 | 抓住 | `two in one operand 18 Union`：`Boolean boundary did not close` 对 Ok |
| 每段丢掉最后一个候选 | 抓住 | 第 1 例：`Boolean boundary did not close` 对 Ok |
| 闭合判断用错分量 | 抓住 | `rings Union`：0 个轮廓对 1 个 |
| 候选顺序反转 | 未抓住 | — |
| 平局改取后者 | 未抓住 | — |

后两处只在两个候选的转向角**逐位相等**时才改变结果。用临时插桩数过（未提交）：语料的 277,443 次比较里精确相等 0 次，相差小于 1e-9 的 0 次，最小相差 0.1876 rad。按代码推演也到不了平局：不同的出边终点相距大于焊接容差 `2·eps`（`eps ≥ 1e-8`），共线同向的会在 `intersect` 里于端点处切开并合并成同一条边，所以两条不同出边的方向差远大于 `total_cmp` 相等所需的约 4e-16。这两处对没有精确平局的输入不改变行为，差分测试看不到它们；这一推演本身没有用测试证实。

## 性能

命令（都在 worktree 根目录，环境同上）：

```sh
BOOLEAN_BENCH_ONLY=rings   cargo bench --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-geometry --bench boolean
BOOLEAN_BENCH_ONLY=stripes cargo bench --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-geometry --bench boolean
cargo bench --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-geometry --bench boolean   # 不设过滤
```

基准的契约不变：每个工作负载先做两次不计时预热，再采 25 个样本（`pair` 250 个），`samples.sort_by(f64::total_cmp)` 后打印中位、p95、最小值。

三组数据：

1. 基线（改动前的树，编辑任何文件之前）。`rings` 6 次：中位 10.7640–10.8117 ms，最小 10.4139–10.6463 ms。`stripes` 6 次：中位 16.9301–17.0957 ms，最小 16.7844–16.9396 ms。不过滤 1 次：`pair` 0.2911、`rings` 10.6966、`stack` 9.6929、`columns` 256.8224、`stripes` 17.1195 ms（中位）。
2. 候选（最终代码）。`rings` 5 次：中位 8.2695–8.4180 ms，最小 8.0921–8.1849 ms。`stripes` 5 次：中位 16.6124–17.0869 ms（其中一次 p95 41.6 ms，是负载尖峰），最小 16.4616–16.5044 ms。不过滤 3 次：`rings` 8.1754 / 8.3558 / 8.7812 ms，`stack` 7.3541 / 7.6748 / 7.8272 ms。
3. 同一时间窗内交替运行两个进程。基线二进制由改动前的树经上面的命令构建后复制保存（sha256 `011f2ec1…`），候选二进制由最终代码经同一命令构建（`04c6504e…`）。每轮两侧各跑一次，轮与轮之间交换先后。`rings`、`stripes` 各 7 轮（每进程一个工作负载），不过滤 5 轮。

第 3 组的结果（毫秒。“中位 / 最小 / p95”三对分别是各轮中位数的中位、各轮最小值的最小、各轮 p95 的中位）：

| 工作负载 | 输入边 / 输出点 | 轮数 | 基线 中位 | 候选 中位 | 逐轮中位比值 | 基线 最小 | 候选 最小 | 基线 p95 | 候选 p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pair` | 256 / 260 | 5 | 0.2918 | 0.2086 | 1.389–1.419 | 0.2768 | 0.2001 | 0.3359 | 0.2451 |
| `rings` | 5760 / 5760 | 7 | 10.7375 | 8.3285 | 1.278–1.303 | 10.4443 | 7.9979 | 11.0154 | 8.7286 |
| `stack` | 6000 / 6000 | 5 | 9.8036 | 7.6565 | 1.272–1.286 | 9.5532 | 7.4251 | 10.0119 | 7.8307 |
| `columns` | 6000 / 6000 | 5 | 256.1213 | 253.4082 | 1.008–1.016 | 254.7243 | 252.2393 | 258.7553 | 254.7239 |
| `stripes` | 1200 / 1200 | 7 | 17.1490 | 16.6870 | 1.020–1.029 | 16.8300 | 16.3983 | 17.3884 | 16.9898 |

每一轮两侧的 `out_points` 都相同（260 / 5760 / 6000 / 6000 / 1200）。不过滤那一组的第 5 轮撞上负载尖峰（`stack` 候选侧中位 9.2070、p95 26.2 ms；`stripes` 基线侧中位 20.7 ms；`pair` 基线侧 p95 0.80 ms），上表的比值范围去掉了这一轮；`pair` 与 `stack` 的“中位 / 最小 / p95”列仍按全部 5 轮统计。`rings` 与 `stripes` 两行取自各自的 7 轮专用交替，没有受扰的轮。

任务书字面写法（`outgoing: BTreeMap<Key, Vec<usize>>`，未提交）与提交的稠密写法，同样交替 4 轮（不过滤）后的中位数：

| 工作负载 | 字面写法 | 稠密写法 | 字面 / 稠密 |
| --- | --- | --- | --- |
| `pair` | 0.2442 | 0.2077 | 1.170× |
| `rings` | 9.3914 | 8.3977 | 1.115× |
| `stack` | 8.5022 | 7.6734 | 1.107× |
| `columns` | 255.1227 | 254.1852 | 1.004× |
| `stripes` | 16.8817 | 16.7367 | 1.010× |

读法：

- 收益取决于输出边数在整次调用里占的比重。`rings` 与 `stack` 各有 5,760 / 6,000 条输出边，整次调用快 22%；`pair` 只有 260 条输出边，但整次调用只有 0.29 ms，所以比例更大（29%）。
- `columns` 的时间几乎全在这一段之外（1500 根高条的绕数探测，约 255 ms），只有 1%，在噪声边缘；`stripes` 1,200 条输出边只占 17 ms 里不到 0.5 ms，约 2.7%。这两项不当作结论。
- 这是共享负载机器上合成基准里一次 `boolean` 调用的耗时，不是帧时间，也不是输入延迟。

## 其它检查

| 命令 | 基线 | 候选 |
| --- | --- | --- |
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-geometry` | 120 passed / 0 failed | 121 passed / 0 failed |
| `cargo test … -p futureox-design-kernel --test suite_core_1 curve_boolean_regression` | 未运行 | 1 passed / 0 failed / 127 filtered out（构建 3 分 17 秒，改动的下游 17 个 crate） |
| `cargo test … -p futureox-design-kernel --test suite_core_1`（整个套件，构建已热） | 未运行 | 126 passed / 0 failed / 2 ignored（忽略的两项是既有的 “large real CPU correctness regression; run explicitly”），8.49 s |
| `cargo test … -p futureox-design-kernel --lib boolean` | 未运行 | 24 passed / 0 failed / 1479 filtered out（`curve_boolean`、`curve_boolean_cache`、`renderer`、`interop`、`fig`、`source_compile`、`export` 里名字含 `boolean` 的单元测试；构建 4 分 10 秒） |
| `cargo test … -p futureox-design-kernel --lib`（全部单元测试） | 把 `boolean.rs` 换回 `origin/main` 的内容，在同一个 target 目录里重编后只跑这 9 项 | 候选 1487 passed / 9 failed / 7 ignored，38.67 s；基线 0 passed / 9 failed，用例名逐项相同：`components::resolved_document_tests::thousand_instance_shared_component_set_matches_linear_oracle`、`export::tests::png_records_srgb_and_preserves_every_byte_of_a_ramp`、`fig::tests::wave_1217::paragraph_formatting_survives_a_fig_round_trip`、`fig_open_capacity::synthetic_over_64_mib_embedded_image_fig_archive_imports_on_4_gib_session`、`gpu::analytic_regions::tests::sketch_backdrop_keeps_the_sources_used_by_its_separate_gpu_filter`、`gpu::page_predicate_cache_tests::backdrop_samples_follow_ancestor_opacity_and_the_selected_effect`、`optics::opaque_spectral_tests::fill_grid_and_sdf_dedup_match_unaccelerated_reference_bit_for_bit`、`preparation::source_hit::tests::source_hit_follows_paint_hierarchy_and_returns_rotated_world_geometry`、`scene::storage_layout_tests::frozen_vector_capacity_keeps_wire_values_and_cold_payloads_are_indirect`。对照之后文件已恢复，SHA-256 与提交一致 |
| `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown` | 未运行 | Finished（44 s，exit 0）；只做类型检查，28 条 warning 都是既有的 dead code |
| `cargo clippy … -p futureox-design-geometry --all-targets` | 未运行 | 0 error；`boolean.rs` 里 2 条 warning 都是既有的 `needless_range_loop`（未改动的第 231 行及其在参考拷贝里的同一行） |
| `cargo fmt --manifest-path design-studio/Cargo.toml -p futureox-design-geometry -- --check` | — | `boolean.rs` 无差异；同包另有 6 个文件（`boolean_properties.rs`、`bounds.rs`、`figma_rotation.rs`、`image_adjust.rs`、`rotation_preview.rs`、`ruler_units.rs`）在 `origin/main` 上就有 33 处差异，与 `origin/main` 逐字节相同、未触碰，所以这条命令整包退出码非零 |
| `node scripts/check-repo-contracts.mjs` | 未运行 | PASSED，0 violations |
| `node scripts/check-ratchets.mjs` | PASSED（15 held or fell） | PASSED（同一集合、同一计数，无一上升） |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | 未运行 | 45 passed / 0 failed |

## 未验证的范围

- 性能数字全部来自一台共享负载的 Apple M2 Pro 上 `benches/boolean.rs` 的合成工作负载，衡量的是一次 `boolean` 调用。没有在真实 Electron 窗口、真实文档或图面板里测量，也不是帧时间或输入延迟；没有单独量这一段在真实调用里的占比。
- WASM 目标（`wasm32-unknown-unknown`）只做了 `cargo check` 类型检查（通过），没有构建、链接或运行 WASM 产物。
- 没有在 Windows、Linux 或 x86 上运行；没有运行前端的 bun 测试（`test:render-contracts`、`frontend/design-mcp`），本改动不涉及前端。
- 没有做真实 GPU / 实窗验收，本次改动不涉及渲染。
- 差分参考是改动前整个函数的拷贝：以后 `boolean_with_rules` 在这一段之前的管线若有改动，这项测试会报差异，直到把拷贝同步过去。它比较的是返回值，看不到不改变输出的改动（候选顺序、平局取向）。
- 内核一侧跑了 `--test suite_core_1`（126 项）和 `--lib` 全部单元测试（1487 项通过，9 项在这台机器上对 `origin/main` 的 `boolean.rs` 同样失败）；内核的其它集成测试套件没有跑。
- “精确平局到不了”是读代码的推演，不是测试结论。
