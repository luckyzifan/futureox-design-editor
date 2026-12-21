# 连续缩放焦点清晰度与万级节点 `.fig` 冷开/校验优化验证报告（#1507）

- **日期**：2026-12-20
- **分支**：`perf/zoom-clarity-fig-cold-open-1220`（基于最新 `origin/main` `5364c049a`）
- **关联 Issue**：Refs #1507

## 1. 优化内容（零冲突隔离改动）

### A. Rust `.fig` 冷开、场景校验与矢量轮廓热路径
1. `design-studio/crates/design-kernel/src/fig/components.rs`：
   - 消除 `import()` / `import_component_set_properties()` 中按 `SYMBOL`、按 `componentPropDefs`、按 `COMPONENT_SET` 变体反复全表扫描 `doc.nodes` 重建 `parent_of` 的 $O((S + P + V) \cdot N \log N)$ 热路径，改为入口单次构建 `HashMap<String, String>` 全程复用。
   - 缓存每个 `SYMBOL` 的 `descendants`（并将查重集合从 `BTreeSet<String>` 改为 `HashSet<&str>`），避免在 `import`、`import_component_set_properties` 与 `OverrideTargets::build` 间重复遍历 3 次。
   - 按 `defID` 预索引每个 `SYMBOL`/变体的 `componentPropRefs`，并在无 `overriddenSymbolID`/`symbolID`/`componentPropAssignments` 时跳过实例覆盖的 8 轮交换预扫描；合并 `variables_from` 为单次遍历；`OverrideTargets` 内部改用 `HashMap` 并缓存 `own_keys`。
2. `design-studio/crates/design-kernel/src/fig/singular.rs`：
   - 无奇异变换容器（绝大多数 `.fig` 稿件）走零分配快路径，跳过无条件为全部 1–2 万节点克隆构建两张 `BTreeMap`。
3. `design-studio/crates/design-kernel/src/fig_geometry.rs`：
   - 栈缓冲安全整数格式化器生成 `v{i}`/`e{i}` 标识；`decode_network_geometry` 改用整型端点索引验证区域环路，并仅在 `oversized || explicit_fill || stroke_only` 时才构造显式 `fill` 路径；`single_open_chain_endpoints` 改用每顶点 2 槽邻接表将复杂度从 $O(E^2)$ 降至 $O(V + E)$。
4. `design-studio/crates/design-kernel/src/fig/rich_text_and_grids.rs` & `fig/paints_and_typography.rs`：
   - `styled_text_runs` 对 `styleOverrideTable` 预建哈希索引并消除每段颜色 JSON 对象深克隆；`apply_line_lists` 改用增量 UTF-16 偏移（$O(N)$ 替代 $O(P^2)$）；`style_weight` / `style_italic` 对常见样式名走零堆分配快路径。
5. `design-studio/crates/design-kernel/src/scene.rs`：
   - `validate_schema_gates_head()` 将 `schema_version < 42` 时多达 16 次独立的全节点表扫描融合为单次遍历，完整保留每一条错误文本与优先级顺序。
   - `validate_nodes()` 在单次调用内按 `&str` 对重复内联图片 URI 去重，避免重复 Base64 解码与图片头解析；`validate_local_property_edit()` / `validate_appended_leaf_edit()` 在 `raster_assets` 与 `color_management` 指针级未变化时跳过整表光栅资源重复解码；`validate_edit_scope()` 预分配 `seen` 哈希集合。
   - `Network::paths_and_faces()` 为稠密 `e0..eN` 网络增加整型索引快速路径，避免面键构造阶段分配与排序字符串切片。

### B. 客户端连续滚轮缩放焦点清晰度与每帧开销
1. `frontend/design-client/src/kernel/zoom-underlay.ts`：
   - 修复 `focusTilesDuringZoom` 在生产调用参数 `maxTiles: 2, side: 256`（`ProgressiveSurface.tsx`）下仅取单偏移 `[0]` 导致光标落在 512px 瓦片内部 256px 接缝附近时仅精修单侧、浪费 50% 焦点批次的问题，改为 `maxTiles >= 2` 评估 `[-side/2, side/2]` 并按距光标平方距离排序选取最近 `maxTiles` 块。
   - 消除 `zoomUnderlayImproves` 与 `zoomInPartialTiles` 中的每帧数组拷贝、临时 `[key, tile]` 映射数组及重复 `tileVisibleWorld` 计算，并对已处于最细密度的瓦片以 $O(1)$ 跳过遮挡扫描。
2. `frontend/design-client/src/kernel/source-viewport-plan.ts`：
   - 消除 `sourceTileBringsDetail`、`improvesSourceZoom`、`coveredSourceDetail`、`retainedZoomOut` 中的无谓数组展开拷贝，并在 `SourceViewportPlanner.plan()` 缓存命中路径实现零数组分配比对。

## 2. 同机实测对比（Apple M2 Pro · `desktop-dev` 优化构建）

所有 `.fig` 样本导入后的完整 `Document` 序列化 JSON **SHA-256 逐字节完全一致（0 byte diff）**：

| 样本 / 指标 | 优化前 | 优化后 | 变化 | 序列化 Document SHA-256（前/后一致） |
| --- | ---: | ---: | ---: | --- |
| `01有料素材.fig`（9,063 节点，`import_fig_native` 中位） | `419.45 ms` | **`347.56 ms`** | **`-17.1%`** | `a7328cd6...9ed2fbb1` |
| `01有料素材.fig`（`Document::validate`） | `13.02 ms` | **`10.92 ms`** | **`-16.1%`** | — |
| `01有料素材.fig`（1,843 网络 `Network::paths`） | `5.21 ms` | **`4.11 ms`** | **`-21.1%`** | — |
| `01有料素材 (Copy).fig`（19,402 节点，`import_fig_native` 中位） | `952.41 ms` | **`806.85 ms`** | **`-15.3%`** | `b2266513...3bb0b729` |
| `01有料素材 (Copy).fig`（`Document::validate`） | `33.05 ms` | **`23.48 ms`** | **`-29.0%`** | — |
| `01有料素材 (Copy).fig`（3,056 网络 `Network::paths`） | `9.58 ms` | **`6.57 ms`** | **`-31.4%`** | — |
| `01有料素材 (Copy) (1).fig`（19,412 节点，`import_fig_native` 中位） | `1,006.07 ms` | **`841.11 ms`** | **`-16.4%`** | `be29c042...b34e82c04` |
| `01有料素材 (Copy) (1).fig`（`Document::validate`） | `35.83 ms` | **`24.30 ms`** | **`-32.2%`** | — |
| `01有料素材 (Copy) (1).fig`（3,056 网络 `Network::paths`） | `8.16 ms` | **`6.53 ms`** | **`-20.0%`** | — |
| 合成 10,020 节点组件系统（20 组件集 × 10 变体，600 实例） | `443.25 ms` | **`150.14 ms`** | **`-66.1%` (2.95×)** | `2f90645c...adf7f64a` |

## 3. 回归与契约检查范围（诚实验收边界）

- 已运行并通过：
  - `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_fig`
  - `cargo test --locked --profile desktop-dev -p futureox-design-kernel --lib perf_parity_tests` & `fused_schema_gate_tests`
  - `cargo check --locked -p futureox-design-kernel --lib --no-default-features`（native 与 `wasm32-unknown-unknown` 双目标）
  - `bun run --cwd frontend/design-client test --maxWorkers=2`（连续缩放与视口规划 8 组 164 项单测，含新增 `maxTiles=2` 接缝双块精修单测）
  - `bun run --cwd frontend/design-client test:render-contracts`
  - `node scripts/check-repo-contracts.mjs` & `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`
- **未在此 PR 中宣称的边界**：本轮未在真实 Electron `--release` GPU 窗口中重跑 CDP `Page.screencastFrame` ABBA 帧率对比或 `Products` 端到端松手收敛实测，亦未修改由在途 PR 占用的 `ProgressiveSurface.tsx` / `NativeSourceSurface.tsx` / `fig/canvas_assembly.rs` / `fig.rs`；按 `AGENTS.md` 第 6 条保留 `#1507` 开放等待合入主线后的真实 GPU 整窗验收。
