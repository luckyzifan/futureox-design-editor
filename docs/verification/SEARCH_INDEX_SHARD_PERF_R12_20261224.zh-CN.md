# R12 搜索索引 / 内存索引 / 分片与数据搬运优化验证（2026-12-24）

- 基线：`origin/main` `59c464799624a04f50a2907ec23a6a6cbfdb1644`
- 范围：纯本机离线桌面客户端；未改动任何当前开放 PR 已占用的路径。
- 证据边界：以下计时均为**合成数据的纯 CPU 微基准**（macOS Apple Silicon arm64，Node v26.8.2，Bun 1.5.0，clang++ 17 `-O3 -ffp-contract=off`）。它们不代表 Electron / GPU / 帧时验收；x86 NEON 分支未在本机执行，仅通过 `verify-native-accel-cross.mjs` 交叉语法构建检查与 Rust 位级差分测试。

## 实现摘要

### TypeScript / JavaScript

| 区域 | 文件 | 内存索引 / 分片 / 数据搬运改动 |
| --- | --- | --- |
| 本地知识库 BM25 | `frontend/design-desktop/src/knowledge-host.mjs` | 每个已缓存文档维护惰性倒排分片（term → chunk 索引）与 `totalLen`；查询按 term postings 取候选并用位图保持稳定文档/chunk 顺序；超预算/超大文档永不构建 postings；移除每查询的全量 chunk 包装对象与 DF 全表扫描；保留精确子串加分、分数舍入与稳定并列顺序。 |
| 渲染端本地 AI 检索回退 | `frontend/design-client/src/design-ai/local-ai-store.ts` | 以原始 localStorage 字符串为键缓存最近一次解析值（写入即失效）；记忆/知识按条目对象缓存分词分析，并使用惰性倒排分片 + 位图候选；保留客户端 `tokenizeCjk` 语义、BM25、子串加分与排序。 |
| 字体搜索 | `frontend/design-client/src/font-management.ts`、`FontManagementPanel.tsx` | 以字体对象 + 字段签名为键缓存 NFKC/小写规范化结果；空查询免遍历；面板静态 bundled 清单与本地字体规范化缓存。 |
| 图层查找 | `frontend/design-client/src/layer-find.ts`、`LayerFindPanel.tsx` | 预构建索引按类型与文本拆分为保序分片，单类型/textOnly 查询只扫描目标分片；面板按文档复用索引（跨页切换保留页缓存）；替换目标可编辑性按不可变文档缓存。 |
| 图层树搜索 | `frontend/design-client/src/layer-tree.ts` | 查询期 3 个 `Uint8Array` 临时位图按索引复用并清零，避免每次按键分配 O(N) 数组；保留包含/祖先/兄弟语义。 |
| Sketch 查找替换颜色 | `frontend/design-client/src/sketch-find-color.ts` | 不可变文档按需构建一次解析后的 slot 投影（节点/路径/颜色解析/锁定/样式绑定），选项变化复用投影；可变文档仍实时重算。 |
| 源资源视口索引 | `frontend/design-client/src/source-viewport-index.ts`、`source-opening-preview.tsx` | 多页目录按页惰性建立 BVH 分片（阈值 64 项，小页/单页回退全局树），页内候选/窗口查询保持全局排序；保留屏幕空间运算顺序与精确命中结果。 |
| 本地首页搜索 | `frontend/design-client/src/home-organization.ts` | 排序结果按数组身份 + 排序/方向/locale 缓存并校验元素顺序与字段签名，查询在已排序序列上稳定过滤；缓存名称小写与文件格式。 |
| MCP 工具/设计系统搜索 | `frontend/design-client/src/design-ai/mcp-tool-bridge.ts`、`frontend/design-mcp/src/figma-remote-tools.mjs` | 工具描述 haystack 按工具对象缓存并校验字段；设计系统/远端搜索结果达到 30/20 上限即提前终止，不再序列化/规范化全部条目。 |

### Rust / C++

| 区域 | 文件 | 改动 |
| --- | --- | --- |
| GraphApi 反查索引 | `design-studio/crates/design-kernel/src/graph_api.rs` | 维护 `id → handle` 表并在释放时清理；按修订惰性构建只读派生索引（`page_id → index`、`child → parent`，保持 store 字典序父级优先与页面回退顺序），提交/撤销/重做/导入/替换时失效；`node_handle`/`node_parent`/`node_kind`/`node_name`/`node_children`/`retire_missing_handles` 由 O(N) 扫描降为期望 O(1) 或单次派生遍历。 |
| 符号定位磁盘索引 | `design-studio/crates/design-desktop-backend/src/large_document/symbol_index.rs` | 临时定位表的 SHA-256 键指纹改为快速 128 位混合指纹（仍逐字节比较完整 key，碰撞只延长线性探测）；磁盘读写改为定位式 `read_at`/`write_at`/`seek_read`/`seek_write`，去掉每步 seek+read 双系统调用；补充内存→磁盘溢写与完整键比较单测。 |
| 大文档标量批量编辑 | `design-studio/crates/design-desktop-backend/src/large_document/index.rs`、`large_document.rs` | 新增 `apply_scalar_edits`：对有序不相交替换用一次单调偏移表 O(R + E log E) 平移全部行 span（原实现每个 edit 全表扫描 O(E×R)）；重叠/空长度/单编辑回退原顺序路径以保留历史错误语义；保留 edit log 顺序与字节校验。 |
| 密集渐变参数场（C++/Rust） | `design-studio/crates/design-native-accel/csrc/figma_gradient_simd.cpp`、`src/figma_gradient_simd.rs` | arm64 NEON 4 列向量化 8 个方向并 `vst4q_f32` 交织写入 `[t,noise,0,0]`，保持无 FMA 的精确运算顺序与逐位非有限检查；Rust 侧直接在 `Vec` 预留容量写入成功后再 `set_len`，消除先 `resize(count, 0.0)` 的额外 4×像素字节清零。 |

## 实测（配对交替，先校验逐字节/逐项一致再计时）

### JS / TS 提交内基准 `bun scripts/benchmark-search-index-r12.ts`

| 用例 | 基线 ms | 优化 ms | 加速 | 一致性 |
| --- | ---: | ---: | ---: | --- |
| font-search-5000（5000 字体 × 11 查询） | 41.59 | 18.98 | 2.19× | 通过 |
| home-organization-5000（5000 条目 × 24 查询/排序） | 28.37 | 5.03 | 5.64× | 通过 |

（机器处于并发构建负载下，绝对毫秒波动较大；配对交替与一致性检查固定。）

### 知识库 BM25（同一进程交替基线/优化，缓存预热后 8 轮中位数）

| 语料 | 基线 ms | 优化 ms | 加速 | 一致性 |
| --- | ---: | ---: | ---: | --- |
| 24 文档 × 100 段（1.1M 字符，命中分析缓存，2400 chunks） | 51.87 | 28.27 | 1.83× | 完整命中/分数/顺序一致 |
| 32 文档 × 160 段（2.39M 字符，超过 2M 缓存预算反复重建，5120 chunks） | 2083.39 | 1855.06 | 1.12× | 完整命中/分数/顺序一致 |

### 源资源视口页分片（16,384 项 / 2 页，页内候选 + window 查询，15 轮中位数）

| 基线 ms | 优化 ms | 加速 | 一致性 |
| ---: | ---: | ---: | --- |
| 4.16 | 2.28 | 1.83× | 页内候选精确可见集与 window 索引完全一致 |

### C++ 密集渐变参数场（1024×1024 × 8 方向，同源独立编译基线/优化，30 轮中位数）

| 基线 ms | 优化 ms | 加速 | 一致性 |
| ---: | ---: | ---: | --- |
| 8.734 | 2.783 | 3.14× | 全部 8 方向 × 宽度 1/3/17/1024 与标量参考逐位一致 |

## 验证命令与结果

- `node scripts/check-repo-contracts.mjs`：通过（0 违规）。
- `node scripts/check-ratchets.mjs`：通过（15 项 ratchet 持平或下降，文件行数预算满足）。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`：45 通过。
- `bun run --cwd frontend/design-client test:render-contracts`：132 通过。
- `bun run --cwd frontend/design-mcp test`：273 通过。
- `node --test frontend/design-desktop/test/knowledge-host-postings-r12.test.mjs`：1 通过（嵌入旧 BM25 标量 oracle 的随机/边界奇偶校验、更新/禁用/删除失效）。
- `node --test --test-name-pattern="knowledge-host" frontend/design-desktop/test/external-mcp-skills-host.test.mjs`：3 通过。
- 前端定向 vitest（`search-index-r12.test.ts`、`local-ai-store-search-r12.test.ts`、`layer-find-index.test.ts`、`layer-find-panel.test.tsx`、`source-viewport-index.test.ts`、`home-organization.test.ts`、`sketch-find-color.test.ts`、`SystemFontPicker.test.tsx`、`design-ai/mcp-agent-nomi.test.tsx`）：全部通过；`tsc --noEmit` 通过。
- `node scripts/verify-native-accel-cross.mjs`：通过（验证 42 个 C/C++ 目标构建）。
- `node scripts/check-native-memory-safety.mjs`：通过（address/undefined smoke）。
- Rust 定向测试（`cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml ...`）：
  - `futureox-design-kernel --lib graph_api::tests`：35 通过（含新增 `derived_parent_and_page_indexes_match_scan_precedence_and_invalidate`）。
  - `futureox-design-native-accel --lib figma_gradient_simd`：2 通过（全部方向/边界宽度与标量参考逐位一致、非有限参数拒绝）。
  - `futureox-design-desktop-backend --lib large_document::index::batch_scalar_edit_tests`：1 通过；`large_document::index::name_cache_tests`：1 通过；`large_document::symbol_index::tests`：2 通过；关联既有 `scalar_to_container_edits_publish_the_same_index_as_reopen`、`undo_rebuilds_a_part_whose_installed_index_left_the_pristine_extent` 均通过。
