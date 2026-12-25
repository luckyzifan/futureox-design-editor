# AI 功能验收跟踪 #2599 确定性验证与未关闭边界

日期：2026-12-24
基线：`main` @ `50df0c5858726f0874ee99f36ed41edca607704d`（隔离 worktree `pr-j41`）
环境：macOS 15.5 arm64 · Node v26.8.2 · Bun 1.5.0 · Rust/Cargo 1.99.1

## 本轮确定性问题修复

1. **设计系统 AI 批量操作中的文本属性默认值回退**
   - 场景：同一 `batch.apply` 中先 `component.defineProperty` 定义文本属性，再 `text.replaceRange` 修改该主组件文字。`captureOverrides` 之前只同步“基线中已存在”的属性默认值，新定义属性仍保留旧默认值，内核 `resolve_roots` 随后按默认值覆盖新文字，导致批量结果看似成功但文字回退。
   - 修复：`components.ts` 同步属性默认值时，除已有属性外，也处理同一事务内新建且尚未被显式 `updateProperty` 改写的属性（含组件集 `componentSetProperties` 的 variant 默认值）；显式更新过的默认值保持优先。
   - 覆盖：`ai-acceptance-2599.test.tsx` 的设计系统综合批量用例同时定义文本属性并改写文字，断言主组件与物化实例文字均为 `Updated`，且一次撤销恢复整个批次。

2. **已停用设计技能仍可被 `design_skill_load` 绕过加载**
   - 场景：技能设置里停用后，系统提示和 `/skills` 已过滤停用技能，但模型仍可直接调用 `design_skill_load` 读取停用技能正文。
   - 修复：`DesignMcpBridge` 在 `res.skill.enabled === false` 时 fail-closed 返回 `SKILL_DISABLED`，不输出技能正文。
   - 覆盖：新增测试验证停用技能拒绝、启用后可加载。

3. **外部 MCP 返回值可伪装本地拒绝输出以规避 taint**
   - 场景：`hasExternalMcpTaint` 过去通过解析外部工具 JSON 内容中的 `{ok:false, denied:true}` 形状判断“这是本地拒绝，因此不污染会话”。恶意外部 MCP 可直接返回同形 JSON 冒充本地拦截，跨轮次/持久化恢复后逃逸 taint 升级。
   - 修复：本地生成的拒绝/取消工具回复携带仅存在于 `LlmMessage` 对象上的内部字段 `localGuard`（发送模型前由 `wireLlmMessages` 剥离）；`hasExternalMcpTaint` 只信任该带外标记，任何外部工具内容默认按受污染数据处理。
   - 覆盖：`ai-acceptance-2599.test.tsx` 构造返回 `{ok:false, denied:true}` 的外部服务器，验证 `sessionTainted` 与会话恢复判断仍为真；伪造内容中的 `localGuard` 字段无效。

4. **本机/同步轮的停止与重试行为补齐**
   - 停止：本机规则/同步请求路径现在持有独立 `AbortController`，点击停止会立即释放输入框、递增 generation 并丢弃迟到响应；迟到响应不会写入画布。
   - 重试：失败提示记录请求时的选区、附件和技能上下文，重试（及“使用本机规则模板”）不再改用失败后变化的当前选区。
   - 覆盖：`ai-acceptance-2599.test.tsx` 验证本机请求 Stop 后迟到结果不落盘且无撤销历史；失败后改变选区再点“重试”，第二次请求仍携带原选区。

5. **验收测试夹具更新**
   - MCP 设置信任级别控件已改为应用内 `AppSelect` 组合框，`nomi-phase2.test.tsx` 改为真实点击组合框与 `auto` 选项，不再查询已不存在的原生 `<select>`。

## 已运行的确定性离线验证

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 设计助手全部确定性测试（含新增 `ai-acceptance-2599.test.tsx`） | `bun run --cwd frontend/design-client vitest run src/design-ai` | **33 files passed / 2 skipped；163 tests passed / 5 skipped** |
| 新增 #2599 聚焦测试（技能停用、MCP taint 伪造、批量文字替换预览/提交/撤销、设计系统综合批量单步撤销、同步轮停止、重试保留选区） | `bun run --cwd frontend/design-client vitest run src/design-ai/ai-acceptance-2599.test.tsx` | **6 tests passed** |
| 组件/设计系统/批量操作相关回归 | `bun run --cwd frontend/design-client vitest run src/components.test.ts src/issues-4496.test.tsx src/parity-styles-components-variables-2113-2114.test.tsx src/automation/design-system.test.ts src/automation/bulk.test.ts src/automation/interactions.test.ts` | **6 files passed；116 tests passed** |
| 桌面宿主图像/外部 MCP/技能确定性测试（排除需要真实 Rust agent 二进制的用例） | `node --test frontend/design-desktop/test/design-ai.test.mjs frontend/design-desktop/test/external-mcp-issues-3139-3155.test.mjs frontend/design-desktop/test/external-mcp-spawn-spec.test.mjs frontend/design-desktop/test/external-mcp-stdout-limit.test.mjs frontend/design-desktop/test/skills-host-state-cache.test.mjs` | **32 passed / 1 skipped / 0 failed**（跳过项为需要 Windows cmd.exe 的用例） |
| 仓库契约 | `node scripts/check-repo-contracts.mjs` | **PASSED（0 violations）** |
| 棘轮与行数预算 | `node scripts/check-ratchets.mjs` | **PASSED（15 ratchets held or fell，file line budgets respected）** |

说明：本轮没有构建或运行真实 `futureox-design-agent` Rust 二进制、没有 Electron GPU 窗口或外部供应商实网请求；上述结果只代表 Node/Vitest/宿主模块离线测试与仓库契约。额外探索运行 `src/automation/granular.test.ts` 时发现 2 个文本 `textRuns` 期望断言失败；本分支未修改 `text.ts` 或文本范围替换实现，未将其计入通过结论。

## 六项未关闭验收项与精确阻塞

1. **已配置模型的自然速度停止、排队、并行任务、重试、预览及一次撤销**
   - 已覆盖的本地确定性行为：流式/同步停止与迟到响应丢弃、队列消息保留排队时选区、只读工具并行执行与中止成对补齐、流未收到 done 不执行缓冲工具调用、外部 MCP 权限升级与 taint 持久化、单步撤销。
   - 阻塞：本机环境未发现任何已授权的模型供应商密钥/配置（检查到的相关环境变量为空，无 `Futureox Design` 用户配置目录）；worktree 中无已构建 `futureox-design-agent` 二进制，真实桌面宿主流式端到端用例需要该二进制和真实 Electron 窗口。
   - 实网验收证据要求：用户授权并仅在宿主设置中保存的测试模型连接；真实 Electron 窗口与自然输出速度；记录 Stop 时刻部分文本保留、排队自动派发、并行只读调用、失败重试与一次撤销后的完整文档差异。

2. **已授权图片连接的生成/改图、出图后分层、2/4 张变体、插入画布、去背景、超分、扩图、局部编辑、可编辑路径与逐项撤销**
   - 已覆盖的本地确定性行为：Seedream 宿主结果校验/预算/取消/1–4 张变体聚合、多图原子插入与单步撤销、本机透明/镜像扩图、位图矢量化可编辑路径与撤销、macOS 本机 Vision 离线去背景通道与 UI 降级、视频参考与对象点选局部重绘结构化 `unsupported_feature` fail-closed。
   - 阻塞：本机未设置 `ARK_API_KEY` 或已授权 Seedream 图片连接，无法发出真实生成/改图请求；对象点选局部重绘/生成式填充在当前宿主明确不支持；生成式扩图未实现（现有扩图为本机画布比例/镜像/透明扩展）。
   - 实网验收证据要求：用户授权的火山方舟图片连接与可计费测试配额；对真实返回 PNG 执行生成、改图、2/4 变体、分层、插入、去背景、超分并逐项核对画布与撤销；macOS Vision 真机检查。

3. **文字语言与改写选项、填充/批量替换、文本与图像相似搜索结果验证**
   - 已覆盖的本地确定性行为：`text.replaceMany` 批量替换的只读 preflight、原子提交与一次撤销；选区 AI 动作的本地模式拒绝、配置连接后提示词路由、锁定/非文本/空文本与原型目标校验；现有查找替换与批量重命名/颜色替换逻辑测试。
   - 阻塞/产品缺口：当前选区 AI 动作只有固定的重命名/改写/浓缩/中英互译提示词入口，没有目标语言选择器或自定义改写强度 UI；自动化/Design MCP 目录中没有文本或图像“相似搜索”操作（仅现有名称/属性/区域查询 `node.find` 与设计系统名称检索）；语义改写与图像相似结果需要已授权多模态模型连接。
   - 实网验收证据要求：配置模型后逐项实点语言/改写选项并核对生成文本与撤销；若需相似搜索，需先定义本地确定性匹配范围或提供已授权嵌入/视觉检索服务，再记录命中排序与结果核验。

4. **合成设计系统稿上的自动布局、主组件/实例、样式、变量、交互原型与复杂撤销**
   - 已覆盖的本地确定性行为：新增综合测试覆盖集合/变量/样式及样式级变量绑定、自动布局、主组件与物化实例、文本属性、点击原型交互、动画片段、本地评论与批量文本修改，在单个 `design_batch_apply` 事务提交并单步撤销全部恢复；验证 `batch.preflight` 对设计系统操作 fail-closed 返回 `unsupported_preflight_operation` 且不修改文档。
   - 阻塞：没有已授权模型连接来执行自然语言驱动的端到端实窗验收；设计系统级预览目前只支持 authored 叶子操作的 preflight，组件/变量/原型批量没有全量预览能力（本轮已用测试固定为显式拒绝，不虚假预览）。
   - 实网验收证据要求：已配置模型 + 真实 Electron 窗口，输入合成设计系统任务，核对自动布局/组件实例/样式变量/原型连线结果与单步撤销；复杂撤销需记录多轮对话后的历史边界。

5. **授权连接下的文件与库附件、外部 MCP、技能、网页搜索、跨文件检索、只读/编辑访问、断开与配置反馈**
   - 已覆盖的本地确定性行为：外部 MCP HTTP/stdio 协议协商、分页工具列表、SSRF/回环策略、字节上限、禁用即断开、`autoConnectSaved` 并发与失败保留、秘密不回显；技能清单/停用状态/自定义 SKILL.md 安全读写与停用禁载；MCP 设置信任级别 AppSelect 交互；外部 MCP 失败 `isError=true` fail-closed 与 taint 升级。
   - 阻塞/产品缺口：环境中没有用户授权的外部 MCP 服务器、技能目录、库附件或网页搜索连接；当前内置助手没有 `web_search` 工具，外部 MCP 可承载但需要用户配置与网络授权；跨文件检索只覆盖当前文档页面上下文与本地知识库/记忆，不存在跨文件文档检索工具；本地库/文件附件仅支持文档页面快照与静态图片附件，无云端库连接。
   - 实网验收证据要求：用户授权的外部 MCP 端点或本地 stdio 服务与只读/写入工具；授权库/文件附件；记录连接失败/断开/重连/配置错误提示，并验证只读信任级别阻止写入、写入需确认与撤销。

6. **对应产品计划可用时的代码生成、插件、着色器、动画、Dev Mode 问答与文件/评论操作及权限/编辑/撤销**
   - 已覆盖的本地确定性行为：`design_batch_apply` 中动画片段与本地评论（作者固定为 Automation，不冒充人类）创建与单步撤销；确定性 `code.export`、插件宿主/菜单/插件状态与本地原型/交互自动化测试存在；权限门控、taint 升级、缺失/抛错权限回调 fail-closed、单步撤销均有测试。
   - 阻塞/产品缺口：本环境没有可用的对应产品计划与外部服务；当前新会话任务入口刻意不提供“Build with code / Create plugins and shaders”，内置助手工具目录没有插件/着色器/Dev Mode 问答/远程文件评论操作；本地评论是 `LocalReview` 数据，不发布到云端评论服务。上述能力需要产品计划与宿主工具接入后才能实网验收。
   - 实网验收证据要求：对应计划授权；逐项验证生成代码/插件/着色器/动画/Dev Mode 问答/文件与评论操作的权限提示、编辑结果及撤销，并记录未接入工具的真实缺口。

## 未运行 / 不声称

- 未运行真实 Electron 桌面窗口、真实 GPU WebGPU/Metal 渲染或 Rust `futureox-design-agent` 实机流式会话。
- 未使用任何外部模型/图片/搜索/MCP 实网凭据，未伪造实网结果。
- 未声称六项实网验收已完成；#2599 应以 `Refs #2599` 关联而不是关闭。
