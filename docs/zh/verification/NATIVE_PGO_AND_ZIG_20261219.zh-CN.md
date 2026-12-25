# 桌面原生 PGO 与 Zig 交叉编译

基线为 `edafa9229`。桌面开发和打包命令保持原样。新增的 [PGO 命令](../../scripts/build-native-pgo.mjs) 单独生成供验收的 release 候选，默认关闭，不替换已安装应用或现有 dist。

## 本机 PGO

在仓库根目录使用固定 Rust 工具链及配套的 `llvm-profdata`。默认查找 rustc sysroot 的工具目录。已安装独立工具时，可通过 `LLVM_PROFDATA` 指定其路径，LLVM 版本必须与当前 rustc 匹配。

```sh
rustup component add llvm-tools-preview
node scripts/build-native-pgo.mjs --dry-run
node scripts/build-native-pgo.mjs --run
```

1. 预检本机三元组、Rust 版本、LLVM 版本、编译参数及原生源码摘要。拒绝交叉目标、额外的 Rust 编译参数、release profile 覆盖和外部 profile 输入。
2. 在独立的临时目标目录构建 `futureox-design-desktop-backend/multi-call`。使用 `--locked --release --target <host>`，为目标代码启用 `-Cprofile-generate`。宿主构建脚本独立于插桩目标，Windows MSVC 保持静态 CRT。
3. 仅训练固定合成输入。后端在临时 SQLite 库执行首次提交、单节点增量修改、跨进程重开，检查版本、文件摘要和修改字段。准备进程加载 144 节点的合成文档，在三个缩放级别编译绘制包。渲染进程在 CPU 上输出 320 × 240 的 PNG 和 RGBA。
4. 检查各角色确实产生非空计数文件，使用配套的 `llvm-profdata merge` 合并，用 `show` 验证函数计数。在独立目标目录以同一功能组合启用 `-Cprofile-use` 重建。编译器、源码输入或 profile 改变时中止。
5. 复用桌面端原有安装函数建立本地后端、渲染和准备角色及噪声资源。再次运行合成工作负载，核对持久化摘要，逐字节比较插桩版和优化版的 PNG 与 RGBA。只有全部通过才将结果发布到新建的 `.local/native-pgo-*/release/`。命令输出具体目录，目录内的 `pgo.json` 记录编译器、输入、训练样本、profile、可执行文件和资源摘要。临时 Cargo 目标、训练数据库和原始计数会清理。

此产物只覆盖本机原生多角色程序。正式交付前仍需同机对照未插桩的普通 release，在代表性文档上独立验收性能与精确输出。原生工具不会替代 Electron 打包、签名、WASM 构建或其他架构的验收。

## Zig 与可选 CUDA

```sh
node scripts/verify-native-accel-cross.mjs --require-zig --json
node --test scripts/verify-native-accel-cross.test.mjs
```

保留 C11/C++17 的六目标常规检查。在 AArch64 macOS、Linux 两个交叉目标以及适用的 ARM64 宿主额外编译 `simd_scan.c` 和 `gpu_buffer_simd.cpp` 的 `FUTUREOX_HAVE_AARCH64_ASM` 分支，对应 [build.rs](../../design-studio/crates/design-native-accel/build.rs) 的汇编调用方。JSON 中该分支标为 `asm-dispatch`。

启用 CUDA 预览的 Linux/Windows x64 主机可加 `--require-cuda` 调用 NVCC 编译 `preview_q12.cu`。缺少工具或宿主不匹配会失败。普通 Zig 检查不会把 CUDA 代码计为已编译。对象编译不证明链接、实际执行或 GPU 性能。

## 已完成的验证

2026 年 12 月 19 日在 macOS ARM64，使用 Node 24.12.0、Rust 1.99.1、LLVM 23.1.1 和 Zig 0.16.0。通过 `LLVM_PROFDATA` 指向与当前 Rust 发布清单校验值一致的本地工具。

```sh
node --test --test-concurrency=1 scripts/build-native-pgo.test.mjs scripts/verify-native-accel-cross.test.mjs
```

- 8 项通过，无跳过。显式设置 `LLVM_PROFDATA` 才运行其中的真实 Rust 双阶段小工程测试。该夹具在带空格的路径中使用 Thin LTO，运行插桩、合并、复编译和输出检查。
- 交叉检查命令共记录 95 项宿主和目标检查，无跳过，其中 6 项额外覆盖 ARM64 汇编调用分支。
- 工作树的 PGO 预检通过。另将本机已有多角色程序复制到隔离目录，两次执行上述合成 SQLite、绘制包与 CPU 渲染工作负载，摘要、PNG 和 RGBA 均一致。该程序未确认对应本次源码，仅用于确认命令协议与合成输入。
- 未完成整个桌面多角色程序的两次 release 构建，未测 PGO 提速。未在 Windows、Linux 或 NVIDIA 硬件上执行。
- CUDA 由 Clang 21.1.8 配合 CUDA 12.6 头文件和 libdevice 进行独立交叉编译，分别生成 sm_80 PTX 和 x86-64 Linux 宿主对象，确认包含设备入口与宿主符号。Clang 提示仅部分支持该 CUDA 版本。没有 NVCC 链接、NVIDIA 实机执行或提速结论。
