# 2026-11-30 Figma 形态 MCP Streamable HTTP、门面契约与本地优先 Weave 适配器验证

基线提交：`d8ad121a3`（`origin/main`）。运行环境：macOS arm64，Node `v24.12.0`。本记录覆盖 `frontend/design-mcp` 门面与传输层单元测试、真实本地 Unix socket 集成测试及同目标未签名打包 Electron 路径测试（`packaged-mcp-path.test.mjs`）。外部 AI 客户端真实会话（Claude Code、Codex、Cursor、Kimi CLI、DeepSeek Harness）、签名安装包（DMG / Windows ZIP / Linux deb 公证签名）与远程 Figma OAuth / 云端积分服务均为 **NOT_RUN / 不宣称支持**。

## 覆盖议题与实现边界

1. **#1062（Streamable HTTP、默认端口 `3845` 与本地回环鉴权兼容）**
   - `frontend/design-mcp/src/figma-http.mjs` 导出 `DEFAULT_FIGMA_MCP_PORT = 3845`：未显式指定端口时优先监听 `3845`，若被占用（`EADDRINUSE` / `EACCES`）自动回退至临时端口 `0`；显式指定端口且 `allowPortFallback: false` 时保留精确报错。
   - 支持多会话 `Mcp-Session-Id` 独立映射（最多 8 个并发客户端会话）、`GET /mcp`（`Accept: text/event-stream`）单会话通知流、`POST /mcp` 纯 `Accept: text/event-stream` SSE 响应兼容及 `DELETE /mcp` 会话终止。
   - 保持严格回环绑定（拒绝非 `127.0.0.1` / `::1` 地址与跨源 `Origin` 请求头）；配置桥接 `token` 时默认强制 `Authorization: Bearer <token>` 并在 401 返回 `WWW-Authenticate: Bearer`，同时支持显式 `allowUnauthenticatedLoopback`（或无 token 注入本地 `backend` 时）供本地桌面 Figma MCP 客户端免头接入。
   - 资源路径同时兼容 `/assets/<id>` 与 `/mcp/assets/<id>`。

2. **#1067（`get_screenshot` 参数、尺寸分离与回环临时 URL）**
   - `FigmaFacade` 的 `get_screenshot` 支持 `fileKey`、Figma 节点 ID（`1:2` / `1-2` / `I1:2` / `T1:2;3:4;5:6`）及当前打开文档内的本地节点 ID、`maxDimension`（`1..65536`，默认 `1024`）、`contentsOnly`（默认 `false`）与 `enableBase64Response`（默认 `false`）。
   - 分离 `renderedSize` 与 `naturalSize`（后端未返回渲染像素宽高时从 PNG `IHDR` 解析真实像素尺寸并计算受限 `scale`）；无外部 HTTP 监听器注入时按需启动 `unref` 回环临时资源服务以始终返回可拉取的短效 URL，像素来源明确标注为 `product-cpu-export`（非窗口或云端 GPU 截图）。

3. **#1069（`get_variable_defs` 节点作用域、客户端框架参数与本地导入库归属）**
   - 要求 `fileKey` 与 `nodeId`（支持 Figma ID 与本地节点 ID），接受可选 `clientFrameworks` 与 `clientLanguages`（逗号分隔字符串或字符串数组）。
   - 仅收集目标节点或页面子树实际绑定的变量、实例覆盖、画笔 `variableId` 及传递别名链，标注文档 `designSystem.libraries` 已安装库元数据（`libraryKey`、`libraryName`、`isLibrary: true`、`provenance: "local-document-design-system"`）并生成 `variableDefs` 摘要，保持 `teamLibraries: false`（不伪造云端团队库）。

4. **#1070（`download_assets` 20 节点批量导出、临时 URL 与原始位图填充）**
   - 支持单次最多 20 个节点（逗号分隔 `nodeId` 或运行时 `nodeIds` 数组），支持 `png | jpg | svg | pdf`（兼容 `jpeg` 运行时别名）与 `defaultScale`（`0.01..4`）。
   - 路由 `vector.export`（SVG）与 `preview.capture`（PNG/JPEG/位图 PDF），提取最多 20 个原始内嵌图片填充（`raster.sourceAssets` 或节点内嵌 `data:image/*` 填充回退）并报告 `rawImagesTruncated` 与本地矢量子树 `svgAssets`。

5. **#1111（`create_session` 与 `create_branch`）**
   - `create_session` 返回活动传输会话 UUID（或在启用本地会话签发 / `localWeave` 模式下绑定新 UUID），所有门面文件工具均校验并接受该 `sessionId`。
   - `create_branch` 在启用 `localWeave` 或具备 `document.export` + `workspace.importCopy` 工作区授权时，创建隔离的本地分支副本 / 快照（独立 `branchId`、`fileKey`、`sessionId`），不修改源文档；默认纯远程契约模式下仍诚实返回 `unsupported_remote_capability`。

6. **#1101–#1110（10 个 `weave_*` 工具与本地优先确定性适配器 `figma-weave.mjs`）**
   - 新增无第三方依赖的受限本地适配器 [figma-weave.mjs](../../frontend/design-mcp/src/figma-weave.mjs)（`LocalWeaveRuntime`），实现 PNG 五种扫描线滤波器（None / Sub / Up / Average / Paeth）编解码、本地 PNG 裁剪（`local:png-crop`）、缩放（`local:png-resize`）、节点 CPU 预览（`local:node-preview`）、SVG 导出（`local:svg-export`）与资产元数据检查（`local:asset-inspect`）。
   - 完整闭环支持 `weave_list_tools`、`weave_get_tool_inputs`、`weave_upload_asset`、`weave_run_tool`（同步与可取消异步 `runId`）、`weave_get_tool_run_output`、`weave_cancel_tool_run`、`weave_find_model`、`weave_run_model`、`weave_get_model_run_output`、`weave_request_report`；对远程付费生成式 AI 模型明确返回 `status: "unavailable_offline"`、`isLocalFirst: true`、`creditsCharged: 0`，绝不伪造云端 AI 生成结果或积分账单。

## 初次运行故障与修复记录

- **初次运行故障**：将 `startLoopbackFigmaMcp` 默认端口设为 `3845` 后，首次执行 `npm test` 有 2–3 个连续用例在 `fetch` 建连阶段报 `read ECONNRESET`。根因是同一 Node 进程内 `undici` 连接池复用了刚被前一个测试通过 `server.closeAllConnections()` 发送 TCP `RST` 强制重置的 `127.0.0.1:3845` 空闲连接。
- **修复与复测**：`close()` 改为先调用 `server.closeIdleConnections()` 发送正常 TCP `FIN`（仅在 50 ms 超时兜底时才调用 `closeAllConnections()`），并在 `server.close` 完成后等待一次 5 ms I/O 轮询使同进程客户端连接池完成回收。修复后连续 3 轮全量测试均 0 失败。

## 可复现验证命令与独立计数

以下各套件独立运行并分别计数（不相加重叠套件）：

```sh
cd frontend/design-mcp
npm run check
npm test
npm run test:integration
```

- `npm run check`：18 个源码模块语法检查通过（退出码 0）。
- `npm test`：189 个测试全部通过，0 失败（退出码 0）。
- `npm run test:integration`：6 个真实临时 Unix socket + 子进程 stdio/HTTP 集成测试全部通过，0 失败（退出码 0）。

补充套件与打包 Electron 同目标验证：

```sh
node --test frontend/design-mcp/test/clipboard-artifacts.test.mjs \
  frontend/design-mcp/test/preview-resources.test.mjs \
  frontend/design-desktop/test/automation-bridge-socket.test.mjs

node --test frontend/design-desktop/test/packaged-mcp-path.test.mjs
```

- 剪贴板/预览资源与桌面桥接 socket 套件：28 个测试全部通过，0 失败（退出码 0）。
- 同目标打包 Electron 符号链接双入口套件（`packaged-mcp-path.test.mjs`）：1 个端到端打包验证通过（涵盖 `cli.mjs` 与 `figma-cli.mjs` 握手、读取、`use_figma` 编辑、截图、临时资源鉴权、撤销与停用吊销，退出码 0）。
