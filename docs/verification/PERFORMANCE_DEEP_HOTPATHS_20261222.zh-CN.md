# 深层热路径分配与扫描收敛 · 2026-12-22

## 范围与修订

- 基线：`origin/main` `2161cb784`（Merge #4848）；候选：隔离 worktree 分支 `perf/deep-paths-1222`（基线加本 PR）。
- 平台：Apple Silicon、macOS arm64，Rust 1.99.1；`--profile desktop-dev`、`--locked --offline`。验证时宿主同时运行多个 worktree 的编译/测试任务，本轮只做功能与契约验证，没有计时结论。
- 未做可选的旧/新 CPU 微基准。本文不声称耗时、加速比、Electron 实窗帧时、GPU 时间或像素输出；只声明下方命令实际跑过的范围。
- 已排除当前所有 open PR 认领的路径（含已合并的 #4843 之外仍 open 的 PR 文件）。因文件认领而放弃/回退了 `workspace.rs`、`compositor.rs`、`prepared-document.ts`、`geometry.ts`、`immutable-document.ts`、`scene-dependencies.ts` 上的候选改动。

## 改动

### Rust 后端 / 格式 / 内核 / 模型

- [`large_document/projection.rs`](../../design-studio/crates/design-desktop-backend/src/large_document/projection.rs)
  - `preserve_dependency_scope` 在序列化为 `serde_json::Value` 前先比较类型化 `Node == Node`，相同则直接跳过。
  - `commit_canvas` 的 `DocumentHeader` 先做类型化 `PartialEq`；不同时才回退到原有的 `serde_json::to_value` + `json_equal` 语义比较，避免每次工作集提交都构建两棵 JSON 树。
  - `validate_topology_changes` 与 `commit_canvas` 在 `new_ids` 为空时直接跳过未加载源节点冲突扫描；非空时用 ASCII 大小写折叠比较，不再为每个源条目分配大写 `String`。
- [`large_document/scene.rs`](../../design-studio/crates/design-desktop-backend/src/large_document/scene.rs)
  - 复用已有的 `authored_changed` 布尔结果，去掉第二次整文档 `Document` 相等比较。
  - `edit.patch` 为空时跳过 `Node -> Value -> Node` 往返，直接走克隆路径。
  - 多节点更新/变体扫描先构建一次小写 ID → 序号 `HashMap`，将逐节点线性扫描降为一次索引查找；保留单更新路径与拒绝语义。
- [`fonts.rs`](../../design-studio/crates/design-desktop-backend/src/fonts.rs)
  - `FontCache`/`ScanSession` 保存 `Arc<CachedFile>`，命中缓存不再深拷贝 `CachedFile`；非字体普通文件在 `canonicalize` 前先按扩展名过滤；相关单测随类型更新。
- [`design-gpu/src/tile_cache.rs`](../../design-studio/crates/design-gpu/src/tile_cache.rs)
  - `split_frame` 接收 key 闭包，帧内不再创建临时 key `HashMap`；`assemble` 按行直接 `extend_from_slice`，不再先零填充整帧。
  - `feed_curve_bits` 在 `scene.shadow_spread_paths` 为空时跳过每个可见效果键的构造与查找。
  - 节点 witness 记忆机制在更新已有 entry 时 `mem::swap` 复用旧 buffer，新增 entry 时移入新 buffer，去掉每次冷帧/变更节点的第二次整段复制。
- [`design-kernel/src/renderer/painter.rs`](../../design-studio/crates/design-kernel/src/renderer/painter.rs)
  - `direct_isolated_gradient_opacity` 分支借用 `self.doc` 中的 child 与 paint，不再克隆完整 `Node` 与 `Paint`。
- [`design-kernel/src/fig/canvas_assembly.rs`](../../design-studio/crates/design-kernel/src/fig/canvas_assembly.rs)
  - `normalize_mask_runs` 只为含有可见 mask 子节点的父级建立/检查索引；brush target 借用记录，不再克隆整个 `Value`。
- [`design-kernel/src/fig.rs`](../../design-studio/crates/design-kernel/src/fig.rs)
  - `meta.json` 只解析一次，供后续两处使用。
- [`design-formats/src/heic/ipcm.rs`](../../design-studio/crates/design-formats/src/heic/ipcm.rs)
  - `unescape_rbsp` 在无 `00 00 03` 时返回借用的 `Cow::Borrowed`，解码直接使用切片，不再复制 NAL 载荷。
- [`design-formats/src/sketch/model.rs`](../../design-studio/crates/design-formats/src/sketch/model.rs)
  - `NativePage` 记录 `dirty`；`layer_mut` 标记页面为变更；`to_sketch` 跳过未触碰页面，避免重新生成未修改页面。
- [`design-model/src/text_case.rs`](../../design-studio/crates/design-model/src/text_case.rs)
  - 仅当基准 case 或 runs 中可能出现 `TextCase::Title` 时才调用 Unicode 词边界分割；否则把整段文本作为单个词交给同一处理闭包，保持逐字符转换与位置表完全一致。

### 前端客户端 / 桌面 / MCP

- [`document-compact-json.ts`](../../frontend/design-client/src/document-compact-json.ts)
  - 缓存默认字段 key 数组；`normalizeDefaults` 与 `hydrateNodeMap` 改用自有属性 `for...in`；`hydrateNode` 单遍构建结果，保持默认字段顺序与 `__proto__` 数据属性处理不变。
- [`document-admission.ts`](../../frontend/design-client/src/document-admission.ts) / [`kernel/picking.ts`](../../frontend/design-client/src/kernel/picking.ts)
  - 准入时保存已校验 JSON 的 `WeakMap` 缓存，并在 layout 字段与原始文档逐字段 `Object.is` 相同且对象形状一致时复用到 `layoutWire`，避免再次序列化整份文档；数组往返稳定性检查改为索引循环。
  - 为 `textPath` 命中测试增加独立 `WeakMap<DesignNode,string>` 序列化缓存，并在 `invalidateGeometry` 中同步清理。
- [`document-capacity.ts`](../../frontend/design-client/src/document-capacity.ts)
  - `utf8Bytes` 使用模块级 `TextEncoder.encodeInto` 分块计数，避免构造文档级 `Uint8Array`；分块不拆代理对，剩余部分有精确标量回退。
- [`TextEditor.tsx`](../../frontend/design-client/src/TextEditor.tsx)
  - 选区 run 分段只计算一次，供粗体/斜体/下划线/删除线的混合状态检查复用。
- [`import-fig-components.ts`](../../frontend/design-client/src/import-fig-components.ts)
  - `applyUniformScaleOverrides` 增量维护 override 数量，去掉每个目标上的 `Object.keys(overrides)` 扫描（保留 2048 上限与 `__proto__` 行为）。
  - 以 `records` 为键建立 lazy `styleKey` 首匹配索引，`assetRef.key` 样式覆盖不再逐条扫描全部记录。
- [`resident-document-encoder.ts`](../../frontend/design-client/src/resident-document-encoder.ts)
  - 同步 inflate 用整数偏移切分待处理文本，去掉逐块 `slice` 整个剩余串的二次复制；异步 inflate 只保留 chunk 数组并在结束时一次性 `join`。
- [`design-mcp/src/operation-backend.mjs`](../../frontend/design-mcp/src/operation-backend.mjs)
  - 注册方法时缓存 `acceptsEmpty` 集合，调用时避免重复检查 input schema。
- [`design-mcp/src/figma-facade.mjs`](../../frontend/design-mcp/src/figma-facade.mjs) / [`figma-facade-helpers.mjs`](../../frontend/design-mcp/src/figma-facade-helpers.mjs)
  - `loadPages` 按 `documentId:session:revision` 缓存 `page.list` 结果，文档重载/关闭/清理 session 时失效。
  - `nodesInSubtree` 与 `selectSvgAssetNodes` 记忆祖先链结论，复用纯容器后代列表，避免每个节点的重复 Set 分配与二次递归扫描。

## 正确性不变量与输出一致性

- 各 Rust 改动仅调整数据复用、借用或扫描顺序；不改变字段顺序（`WorkspaceDelta` 相关实验已因 open PR 认领而回退）、错误类型/消息、拒绝原子性或现有序列化字节。类型化快速路径只在类型化值完全相等时提前返回，否则保持原有 `serde_json::Value` 语义比较。
- 前端改动不改变文档准入、校验、紧凑 JSON 的默认键顺序与 `__proto__` 处理、命中测试坐标、覆盖解析首匹配顺序、UTF-8 字节计数边界或 MCP 结果形状；缓存均有与现有快照/失效契约一致的键或 `WeakMap` 归属。
- 新增/更新测试：`workspace` 相关测试已回退；`fonts` 单测随 `Arc<CachedFile>` 调整。其余现有覆盖命令见下。

## 测试与结果（2026-12-22，本 worktree）

- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend -p futureox-design-formats -p futureox-design-kernel -p futureox-design-model -p futureox-design-gpu -p futureox-design-color` → **退出码 0**（`Finished desktop-dev profile [optimized] target(s)`；仅既有的 deprecated/private_interfaces/dead_code warning，无 error）。
- `node scripts/check-repo-contracts.mjs` → `PASSED: all repository contract checks succeeded (0 violations)`。
- `node scripts/check-ratchets.mjs` → 退出码 1，`FAILED: 21 ratchet violation(s)`；与 `origin/main` 当前已存在的 21 项基线债务一致（全部不在本 diff 新增文件/新增行上；`compositor.rs` 等文件行数与本 PR 基线相同）。同时报告 3 个 ratchet 下降可锁定（`client-raw-kernel-binding-import`, `client-non-null-assertion`, `rust-stringly-error`），本 PR 不改 baseline。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` → 退出码 1，唯一失败是 `check-ratchets.test.mjs` 期望全绿但上述 21 项既有 ratchet 违规仍存在；其余脚本测试通过。
- `bun run --cwd frontend/design-client test:render-contracts` → **131 passed; 0 failed**。
- `frontend/design-client`: `tsc --noEmit` → 退出码 0。
- `frontend/design-client`: 18 个聚焦 Vitest 文件（`document-capacity`, `document-json-admission`, `desktop-json-admission`, `document-compact-json`, `prepared-document-serialization`, `paged-projection`, `document-node-count`, `import-fig-overrides`, `import-fig-properties`, `component-properties-2711`, `TextEditor.mounted`, `geometry-scene`, `geometry-lifecycle`, `geometry-input-4454`, `vector-geometry`, `resident-document-encoder`, `retained-release`, `plugins/rich-host/plugin-host`）→ **289 passed; 0 failed**。
- 额外执行过的相关 Vitest（改动前/后、rebase 前）：`precise-picking`, `geometry-scene`, `geometry-lifecycle`, `geometry-input-4454`, `vector-geometry`, `import-fig-fidelity`, `document-json-admission` 等共 20/21 与 8/10 文件批次 → 373 passed / 374 与 227 passed / 230；失败仅为本 worktree 环境问题，未在本 diff 触及的路径上：`import-fig-fidelity.test.ts` 的 2 个用例读取未 smudge 的 Git LFS 指针 `117.sketch`（132 字节文本，报 `Could not find EOCD`）；`precise-picking.test.ts` 的 1 个用例使用 worktree 预生成的 `design_kernel_bg.wasm`，其 sha1/`inputSha256` 与宿主当前构建产物不同，且本 diff 未改命中测试源码（该用例在宿主能直接通过）。
- `frontend/design-mcp`: `node --test test/*.test.mjs` → **271 passed; 0 failed; 7 skipped**。
- `cargo test` 聚焦用例：受宿主多 worktree 编译争用影响，GPU `tile_cache` 测试目标的 `futureox-design-kernel` 测试库编译在 10 分钟工具超时前未完成，本轮 **未取得** Rust 单测运行结果；仅完成了上述 `cargo check`。未做旧/新 CPU 微基准、Electron 实窗、GPU 像素对拍或 wasm 重建验证。
