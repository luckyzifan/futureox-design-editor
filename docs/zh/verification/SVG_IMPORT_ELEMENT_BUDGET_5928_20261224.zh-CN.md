# SVG 导入 XML 元素预算与逻辑图层容量拆分 · 2026-12-24

**结论**　基于 `origin/main` `59c464799` 的隔离分支 `fix/svg-import-5928-1224`，#5928 中 `import-svg-core.ts` 把 `<tspan>`、辅助 `<g>` 与真实设计图层混算在同一硬编码 `20000` 计数内的问题已修复：现在分别按受信任宿主文档容量派生 XML 元素解析/遍历预算与产出的逻辑设计节点预算，错误信息包含实际数量与上限，并保留 `depth > 64`、超大文档容量熔断和失败关闭行为。本轮仅做定向 Vitest、类型检查、仓库契约与 ratchet，未在 Electron 实窗、真实白板文件或其他平台验收。

## 根因

- `frontend/design-client/src/import-svg-core.ts` 的原 `admitElement()` 将每次访问的 XML 元素（含不产生独立图层的 `<tspan>` 与辅助 `<g>`）累计到硬编码的 `20000`，同时 strict artifact 预检也有独立硬编码 `20000`；真实白板 SVG 有 49,992 个 XML 元素（10,000 图形 + 10,000 `<text>` + 19,990 `<tspan>`、深度 4、约 20,002 个逻辑图层），在到达逻辑图层前即被拒绝。
- 原错误信息只有 `SVG 节点或层级超限`，不含实际元素/图层数量与预算值；上限也未与宿主 `documentCapacity()` / 文档节点容量（`memoryBytes / 4096`）对齐。

## 改动

- [`frontend/design-client/src/import-svg-core.ts`](../../frontend/design-client/src/import-svg-core.ts)
  - 从受信任宿主 `documentCapacity().nodeCount` 派生两个独立预算：`maxDesignNodes = nodeCount`（产出的逻辑设计节点），`maxXmlElements = nodeCount * 2`（XML 解析/遍历守卫，允许内联 `<tspan>`、`<defs>`、辅助容器等非独立图层元素；不读取文档或调用方可变字段）。
  - 解析后立即用 DOM 实际元素数（含根 `<svg>`）检查 XML 预算；`admitElement()` 继续按遍历访问次数和深度检查，防止重复 `<use>`/文本子树绕过；原 strictTree 预检改用同一 XML 预算并保留旧英文错误前缀。
  - 所有 `doc.nodes[...]` 写入改为 `storeNode()` 增量检查，超过宿主逻辑节点容量立即失败关闭，错误包含实际数与本会话容量上限。
  - 深度 >64 与 XML 预算错误包含实际值/上限；保留原 `SVG 节点或层级超限` 前缀与 `SVG artifact node/depth budget exceeded` 前缀。
- [`frontend/design-client/src/import-svg-artifact.ts`](../../frontend/design-client/src/import-svg-artifact.ts)
  - 将 artifact 导入字节/字体预算从模块加载时固定值改为调用时读取 `resourceLimits()`（保留导出常量），使测试/启动后固定的小宿主容量也走同一策略并通过核心预算校验。
- 测试调整：
  - [`frontend/design-client/src/automation/svg-editable-text.test.ts`](../../frontend/design-client/src/automation/svg-editable-text.test.ts)：保留 64/65 深度与可编辑文本子节点深度断言；更新与 issue 冲突的 20,000 `<tspan>` 拒绝断言为宿主容量内可成功导入。
  - [`frontend/design-client/src/import-svg-artifact.test.ts`](../../frontend/design-client/src/import-svg-artifact.test.ts)：移除与旧 20,000 XML 硬上限绑定的 `<g/>`×20,000 负例（元素/图层预算改由新回归用固定小宿主容量验证）。
- 新增回归：
  - [`frontend/design-client/src/import-svg-element-budget-5928.test.ts`](../../frontend/design-client/src/import-svg-element-budget-5928.test.ts)：固定 4 MiB 宿主容量（`nodeCount=1024`、XML 上限 `2048`）下验证 XML 元素超限、逻辑图层容量边界、`importSvgArtifact` 容量熔断、64/65 深度（普通与 strictTree）、strictTree 预检以及重复 `<use>` 遍历预算；断言错误包含实际数量与上限。
  - [`frontend/design-client/src/import-svg-whiteboard-elements-5928.test.ts`](../../frontend/design-client/src/import-svg-whiteboard-elements-5928.test.ts)：合成精确 49,992 元素（`svg` 1 + `g` 1 + 10,000 `rect` + 10,000 `text` + 19,990 `tspan`、DOM 深度 ≤4）的白板 SVG，断言导入并 `validateDocument` 成功，得到 10,000 矩形 + 10,000 文本 + 2 容器 = 20,002 个逻辑图层。

## 验证（均在 worktree，`--maxWorkers=1`，一次一个重命令）

- 修改前基线：`bun run test --maxWorkers=1 src/import-svg-element-budget-5928.test.ts src/import-svg-whiteboard-elements-5928.test.ts` → **5 failed**（2 文件）：4 个新预算/诊断断言 + 白板合成用例在 `import-svg-core.ts:518` 抛 `SVG 节点或层级超限`（复现 #5928）。
- 修复后新回归：同一命令 → **2 files / 5 tests passed**。
- 修改后的既有导入测试：`bun run test --maxWorkers=1 src/automation/svg-editable-text.test.ts src/import-svg-artifact.test.ts` → **2 files / 15 tests passed**。
- 导入相关集合（20 文件：上述 4 个 + 既有 `import-svg-*`、`automation/svg-import.test.ts`、`automation/svg-font-embedding.test.ts`、`boundary-guards-comprehensive.test.ts`）→ **19 files / 171 tests passed，1 failed**；失败为 `src/import-svg-compatibility.test.ts > native numeric errors reject before returning a document; existing safety/feature diagnostics remain explicit`（第 193 行，`<style/>` 空样式未抛错），已在未修改的 `origin/main` 上单独复跑同一文件得到相同 1 failed / 36 passed，属既有失败，与本次改动无关。
- `cd frontend/design-client && bun x tsc --noEmit` → **通过**（exit 0）。
- `node scripts/check-repo-contracts.mjs` → **PASSED**（0 violations）。
- `node scripts/check-ratchets.mjs` → **PASSED**（15 ratchets held or fell；`import-svg-core.ts` 2,836 行，低于 3,000 行预算）。
- 基线对比说明：新增回归在未改动 main 上 5/5 失败；既有导入集合失败集合在 main 与修复后相同（仅上述预存 `<style/>` 失败）。

## 未验证 / 边界

- 未使用 issue 中作者机器上的真实 3.7 MiB `whiteboard-1791354665670.svg`（不在本机），只用等元素数/等逻辑图层数的合成 SVG 验证；未验证真实文件具体文本/样式全部导入外观。
- 未在真实 Electron 窗口、Electron import worker、GPU、Linux/Windows 上运行；未做真实白板渲染像素对照或性能计时。
- 未修改或重建 Rust/WASM；本次只改客户端 TypeScript 导入路径与测试/文档。
