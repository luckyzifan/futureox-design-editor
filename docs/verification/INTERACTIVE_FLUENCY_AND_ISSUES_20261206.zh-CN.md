# 交互流畅度与存量 Issue 修复验证纪要（2026-12-06）

## 1. 修复的 GitHub Issues

- `#1833` / `#1835`：修复颜色浮层越界裁剪、`1000×640` 窗口下底部工具栏与右键菜单视口收敛，以及 Sketch 模式顶栏/右侧检查器对齐。
- `#1834` / `#1836`：补齐图层语义图标、Figma 模式组件紫色高亮、Tab / 右键焦点连续性与 Sketch 模式 `Esc` 文本提交。
- `#1789` / `#1791`：修复高倍率缩放下姿态叶子局部拼接、后缀依赖裁剪与 `111.sketch` `111-2` 在 Retina `200%` 下的内阴影坐标采样超限报错。
- `#1741`：补齐 `TextRun.features`（`toggledOnOTFeatures` / `toggledOffOTFeatures`）排版及 `.fig` 导入导出往返、`CONTENT_WIDTH` / `CONTENT_HEIGHT` 导出约束往返，以及 `jpeg` / `pdf` 导出预设的 schema 版本提升。

## 2. 默认零环境变量下的交互性能优化要点

1. **精确快路径默认启用与显式负向开关保留**：在 `frontend/design-client/src/kernel/render-flag-policy.ts` 及对应运行期入口中，将经过像素一致性验证的 38 项确定性快路径设为默认开启（保留 `=== '0'` 显式负向对照开关），不改变任何 PNG / 读回 / HDR / 软件参考渲染结果。
2. **多页设计系统与绑定文档的局部范围证明**：在 `local-edit-proof.ts`、`page-edit-scope.ts`、`translation-preview.ts`、`picking.ts` 与 `renderer.rs` 中，当 `designSystem` 未变且节点上的变量绑定/共享样式/模式已在当前快照收敛且与被编辑字段不相交时，保持单页/局部姿态与层级重排快路径，避免跨冷页面触发全量组件展开与布局计算。
3. **高倍率（`3200%`）模糊位图与局部瓦片修复**：在 `ProgressiveSurface.tsx` 修复 GPU 瓦片 `bytes` 空引用导致的局部修复回退，在 `zoom_support.rs` 收紧纯背景模糊叶子的输出边界判定，使 `3200%` 缩放下的大尺寸高斯模糊位图稳定命中一维可分离投影快路径。
4. **增量工作副本保存（`commitDelta`）**：在 `workspace-save-delta.ts`、`desktop-session.ts` 与 `design-desktop-backend` 中扩展节点增删/页面列表增量提交并复用已校验 SQLite 资源哈希指针，显著降低 `Cmd+S` 工作副本保存耗时。

## 3. 验证范围说明

- **仓库契约与单测**：
  - `node scripts/check-repo-contracts.mjs`
  - `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`
  - `bun run --cwd frontend/design-client test:render-contracts`
  - `bun run --cwd frontend/design-mcp test`
  - `bun run --cwd frontend/design-desktop test`
- **实机 Electron（macOS arm64 WebGPU，`--release`，零实验环境变量）**：
  - 对 `111.sketch`（`#1791` Retina `200%`）、`117.sketch`（`100%` 与 `3200%`）、`Figma-817-native-original.fig`（`9,403` 节点）、`01有料素材 (Copy).fig`（`20,082` 节点）、`uswds-design-kit-beta.fig`（`40,811` 节点）、`Figma Draw Playground (Community).fig`（`75.86 MB`）及 `test.sketch`（`228.10 MB`）在内的本地全部 50 个唯一 `.fig` / `.sketch` 样本逐一完成背景拖动、图层拖动、旋转、改层级、检查器编辑与保存实测，所有源文件 SHA-256 校验零改动。
- **平台/宿主边界诚实声明**：
  - 这次 macOS 未签名本地构建没有关闭发布验收：`#84` 是安装包上的外部 AI 客户端连接，`#85` 是正式 release 包的完整桌面流程（含签名公证），`#88` 是 release 组件与 notice 清单。
  - `#91` 与 `#131` 是覆盖索引。Windows 画布 GPU 冷启动的单独记录见 [2026-12-05](WINDOWS_GPU_COLD_START_20261205.zh-CN.md)。`#1696` 是本地 Mac 编辑器相对 Sketch 2026.4.1 的完整度跟踪。上述票的当前开关状态见 [2026-12-08 对账](ISSUE_131_COVERAGE_20261208.zh-CN.md)。
