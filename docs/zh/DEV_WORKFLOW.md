# 开发流程、Skill 规范、隔离分支与分层验证指南

本文档汇总 Futureox Design 的日常高效工程流程：**如何选用仓库 Skill、如何开外部隔离分支（`git worktree`）、如何遵守代码棘轮、如何做四级分层测试与诚实验证，以及合入后如何零残留清理**。

> 配合阅读：[English](../DEV_WORKFLOW.md) · [AGENTS.md](../../AGENTS.md) · [系统架构与数据流转](ARCHITECTURE.md) · [标准化验收流程](../testing/STANDARD_ACCEPTANCE_FLOW.md) · [本地回归与实窗性能验收](verification/LOCAL_REGRESSION_FLOW.zh-CN.md)

---

## 1. 规则分层与 5 个项目 Skill 路由表

仓库规范分为两层：
1. **全局不可违背红线**：[AGENTS.md](../../AGENTS.md)（6 条原则 + 核心门禁命令）与机械脚本（`scripts/check-repo-contracts.mjs`、`scripts/check-ratchets.mjs`）。
2. **按任务域触发的专项 Skill**：位于 `.agents/skills/`，每个 Skill 保持精简、无重复规则，按改动范围按需读取：

| Skill | 适用场景（何时必读） | 核心职责与产出 | 关联权威文档 / 脚本 |
| --- | --- | --- | --- |
| [futureox-design-development](../../.agents/skills/futureox-design-development/SKILL.md) | 架构边界、共享编辑事务、多语言/C++/移动端 FFI、本地化、大文件拆模块、代码清理 | 守住纯本地边界、单一 Rust 语义、错误码一致、3000 行/ratchet 不反弹、安全删除死代码 | [ARCHITECTURE.md](ARCHITECTURE.md) · [LANGUAGE_BOUNDARIES.md](LANGUAGE_BOUNDARIES.md) |
| [futureox-rendering-first](../../.agents/skills/futureox-rendering-first/SKILL.md) | 画布正确性、拖动/缩放卡顿、帧节拍、CPU/GPU 优化、着色器、精确导出与读回 | 保护精确输出不退化、实验开关默认关闭、区分四类计时口径、要求冷热分离 + 交替 A/B + 负对照组 | [LOCAL_REGRESSION_FLOW.zh-CN.md](verification/LOCAL_REGRESSION_FLOW.zh-CN.md) · [DRAG_FRAME_BUDGET_GATES.zh-CN.md](verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md) |
| [futureox-incremental-test-runner](../../.agents/skills/futureox-incremental-test-runner/SKILL.md) | 任何代码改动后的本地测试、Rust feature 隔离、WASM/桌面构建复用、隔离 worktree 启动 | 选最短命中路径、防 Cargo workspace feature 串联污染、校验 `--if-stale` 产物清单、控制本机并发 | [STANDARD_ACCEPTANCE_FLOW.md](../testing/STANDARD_ACCEPTANCE_FLOW.md) · `scripts/prepare-worktree.mjs` |
| [futureox-windows-ai-testing](../../.agents/skills/futureox-windows-ai-testing/SKILL.md) | Windows 桌面/GUI/GPU 测试、DX12/FXC/DXC/Vulkan 验收、Playwright 驱动 Electron 或打包 EXE | 强制自动进入默认工作区、规避或单次拦截 Win32 原生弹窗、执行 Windows x64 真机逐字节渲染验收 | [PLATFORM_ACCEPTANCE_MATRIX.md](../testing/PLATFORM_ACCEPTANCE_MATRIX.md) · `test:windows-render` |
| [repo-storage-shrink](../../.agents/skills/repo-storage-shrink/SKILL.md) | 隔离分支合并/推送/废弃后回收、清理过往 worktree/分支、剥离编译产物、压缩 `.git` 与陈旧缓存 | 安全跳过运行中进程与主仓、保护测试对比结果文件、支持 `--backup-dirty` 与 `--archive-unmerged` 零丢失回收 | `.agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs` |

---

## 2. 端到端标准开发流程

```mermaid
flowchart LR
    S1["1. 同步基线\ngit fetch origin main"] --> S2["2. 开外部隔离分支\ngit worktree add + prepare-worktree.mjs"]
    S2 --> S3["3. 按边界与 Ratchet 编码\n(3000 行上限 / 拆子模块)"]
    S3 --> S4["4. 分层验证\nL0 静态门禁 → L1 增量定向 → L2 验收矩阵 → L3 实机 A/B"]
    S4 --> S5["5. 诚实记录与合入\n提交 PR 或授权快进合入 main"]
    S5 --> S6["6. 当轮即时清理\n移除临时 worktree、分支与编译副本"]
```

### 第一步：核对基线与当前修订

开始任何开发、评审或基准测试前，先确认真实工作树状态与基线提交，绝不凭记忆假设脚本或模块存在：

```bash
git fetch origin main
git status --short --branch
git rev-parse --short origin/main
```

### 第二步：开启外部隔离分支与零拷贝 `git worktree`

多任务并行或需要干净基线验证时，**必须开启隔离分支与独立 `git worktree`**，并遵守三条硬规则：

1. **Worktree 必须建在主仓目录外部**（例如 `../wt-<topic>`，严禁放在主仓子目录内）：
   Cargo 会从当前工作目录向上逐级合并所有 `.cargo/config.toml`。若 worktree 嵌套在主仓内，同一份 `[target.<triple>] rustflags` 会被追加两次，导致全部原生构建指纹失效、无法复用预编译缓存。
2. **用 `scripts/prepare-worktree.mjs` 做 2 秒零拷贝初始化**（无需重新 `bun install` 或从零编译 Cargo）：

```bash
# 从主仓外部基于最新 origin/main 建立隔离分支与工作树
git worktree add -b feat/<topic> ../wt-<topic> origin/main

# 零拷贝初始化：软链 frontend/*/node_modules + APFS/reflink CoW 克隆 desktop-dev Cargo 缓存 + CoW 注入 WASM
node scripts/prepare-worktree.mjs --worktree="$(cd ../wt-<topic> && pwd)" --profile=desktop-dev
```

3. **并发与隔离边界**：
   - 如因特殊环境被迫嵌套，按 `prepare-worktree.mjs` 输出的 `recommendedEnv.CARGO_ENCODED_RUSTFLAGS` 显式导出，防止 rustflags 叠加。
   - 多工作树同时构建时，各自设置独立的 `CARGO_TARGET_DIR`，并在负载较高机器上限制 `CARGO_BUILD_JOBS=2`、`VITEST_MAX_WORKERS=2`（或脚本参数 `--concurrency=1`）。
   - **绝不触碰主仓未提交修改或其他会话/Codex 的工作树**。

### 第三步：遵守边界与代码棘轮（Ratchet）编码

- **改动聚焦**：一个分支/PR 聚焦一个问题，不混入无关重构、临时日志、个人配置或未授权外部设计文件。
- **单文件与债务棘轮**：
  - 任何已发货源文件**不得超过 3000 行**，已记录在 `scripts/ratchet-baseline.json` 中的超限文件**只允许缩减、禁止增长**。
  - 新增逻辑优先拆分为同级聚焦子模块，不向已封顶的大文件（如 `Canvas.tsx`、`App.tsx`、`Inspector.tsx`）继续堆砌。
  - 当重构降低了某项棘轮计数时，执行 `node scripts/check-ratchets.mjs --lower-baseline` 锁定下降成果（抬高基线只能是刻意评审的显式编辑，绝非开关）。
- **改动 Rust 后的产物刷新**：
  - 客户端需要最新 WASM 时：`bun run --cwd frontend/design-client build:kernel:reuse`（基于 `--if-stale` 按需重编）。
  - Electron 桌面快速迭代：`node frontend/design-desktop/scripts/build.mjs --fast --if-stale`（使用 `desktop-dev` 档：opt-level 1、无 LTO、16 codegen-units、增量编译）。
  - 若改动了未进入指纹清单的原生头文件、构建脚本或着色器输入，请**去掉 `--if-stale`** 或在干净输出目录重建。
  - 正式发布或性能最终验收统一使用 `--release` 构建，并校验 `build-manifest.json`（`assertCurrentDesktopBuild`）。

---

## 3. 四级分层测试与验证体系

始终从**改动命中的最窄边界**起步，逐层扩大，避免无意义的全量重编，也杜绝跳过关键契约。

### L0：秒级静态门禁与跨仓快跑（每次改动必跑）

无需 Rust/WASM 编译或 Electron 打包，数秒内验证仓库架构契约、债务棘轮、渲染开关策略、桌面宿主单测、MCP 与脚本入口：

```bash
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
node scripts/run-regression-suite.mjs --tier=fast
```

纯文档 / Skill 变更可追加脚本测试与链接检查：

```bash
node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs scripts/bun-version.test.mjs
```

### L1：按改动边界定向增量验证

| 改动区域 | 定向命令（仅跑命中项） |
| --- | --- |
| **Rust 叶 Crate / 逻辑** | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p <crate-name>` |
| **Rust Cargo Feature 隔离**（防 workspace 默认 feature 掩盖缺失） | `cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features`<br>`cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown`<br>`cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib`<br>`cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib` |
| **着色器（WGSL / GLSL）** | `python3 design-studio/scripts/generate-rational-glsl.py --check`<br>`python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check`<br>`python3 design-studio/scripts/generate-certified-rational-glsl.py --check`<br>`cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --test suite_gpu_shaders` |
| **画布调度与渲染策略** | `bun run --cwd frontend/design-client test:render-contracts`<br>`bun run --cwd frontend/design-client test --maxWorkers=2 src/kernel/tile-scheduler.test.ts src/kernel/navigation-refinement.test.ts src/kernel/gpu/raster-queue-pacer.test.ts src/kernel/frame-measurements.test.ts` |
| **Electron 主进程模块** | `bun run --cwd frontend/design-desktop build:host:bun`（快速反馈）→ `bun run --cwd frontend/design-desktop build:host`（Node 语法校验）→ 受影响的 `node --test frontend/design-desktop/test/<suite>.test.mjs` |
| **原生 C/C++17 & 移动端 FFI** | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`<br>`node scripts/verify-native-accel-cross.mjs --require-zig --json`<br>`node scripts/verify-mobile-bindings.mjs` |
| **本地 Go 开发工具** | `(cd tools/fastscan && go vet ./... && go test -race ./...)`<br>`(cd tools/rendercheck && go vet ./... && go test -race ./...)` |
| **本地 MCP 适配器** | `bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test` |

### L2：标准化 7 阶段验收与按 OS 分区矩阵

涉及跨模块逻辑、并发安全、安全边界或性能基线门禁时执行：

```bash
# 预览当前平台执行计划（自动标注同进程内可复用的合约步骤）
node scripts/run-acceptance.mjs --dry-run

# 运行完整 7 阶段验收（contracts / platform-matrix / concurrency / human-ops / boundaries / perf-gate / cleanup-audit）
node scripts/run-acceptance.mjs --concurrency=auto

# 仅查看或运行跨平台分区矩阵（macOS/Windows/Linux 各自只跑本机 + 共享套件，并显式区分 cpu/webgpu/native）
node scripts/run-platform-matrix.mjs --dry-run

# 包含已构建 Electron 产品回归的标准/完整回归
node scripts/run-regression-suite.mjs --tier=standard
```

### L3：实机 Electron 桌面与真 GPU 交替 A/B 验收

凡改动渲染管线、着色器、帧调度、大文件冷打开、交互体验或打包发布，**必须提供实机 Electron / 真 GPU 证据**，不得用 L0–L2 替代：

1. **macOS Metal 实窗功能与性能交替 A/B**（详见 [LOCAL_REGRESSION_FLOW.zh-CN.md](verification/LOCAL_REGRESSION_FLOW.zh-CN.md)）：
   ```bash
   # 先列出可用档位与用例
   node scripts/run-desktop-review.mjs --list

   # 候选构建 smoke 检查
   node scripts/run-desktop-review.mjs --tier=smoke --candidate=/abs/path/to/candidate

   # 双工作树交替顺序（--rounds=2）像素逐字节 + 性能对比
   node scripts/run-desktop-review.mjs --tier=quick \
     --baseline=/abs/path/to/main-wt --candidate=/abs/path/to/candidate-wt \
     --fixture-dir=/abs/path/to/fixtures --rounds=2 --json-out=/abs/path/to/qa.json
   ```
   - 判定标准：精确最终帧相机、物理尺寸、DPR 与像素 SHA-256 **必须逐字节相等**；包含负对照组；冷启动与稳态交互分开统计；软件 rAF / 提交计数绝不标成物理屏幕 FPS。
2. **Windows x64 真机 GPU 与 UI 验收**（严格遵守 [futureox-windows-ai-testing](../../.agents/skills/futureox-windows-ai-testing/SKILL.md)）：
   - 一律使用隔离 profile（`--desktop-acceptance-profile` / `--desktop-isolated-profile`）或预置 `workspace-selection-v1.json`，避免 Win32 原生模态弹窗阻塞。
   - 运行 `bun run --cwd frontend/design-desktop test:windows-ci`（显式列出排除项）与真机 `bun run --cwd frontend/design-desktop test:windows-render` / `test:windows-native-gpu`（验证 CPU、DX12/FXC、Vulkan、DX12/DXC 逐字节等价）。
3. **打包产物与 12 步实机验收**（详见 [RELEASE_DESKTOP_ACCEPTANCE_84_85.md](../testing/RELEASE_DESKTOP_ACCEPTANCE_84_85.md)）：
   ```bash
   bun run --cwd frontend/design-desktop package:native
   bun run --cwd frontend/design-desktop verify:package
   ```

---

## 4. 诚实验证报告与合入 `main` 检查清单

提交 PR 或合入 `main` 前，逐项确认：

- [ ] **基线对齐**：已 `git fetch origin main` 并变基或快进对齐最新主线，无残留冲突标记。
- [ ] **机械门禁全绿**：`check-repo-contracts.mjs`、`check-ratchets.mjs` 及对应 L0/L1/L2/L3 命令全部通过；若降低了 ratchet 计数，已执行 `--lower-baseline`。
- [ ] **无敏感或本机路径泄漏**：变更内无本机用户目录路径（如 `/Users/<user>/...`、`C:\Users\<user>\...`）、临时 token、未授权设计文件或大体积二进制产物。
- [ ] **诚实写明验证边界**：在提交说明或 PR 中分别列出 **已通过 / 失败 / 跳过 / 未运行** 的具体命令、修订号（short SHA）、构建档（`desktop-dev` vs `release`）、OS 与 GPU 适配器；不把单测或 CPU 运行夸大为实机 GPU 验收。
- [ ] **推送约定**：未获授权不私自推临时分支；经明确授权直接合入/推送 `main` 时，遵循仓库约定在提交信息末尾标注 `[skip ci]`，且**严禁对 `main` 强推（force-push）**。

---

## 5. 当轮即时清理隔离分支与磁盘空间

**强制生命周期规则**：临时隔离 worktree、临时本地分支以及无用的编译副本在**合并、推送或废弃后必须当轮立即释放**，只保留需要长期存档的测试对比报告（`.md`/`.json`/`.rgba`/`shots/`）。

### 5.1 立即拆除当前任务创建的单个隔离 Worktree

先切回主仓或外部目录，确认无残留未提交改动后卸载 worktree 并删除临时分支：

```bash
# 先验证待删工作树已合入/推送且干净
git -C /abs/path/to/wt-<topic> status --short

# 移除隔离工作树、清理引用并安全删除已合入的本地分支
git -C /abs/path/to/main-repo worktree remove --force /abs/path/to/wt-<topic>
git -C /abs/path/to/main-repo worktree prune
git -C /abs/path/to/main-repo branch -d feat/<topic>
```

### 5.2 全仓安全瘦身与批量清理历史隔离 Worktree（`repo-storage-shrink`）

需要批量清理昨日或历史已合入 worktree/分支、剥离陈旧构建产物与过期缓存时，使用仓库内置的零依赖安全脚本（默认 fail-closed，绝不打扰运行中进程、主仓、活动分支与测试对比文件）：

```bash
# 第一步：始终先预览，确认清理清单与保留项
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs --dry-run

# 第二步：执行标准安全清理（清理空闲且干净的已合入分支/worktree、陈旧产物与缓存，并安全压缩 .git）
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs

# 仅清理昨日创建的分支与 worktree
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs --date yesterday --dry-run

# 零数据丢失清理含未提交或未合入内容的陈旧工作树（自动备份 diff 至 .local/cleanup-backup-* 并归档至 refs/archive/*）
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs --backup-dirty --archive-unmerged

# 如需跳过所有 codex/* 资源，附加 --protect-codex
```

清理后核对三项：
1. `git worktree list` 与 `git branch` 仅保留 `main` 与真正进行中的工作。
2. 主仓 `git status --short` 未受影响。
3. 对比清理前后的 `df -h` 物理可用空间（APFS/CoW 下以真实物理空间增长为准）。

---

## 6. 常见工程踩坑速查

| 现象 | 根因 | 标准处理 |
| --- | --- | --- |
| 隔离 worktree 里 `cargo` 每次都从零重编依赖 | worktree 建在了主仓目录内部，叠加读取了两份 `.cargo/config.toml` 的 `rustflags` | 将 worktree 移到主仓**外部**并用 `scripts/prepare-worktree.mjs` 重新初始化 |
| `--if-stale` 命中缓存但改动未生效 | 修改了未纳入指纹清单的头文件、着色器或构建脚本 | 去掉 `--if-stale` 强制重编一次，并检查 `build-inputs.mjs` / `build-web.py` 清单 |
| `check-ratchets.mjs` 报错文件超限 | 改动使受控源文件超过 3000 行或超过基线行数 | 将新逻辑抽成聚焦的同级子模块，不要向超限大文件继续追加代码 |
| Windows 自动化测试启动后一直卡在 `app.firstWindow()` | 非隔离启动触发了阻塞式 Win32 原生模态框 `选择本地工作区` | 传入 `--desktop-isolated-profile` / `--desktop-acceptance-profile`，或预置 `workspace-selection-v1.json` |
| `check-repo-contracts.mjs` 报路径或死链违规 | `.md` / `SKILL.md` 中残留本机用户绝对路径（如 `/Users/<user>/...`）或失效相对链接 | 统一改用相对仓库链接或通用占位路径（如 `/abs/path/to/...`） |
