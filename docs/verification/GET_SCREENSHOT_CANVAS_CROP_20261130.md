# get_screenshot 默认画布裁切，2026-11-30

基线与起点都是 `b9dbd144ff3518612ababbc482742d20da8bab22`（`origin/main`，#1411 的合并）。本记录只覆盖 Figma 形态 `get_screenshot` 的入参和 PNG 像素。它不把 Futureox 说成官方 Figma MCP 的替代实现，也不关闭 #1067。

## 基线上测到的残留

同一 SHA 上，省略 `contentsOnly` 时 `preview.capture` 收到的参数是 `{ format: 'png', maxDimension: 1024, nodeIds: ['1:2'] }`，没有 `contentsOnly`。产品导出把省略当成 `contentsOnly: true`，只光栅化该节点。显式 `false` 才会把参数传下去。

默认结果有 `renderedSize` / `naturalSize`，没有 `width`、`height`、`original_width`、`original_height`。schema 里这三个可选参数都没有 `default`。

## 改动

`get_screenshot` 在省略或 `false` 时向 `preview.capture` 传递 `contentsOnly: false`：PNG 是节点范围，并包含落在这个范围里的页面重叠内容。`true` 仍只画该节点。`get_design_context` 自带的截图仍不传 `contentsOnly`，因此仍是孤立节点。`preview.capture` 自己的默认值没有改。

结果同时给出 `width` / `height` 和 `original_width` / `original_height`，并保留 `renderedSize` / `naturalSize`。`pixelSource` 固定为 `product-cpu-export`。默认正文是临时 URL 和 curl；`enableBase64Response` 为真时，MCP 响应在预算内再附上 PNG。像素不是窗口、GPU 画布或 Figma 云端渲染。

## 命令

Linux x86_64。Node 22.23.4。Bun 1.4.5。Rust 1.99.1。本地 release WASM `design_kernel_bg.wasm` SHA-256 `7f22c18aa415fa3f883d3758c5f95bfef34495ae9acc4c7299da947622f23d7d`（`src/generated` 与 `public/kernel` 相同）。该 WASM 不进入提交。夹具是测试里新建的 40×40 红色矩形，加上盖住其中一块的蓝色矩形；另一组再在画面外放 200 个绿色矩形。没有使用私人设计文件。

```bash
cd frontend/design-mcp && npm test && npm run check
cd frontend/design-client && bun run test src/automation/figma-screenshot-pixels.test.ts
cd frontend/design-client && bun run test src/automation/preview-feedback.test.ts
```

`design-mcp`：170 通过，0 失败。`npm run check` 通过。

CPU 像素（真实 `VectorEngine.render_region_png`，Worker 边界在进程内，无 GPU）：

| 用例 | 结果 |
| --- | --- |
| 省略 `contentsOnly` 的 `preview.capture` | 与显式 `true` 的 PNG 逐字节相同，重叠处是红色 |
| 显式 `false` | 40×40，重叠处是蓝色，角上仍是红色，与孤立 PNG 不同 |
| `get_screenshot` 省略 `contentsOnly` | 请求 `contentsOnly: false`，URL 取回的 PNG 与显式 `false` 逐字节相同 |
| `preview-feedback.test.ts` | 7 通过。产品 CPU 预览路径没有改 |

计时在同一次进程里、正确性捕获之后。40×40 重叠场景各 5 次：孤立中位数 73.4 ms，画布裁切中位数 72.4 ms。另加 200 个画面外矩形，各 3 次：孤立 75.7 ms，画布裁切 74.6 ms。输出仍是 40×40。画布裁切没有变慢。

## Electron 窗口

Linux x86_64，TigerVNC `:1`，Electron 44.7.0，`--desktop-gui-test --core-cpu-only`。没有 GPU。桌面构建是 `node scripts/build.mjs --fast`，`LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`。链接器否则找不到 `libstdc++`。

窗口先打开空白文档，画布状态是 `data-renderer=cpu`，`data-desktop-ready=true`，底部读出 `CPU · 24 ms · 0 图层`。然后用本机「Local design automation」对话框启用读写授权，再用 Electron 以 `ELECTRON_RUN_AS_NODE=1` 启动桌面同一入口 `figma-cli.mjs` 和 `cli.mjs`。`cli.mjs` 在页面上创建 120×80 的红色矩形和盖在中间的 40×40 蓝色矩形。窗口随后显示这两个图层，底部是 `CPU · 27 ms · 2 图层`。

对红色节点调用 `get_screenshot`，省略 `contentsOnly`：

| 检查 | 结果 |
| --- | --- |
| `contentsOnly` | false |
| `pixelSource` | `product-cpu-export` |
| PNG | 120×80，`width`/`height` 与 `original_width`/`original_height` 都是 120 和 80 |
| 重叠处像素 | 蓝 `[0,0,255,255]` |
| 角上像素 | 红 `[255,0,0,255]` |
| 无 bearer 取 URL | 401 |
| 同一 bearer 取 URL | 200，`image/png` |
| 默认 MCP 正文 | 以 URL 开头，没有内联 image |
| `contentsOnly: true` | 重叠处仍是红，字节与默认 PNG 不同 |

这不是 Figma 云端截图，也不是窗口或 GPU 画布的截屏。窗口里看到的是 CPU 画布上的两块矩形；MCP 取回的是同一节点范围的产品 CPU PNG。

## 未运行

| 项 | 状态 |
| --- | --- |
| Mac DMG、Windows ZIP、codesign、公证 | 不能在这台 Linux VM 上运行 |
| 硬件 GPU | NOT_RUN。本次启动禁用了硬件加速 |
| 官方 Figma Desktop 或 Cursor 连到这个监听器 | NOT_RUN。不把本机合约说成官方服务的像素或账号兼容 |
| 真实设计文件、117、G2/G5 | NOT_RUN。只用了合成矩形 |
| `enableBase64Response` 超过 256 KiB MCP 响应预算的大 PNG | NOT_RUN。这次默认结果是 URL；小 PNG 的内联路径只在 Node 测试里覆盖 |
