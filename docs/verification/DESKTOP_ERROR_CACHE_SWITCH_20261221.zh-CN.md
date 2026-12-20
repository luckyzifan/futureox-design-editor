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

### 5. 深度补充：客户端单行失败摘要、主机存储原子化与缓存边界

- 新增 `frontend/design-client/src/bounded-error.ts`：
  - `boundedErrorSummary()` 只读取 Error 自身 message（不读取栈/任意 getter），去除控制字符、BiDi、多行文本与主机路径样式片段，按上限截断且不拆开 UTF-16 代理对；
  - `createBoundedFailureReporter()` 按操作 5 秒窗口抑制重复失败，每个窗口只输出一条有界控制台摘要（下一次输出带 `(+N)` 抑制计数），并只在该窗口调用一次本地错误记录；sink/record 抛错不会影响调用方，时钟回退时 fail-open。
- `automation/bridge.ts` 的注册失败与编辑历史写入失败改用上述 reporter，同时通过 `recordLocalError('automation', ...)` 写入有界本地诊断（保留分类代码与请求编号，不写文档/路径/令牌/原文）；`render-worker.ts` 的 resident capture 重建与交互文档回收失败改用同一 reporter（可选渲染诊断仍记录 content-free failure 分类），开发态 `DESIGN_POSE` 也只输出有界摘要。
- 桌面主机错误上报继续补齐静默路径并保持有界：
  - `host-error-log.mjs` 新增 `plugin-storage-registry`、`recent-documents-read`、`recent-documents-persist`、`skills-scan` 固定操作词条；
  - `plugin-storage-host.mjs` 的注册表写入改为串行队列 + `writeFileAtomic`（0o600），避免并发 `begin`/reconcile 互相覆盖或留下半个 JSON；注册表读取失败和 scope 清理失败走可注入的默认共享 reporter；
  - `recent-documents.mjs` 对快速连续 `add/clear` 合并为最新快照写入，读取损坏/超限记录与写入失败均通过共享 reporter 上报，不再静默丢弃；
  - `skills-host.mjs` 的禁用集缓存按当前 `skillsDir` 路径失效（切换本地 profile 目录后不会沿用旧禁用状态），并报告非缺失目录扫描失败；
  - 移除 `ipc-plugin-handlers.mjs` 启动时无条件的 `LOCAL_PLUGINS_ENABLED` 控制台日志。
- 客户端缓存边界：
  - `local-home-meta.ts` 将文档→文件夹映射限制为 256 条（旧条目按插入顺序淘汰），`sanitizeMeta` 读取旧存储时同样限长，避免长会话/localStorage 状态无限增长；
  - `home-artboard-preview.ts` 的 48 条预览 URL 缓存改为命中即刷新 LRU，并提供 `clearHomePreviewCache()` 统一撤销 object URL；
  - `desktop-session.ts` 仅当热缓存 `confirmed.revision` 与主机返回值一致时才复用其 `snapshot`，避免 revision 已变化时把旧快照作为新 revision 的保留缓存。
- `workspace-pager.test.ts`、`desktop-session-warm-switch.test.ts`、`bounded-error.test.ts`、`automation/bridge-failure-log.test.ts`、`local-home-meta.test.ts`、`home-artboard-preview-cache.test.ts` 及桌面主机新测试覆盖上述路径；仓库 ratchet 仍为基线已有的 23 项（未新增空 catch、非空断言或文件行数预算）。

### 6. 跨语言与内存边界审计结论（本轮未改 Rust/原生代码）

- `design-native-accel/csrc/abi_layout.h` 与 Rust `RawOutlineCmd` 的尺寸/对齐/偏移常量断言保持 28 字节、4 字节对齐；`design-mobile-ffi/include/futureox_mobile_ffi.h` 与 Rust `const` 断言对 policy/camera/touch 布局一致；`WorkerPool` 仍为由调用方参与、`Arc`/取消标志和 panic 隔离的持久有界池，未发现需要在本轮修改的借用或数据对齐回归。
- 本轮新增的客户端缓存路径只保留有界条目；没有把原生栈改成额外复制路径。
- 复核 `design-native-accel` 的 C/C++ SIMD 读取路径：`spatial_simd.cpp` 对 f32/f64 列使用 `vld1q_*`/`_mm*_loadu_*`，对 32 位与 64 位目标均不要求 16/32/64 字节像素对齐；`gpu_buffer_simd.rs` 的 `&[u8]`→`&[f32]` 仅在长度与 4 字节对齐检查通过后构造；`futureox_mobile_snap_guides_f64` 直接流式迭代调用方 f64 缓冲，不加临时 `Vec` 分配（`leak_accounting` 覆盖）。

## 验证

以下均在上述 worktree 与构建产物中运行。

```sh
bun run --cwd frontend/design-client typecheck
cd frontend/design-client && bun run test:render-contracts
cd frontend/design-client && ./node_modules/.bin/vitest run \
  src/bounded-error.test.ts src/automation/bridge-failure-log.test.ts \
  src/local-home-meta.test.ts src/home-artboard-preview-cache.test.ts \
  src/workspace-pager.test.ts src/desktop-session-warm-switch.test.ts \
  src/automation/bridge.test.ts src/kernel/gpu/fallback-diagnostics.test.ts src/local-diagnostics.test.ts
cd frontend/design-desktop && node --test \
  test/host-error-log.test.mjs test/figma-mcp-host.test.mjs \
  test/plugin-host.test.mjs test/plugin-catalog.test.mjs \
  test/plugin-storage.test.mjs test/recent-documents-persist.test.mjs \
  test/recent-documents-windows.test.mjs test/skills-host-state-cache.test.mjs \
  test/skills-host-locale-3419.test.mjs test/windows-ui-launch-2247-2253.test.mjs \
  test/desktop-security-persistence-2765-2767.test.mjs test/main.test.mjs
```

- TypeScript `tsc --noEmit` 通过（在重新生成 desktop-dev WASM 绑定后）。
- 桌面主机定向测试全部通过（新增/既有 host error、插件存储、近期文档、skills、main 流程，共 25+ 项；`host-error-log` 覆盖新增固定操作词条与默认 reporter 共享同一有界快照；`plugin-storage` 覆盖串行原子注册表写入与清理失败上报；`recent-documents-persist` 覆盖批量合并与读写失败上报；`skills-host-state-cache` 覆盖动态目录缓存失效与扫描失败上报）。依赖已构建 `futureox-design-agent` 二进制的两项外部 MCP/agent 集成用例在本环境未提供该测试二进制，单独跳过/失败于前置条件，不属于本次变更。
- 客户端：`bounded-error.test.ts`、`automation/bridge-failure-log.test.ts`、`local-home-meta.test.ts`、`home-artboard-preview-cache.test.ts`、`workspace-pager.test.ts`、`desktop-session-warm-switch.test.ts`、`automation/bridge.test.ts`、`fallback-diagnostics.test.ts`、`local-diagnostics.test.ts` 共 39 项通过；`test:render-contracts` 131 项通过；`desktop-transport-autosave-dedupe.test.ts -t 'warm cache re-entry'` 通过。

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
  cd design-studio && cargo test --locked --offline --profile desktop-dev \
    -p futureox-design-mobile-ffi --test abi_layout --test leak_accounting
  ```
  - `outline_cmd_abi_matches_shared_c_header_layout` 通过（1 passed；78 filtered）。
  - `simd_byte_slices_accept_one_byte_offsets_without_alignment_preconditions` 通过（1 passed；78 filtered）。
  - mobile FFI `abi_layout` 2 项（布局/对齐与错位指针 fail-closed）与 `leak_accounting` 1 项（session churn 与 snap 查询零 Rust 分配泄漏）通过。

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
- 追加运行完整产品回归（同一 macOS Metal 真实 Electron 窗口、Rust SQLite sidecar，`desktop-dev` 构建）：
  ```sh
  node frontend/design-desktop/test/check-e2e-product-regression.mjs \
    --output=/abs/path/product-regression.json
  ```
  结果：`status=passed`、`stepsPassed=5`、`pageErrors=0`、`fixturesUnchanged=true`；覆盖冷启动/沙箱、`.fig`/`.sketch` 连续缩放与导入、画布绘制/移动/检查器/自动布局/撤销重做、SQLite 自动保存与全进程重启/目录重开，以及 `.fd`/1x/2x PNG/`.fig`/`.sketch` 导出与回读。
- 构建产物 `dist/build-manifest.json` 与当前 source 输入比对为 `manifest current: true`。

## 未覆盖

- 未在 Windows、Linux、Android、iOS 实机运行；未重新跑原生 GPU/软件参考导出矩阵，因为本轮未改 Rust/C/C++/着色器或导出数学。
- 未做真实 GPU 帧时或跨平台计时基准；`isWellFormed`/流式解压只由单测功能与代码路径验证，不把 Node 单测外推为 Electron 帧时提升。
- 仓库既有 `workspace-session.test.ts` 的 3 项计时/自动保存用例及 `desktop-transport-autosave-dedupe.test.ts` 的 2 项既有计时用例在干净 `origin/main` 基线上已失败（本轮未改其逻辑）。
