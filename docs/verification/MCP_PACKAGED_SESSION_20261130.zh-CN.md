# 2026-11-30 已发布 deb 的 MCP 会话头验收

本轮只处理已发布 `v0.0.0.1` Linux deb 上，当前验收脚本因没有 `Mcp-Session-Id` 而中断的问题。渲染门槛 G0–G9 是 `NOT_APPLICABLE`。没有改产品协议，也没有把源码 loopback 的通过写成这只 deb 的结果。`releaseAcceptance` 保持 `not_closed`。`externalClientAcceptance` 保持 false。

## 主机与安装包

| 项 | 值 |
| --- | --- |
| 系统 | Linux 6.12.113+，x86_64。显示 X11 `:1`。没有 `/dev/dri` |
| 验收 Node | v22.23.4 |
| 基线源码 | `b9dbd144ff3518612ababbc482742d20da8bab22` |
| 包 | `futureox-design-0.0.0.1-linux-x64.deb` |
| deb SHA-256 | `092798551707d6c4016127afcded7404a37ada975a06262ae3b93a0877ff300c` |
| 安装 | `dpkg --root /tmp/fx-v0001/desktop-session/dpkg-root --force-depends -i` |
| 可执行文件 | `/tmp/fx-v0001/desktop-session/dpkg-root/opt/futureox-desgin/futureox-desgin` |
| 可执行文件 SHA-256 | `10a14d05c6ff4f94075cfb3eeb6ed6571be33ebcc08cbd675b5ce9ff84706564` |
| 包内运行时 | Electron 44.7.0，Chromium 152.0.7977.130，Node 24.21.0 |
| 包内 `figma-http.mjs` SHA-256 | `5a9a14414d10c7e0ae936481eba343f2ff7e0c7f5058c4e67456f540aca15061` |

包内 HTTP 只接受 POST。GET 返回 405，正文写明 server-sent events 未实现。`initialize` 的响应不写 `Mcp-Session-Id`。

## 基线

同一命令在 `b9dbd144` 上执行。脚本已打开窗口、完成桌面读写授权，并在 stdio 里创建了矩形，然后停在 HTTP `initialize`。

```bash
DISPLAY=:1 node frontend/design-desktop/test/packaged-local-mcp.mjs \
  /tmp/fx-v0001/desktop-session/dpkg-root/opt/futureox-desgin/futureox-desgin --clients
```

退出码 1。`packaged-local-mcp.mjs` 当时第 97 行 `assert.ok(headers['mcp-session-id'])`，实际值是 `null`。进程没有打印 JSON 摘要，后面的门面步骤没有记录。

## 候选

候选只改验收脚本。产品源码没有改。测量发生在提交前的工作区，下列脚本字节与提交内容一致。

| 文件 | SHA-256 |
| --- | --- |
| `frontend/design-desktop/test/packaged-local-mcp.mjs` | `9e7487649023fca21d37c06b2053f96bb880f33a91ab3b51a887b9de89ef4095` |
| `frontend/design-desktop/test/runtime/packaged-http-facade.mjs` | `5e2c09a6ee926fda4dddbf4a05f0ee1f91a9fc3a4a3761e2f5eb6dd3c638264e` |
| `frontend/design-desktop/test/packaged-http-facade.test.mjs` | `f3e12ba908d99c15352bd4b1d279ca1883a30944cd97e7a7b96946d678fa4c2d` |

同一只 deb、同一个可执行文件、同一条命令再跑。启动参数仍是脚本里的 `--desktop-gui-test --core-cpu-only`，`chromiumSandbox: true`。

退出码 0。窗口到达 `data-desktop-ready`，原生菜单打开「设计 API 与 MCP」，读写授权之后 HTTP 门面才被探测。`canvas.kernel-surface` 的 `data-renderer` 是 `cpu`。一次中间启动在同一授权界面看到对话框写着已启用、读写，以及 127.0.0.1 回环上的 Figma MCP；那次临时截图没有留在提交里。

stdio：只读工具 39 个，读写工具 147 个。创建矩形、PNG 头 `PNG`、撤销、停用后旧资源 `-32000` 都在同一次进程里通过。`png`、`undo`、`revoked` 都是 true。

HTTP 摘要：

| 步骤 | 结果 |
| --- | --- |
| 无 bearer 的 POST | 401，没有 `WWW-Authenticate` |
| `initialize` | 200，`mcp-session-id` 为空，协议 `2025-11-25`，`serverInfo.name` 是 `futureox-design` |
| 会话 | `sessionStatus` failed，`sessionFailure` 是「此包的 initialize 没有 Mcp-Session-Id」，`httpSessionAccepted` false |
| `notifications/initialized` | 202 |
| GET `Accept: text/event-stream` | 405，`Allow: POST`，错误码 `-32601`，正文说明 server-sent events 未实现 |
| `tools/list` | 200，8 个名字：`get_metadata`、`get_selection`、`get_design_context`、`get_screenshot`、`get_variable_defs`、`download_assets`、`use_figma`、`open_document`。`get_selection` 仍在列表里 |
| `get_metadata` | `isError` false，`fileKeyIgnored` true，页面 id 是 UUID，不是 `0:1` |
| 页面下的 `get_metadata` | `isError` false，找到名为 External MCP card 的节点 |
| `get_design_context` | `isError` true，失败码 `invalid_params`。这只包的门面不接受 `excludeScreenshot` 和 `forceCode` |
| `use_figma` | `isError` true，失败码 `plugin_host_unavailable`。节点没有被移动，`sameBatchXY` false |

打印出的 JSON 不含 bearer token，也不含会话 id。`externalClientAcceptance` 是 false。Claude Code、Codex、Kimi Code CLI、Kimi CLI 1.x、DeepSeek Harness 都是 `missing_environment`。没有加 `--live-clients`，六步是 `NOT_RUN`。

返回 `Mcp-Session-Id` 的监听器仍会走原来的门面断言。这个分支用本机假 HTTP 服务器测过，不是这只 deb，也不是用当前源码重新打出来的安装包。

## 其他命令

```bash
node --test frontend/design-mcp/test/figma-http.test.mjs
npm test --prefix frontend/design-mcp
node --test frontend/design-desktop/test/packaged-http-facade.test.mjs frontend/design-desktop/test/figma-mcp-host.test.mjs
node --test frontend/design-desktop/test/*.test.mjs
```

`figma-http.test.mjs` 在基线工作区是 11 项通过，合计 266.7 ms；候选工作区再跑是 11 项通过，合计 223.6 ms。产品 HTTP 实现没有改，这两次时间差不是性能结论。`frontend/design-mcp` 的 `npm test` 是 168 项通过、0 失败，合计 1029 ms。桌面门面单测 3 项通过：缺会话头时继续记录工具名和 `plugin_host_unavailable`，有会话头时后续请求带上该头且报告里不出现它，中途断连时后面的步骤仍有记录。

`node --test frontend/design-desktop/test/*.test.mjs` 是 598 项里 581 通过、13 失败。失败来自这台机器没有装齐 `design-client` 依赖、`@electron/packager` 和 `futureox-design-agent`，以及 `preparation.test.mjs` 的超大字符串超出了本进程字符串上限。`automation-bridge-socket.test.mjs` 里 malformed UTF-8 那一项在未改过的 `b9dbd144` 上同样失败，断言是恢复后的 `isError` 为 true。这些失败不在本轮差异里。

## 未运行

| 项 | 状态 |
| --- | --- |
| 用当前源码重新打包后再跑带会话头的 GUI 门面 | `NOT_RUN` |
| 硬件 GPU | `NOT_RUN`。没有 `/dev/dri`。这次窗口走的是 `--core-cpu-only`，读到的 renderer 是 `cpu` |
| #84 六个外部客户端的握手、读取、编辑、截图、撤销、撤权 | `NOT_RUN` |
| macOS DMG、Windows ZIP、codesign、公证、Authenticode | `NOT_RUN` |
| 编辑器渲染热路径性能对照 | `NOT_RUN`。产品源码没有改 |
