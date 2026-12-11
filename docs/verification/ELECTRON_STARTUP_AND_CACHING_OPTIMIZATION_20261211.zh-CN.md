# Electron 冷启动瀑布消除与 V8/WASM 缓存（2026-12-11）

本记录只覆盖一台 macOS 机器上的代码改动与本地单元/契约验证：冷启动双 sidecar 探针的消除、V8 编译缓存与字节码缓存保护、COOP/COEP 跨源隔离、WASM 流式编译、main/preload 打包。**没有**运行真实 Electron GUI 启动、**没有**做打包安装验收、**没有**测量启动耗时数字；工作树内没有 Electron 二进制与 Rust sidecar 产物，这些验收保持 not_run。

## 环境

- macOS 26.3（25D125），Apple M2 Pro，16 GiB 统一内存；验证期间宿主处于内存压力状态（`process.availableMemory()` ≈ 183–316 MiB，`vm_stat` free+inactive ≈ 2 GiB）
- Node v24.12.0，Bun 1.4.0
- 基线 `306aebb02`（`origin/main`）；分支 `perf/electron-startup-cache-1211`，隔离工作树
- Go 明确不在本次范围内；Rust sidecar 源码未改动

## 改动

### 1. 冷启动双 sidecar 探针消除（`workspace-roots.mjs`、`main.mjs`）

- 原冷启动路径：`workspaceRoots.startup()` 先 spawn 一个一次性候选 sidecar（约 60 MB Rust 进程），跑 `health` + `workspace.list` + `catalog.list` 后杀掉，再 spawn 持久 sidecar。现在 `startup()`（恢复与首次选择两条路径）只做进程内轻量校验：`prepare()`/`verify()` 已覆盖 SQLite 16 字节头、dev/ino/birth 身份、WAL/SHM/journal 旁文件与 recovery 目录检查。
- 探针合并进唯一持久 sidecar：`backendCheck = health（协议/容量/传输版本校验）→ workspace.list + catalog.list`。该检查与 `createWindow()` 并行，窗口创建从不等待它（基线已并行于 health，本次把两个 store 打开证明也并入同一并行检查）。
- 用户发起的工作区切换（`stage()`/`commitWorkspaceSwitch()`）保留候选探针：切换必须先证明候选库可打开，才允许放弃当前根并 relaunch；这不是冷启动路径。
- **行为变化**：恢复的库若通过头校验但后端打不开（如未来 schema），不再回退到工作区选择对话框，而是窗口打开后显示后端不可用对话框；错误码为 `WORKSPACE_*`/`CATALOG_*` 时 detail 使用 `resultError` 的规范用户消息。渲染层 Home 仍会通过自身的 workspace-list 失败看到告警，工作区切换 UI 仍可用。

### 2. V8 编译缓存（`main.mjs`）

- 顶层 `module.enableCompileCache?.()`（try/catch 包裹）：宿主模块图在热启动时复用编译字节码。缓存目录不可用/只读只是优化未命中，绝不阻塞启动，也不是策略决定。
- `design-app` 特权 scheme 的 `codeCache: true` 与 `stream: true` 在基线已注册（本次保留）；≥1 MiB 资产经 `Readable.toWeb(createReadStream(...))` 流式响应 likewise 基线已有。

### 3. 字节码缓存不再被内存回收销毁（`memory-cleanup.mjs`）

- 移除所有 reclaim 原因下的 `session.clearCodeCaches({})`（原最小化/隐藏 2 秒后触发）。V8 字节码缓存是启动资产而非空闲工作内存：最小化、隐藏、挂起、锁屏、关窗、shutdown 都不再销毁它。
- 保留 HTTP 缓存清理、采样 worker 关闭、大文档场景修剪/释放、Sketch 会话释放与渲染器通知。测试改为阴性对照：任何 reclaim 原因都断言 `clearCodeCaches` 未被调用。

### 4. COOP/COEP 跨源隔离（`isolated-session.mjs`）

- `design-app://` 资产响应（含 index.html 文档）增加 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`，激活 `crossOriginIsolated` → 暴露 `SharedArrayBuffer` + `Atomics.waitAsync`。客户端 `preparation-channel.ts`/`native-preparation.ts` 的共享标志快速取消路径已存在，此前因 SharedArrayBuffer 未暴露而回退 4 ms 轮询。
- 全部 bundle 资产同源（blob:/data: 保持创建者源），`require-corp` 不会拦截渲染器资源；CSP、nosniff、Cache-Control 与 `resourcePath` 安全检查不变。真实 Chromium 中的 `crossOriginIsolated` 生效未在本地 GUI 验证（见「诚实范围」）。

### 5. `realpath(root)` 缓存（`security.mjs`）

- 每请求一次的 `realpath(root)` 改为按 root 的 promise 缓存（并发首请求共享一次系统调用；失败即逐出）。root 是宿主固定配置（rendererRoot/sharedFontsRoot），非调用方输入；每请求仍对 candidate 做 realpath + 包含性检查，bundle 内符号链接逃逸依旧 fail-closed。

### 6. macOS 内存采样：移除同步 vm_stat，异步采样恢复原记账（`document-capacity.mjs`）

- 删除启动路径上的 `execFileSync('/usr/bin/vm_stat')`；macOS 改为**异步** `execFile('/usr/bin/vm_stat')`（固定路径、无 shell、`LC_ALL=C`、1 s 超时、16 KiB 输出上限），经 `sampleMacosAvailableMemory` 解析后由顶层 `await` 在任何 importer 求值前 pin 住样本；子进程经继承机制拿到确切字节，绝不重采样。
- **记账语义保持不变**：仍为原 vm_stat `free + inactive` 记账（与 `capacity.rs` 及客户端解析器逐位对齐，刻意不含 speculative/purgeable，compressed 页本就在两个计数队列之外）。因此受压 Mac 上的文档工作集准入边界与原实现一致，**不再出现 libuv `process.availableMemory()` 不含 inactive 队列导致的额度收缩**。
- 兜底链：vm_stat 不可用/超时/输出非法 → `process.availableMemory()` → Linux `/proc/meminfo` MemAvailable → `os.freemem()`；事件循环在子进程运行期间不被阻塞。
- **恢复实测（本机，内存受压）**：回归版本（仅 libuv 计数）准入 ≈ 157 MiB；修正后 `STARTUP_MEMORY.available` ≈ 2.2 GiB（free+inactive），`DOCUMENT_MEMORY_BYTES` ≈ 1.2 GiB，回到原同步实现量级；异步 import 实测 ≈ 40 ms（不阻塞事件循环），继承路径无 spawn，非法继承额度仍在采样前 fail-closed 抛错。`test/runtime/document-capacity-runtime.test.mjs` 的 >65 MiB 大文档准入前提（需 ≳1050 MiB 工作内存）也随之恢复可满足（该运行时测试需真实 Rust sidecar，本工作树未运行）。
- **TLA 兼容性核对**：唯一 `require(esm)` 装载链（`native-render-shm.mjs → native-render-frame.mjs`）不经过本模块；worker 均为 ESM 且经继承跳过采样；`Bun.build` 保留顶层 await（单独 bundle 本模块后在 Node 中实测采样与 pin 正常），`dist/main.mjs`/`dist/preload.cjs` 重新打包并通过 `node --check`；main.test.mjs 的 data-URL 变换 harness 80/80 通过。
- `macosAvailableMemoryBytes` 纯解析器保留导出，作为与客户端/Rust 解析器的记账参照及其阴性对照测试；新增 `sampleMacosAvailableMemory(run)` 可注入边界测试：合法输出按 free+inactive 计数（speculative/purgeable 明确排除）、ENOENT/超时/非法输出均返回 undefined 进入兜底链。
- 两个依赖宿主内存的测试（>32 MiB 解析器、>64 MiB 分块传输）继续经生产子进程继承机制（`CORE_DOCUMENT_MEMORY_INHERITED=1` + `CORE_DOCUMENT_MEMORY_BYTES=1 GiB`，见 `test/fixtures/pinned-document-allowance.mjs`）固定准入额度：它们验证的是给定额度下的线协议/准入契约，不随宿主内存状态或采样路径（vm_stat 或兜底链）漂移。

### 7. WASM 流式编译与精确身份回退（`kernel/module.ts`、`kernel/initialization.ts`）

- 新增 `compileKernelAssetStreaming`：`fetch`（same-origin、redirect: error、lease signal）→ `response.body.tee()`；编译分支经计数 TransformStream 按**实际流式字节**约束后交给 `WebAssembly.compileStreaming`（Response MIME 固定 application/wasm）；身份分支累积同一份字节做 SHA-256——发布的哈希仍然证明被编译的确切字节，而非构建标签。
- 能力缺失（无 compileStreaming/TransformStream/tee、MIME 非 wasm）或流式尝试失败 → 返回 undefined，调用方回退到原缓冲 `readKernelAsset` + `WebAssembly.compile` + 哈希路径（规范错误来源）。fetch/HTTP/超限错误以与 `readKernelAsset` 相同的有界消息直接传播。
- 调用方显式传入字节/已编译模块的路径不经过流式 fetch；InitializationGate 的超时/迟到发布/身份不确定性语义不变（新增 5 个流式测试覆盖）。

### 8. main/preload 打包（`scripts/bundle-host.mjs` 新增、`build.mjs`、`package.mjs`、`verify-package.mjs`、`build-inputs.mjs`）

- `bun scripts/bundle-host.mjs`（build.mjs 在 renderer/cargo 并行分支中调用）用 `Bun.build` 把 `src/main.mjs` 的完整导入图打成单文件 `dist/main.mjs`（ESM、target node、whitespace/syntax 压缩、保留标识符），`src/preload.cjs` 打成 `dist/preload.cjs`（CJS）。外部依赖仅 `electron`、`./plugin-source.mjs` 与 node 内建模块。
- `plugin-source.mjs` 必须保持独立文件：它经 `new Worker(new URL(import.meta.url))` 自 spawn 为 worker，内联会让整个宿主 bundle 在该 worker 中执行。worker 入口（workspace-sqlite/preparation/document-codec/source-bitmap-samples）、运行时读取的 `preparation-methods-v1.ts`、辅助 preload 均保持原始 src 布局，所有 `new URL(..., import.meta.url)` / `createRequire(import.meta.url)` 引用语义不变（已逐一核对 bundle 输出）。
- `package.mjs` 仍复制 raw src 树（worker/运行时文件与打包验收测试需要），随后用 `dist/main.mjs`、`dist/preload.cjs` 覆盖 `staging/src/` 中的两个入口副本；缺失 bundle 产物时 fail-closed 拒绝打包。`desktopRuntimeFiles()` 增加这两个产物，`assertCurrentDesktopBuild` 强制其存在。
- `verify-package.mjs` 对这两个文件按 dist 产物字节比对（其余文件仍按 raw src 字节比对）；文件清单不变。
- 开发模式（`electron .`，main: src/main.mjs）继续运行 raw ESM 源码：main.test.mjs 等源码变换测试与免重建迭代不受影响。

## 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 violations（修正前后各复跑一次） |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 25 pass / 0 fail |
| `bun run --cwd frontend/design-desktop build:host` | PASSED，143 个宿主模块语法检查（node --check 并行池；TLA 修正后复跑通过） |
| `bun run --cwd frontend/design-desktop build:host:bun`（附加） | PASSED，143 个宿主模块经 Bun.Transpiler（含顶层 await 语法） |
| `bun run --cwd frontend/design-desktop test` | 修正后全量：888 tests：867 pass / 10 fail / 11 skipped（9 个失败为基线复现的既有环境失败，1 个为全量并行负载下的偶发 fs-watch 超时，见下；修正前全量 887 tests 的 2 个内存额度回归失败已消除） |
| `bun run --cwd frontend/design-client test:render-contracts` | 108 pass / 0 fail |
| `node --import ./scripts/node-ts-local-resolver.mjs --test src/kernel/module-lifecycle.test.mjs`（design-client 下，附加） | 21 pass / 0 fail（含 5 个新流式测试；真实 `WebAssembly.compileStreaming` 在 Node 中编译最小合法 WASM 并校验 tee 字节哈希） |
| `CORE_DESKTOP_TEST_SOURCE=<bundled-preload-dir>/ node --test test/preload.test.mjs`（附加） | 36 pass / 0 fail：打包后的 preload bundle 通过与打包验收相同的契约套件 |
| `bun scripts/bundle-host.mjs` + `node --check dist/main.mjs dist/preload.cjs`（附加） | dist/main.mjs ≈ 522 KiB 单文件；外部导入仅 electron/./plugin-source.mjs/node:*；语法通过；TLA 修正后重新打包复核 |
| `node --test test/main.test.mjs`（单独复跑，TLA 修正后） | 80 pass / 0 fail（含启动单后端断言、COOP/COEP 头断言；data-URL harness 正常等待顶层 await 采样） |
| `node --test test/document-capacity.test.mjs test/sidecar.test.mjs test/memory-cleanup.test.mjs test/sidecar-lifecycle.test.mjs test/transport-and-capacity-fastpath.test.mjs test/large-document.test.mjs`（TLA 修正后） | 55 pass / 0 fail（含新增异步采样器阴性对照；pinned-allowance 继承路径即真实继承分支） |
| `node --test test/document-capacity.test.mjs test/sidecar.test.mjs test/preparation-package.test.mjs test/memory-cleanup.test.mjs test/workspace-roots.test.mjs test/security.test.mjs test/build-inputs.test.mjs` | 55 pass / 0 fail（preparation-package 现以真实 staging 脚本验证 bundle 覆盖） |
| `node --test test/plugin-host.test.mjs`（单独复跑） | 8 pass / 0 fail（全量中的 fs-watch 偶发失败复核） |
| TLA 功能探针（附加，Node 直接 import 源模块与 Bun.build 单模块产物） | 异步采样 ≈ 40 ms 不阻塞事件循环；`STARTUP_MEMORY.available` ≈ 2.2 GiB、准入 ≈ 1.2 GiB（受压本机）；继承路径无 spawn；非法继承额度抛错；bundle 产物保留 TLA 且 pin 正常 |

### 既有失败（基线 `306aebb02` 上 stash 复现，与本改动无关）

- `design-agent-host.test.mjs` 6 个（4 个 provider 存储 + 2 个端口复用）与 `external-mcp-skills-host.test.mjs` 1 个：需要已构建的 `futureox-design-agent` Rust 二进制（工作树未构建，断言消息 "futureox-design-agent binary must be built"）。
- `packaged-mcp-path.test.mjs` 1 个：需要安装 `@electron/packager` 依赖与打包 Electron（"Install frontend/design-desktop dependencies before package-path verification"）。
- `production-assets.test.mjs` 1 个：需要真实捕获的 WASM 身份（`public/kernel/design_kernel_bg.wasm` 产物未构建，producerIdentityStatus 1 ≠ 2）。
- 负载性偶发（单独复跑均通过，与本改动无关）：修正前全量中 `design-agent-host` 的 "missing agent, early exit…" 以 `AGENT_TIMEOUT` ≠ `AGENT_EXIT` 失败（early-exit 夹具进程在负载下延迟，健康超时先触发）；修正后全量中 `plugin-host` 的 "plugin catalog watcher closes self-renamed Windows extended-length paths…" 以 fs-watch 刷新超时失败（单独复跑 8/8 通过）；`main.test` 的 "startup enables declared plugins…" 在首次全量运行偶发超时，后续单独与全量运行均通过。
- 修复了一个既有测试夹具缺口：`preparation-package.test.mjs` 的合成 checkout 未复制 repo 根 `scripts/fastscan.mjs`（build-inputs 的共享哈希器），导致真实 staging 脚本无法运行；补齐后该测试通过并实际验证了本次 bundle staging 改动。

### 受阻的附加检查（环境限制，诚实记录）

- `bun run --cwd frontend/design-client typecheck`（tsc --noEmit）：354 个错误全部级联自缺失的 `src/generated/design-kernel/design_kernel` 生成绑定（新工作树未运行 build:kernel）；改动文件自身除该既有生成导入外无类型错误。
- `bunx vitest run src/kernel/kernel-resources.test.ts src/import-fig-capacity.test.ts`：同样因缺失生成绑定在模块解析阶段失败（2 个文件，no tests）。readKernelAsset/InitializationGate 的运行时契约由 module-lifecycle.test.mjs（21 pass）覆盖。

## 诚实范围

- 未运行 Electron GUI、打包验收、真实 GPU 或启动耗时测量；COOP/COEP 在真实 Chromium 中激活 `crossOriginIsolated` 的效果、`enableCompileCache` 在 asar 内的命中率、bundle 后 packaged 启动的实际收益均待后续真机验收。
- 头契约由 main.test.mjs 协议断言覆盖；SharedArrayBuffer 快速取消路径由既有 native-preparation 测试覆盖（其 waitAsync 阴性对照不变）。
- macOS 准入记账已恢复为原 `free + inactive` 语义（异步 vm_stat + 顶层 await pin），受压宿主额度与原实现一致；早先 libuv `process.availableMemory()` 造成的额度收缩（约 1 GiB → 157 MiB）已修正，不再是产品行为收缩。vm_stat 异步采样在真实受压宿主上的时序与兜底链命中仍待真机验收。
