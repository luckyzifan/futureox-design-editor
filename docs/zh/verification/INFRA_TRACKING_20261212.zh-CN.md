# 2026-12-12 验收基础设施、质量门禁与发布清单对照

复核提交：`7e6c34ec1`（`fix/infra-meta-1212` 基于的 `origin/main`）。
本文只记录本机实际执行过的命令和结果；没有执行真实 GPU Electron、Windows/Linux 硬件、签名安装包或外部 AI 客户端会话。

## 票状态

| 票 | 2026-12-12 状态 | 本轮结论 |
| --- | --- | --- |
| [#2323](https://github.com/luckyzifan/futureox-design-editor/issues/2323) | 开放（曾因 #2328 关闭后重开） | 平台矩阵、进程树清理、性能脚本和跨维度 JSON 入口已有落地；本轮补齐 full-format/layer-conversion 覆盖标签、kernel 绑定预检、打包 GUI journey 临时目录清理和 `capture-perf-metrics`。真实 GPU 验收仍不在本地矩阵内。 |
| [#2172](https://github.com/luckyzifan/futureox-design-editor/issues/2172) | 开放 | `f83d72b3d` / `67b567f95` 已合入 Rust fmt/clippy/test、前端 typecheck/Vitest 分片和 macOS desktop 门禁；失效 `biome lint` 脚本已移除。本轮补上 `test:render-contracts` / `test:renderer-contracts` 的 CI 步骤。 |
| [#88](https://github.com/luckyzifan/futureox-design-editor/issues/88) | 开放 | 3 份 `0.0.0.1` 组件清单来自真实 DMG/DEB/ZIP，仍有 package 级 gap；本轮修复 Noto CJK 字体版本元数据、TTF `name` 表版本回退，并增加真实记录与生成器 fail-closed 测试。正式签名包未提供。 |
| [#84](https://github.com/luckyzifan/futureox-design-editor/issues/84) | 开放 | 只有 fail-closed 外部客户端 harness/清单；没有安装包和客户端会话，全部 `NOT_RUN`。 |
| [#85](https://github.com/luckyzifan/futureox-design-editor/issues/85) | 开放 | `release-desktop-session` 对缺失包写 `not_launched`/`not_closed`，所有步骤 `not_run`；正式包未提供。 |
| [#91](https://github.com/luckyzifan/futureox-design-editor/issues/91) | 开放 | 33 项中 30 项 completed closed；#61/#71/#72 `not_planned`；#84/#85/#88 开放。计数不变。 |
| [#131](https://github.com/luckyzifan/futureox-design-editor/issues/131) | 开放 | 原映射中的渲染/格式/保真票保持 2026-12-08 状态；#1507 仍开放。没有新的 Mac Metal/六宫格/安装包测量。 |
| [#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) | 开放 | 正文点名的子项仍为 completed；父项继续跟踪未闭合差异。没有新的 Sketch/Figma 原生对照。 |

## 本轮实现的自动化覆盖

- `scripts/run-platform-matrix.mjs`：每个计划返回 `requiredCoverage`、`coverage`；`full-format` 与 `layer-conversion` 是必需共享覆盖，请求的 `cpu`/`webgpu`/`native` 必须有对应 suite。Vitest 前检查生成内核绑定，缺失时打印 `build:kernel` 命令而不是模块解析堆栈。
- `scripts/run-acceptance.mjs`：7 阶段 pipeline 的 `perf-gate` 加入 `capture-perf-metrics`；contracts 阶段纳入其测试。
- `scripts/capture-perf-metrics.mjs`：内容无关 JSON，含 WASM 体积/gzip/hash、renderer bundle 体积、契约启动检查、GPU 自动准入策略、可选高倍选框/编辑/缩放 Vitest 探针、进程 RSS/heap，并在 `finally` 删除 scratch。
- `scripts/lib/test-scratch.mjs`：Windows `taskkill /PID <pid> /T /F` 与 POSIX 进程组清理由矩阵、acceptance 和性能脚本共用。
- `frontend/design-desktop/scripts/lib/journey-scratch.mjs`：打包 GUI journey 的 profile/exports/sidecar 目录按 inode 所有权清理；显式 `FUTUREOX_RETAIN_GUI_JOURNEY_ARTIFACTS=1` 才保留。
- `frontend/design-desktop/scripts/release-component-inventory.mjs` / `release-package-bytes.mjs`：Noto CJK 版本元数据补全；打包字体缺少 `sources.json` 时从 TTF `name` 表读取版本，并按字节匹配 checkout 来源；缺少版本/来源时记为 gap。
- `frontend/design-desktop/test/release-inventory-records.test.mjs`：校验 3 份真实包记录的 schema、组件计数、hash/traceable/gap 自洽性；无包时生成器不得冒充 signed release。
- `frontend/design-desktop/test/release-acceptance-harness.test.mjs` + `journey-scratch.test.mjs`：验证缺失包 fail-closed、桌面步骤全 `not_run`、无 token、journey 清理/保留/替换路径拒绝。
- `.github/workflows/core-quality.yml` 与 `repo-contracts.yml`：补 render/renderer contract 步骤、Linux 共享 desktop-host job、矩阵/性能脚本测试和 release harness 测试；没有新增触发事件，仍沿用现有 `push`/`pull_request`。Linux job 的测试清单与本机 macOS 上同一组 shared suite 95 pass 一致；Linux 实机本身未在本机运行。

## 实际运行

| 命令 | 结果 |
| --- | --- |
| `node scripts/check-repo-contracts.mjs` | PASSED，0 violations |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 25 pass / 0 fail |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs scripts/run-platform-matrix.test.mjs scripts/capture-perf-metrics.test.mjs scripts/run-acceptance.test.mjs scripts/capture-perf-report.test.mjs` | 42 pass / 0 fail |
| `bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test` | check passed；212 pass / 0 fail |
| `bun run --cwd frontend/design-client test:render-contracts` | 108 pass / 0 fail |
| `bun run --cwd frontend/design-client test:renderer-contracts`（先生成内核绑定） | 55 pass / 0 fail |
| `node --test frontend/design-desktop/test/release-acceptance.test.mjs frontend/design-desktop/test/release-inventory-records.test.mjs frontend/design-desktop/test/release-acceptance-harness.test.mjs frontend/design-desktop/test/external-mcp-clients.test.mjs frontend/design-desktop/test/journey-scratch.test.mjs frontend/design-desktop/test/release-notice-companion.test.mjs` | 40 pass / 1 skip / 0 fail（skip 为未提供 `FUTUREOX_ELECTRON_DIST`） |
| `bun run --cwd frontend/design-desktop test:release-inventory` | 28 pass / 1 skip / 0 fail；含真实 0.0.0.1 记录与无包 fail-closed 检查 |
| `node scripts/run-platform-matrix.mjs --platform=darwin --backends=cpu,webgpu,native --concurrency=2` | 10/10 suites pass，`cleanupVerified: true`，`requiredCoverage` 含 `full-format`/`layer-conversion` |
| `node scripts/capture-perf-report.mjs --check`（安静时） | gate pass；typecheck 2456ms、contracts 697ms、codec median 0.98ms、cleanup 0.01ms |
| `node scripts/capture-perf-report.mjs --check`（同机多个 Cargo 构建并行时） | typecheck 升到 84,273ms，`PERF_CEILING_EXCEEDED`；这是绝对阈值在共享负载下的预期失败，没有改写为通过。`--skip-build --check` 的 codec/cleanup/clipping gate 仍为 pass。 |
| `node scripts/capture-perf-metrics.mjs --skip-startup` | `cleanupVerified: true`；构建存在时记录 WASM 27,379,926 bytes（gzip 16,235,952） |
| `node scripts/run-acceptance.mjs --concurrency=2` | 7/7 stages pass，`cleanupVerified: true`。第一次运行曾因 perf-gate 重复执行 typecheck、同机并行 Cargo 构建使其达到 20–53s 而失败；之后 perf-gate 改为 `--skip-build`（contracts 阶段已执行 typecheck/合约），最终的 7 阶段运行通过。 |

## 未执行 / 不得外推

- 真实 Metal/DX12/Vulkan WebGPU、物理 scanout、帧 P95 和 GPU 内存归因。
- 签名/公证 DMG、Windows ZIP/安装器、Linux DEB 的安装与桌面流程。
- Claude Code、Codex、Kimi、DSH 等外部 AI 客户端的安装包会话。
- Sketch 2026.4.1、Figma Desktop 的原生像素/字体对照。
- Windows/Linux 实机桌面、Windows 进程树在真实被杀进程上的行为（本机只验证了参数和代码契约）。

这些项目仍为 `NOT_RUN`，不能由本页的单元/契约/矩阵结果代替。