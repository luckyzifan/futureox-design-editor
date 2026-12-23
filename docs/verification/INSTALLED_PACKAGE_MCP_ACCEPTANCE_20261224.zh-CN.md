# 已发布安装包外部 AI 客户端 MCP 复测记录（#84）

- **验证时间**：2026-12-24（北京时间）
- **当前主机**：macOS 15.5 arm64（`darwin/arm64`）、Node `v26.8.2`、Bun `1.5.0`
- **工作树基线**：`50df0c5858726f0874ee99f36ed41edca607704d`
- **被测安装包**：GitHub Release [`v0.0.0.1`](https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1) 的 `futureox-design-0.0.0.1-macos-arm64.dmg`
- **边界声明（`AGENTS.md` Rule 6）**：本记录是**已发布但未正式签名/公证的 v0.0.0.1 macOS 安装包**在当前主机的实测结果。安装包源码提交是 `58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0`，并非当前工作树基线 `50df0c585`；不能把本记录写成为当前主线构建或正式签名安装包的验收通过，`#84` 保持开启。

## 1. 安装包身份与来源绑定

从上述 Release 下载 DMG 与 `release-verification.json`、`SHA256SUMS.txt`，DMG 实测 SHA-256 与发布记录一致：

- `packageSha256`：`730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec`
- 发布验证 `sourceCommit`：`58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0`
- `sourceGitTree`：`a2af8a70e5d79725a77318b8f6266846498c93e1`
- `buildInputSha256`：`af58d625fc409cb129781056eb36865a93d21cf92bb29d260fb29180c0096f4d`
- `build`：`profile=release`、Electron `44.7.0`、`@electron/packager` `20.3.0`、Rust `1.99.1`
- `appAsarSha256`：`14e71949269184e4ae92422062e2301bd66f06523ffa6773da3b2bd7ae8b4555`（与 `release-verification.json` 匹配）
- 安装后 payload 树 SHA-256：`adfefdba704948c4fcaa3c4dd70d193c73a8c1fc4962ba5aece704c5f5d2a93b`（747 个文件）
- 已安装可执行文件（安装前缀内）SHA-256：`ef2cd1ef86de5becb4d6446463d337a8927da1b88596d8002e76e6aea3ceb09e`
- 签名/公证：发布记录 `appSigning: ad_hoc_validated`、`notarization: not_run`；本机 `codesign` 检查未验证到 Developer ID 签名（`status: failed`，`assessStatus: 3`），`spctl` 不可作为正式发布验收。

## 2. 实际安装与桌面会话

在空目录中执行：

```sh
node frontend/design-desktop/scripts/release-desktop-session.mjs \
  --package=/absolute/path/futureox-design-0.0.0.1-macos-arm64.dmg \
  --verification=/absolute/path/release-verification.json \
  --output=/absolute/path/empty-session-output
```

实际结果：

- `packageFlow: "executed_unsigned_release"`，`releaseAcceptance: "not_closed"`
- `freeze_release_package`、`record_package_hash_and_platform`、`install`、`open`、`navigate`、`edit`、`undo`、`autosave`、`close_reopen`、`native_export`、`original_design_sha_unchanged`、`distinguish_dev_package_from_release` 共 12 步均为 `passed`；
- `install.method: "hdiutil"`、`installer: "dmg"`、`launchedFromInstall: true`，安装可执行文件与资源均在隔离安装前缀内；
- 原始 `.fd` 文件及同目录副本前后 SHA-256 均为 `19c5306e4eb304e20288eb13d6caba11be4e63dc6e24f0d084da93d82bdbf66d`，未改动；
- 保留限制：`signature.status: "failed"`、`blockedOfficialSteps` 中 `macos_signed_notarized_package` 为 `failed`，Windows Authenticode 为 `blocked`，正式安装包验收仍未闭合。

## 3. 外部 AI 客户端逐项实测/缺环境状态

### 3.1 客户端探测

```sh
node frontend/design-desktop/scripts/mcp-client-acceptance.mjs
```

本机 PATH 结果（无凭据输出）：

| 客户端 | 探测状态 | 证据 |
| --- | --- | --- |
| Claude Code | `present_not_exercised` | `claude` 可用，版本 `2.1.86 (Claude Code)`；仅探测不视为客户端连接通过 |
| OpenAI Codex CLI | `missing_environment` | `/opt/homebrew/bin/codex` 是指向不存在目标 `0.122.0/codex-aarch64-apple-darwin` 的断链 |
| Kimi CLI 1.x | `missing_environment` | PATH 中无 `kimi-cli`，也无 Python 启动器形式的 `kimi` |
| Kimi Code CLI 2.x | `missing_environment` | PATH 中无原生 `kimi` |
| DeepSeek Harness (`dsh`) | `missing_environment` | PATH 中无 `dsh` |

### 3.2 安装包内 MCP 与 Claude Code 实连

使用上一步生成的安装会话记录，直接启动安装前缀内的 `futureox-desgin` 可执行文件并驱动包内 `design-mcp/src/cli.mjs`：

```sh
node frontend/design-desktop/test/packaged-local-mcp.mjs \
  "/absolute/path/installed/futureox-desgin.app/Contents/MacOS/futureox-desgin" \
  --installed-session="/absolute/path/session-output/session.json" \
  --live-clients --clients --client-sessions=claude
```

实际结果（命令按设计以非零退出码 1 结束，`externalClientAcceptance: false`）：

- 绑定信息：`releaseArtifactSha256` 为上述 DMG SHA-256；`releaseVerification.status: "matched_release_verification"`、`profile: "release"`、`sourceCommit: "58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0"`、`buildInputSha256: "af58d625fc409cb129781056eb36865a93d21cf92bb29d260fb29180c0096f4d"`。
- 包内 GUI/stdio 交接：`packagedGui: true`、`readTools: 39`、`fullGrantTools: 147`、`png: true`、`undo: true`、`revoked: true`、`nativeMenu: true`、`renderer: "cpu"`、Electron `44.7.0`。
- 旧包的 Figma 兼容 HTTP 入口初始化仍缺少 `Mcp-Session-Id`（`httpSessionAccepted: false`、`sessionFailure: "此包的 initialize 没有 Mcp-Session-Id"`），且 `figmaStdio: null`；这与 2026-12-03 记录的旧包行为一致，不能代替当前主线的复验。
- 逐客户端结果：

| 客户端 | 版本/配置来源 | 安装包会话 | 结论 |
| --- | --- | --- | --- |
| Claude Code | `claude 2.1.86`，从安装包面板复制 stdio 配置 | `liveClients` 为 `transport_passed`（`claude mcp get` 报告已连接）；`runExternalClientSession`：握手/读取/编辑 `passed`，截图 `failed`（`resourceDelivery: "uri-text-only"`、`modelImage` 未取得、`discoveredDesignTools: 147`、`modelCalls: 4`，`sourcePngSha256: e8a03554e3ec0c4563a8399e9e4d465af845de93b2123c2f2ccb90b957e9c5c6`），撤销/撤权 `not_run` | **未通过**：截图证据未返回给模型，不能把握手/读取/编辑当作六步通过 |
| OpenAI Codex CLI | PATH 断链，未安装可用二进制 | `packaged-local-mcp` 记录 `missing_environment`，未运行客户端会话 | **缺环境**（`BLOCKED_MISSING_CLIENT`） |
| Kimi CLI 1.x | PATH 未安装 | `packaged-local-mcp` 记录 `missing_environment`，未运行客户端会话 | **缺环境**（`BLOCKED_MISSING_CLIENT`） |
| Kimi Code CLI 2.x | PATH 未安装 | `packaged-local-mcp` 记录 `missing_environment`，未运行客户端会话 | **缺环境**（`BLOCKED_MISSING_CLIENT`） |
| DeepSeek Harness (`dsh`) | PATH 未安装 | `packaged-local-mcp` 记录 `missing_environment`，未运行客户端会话 | **缺环境**（`BLOCKED_MISSING_CLIENT`） |

本次运行没有写入或提交任何 bridge token；所有临时配置位于私有临时目录，报告仅包含状态、哈希与证据字段。

## 4. 本轮随代码修复的验收工具问题

- `frontend/design-desktop/test/runtime/external-mcp-clients.mjs` 与 `external-mcp-live.mjs` 共享 `interpreterFromLauncher` / `resolveKimiCli1Command`，探测与实连一致地区分 Python 启动器形式的 Kimi CLI 1.x 和原生 Kimi Code CLI 2.x。
- `frontend/design-desktop/test/runtime/installed-client-session.mjs` 的安装包客户端解析改为 `resolveInstalledClientCommand`：`kimi-code` 不会把 Python 启动器当成原生 Kimi Code 2.x 启动，`kimi-cli` 支持 `kimi-cli` 或 Python 启动器形式的 `kimi`；缺失客户端明确返回 `status: "missing_environment"`。
- `frontend/design-desktop/test/packaged-local-mcp.mjs` 的 `--installed-session` 现在同时要求安装记录的 `executableWithinInstall`、`resourcesWithinInstall`、`launchedFromInstall` 为真，并把 `release-verification.json` 中的 `sourceCommit`、`buildInputSha256`、Electron/packager 版本绑定到报告 `packageIdentity.releaseVerification`。
- 回归测试：`external-mcp-clients.test.mjs` 与 `installed-client-evidence.test.mjs` 新增 Kimi 变体识别、缺失状态与安装包解析用例。

## 5. 尚未闭合项（#84 保持开放）

1. **正式签名/公证的当前发布包缺失**：本次只验证了 v0.0.0.1 未签名的 macOS DMG。需要当前主线对应提交的、带正式签名与公证的 macOS 安装包，以及 Windows/Linux 对应安装包，并分别实跑。
2. **客户端环境不完整**：本机没有可用的 Codex、Kimi CLI 1.x、Kimi Code CLI 2.x、DeepSeek Harness；只有 Claude Code 2.1.86 完成了部分会话步骤，且截图步骤未通过。
3. **平台覆盖不足**：Linux `.deb` 和 Windows `.zip` 未在对应平台安装或启动；Web/协作功能不属于本票范围。
4. **未提交原始证据文件**：本记录只保留可复跑命令、哈希与摘要；原始 `session.json`、`host.log` 与客户端临时输出留在本机临时目录，未入库、未含 token。
