# 2026-12-11 全栈火焰图（Flamegraph） profiling 基础设施与构建 profile

## 1. 范围与目标

- **日期**：2026-12-11
- **分支**：`perf/flame-profiling-1211`
- **性质**：基础设施落地记录（脚本、构建 profile、CDP tracing 开关与文档），**不是**一次真实 GPU 性能测量结论。
- **目标**：为「Electron 主进程 / 渲染器 JS ↔ WASM 内核 ↔ Rust sidecar（`design-prepare`、`design-render`、桌面 backend、agent）↔ GPU 驱动」整条链路提供可复现的采样与火焰图入口：
  1. `design-studio/Cargo.toml` 的 `[profile.profiling]` 构建 profile；
  2. 统一入口 `scripts/profile-flame.mjs`（`--target=samply|cdp|inferno|xctrace`）；
  3. `frontend/design-desktop/scripts/profile-canvas.mjs` 可选 CDP `Tracing.start`；
  4. 纯单元测试 `scripts/profile-flame.test.mjs`。

## 2. 构建 profile 与符号保留

`[profile.profiling]`（`design-studio/Cargo.toml`）：

| 键 | 值 | 作用 |
|---|---|---|
| `inherits` | `"release"` | 保持 release 级优化，采样结果代表真实性能形状 |
| `debug` | `"line-tables-only"` | 行号表：火焰图可定位到源码行，体积远小于完整 debuginfo |
| `strip` | `"none"` | 不剥离符号 |
| `lto` | `false` | 关闭 Thin LTO，profiling 重编译链接快 |
| `codegen-units` | `16` | 并行 codegen，缩短迭代构建 |
| `[profile.profiling.build-override]` | `opt-level = 3` | override 不继承：build script/proc-macro 保持优化 |

配套约定：

- **Rust 帧指针**：Cargo profile 无法表达 `force-frame-pointers`，`profile-flame.mjs --keep-names` 在 cargo 构建时通过 `RUSTFLAGS` 注入 `-C force-frame-pointers=yes`，保证采样器能在优化代码中可靠展开栈。macOS 上同时补 `-C split-debuginfo=unpacked`（`RUSTFLAGS` 会遮蔽 `.cargo/config.toml` 的 target rustflags，需显式保留以跳过慢速 `dsymutil`）。
- **WASM 名字段**：`--keep-names` 使 `design-studio/scripts/build-web.py --profile profiling --keep-names` 保留 WASM `name` section，V8 CPU profile 中内核帧不再是匿名 wasm 地址。
- **默认关闭**：不带 `--keep-names` 时不计划、不执行任何 WASM/Rust 构建（负对照见测试 `planProfilingBuilds: default off`）。`RUSTFLAGS` 变化会使 Cargo 缓存失效触发一次全量重编，属预期一次性成本。
- `--stage-sidecars`（仅 samply/xctrace + `--keep-names`）：把 `target/profiling/` 的四个原生二进制显式覆盖到 `frontend/design-desktop/dist/{bin,sidecar}`，让被包裹的 Electron 运行真正执行 profiling 构建的 sidecar。这是对已暂存构建的**显式 profiling 覆盖**；`dist/build-manifest.json` 仍记录原构建，恢复常规产物请重跑 `build.mjs`。

## 3. 统一入口 `scripts/profile-flame.mjs`

纯 Node（仅 node 内置模块），转换/规划函数全部导出供纯单元测试；用法错误以退出码 2 失败关闭，运行失败退出码 1。`--dry-run` 只打印 JSON 计划，不执行、不写文件。

### 3.1 `--target=samply`：全进程树原生采样

```bash
cargo install --locked samply   # 一次性安装
node scripts/profile-flame.mjs --target=samply --keep-names --stage-sidecars -- \
  node frontend/design-desktop/scripts/profile-canvas.mjs FIXTURE.fd OUT_DIR
# 或包裹配对基准：
node scripts/profile-flame.mjs --target=samply -- \
  node frontend/design-desktop/scripts/benchmark-desktop.mjs FIXTURE.fd OUT BASE.app CAND.app
```

实际执行 `samply record --rate 1000 --output <out>/samply-profile.json --save-only -- <命令>`。

**覆盖范围（为什么能看到全栈）**：samply 采样的是被启动命令的**整个进程树**——Electron 主进程、Helper (Renderer/GPU/Utility) 子进程、以及它们派生的全部 Rust sidecar 都在同一份 profile 中；进程调用进入的用户态 GPU 驱动帧（macOS Metal/AGX 等系统库）同样出现在栈上。macOS/Windows 还采集 off-CPU 样本，锁/IPC 等待显示为具体栈而不是空档。符号解析依赖第 2 节的 profiling 构建；`samply load <file>` 在 Firefox Profiler 中打开并提供符号服务。

平台注意（诚实边界）：

- macOS 上系统签名二进制（如系统 `python`）会拒绝注入，无法被 samply 包裹；本仓库自编译的 Node/Electron/sidecar 不受此限。附着已运行进程需先 `samply setup` 自签名。
- Linux 需要 perf 事件权限（`kernel.perf_event_paranoid`），且目前只有 on-CPU 样本。
- 内核态驱动栈不在 samply 用户态采样范围内；GPU 硬件侧时间线用 3.4 的 Metal System Trace。

### 3.2 `--target=cdp`：V8 `.cpuprofile` 纯 JS 转换（零外部依赖）

```bash
node scripts/profile-flame.mjs --target=cdp --input=OUT_DIR/cpu-profiles.json --out=flames
```

输入兼容两种格式：`profile-canvas.mjs` 产出的 `cpu-profiles.json` 包络（`{profiles:[{target,profile}]}`，renderer + 各 worker），或单个标准 V8 `.cpuprofile`。每个目标输出三件套：

- `<tag>.folded`：Brendan Gregg / inferno 折叠栈，权重为 `timeDeltas` 微秒（跳过 0/负边界 delta）；
- `<tag>.speedscope.json`：speedscope sampled 格式（`unit: microseconds`），拖入 <https://www.speedscope.app/> 即可交互分析；
- `<tag>.flamegraph.html`：自包含 inferno 风格火焰图（暖色、点击缩放、Reset、子串搜索、悬停 self/total），`file://` 直接打开，无网络请求。

畸形输入（缺 nodes/samples、timeDeltas 不对齐、样本指向未知节点、父环、多父节点）一律显式报错，不产出半成品。

### 3.3 `--target=inferno`：真实 inferno 渲染

```bash
cargo install inferno
node scripts/profile-flame.mjs --target=inferno --input=OUT_DIR/cpu-profiles.json --out=flames
```

先折叠（或直接透传已有 `.folded` 文件），再经 `inferno-flamegraph --deterministic` 渲染 `<tag>.inferno.svg`。二进制缺失时失败关闭并提示安装命令；不想装工具就用 `--target=cdp` 的依赖-free HTML。

### 3.4 `--target=xctrace`：macOS Metal System Trace

```bash
node scripts/profile-flame.mjs --target=xctrace --time-limit=30 -- \
  node frontend/design-desktop/scripts/profile-canvas.mjs FIXTURE.fd OUT_DIR
```

实际执行 `xcrun xctrace record --template 'Metal System Trace' --output <out>/metal-system-trace.trace [--time-limit Ns] --launch -- <命令>`。模板同时记录 Metal API 调用、GPU 硬件计数器时间线与进程树 CPU 采样，补足 samply 看不到的 GPU 硬件侧。`.trace` 用 Instruments 打开，或 `xcrun xctrace export --input <file> --toc` 列出可导出的表。仅 darwin 可用（其他平台显式报错）；需要 Xcode command line tools，系统级附着受 SIP/权限约束。

## 4. `profile-canvas.mjs` 可选 CDP tracing（默认关闭）

`DESIGN_PROFILE_CDP_TRACING=1` 时，在既有 `Profiler.start`（renderer + worker）与 `contentTracing` 之外，对 renderer 附加 CDP `Tracing.start`：

- categories：`devtools.timeline,v8.execute,disabled-by-default-v8.cpu_profiler,gpu`；
- `transferMode: ReturnAsStream` + `traceConfig.recordMode: recordUntilFull`（内存有界）；
- 结束后 `Tracing.end` → 等待 `Tracing.tracingComplete`（60s 超时显式报错）→ `IO.read` 按 1 MiB 分块流式写入 `OUT_DIR/cdp-trace.json`，不在主进程整段缓冲；
- 失败非致命：记入 `events.json`（`cdp-trace-error`），V8 CPU profile 仍是主火焰图来源；`results.json` 记录 `cdpTracing` 开关状态。

默认（未设环境变量）行为与改动前完全一致：不启动 CDP tracing、不产生 `cdp-trace.json`。`cdp-trace.json` 可载入 Perfetto / `chrome://tracing`，与 `profile-flame.mjs --target=cdp` 的 CPU 火焰图互为补充（时间线 vs 聚合栈）。

## 5. 推荐端到端工作流

```bash
# 1) 常规桌面构建（刷新 dist 与 manifest）
node frontend/design-desktop/scripts/build.mjs --fast
# 2) profiling 构建 + 全进程树采样（WASM 保留名字、Rust 帧指针、sidecar 覆盖进 dist）
node scripts/profile-flame.mjs --target=samply --keep-names --stage-sidecars -- \
  node frontend/design-desktop/scripts/profile-canvas.mjs FIXTURE.fd OUT_DIR
# 3) JS/WASM 侧火焰图三件套
node scripts/profile-flame.mjs --target=cdp --input=OUT_DIR/cpu-profiles.json --out=OUT_DIR/flames
# 4) 原生 profile 在 Firefox Profiler 打开
samply load profiling-out/samply-profile.json
# 5) 需要 GPU 硬件时间线时（macOS）
node scripts/profile-flame.mjs --target=xctrace --time-limit=30 -- \
  node frontend/design-desktop/scripts/profile-canvas.mjs FIXTURE.fd OUT_DIR2
# 6) 恢复常规 dist 产物
node frontend/design-desktop/scripts/build.mjs --fast
```

## 6. 本次改动的验证范围（诚实声明）

**实际运行（macOS arm64，Node v24.12.0，本 worktree）**：

- `node scripts/check-repo-contracts.mjs`；
- `node --test scripts/profile-flame.test.mjs scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`（22 个 profile-flame 纯单元/CLI 测试：折叠权重精确性、speedscope 结构、HTML 转义与确定性、参数失败关闭、samply/xctrace/inferno 命令规划、`--keep-names` 构建计划、Cargo profile 契约、CDP tracing 默认关闭源码契约、cdp 端到端纯 JS 转换、inferno 缺失失败关闭）；
- `bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test`；
- 生成 HTML 的内嵌客户端 JS 通过 `node --check` 与最小 DOM stub 冒烟（渲染/缩放/搜索/复位）。

**未运行（不得外推）**：真实 `samply record`/`xctrace record` 采样、`[profile.profiling]` 的 Cargo/WASM 实际编译、真实 Electron `profile-canvas.mjs` 运行与 `cdp-trace.json` 实采。这些需要安装 samply/inferno/Xcode 工具链与已构建桌面产物，在具备环境的机器上按第 5 节执行后另行记录结论。
