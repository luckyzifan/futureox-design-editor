# 2026-11-30 已发布 0.0.0.1 的外部客户端与 Linux 复跑

本轮继续 #84、#85、#88。没有新 tag，没有重构建，没有改安装包字节。已发布版本仍是 `v0.0.0.1`，安装包源提交是 `58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0`。桌面会话脚本与 2026-11-29 相同。外部客户端 harness 是 `953e36dcfc179c7bc34ed66fe5d3245f569a88e0`。

本轮不处理渲染故障。G0–G9 的渲染完成判定是 `NOT_APPLICABLE`。桌面会话和 MCP 会话都带 `--core-cpu-only`。这台机器没有 `/dev/dri`。硬件 GPU 是 `NOT_RUN`。

`releaseAcceptance` 保持 `not_closed`。`externalClientAcceptance` 保持 false。`confirmedRuntimeFault` 为 false。许可缺口仍在已发布包的字节里。

## 主机与安装包

| 项 | 值 |
| --- | --- |
| 系统 | Ubuntu 24.04.5 LTS，Linux 6.12.113+，x86_64 |
| 显示 | X11 `:1`。用户命名空间可以建立。没有 `/dev/dri` |
| 运行验收的 Node | v22.23.4 |
| 下载目录 | `/tmp/fx-v0001`。deb、DMG、ZIP 都对上附件 `SHA256SUMS.txt` |

| 安装包 | SHA-256 | 本机执行 |
| --- | --- | --- |
| `futureox-design-0.0.0.1-linux-x64.deb` | `092798551707d6c4016127afcded7404a37ada975a06262ae3b93a0877ff300c` | `dpkg --root` 安装并启动 |
| `futureox-design-0.0.0.1-macos-arm64.dmg` | `730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec` | 安装与启动 `NOT_RUN` |
| `futureox-design-0.0.0.1-windows-x64.zip` | `921e1799445c31f9c521a63b825c0d2e69e0741b9e3d4d306fa2e920dcb0eaa1` | 安装与启动 `NOT_RUN` |

## #85 Linux deb 复跑

```bash
node frontend/design-desktop/scripts/release-desktop-session.mjs \
  --package=/tmp/fx-v0001/futureox-design-0.0.0.1-linux-x64.deb \
  --verification=/tmp/fx-v0001/release-verification.json \
  --output=/tmp/fx-v0001/desktop-session-2
```

退出码 0。`packageFlow` 是 `executed_unsigned_release`，`releaseAcceptance` 是 `not_closed`。打开、导航、编辑、撤销、自动保存、关闭重开、原生导出、原件不变，以及区分开发包与正式包，都是 passed。

- 安装方式是 `dpkg --root`。安装后目录身份 SHA-256 `7482de5c607a93ee6d92953b15421ae71ae608035615a309ee86444f4c1867d5`，568 个普通文件。
- 启动的可执行文件 SHA-256 `10a14d05c6ff4f94075cfb3eeb6ed6571be33ebcc08cbd675b5ce9ff84706564`。
- `signature.status` 是 `not_run`。脚本在 Linux 上不调用 `codesign`。macOS 签名公证和 Windows Authenticode 是 `NOT_RUN`。
- `.dmg`、`.pkg`、`.msi`、`.exe`、`.rpm` 的安装启动是 `NOT_RUN`。DMG 和 ZIP 只做了下载后的 SHA-256 核对。

这是同一份未签名 Linux deb 的又一次桌面流程，不代替 macOS 或 Windows 安装器。

## #84 已安装 Linux 包上的外部客户端

客户端装在这台机器的私有前缀里，不在安装包内。随后对上面同一个已安装可执行文件运行：

```bash
node frontend/design-desktop/test/packaged-local-mcp.mjs \
  /tmp/fx-v0001/desktop-session-2/dpkg-root-3MJZ2Q/opt/futureox-desgin/futureox-desgin \
  --live-clients --clients
```

退出码 0。stdio 配置的 `command` 解析后就是这个已安装可执行文件。包内适配器自己的读取、编辑、PNG、撤销和停用后拒绝仍然通过。`externalClientAcceptance` 是 false。报告没有写入 token。

| 客户端 | 版本 | 握手 | 读取 | 编辑 | 截图 | 撤销 | 停用后旧配置 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 2.1.332 | passed | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |
| Codex CLI | 0.172.0 | passed | passed | passed | failed | `NOT_RUN` | rejected |
| Kimi CLI | 1.47.0 | passed | passed | passed | failed | `NOT_RUN` | rejected |
| Kimi Code CLI | 2.8.1 | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |
| DeepSeek Harness | 0.2.2-rc.5 | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` |

Claude Code 的 `mcp get` 对已安装包的 stdio 配置报告 `Status: ✔ Connected`。这个健康检查没有模型无关的工具调用，所以读取、编辑、截图、撤销和撤权保持 `NOT_RUN`。没有登录，也没有把模型会话当成验收。

Codex 使用私有 `CODEX_HOME` 里的 `config.toml`，由 `codex app-server` 做 `thread/start` 和 `mcpServer/tool/call`。没有模型回合，也没有 OpenAI 登录。握手列出 147 个工具。`design_document_get` 和创建矩形通过。`design_preview_capture` 的返回内容只有一个 `text` 项，文本以 `{"id":7,"method":"preview.capture","documentId":` 开头，没有 PNG 字节。撤销没有执行。编辑器停用自动化之后，同一份配置再读时得到 `MCP startup failed: Mcp error: -32603: Design backend unavailable or failed`，旧配置被拒绝。

Kimi CLI 1.47.0 的 `mcp test` 列出 147 个工具。解释器是这个命令 shebang 指向的 Python，动作用仓库里的 `kimi_mcp_actions.py` 经该环境的 fastmcp 3.2.4 调用。读取和创建矩形通过。`design_preview_capture` 被编辑器拒绝，错误码 `TIMEOUT`，消息是 `Automation request timed out; inspect the revision before retrying a write`。撤销没有执行。停用之后，`kimi-cli mcp test` 失败：`Design backend unavailable or failed`。同一次进程里，包内适配器稍后自己的 PNG 截图仍然通过，所以这次超时是 Kimi 这条调用的结果，不是整次 GUI 没有截图能力。

Kimi Code CLI 2.8.1 的命令是 `kimi`。它没有 `kimi mcp test`。在没有模型配置时，`kimi --prompt` 在启动 MCP 之前退出：`No model configured`。没有登录。六步是 `NOT_RUN`，而且这次探测没有指向安装包。

DeepSeek Harness 0.2.2-rc.5 可以启动。它声明需要 Node `>=24.9.0`，本机是 Node 22.23.4。对一个本地探测进程加 MCP 补丁后，`dsh --profile headless` 发出了 `server/discover`，40 秒内没有完成任务，也没有模型凭据。这次探测不是 Futureox 安装包。安装包上的六步是 `NOT_RUN`。

macOS DMG 和 Windows ZIP 没有启动。它们的客户端会话是 `NOT_RUN`。

## #88 包内许可缺口

没有重新生成三份组件清单，也没有把当前源码里后来补上的 notice 写进 0.0.0.1 的清单。已提交清单仍是 2026-11-29 那三份。

在这次安装出来的 Linux 树里，`project-license`、`profiling`、`spirv` 路径数量都是 0。这和已提交 Linux 清单里的 `project_license_not_in_package`、`profiling@1.0.18` 与 `spirv@0.4.0+sdk-1.4.341.0` 的 `license_text_not_in_package` 一致。这些文本不在已发布包的字节里。没有新包可以复验。

## 仍缺的验收

| 项 | 状态 |
| --- | --- |
| Claude Code 在安装包上的读取、编辑、截图、撤销、撤权 | `NOT_RUN`。`mcp get` 只证明握手 |
| Kimi CLI 在安装包上的截图和撤销 | 截图 failed。撤销 `NOT_RUN`。停用后的旧配置被拒绝 |
| Codex 在安装包上的截图和撤销 | 截图 failed，返回里没有 PNG。撤销 `NOT_RUN`。停用后的旧配置被拒绝 |
| Kimi Code CLI、DeepSeek Harness 在安装包上的六步 | `NOT_RUN` |
| macOS DMG 与 Windows ZIP 的安装、桌面流程、MCP | `NOT_RUN` |
| macOS 签名与公证、Windows Authenticode | `NOT_RUN` |
| 硬件 GPU | `NOT_RUN` |
| 0.0.0.1 包内许可文本补齐 | 清单已标出缺口。没有新包可以复验 |
