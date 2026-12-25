# 2026-12-23 第八轮：分页编辑 O(1) 拓扑继承、Canvas 重复计算、插件/桌面/MCP 与 Rust 热路径

**结论**　基于最新 `origin/main` `50df0c585` 的隔离分支 `perf/r8-deep-1223`。本轮由 5 个只读审计 agent 分别检查 Canvas/前端、插件、Rust/GPU/原生、代码瘦身/构建库、MCP/桌面/导入导出，避开所有 open PR 认领的文件与既有验证文档已覆盖项，只纳入低风险、可差分/逐字节验证的改动：

- 前端分页文档单节点编辑不再触发表节点整表物化（`plainRows`）或整文档拓扑/校验扫描；`PoseTopology` 在不可变 transition witness 上 O(1) 继承，`validateDocument`/`validateStructure`/`pageEditScope`/`shareDocument` 改为分页投影读写；`Editor.update` 合成夹具配对基准 5 000/22 000 节点从 base 1.37–7.76 ms（最小值）降到 0.13–0.19 ms，且无整表复制/物化。
- Canvas/几何：`pixelSourceContract` 去 Set/对象投影分配并保留边缘语义回退；Alt 测量公共框求交从 O(S²·depth) 降为线性；`pointInContours`/`segmentDistance` 去逐段对象分配；WASM 描边轮廓/文本垂直测量在不可变节点上缓存并在几何/字体重置时失效。
- 插件/桌面/MCP：SHA-1 直接按块读取避免整块 padding 复制；插件 drop 去临时 Set/TextEncoder 缓冲；插件/桌面多处共享 Base64 校验与零拷贝编解码；桌面文档 codec 每个 fragment 单次 UTF-8 编码；native plugin host 只 stringify 一次；Sketch 会话/预览去 `TextEncoder` 临时数组；MCP artifact blob 响应不再对整段 base64 二次 JSON 序列化。
- Rust：大型文档提交借用节点 ID 并将未加载源节点冲突扫描从 O(M×K) 降为排序二分；插件存储响应移动 JSON 字段而非再克隆；GPU 输出路径复用零拷贝 `Pixel<->f32` 转换；`patch_damage_impl` 对同一文档跳过深度设计系统比较并仅在补丁声明字段时比较文档级字段。

不改渲染/导出字节、浮点/整数舍入、JSON 字段顺序、Base64 规范填充规则、失败关闭、纯本地离线桌面边界或诊断契约；未新增依赖；Bun 仍为最新 `1.5.0`。

## 1. 改动清单

### 1.1 分页文档编辑与校验（前端核心）

| 文件 | 改动与等价性 |
| --- | --- |
| `frontend/design-client/src/immutable-document.ts` | 新增 `lookupDocumentNode`（已知键分页读取，缺失键保持旧继承属性语义）、`documentNodeValues`（按表页顺序展开而不触发 `plainRows`）、`hasDocumentNodeTable`（不触发 `.nodes` getter 的对象表判断）。 |
| `frontend/design-client/src/kernel/translation-preview.ts`、`mask-crop.ts` | `PoseTopology` 对不可变文档用 `documentTransition` + 缓存拓扑继承同一页面/父链/`hasSketchMasks`/`hasRepeats`/`permitsPose`，仅新快照 `#source` 绑定新文档；无证明时回退全量构建。构建也改用 `projectedNode`/`documentNodeValues`/`needsMaskIntervalsInDocument`，不物化分页节点表；`mask-crop` 抽出共享 predicate 循环供普通与分页访问复用。 |
| `frontend/design-client/src/document-patch.ts` | `transitionFlags` 将 `visible`/`sketchFade` 纳入 references（影响蒙版激活与 `hasSketchMasks` 的字段），避免旧拓扑误复用；transition witness 直接前驱缓存 `Set`、多跳路径仍完整并集；`shareDocument` 在共享 roster 的分页文档上对根字段变化/等值记录还原保持分页表（通过 `publishImmutableRows`，不展开整表）；`documentPatch`/`peekChangedNodes` 单次投影读取、根字段双循环去临时 Set/数组；`applyDocumentPatch` 单次 `Object.keys` 索引循环、`nodeFromKernel` 常量键组。 |
| `frontend/design-client/src/model.ts`、`schema-features.ts`、`page-edit-scope.ts`、`local-edit-proof.ts`、`scene-dependencies.ts`、`engine.ts` | `validateDocument`（含 scope 路径）用 `lookupDocumentNode`/`projectedIds`/`documentNodeValues` 与 `projectionRoot` 构造 featureDoc，去重复全表读取；`validateStructure`/`validateMovedStructure`/`validateAnimatedLayoutSpacing`/`validatePrototypeFlows`、schema 默认节点列表、`documentForSchema`（不再展开 paged root 触发 `nodes` getter）、`proveLocalEdit`/`scopeFrom`/`scene-dependencies`/engine `change` 路径改用投影读取；`validatePrototypeFlows` 的 UTF-8 长度改用 `utf8ByteLength`（保留 2000/128 字节与字段/错误顺序）。 |
| `frontend/design-client/src/paged-node-reads.test.ts`、`kernel/translation-preview.test.ts` | 新增分页读取/校验/共享文档不物化、拓扑继承、蒙版可见性/自动圆角变更失效与多跳 witness 并集回归测试。 |

**配对微基准**（Apple Silicon，共享主机，Bun 1.5.0，合成 5 000 / 22 000 矩形文档，`Editor.update` 单节点改名，预热 3 次后 21 次取样，分别对 `origin/main` 隔离 worktree 与分支运行；仅用于同轮方向对比，不是 Electron 帧时）：

| 节点数 | base 最小 / 中位 (ms) | 本分支 最小 / 中位 (ms) |
| ---: | ---: | ---: |
| 5 000 | 1.37–1.39 / 1.65–1.99 | 0.13–0.16 / 0.28–0.32 |
| 22 000 | 7.18–7.76 / 15.7–23.8 | 0.13–0.19 / 0.27–0.58 |

改动前 V8 CPU profile 的 update 样本主要由 `PoseTopology`/`needsMaskIntervals` 与 `validateDocument` 触发的 `plainRows` 占据；改动后两者不再出现在 update 顶层样本。

### 1.2 Canvas / 几何 / 前端其他

| 文件 | 改动与等价性 |
| --- | --- |
| `frontend/design-client/src/kernel/gpu/page-background.ts` | `PLACEMENT_KEYS` 提升为模块常量；`pixelSourceContract` 直接按排序键拼接与旧 `fromEntries+JSON.stringify` 相同 JSON；遇到整数键、`toJSON`、BigInt/函数/带 `toJSON` 顶层值时回退旧实现，保持属性枚举/键参数/跳过 undefined 的精确语义；新增旧/新差分用例（含 `__proto__`、继承 checkerboard、负零/NaN/嵌套 toJSON）。 |
| `frontend/design-client/src/canvas-measurements.ts` | `findCommonMeasurementFrame` 建一次最近祖先链，再对各选择祖先链做 Set 求交，保留最近 frame/section 顺序；改走投影节点读取避免分页文档物化；新增多选/重复/缺失/非 frame 祖先测试。 |
| `frontend/design-client/src/geometry.ts`、`selection-size-label.ts` | `pointInContours` 内联叉积、`segmentDistance` 标量投影/`Math.hypot` 保留原操作顺序与数值；`preciseHit` 仅生成一次 `primitivePoints`；新增确定性随机差分测试；`selectionSizePillTextBounds` 先检查文本节点再访问惰性 ancestor 数组。 |
| `frontend/design-client/src/kernel/picking.ts` | `kernelStrokeContours` 对不可变节点缓存 WASM 输出 JSON（每次返回重新解析，避免共享可变数组）并在 `invalidateGeometry` 删除；`kernelTextVerticalMeasurement` 缓存成功/空结果，校验 `geometryEpoch`、字体身份、引擎实例并同样失效；`invalidateGeometry` 同步清理。 |
| `frontend/design-client/src/figma-templates.ts`、`variable-editing.ts`、`import-fig.ts`、`document-compact-json.ts` | 文本字节长度改用共享 `utf8ByteLength`；删除无调用的 `patternRepresentativeFill` 与 compact hydrate 中无操作 `nodeMetadata` 回写循环。 |

### 1.3 插件、桌面宿主与 MCP

| 文件 | 改动与等价性 |
| --- | --- |
| `frontend/design-client/src/plugins/rich-host/images.ts` | `imageContentId` 直接按 64 字节块读取原视图，仅构造最多 128 字节尾部 padding 块，不复制整个输入；与 Node SHA-1 对拍 0/1/54–65/119–129/1023–4097 长度和 subarray 偏移。`bytesFromDataUrl` 复用 `base64ToBytes`。 |
| `frontend/design-client/src/plugins/rich-host/runtime.ts` | UI drop 允许类型 Set 提升到模块常量；文本项用 `utf8ByteLength` 计数，不再构造 `TextEncoder` 和整段 `Uint8Array`。 |
| `frontend/design-client/src/plugins/rich-host/{session,figma-paints}.ts`、`plugins/PluginPanel.tsx` | Base64 编解码统一用共享 `base64ToBytes`/`bytesToBase64`（原生优先、回退保持原异常/规范输出）；保留既有限额与错误文案。 |
| `frontend/design-desktop/src/canonical-base64.mjs`、`plugin-ui.mjs`、`design-ai.mjs`、`vision-bg-remove.mjs` | 新增无大 scratch 副作用的规范 Base64 长度校验模块；plugin drop、AI/本地视觉输入改用校验长度而不解码再重编码；`plugin-ui-drop` 允许类型 Set 提升并特判空串为 0 字节，保持所有非规范填充拒绝语义；与 `document-transport` oracle 300 轮随机对拍及边界表。 |
| `frontend/design-desktop/src/native-plugin-host.mjs` | host-response 只 stringify 一次并直接按既有 `settled || !stdin.writable` 条件写入，字节上限检查复用同字符串。 |
| `frontend/design-desktop/src/resident-document-codec.mjs`、`preparation-worker.mjs`、`document-codec-worker.mjs` | `makeFragment` 一次 UTF-8 编码后按 `pairBytes - keyBytes - 1` 检查节点值预算，去掉先 `Buffer.byteLength` 再编码的双扫描；`serializeDocumentJson(..., assertDocumentSerialization)` 已做精确字节门控，删除后续重复整串 `Buffer.byteLength`。 |
| `frontend/design-desktop/src/sketch-session-contract.mjs`、`sketch-session.mjs`、`sketch-preview-contract.mjs` | ID/path/预览 JSON 字节检查改用 `Buffer.byteLength(..., 'utf8')`，保留原 UTF-16 守卫/错误顺序；preview 的 f64 `remainder` 复用模块级 8 字节 DataView，避免每个 span 分配。 |
| `frontend/design-mcp/src/artifacts.mjs` | blob 候选的 `storageBytes = blob.length`（Base64 ASCII），响应字节 = 空 blob 壳 JSON 字节 + `blob.length`，不再对多 MB base64 做两次 `JSON.stringify`；设计文件字节数用 Base64 长度算式校验；text 候选仍走原完整 JSON 字节路径并保留转义/限额。 |
| `frontend/design-mcp/src/figma-facade.mjs`、`figma-desktop-tools.mjs` | `get_variable_defs` 子树 ID 去重改 Set，`sites.filter` 只算一次；mutation 重放只 `structuredClone` 一次响应再浅拷 result 加 `replayed`。 |

### 1.4 Rust / GPU

| 文件 | 改动与等价性 |
| --- | --- |
| `design-studio/crates/design-desktop-backend/src/large_document/projection.rs`、`scene.rs` | dependency scope 与 variant page ownership 遍历改用 `Vec<&str>`/`HashSet<&str>` 借用 ID，去掉逐节点 String 克隆；未加载源节点冲突检查改为将 uppercase 新 ID 排序一次 + ASCII 大小写折叠二分查找，保持 ASCII-only 折叠、重复/歧义拒绝与错误顺序。 |
| `design-studio/crates/design-desktop-backend/src/plugin_storage.rs` | Get 响应将 `Entry` 的 `json`/`parts` 字符串移动到 `Value`，不再 `json!(entry)` 克隆；Keys 响应移动字符串数组。 |
| `design-studio/crates/design-gpu/src/bin_entry.rs`、`compositor.rs` | 用既有 `pixels_into_f32_vec` 移动 `Vec<Pixel>`（布局等价）及 `pixels_as_f32` 借用替代 `flat_map(|p| p.0).collect()`；位模式和 lane 顺序不变。 |
| `design-studio/crates/design-kernel/src/dirty_region.rs` | `patch_damage_impl` 对同一文档指针跳过文档级深度比较；仅当补丁 `fields` 声明 `colorManagement`/`designSystem`/`animations` 时比较对应字段，保留后续结构性字段拒绝与 `resolved_material_damage` 语义。 |

## 2. 验证结果（实际运行）

环境：macOS 15.5 arm64（Apple M4），`origin/main` `50df0c585`，`--profile desktop-dev --locked --offline`，共享主机有并发编译负载；除非注明，未做绝对时间承诺。

- `cd frontend/design-client && bun x tsc --noEmit`：**通过**（0 错误）。
- 前端定向 Vitest（`--maxWorkers=2`）：
  - 分页/拓扑/文档补丁组：`paged-node-reads`、`translation-preview`、`pose-document`、`issue-5275-large-doc-rotation`、`document-patch`、`document-patch-equality`、`document-patch-record-producer`、`paged-projection`、`local-edit-proof`、`authored-snapshot`、`schema-feature-scan`、`immutable-document`：**全部通过**（165+ 项；后续重跑 4/4、7 files 等均通过）。
  - Canvas/几何/页面背景组：`kernel/gpu/page-background`、`page-translation-commit`、`geometry-allocation-parity`、`vector-eraser`、`core`、`flatten-selection`：**6 files / 88 tests passed**；`canvas-measurements.test.ts` 新增公共框测试单独通过；该文件在 `origin/main` 隔离 worktree 上同样有 2 项既有失败（见下），非本轮引入。
  - 插件/变量/引擎组：`plugins/rich-host/images-content-id`、`plugins/local-png-drop`、`plugins/rich-host/plugin-host`、`plugins/rich-host/sketch-text-fragments`、`plugins/plugin-panel`、`variable-editing`、`import-fig-issues-4404-4405`、`figma-templates`、`document-derived`、`mask-crop`、`tile-damage-reuse-equality`、`translation-preview-kernel`、`geometry-scene`、`geometry-lifecycle`、`document-json-admission`、`prepared-document`、`document-admission` 等：**全部通过**（分组 423 passed / 3 skipped、147 passed / 3 skipped、133 passed、17 passed、21 passed、18 passed 等；合计无新增失败）。
- `bun run --cwd frontend/design-client test:render-contracts`：**132 passed, 0 failed**。
- `cd frontend/design-desktop && node --test test/canonical-base64.test.mjs test/native-plugin-host.test.mjs test/resident-document-codec.test.mjs test/preparation.test.mjs test/design-ai.test.mjs test/vision-bg-remove.test.mjs test/sketch-session.test.mjs test/sketch-preview-contract.test.mjs test/plugin-host.test.mjs`：**69 passed, 0 failed**。
- `bun run --cwd frontend/design-desktop build:host`：**通过**（Node VM 检查 207 个 host 模块）。
- `cd frontend/design-mcp && bun run test`：**264 passed, 0 failed, 7 skipped**（前后两次运行一致）。
- `node scripts/check-repo-contracts.mjs`：**通过，0 violations**。
- `node scripts/check-ratchets.mjs`：**通过**（15 ratchets held or fell；所有文件行数在预算内，`dirty_region.rs`/`scene.rs`/`compositor.rs` 均小于等于基线）。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`：**45 passed, 0 failed**。
- Linux/macOS/WASM 之外的原生 Rust：
  - `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend -p futureox-design-gpu --lib`：**通过**（32.72s，包含 kernel/compositor/backend 改动）。
  - `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend --lib plugin_storage::tests`：**4 passed, 0 failed**。
  - `cargo test ... -p futureox-design-desktop-backend --lib large_document`：**126 passed, 0 failed**（13 ignored；覆盖工作集投影/场景往返/依赖范围/revision/恢复与取消）。
  - `cargo test ... -p futureox-design-kernel --lib dirty_region`：**64 passed, 0 failed**（覆盖 patch damage、DamageFacts、parent map 复用、页面控制与既有精确输出回归）。
- **既有失败对照**：在 `origin/main` 隔离 worktree 上运行 `src/canvas-measurements.test.ts` 同样只失败 2 项（“separated siblings show only the outer gap…”与“#4446 canvas measurement pills follow Dev Mode rem/pt units”），与本分支相同；本分支新增的公共框测试通过。
- `git diff --check`：通过。

## 3. 未覆盖范围 / 约束

- 仅为单元/契约/源文本、Rust 离线检查与合成微基准验证；**未在真实 Electron 窗口、真实文档或真实 Metal/WebGPU 上测帧时/GPU 时间**，未把合成配对微基准外推为真实交互延迟。
- 未运行 Windows/Linux/x86_64 实机、移动平台、WASM 实构建或完整 Rust 测试套件；GPU 零拷贝改动用已有 layout const 断言与编译覆盖，未新增真实 GPU 帧对拍。
- 所有改动保持原有精确输出、字段顺序、Base64 填充位、失败关闭与纯本地桌面边界；未引入新依赖或版本升级。
