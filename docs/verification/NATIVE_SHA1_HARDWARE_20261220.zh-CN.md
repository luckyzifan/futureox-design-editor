# 原生硬件 SHA-1（ARMv8 SHA1 / x86 SHA-NI）验证

日期：2026-12-20；基线：最初基于 `origin/main` `dd23b616a`，最终 rebase 到 `3a802f391`（含 #4419/#4376）；分支：`perf/native-sha1-hardware-1220`。  
平台（基准与运行验证）：Apple M2 Pro，macOS Darwin 25.3.0 arm64；`rustc 1.99.1`、Node `v24.12.0`、Zig `0.16.0`；Cargo profile `desktop-dev`（优化构建）。

## 1. 范围与去重

目标是把 Sketch/FIG 生产路径中的 SHA-1（旧版 SQLite Sketch 位图、FIG `register_image`、Sketch 导出内嵌图片/字体、Sketch 字体资源哈希）从纯 Rust `sha1` crate 切到与现有 SHA-256 相同的原生硬件内核；不改变任何摘要值、文件名、Base64 或归档格式。

- 已有 `sha256_hw.c` 只提供 SHA-256；`cpu_features` 已检测 `FUTUREOX_CPU_ARM_SHA1` 与 `FUTUREOX_CPU_X86_SHA`，但没有 SHA-1 内核。
- 检查时开放 PR：#4419 是场景存储 SHA-256 硬件哈希与 readback/Q12，不涉及 SHA-1，且本分支没有修改它列出的文件（`scene_store.rs`、`vector_color_simd*`、`preview_q12.rs`、`design-gpu` device/compositor/mask_key、`gradient-phase-field.ts`）；#4376 是 NEON normal 合成/Base64 零拷贝；两者已随后合入 main，本分支已 rebase 到包含两者的最新 main。其余开放 PR 中 #4425 是导入导出/效果/客户端热路径；#4423/#4421/#4427 等开放修复与 `fig/export.rs` 有文件级重叠，但都不修改 `register_image` 的 SHA-1 逻辑。`sha1_hw.c/h`、`sha1_hw.rs` 与生产 SHA-1 调用接线未被其他开放 PR 占用。
- 历史已关闭 issue：#2907/#3272 是 x86 SHA-NI **SHA-256** 消息调度错误及旧记录兼容；#2824 是旧版 Sketch SQLite 中 `MSImageCollection` sha1 位图丢失。没有开放的 SHA-1 硬件加速 issue/PR 与之重复。

## 2. 实现

- 新增 `design-studio/crates/design-native-accel/csrc/sha1_hw.h` / `sha1_hw.c`：
  - `futureox_sha1_scalar`：可移植 C11 FIPS 180-4 SHA-1 参考实现（80 轮消息扩展、大端 64 位比特长度填充，支持任意 `size_t` 长度，长度按 `uint64_t` 以 8 比特/字节编码）。
  - 运行时通过共享 `futureox_cpu_features()` 分发：ARM64 要求 `FUTUREOX_CPU_ARM_SHA1`（`vsha1cq_u32` / `vsha1mq_u32` / `vsha1pq_u32` / `vsha1h_u32` / `vsha1su0q_u32` / `vsha1su1q_u32`，Clang `target("crypto")`、GCC `target("+crypto")`）；x86_64 要求 `FUTUREOX_CPU_X86_SHA | SSSE3 | SSE4.1`（`_mm_sha1rnds4_epu32` / `_mm_sha1nexte_epu32` / `_mm_sha1msg1_epu32` / `_mm_sha1msg2_epu32`，`target("sha,sse4.1,ssse3")`）。
  - `futureox_sha1_digest` 在检测到硬件时使用硬件路径，否则回退 C11 标量；`out20 == NULL` 为无操作，`data == NULL && len == 0` 安全，`data == NULL && len != 0` 直接返回不读取内存。
  - 编译/触发列表：`build.rs`（rerun-if-changed 与 C 构建单元）、`scripts/check-native-memory-safety.mjs`（ASan/UBSan 单元）、`scripts/verify-native-accel-cross.mjs`（`PORTABLE_C11_UNITS` 与必需头文件）。
- 新增 Rust 包装 `design-studio/crates/design-native-accel/src/sha1_hw.rs`：导出 `sha1_digest`、`scalar_sha1_digest`、`sha1_hw_supported`、`sha1_hex`、`rust_scalar_sha1_digest`；`wasm32` 使用 `sha1` crate 回退；`Cargo.toml` 增加 `sha1.workspace = true`，同步 `Cargo.lock`。
- 生产接线（保留 20 字节摘要/小写 40 位十六进制/`GenericArray` 语义；测试仍以 `sha1` crate 为 oracle）：
  - `design-formats/src/sketch/legacy_sqlite.rs` 的 `sha1_hex` → `futureox_design_runtime::native_accel::sha1_hex`；
  - `design-kernel/src/fig/export.rs` 的 `register_image` → `native_accel::sha1_digest`；
  - `design-kernel/src/interop/sketch_export.rs` 的 `sha1_hex` → `native_accel::sha1_hex`；
  - `design-kernel/src/interop_resources.rs` 的 `export_fonts` / `import_fonts` → `native_accel::sha1_digest` + `foundation::hex::encode_lower`。
- 测试：`src/sha1_hw.rs` 覆盖 NIST 向量（`""`、`"abc"`、448-bit、NIST 多块 `abcdefgh...`、百万个 `a`）、0..=260 全部填充边界与 511/512/513/4096/16384/65537 多块尺寸、确定性随机多块尺寸，硬件 vs C11 标量 vs Rust `sha1` 三方逐字节对比；`cpu_features.rs` 增加共享特性位一致性断言；`tests/native_memory_smoke.cpp` 增加 SHA-1 NIST 向量、NULL/零长度、边界长度与 C/硬件一致性检查。

### AArch64 汇编与 intrinsics 分析

未新增独立 `.S` 手写 SHA-1 汇编。使用 C intrinsics 生成的 arm64 目标文件反汇编已确认直接发射硬件指令（`sha1_blocks_arm64`：20 条 `sha1h`、5 条 `sha1c`、5 条 `sha1m`、10 条 `sha1p`、16 条 `sha1su0`、16 条 `sha1su1`，无栈溢出），x86_64 目标文件为 20 条 `sha1rnds4`、20 条 `sha1nexte`、16 条 `sha1msg1`、16 条 `sha1msg2`。没有手写汇编对照的实测数据，因此不声称 intrinsics 优于手写汇编；保留 intrinsics 以复用 C11 编译器、跨平台目标与现有安全/交叉编译门禁。

## 3. 正确性验证

- NIST 向量与 C/Rust 对拍：`futureox-design-native-accel --lib` 81 passed（含新 `sha1_hw` 与 `cpu_features` 测试）。
- 原生产生/调用测试：`futureox-design-formats --lib` 35 passed；`futureox-design-kernel` 集成套件 `fig_interop_contract` 57 passed、`suite_fig` 140 passed/1 ignored、`suite_sketch_1` 209 passed/23 ignored、`suite_sketch_2` 181 passed/2 ignored（其中包含 `sketch_font_resources`、`issue_2824`、`fig_local_assets_export`）。
- C/ASan/UBSan 冒烟：`node scripts/check-native-memory-safety.mjs --json` → `ok: true`，`sha1_hw.c` 与 `native_memory_smoke.cpp` 均通过（AddressSanitizer + UndefinedBehaviorSanitizer）。
- 交叉编译：`node scripts/verify-native-accel-cross.mjs --require-zig --json` → `ok: true`，188 个检查、0 skipped；`sha1_hw.c` 在 host 以及 `aarch64-macos`、`x86_64-macos`、`x86_64-linux-gnu`、`aarch64-linux-gnu`、`x86_64-windows-gnu`、`aarch64-windows-gnu` 六目标 `-Werror` 通过；`node --test scripts/verify-native-accel-cross.test.mjs` 5 passed。
- WASM：`cargo check --locked --offline --target wasm32-unknown-unknown --manifest-path design-studio/Cargo.toml --lib` 对 `futureox-design-native-accel`、`futureox-design-formats`、`futureox-design-kernel` 全部通过（走 `sha1` crate 回退）；`python3 design-studio/scripts/test_build_web.py` 24 tests OK。
- 仓库门禁：`node scripts/check-repo-contracts.mjs` 0 violations；`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` 28 passed；`git diff --check` 通过。
- 平台实机限制：本机为 Apple Silicon arm64，ARMv8 硬件路径已实际运行并通过；x86_64 目标文件在本机用 `-arch x86_64` 编译后经 Rosetta 运行标量回退（Rosetta CPUID 不含 SHA，`hw_supported=0`）通过全部向量/边界检查。由于 Rosetta 执行 SHA 指令会 SIGILL（exit 132），x86 SHA-NI 硬件路径未在本机真指令执行；另用按 Intel 文档语义实现 intrinsic 语义的临时 C 模拟器（`x86_emu_test.c`，对 `abc` 与 1000 个多块长度对比标量）验证了内核调度顺序，并在 `.local/perf-sha1-hw-1220/` 保留结果。Windows/Linux/Android/iOS 实机未运行。

## 4. 性能测量

所有计时都是本机共享开发机的 CPU 吞吐测量，不是 GPU/显示/FPS 结论。微基准与集成都使用同一 `desktop-dev` 优化 profile；其他并发进程会带来噪声，因此采用交替顺序、进程内中位数与多进程中位数。

### 4.1 原生哈希微基准（硬件 C vs C 标量 vs Rust `sha1` crate）

输入为确定性 xorshift 字节缓冲；每轮三种实现以轮转顺序交替调用，取中位数；1 MiB 为 16 次/样本×15 轮，16 MiB 为 2 次/样本×9 轮，64 MiB 为 1 次/样本×7 轮：

| 缓冲 | C 硬件 (`sha1_hw`) | C11 标量 oracle | Rust `sha1` 0.10.7 | 硬件 vs C 标量 | 硬件 vs Rust |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 MiB | 537,974 ns / 1,949.1 MB/s | 4,302,088 ns / 243.7 MB/s | 1,245,893 ns / 841.6 MB/s | 8.00× | 2.31× |
| 16 MiB | 8,634,312 ns / 1,943.1 MB/s | 68,730,292 ns / 244.1 MB/s | 19,953,958 ns / 840.8 MB/s | 7.96× | 2.31× |
| 64 MiB | 34,597,291 ns / 1,939.7 MB/s | 275,352,625 ns / 243.7 MB/s | 79,908,833 ns / 839.8 MB/s | 7.97× | 2.32× |

说明：C11 标量是未调优的 FIPS 参考 oracle，不是生产基线；生产基线是 Rust `sha1` 0.10.7。检查本地 crate 源码确认其在 aarch64 走纯 Rust 软实现，在 x86_64 已有基于 `cpufeatures` 的 SHA-NI 后端；因此本报告不把 ARM 的 2.31× 外推到 x86_64 相对旧实现的收益。

### 4.2 实际 Sketch/FIG 导出/导入路径集成测量

夹具为真实生产 API 构造的文档：3 个各 6 MiB 的内嵌字体（有效 TTF 前导 + 确定性不可压缩尾部，字体字节合计 18,874,368 B，在 20/24 MiB 字体上限内），加一个 1024×1024 RGBA 噪声 PNG 的 data URL 图片填充。真实调用 `fig::export_fig`、`interop::export_sketch`、`interop::import_sketch`。

对照二进制由同一工作树、同一测试夹具与同一生产路径构建：基线在 `sha1_hw` 包装内临时路由到 Rust `sha1` crate 回退（等同于改动前生产 SHA-1 路径），候选使用硬件分发；两者均未提交临时 benchmark harness（源码保留在 `.local/perf-sha1-hw-1220/sha1_integration_bench.rs`）。基线/候选交替执行 10 个进程，每个进程预热后内部跑 7 轮取中位数，下表是 10 个进程中位数的中位数：

| 真实路径 | 基线中位数 | 候选中位数 | 加速比 | 变化 |
| --- | ---: | ---: | ---: | ---: |
| `fig::export_fig`（FIG 包 3,594,186 B） | 102.627 ms | 99.975 ms | 1.027× | −2.58% |
| `interop::export_sketch`（Sketch ZIP 23,150,423 B） | 581.560 ms | 565.870 ms | 1.028× | −2.70% |
| `interop::import_sketch`（字体回读） | 144.829 ms | 131.286 ms | 1.103× | −9.35% |

相同输入下基线与候选所有导出字节一致：FIG `len=3594186 fnv64=b764b7bbf4989300`、Sketch `len=23150423 fnv64=0496b27b4896c26b`；导入均为 3 个字体、2 个节点。导入路径收益最大，因为 18 MiB 字体哈希在 145 ms 路径中占比更高；导出仍受 Base64、JSON 与 ZIP 压缩主导，收益较小。不能把这些百分比外推到没有嵌入大字节负载的普通文档或保存路径。

## 5. 参考来源（均已抓取核对）

- NIST FIPS 180-4 Secure Hash Standard：<https://csrc.nist.gov/pubs/fips/180-4/upd1/final>
- Arm C Language Extensions（`__ARM_FEATURE_SHA2`、FEAT_SHA1/SHA256、SHA1{C,P,M} 指令说明）：<https://github.com/ARM-software/acle/blob/main/main/acle.md>（原始文本：<https://raw.githubusercontent.com/ARM-software/acle/main/main/acle.md>）
- Intel® SHA Extensions 白皮书页面（SHA1RNDS4/SHA1NEXTE/SHA1MSG1/SHA1MSG2 语义、`_mm_sha1*` intrinsics 表、CPUID.07H.EBX[29]）：<https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sha-extensions.html>
- Intel Intrinsics Guide：<https://www.intel.com/content/www/us/en/docs/intrinsics-guide/index.html>
- RustCrypto `sha1` 文档：<https://docs.rs/sha1/0.10.6/sha1/>；RustCrypto hashes README：<https://raw.githubusercontent.com/RustCrypto/hashes/master/sha1/README.md>
- 本仓库语言边界与 native-accel 规则：`docs/LANGUAGE_BOUNDARIES.zh-CN.md`、`docs/verification/NATIVE_CPP_LIBS_AND_LUT_MMAP_20261211.zh-CN.md`

## 6. 未运行与限制

- 未在真实 x86_64 SHA-NI、Windows、Linux、Android、iOS 硬件上运行 Rust 测试；只做了 host/六目标交叉编译、Rosetta 标量回退与 x86 指令语义模拟器验证。
- 未另写/基准 AArch64 `.S` SHA-1 汇编，因此没有手写汇编相对 intrinsics 的加速数据。
- 未测 GPU/显示/FPS；所有收益仅限上述 CPU 哈希微基准与指定的 Sketch/FIG 导出/导入路径。
- 完整 `futureox-design-kernel --lib` 单测目标在基线 `dd23b616a` 上已存在与本改动无关的测试编译错误，未纳入本轮；相关导出/导入由完整集成套件覆盖。
- 基线/候选集成测量在共享机器上完成，包含机器噪声与离群样本；结果使用多进程中位数，原始运行记录保存在 `.local/perf-sha1-hw-1220/`。
