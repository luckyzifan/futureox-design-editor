# 发布组件清单、Staged 桌面闭环与打包态外部 MCP 客户端验收记录（#88 / #85 / #84）

- **基准提交**：`1caeb4999`（`origin/main`）
- **验证主机**：macOS arm64（`darwin/arm64`）、Node `v24.12.0`、Bun `1.4.0`、Electron `44.7.0`
- **诚实边界声明（`AGENTS.md` Rule 6）**：本次验证涵盖全 5 平台 Cargo 随包许可证文本回归修复、macOS arm64 `desktop-dev` Staged 侧车/WASM 全流程验收，以及基于 `@electron/packager` 未签名 `.app` 包的外部 AI CLI 实连验收；**未执行** Apple Developer ID 公证、Windows Authenticode / Linux `.deb` 正式签名安装包实机安装，且本机未安装 `codex` 与 `dsh`，因此 `releaseAcceptance` 保持 `not_closed`。

## 1. `#88` 完整组件与第三方许可证清单修复

在 `origin/main`（`1caeb4999`）上实跑 `node scripts/release-component-inventory.mjs`，暴露 `x86_64-unknown-linux-gnu` 分发依赖 `linux-raw-sys@0.12.1` 缺失随包许可证文本（`distributedRustCrates: 305`，`distributedRustCratesWithNoticeText: 304`，`rustGaps: ["linux-raw-sys@0.12.1"]`），且 `rustix@1.1.5` 缺失 `COPYRIGHT`。

- 通过 `node scripts/release-component-inventory.mjs --write-notices` 从锁定的 crates.io 上游源码补齐：
  - `frontend/design-desktop/third-party-notices/cargo/linux-raw-sys/0.12.1/{COPYRIGHT,LICENSE-APACHE,LICENSE-Apache-2.0_WITH_LLVM-exception,LICENSE-MIT}`
  - `frontend/design-desktop/third-party-notices/cargo/rustix/1.1.5/COPYRIGHT`
- 补齐后复跑 `node scripts/release-component-inventory.mjs`：
  - 全 5 平台目标（`x86_64-unknown-linux-gnu`、`aarch64-apple-darwin`、`x86_64-pc-windows-msvc`、`aarch64-pc-windows-msvc`、`wasm32-unknown-unknown`）Rust 分发依赖 **`305 / 305`** 全部具备随包许可证文本（`rustGaps: []`）；
  - 运行时 JS `13 / 13`、字体 `124 / 124`、图标 `16 / 16`、参考实现 `2 / 2`、FFmpeg `traceable: true`；
  - 在 `frontend/design-desktop/test/release-staged-bundle-inventory.test.mjs` 新增全 5 平台 Rust notice 完整性回归门禁，防止未来跨平台 crate 升级再次静默产生 `rustGaps`。

## 2. `#84` 外部 AI 客户端打包态 MCP 修复与实测

### 根因修复

`frontend/design-desktop/test/runtime/external-mcp-live.mjs` 先前通过 `lookup('kimi-cli') ?? lookup('kimi')` 将原生 Kimi Code CLI 2.x 二进制误判为 Python 版 Kimi CLI 1.x，并对其执行不支持的 `kimi mcp test`：

1. 当仅安装 Kimi Code CLI 2.x 时，`kimi-cli-1` 误报 `failed`；
2. 撤权检查 `verifyOldConfigAfterRevoke` / `verifyOldConfigAfterRevokeAsync` 会因非零退出误判为假阳性 `rejected`。

已通过 `resolveKimiCli1Command` 严格区分 Python 启动器（Kimi CLI 1.x）与原生二进制（Kimi Code CLI 2.x），并在 `runLiveExternalClients` / `runLiveExternalClientsAsync` 中完整覆盖 5 个客户端槽位（`claude-code`、`kimi-cli-1`、`kimi-code`、`codex`、`dsh`），配套单元测试加入 `frontend/design-desktop/test/external-mcp-live.test.mjs`。

### 打包态实测结果（未签名 `@electron/packager` `futureox-desgin.app`，Electron `44.7.0`）

- `node frontend/design-desktop/scripts/verify-packaged-mcp-path.mjs`：`12 / 12` 步骤全部 `passed`（`cli.mjs` + `figma-cli.mjs` + Loopback Streamable HTTP + 符号链接启动 + 撤权拒绝 `-32000`，`cliSha256: 4d5f4dc1d08fa3a272437e9130d6ab1bfb624e9608e85a1aa69a6d6012aef43b`）。
- 外部 AI CLI 实连（通过打包 `.app` 内 `design-mcp/src/cli.mjs` 与隔离本地回环 Messages 端点，零凭据泄露）：

| 客户端 | 本机版本 | `runLiveExternalClientsAsync` | `runExternalClientSession`（握手/读/写/截图/撤销/撤权） | 备注 |
| --- | --- | --- | --- | --- |
| Claude Code (`claude`) | `2.1.304` | `transport_passed` | 6/6 `passed`（`resourceBeforeRevoke: true`，`captured-resource`） | 实测通过 |
| Kimi CLI 1.x (`kimi-cli`) | `1.47.0` | `tools_passed`（含 `resources/read`）+ 撤权 `rejected` | 6/6 `passed`（`PNG bytes`） | 实测通过 |
| Kimi Code CLI 2.x (`kimi`) | `2.10.0` | `present_not_exercised`（不再误判为 1.x） | 6/6 `passed`（`PNG bytes`） | 实测通过 |
| Codex (`codex`) | 未安装 | `missing_environment` | `not_run` | 缺本机环境 |
| DeepSeek Harness (`dsh`) | 未安装 | `missing_environment` | `not_run` | 缺本机环境 |

## 3. `#85` Staged 桌面全流程验收记录

实跑 `node frontend/design-desktop/scripts/verify-staged-release-acceptance.mjs --require-artifacts`，结果：`status: "passed_staged_workflow"`，全部 8 个阶段通过且原始 `.sketch`/`.fig`/`.fd` 样本 SHA-256 零变动：

- `electronVersion`: `44.7.0`（`electronSha256`: `6c7bfa625e72ad31e564b262c916aa6a9d5b88f570dea195dec52255e9c6305d`）
- `sidecarSha256`: `0d3ba9daa3830f0b55f9e1344bd789e6c599ab6c7424a359c4a5f7e31cf3e6bb`（`desktop-dev` profile）
- `kernelWasmSha256`: `e51b07b589b01939a0bdcdbea53d5334866c97496b62b37b799f04f31e550750`
- `mcpCliSha256`: `4d5f4dc1d08fa3a272437e9130d6ab1bfb624e9608e85a1aa69a6d6012aef43b`
- `mcpFigmaCliSha256`: `1922f970462879d951ba33d1cfa3e902e8e4359fd3db653ecc21eb35108040ac`
- 通过步骤：`open`、 `navigate`、`edit`、`undo`、`autosave`、`close_reopen`（`previousPidReaped: true`、`recoveryMatchedWorkspace: true`）、`native_export`（PNG/SVG/PDF/`.fig` 往返）、`mcp_external_client_closure`、`original_design_sha_unchanged`。

## 4. 自动化回归门禁结果

- `node --test` 7 套发布/清单/MCP 桌面测试：`30 / 30` 通过；
- `node scripts/check-repo-contracts.mjs`：`PASSED`（0 violations）；
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：`28 / 28` 通过；
- `bun run --cwd frontend/design-mcp test`：`249 / 249` 通过。
