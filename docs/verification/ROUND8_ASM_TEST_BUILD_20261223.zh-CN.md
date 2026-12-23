# 2026-12-23 多 agent 汇编/SIMD、测试加速与编译资源优化

## 1. 范围、基线与非重复边界

- 基线：`origin/main` `50df0c585`（2026-12-23），隔离 worktree 分支 `perf/multi-asm-test-build-1223`。
- 主机：Apple M4、macOS 15.5、rustc 1.99.1、Node v26.8.2、Bun 1.5.0。
- 约束：遵守 `AGENTS.md`；保持精确输出/逐位等价、WASM 标量回退、宿主策略和 fail-closed 边界；不引入协作/Web 后端。
- 多 agent 分工：4 个只读 subagent 分别盘点（1）汇编/SIMD 热点与架构分派，（2）测试用例/等待/CI 测试耗时，（3）编译配置/构建脚本/CI 资源，（4）现有实现与开放 PR 去重；主会话实现、验证并提交。
- 去重：开放 PR #5537 已覆盖 GPU 精确除法、渐进 JPEG、部分 sRGB/扫描/前端 MCP 优化，但未触碰 `design-native-accel` 或本轮构建配置；本轮不修改其文件。`main` 已有 7 个 AArch64 `.S` 文件、22 个内核，且全部被 C/C++ 调用并有跨平台回退，本轮未新增重复 `.S` 文件，而是扩展已有精确 SIMD 路径并修复已存在的 x86 舍入缺陷。

## 2. 分析结论

### 2.1 汇编 / SIMD
- 现状：`design-native-accel` 有 14 个活跃 C/C++ SIMD 编译单元（NEON/SSE2/AVX2/AVX-512/SVE2）与 7 个 `.S` 汇编文件（22 个叶子函数），另有 WASM `simd128` 回退；`build.rs` 已按目标、CPU 特性和 `--ffp-contract=off` 门控。
- 缺口：常用混合模式 `ColorDodge`、`ColorBurn`、`SoftLight` 仍全部走逐像素 Rust 标量路径；`vector_color_simd.cpp` 的 x86 SSE2 `f32_straight_rgba8` 用 `trunc(x*255+0.5)`，对 `0.49999997/255` 产生 1 而标量/NEON 为 0；HEIC I_PCM RBSP 的无 `00 00 03` 扫描仍是标量 `windows(3)`。
- 取舍：增加精确混合模式 SIMD 分支、修复 x86 舍入、HEIC 扫描改用 `memchr::memmem`（内部 SIMD/标量回退）；未启用近似 FMA 或 relaxed-simd。

### 2.2 测试用例
- 每个 Vitest 文件在独立 worker 进程中都会在 `test-setup.ts` 首次加载 17.7 MiB CJK 字体并调用 WASM `load_font`，同时无条件计算 35 MiB WASM 的 SHA-256；V8 对该 WASM 字体路径的懒编译/代码分层造成重复冷启动成本。
- `shared-tooltip.test.tsx` 与 `figma-inspector-micro-interactions-4718-4728.test.tsx` 用 460 ms 真实等待验证 420 ms tooltip 延迟；CI 将三个独立 Node 合约套件都放在 shard 1；`client-domain-vitest` 的独立命令仍串行。
- 已尝试但拒绝：`pool: 'vmForks'` 在 jsdom 中缺少 `crypto.subtle`；`isolate: false` 存在跨文件状态泄漏风险；不采用未验证的全局 `vi.waitFor` 默认轮询改造。

### 2.3 编译资源
- `frontend/design-desktop/scripts/build.mjs` 同时启动 WASM Cargo 与原生 Cargo，二者共用 `design-studio/target` 的排他锁；WASM 构建还经过 JS/Python 指纹阶段，原生 Cargo 常先抢锁，导致渲染器身份等待在原生构建之后。
- `build.mjs` 与 `build:kernel` 默认未启用已验证的 `--if-stale` 指纹/输出校验复用；`design-gpu` 的 dev-dependency 引入完整 kernel 默认特性；`clean-artifacts` 只能全量 `cargo clean`，不能只清理可重建的增量缓存；CI 同分支 `push` 与 `pull_request` 双触发且 Windows 工作流缺少缓存/预编译 action。

## 3. 改动清单

### 3.1 汇编 / SIMD
- `design-studio/crates/design-native-accel/csrc/pixel_simd.cpp` / `src/pixel_simd.rs`：
  - 新增稳定 tag `12 color-dodge`、`13 color-burn`、`14 soft-light`，同步 C++ `FutureoxBlendMode` 与 Rust `blend_mode_code`/`blend_mode_from_code`。
  - 标量 C++ 参考、NEON、SSE2 路径按 `design-foundation/src/pixel.rs` 的分支顺序与运算顺序实现（无 FMA）；新增 `bv_sqrt`；min/max 仍走已有 `blend_*_checked` 重试标记，非有限/NaN/有符号零由 Rust `over_mode` 回退保证逐位一致。
- `design-studio/crates/design-native-accel/csrc/vector_color_simd.cpp`：x86 SSE2 `f32_straight_rgba8` 改为截断后按精确小数部分 `>= 0.5` 进位，修复 `x+0.5` 的 f32 双重舍入偏差；NEON/标量保持原语义。
- `design-studio/crates/design-formats/src/heic/ipcm.rs`：`unescape_rbsp` 无转义快路径改用 `memchr::memmem::find`，有转义路径与错误语义不变。
- `design-studio/crates/design-color/src/blend_simd_tests.rs`：更新覆盖模式清单，保留真正未覆盖模式（Normal/Hue/Saturation/Color/Luminosity/unknown）的标量负对照。

### 3.2 测试加速
- `frontend/design-client/src/test-setup.ts`：在测试 worker 内先用 46 KiB `ABeeZee-Regular.ttf` 预热 `VectorEngine::load_font` 的 V8 WASM 懒编译路径并立即 `free()`，再初始化正式测试字体；仅在设置 `FUTUREOX_EXPECT_KERNEL_SHA256` 时计算 WASM SHA-256。
- `frontend/design-client/src/shared-tooltip.test.tsx`、`figma-inspector-micro-interactions-4718-4728.test.tsx`：用 `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })` 精确推进 420 ms 延迟，移除真实等待。
- `.github/workflows/core-quality.yml`：将 `test:render-contracts`、`test:renderer-contracts`、`test:node-entries` 分散到 shard 1/2/3；Go 工具增加 `~/.cache/go-build` 缓存。
- `scripts/run-regression-suite.mjs`：`client-domain-vitest` 独立命令启用并行执行并把截止时间调到 120 s。

### 3.3 编译资源
- `frontend/design-desktop/scripts/build.mjs`：先等待 WASM kernel 构建完成，再并行启动渲染器、host bundle 与原生 Cargo，避免 target 目录锁反序序列化；`frontend/design-client/package.json` 的 `build:kernel` 总是传入 `--if-stale`，由内容指纹/输出哈希决定是否真正重建（`build:kernel:reuse` 保留）。
- `design-studio/crates/design-gpu/Cargo.toml`：dev-dependency 使用 `default-features = false, features = ["document-interop", "sketch-legacy-plist"]`，防止 `cargo test -p futureox-design-gpu` 合并完整 kernel 默认特性（PDF/HEIC-export/video/snapshot/sonic 等）。
- `scripts/clean-artifacts.mjs` / `clean-artifacts.test.mjs`：新增 `--incremental`，只清理 `design-studio/target/**/incremental`（含 target triple 层），保留 `deps/build/.fingerprint`，沿用严格 repo 根目录 containment 和符号链接拒绝。
- CI：`core-quality.yml`、`repo-contracts.yml` 的 `push` 仅在 `main` 触发，避免同仓 feature branch 的 push 与 PR 双跑；Windows 工作流用 `oven-sh/setup-bun@v2`、`taiki-e/install-action@v2` 替代 `npm install -g bun`/源码编译 `wasm-bindgen-cli`，并为 `repo-contracts-windows-2022`、`windows-workspace-path`、`release-windows-desktop` 增加 `Swatinem/rust-cache@v2`。

## 4. 验证

| 检查 | 命令/范围 | 实际结果 |
| --- | --- | --- |
| 仓库契约 | `node scripts/check-repo-contracts.mjs` | 通过（0 violations） |
| 棘轮 | `node scripts/check-ratchets.mjs` | 通过（0 violations，基线保持） |
| 脚本/契约测试 | `node --test scripts/bun-version.test.mjs scripts/clean-artifacts.test.mjs scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs scripts/run-regression-suite.test.mjs` | 59 passed |
| 客户端类型检查 | `bun run --cwd frontend/design-client typecheck` | 通过 |
| Vitest 定向（新测试 setup、tooltip/figma 假时钟、mock/导入边界） | `bun run test --maxWorkers=2 src/shared-tooltip.test.tsx src/figma-inspector-micro-interactions-4718-4728.test.tsx src/selection-blue.test.ts src/document-preparation-worker.test.ts src/kernel/preparation-worker.test.ts src/kernel/gpu/budget-working-set-repro.test.ts src/ColorPickerPopover.mounted.test.tsx` | 7 files / 95 tests passed |
| 预期内核哈希校验 | 设置 `FUTUREOX_EXPECT_KERNEL_SHA256`（实际 wasm SHA-256）运行 Vitest | 通过 |
| 原生加速全部测试 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --tests` | lib 85 + integration 5 = 90 passed |
| 混合模式集成 | `cargo test --locked --offline --profile desktop-dev -p futureox-design-color --lib blend` | 16 passed |
| HEIC | `cargo test --locked --offline --profile desktop-dev -p futureox-design-formats --features heic-export --lib heic` | 5 passed |
| GPU feature 精简编译 | `cargo check --locked --offline --profile desktop-dev -p futureox-design-gpu --all-targets` | 通过（39.58 s，既有 dead-code 警告） |
| WASM 目标检查 | `cargo check --locked --offline --profile desktop-dev -p futureox-design-native-accel --target wasm32-unknown-unknown` | 通过（1.33 s） |
| 原生内存安全 | `node scripts/check-native-memory-safety.mjs` | 通过（ASan + UBSan） |
| 跨平台 C/C++ 编译检查 | `node --test scripts/verify-native-accel-cross.test.mjs` | 5 passed / 1 skipped（本机无 Zig；host `-Werror` 编译通过） |
| 构建脚本/回归 | `node --test frontend/design-desktop/test/build-runner.test.mjs frontend/design-desktop/test/build-inputs.test.mjs frontend/design-desktop/test/render-producer-identity.test.mjs` | 28 passed / 1 skipped（Windows-only） |
| Python build-web 单测 | `python3 -m unittest discover -s design-studio/scripts -p test_build_web.py` | 22 passed / 2 pre-existing failures（`font/local_sources.rs`、`source_bitmap_pixels.rs` 已不在 `main`，与本次改动无关） |
| 格式与 YAML | 改动 `.rs` 的 `rustfmt --edition 2024 --config skip_children=true --check`；4 个改动 workflow 的 YAML 解析 | 通过 |
| x86 SSE2 对拍（Rosetta） | 临时 C++ harness 编译 `-arch x86_64`，`blend_scalar_pixel` vs `futureox_cpp_simd_composite_over_mode_f32x4` 覆盖 14 种模式/NaN/Inf/尾巴/长度 | 92,330 pixels，0 差异 |
| x86 直通 RGBA8 对拍（Rosetta） | 临时 harness 覆盖 0..255/255 邻域、`0.49999997/255`、±0/边界 | 100,776 values，0 差异 |
| 混合模式微基准 | Apple M4，单进程 2,097,152 像素，C++ 标量 oracle vs NEON 内核，交替 8 轮取中位数，逐次核对输出一致 | color-dodge 58.120→11.511 ms（5.05×），color-burn 62.803→9.459 ms（6.64×），soft-light 81.415→17.116 ms（4.76×），既有 multiply 对照 17.985→5.508 ms（3.27×） |

### 测试加速探针

subagent 在相同 M4 主机用全新 Node 进程串行测量 `test-setup` 当前路径与预热路径（3 次）：当前 743/835/911 ms，预热 315/334/369 ms（约每次进程节省 0.33–0.5 s）。这是进程级探针，不是完整 CI shard 计时；正式 Vitest 定向回归 7 文件全部通过。

## 5. 诚实边界

- 未运行真实 Electron 窗口、Metal/WebGPU 帧时、Windows/Linux 实机或 Zig 全交叉矩阵；Windows workflow 与 CI 缓存变更只做了 YAML 解析和本地脚本契约检查，未在 GitHub Actions 实际触发。
- x86 SSE2 路径仅通过 macOS Rosetta 临时 harness 验证，未在 Intel/AMD 实机运行；AVX2/AVX-512/WASM SIMD 路径未因本轮变更重新认证。
- `build.mjs` 的 WASM-first 排序和 `--if-stale` 受益于现有指纹逻辑与单测，但未在干净 release 打包上计时完整 wall time；`clean-artifacts --incremental` 只清理可重建增量缓存，首次重建会重新生成增量状态。
- 未修改 `scripts/ratchet-baseline.json`；未新增 `.S` 汇编文件，避免与现有 22 个汇编内核和开放 PR #5537 重复。
