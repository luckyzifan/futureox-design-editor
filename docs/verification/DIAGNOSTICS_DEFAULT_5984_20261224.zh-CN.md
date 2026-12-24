# 本地诊断默认关闭、权限/原子导出、宿主警告级别与 GPU 面板错误收敛验证（#5984）

- **日期**：2026-12-24
- **分支**：`fix/diagnostics-default-5984-1224`（基于 `origin/main` `59c464799`）
- **关联 Issue**：Closes #5984

## 1. 改动摘要

1. **诊断默认关闭**：`host-error-log.mjs` 仅在显式 `CORE_HOST_ERROR_LOG=1`（受信任宿主配置）时触发 `onRecord`；`main.mjs` 的 `writeHostDiagnostic`、`diagnostics-read`/`diagnostics-write` 同样受该开关门控，未开启时不创建 `diagnostics/local-errors-v1.json`。渲染端错误仅保留在会话内存，不再自动落盘。
2. **权限、符号链接与原子导出**：`diagnostic-file.mjs` 对诊断目录/文件强制 `0o700`/`0o600`（旧权限收紧、非属主失败关闭），拒绝目录/文件/导出目标符号链接；读写串行化（读取等待在途写入）。`host-error-log.mjs` 也拒绝指向符号链接或非常规文件的已有目标。导出改为 `writeDiagnosticExport`：`parseDiagnosticExport` 保留 `exportedAt`、清洗记录，`writeFileAtomic` 临时文件+`fsync`+原子重命名并设 `0o600`。
3. **警告级别统一**：新增 `normalizeDiagnosticSeverity`，把宿主/客户端输入的 `warn` 统一为 `warning`（`sanitizeDiagnostic`、`main.mjs` 的 `onRecord`、`LocalDiagnosticsPanel` 展示）；宿主 40 项警告不再全部归为 `error`。
4. **GPU 内存面板**：不再把 `String(worker.reason)` 渲染到 DOM；改为受控枚举 `timeout`/`unavailable`/`failed` 及静态中英文文案；每秒轮询增加在途互斥锁，避免慢查询重叠。
5. **重复记录与筛选状态**：主机推送给渲染端的诊断行沿用原 `requestId`，存储按 `requestId` 去重（写入与初始读取合并均去重）；主机在渲染端可用时不再直接写盘，渲染进程崩溃/未捕获异常等直接落盘路径保持可用。清空日志同步重置搜索、级别、模块和错误码筛选。

## 2. 测试与验证范围（macOS arm64）

已运行并通过：

- 基线（未改动 `origin/main` 的既有定向用例）：
  - `node --test frontend/design-desktop/test/host-error-log.test.mjs frontend/design-desktop/test/diagnostic-store.test.mjs frontend/design-desktop/test/security-and-diagnostics-properties.test.mjs`：24 通过 / 0 失败
  - `node --test --test-name-pattern="diagnostics fixed-path" frontend/design-desktop/test/main.test.mjs`：1 通过 / 0 失败
  - `cd frontend/design-client && bun run test --maxWorkers=1 src/LocalDiagnosticsPanel.test.tsx`：1 通过 / 0 失败
  - `cd frontend/design-client && bun run test --maxWorkers=1 src/electron-ui-ai-inspector-contrast-menus-2795-2799.test.tsx -t "2797.1"`：2 通过 / 21 过滤跳过 / 0 失败
- 修复后：
  - `node --test frontend/design-desktop/test/host-error-log.test.mjs frontend/design-desktop/test/diagnostic-store.test.mjs frontend/design-desktop/test/security-and-diagnostics-properties.test.mjs frontend/design-desktop/test/qa-host-log-transient-5436.test.mjs frontend/design-desktop/test/preload.test.mjs frontend/design-desktop/test/plugin-host-5016-5018.test.mjs`：93 通过 / 0 失败
  - `node --test frontend/design-desktop/test/main.test.mjs`：125 通过 / 0 失败（含新增默认不落盘、显式开启后警告级别/权限/无重复推送、导出保留 `exportedAt`/原子/拒绝符号链接 4 项）
  - `bun run --cwd frontend/design-desktop build:host`：209 个宿主模块语法检查通过
  - `cd frontend/design-client && bun run test --maxWorkers=1 src/GpuMemoryPanel.test.tsx src/LocalDiagnosticsPanel.test.tsx src/local-diagnostics.test.ts src/english-chrome-mounted-205.test.tsx`：8 通过 / 0 失败（含 GPU 错误脱敏与轮询互斥、清空后筛选重置及新记录可见）
  - `cd frontend/design-client && bun run test --maxWorkers=1 src/settings-linux-3308-3369.test.tsx -t "3350"`：1 通过 / 6 过滤跳过 / 0 失败
  - `cd frontend/design-client && bun x tsc --noEmit`：通过
  - `node scripts/check-repo-contracts.mjs`：通过（0 violations）
  - `node scripts/check-ratchets.mjs`：15 项 ratchet 全部 held，文件行数预算通过（`main.mjs` 保持 3350 行）
- 新增回归测试位于 `host-error-log.test.mjs`、`diagnostic-store.test.mjs`、`main.test.mjs`、`GpuMemoryPanel.test.tsx`、`LocalDiagnosticsPanel.test.tsx`，全部使用临时目录与测试替身，不接触真实用户目录。

## 3. 未验证范围

- 未在真实 Electron 窗口中重新执行完整打包版的 `<userData>/diagnostics/local-errors-v1.json` 实盘/权限/符号链接验收；以上为 Node 宿主模块、`main.mjs` 仿真宿主与 jsdom 组件测试结果。
- 未验证 Windows 与 Linux 上的实际文件权限位、符号链接行为和导出路径语义（相关断言仅在非 win32 平台执行）。
- 未在真实 GPU/渲染线程中验证 `GpuMemoryPanel` 的错误分类与轮询在途互斥；组件测试使用 mock kernel client 与假时钟。
- 未做 Rust 改动，未运行完整桌面测试全集、Electron 整窗、GPU 或真实文档验收。
