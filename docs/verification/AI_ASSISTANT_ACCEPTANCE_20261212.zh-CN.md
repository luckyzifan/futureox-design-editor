# 文件内设计助手验收跟踪（#2566–#2599）

日期：2026-12-12
基线：`7e6c34ec1` + 本分支
平台：macOS arm64 开发机

## 本轮修复与自动化覆盖

| Issue | 范围 | 本轮改动 | 自动化证据 |
| --- | --- | --- | --- |
| #2566 | 画布旁 `⌘↵` 进入助手 | Figma 布局新增 `Mod+Enter` → 打开助手并聚焦输入框；Sketch 保持原 `Mod+Enter` 编辑选区；文本字段/对话框持有焦点时不触发；入口与 Esc 均不写文档 | `agent-assistant-issues-2566-2598.test.tsx`（2566） |
| #2568 | 跨文件会话隔离 | 会话记录带 `documentId`；切换文件保存旧文件会话并恢复/新建当前文件会话；历史列表只列当前文件 | 同上（2568） |
| #2569 | 显式只读提示 | 本机规则识别「只回答 / 不要修改 / 只需要答案 / read only」等，路由到只读 Critique，不产生工具调用 | `cargo test -p futureox-design-agent`：`skills::tests::an_explicit_read_only_request_never_routes_to_a_write_tool`、`assistant::tests::a_read_only_question_answers_without_tool_calls_even_when_it_mentions_modifying` |
| #2583 | 点名图层与选区冲突 | 唯一名称或 `(layer:<ID>)` 优先于选区；同名/未知引用 fail-closed，回复说明未写入；回复写出实际目标名 | `operations::tests::an_explicit_unique_layer_name_wins_over_the_current_selection`、`a_layer_reference_wins_over_a_same_name_lookalike_and_duplicates_fail_closed`、`an_unknown_layer_reference_fails_closed_without_writing` |
| #2588 | 页面行 AI 键盘入口 | 页面 AI 按钮始终 `tabIndex=0`，移除 `aria-hidden`；行 `:focus-within`/按钮 `:focus-visible` 显示 | `page-hover.test.tsx` |
| #2589 | 页面入口覆盖草稿 | 按页保存未发送草稿；页面入口只在空输入时预填，切回时恢复用户草稿；不清空会话 | `agent-assistant-issues-2566-2598.test.tsx`（2589） |
| #2590 | 规划/确认模式 | 本机规则路径也执行模式：规划只展示建议不提交 batch；确认弹窗列出目标与改动，取消/拒绝/关闭不写；自动照常单步撤销 | 同上（2590） |
| #2591 | 截图工具与 `/screenshot` | 改用共享产品 CPU 导出（`captureDesignPreview`），不再调用只存在于桌面桥的 `design_preview_capture`；有选区截图层，无选区截当前页；失败给出可读原因 | 同上（2591） |
| #2592 | 同文件历史 | 「新对话」先把已完成会话写入当前文件历史；会话栏按文件显示；重新打开面板可从历史恢复 | 同上（2592） |
| #2593 | 消息编辑重发 | 点击编辑只进入草稿并聚焦输入；发送前原对话保持；Esc 无损取消；提交后才切换重发结果 | 同上（2593） |
| #2596 | 弹出/停靠 | 同一已挂载面板通过 CSS 弹出为可拖动、可缩放的在编辑器浮动窗口，并可停靠回侧栏；聊天、未发送草稿、目标与选区引用不重发 | 同上（2596） |
| #2597 | 扩图与位图矢量 | 新增本机「按比例扩图」与「位图转可编辑矢量」；扩图只改图片画布比例并保留原像素，可撤销；矢量化输出独立矢量路径、颜色映射预览、取消与单步撤销；⌘K 与画布右键均可进入 | `image-operations.test.ts`、`agent-assistant-issues-2566-2598.test.tsx`（2597） |
| #2599 | 验收跟踪 | 本文件记录自动化覆盖与未运行范围 | — |

## 未运行 / 不声称的范围

- **真实 Electron GPU 实窗验收**：本轮只在开发机运行 TypeScript/Vitest、Rust 单元测试和契约脚本；没有在真实 Electron GPU 窗口重放 Figma/Sketch 双布局的全部交互。
- **#2597 生成式扩图**：本机扩图按目标比例扩展画布并保留原像素，新增区域为透明，不调用图片生成服务，也不声称内容感知补全。位图矢量化是本地颜色量化 + 轮廓描摹；复杂照片、渐变、半透明和抗锯齿边缘的质量未做人工验收。
- **#2596 独立 OS 窗口**：实现为编辑器内可拖动的浮动窗口，未创建第二个 Electron `BrowserWindow`；两份文件并行仍指同一窗口的文档标签切换。
- **#2599 继续验收项**：已配置模型下的停止/排队/并行任务/重试、授权图片连接下的生成与改图、文字语言/改写、批量替换、相似搜索、设计系统级 AI 操作、授权连接/外部 MCP/技能/网页搜索/跨文件检索、代码/插件/着色器/动画/Dev Mode/评论等用例均为 `NOT_RUN`。
- 截图产物来自产品 CPU 导出，不等同于屏幕 GPU 像素；验收只声称图层/页面 PNG 可附着，不声称显示像素一致。
