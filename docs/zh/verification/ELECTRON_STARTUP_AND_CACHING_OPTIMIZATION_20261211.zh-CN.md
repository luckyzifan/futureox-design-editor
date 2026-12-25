# Electron 冷启动瀑布消除与 V8/WASM 缓存（2026-12-11）

12 月 11 日的分支记录与 12 月 12 日在 `484343334` 主线上的集成结果分别列出。两次使用不同的构建和依赖。

## 环境

- macOS 26.3（25D125），Apple M2 Pro，16 GiB 统一内存；验证期间宿主处于内存压力状态（`process.availableMemory()` ≈ 183–316 MiB，`vm_stat` free+inactive ≈ 2 GiB）
- Node v24.12.0，Bun 1.4.0
- 基线 `306aebb02`（`origin/main`）；分支 `perf/electron-startup-cache-1211`，隔离工作树
- Go 明确不在本次范围内；Rust sidecar 源码未改动

## 改动

### 1. 冷启动双 sidecar 探针消除（`workspace-roots.mjs`、`main.mjs`）

- 正常启动先校验所选目录与数据库文件身份，再在候选 sidecar 上验证协议、内存额度和两个 SQLite 库。恢复工作区与首次选择均在核验成功后才发布，首次选择同时持久化。这个 sidecar 随后负责该会话。
- 打不开的已存工作区会重新显示选择器。用户选择的新根打不开、目录在探测期间被替换或选择记录写入失败时，宿主回收候选 sidecar 并保留原选择。主动切换仍使用独立候选探针。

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

- `compileKernelAssetStreaming` 以同源、禁止重定向和可取消的方式读取内核。流式路径在分成两路之前按实际字节数限制响应。一份交给 `WebAssembly.compileStreaming`，另一份用于 SHA-256。
- 缺少流式 API 时由已有缓冲加载器获取资源。已开始读取的响应在 MIME 不匹配或流式编译器拒绝时复用同一份已校验字节进行缓冲编译。超限响应直接返回错误。
- 调用方显式传入字节/已编译模块的路径不经过流式 fetch；InitializationGate 的超时/迟到发布/身份不确定性语义不变（新增 5 个流式测试覆盖）。

### 8. main/preload 打包（`scripts/bundle-host.mjs` 新增、`build.mjs`、`package.mjs`、`verify-package.mjs`、`build-inputs.mjs`）

- `bun scripts/bundle-host.mjs`（build.mjs 在 renderer/cargo 并行分支中调用）用 `Bun.build` 把 `src/main.mjs` 的完整导入图打成单文件 `dist/main.mjs`（ESM、target node、whitespace/syntax 压缩、保留标识符），`src/preload.cjs` 打成 `dist/preload.cjs`（CJS）。外部依赖仅 `electron`、`./plugin-source.mjs` 与 node 内建模块。
- `plugin-source.mjs` 必须保持独立文件：它经 `new Worker(new URL(import.meta.url))` 自 spawn 为 worker，内联会让整个宿主 bundle 在该 worker 中执行。worker 入口（workspace-sqlite/preparation/document-codec/source-bitmap-samples）、运行时读取的 `preparation-methods-v1.ts`、辅助 preload 均保持原始 src 布局，所有 `new URL(..., import.meta.url)` / `createRequire(import.meta.url)` 引用语义不变（已逐一核对 bundle 输出）。
- 构建清单记录 `dist/main.mjs` 和 `dist/preload.cjs` 的 SHA-256。打包先与清单核验，再核对暂存副本。验包直接用清单核对归档内的两个入口。worker 和运行时读取的其他源文件按原布局核验。
- 开发模式（`electron .`，main: src/main.mjs）继续运行 raw ESM 源码：main.test.mjs 等源码变换测试与免重建迭代不受影响。

## 12 月 11 日分支验证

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

## 12 月 11 日验证范围

- 未运行 Electron GUI、打包验收、真实 GPU 或启动耗时测量；COOP/COEP 在真实 Chromium 中激活 `crossOriginIsolated` 的效果、`enableCompileCache` 在 asar 内的命中率、bundle 后 packaged 启动的实际收益均待后续真机验收。
- 头契约由 main.test.mjs 协议断言覆盖；SharedArrayBuffer 快速取消路径由既有 native-preparation 测试覆盖（其 waitAsync 阴性对照不变）。
- macOS 准入记账已恢复为原 `free + inactive` 语义（异步 vm_stat + 顶层 await pin），受压宿主额度与原实现一致；早先 libuv `process.availableMemory()` 造成的额度收缩（约 1 GiB → 157 MiB）已修正，不再是产品行为收缩。vm_stat 异步采样在真实受压宿主上的时序与兜底链命中仍待真机验收。


## 12 月 12 日集成验证

- 三个工作区回归在修正前均失败，修正后工作区套件 17 项通过。真实 Node→Rust sidecar 对更高版本的 SQLite 工作区返回 `WORKSPACE_UNAVAILABLE`，被拒绝的进程已退出。在临时目录中重新选择成功，选择记录指向第二个目录，持久 sidecar 继续响应。该项以脚本驱动目录对话框。真实 sidecar 保存、重开与恢复的既有套件另有 5 项通过。
- 修正前，WASM MIME 不匹配或流式编译被拒绝会丢弃第一次读取的响应，实际字节超限也会进入重试。两项针对性断言先失败，修正后模块生命周期套件 21 项通过。另以等长字节改写宿主 bundle 证明旧预检会放行，修正后构建预检与打包暂存套件 7 项通过。
- 宿主相关 15 个测试文件共 174 项通过，包括工作区及打包预检。单独指定打包 preload 的契约 37 项通过。渲染契约 108 项、仓库脚本入口 25 项通过。资源加载与 FIG 容量两套测试 10 项通过，2 项需要可选外部 FIG 文件并自动跳过。
- 在 macOS arm64 使用 Electron 44.7.0，以包中的目录布局启动本轮构建的 main、preload 与 Vite 生产前端，复用本机原生程序和 WASM。独立临时用户目录从 Home 新建设计，真实 CPU 画布完成呈现，协议错误数为 0。窗口报告 `crossOriginIsolated` 为真，`SharedArrayBuffer`、`Atomics.waitAsync` 均可用，sandbox、contextIsolation、webSecurity 开启。客户端 TypeScript 检查通过。
- 这轮检查覆盖应用入口和 CPU 呈现。签名安装包、冷暖启动耗时、V8 字节码命中率和真实 GPU 像素差异尚无本轮数据。

## 普通工作区冷启动对照

在 macOS arm64、Electron 44.7.0、1440 × 940 CSS 像素、DPR 2 上逐次启动新进程。每次克隆同一个已存默认工作区与空 SQLite 数据库模板，给用户目录和临时缓存单独分配目录，保留系统文件缓存。通过测试入口指定这些目录，未传隔离工作区、smoke 或 acceptance 参数。窗口实际可见，两组都验证了正常工作区恢复路径。

表中时间从启动进程算起，分别截至 Home 的新建设计按钮可用，以及通过该按钮新建设计后 CPU 画布首次报告就绪。所有变体使用同一份原生 sidecar、design-prepare、字体及 WASM。WASM SHA-256 为 `d6fdba09fa32758d06c46bcf06ebf8789e8960b6bc3fc283b0291a79240e5658`。计时结束后销毁测试窗口。此处没有测量文档保存、复杂页面或 GPU 精度。

前三组以 A 表示对应主线产品入口、B 表示候选打包入口。第一组以 `484343334` 为基线。第二和第三组以 `f11e4c082` 为基线，第三组使用最终宿主 bundle（SHA-256 `07593c1f813980026ca4e355ba2a4aaf4346a49df8f929932be85146a4b36c24`）。最后一组两侧都使用这个候选宿主，仅将 A 的 WASM 加载恢复成主线缓冲实现。负载为每次启动时和退出时系统的一分钟均值。

| 对照 | 次序 | Home 可操作 ms | 首 CPU 清晰帧 ms | SQLite sidecar 启动数 / Home 前退出数 | 负载 起 → 止 |
| --- | --- | ---: | ---: | ---: | ---: |
| 484343334 | 1-A | 2,843.42 | 4,470.76 | 2 / 1 | 31.3 → 35.6 |
| 484343334 | 2-B | 3,149.61 | 4,478.12 | 1 / 0 | 35.6 → 35.9 |
| 484343334 | 3-B | 2,814.79 | 3,701.63 | 1 / 0 | 35.9 → 37.8 |
| 484343334 | 4-A | 2,764.02 | 4,012.00 | 2 / 1 | 37.8 → 39.6 |
| f11 初次集成 | 1-A | 5,315.61 | 7,763.04 | 2 / 1 | 45.2 → 41.5 |
| f11 初次集成 | 2-B | 9,928.74 | 13,922.48 | 1 / 0 | 41.5 → 40.5 |
| f11 初次集成 | 3-B | 3,809.31 | 5,264.64 | 1 / 0 | 40.5 → 41.8 |
| f11 初次集成 | 4-A | 4,404.23 | 6,064.62 | 2 / 1 | 41.8 → 43.6 |
| f11 最终 | 1-B | 5,455.23 | 7,313.05 | 1 / 0 | 35.1 → 35.0 |
| f11 最终 | 2-A | 5,450.88 | 8,220.20 | 2 / 1 | 35.0 → 33.7 |
| f11 最终 | 3-A | 2,922.23 | 4,295.61 | 2 / 1 | 33.7 → 33.3 |
| f11 最终 | 4-B | 3,844.39 | 5,038.36 | 1 / 0 | 33.3 → 33.9 |
| 仅 WASM 加载 | 1-A | 4,398.76 | 5,321.52 | 1 / 0 | 36.3 → 40.4 |
| 仅 WASM 加载 | 2-B | 3,660.28 | 5,012.39 | 1 / 0 | 40.4 → 41.2 |
| 仅 WASM 加载 | 3-B | 3,557.87 | 4,677.13 | 1 / 0 | 41.2 → 42.0 |
| 仅 WASM 加载 | 4-A | 2,680.96 | 3,786.95 | 1 / 0 | 42.0 → 40.9 |

最终四轮中，两次主线启动的 Home 中位数是 4,186.56 ms，候选是 4,649.81 ms。首帧中位数分别为 6,257.91 ms 和 6,175.71 ms。按相邻轮次配对，候选的 Home 分别多用 4.35 和 922.16 ms，首帧分别少用 907.15 ms、多用 742.75 ms。每次普通启动都省下一个临时 SQLite 进程。这组数据没有证明默认 Home 提速。

固定候选宿主后，缓冲与流式加载的 Home 中位数分别为 3,539.86 和 3,609.08 ms，首帧中位数为 4,554.24 和 4,844.76 ms。流式相对缓冲的两个首帧差值为 −309.13 和 +890.18 ms。在这台繁忙机器上，两组均未显示稳定的首帧提速。最终四个样本均在计时结束后主动关闭窗口时收到本机在线状态写入的提示，保存行为另由真实 sidecar 测试覆盖。

f11 合并后的启动相关宿主套件 136 项通过，工作区套件另有 23 项通过。慢启动确认期间打开完成的候选进程，在继续、取消和对话框失败三个用例中均符合预期的所有权。真实 sidecar 5 项、打包 preload 41 项、WASM 生命周期 21 项、渲染契约 108 项、仓库脚本 25 项通过。147 个宿主模块通过语法检查，仓库契约零违规，客户端 TypeScript 检查及 Vite 生产构建通过。最终 bundle 的独立实窗 smoke 复核了跨源隔离、共享取消 API、CPU 呈现和零协议错误。
