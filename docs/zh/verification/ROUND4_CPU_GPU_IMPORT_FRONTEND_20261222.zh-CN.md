# 第四轮多层优化：CPU 精确滤波、归档/FIG 导入、WASM 导出单次校验、GPU 着色器与前端热路径 · 2026-12-22

**结论**　在不改变精确整数/浮点舍入、逐位颜色输出、归档原始字节、导入诊断、错误文本与既有资源/字节限额的前提下，基于最新 `origin/main` `5dbc98960`（第 3 轮已由 #4813 合并至 main；本轮改动提交在独立分支）：

- **CPU/颜色/基础**：`certified_filter.rs` 在精确实区间路径把中心像素与边界采样移出四通道循环，并把 `prepare_channel` 的缩放与前缀和/矩合并为单遍；`box_filter/box_line.rs` 先比较列中点再扫描整列；`render_cancellation.rs` 用线程局部 `ACTIVE` 位标志在未安装共享取消/探针时跳过 TLS 借用；`gabor.rs` 用 `field_pair` 在一次晶格遍历中同时计算两通道并复用内核缓存；`pattern_fill.rs` 增加按 `f64` 位模式匹配的有界 4 槽旋转三角函数记忆化。
- **格式/导入/内核**：`wasm.rs` 的四个 Sketch 导出入口改用 `validated_document_json`，单次解析并校验文档（不再解析两次）；`fig/canvas_assembly.rs` 的遮罩归一化避免每个父节点的子向量克隆、延迟构建注释页/节点索引、布尔节点清理前先检查是否需要处理；`fig/document.rs` 在无任何变量集合/变量/模式/消费记录时直接返回，并调整 `apply_node_modes` 的记录检查顺序；`fig/components.rs` 仅克隆组件的 `properties`/`slots`；`sketch/model.rs` 跟踪脏页，`to_sketch` 只为修改过的页解析原 JSON 并以结构化 `matches_native` 代替整棵 `Value` 构造；`design_system.rs` 用小型 `Vec` 成员检查替代 `BTreeSet`（继承链/别名环）、复用已计算的继承链、上提模式克隆，并用 `mem::take` 暂存绑定表（出错也恢复）；`components.rs` 在验证后对无实例根的情况提前返回；`workspace.rs` 的 `WorkspaceDelta::apply` 以可变借用移动 `pages`/`upsertedNodes` 并保留 `Some` 标记与键集合，供后续增量缓存判断继续使用。
- **GPU 着色器/主机**：`sample-coverage.wgsl` 用位运算替代固定常量除模、拆分 `compactSampleRow`、增加一次读取四采样的 `sampleCoverage4WithHeader`（header 5 行只取一次，header 4 矩形只取一次）；`area.wgsl`/生成的 `area.glsl`、`solid-batch.wgsl`、`sample-only-area-shader.ts` 使用四采样 helper；`prefix-int128.wgsl` 展开固定 4 字的加减、乘 `u32`、移位、比较与高位查找；`dense-paint-shader.ts` 将图集宽度提出 `word()` 并使用位运算索引；`tile_cache.rs::split_frame` 改用闭包按键，省去全帧路径的临时 `HashMap`。
- **前端**：`page-translation.ts` 用直接循环与局部辅助函数替代临时数组/`Object.keys`/多次 `includes`；`NativeSourceSurface.tsx` 合并驻留计划查询并去除临时数组最大/最小计算；`render-worker.ts` 单遍检查姿势矩阵并直接累计位移范围；`TileCompositeSurface.tsx`、`gpu/tile-compositor.ts`、`color-presenter.ts` 的 dataset 写入先比较旧值，后者缓存设置 JSON 并校验键顺序/字段值（非普通对象或含 `toJSON` 时回退原 `JSON.stringify`），`tile-compositor.ts` 缓存 `MAX_TEXTURE_SIZE`；`host-display-policy.ts` 对不可变 preload 显示对象用 `WeakMap` 缓存能力；`picking.ts` 在 `layoutWire` 保存的精确 wire 已由布局内核验证时跳过重复 `validateKernelDocument`；`model.ts::validateDocument` 避免 `Object.entries` 的二元组数组。

共享主机 macOS 15.5 arm64（Apple M4，`rustc 1.99.1`、`desktop-dev` profile、`bun`/`vitest 5.1.2`）的逐项验证见第 3 节；本轮没有新增真实 Metal/WebGPU/Electron 窗口帧时或跨平台实机测量，数值/性能结论仅限所列测试与源码契约。

## 1. 范围与约束

- 基线：提交前 fetch 最新 `origin/main` 并变基到 `5dbc98960`；与最新 main 在 `design_system.rs`（布局回执绑定过滤）与 `components.rs`（原型交互覆盖约定）等文件重叠处保留双方逻辑；main 后续重写的 `document-compact-json.mjs` 已取代本轮的 raw 模式弱表微调，本轮已丢弃该文件改动。第 3 轮内容已由 #4813 合并，本轮不重复提交第 3 轮修改。
- 精确性：CPU 采样保持原表达式与累加顺序；`render_cancellation` 的位标志仅镜像线程局部 `SHARED`/`PROBE` 是否安装；`gabor` 的内核只由 `(channel,i,j)` 决定，`field_pair` 的每通道求和顺序与独立调用相同；`pattern_fill` 以 `f64::to_bits` 为缓存键并直接返回原 `(-degrees.to_radians()).sin_cos()` 结果；着色器的位运算等价于固定 `u32` 的除模/二分/索引，四采样 helper 保持各 header 分支与采样顺序。
- 失败关闭：`wasm.rs` 保持容量检查→解析→`document.validate()` 的顺序与错误文本；`workspace.rs` 的增量缓存仍按 `delta.pages.is_some()`/`upserted_nodes.is_some()` 与键集合判断，因而不把移动后的空映射误判为旧格式；`tile-cache` 全帧分支仅在所有瓦片均脏且输入顺序一致时按键取值；`color-presenter` 的非普通对象/`toJSON` 路径始终调用原 `JSON.stringify`。
- 生成物：`frontend/design-client/src/kernel/gpu/area.glsl` 由 `design-studio/scripts/generate-rational-glsl.py` 生成，`--check` 通过。

## 2. 改动与等价性论证

### 2.1 CPU、颜色与基础库

- `design-color/src/certified_filter.rs`：精确实区间循环先缓存 `center_sample`、左右边界采样到按 `boundary.len()` 预分配的小数组，再对四个通道复用；`Interval` 表达式与乘法/相加次序不变。`prepare_channel` 的 `scaled_sample` 与原有 `checked_add`/`checked_mul` 前缀和/矩在同一遍执行，溢出仍立即返回 `Slow`（不读取半填充前缀），下一行调用会先 `clear()` 三个 scratch。
- `design-color/src/box_filter/box_line.rs`：`repeat_column` 先比较 `a[height/2]` 与 `b[height/2]` 的位模式，若不同直接拒绝；否则仍执行原全列逐位比较再 `copy_within`。补充测试覆盖非中点偏移 `3` 与 `0/4/8`。
- `design-foundation/src/render_cancellation.rs`：`ACTIVE` 位 0/1 分别表示 `SHARED`/`PROBE` 已安装；`checkpoint` 在 `ACTIVE == 0` 时直接返回 `Ok`，否则按原位执行原子加载/探针调用；guard 的 drop 与 `with_probe` 的 restore 根据被恢复槽是否存在精确维护位标志。新增嵌套 guard/probe 测试，验证 `is_cancellable`、内外层取消作用域。
- `design-noise/src/gabor.rs`：抽出 `cached_kernel` 与 `add_kernel`，缓存键/哈希公式、`sin_cos`/`ln`/`sqrt`/余弦窗口与求和顺序保持不变；新增 `field_pair` 在 `displacement` 中一次遍历同时计算通道 0/1。新增测试对多个点的 `field_pair` 与分别调用 `field(point,0/1)` 以及 `displacement` 的结果逐 bit 比较。
- `design-geometry/src/pattern_fill.rs`：`rotation_trig` 使用 4 槽线程局部轮转缓存，键为 `degrees.to_bits()`，未命中时执行原 `(-degrees.to_radians()).sin_cos()`；测试覆盖普通角度、NaN 位模式、无穷与逐出后结果与直接计算逐 bit 相同。

### 2.2 导入/格式/WASM/内核

- `design-kernel/src/wasm.rs`：新增内部 `validated_document_json`（容量检查→`serde_json::from_str`→`document.validate()`），四个 Sketch 导出入口复用它，去掉原 `validate_document_json` 之后再解析一次文档的重复工作；返回的 `Document` 与原第二次反序列化得到的值相同。
- `design-kernel/src/fig/canvas_assembly.rs`：`normalize_mask_runs` 先借用 `children` 计算遮罩标记，只有在实际分割/包装遮罩时才 `mem::take` 子向量；未改变的分支不克隆。`import_fig_annotations` 只在遇到至少一条非空注释记录时构建页/节点归属索引，并保留原 `BTreeMap` 插入先到优先与页面遍历顺序。`document_from_canvas_generated` 在 `boolean_operation` 为 `None` 时跳过从 `BTreeMap` 删除再插回的无效工作。
- `design-kernel/src/fig/document.rs`：`import_variables` 新增只读预检：若无 `VARIABLE_SET`/`VARIABLE` 类型记录且 `variableModeBySetMap`、`variableConsumptionMap` 均无条目，直接返回；该条件对应原逻辑中无集合、无变量、无 `has_consumption` 的提前返回路径，不丢失诊断。`apply_node_modes` 先检查记录是否有非空条目，再检查节点/页存在，避免为无模式记录做查找。
- `design-kernel/src/fig/components.rs`：组件导入处从整份 `Component` 克隆改为只克隆 `properties` 与 `slots` 两个后续使用的字段。
- `design-formats/src/sketch/model.rs`：`Document` 记录 `dirty_pages`，`layer_mut` 定位到页后登记页路径；`to_sketch` 对未登记页直接沿用原归档字节，不再解析/比较其 JSON。对脏页仍解析原始 JSON，并用逐字段、逐子层的 `matches_native`（键数、字段值、`layers` 长度与递归结果）判断是否真的不同，只有不同才走原 `to_native_json`（保留未改字段的原始数值片段）生成覆盖。
- `design-kernel/src/design_system.rs`：继承链与变量别名环检测在最大长度 16/64 的小集合上用 `Vec::contains` 代替 `BTreeSet`；`value_ref_in_with_collection` 复用已经算出的 `ctx_col` 继承链；`validate`/`validate_node` 按变量/集合维度上提 `active_modes` 克隆并覆盖当前键（不会把一个集合的模式泄漏到另一个集合）；`resolve_node_with_cache` 在解析节点绑定时 `mem::take` 绑定表，在闭包结束或错误返回时原样恢复，避免克隆绑定表。
- `design-kernel/src/components.rs`：`resolve_roots_budgeted` 完成原有继承模式/字节预算验证后，若待展开实例根列表为空则直接返回（如有 owned source 仍发布回 `doc`），跳过后续构造全节点借用结果表与删除/替换集合的无效工作。
- `design-desktop-backend/src/workspace.rs`：`WorkspaceDelta::apply(&mut self, ...)` 把 `pages` 与 `upserted_nodes` 的值移入目标文档而不是克隆；`pages`/`upserted_nodes` 的 `Option::is_some()` 与 `upserted_nodes.keys()` 保持给后续 `incremental::Cache::handles`/`cold` 使用，后者只检查存在性、键集合或读取已写入的文档。

### 2.3 GPU 着色器与瓦片缓存

- `sample-coverage.wgsl`：`spanWord`/`inPackedSpan`/二分与索引用无符号移位/掩码替代 `/4`、`%4`、`/2`；`compactSampleRow` 复用行采样逻辑，负行/压缩 span 的判定与二分顺序不变；`sampleCoverage4WithHeader` 对 header 5 一次读取该像素行向量并返回四个 `compactSampleRow`，对 header 4 一次读取 x/y 范围并对四个偏移执行相同 `sampleInside` 短路与比较，其余 header 按原顺序调用 `sampleCoverageWithHeader(pixel, 0..3, header)`。
- `area.wgsl` 与生成 `area.glsl`：`areaCoverage` 的 header 3/4/5 分支改用四采样 helper，保持 `sum` 从 0 按 0..3 顺序累加再乘 0.25；`solid-batch.wgsl` 的四平面入口、`sample-only-area-shader.ts` 的四阶段入口同样复用 helper，移除不再需要的 `solidAreaCoveredWithHeader`。
- `frontend/design-client/src/kernel/gpu/prefix-int128.wgsl`：展开固定 4 字的 `prefix_add`/`prefix_sub`/`prefix_mul_u32`/`prefix_mul`/`prefix_shl`/`prefix_compare`/`prefix_high`；逐字进位/借位条件与原循环逐字一致，`prefix_shl` 的 0/1/2/3 字与 0/非 0 位分支覆盖原 `shift==0`、`shift>=128`、`words/bits` 所有情况。
- `frontend/design-client/src/kernel/gpu/dense-paint-shader.ts`：两个 fragment 入口在开头设置 `atlasColumns=textureDimensions(atlas).x`，`word(i)` 用一次除法和减法计算行列（等价于 `i%w,i/w`）；其余 `%64`、`/64`、`/4`、`%4` 改为位运算。
- `design-gpu/src/tile_cache.rs`：`split_frame` 接受 `key_for(index, tile)` 闭包；全帧路径使用 `dirty[index].1`（`dirty` 由按原 `tiles` 顺序过滤得到，全帧条件 `dirty.len()==tiles.len()` 保证一一对应），另一路径保持全 `[0u8;32]` 键；删除临时 `HashMap` 的同时保持输出条目键值不变。

### 2.4 前端

- `page-translation.ts`：增加 `transformPatchOnly` 与 `validTranslationTransform` 直接循环；补丁/选择校验用自有可枚举键循环与 `Set` 成员检查；大数组 `slots` 在长度 >8 时使用 `Set`；这些路径的提前返回、有限性检查顺序与非平移矩阵拒绝条件保持一致。
- `NativeSourceSurface.tsx`：`residentPlan` 在一次 `plan()` 后直接收集，复用于 `done`、`planIsNative`、材质区域认证与精确覆盖选择；`newlyVisible` 与可见瓦片最大缩放改为单遍循环（空集合仍从 0 开始）；ACK 展示逻辑保持原先的瓦片过滤与相交判定。
- `render-worker.ts`：姿势校验直接遍历六个矩阵元素（不再构造 `Array.from`/`slice` 临时数组），平移/仿射判定与位移 min/max 合并为单遍循环；无效姿势/位移仍走原 `rebasePose` 分支。
- `TileCompositeSurface.tsx` 与 `gpu/tile-compositor.ts`：仅当 `dataset` 值变化时写入，避免重复 DOM 属性写入；保留 `interactionActive` 在 `moved` 为空时再次调用 `items(view)` 的原追踪行为；合成器在构造时缓存 `MAX_TEXTURE_SIZE` 并保持超限错误不变。
- `color-presenter.ts`：dataset 先比较后写；`settingsJsonFor` 仅对普通对象且不含 `toJSON` 的识别字段缓存 JSON，要求键顺序、键数与字段值均未变才复用，否则调用原 `JSON.stringify`。
- `host-display-policy.ts`：对非空对象形式的 `window.coreDesktop.renderPolicy.display` 以 `WeakMap` 缓存 `hostDisplayCapability` 结果，非对象/空值仍直接调用原函数。
- `picking.ts`：`prepareAdmittedDocument` 当 `layoutWire.get(prepared)` 命中时，该 wire 正是 `layout::changes` 已执行容量检查、解析与两次 `doc.validate()` 后返回空补丁的输入，因此跳过重复 `validateKernelDocument`，非命中路径仍调用；同步更新 `model-mask-admission.test.mjs` 的源码契约断言。
- `model.ts`：`validateDocument` 用 `nodeIds`/`nodes` 数组替代 `Object.entries`/`map` 产生的二元组数组，保留 `scope` 顺序/过滤、重复 id 与 `featureDoc` 的 `Object.fromEntries` 语义。

## 3. 验证（实际运行）

环境：macOS 15.5 arm64（Apple M4），`rustc 1.99.1`、`cargo 1.99.1`、`bun`/`vitest 5.1.2`、`desktop-dev` profile，仓库共享 `design-studio/target`；命令均在仓库根或对应 workspace 执行。

| 检查 | 结果 |
|---|---|
| `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib` | **通过**：83 passed |
| `cargo test ... -p futureox-design-noise --lib gabor` | **通过**：8 passed（3 filtered；含新增 `field_pair`/`displacement` 逐 bit 测试） |
| `cargo test ... -p futureox-design-geometry --lib` | **通过**：120 passed（含 `pattern_fill` 旋转缓存逐 bit/逐出测试） |
| `cargo test ... -p futureox-design-foundation --lib render_cancellation` | **通过**：3 passed（含嵌套取消作用域测试） |
| `cargo test ... -p futureox-design-formats --lib` | **通过**：39 passed |
| `cargo test ... -p futureox-design-gpu --lib tile_cache` | **通过**：28 passed（66 filtered） |
| `cargo test ... -p futureox-design-kernel --lib design_system` | **通过**：20 passed（1461 filtered；含 main 新增的模式作用域测试） |
| `cargo test ... -p futureox-design-kernel --lib component_updates` | **通过**：29 passed（1452 filtered；含字节测量计数约束） |
| `cargo test ... -p futureox-design-kernel --lib components::` | **14 passed / 1 既有相关路径失败**：`components::resolved_document_tests::thousand_instance_shared_component_set_matches_linear_oracle` 期望 `COMPONENT_TEMPLATE_CALLS == 2`，实际 `4`；计数值在 `resolve_roots_budgeted` 的无根提前返回之前已由 `source.to_mut()` 后重新 `validated_templates` 产生；本轮在 `components.rs` 只新增根列表为空时的提前返回，未改动该计数路径（该测试其余前置断言均通过） |
| `cargo test ... -p futureox-design-desktop-backend --test workspace` | **通过**：21 passed / 1 ignored |
| `cargo test ... -p futureox-design-kernel --test suite_sketch_1` | **206 passed / 3 既有无关失败 / 23 ignored**：`sketch_gradient_borders::p3_vector_border_retains_curves_and_independent_alpha` 期望叠放渐变描边导出失败但当前未改动导出路径返回成功；`sketch_image_adjust_3646::real_fig_*` 两项因 `testing/fixtures/.../01有料素材 (Copy) (1).fig` 仍是 131 字节 Git LFS pointer 而在 `import_fig(REAL_FIG).unwrap()` 失败 |
| `cargo test ... -p futureox-design-kernel --test suite_sketch_2` | **通过**：207 passed / 2 ignored（含 main 新增 `sketch_blank_layout_receipts_4801` 模块） |
| `cargo test ... -p futureox-design-gpu --test suite_gpu_shaders` | **通过**：15 passed / 17 ignored（既有 ignored 为真实 GPU 测试） |
| `cargo test ... -p futureox-design-kernel --test fig_interop_contract --test sketch_import_admission` | **通过**：57 passed + 20 passed |
| `cargo check ... -p futureox-design-kernel --lib --target wasm32-unknown-unknown` | **通过**（exit 0；保留既有 dead-code 警告） |
| `bun run --cwd frontend/design-client typecheck` | **通过**（`tsc --noEmit` 无错误） |
| `bun run --cwd frontend/design-client test -- <定向 19 文件>` | **通过**：19 files / 391 tests（`color-presenter`、`page-translation`、`NativeSourceSurface`、`interaction-renderer`、`host-display-policy`、`document-admission`/`document-json-admission`、`prepared-document`、`document-compact-json`、前缀扫描/除法/乘法/纹理前缀、着色器隔离/优化、`dense-phase-pair`、`sample-only-area-programs`、`pipeline-prepare-parallel`） |
| `bun run --cwd frontend/design-client test:render-contracts` | **通过**：131 passed |
| `node --import ./frontend/design-client/scripts/node-ts-local-resolver.mjs --test frontend/design-client/src/model-feature-admission.test.mjs frontend/design-client/src/model-mask-admission.test.mjs` | **通过**：33 passed（含更新后的 `picking.ts` 源码契约） |
| `python3 design-studio/scripts/generate-rational-glsl.py --check` | **通过**：WGSL/GLSL 同源 |
| `node scripts/check-repo-contracts.mjs` | **通过**：0 violations |
| `node scripts/check-ratchets.mjs` | **既有基线未新增**：21 项失败均为既有基线漂移（`compositor.rs`、`gpu.rs`、前端既有计数等）；本轮改动文件中仅 `fig/components.rs` 超过其旧基线 3980（main 已为 4060，本轮降至 4058，净 −2 行），其余改动文件均在限制/基线内 |
| `rustfmt --edition 2024 --config skip_children=true --check <本轮改动 Rust 文件>`、`git diff --check` | **通过**（`fig/components.rs` 仅保留文件既有格式差异，本轮 hunk 已格式化；其余改动 Rust 文件检查无输出） |

边界说明：

- 以上 Rust/前端测试均为离线单元/契约/源文本与 Naga 编译级验证；未执行真实 Metal/WebGPU/Vulkan/DX12 硬件帧、Electron 实窗、Windows/Linux/Android/iOS 或 x86_64 实机，也没有用本轮测试结果外推端到端帧时或吞吐提升。
- WASM 仅验证了 `cargo check --target wasm32-unknown-unknown`（通过），本轮未重新生成 wasm-bindgen Node 产物做运行时对拍；Sketch 归档/FIG 测试使用仓库内合成夹具，未运行 Git LFS 真实素材夹具。
