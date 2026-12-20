# 桌面错误日志、渲染回退输出与热切换缓存 · 2026-12-21

## 范围与基线

- 分支 `perf/audit-foundation-1220`，基线 `origin/main` `3a802f391`（集成 #4419、#4376 后的 main）。
- 平台：macOS arm64、Apple Metal WebGPU、Electron 44.7.0、Node 24.12.0；`desktop-dev` 构建。
- 本轮只改桌面主机错误上报、客户端可选渲染回退日志、工作区标签页缓存与热切换路径，以及真实 Electron 连续操作测试入口；未改渲染数学、导出或 PNG/读回/HDR/软件参考路径。

## 变更

### 1. 桌面主机错误日志共享与错误封装

- `host-error-log.mjs` 新增 `configureHostErrorLog`，让 `main.mjs` 配置的同一有界 `host-errors-v1.json` 同时接收 `preparation`、`automation-bridge`、`native-render-shm`、插件扫描与 Figma MCP 等模块的默认 reporter。显式传入选项的 reporter 仍保持隔离，便于测试和嵌入方使用。
- 新增固定操作键：`plugin-refresh`、`plugin-storage-reconcile`、`figma-mcp-start`、`single-instance-lock`、`external-mcp-autoconnect`、`linux-mime-register`、`interface-locale-save`；把插件目录扫描/刷新/存储清理与 `main.mjs` 中此前静默的异步失败统一封装为该有界日志。
- 日志仍只接受固定操作键、级别、时间和抑制次数，不读取异常文本、栈、路径或文档内容；控制台只输出单行摘要。
- `figma-mcp-host.mjs` 对本机回环启动失败原因做 token 与主机路径净化；同时修复空 token 时 `replaceAll('', ...)` 把占位符插入每个字符的问题。

### 2. 客户端可选渲染回退日志

- 新增 `kernel/gpu/fallback-diagnostics.ts`：15 处 WebGPU 可选能力回退（合成器特化、画布高斯/空间模糊、小型精确盒、配对显示滤波、硬件线性显示滤波等）不再把完整 `Error` 对象和栈直接打印到控制台，而是：
  - 通过 `recordLocalError('render', error, 'OPERATION_FAILED')` 写入现有有界本地错误日志（分类代码 + 请求编号，无原文/路径/文档内容）；
  - 控制台仅输出一条 `[render-fallback] ...` 单行摘要，首行错误信息截断到固定上限并去除控制字符与多行校验文本。

### 3. 工作区热切换与压缩交换缓存

- `desktop-session.ts` 的 `rememberWorkspaceEncoding` 在热缓存重新准入时保留已有 `retained` 快照及其 `swapSource`；当 `validatedJson` 因大文本预算被丢弃、调用方以空 JSON 重新登记时，不再把 `{ kind: 'json', json: '' }` 写入压缩交换缓存。此前该路径会让大文档标签页在再次换出时直接淘汰而不是进入 zswap。
- `workspace-pager.ts`：
  - 原始 deflate 交换页的恢复优先使用流式 `DecompressionStream('deflate-raw')` + 严格 UTF-8 解码，避免在热切换主线程同步 `inflateSync` 阻塞；无流环境仍回退同步解码，输出逐字节一致。
  - 页面换出前的孤立代理/BOM 检查使用原生 `String.prototype.isWellFormed()`，保留原标量扫描回退，避免对多 MiB 文档逐 code unit 循环。

### 4. Home 预览状态回收与真实窗口测试入口

- `LocalHome.tsx` 在列表刷新/切换集合时回收已不在当前列表中的预览 URL、重试次数与已见键，避免长会话中旧 revision 的预览状态累积。
- `test/desktop-review/opening.mjs` 将 Sketch 模式返回首页的定位器从 `button` 修正为当前文件菜单实际的 `menuitem` 角色，使 `workspace-opening-sketch` 连续打开/切换/回访用例可以在当前 main 上执行。

### 5. 跨语言与内存边界审计结论（本轮未改 Rust/原生代码）

- `design-native-accel/csrc/abi_layout.h` 与 Rust `RawOutlineCmd` 的尺寸/对齐/偏移常量断言保持 28 字节、4 字节对齐；`design-mobile-ffi/include/futureox_mobile_ffi.h` 与 Rust `const` 断言对 policy/camera/touch 布局一致；`WorkerPool` 仍为由调用方参与、`Arc`/取消标志和 panic 隔离的持久有界池，未发现需要在本轮修改的借用或数据对齐回归。
- 本轮新增的客户端缓存路径只保留有界条目；没有把原生栈改成额外复制路径。

## 验证

以下均在上述 worktree 与构建产物中运行。

```sh
bun run --cwd frontend/design-client typecheck
cd frontend/design-desktop && node --test test/host-error-log.test.mjs test/figma-mcp-host.test.mjs test/plugin-host.test.mjs test/plugin-catalog.test.mjs test/main.test.mjs
cd frontend/design-client && ./node_modules/.bin/vitest run src/workspace-pager.test.ts src/kernel/gpu/fallback-diagnostics.test.ts src/local-diagnostics.test.ts
```

- TypeScript `tsc --noEmit` 通过。
- 桌面主机测试：`host-error-log`、`figma-mcp-host`、插件宿主/目录与 `main.test.mjs` 全部通过（含模块默认 reporter 共享同一有界快照、路径/token 净化、空 token 回归）。
- 客户端：`workspace-pager.test.ts` 4 项（含流式恢复与无 `DecompressionStream` 同步回退、BOM/孤立代理拒绝）、`fallback-diagnostics.test.ts` 单行日志与本地诊断记录、`local-diagnostics.test.ts` 均通过；`desktop-transport-autosave-dedupe.test.ts -t 'warm cache re-entry'` 通过。

构建与契约：

```sh
cd frontend/design-desktop && node scripts/build.mjs --fast
node scripts/check-repo-contracts.mjs
node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs
```

- `desktop-dev` WASM、sidecar、renderer 构建成功。
- 仓库契约 0 violations；契约/测试入口测试 28 项通过。
- 现有仓库 ratchet 基线在基线提交上已有旧计数漂移；本轮新增文件/改动不增加列出的文件行数预算，也未新增空 catch 或 `vi.stubGlobal`。
- 原生边界只读审计复核：
  ```sh
  cd design-studio && cargo test --locked --offline --profile desktop-dev \
    -p futureox-design-native-accel --lib outline_cmd_abi_matches_shared_c_header_layout
  cd design-studio && cargo test --locked --offline --profile desktop-dev \
    -p futureox-design-native-accel --lib simd_byte_slices_accept_one_byte_offsets_without_alignment_preconditions
  ```
  两项均通过（1 passed；其余 78 filtered）。

真实 Electron 连续操作（macOS Metal，`reviewEnvironment` 1024 MiB，硬件 WebGPU）：

```sh
node scripts/run-desktop-review.mjs \
  --candidate="$(git rev-parse --show-toplevel)" \
  --case=siblings-figma --case=siblings-sketch \
  --case=workspace-opening-figma --case=workspace-opening-sketch \
  --case=layout-shortcuts
```

结果：**5/5 PASSED，`DESKTOP_REVIEW status=PASSED scope=single-local-desktop`**。

- `siblings-figma` / `siblings-sketch`：真实窗口导入、图层拖拽、创建图形、Figma 改色、连续撤销与像素哈希恢复一致。
- `workspace-opening-figma` / `workspace-opening-sketch`：两个本地文档冷打开、切换标签页、Ctrl+Tab 切换、返回 Home 再回访缓存标签页，打开阶段无重复 banner，精确帧就绪。
- `layout-shortcuts`：真实产品 Electron 入口的布局快捷操作通过。

## 未覆盖

- 未在 Windows、Linux、Android、iOS 实机运行；未重新跑原生 GPU/软件参考导出矩阵，因为本轮未改 Rust/C/C++/着色器或导出数学。
- 未做真实 GPU 帧时或跨平台计时基准；`isWellFormed`/流式解压只由单测功能与代码路径验证，不把 Node 单测外推为 Electron 帧时提升。
- 仓库既有 `workspace-session.test.ts` 的 3 项计时/自动保存用例及 `desktop-transport-autosave-dedupe.test.ts` 的 2 项既有计时用例在干净 `origin/main` 基线上已失败（本轮未改其逻辑）。
