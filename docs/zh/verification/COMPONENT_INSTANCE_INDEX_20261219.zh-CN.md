# 组件实例解析的单次索引 · 2026-12-19

## 范围

本次只改 `design-kernel` 的组件解析与 `.fig` 单页导出的依赖扫描，不改
Electron / GPU 实窗、缓存或资源预算。基线为 `origin/main` `edafa9229`，在隔离
worktree 的分支 `perf/algo-component-index-20261219` 上验证。

改动前，`resolve_roots_budgeted()` 每次实例展开都会在
`components::bound_overrides()` 中重新构造 `template_nodes()`，并通过
`component_set_of()`（从 `componentSet` owner 找起、逐集合重建成员列表）查找
owner；校验阶段也会为每个实例重建模板。`fig/export.rs::scope_dependencies()` 的
每个 component 引用同样调用线性扫描的 `component_set_of()`。

## 改动

- [components.rs](../../design-studio/crates/design-kernel/src/components.rs)：
  `validated_templates()` 返回值改为同时持有 `templates`（component id → 层 key /
  node id 别名表）与 `ComponentSets`（成员 id → 第一个 owner set）。
  `resolve_roots_budgeted()` 在定义默认值可能改动 source 时重新验证并重建索引，
  否则复用首次验证结果；`Builder` 只借用这两张表（不复制大结构），并在结束前
  释放借用。
- `template_for()` 为验证阶段的模板查找提供同一张 `Templates` 的 memo：实例或
  set 属性先于 component 节点被访问时也只在首次构建一次模板，之后按 BTreeMap
  查找根键。`Templates` 的键/节点 id 别名和 `component_set_index()` 的
  `or_insert` 首个 owner 语义不变。
- `effective_properties_in()` 可接受已预计算的 `TemplateNodes`；
  `effective_properties_with_template()` 供 Builder 和验证路径使用，不再重建
  模板，也不再调用 `component_set_of()`。`effective_properties()` /
  `effective_properties_indexed()` 与 `component_set_of()` 保留为旧路径测试
  oracle。属性合并、`targetKey` / `alsoTargets`、`variantTargets`、`defaultValue`
  校验与 override 合并顺序均未改动。
- `bound_overrides()` 改为接收预计算的模板与有效属性，Builder::instance() 只在
  索引中查表。
- [export.rs](../../design-studio/crates/design-kernel/src/fig/export.rs)：
  `scope_dependencies()` 在循环外构建一次 `component_set_index()`，循环内查
  `sets.get(component_id)`；依赖根收集、去重、父子嵌套剔除与排序代码未变，
  导出节点集合与顺序保持原样。

## 测试

新增（[resolved_document_tests.rs](../../design-studio/crates/design-kernel/src/components/resolved_document_tests.rs)）：

1. `thousand_instance_shared_component_set_matches_linear_oracle`：1000 个实例共享
   一个带 `componentSetProperties`（含 `variantTargets` / 双目标）的变体集合，
   对照由 `template_nodes()`、`effective_properties()`、
   `component_set_of()` 和旧属性合并路径计算出的每个实例文本 override；同时逐
   节点对照 `component_set_index()` 与线性 owner 扫描。调用计数断言本轮
   `resolve()` 只构建 2 次模板、0 次 `component_set_of` 扫描。
2. `instances_without_a_component_set_keep_resolving_without_template_rebuilds`：
   无 `componentSet` 的 1000 个实例文档（共享普通主组件）仍得到完全一致的
   override 文本，整套 resolve 只构建 1 次模板、0 次 set 扫描。
3. `fig_page_export_carries_cross_page_variant_set_dependencies`：只导出含实例的
   页面时，跨页变体所属的 component set、未使用的兄弟变体、模板子层和
   `alsoTargets` 层都进入 `.fig` 依赖页；无关注释图层不进入，依赖根去重为 1。
   该测试经过 `export_fig_page → scope_dependencies` 的新索引查询。
4. 既有 `component_set_index_matches_linear_owner_scan_for_every_node` 继续覆盖
   嵌套 section、无效 set 跳过、多 set 首 owner 胜出与每个节点的索引/扫描一致。

`BTreeMap` 的按键查找与有序遍历语义参考
[Rust 标准库文档](https://doc.rust-lang.org/std/collections/struct.BTreeMap.html)。

## 验证

环境：macOS arm64（Darwin）、rustc 1.99.1（`58cf8f9c3 2026-10-13`）、
`--locked --offline --profile desktop-dev`，基线 `origin/main edafa9229`。

```sh
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib components
cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --test suite_domains_1 components::
cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib
cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib --no-default-features
cargo check --locked --offline --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
```

结果：`--lib components` **16 passed / 0 failed / 1405 filtered out**；`suite_domains_1
components::` **25 passed / 0 failed / 94 filtered out**；`cargo check`（desktop-dev）
通过（仅 3 条既有 warning）；`--no-default-features` native check 通过；wasm32
`--no-default-features` check 通过（7 条既有 warning）；仓库契约 **0 violations**；
ratchet **15 项维持、文件行数预算通过**。`components.rs`、
`components/resolved_document_tests.rs` 通过 `rustfmt --check --edition 2024`；
`fig/export.rs` 全文件有基线已有的两处 rustfmt 差异，本次改动区段无新增差异。
补充回归：`suite_fig single_page_fig_export` **3 passed / 0 failed / 136 filtered
out**；`suite_core_1 fig_page_export_limits_canvas_scope_and_rejects_missing_dependencies`
**1 passed / 0 failed / 125 filtered out**。

新增测试的调用计数：共享 set 的 1000 实例文档 `COMPONENT_TEMPLATE_CALLS == 2`
且 `COMPONENT_SET_OF_CALLS == 0`；无 set 的 1000 实例文档
`COMPONENT_TEMPLATE_CALLS == 1` 且 `COMPONENT_SET_OF_CALLS == 0`。旧路径每个实例
在 `bound_overrides()` 中至少重建一次模板并执行一次全表 owner 扫描（set 属性
非空时 `effective_properties()` 还会再次重建模板）。

## 未覆盖

- 未运行 Electron、真实 GPU / 渲染帧测试；本轮没有端到端耗时或帧时基准，
  只以调用计数与旧 oracle 对照证明查找次数的算法变化。
- 未重新测量 `.fig` 导入导出的字节级性能；只验证跨页依赖集合与原有导出
  语义未改。
