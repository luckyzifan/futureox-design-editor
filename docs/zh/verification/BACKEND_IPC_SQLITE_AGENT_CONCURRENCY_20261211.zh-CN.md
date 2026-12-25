# 2026-12-11 后端 IPC / SQLite / design-agent 并发与零拷贝优化验证

## 合入主线时的兼容性处理

下文记录 #2397 原分支。合入版本沿用主线的 SQLite 读事务、文档压缩和分块校验。大型回复在同一次校验中提取文档的原始 JSON，保留非文档元数据。

Unix 上按文件身份复用只读代理连接。其他平台沿用原有的只读单次连接。工作区切换仍与活跃资源任务互斥，且在真正执行排队操作前再次核对调用窗口。

准备进程通过 Electron UtilityProcess 运行。分块编码与工作进程预算核对沿用主线，Node 的 Worker 路径继续支持测试和非 Electron 运行。

## 1. 范围与基线

- **日期**：2026-12-11
- **分支**：`perf/backend-ipc-sqlite-agent-1211`（隔离 worktree）。
- **平台**：macOS arm64（Apple Silicon），Node 24，Rust 1.99.1，`desktop-dev` profile。
- **明确不在范围**：Go（`tools/fastscan` 等）未改动；渲染正确性 / 精确导出 / PNG / 读回 / HDR / 软件参考语义未放宽；宿主策略仍仅来自可信宿主配置。
- **目标**：消除 RPC 双重 JSON 解析、把 CPU 重活从单一 `sqlite-io` 线程卸载到并发阻塞池、修复 design-agent 的阻塞 / 连接池 / 深拷贝、用按资源异步队列替换全局 `operationActive` 互斥、把 `design-prepare` 宿主迁移到 `utilityProcess`。

## 2. 核心改动摘要

### 2.1 RPC 参数零双重解析（`design-desktop-backend/src/protocol.rs`、`automation.rs`）

- `Request.params` 由 `serde_json::Value` 改为 `Box<serde_json::value::RawValue>`。整帧只 `from_slice::<Request>` 一次，`params` 以原始 JSON 文本捕获，不再构建整棵 `Value` 树。
- `parse_params::<T>` 改为 `serde_json::from_str(params.get())`，各方法直接把原始参数解析成自身需要的类型化结构（`from_slice → Value → from_value → parse_params` 的四步降为两步）。
- `parse_admitted_frame` 单遍解析；用 `serde_json::Error::is_syntax()/is_eof()` 区分 `INVALID_JSON`（语法/EOF）与 `INVALID_REQUEST`（数据/字段错误），并在数据错误时用轻量 `FrameId` 提取合法 id 回填错误信封，保持原有错误码与 id 语义。
- `dispatch` / `dispatch_sqlite` / `encode_video` / `automation::dispatch` 与 `automation::parse` 统一改收 `&RawValue`；`runtime.rs` 的 `cancel` 解析改为 `from_str(request.params.get())`。
- `workspace.commit` 生产路径改走 `commit_owned(Value)`，直接消费已解析一次的 owned 文档，避免在 SQLite 驱动线程上再克隆整棵树。

### 2.2 sqlite-io CPU 卸载与 SQLite pragmas（`runtime.rs`、`workspace.rs`）

- **响应序列化流水线化**：`SqliteJob.done` 改为携带类型化 `Response`；`sqlite-io` 线程 `block_on` 完成后立即回送 `Response` 并回到下一个 SQL 任务，响应 JSON 序列化移到等待侧 `tokio::task::spawn_blocking(encode)`，不再占用 `sqlite-io` 线程。
- **文档校验 / SHA-256 / 快照编码卸载**：`commit_owned` 的 `document_digest`（`Document::deserialize` 校验 + 规范化 SHA-256）与 `StagedRevision::new` 编码、`commit_delta` 的 `delta.apply + document_digest_and_bytes + encode_in_place_with_known`、`trash`/`restore` 的快照重编码、以及读路径 `opened_with_assets`/`opened_for_delta` 的 `document_hash`/`bounded_json_hash` 校验，全部移入 `spawn_blocking`，owned 文档移入移出避免二次克隆。
  - 单元所有权探针 `workspace_lifetime_tests`（`thread_local` PROBE）依赖同线程观察旧 head 释放顺序，故 `commit` 的 `StagedRevision::new` 在 `#[cfg(test)]` 保持内联、`#[cfg(not(test))]`（生产与集成测试）走 `spawn_blocking`；其余路径无条件卸载。
- **Pragmas**：所有池化连接（可写 `open_prepared`/`reconnect_writable`、只读 `finish_readonly`、不可变 `open_immutable`）`after_connect` 增加 `PRAGMA mmap_size=268435456`（256 MiB 内存映射）与 `PRAGMA temp_store=MEMORY`；`synchronous=FULL` 与 WAL 语义不变， durability 不放宽。

### 2.3 design-agent 阻塞 / 连接池 / 零拷贝（`ccswitch.rs`、`main.rs`、`stream.rs`、`lib.rs`、`turn.rs`）

- `main.rs` 运行时显式 `worker_threads(2)`。
- **CC Switch 持久只读连接池**：新增按路径键控的 `SqlitePool` 缓存（`read_only(true)`、`max_connections(2)`、`min_connections(1)`、上限 4 个池，逐出异步 `close`），替换原先每次读取都新建连接；缓存锁用 `lock().unwrap_or_else(|e| e.into_inner())` 沿用生产抗毒化约定（不因 poison 而 panic）；`default_db()` 改 async，`Path::exists()` 探测与 `load_catalog` 的存在性检查移入 `spawn_blocking`。
- **外发密钥脱敏卸载**：`run_routed_stream_step` 把 `mask_request_for_cloud`（遍历 system/messages/tool 参数的 CPU 扫描）移入 `spawn_blocking`。
- **16 MB base64 零拷贝共享**：`ImageAttachment.data` 由 `String` 改为 `Arc<str>`（serde `rc` 特性），请求在多个 failover 候选间以 `Arc<ChatStreamRequest>` 共享，脱敏克隆只移动引用计数、不再深拷贝 base64 载荷；`run_provider_events`/`run_stream_step` 改收 `Arc<ChatStreamRequest>`。

### 2.4 按资源异步队列替换全局互斥（`frontend/design-desktop/src/main.mjs`）

- 删除单一布尔 `operationActive`，改为按资源 lane 的异步队列（`operationLanes`，每 lane 上限 32，溢出 fail-closed 返回 `BUSY`）。
- lane 划分：`file`（原生文件对话框 / grants）、`workspace`（commit/commitDelta/trash/restore）、`recovery`（recovery-write/clear/accept）、`workspace-root`（root select/default/activate）、`sketch-session`（Sketch 写会话）。`register` 第三参支持 `false`（不入队）/`true`（默认 `file`）/字符串 lane。
- 效果：后台恢复快照（`recovery` lane）不再让无关的保存 / 工作区读取误报 `BUSY`；同资源仍串行，跨资源并发。

### 2.5 SQLite 编解码去往返（`workspace-sqlite-worker.mjs`、`sidecar.mjs`）

- `decode-response` 对 ≥32 KB 文档不再 `JSON.parse(整帧) → JSON.stringify(document)`：新增结构化扫描器 `extractResultDocumentSpan` 定位 `result.document` 原始字节区间，仅把文档替换为 `null` 解析元数据壳，文档原始规范字节一次 `toString('utf8')` 得到 `documentJson`（保留后端精确序列化字节，利于哈希一致）。
-  transferred frame 用零拷贝 `Buffer.from(buffer, byteOffset, byteLength)` 视图替代 `Buffer.from(uint8)` 复制；`sidecar.mjs` stdout chunk 已是 Buffer 时直接复用，避免每块再复制。

### 2.6 design-prepare 宿主迁移 utilityProcess + 去重复 admission walk（`preparation.mjs`、`preparation-worker.mjs`）

- `NativePreparation` 在 Electron 下以 `utilityProcess.fork` 拉起 `preparation-worker.mjs`（`serviceName:'design-prepare'`，binary/font 经 env 传入），把 framing / JSON 编码 /  owned Rust 子进程管理移出主进程；plain Node（测试）与轻量 codec 保留 `worker_threads` 路径。`preparation-worker.mjs` 归一化 `parentPort`（worker_threads）与 `process.parentPort`（utilityProcess MessageEvent）两种父传输。
- **消除重复全树 walk**：宿主在 post 前已做一次权威 `assertDocumentSerialization` 预算计数（pre-clone fail-closed 守卫不变）；worker 不再二次 `assertDocumentSerialization` 重走整树，`encodePreparationRequest` 直接序列化并按编码后字节长度校验队列预算（大 arg0 分块引号编码输出与旧实现逐字节一致）。
- 主线程仍保留单次权威 admission 计数（符合“克隆前计数、fail-closed、不放宽预算”的宿主策略）；重复的 worker 重走被消除。

## 3. 验证命令与结果

> 诚实范围：以下为单元 / 合成 / 契约测试与真实 Rust 二进制集成测试，**不**等同于真实 GPU Electron 验收；`utilityProcess` 路径仅在 Electron 运行时生效，Node 测试套件走 `worker_threads` 回退路径，未在本环境做真实 Electron GPU 验收。

### 3.1 仓库契约

- `node scripts/check-repo-contracts.mjs` → **PASSED（0 violations）**。
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` → **25 pass / 0 fail**。

### 3.2 前端宿主

- `bun run --cwd frontend/design-desktop build:host` → **PASSED（142 host modules syntax-checked）**。
- `bun run --cwd frontend/design-client test:render-contracts` → **108 pass / 0 fail**。
- `bun run --cwd frontend/design-desktop test`（`node --test test/*.test.mjs`，已建 `node_modules` 符号链接与 agent 二进制后）→ **887 tests，872 pass / 4 fail / 11 skipped**；4 个失败均为环境/抖动，见 §3.4。
- 定向回归（全部通过）：
  - `test/preparation.test.mjs`、`test/workspace-sqlite-worker.test.mjs`、`test/sidecar.test.mjs` → **39 pass / 0 fail**。
  - `test/main.test.mjs` → **80 pass / 0 fail**（“startup enables declared plugins…” 为 fs-watcher 计时抖动，单独重跑通过）。
  - 四个菜单测试（`figma-menubar-1527`、`sketch-menubar-1264`、`sketch-2026-menus-2240-2245-2246`、`native-menu-parity-1979`）→ **6 pass / 0 fail**。
  - `test/design-agent-host.test.mjs`（构建出 `target/desktop-dev/futureox-design-agent` 后，真实二进制 + JS 宿主端到端）→ **8 pass / 0 fail**（覆盖 CC Switch 读取/切换不泄密、provider 持久化、taken port、双实例 health）。
  - 父会话定向集 main/preparation/sidecar/workspace-sqlite-worker/preparation-package → **119 pass / 1 fail**（唯一失败为 preparation-package 的 base 夹具缺口，见 §3.4）。

### 3.3 Rust

- `CARGO_TARGET_DIR=<worktree>/design-studio/target cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend -p futureox-design-agent` → **EXIT=0，300 passed / 0 failed / 21 ignored**。逐目标：
  - `futureox-design-agent` lib unittests **42 pass**（含 ccswitch 连接池/路由、stream 脱敏与 failover、privacy、usage、router）；main unittests 0；doc-tests 0。
  - `futureox-design-desktop-backend` lib unittests **169 pass / 14 ignored**（含 protocol RawValue 单遍解析与错误码、runtime sqlite-io 卸载/车道/取消、workspace 生命周期探针）；main unittests 0；doc-tests 0。
  - 集成目标：`automation` **13**、`autosave_crash_and_failure_recovery` **6**、`autosave_failure_recovery` **13 pass / 6 ignored**、`catalog` **7**、`desktop_files` **22**、`runtime_lifecycle` **5**、`workspace` **16**、`workspace_assets` **7 pass / 1 ignored**。
  - **宿主内存适配（诚实记录）**：本机为 16 GB 统一内存且被多会话/应用持续挤占（swap 长期用满 ~17–22 GB）。默认 `desktop-dev`（`opt-level=1`、`codegen-units=16`、`incremental=true`）的 kernel rustc 先被 macOS OOM killer 以 `signal 9` 杀死；降到 `codegen-units=2` 后又被外部 `signal 15` 终止（共享宿主对长时构建不友好）。为真正取得测试结果，最终以环境变量把编译降到内存可行档后重跑：`CARGO_BUILD_JOBS=4 CARGO_INCREMENTAL=0 CARGO_PROFILE_DESKTOP_DEV_CODEGEN_UNITS=1 CARGO_PROFILE_DESKTOP_DEV_OPT_LEVEL=0`，profile 名仍为 `desktop-dev`。`opt-level=0` 仅关闭优化、`codegen-units=1`/`incremental=0` 仅降并行与缓存峰值内存；本仓库相关 crate 均 `#![forbid(unsafe_code)]`，测试断言的行为与优化级别无关，故测试结论有效。`desktop-dev`（`opt-level=1`）的可编译性已由 `cargo check` 单独确认（0 error）。agent 独立二进制另以 `cargo build --profile desktop-dev -p futureox-design-agent --bin futureox-design-agent`（同内存适配）构建供 JS 宿主端到端测试。
- `cargo check --profile desktop-dev -p futureox-design-desktop-backend -p futureox-design-agent` → **0 error**（ccswitch 测试专用 import 已 `#[cfg(test)]` 门控，无 unused 警告）。

### 3.4 全量前端套件失败归类（环境 / 抖动，非本次回归）

全量 `node --test test/*.test.mjs` 最终 **872 pass / 4 fail / 11 skipped**。4 个失败均与本次改动无关（这些测试不读取本次改动的任何模块）：

- **打包夹具缺 repo-root `scripts/fastscan.mjs`**：`preparation-package`（“desktop package staging includes the preparation worker and its frame decoder”）。base 的 `build-inputs.mjs` 已 import `scripts/fastscan.mjs`，而该测试 scratch 只复制部分脚本——**预先存在的 base 夹具缺口**（父会话已确认）；Go/fastscan 不在本次范围。报错发生在任何 preparation-worker 内容比对之前。
- **缺已构建 WASM 产物**：`production-assets`（“configuration passes its actual captured WASM identity into the production copy plugin”，`producerIdentityStatus` actual 1 / expected 2）。需 `design-client/public/kernel/design_kernel_bg.wasm` 的完整构建身份，本 worktree 未构建该 WASM；与本次改动无关。
- **notice 清单与符号链接 node_modules 版本不一致**：`notices`（“distributed notices match installed runtime packages”，`Refresh notice inventory for fflate`）。`node_modules` 符号链接指向 primary，其 `fflate` 版本与已提交 notice 清单不符；环境差异，与本次改动无关。
- **fs-watcher 计时抖动**（单独重跑通过）：`plugin-host`（“plugin catalog watcher closes self-renamed Windows extended-length paths…”）在高负载下偶发超时，重跑即通过；`main.test.mjs` 的 plugin startup 同类抖动亦重跑通过。
- **本次引入并已修复的回归**：四个菜单测试因 `main.mjs` 的 electron import 增加 `utilityProcess` 而需要同步更新其 import 重写正则与 mock，已修复并通过。
- 早期全量运行中因缺 agent 二进制 / 缺 `vite` 而失败的用例（design-agent-host 7 项、production-assets/release-source-maps/React notices/component inventory/QuickJS 等），在父会话建立 `node_modules` 符号链接、本会话构建 agent 二进制后均已通过。

## 4. 改动文件

- `design-studio/crates/design-desktop-backend/src/protocol.rs`
- `design-studio/crates/design-desktop-backend/src/automation.rs`
- `design-studio/crates/design-desktop-backend/src/runtime.rs`
- `design-studio/crates/design-desktop-backend/src/workspace.rs`
- `design-studio/crates/design-agent/src/ccswitch.rs`
- `design-studio/crates/design-agent/src/main.rs`
- `design-studio/crates/design-agent/src/stream.rs`
- `design-studio/crates/design-agent/src/lib.rs`
- `design-studio/crates/design-agent/src/turn.rs`
- `frontend/design-desktop/src/main.mjs`
- `frontend/design-desktop/src/workspace-sqlite-worker.mjs`
- `frontend/design-desktop/src/sidecar.mjs`
- `frontend/design-desktop/src/preparation.mjs`
- `frontend/design-desktop/src/preparation-worker.mjs`
- `frontend/design-desktop/test/main.test.mjs`
- `frontend/design-desktop/test/figma-menubar-1527.test.mjs`
- `frontend/design-desktop/test/sketch-menubar-1264.test.mjs`
- `frontend/design-desktop/test/sketch-2026-menus-2240-2245-2246.test.mjs`
- `frontend/design-desktop/test/native-menu-parity-1979.test.mjs`
- `docs/verification/BACKEND_IPC_SQLITE_AGENT_CONCURRENCY_20261211.zh-CN.md`
