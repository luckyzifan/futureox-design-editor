# 保存后再打开锁泄露、CLI 启动用法提示与准备二进制缺失诊断（#5925）

2026-12-24。基线为 `origin/main` `59c464799`；平台 macOS arm64。以下均为本地定向验证。

## 改动

- `design-studio/crates/design-desktop-backend/src/file_session.rs`：`note_saved_prepared` 新建的保存锁会话不再占用打开引用（`ref_count: 0`）。保存仍建立独占锁，后续 `open()` 才增加第一份打开引用，因此 `save()` → `open()` → `release_file()` 立即移除会话并释放 OS 独占锁；重复 `open()` 的 revert 引用计数语义保持不变。
- `design-studio/crates/design-desktop-backend/src/bin_entry.rs`、`src/main.rs`：参数校验失败返回结构化 `LaunchError::Usage`，可执行壳在未设置 `CORE_DESKTOP_DIAGNOSTICS=1` 时也向 stderr 输出静态、无路径/OS 文本的用法提示；运行期失败仍仅在诊断开关开启时输出内容无关代码，正常 stdio 会话 stderr 保持为空。
- `frontend/design-desktop/src/preparation-worker.mjs`、`src/preparation.mjs`：`spawn` 的 `ENOENT` 映射为固定消息 `NATIVE_BINARY_MISSING: Native preparation failed`，不暴露路径或 OS 错误文本；宿主按白名单设置 `error.code = 'NATIVE_BINARY_MISSING'`，并保留渲染端传输失败分类短语。
- `frontend/design-desktop/test/runtime/preparation-runtime.test.mjs`：更新缺失可执行文件契约，断言结构化错误码、固定消息且不包含路径。

## 验证

改动前基线：

- `CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=2 /tmp/fox-issues/with-cargo-lock.sh test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -j 2 -p futureox-design-desktop-backend --test suite_desktop_backend`：64 passed, 2 failed（`open_file_keeps_an_exclusive_lock_and_reports_external_edits`、`startup_requires_an_explicit_app_owned_recovery_directory`）。
- `bun run --cwd frontend/design-desktop test:preparation`（未提供构建产物）：1 passed, 3 failed；本 worktree 初始不存在 `design-studio/target/debug/design-prepare`，其中缺失二进制用例因消息折叠为 `Native preparation failed` 而不匹配 `/ENOENT/`。

改动后：

- 同上 `suite_desktop_backend` 命令：66 passed, 0 failed。
- 同上 cargo 包装命令追加 `-p futureox-design-desktop-backend --lib file_session::tests`：1 passed, 0 failed（`r5_4580_refcounted_open_and_release_preserves_lock_across_revert`）。
- `DESIGN_PREPARE_BINARY` 指向主检出中已有的 `design-studio/target/desktop-dev/design-prepare`，运行 `bun run --cwd frontend/design-desktop test:preparation`：4 passed, 0 failed（本 worktree 初始无 `target/debug/design-prepare`；本次改动未修改该二进制源码，缺失二进制用例另以 `node --test --test-name-pattern="missing native executable"` 单独验证通过）。
- `bun run --cwd frontend/design-desktop build:host`：PASSED，209 host modules。
- `node --test frontend/design-desktop/test/host-error-log.test.mjs frontend/design-desktop/test/preparation.test.mjs`：27 passed, 0 failed。
- `node scripts/check-repo-contracts.mjs`：PASSED（0 violations）。
- `node scripts/check-ratchets.mjs`：PASSED（15 ratchets held or fell，file line budgets respected）。

## 未验证范围

- 未运行真实 Electron 窗口、GPU、打包/发布构建、Windows/Linux 或其他平台。
- 未运行完整桌面宿主 `bun run --cwd frontend/design-desktop test` 全量套件；未做真实窗口间 OS 文件锁交互验证（仅通过后端集成测试与文件会话单元测试验证）。
