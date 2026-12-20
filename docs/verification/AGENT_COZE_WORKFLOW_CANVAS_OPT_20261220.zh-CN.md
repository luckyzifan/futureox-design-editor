# AI 智能体与 Coze 式工作流画布执行引擎及 MCP 上下文性能优化验证报告（2026-12-20）

## 1. 商业架构借鉴与改造内容

本 PR（基于 `origin/main` `20e8e9c43`）参考 **ByteDance Coze Studio / FlowGram.ai 工作流画布引擎**、**Codex 智能体运行时** 与 **Figma MCP Design Context** 工程实践，对 `design-agent` 与 `design-mcp` 中尚未优化的五处热路径做严格保序、失败闭合、零冲突优化：

1. **零深拷贝共享上下文并发读（`design-agent/src/turn.rs::run_parallel`）**：
   - 原实现在并发只读工具循环内为每个任务深拷贝整份 `DesignContext`（含大页面所有 `NodeRef` 与字符串）。
   - 单只读调用走零拷贝直连快路径（跳过 `JoinSet` 派发与克隆）；多并发只读调用共享 `Arc<DesignContext>` 与 `Arc<str>`，避免 $O(K \times N)$ 深拷贝。
2. **$O(1)$ 索引目标与祖先解析（`design-agent/src/operations.rs`）**：
   - 在 `build_adjust` 构建单遍 `HashMap<&str, &NodeRef>` 索引，使 `(layer:<ID>)` 引用查找与 `is_descendant_of` 祖先遍历从 $O(N \times \text{depth})$ 降至 $O(\text{depth})$（`descendant_title` 从 $O(N^2 \times \text{depth})$ 降至 $O(N \times \text{depth})$），并在 `explicit_target` 中先做字节长与子串早退再计 UTF-8 字符数。
3. **Coze / FlowGram 式工作流操作事务合并（`design-agent/src/operations.rs::coalesce_operations` + `turn.rs`）**：
   - 在多步轮次提交画布前，保守合并严格语义等价的冗余相邻操作：折叠连续 `page.setCurrent` / `selection.set`，浅合并相邻同单节点无 `expected` 乐观锁的 `node.update` 与 `style.set` 补丁，减少多余的脏区失效与瓦片重编。
   - 凡携带 `expected` 校验（`node.patch`、`text.replaceRange`）、多目标批量或跨结构边界的操作均原样保留，绝不破坏原子性与失败闭合契约。
4. **Coze 式结构化工作记忆压缩与自适应健康延迟路由（`compact.rs`、`router.rs`）**：
   - `compact.rs`：将连续成功的只读巡检突发（`design_agent_read` / `design_agent_critique`）折叠为紧凑计数行（`工具 design_agent_read × N（最近调用 ...）`），避免只读噪音挤掉 4,000 字符摘要窗口中的用户目标与关键修改；以零额外分配 `char_indices` 切片替代反复 `chars().count()`/`collect()`。
   - `router.rs`：新增内容无关、严格有界（≤64 条目）的 `ProviderHealthTracker`（在线 EWMA 延迟 + 连续失败惩罚）与 `resolve_candidates_with_health`，在自动发现回退链时优先选择健康低延迟候选，严格保留主选、显式 `fallback_order` 与隐私边界。
5. **MCP 设计上下文构建优化（`frontend/design-mcp/src/figma-design-context.mjs`）**：
   - 稀疏分页选择（`sparse === true`）跳过完整 `renderJsx(...)` 字符串构建（原先完整渲染后立即丢弃）。
   - 用单遍 `collectClassesInto(node, set, 512)` 提前截断替代逐层 `flatMap` 展开临时数组；预编译全部颜色/框架正则与缩进查表，消除描边/效果临时 `.filter()` 数组。输出 JSON 经逐字节比对 100% 一致。

## 2. 同进程交替 A/B 微基准（Apple Silicon arm64，15 轮中位数）

| 基准项 | `origin/main` 基线中位数 | 本 PR 中位数 | 加速比 | 一致性校验 |
|---|---:|---:|---:|---|
| `descendant_title_2018nodes_50x`（Rust `desktop-dev`） | 55.470 ms | **3.387 ms** | **16.38×** | 目标节点 ID 完全一致 |
| `mcp_design_context_full_40nodes_1k`（Node 24.12） | 139.311 ms | **114.029 ms** | **1.22×** | JSON 输出逐字节 100% 一致 |
| `mcp_design_context_sparse_40nodes_1k`（Node 24.12） | 133.438 ms | **77.289 ms** | **1.73×** | JSON 输出逐字节 100% 一致 |

## 3. 验证记录

| 检查项 | 命令 | 结果 |
|---|---|---|
| `design-agent` 全量 Rust 测试 | `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-agent` | **通过（65 passed, 0 failed, 1 local-timing ignored）** |
| `design-mcp` 全量测试 | `bun run --cwd frontend/design-mcp test` | **通过（249/249）** |
| 仓库契约检查 | `node scripts/check-repo-contracts.mjs` | **通过（0 违规）** |
| 字节等价与 A/B 微基准 | Rust `time_indexed_descendant_title_vs_linear_scan` & Node `buildLocalDesignContext` 15 轮交替 A/B | **全部通过且 0 字节差** |

## 4. 诚实验证边界

- 以上验证在 macOS Apple Silicon 本地执行，覆盖 Rust 单元测试、MCP Node 测试、JSON 逐字节等价与微基准；
- 尚未连接外部真实远端 LLM 供应商或打包后 Electron UI 面板开展端到端流式会话实测。
