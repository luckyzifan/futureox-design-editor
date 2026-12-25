# AI 深度样式与 Sketch/Figma 对齐验证

日期：2026-12-20
基线：`origin/main` `b4a35c3f6` + `feat/style-api-parity-1221`
平台：macOS arm64 开发机

## 分析结论（源码静态核验）

- **已对齐的 AI/设计系统路径**：本地设计助手与 MCP 通过 `OperationBackend` 共享 `design_*` 语义操作；`style.list/get/create/update/delete/apply/unapply` 已覆盖 paint/text/effect 共享样式；Figma 兼容层已有 `get_variable_defs`、`get_libraries`、`search_design_system`。
- **本轮补齐前的深度样式缺口**：
  1. 自动化/MCP/AI 的 `style.create/list` 与 `style.apply/unapply` 不接受 `grid`/`layoutGrids`，布局网格样式只存在于图层面板与 Figma 插件私有数据，AI 无法创建、绑定或读取统一网格样式。
  2. 共享样式没有可用的样式级变量绑定操作（UI 可写 `style.bindings`，但 AI/MCP 不能原子修改，变量删除/校验路径也未覆盖样式绑定）。
  3. Figma 插件宿主的 `createGridStyle`、`getLocalGridStyles`、`styleById` 与 `FrameNode.gridStyleId` 写入文档插件数据而不是 `designSystem.styles`/`styleRefs.layoutGrids`，与原生渲染、检查器、自动化和 AI 样式目录割裂；paint/text/effect 样式描述也被忽略。
  4. Figma 兼容 `get_variable_defs` 只展开共享 paint 样式的可见纯色字面量，遗漏文本/效果样式及描边/效果/渐变槽位上的样式级变量；内置助手 `get_variable_defs` 也未展开样式绑定。
  5. 插件网格样式绑定仅接受非负整数；布局网格模型上限为 64 列/行，插件此前校验到 1000。

## 本轮实现

- **共享样式操作（AI + MCP + 自动化共用）**：`style.list/create/update` 接受 `paint|text|effect|grid` 和可选 `bindings`；`style.apply/unapply` 支持 `layoutGrids`（仅 frame，应用时移除互斥的单值 `layoutGrid`）；校验布局网格数组与数量上限并提升 schema 12。
- **样式级变量绑定**：新增 `style.bindVariable` / `style.unbindVariable`，按内核的样式类型路径和变量类型规则校验；`style.update({ bindings: {} })` 可清空；`validateDesignSystemDocument` 校验悬空引用/类型不匹配；`variable.delete` 与 UI `variableReferences` 均阻止删除仍被样式绑定的变量。
- **Figma 插件网格样式统一**：`figma.createGridStyle`、`getLocalGridStyles`、`getStyleById`、`FrameNode.gridStyleId` 读写 `designSystem.styles`（kind `grid`）与 `styleRefs.layoutGrids`；Figma 插件布局网格与内核 `LayoutGrid` 双向转换（列/行/均匀网格、对齐、颜色与透明度）；保留旧插件数据网格样式读取/删除兼容；`layoutGrids` 仅可绑定画框。
- **样式描述持久化**：Figma 样式 `description`（paint/text/effect/grid）存入文档插件数据扩展并随文档保存、撤销与插件重开保留，删除样式时清理。
- **AI/MCP 深度样式读取**：内置助手 `get_variable_defs` 展开引用共享样式的变量绑定与别名链；Figma 兼容 `get_variable_defs` 展开 paint 填充/描边/效果、text 与 effect 样式上的活跃且非节点覆盖的字面量绑定，并识别 `grid` 样式引用；内置助手节点摘要包含 `styleRefs`、效果种类与布局网格计数；确认摘要支持 `style.*` 操作。
- **助手提示与文档**：内置系统提示补充深度样式工具流程；更新 `docs/FIGMA_PLUGIN_HOST_V1.md`、`docs/FIGMA_MCP_FACADE.md`、`docs/FEATURE_PARITY_FIGMA_SKETCH_20261209.zh-CN.md` 与插件覆盖说明。

## 实际运行的离线验证

- `bun run --cwd frontend/design-client vitest run src/plugins/rich-host src/automation/design-system.test.ts src/variable-editing.test.ts src/design-ai/deep-style-ai.test.ts src/design-ai/mcp-agent-nomi.test.tsx src/parity-styles-components-variables-2113-2114.test.tsx`：33 files / 353 tests passed。
- `bun run --cwd frontend/design-mcp test`：246 tests passed（包含新增共享样式变量绑定测试）。
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：28 tests passed。
- `node scripts/check-repo-contracts.mjs`：通过。
- `node scripts/check-ratchets.mjs`：15 ratchets held or fell，file line budgets respected。
- `bun run --cwd frontend/design-client test:render-contracts`：125 tests passed。
- `bun run --cwd frontend/design-client typecheck`：本 PR 改动文件无错误；命令仅报告工作树初始生成 WASM 绑定落后于 `origin/main` 内核源码导致的既有错误（`src/kernel/graph.ts` 与 `src/kernel/transform-delta.test.ts` 缺少 `GraphApi.transform_base_revision` / `apply_transform_delta`）。本工作树完整 `build:kernel` 重建两次在 shell 超时内停在 Rust 编译阶段，未获得新的 WASM 绑定；未在本地完成全量类型检查通过与内核重生成。

## 未运行 / 不声称

- 未在真实 Electron 窗口、Sketch 或 Figma 原生应用中交互验收；上述结论来自离线 QuickJS/Node/Vitest/TypeScript/契约脚本。
- 未验证真实 GPU 渲染、Windows/Linux 实机或安装包。
- 未实现团队/云端库样式、Figma cloud style key 导入/导出或协作服务；这些仍按纯本地离线客户端边界保持显式不支持。
- AI 视频参考、对象点选重绘/生成式填充等既有缺口不在本轮范围；图生图/生图 UI 可达性等既有验收项仍为 `NOT_RUN`。
