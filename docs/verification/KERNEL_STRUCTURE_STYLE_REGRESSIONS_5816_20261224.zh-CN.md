# 2026-12-24 内核结构与样式回归四项修复（#5816）

平台：macOS（Apple Silicon，arm64），共享负载机器；Rust 工具链 1.99.1（rustup 默认）；profile `desktop-dev`；所有 cargo 经 `/tmp/fox-issues/with-cargo-lock.sh` 互斥串行（`CARGO_BUILD_JOBS=2`、`RUST_TEST_THREADS=1`，调度者降速令）。待测源码：分支 `fix/kernel-structure-5816-1224`（基于 `origin/main` = `59c464799`），四个提交 `1509c2e42` / `cf93fb779` / `4cbc81887` / `f452772c6`。

## 改了什么

1. **千实例共享组件集模板缓存翻倍（4 → 2）— 产品回归**。引入链：`bd10ca982`（2026-12-19）建立"复验"路径并写下 2 次模板的契约；`68881229b`（2026-12-23，#5188/#5189）让 resolve 的定义默认值环节应用 set 级 `componentSetProperties`，默认文本落盘使 `Cow` 变为 Owned，触发 `validated_templates(&source)` 全量重建 → 4 次。修复（`1509c2e42`）：模板游走只读 component 标志、key、children、instance 存在性，默认值改写（text/visible/swap 目标）不可能改变模板，复验以旧缓存作种子（新增 `validated_templates_seeded`）；实例覆盖、slot 所有权、swap 环检测仍对变异后的源全量重验，失败关闭面不变。
2. **热 `Node` 1072 B 超 1024 B 预算 — 产品回归**。测试随 `5d466623e`（2026-12-19）诞生时应成立；`ffa896ded`（2026-12-20）内联 `target_aspect_ratio: Option<[f64; 2]>`（+24 B）、`68881229b` 把 `component_set_properties` 换成 `OrderedPropertyMap`（BTreeMap+Vec，48 B，+24 B）。修复（`cf93fb779`）：`OrderedPropertyMap` 两表移入单个 `Box`（内联 8 B，共享静态空表用于 Deref 读，`clear()` 归还分配；`PartialEq` 保持"两个空表相等"的旧语义）；`target_aspect_ratio` → `Option<Box<[f64; 2]>>`。serde 线格式与既有 API 不变。**实测 `size_of::<Node>()` = 1016 B**（反断言探针打印，`1072 → 1016`）。ratchet 记录文件行数逐一核对：`scene.rs` 1+/1−（保持 4219）、`fig.rs` 1+/1−（3923）、`layout.rs` 1+/1−（3351）、`components.rs` 2957 → 2999（未记录，< 3000 硬上限）。
3. **非 FIG 透明度变量绑定被当作百分数除以 100 — 产品回归**。`70b2fe1e8`（2026-11-10，#2926 配套）确立"FIG 百分数只在导入时归一化；通用解析不动绑定"，导入侧按可信 `variableConsumptionMap` 派生 `#fig-opacity` 变量/改写 ≤1 值（`#3273`），resolve 见到的全是 0–1 分数。`68c46d9bb`（2026-12-22）在 resolve 里按 `value > 1.` 大小猜测百分数并除 100 —— 内容推断策略（违反仓库原则 3/4），且与同日新加的 lib 测试和 11-10 的集成测试互相矛盾。修复（`4cbc81887`）：删除 resolve 时缩放（保留 finite 拒绝），原始值直通、越界由 `validate()` 显式失败；改写 `mode_scope_tests` 里固定启发式的 lib 测试与 `wave4b-5119-5120-5121.test.tsx` 两处客户端用例（后者为共享测试文件，点名）。`variable_uses_percent_opacity` 保留（FIG 导出仍在用）。
4. **Sketch 噪声图案 tile 往返 — 期望过期（新行为可证明是有意的）**。`7a0e946b9`（2026-12-23，#5361）刻意把 `PatternTile` 语义改为"size 是乘 scale 之前的基周期"（文档注释同步改写；配套单测 `sketch_pattern_scale_changes_pixels_and_edited_period_round_trips` 明确固定导入因式分解 `size=cell/scale, scale=patternTileScale`），但漏改这个 2026-10-29 的旧测试。往返后渲染单元不变（64 基 × scale 2 = 128 px 单元），仍是激活可编辑 grid。修复（`f452772c6`，仅测试）：断言改为 `tile.resolve([64,64]) == [128,128]`、`size=[64,64]`、`scale=2`、`is_active()`。

## 测得的证据（基线 → 改后，均为本机实跑）

- 基线（未改动 `59c464799`）：
  - `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -j 4 -p futureox-design-kernel --lib`：**1514 通过 / 10 失败** / 8 忽略（10 项失败与 #5818/#5814 记录一致，含本 PR 第 1、2 项）。
  - `--test suite_fig`：**167 通过 / 3 失败** / 1 忽略（含本 PR 第 3 项）。
  - `--test suite_core_2`：**125 通过 / 2 失败**（含本 PR 第 4 项）。
  - 四条定向用例均在基线复现失败（错误输出分别为 4≠2、1072>1024、opacity 0.5≠50、[64,64]≠[128,128]）。
- 改后（四提交合入后）：
  - `--lib` 全量：**1516 通过 / 8 失败** / 8 忽略。失败集合 = 基线 10 项去掉本 PR 第 1、2 项，其余 8 项逐一同名（`export::png_records_srgb…`、`fig::wave_1217…`、`fig_open_capacity…`、`font youliao…`、`gpu::analytic_regions…`、`gpu::page_predicate_cache…`、`optics fill_grid…`、`preparation::source_hit…`），**无新增失败**。
  - `--test suite_fig` 全量：**168 通过 / 2 失败** / 1 忽略（`ordinary_opacity_bindings…` 转绿；余 2 项与基线相同）。
  - `--test suite_core_2` 全量：**126 通过 / 1 失败**（`noise_image_preset…` 转绿；余 1 项 `point_guard…` 与基线相同）。
- 仓库级：`node scripts/check-repo-contracts.mjs` **PASSED（0 violations）**；`node scripts/check-ratchets.mjs` **PASSED（15 ratchets held or fell, file line budgets respected）**；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` **45 通过 / 0 失败**。
- 客户端：`bun run --cwd frontend/design-client build:kernel:reuse` 重建 WASM 成功（`reused: False`，输出 37,194,897 字节到 `src/generated/design-kernel`）；`bun run test --maxWorkers=2 src/wave4b-5119-5120-5121.test.tsx` **11 通过 / 0 失败**；`bun x tsc --noEmit` **0 错误**。客户端第一条透明度用例最终固定的是编辑器层面的失败关闭行为：把会解析出越界 opacity 50 的绑定变更整体拒绝（`outcome.status === 'rejected'`、节点保持 authored opacity 1、无 bindings），而不是在客户端展示一个未缩放的非法值。

## 没有验证什么

- 本机无 Sketch.app / Figma.app / `sketchtool`：第 3 项的 FIG 导入行为、第 4 项的 Sketch 原生渲染都以仓库内往返/单元测试为界，未与原生应用对拍。
- 未做真实 Electron 实窗、GPU 帧时、Linux/Windows 与真实大型文档验收。
- `size_of::<Node>()` = 1016 B 是本机该工具链/profile 的实测值，其它工具链不保证逐字节相同（测试阈值仍是 ≤1024）。
- 第 2 项的 `OrderedPropertyMap` 装箱未在 WASM 之外的平台（Linux/Windows 桌面包）编译或运行验证。
