# 2026-12-24 打印 PDF 同名覆盖确认走应用内消息框（#5828 路径 A）

## 改动

- `frontend/design-desktop/src/window-integration.mjs`（502 行）：`runHostPrint` 新增宿主拥有的 `messageBox` 参数；PDF 保存自动追加 `.pdf` 与已有文件冲突时的覆盖确认改走 `messageBox.showMessageBox`；未装配 `messageBox` 时失败关闭，返回结构化 `{ status: 'error', code: 'PRINT_PDF_EXTENSION' }`，任何路径都不再触达 OS 原生 `dialog.showMessageBox`。
- `frontend/design-desktop/src/main.mjs`（行数预算冻结在 3350 行）：`print-document` 处理器把 `messageBox: hostMessageBox` 并入既有 `dialog: fileDialog` 同一行，等行数改动，改前改后 `wc -l` 均为 3350；`node scripts/check-ratchets.mjs` 确认 held。
- 既有测试夹具更新：`frontend/design-desktop/test/issue-5434-native-dialogs.test.mjs` 的「print PDF appends .pdf … asks before replacing an appended target」把 `showMessageBox` 桩从注入 `dialog` 移到新 `messageBox` 参数；断言不变（先询问、拒绝→cancelled 不替换、确认→替换成功）。行为变化是有意的：原生弹窗正是 #5828 要求消除的缺陷（#5436/#5450 已迁移其余调用点，此处为遗漏路径）。

## 测得的证据

- 新增 `frontend/design-desktop/test/host-print-message-box-5828.test.mjs` 3 例，在未改动 `main`（`59c464799`）上全部失败、改动后全部通过：
  1. 覆盖确认走宿主消息框、注入的原生 `dialog.showMessageBox` 桩零调用；拒绝→`cancelled`、确认→`ok` 且文件字节确实被替换（夹具预置不同字节）。
  2. 无宿主消息框时失败关闭：`PRINT_PDF_EXTENSION` 结构化错误，即使 `dialog` 上存在 `showMessageBox` 也不调用。
  3. 源码级断言：`window-integration.mjs` 不含 `dialog.showMessageBox` 调用点、`main.mjs` 的 `print-document` 装配包含 `messageBox: hostMessageBox`（把 #5436 的「无原生 showMessageBox」源码清单覆盖到此前遗漏的 `window-integration.mjs`）。

## 命令与结果

- `node --test frontend/design-desktop/test/host-print-message-box-5828.test.mjs`：main 3 失败 → 改后 3 通过。
- 打印相关定向测试（`issue-5434` / `host-print-message-box-5828` / `print-window-integration-2164` / `r5-print-clipboard-large-desktop-4576-4580` / `app-message-dialog-5436`）：27 通过 / 0 失败。
- `(cd frontend/design-desktop && bun run build:host)`：通过（209 个宿主模块语法检查），基线与改后均通过。
- `(cd frontend/design-desktop && bun run test)`（整体）：
  - 未改动 main 基线：1619 测试，1591 通过 / 9 失败 / 17 跳过；9 个失败全部是 live Rust design-agent / provider 连接类（需要真实 Rust sidecar 与端口环境）。
  - 改后：失败集合与基线完全一致（9 个同名失败），无新增失败。
- `node scripts/check-repo-contracts.mjs`：通过。
- `node scripts/check-ratchets.mjs`：通过（`main.mjs` 3350 行预算 held）。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`：通过。

## 未验证范围

- 未在 macOS 实窗 Electron 里手动走「文件 > 打印… → 存为 PDF → 同名覆盖」路径做端到端确认；本验证为 Node 级宿主测试 + 源码断言。
- 未验证 Linux/Windows。
- #5828 路径 B（打印 HTML 校验对 `on...=` 文本误杀，如 `Online=1`）未纳入本次改动：开放中的 PR #5947 已认领 `window-integration.mjs` 的 `hasForbiddenPrintHtml` 校验修改；为避免同文件冲突，本 PR 只处理路径 A，两 PR 合并后需一并复核路径 B 的反向测试（真有 `<script>`/`onerror=` 注入仍拒绝）。
