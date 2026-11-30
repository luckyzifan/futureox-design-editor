# 2026-11-30 macOS arm64 SQLite 自动保存异常退出、写入故障与旧版迁移恢复验证

本报告记录 [#86](https://github.com/luckyzifan/futureox-design-editor/issues/86)（`[P2][存储] 自动保存的异常退出与存储失败恢复尚未闭合`）在 `futureox-design-desktop-backend` 上的源码加固与本机 `macOS arm64` 实测证据。渲染门槛 G0–G9 为 `NOT_APPLICABLE`；证据绑定与增量交付遵循 G6/G10。

## 验收范围与诚实边界（G6 / G10）

- **本轮已实测（`PASSED`）**：
  - 真实 Rust SQLite 工作区存储（`WorkspaceStore`）、恢复快照（`RecoveryStore`）、便携 `.fd` 原子写入（`storage`）与大型源会话检查点（`large_document`）。
  - 真实 `futureox-design-desktop-backend` 子进程在自动保存事务执行中被 `SIGKILL` 中断后的重开恢复、热回滚日志（hot `-journal`）与缺失 `-shm` 的 WAL 索引重建恢复、孤立预留暂存文件清理。
  - SQLite `PRAGMA max_page_count` 页配额耗尽（`SQLITE_FULL`）与 macOS 真实 `4 MiB HFS+` 挂载卷写满（`ENOSPC`）故障、只读目录/只读文件权限拒绝、损坏/符号链接暂存文件拦截（指向外部 `.sketch` / `.fig`）、`SQLITE_BUSY` 锁争用及空间/权限恢复后的同连接与重开续存。
  - 并发双写与陈旧 `expectedRevision` / 冲突 `mutationId` 的 CAS 保护与幂等重试回执重放。
  - 旧版 SQLite schema（`v1`～`v5` → `v6`）单事务原子升级、中途满盘或表冲突回滚保持旧 `user_version` 与历史数据不丢、排障后重试升级并继续自动保存。
  - 上述全部 4 类故障场景下外部原始 `.sketch` 与 `.fig` 文件字节与 SHA-256 100% 不变。
- **未在本轮执行（`NOT_RUN`）**：
  - macOS Apple Developer `codesign` + 公证正式签名发行版 `.dmg` / `.pkg` 安装包内的端到端 GUI 故障注入。
  - Windows Authenticode `.msi` / `.exe` 正式安装包故障注入。
  - Electron 渲染窗口 UI Toast 人工交互回放。
  - 因此正式安装包级 `releaseAcceptance` 按规范保持 `not_closed`，不以模拟与后端子进程实测冒充签名安装包 GUI 验收。

## 主机与构建基线

| 项 | 值 |
| --- | --- |
| 系统 | macOS 26.3（Build `25D125`），`Darwin 25.3.0 arm64` |
| Rust 工具链 | `rustc 1.99.1 (58cf8f9c3 2026-10-13)` |
| Node | `v24.12.0` |
| 基线提交（`origin/main`） | `d8ad121a3f49f35889673025af6ccfb6aa128015` |
| 工作分支 | `fix/sqlite-autosave-crash-failure-and-migration-recovery` |
| 并行构建约束 | `CARGO_BUILD_JOBS=2`，`--test-threads=2` |

## 本轮加固内容

1. **结构化错误诊断与状态区分（[lib.rs](../../design-studio/crates/design-desktop-backend/src/lib.rs)）**：
   - 为 `BackendError` 增加结构化故障分类 `kind()`、HTTP 等价状态码 `http_status()`、`retryable()` 与 `persisted()`（恒为 `false`），并在 IPC 错误响应 JSON 中输出 `code`、`kind`、`httpStatus`、`retryable`、`persisted: false`、`message`：
     - 存储空间/配额不足（`WORKSPACE_STORAGE_FULL` / `SOURCE_STORAGE_FULL` / `WORKSPACE_FULL` / `RECOVERY_LIMIT`）→ `insufficient_storage`（`507`）
     - CAS 版本或幂等键冲突（`WORKSPACE_CONFLICT` / `WORKSPACE_MUTATION_CONFLICT` / `CONFLICT`）→ `cas_conflict`（`409`）
     - 锁争用（`WORKSPACE_BUSY` / `BUSY`）→ `busy`（`503`，`retryable: true`）
     - 只读目标或过期目录授权（`READ_ONLY` / `STALE_DIRECTORY`）→ `permission_denied`（`403`）
     - 升级失败（`WORKSPACE_MIGRATION`）→ `schema_migration`（`500`）
     - 写入/打开失败（`WORKSPACE_WRITE_FAILED` / `SOURCE_WRITE_FAILED` / `IO_ERROR`）→ `io_error`（`500`）
   - 补齐跨平台满盘/配额系统错误码识别（POSIX `ENOSPC=28`、macOS `EDQUOT=69`、Linux `EDQUOT=122`、Windows `39/112`）。
2. **崩溃残留清理与热日志/WAL 重开恢复（[workspace.rs](../../design-studio/crates/design-desktop-backend/src/workspace.rs)、[workspace_reserve.rs](../../design-studio/crates/design-desktop-backend/src/workspace_reserve.rs)）**：
   - 修复崩溃留下热回滚日志（`-journal`）或缺失 `-shm` 的 `-wal` 时只读预检（`SQLITE_OPEN_READONLY`）因无法执行日志恢复而报错的问题：在验证文件头非未来版本（`user_version <= SCHEMA_VERSION`）且非异构文件后，允许在切换 `WAL` 与迁移前执行可写预检以完成原生原子回滚或 `-shm` 重建；只读目录仍保留原始 `SQLITE_READONLY_DIRECTORY` 诊断。
   - 重开预留文件改用专用暂存路径 `.workspace.sqlite3.reopen-space-v1.tmp` 原子硬链接发布，可写启动时自动清理上次 `SIGKILL` 遗留的孤立暂存文件；提交前校验已持有的预留句柄仍与磁盘目录项同 inode，若被外部移除则在可写时自动补齐。
   - 只读目录下首次创建工作区文件与 `SQLITE_CANTOPEN` 统一映射为 `WORKSPACE_WRITE_FAILED`（明确声明未写入且上一提交不变）；`begin_immediate` 同时兜底 `"within a transaction"` 残留事务深度并重连恢复。
3. **源检查点暂存防符号链接覆盖与孤立文件清理（[large_document.rs](../../design-studio/crates/design-desktop-backend/src/large_document.rs)）**：
   - `persist` 写入 `journal.next` 前通过 `symlink_metadata` 拒绝符号链接与非普通文件（防止 `File::create` 跟随符号链接截断外部 `.sketch` / `.fig` 原件），对上次崩溃遗留的普通半截 `journal.next` 先安全移除再以 `create_new(true)` 重建；会话恢复时清理孤立 `opening-material.next`。
4. **旧版 SQLite 原子迁移错误透传与外键校验（[automation.rs](../../design-studio/crates/design-desktop-backend/src/automation.rs)、[workspace.rs](../../design-studio/crates/design-desktop-backend/src/workspace.rs)）**：
   - 修复 `v1`～`v4` 升级步骤中 `automation::migrate` / `migrate_edits` 吞掉底层 SQLite 错误码导致满盘（`SQLITE_FULL`）被误报为 `WORKSPACE_MIGRATION` 的问题，确保满盘准确返回 `WORKSPACE_STORAGE_FULL`（`507`）。
   - 在迁移 `BEGIN IMMEDIATE` 事务提交前执行 `PRAGMA foreign_key_check`，任何异常整事务回滚，保持旧 `user_version` 与文档修订原样不变。

## 执行命令

```bash
export PATH="$HOME/.cargo/bin:$HOME/.bun/bin:/Users/Apple/.nvm/versions/node/v24.12.0/bin:$PATH"
export CARGO_BUILD_JOBS=2
cargo test --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-desktop-backend -- --test-threads=2
node --test frontend/design-desktop/test/autosave-recovery-acceptance.test.mjs
node frontend/design-desktop/scripts/accept-autosave-recovery.mjs
```

## 测试指标与故障矩阵结果

`cargo test --locked -p futureox-design-desktop-backend -- --test-threads=2` 全量通过（**227 passed，0 failed**）：

| 测试目标 | 通过 | 失败 | 忽略（基准/Linux tmpfs 专属） | 用时 |
| --- | ---: | ---: | ---: | ---: |
| `src/lib.rs` 单元测试 | 140 | 0 | 14 | 38.29s |
| `tests/autosave_crash_and_failure_recovery.rs`（新增端到端故障集） | 6 | 0 | 0 | 4.43s |
| `tests/autosave_failure_recovery.rs` | 12 | 0 | 6 | 0.43s |
| `tests/workspace.rs` | 15 | 0 | 0 | 2.47s |
| `tests/workspace_assets.rs` | 7 | 0 | 1 | 5.61s |
| `tests/desktop_files.rs` | 22 | 0 | 0 | 6.36s |
| `tests/automation.rs` | 13 | 0 | 0 | 0.42s |
| `tests/catalog.rs` | 7 | 0 | 0 | 5.30s |
| `tests/runtime_lifecycle.rs` | 5 | 0 | 0 | 5.35s |

新增集成测试 [autosave_crash_and_failure_recovery.rs](../../design-studio/crates/design-desktop-backend/tests/autosave_crash_and_failure_recovery.rs) 逐项验证：

| 场景 | 注入方式 | 验证结论 | 原件 SHA-256 |
| --- | --- | --- | --- |
| 保存中子进程崩溃（`SIGKILL`） | 外部锁挂起 `workspace.commit` 第 3 版并待 `desktopScheduling: running` 后 `SIGKILL` | 重开精确回到修订 2，无半截数据，孤立 `.reopen-space-v1.tmp` 自动清理，续存修订 3 成功 | `.sketch` / `.fig` 不变 |
| 热回滚日志与无 `-shm` WAL 恢复 | `DELETE` 模式刷盘产生真实 `-journal` 未提交页；`WAL` 模式移除 `-shm` | `WorkspaceStore::open` 自动回滚热日志 / 重建 `-shm`，重开最后已提交修订 | `.sketch` / `.fig` 不变 |
| 满盘与 SQLite 配额耗尽 | macOS `hdiutil` 挂载 `4 MiB HFS+` 写满至 0 字节 + `PRAGMA max_page_count` `SQLITE_FULL` | 返回 `WORKSPACE_STORAGE_FULL`（`insufficient_storage` / `507` / `persisted: false`），连续重试不卡死事务深度，修订 2 可读，释放空间后同连接提交修订 3 | `.sketch` / `.fig` 不变 |
| 权限拒绝、损坏/符号链接暂存、锁争用 | `0o555` 目录、`0o444` 文件、`journal.next` 符号链接指向 `.sketch`/`.fig`、移除预留 inode、`BEGIN IMMEDIATE` 锁争用 | 分别返回 `WORKSPACE_WRITE_FAILED`（`500`）、`READ_ONLY`（`403`）、`SOURCE_WRITE_FAILED`（`500`）、`WORKSPACE_BUSY`（`503`，`retryable: true`）；符号链接绝不截断原件；恢复后续存成功 | `.sketch` / `.fig` 不变 |
| CAS 并发冲突与幂等回执 | 双 `WorkspaceStore` 并发写同一修订、陈旧/空/未来修订号、复用 `mutationId` 改内容、相同请求重放 | 冲突均返回 `409 cas_conflict`，仅唯一胜出者推进修订，相同请求幂等返回原修订 | `.sketch` / `.fig` 不变 |
| 旧版 SQLite 升级迁移（`v1`→`v6`） | 构造含多文档、历史修订、嵌入字体与回执的 `v1` 库；注入中途表冲突与 `4 MiB` 满盘故障后排障重试 | 冲突返回 `WORKSPACE_MIGRATION` 且回滚至 `user_version=1`（0 残留表）；满盘返回 `WORKSPACE_STORAGE_FULL`（`507`）；排障后原子升至 `v6`，旧 `encoding=1` 与新 `encoding=2` 去重资源共存可读 | `.sketch` / `.fig` 不变 |

此外，`node --test frontend/design-desktop/test/autosave-recovery-acceptance.test.mjs`（12/12 通过）与 `accept-autosave-recovery.mjs`（22/22 既有恢复用例全部匹配通过，`releaseAcceptance: "not_closed"`）均验证通过。
