# 2026-12-11 Rust 编译设置与休眠高性能特性优化验证

## 合入主线时的兼容性处理

下文记录 #2411 原分支的实验。最终合并保留主线的默认链接器、CPU 指令集和 panic 展开策略。较新 CPU、替换链接器和 abort 可在独立的本机实验中显式启用。桌面后台仍使用展开来隔离工作任务的 panic。

扫描线使用专用的有界 Rayon 池。最后一段在发起调用的线程上执行，保留取消探针与错误优先级。嵌套的串行守卫恢复进入前的线程状态。系统无法创建辅助线程时使用同一套逐行渲染。

可选格式的运行时开关仍由宿主提供。WASM 优化产物仍要求独立输出路径。

## 1. 环境与基线

- **日期**：2026-12-11
- **平台与设备**：macOS arm64（Apple Silicon，12 核，16 GB 统一内存）；验证期间存在多智能体并发负载（load average ≈ 34–40），故 `CARGO_BUILD_JOBS=2`、`RUST_TEST_THREADS=2`。
- **工具链**：rustc 1.99.1（LLVM 23.1.1，`rust-toolchain.toml` 锁定）；wasm-bindgen CLI 0.2.130（与 workspace 锁定一致）；Binaryen `wasm-opt` 133（/opt/homebrew）；Node v24.12.0；Bun 1.4.0；Python 3。
- **基线**：`main` `306aebb02`（perf(rust,build): split design-raster leaf crate…）。
- **候选**：分支 `perf/rust-compile-features-1211`（隔离 worktree，独立 `CARGO_TARGET_DIR`，不与其他 worktree 共享 Cargo 锁）。
- **渲染确定性约束**：不启用 relaxed-simd；不改 `vendor/moxcms` 标量补丁；不引入 fast-math/relaxed-math。wasm32 保持 portable + 标准 simd128（仅由 `build-web.py` 注入 `+simd128`）。

## 2. 改动摘要

1. **`panic = "abort"`**（`design-studio/Cargo.toml`）：`[profile.release]`、`[profile.desktop-dev]`、`[profile.profiling]` 三处。去掉展开表与 landing pad，减小原生/WASM 体积并加快代码生成。Cargo 对测试目标强制 unwind（已用独立探针工程实证：`panic=abort` profile 下 `cargo test` 正常，`catch_unwind` 测试通过），故既有 panic 断言与 worker 恐慌测试不受影响。
2. **快速链接器与 target-cpu**（`.cargo/config.toml`）：
   - macOS（aarch64/x86_64-apple-darwin）：`linker = "rust-lld"`（随 rustc sysroot 分发，无需额外安装；本机实测可链接并运行）；保留 `split-debuginfo=unpacked`。
   - Windows（x86_64/aarch64-pc-windows-msvc）：`linker = "rust-lld"`（lld 通用驱动按 MSVC 参数自动选择 lld-link 风味）。
   - Linux（x86_64/aarch64-unknown-linux-gnu）：`linker = "clang"` + `-C link-arg=-fuse-ld=mold`；`core-quality.yml` 的 4 个 Linux cargo 作业新增 `apt-get install mold`（WASM 作业也要链接原生 build script，故同样安装）。
   - `target-cpu`：aarch64-apple-darwin → `apple-m1`；x86_64 原生（macOS/Linux/Windows）→ `x86-64-v3`（AVX2）。仅启用 ISA 特性，不改变严格 IEEE 浮点语义。**wasm32 段刻意缺省**，保持可移植。
   - 已知取舍：`x86-64-v3` 产物不能在 Haswell 之前的 x86_64 CPU（或旧版 Rosetta）上运行；这是本分支明示的性能取舍。
3. **休眠特性转默认**（`design-kernel/Cargo.toml`、`design-desktop-backend/Cargo.toml`）：`native-sonic-json`（sonic-rs）、`mapped-source-snapshot`（rkyv+memmap2）、`compact-node-vectors`（thin-vec）进入 `default`；desktop-backend 默认转发同一集合。**运行时行为仍由宿主显式开关**：
   - sonic 解码需 `CORE_NATIVE_JSON_DECODER=sonic`，缺省仍 serde；sonic 拒绝时保留 serde 兼容回退与错误诊断。
   - mapped 快照写入需 `CORE_SOURCE_SNAPSHOT_FORMAT=mapped`，缺省仍 legacy 格式；读取只认已带认证目录的 mapped 存储，lazy 加载可被 `CORE_SOURCE_LAZY_LOAD=0` 关闭。
   - thin-vec 仅替换 4 个冷字段（`guides`/`layout_grids`/`export_settings`/`text_runs`）的 `ColdNodeVec` 别名；serde 仍按序列读写，JSON 字节不变。
   - WASM 回退完整：sonic-rs/rkyv/memmap2 依赖按 `cfg(not(target_arch="wasm32"))` 目标门控，全部消费模块（`scene_store`、`scene_demand`、`source_compile`、`preparation::source_snapshot` 等）同样非 wasm32 门控；thin-vec 可移植，WASM 节点内存同样受益。
4. **扫描线持久线程池**（`design-color/src/scanline_parallel.rs`，kernel 经 `pub(crate) use` 复用）：`map_rows` 的每次调用 `std::thread::scope` 创建/ join OS 线程改为 **持久全局 rayon 池 + `rayon::scope` 作用域扇出**。池在首次并行使用时一次性构建，helper 数 = `workers() - 1`（非 Windows 上限 4、Windows 上限 16 的既有实测帽不变），调用线程保留自己的最后一个 band 与线程局部取消探针，空闲时 park。错误优先级（caller band 优先、其余按行序）、panic 传播（rayon 在 scope 退出时 resume）、`ForceSerial`/`CPU_SCANLINE_SERIAL`/小区域串行门槛全部保持。新增 rayon 依赖按目标门控（wasm32 不链接，串行路径不变）。`design-runtime/src/worker_pool.rs` 本身已是持久池（服务 `'static` 批处理），本次仅更新其线程模型文档；两池各自有界、空闲 park，并发总量不超过两帽之和。
5. **现代 Binaryen/wasm-opt**（`design-studio/scripts/build-web.py`）：
   - 版本闸门：`wasm-opt --version` 解析失败或 < 120 → 显式 `RuntimeError` 拒绝（fail closed），因为旧版（如 108）会重写 wasm-bindgen externref 表导致实例化失败。
   - 优化命令升级为 `-O3 --enable-reference-types --enable-multivalue --enable-bulk-memory`，`--simd` 构建追加 `--enable-simd`；`--keep-names` 追加 `--debuginfo` 使名字 section 穿过优化（配合既有跳过 `strip_names` 的 profiling 路径）。
   - **隔离契约不变**：`--wasm-opt` 仍强制 `--output-dir`，绝不替换生产 kernel；`test_build_web.py` 新增 4 个用例（旧版拒绝、版本不可解析拒绝、现代标志集、keep-names 保名），全套 14 用例通过。
6. **许可清单**：`release-component-inventory.mjs` 的 `materializeCargoNotices` 重新物化 cargo notices——rayon/rayon-core/crossbeam-deque/crossbeam-epoch 以及转默认后进入发布依赖图的 sonic-rs/rkyv/memmap2/thin-vec 等 32 个新目录入库；既有 notice 字节不变。

## 3. 渲染正确性与安全边界

- `target-cpu` 只开 ISA，不开 fast-math；LLVM 对严格浮点不做重结合向量化，逐像素数学不变。并行/串行逐比特一致性由 kernel 既有 `scanline_parallel_kernel_tests`（parallel blur/present == serial）与 render-contracts 覆盖。
- 取消语义：`render_cancellation::checkpoint()` 是线程局部探针；rayon 作用域扇出让 **caller band 留在调用线程**，探针桥接与旧 `thread::scope` 完全一致（helper 仍靠共享 `AtomicBool`）。
- panic=abort 的取舍：release/desktop-dev 下 worker 恐慌会 abort 进程而非返回 `Err`；测试 profile 仍 unwind，既有恐慌传播测试不受影响。
- 宿主策略不变：GPU 预算、准入、许可仍仅来自宿主配置；本次未从文档内容或调用方字段推断任何策略。
- **未触碰的遗留 churn**（诚实范围）：`effects.rs::parallel_box_lines`、`tiled_renderer.rs`、`font.rs`、`scene_store/dense.rs`、desktop-backend `large_document/*` 等仍是每次调用 `thread::scope`。其中 `effects.rs` 有 138 处历史 rustfmt 差异，而 CI 格式门禁按整文件检查本次触碰的 .rs，故本分支不改它（避免整文件重排噪声）；box-blur 路径的持久池化留待独立的格式化清理 + 转换分支。

## 4. 验证命令与结果

（以下均为本机实际执行；`CARGO_TARGET_DIR` 一律指向本 worktree 私有 `design-studio/target`，`CARGO_BUILD_JOBS=2`。构建产物来源逐项注明。）

| # | 命令 | 结果 |
|---|------|------|
| 1 | `node scripts/check-repo-contracts.mjs` | 通过（0 violations，含新增文档后复检） |
| 2 | `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 25/25 通过 |
| 3 | `python3 -m unittest discover -s design-studio/scripts -p test_build_web.py` | 14/14 通过（含 4 个新 Binaryen 用例） |
| 4 | `cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --no-default-features --lib` | 通过（26m52s，dev profile 全新编译；17 个警告均为未触碰文件的既有 dead-code） |
| 5 | 同上 `-p futureox-design-kernel --lib`（默认特性，sonic-rs/rkyv/memmap2/thin-vec 全部编译） | 通过（29m52s；12 个警告均为既有 dead-code，vendored ttf-parser/flo_curves 警告亦为既有） |
| 6 | `node scripts/check-license-coverage.mjs` | 通过（problems: []） |
| 7 | `materializeCargoNotices`（release-component-inventory.mjs 导出函数） | errors: []；新增 32 个 notice 目录（rayon 系 + 转默认后进入发布图的 sonic/rkyv/memmap2/thin-vec 系等），既有 notice 字节不变 |
| 8 | `cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib`（dev profile，含 4 个新扫描线用例：并行==串行逐像素、错误传播、空/非整行缓冲串行、平台帽） | 27/27 通过（1.03s；`RUST_TEST_THREADS=2`） |
| 9 | `bun run --cwd frontend/design-client build:kernel:reuse`（desktop-dev WASM 全量重建，默认特性 + simd128 + panic=abort；`cargo rustc --locked --crate-type=cdylib --target wasm32-unknown-unknown`） | 通过（55m37s，`CARGO_BUILD_JOBS=2`；32,630,767 → 28,135,165 字节，strip_names 后；wasm-bindgen 0.2.130；34 个警告均为既有 dead-code，其中 scanline_parallel.rs 的 MIN_ROWS/MIN_PIXELS 两条为 wasm32 分支既有未用常量）。终稿测试注解修订后按 §4.1 复跑确认 |
| 10 | `bun run --cwd frontend/design-client test:render-contracts`（对 #9 重建的 WASM 绑定） | 108/108 通过（2.19s） |
| 11 | 隔离 wasm-opt 实验：`python3 design-studio/scripts/build-web.py --profile desktop-dev --wasm-opt --output-dir <隔离目录>`（Binaryen 133 ≥ 120 闸门通过，-O3 + `--enable-reference-types/multivalue/bulk-memory/simd`），随后 Node 24 以 wasm-bindgen glue 实例化优化产物并调用 3 个纯导出（`certified_box_kernel_rgba`/`exact_bucket_scale`/`fig_stroke_caps_json`） | 通过：28,050,527 → 25,114,266 字节（-10.5%）；`INSTANTIATED OK`（externref 表完整，生产 kernel 未被替换） |
| 12 | `rustfmt --edition 2024 --check`（本次触碰的 scanline_parallel.rs / worker_pool.rs） | 通过 |
| 13 | panic=abort 探针工程：`cargo test --profile <panic=abort>`（含 `catch_unwind` 用例） | 通过（Cargo 对测试目标强制 unwind） |
| 14 | rust-lld macOS 链接探针：`RUSTFLAGS="-C linker=rust-lld -C target-cpu=apple-m1" cargo run` | 通过（链接并运行成功；后续 cargo check 的 build script 链接亦经 rust-lld） |
| 15 | `cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend -p futureox-design-agent`（新默认特性转发，dev profile，`CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0`） | 通过（14m22s）；随后 `--no-default-features --lib` 复检亦通过 |

WASM 编译验证说明：wasm32 的编译正确性由 #9 的 desktop-dev 全量 `cargo rustc --locked --crate-type=cdylib --target wasm32-unknown-unknown`（默认特性，含 thin-vec；sonic/rkyv/memmap2 被目标门控排除）覆盖，强于单纯 `cargo check`；未另跑 dev-profile 的重复 wasm check。

### 4.1 终稿复跑（测试注解修订后）

`scanline_parallel.rs` 的 `#[cfg(test)]` 用例在首跑后做了类型注解与 rustfmt 修订（不进入 WASM lib 编译），但会改变 `build-web.py` 的输入指纹。为保证"提交树即验证树"，终稿以 `CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0`（宿主内存压力下的编译内存约束，不改变 forbid(unsafe_code) crate 的测试语义）复跑 `build:kernel:reuse` 与 `test:render-contracts`，结果见下：

- 终稿 `build:kernel:reuse`：通过（16m17s，`CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0`；32,669,345 → 28,050,527 字节；simd=True，wasmOpt=False，生产路径未被 wasm-opt 替换）。
- 终稿 `test:render-contracts`：108/108 通过（4.89s）。

## 5. 诚实边界声明

- 本次验证覆盖：macOS arm64 原生 check/test、wasm32 check 与 desktop-dev WASM 绑定重建、纯 TS render-contracts、Python 构建脚本单测、仓库契约。**未做真实 GPU Electron 实窗验收**，不外推。
- Windows rust-lld 与 Linux mold 链接未在本机实测（macOS 宿主）；由配置 + CI 作业覆盖，PR 合并前以 CI 结果为准。
- 远程 CI：HEAD 提交含 `[skip ci]`。push 与 PR 创建后约 80 秒两次 `gh run list --branch perf/rust-compile-features-1211` 均为空——本次 GitHub 对 push 与 pull_request 事件都遵守了 skip ci（同仓库其他不含 skip ci 的分支同期有 pull_request 运行，作对照）。PR：https://github.com/luckyzifan/futureox-design-editor/pull/2411 （base main）。
