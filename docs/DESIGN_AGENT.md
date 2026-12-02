# 设计助手

桌面版优先。页面上的「设计助手」对话、页面列表悬停后的 AI，以及设置里的「设计助手」，都走本机 Rust + Tokio 进程 `futureox-design-agent`。

## 启动

```sh
cd design-studio
cargo build -p futureox-design-agent
cargo test -p futureox-design-agent

cd ../frontend/design-desktop
node scripts/build.mjs --fast
# 正常构建会把 futureox-design-agent 装到 dist/bin。
# 未打包时桌面应用从 dist/bin 加载；打包后从 resources/bin 加载。
# DESIGN_AGENT_BIN 仍可指向别的构建。程序缺失、提前退出、端口占用或健康检查失败会返回错误，不会留下未处理的 spawn 事件。
```

默认只监听 `127.0.0.1:3927`。网页开发时 Vite 把 `/api/agent` 转到这个地址。

## 模型

设置 → 设计助手，可以保存多条连接并切换。已保存的 API 和 Token plan 在「已保存的连接」里点「用这条连接」即可激活，不用重新填写地址、模型和密钥；「删除」会让 Rust 助手丢掉这条连接，并把同一份本机 JSON 原子换成剩余连接和助手返回的 active。写盘失败时删除不返回成功，内存按原文件恢复。删掉当前连接后，重启仍使用这份 active（没有其他已选连接时是本机助手），不会把已删除的连接重新加回来并激活。内置的本机、Grok、API、Token plan 和 CC Switch 入口不提供删除。列表只显示是否已保存密钥，不显示密钥本身。

| 类型 | 作用 |
| --- | --- |
| API | 任意 OpenAI Chat Completions 兼容地址和密钥 |
| Token plan | 同样的 HTTP，凭证是订阅 token |
| CC Switch | 只借用 [farion1231/cc-switch](https://github.com/farion1231/cc-switch) `b184a88c99428571d718d10d1a1403e9502cd28b`（MIT）里「一条供应商 = 一个上游地址和密钥」这一点。数据库默认 `~/.cc-switch/cc-switch.db`，可用 `CCSWITCH_DB` 改位置。设置里点一条，下一轮设计对话就打到那条 API 或 Token plan。 |

没有外部模型密钥时，设置和设计助手面板显示「本机模式」，对话由本机规则直接改画布。配了 `GROK_ASSISTANT_BASE_URL` 和 `GROK_ASSISTANT_API_KEY` 时，启动后优先用这条 Grok 兼容接口，然后再是设置里保存的 API、Token plan 和 CC Switch。不要把密钥写进仓库。

CC Switch 在这里只做切换：本机 Grok、已保存的 API、Token plan，或数据库里的一条上游。实现在 `design-studio/crates/design-agent/src/ccswitch.rs`，文件头保留 MIT 与 Copyright (c) 2025 Jason Young。没有带入它的桌面界面、本地代理、故障转移队列、熔断器或 OAuth。密钥留在 CC Switch 数据库里，设置列表不返回密钥。选中的地址返回 401、429、503、超时或无法识别的内容时，这一轮不改画布，并说明失败原因。不会自动改用本机规则，也不会自动改打另一条供应商。用户可以重试，或明确改用本机规则模板。本机规则模板会标明它不是已配置模型的结果。

其他可选变量：`GROK_ASSISTANT_MODEL`、`DESIGN_AGENT_API_BASE_URL`、`DESIGN_AGENT_API_KEY`、`DESIGN_AGENT_API_MODEL`、`DESIGN_AGENT_TOKEN_PLAN_URL`、`DESIGN_AGENT_TOKEN_PLAN_TOKEN`、`DESIGN_AGENT_TOKEN_PLAN_MODEL`、`CCSWITCH_PROXY_URL`、`CCSWITCH_PROXY_TOKEN`、`CCSWITCH_MODEL`、`DESIGN_AGENT_BIND`。

Anthropic Messages 把连接的 `wire` 设为 `anthropic`，OpenAI Responses 设为 `openai_responses`，Google Gemini 原生协议设为 `gemini`。

## 多协议流式引擎、预设套餐与实时 MCP 工具闭环

本机 Rust + Tokio 服务 `futureox-design-agent` 新增了零额外依赖的高性能流式引擎与统一供应商预设层（参考 `Cookieboty/nomi-ai` MIT 实现，详见 `THIRD_PARTY_NOTICES.md` 与 `public/licenses/nomi-ai-MIT.txt`）：

- **4 种上游流式协议**：`POST /v1/chat/stream`（Axum SSE）原生支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 与 Google Gemini 流式解析、思考过程（`reasoning_content` / `thinking_delta`）流式输出、推理回传（`reasoningPassback`）与多模态图片输入，全部在 Tokio 原生进程完成，不阻塞 Electron 主进程。
- **21 套内置预设与 5 种 Coding Plan 套餐**（`GET /v1/presets`）：覆盖 OpenAI、Anthropic、Google Gemini、DeepSeek、Kimi、Zhipu GLM、通义千问百炼、豆包火山方舟、MiniMax、xAI Grok、OpenRouter、SiliconFlow、Amux AI、Ollama、LM Studio，以及 **GLM Coding Plan**、**百炼 Coding Plan**、**Kimi Coding Plan**、**MiniMax Coding Plan**、**火山方舟 Coding Plan**，并自动携带厂商 Quirks（如 `maxTools`、`dropParams`、`reasoningPassback`、`extraBody`）。
- **多 Key 自动故障转移 & 并行协议探测**：单条连接支持配置备用 Key 池（`secrets`），遇到 HTTP `401/402/403/429` 在首字输出前自动静默切换下一个 Key；`POST /v1/providers/probe` 并行探测可用协议并自动拉取 `POST /v1/providers/models`。
- **实时 MCP 工具发现与按需单调门控**：对话框直接接入 `OperationBackend`（全部 147 项真实 `design_*` Design API 操作）、Figma Facade 语义读/截图工具（`get_selection`、`get_metadata`、`get_design_context`、`get_screenshot`、`get_variable_defs`、`search_design_system`）、Seedream 生图/拆图、外接 `mcp.json`（stdio / Streamable HTTP）与 `SKILL.md` 技能库。采用单调只增工具门控（初始约 12 个核心工具，支持 `design_tool_search` 按需解锁），避免上下文膨胀并保持 Prompt KV 缓存命中。
- **Nomi 风格 React 对话 UI**：包含流式 Markdown 与可点击定位图层 ID、折叠思考块、紧凑分组 `ToolTimeline`（支持单步撤销与内联截图放大）、写入权限确认 `PermissionCard`（`plan` / `ask` / `auto` 三态切换）、`/` 斜杠命令面板（`/mcp`、`/context`、`/screenshot`、`/model`、`/mode`、`/skills`、`/memory`、`/kb`、`/usage`、`/changes`、`/compact`、`/new`、`/help`）、粘贴/拖拽/选区截图多模态附件、流式排队发送（Pending Queue）、消息复制/编辑重发/重新生成/分叉对话、搜索式 `ModelPicker` 弹窗、滚动回底按钮、任务清单卡片与历史会话切换。
- **本地优先网关治理与全套设置工作台**：
  - **跨供应商故障转移与冷却**（`router.rs`）：主连接在首字节前触发 401/402/429/5xx 或网络错误时，自动冷却并按优先级链切换至备用连接。
  - **外发隐私脱敏与流式还原**（`privacy.rs`）：发送至云端大模型前在 Rust 网关层将 API 密钥、PEM 私钥、JWT/Token、连接串及自定义敏感词替换为确定性占位符 `{{KIND_tag8}}`（保持 KV 缓存），回程 SSE 分片自动透明还原，本机回环模型默认免脱敏，支持 `Mask / Warn / Block` 分级与本地试跑测试。
  - **本地用量与费用账本**（`usage.rs`）：记录 Token 消耗、Prompt 缓存命中率、估算费用、Coding Plan 套餐节省、隐私脱敏统计及最近调用诊断，全部落盘于本机 `design-agent-usage.json`。
  - **本地设计记忆与离线规范知识库**（`memory-host.mjs`、`knowledge-host.mjs`）：持久记忆品牌色/字体/布局偏好（内置防密钥泄露拦截），离线 Markdown 切块 + BM25/中文双字检索，直接通过 `design_memory_save`、`design_memory_search`、`design_knowledge_search`、`design_task_plan`、`design_parallel_audit`（并行执行设计系统/WCAG 对比度/布局边界三路审计）赋能对话。
  - **实时画布图层变更对比**（`DesignChangesPanel`）：每次 AI 写入前后自动采样画布快照，展示新增/修改/删除图层与属性 Before → After（含色块对比），支持点击定位图层与单步撤销。
  - **7 分区 Nomi 风格本地设置 UI**：模型与套餐、路由与隐私、用量统计、MCP 服务器（信任等级 + 工具危险标注）、设计技能（完整 `SKILL.md` 新建/预览/启停/删除）、设计记忆、规范知识库，可从应用设置或对话右上角 `⚙` 一键打开。

## 对话里会做什么

默认技能始终在：一键出图、细节调整、布局、样式、评论、再来一版。选哪一个只看对话文字。

一键出图会新建一页可编辑画板（导航、标题、副标题、卖点、按钮、页脚）。悬停页面行才出现 AI，用来进入该页做定向修改。主对话默认改当前文档里的当前页；打开、切换、恢复或导入后，如果原来的目标页已经不在文档里，全局入口改回当前页。句子里点了别的页面名，就改那一页。不存在的页面会报错，不会被当成已经改完。

送给助手的图层最多 64 个。采样先放目标页上的标题、选中图层和它们的祖先，再放目标页的其他图层。放不下的内容会说明被省略；省略不等于页面里没有这些内容，也不能因此去改没有点名的圆角。

同一会话会把之前的用户话、助手话和工具调用整段送给模型。工具结果用真实的 `tool_call_id` / `tool_use_id`，不是工具名。超过 48 条时，较早的回合收成一条摘要，最近的回合原样保留。技能选择同时看对话和当前页上已有的画板、文字。

普通设计提问同样看整段会话，不只是带工具的那一轮。提问带上之前的用户话、助手话、计划、工具结果，以及当前页、目标页、选中和图层的文字、填充。本地助手据此回答，不改画布。远程模型的系统提示里有同一段设计上下文。范围只是设计，不写代码。这段上下文组装对应 Codex `c4f0e09912fd4c1173258ccd17e33284a876e826` 里 `clone_history` 在采样前交回整段会话的做法，按本产品的页面和图层重写，没有带入 CLI、沙箱或通用编程工具。

工具调用展开成现有设计操作（`page.create`、`node.create`、`text.replaceRange`、`node.patch`、`style.set` 等），再经 MCP `OperationBackend` 的 `design_batch_apply` 写入当前编辑器。写入使用请求开始时的 documentId、session 和 expectedRevision，文字和圆角还带请求时看到的原值。文档、会话或这些字段已经变了，就拒绝这一批，不会读取返回时的最新版本再覆盖。一次成功的助手修改仍然只产生一条撤销。点「新对话」会取消并丢弃还没回来的旧结果，旧结果不能写进新对话，也不能再改画布。

## Codex

只改编了 OpenAI Codex `c4f0e09912fd4c1173258ccd17e33284a876e826` 里和这一轮有关的部分：`codex-rs/core/src/tasks/regular.rs` 的 `run_turns`，`codex-rs/core/src/session/turn.rs` 的 `needs_follow_up`，`codex-rs/core/src/session/mod.rs` 的 `clone_history`（采样前交回整段会话），以及 `codex-rs/protocol/src/items.rs` 的用户消息、助手消息、计划和 MCP 工具项。普通提问用这段会话加上当前页、目标页、选中和图层，不另起一条只有最新用户句的请求。CLI、TUI、沙箱、压缩、Guardian、图像生成和任意第三方 MCP 没有带进来。上游许可证是 Apache-2.0。Qoder 只作为多轮对话、工具循环和上下文连续的风格参照，没有拷贝厂商代码。

## Fig / Sketch

对话底部可以选择 `.fig` 或 `.sketch` 查看和当前文档的差距，也可以追加导入、打开，或把当前文档导出成 Sketch 再比较往返。这是结构差距（页面、画板、文字），不是像素验收。

用户 Downloads 里的对照文件名写在 `frontend/design-client/src/design-ai/comparison-fixtures.ts`。把真实文件放到 `FUTUREOX_COMPARE_DIR` 或 `/cursor/stores/self/compare-fixtures` 后再比。仓库里已经有的同名文件（例如 `sections.fig`、`stacks_wrap.fig`、`corners.fig`、`structure.fig`）会直接用。没有字节的文件不会用假数据补上。超过 100MB 的 `test.sketch`、`拓扑素材.sketch` 不在这次传输里。
