# Futureox Design 多语言、跨平台构建与渲染性能审查

> 本文记录审查当时的快照。下文列为开放的 #2863–#2867 后来均已合入主线。后续代码清理、帧率实测、分支差异与任务顺序见[下一步计划](futureox-next-steps.zh-CN.md)。

2026-12-14 · 以 GitHub [主线 d03c8572e](https://github.com/luckyzifan/futureox-design-editor/commit/d03c8572e89bbba9af19ec829e95df3468040fe1) 为准 · 面向桌面维护者和准备做手机端的开发者

**C 和 C++ 已经参与渲染。** 建议先把跨平台验证从编译单个源文件推进到链接和运行独立产物。主线移动库、独立 GPU 库和精简 WASM 都能复现编译错误。性能方面，临时去掉一次原图查询后，64 个矩形重复使用同图的 CPU 测试从约 43–44 ms 降到 25 ms，纯色对照没有相同收益。

[语言和首页](#1-github-应当怎样介绍语言分工) · [跨平台构建](#2-跨平台第一关是单独构建每个交付物) · [手机端](#3-手机端先交付一个能打开设计的阅读器) · [渲染实测](#4-渲染性能从哪下手) · [界面语言](#5-界面多语言的瓶颈在第三种语言接入) · [查重范围](#6-如何排除已有-issues-和-pr) · [验证记录](#7-本次验证记录)

## 建议先做哪三件事

| 顺序 | 工作 | 验收标准 |
| --- | --- | --- |
| 1 | 修复独立编译和桌面增量构建漏检 | 移动库、独立 GPU 库、精简 WASM 各自在干净配置中通过。只改文字或场景模块也会使桌面构建失效 |
| 2 | 消除同一张图片在一次绘制里的重复查询 | 对照同一相机轨迹，确认每帧 RGBA 一致，再比较耗时。本文已做一轮 CPU 对照 |
| 3 | 把 C11、C++17 的实际职责放在首页，把移动接口交给独立样例应用验收 | 读者能从首页找到调用点和验证命令。Swift 与 Kotlin 调用同一组文档、输入和像素样例 |

当前工作区的基线是 `73e6fada5`，比此次主线少 758 个提交。这个差异会改变判断。工作区的 `design-native-accel/csrc` 只有两个 C 源文件，主线已有 7 个 C 和 5 个 C++ 源文件，另有 `design-mobile-ffi`。下文源码链接固定到主线快照。编译及性能实验在临时目录完成，工作区只跑现有检查。没有变更工作区源码、README、GitHub 设置或远端分支。

## 1. GitHub 应当怎样介绍语言分工

[GitHub Languages API](https://api.github.com/repos/luckyzifan/futureox-design-editor/languages) 本次返回 54,082,959 字节。TypeScript 占 53.87%，Rust 占 30.62%，JavaScript 占 12.58%，**C++ 有 86,709 字节（0.160%），C 有 85,519 字节（0.158%）**。[Linguist 按默认分支代码字节统计](https://github.com/github-linguist/linguist/blob/main/docs/how-linguist-works.md)，这个比例无法说明一次绘制花多少时间在 C++ 上。

[仓库 About](https://github.com/luckyzifan/futureox-design-editor/) 仍写着 `web/desktop apps`，主线 [README](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/README.md#L139-L162) 已限定为本地 Electron 桌面客户端。中英文目录树都只写了 C11 扫描和 CoreText，漏掉合成、GPU 缓冲及移动绑定。保留 Rust 核心定位，在首屏说明加速层的具体职责，同时删去容易误解的独立 Web 端表述。

**可直接使用的 About 草案**

> Local-first desktop vector and UI editor. Rust document engine, C11 and C++17 SIMD acceleration, WebGPU and CPU rendering, TypeScript and Electron. Developer Alpha.

**中文 README 首屏草案**

> Futureox Design 是本地优先的矢量与界面设计桌面编辑器。Rust 管理文档、布局与编辑事务，C11 加速数据扫描，C++17 用 SIMD 处理像素合成和 GPU 缓冲差异。TypeScript 与 Electron 提供桌面交互，画布支持 WebGPU 和 CPU 渲染。项目处于开发者 Alpha 阶段。

建议把 `C11 / C++17 SIMD` 徽章链接至 [原生构建清单](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/build.rs#L28-L92)。已有 20 个 topics，可以把语义重复的 `webassembly`、`model-context-protocol` 换成 `cpp17`、`c11`，保留 `wasm`、`mcp`。移动绑定在架构图中单列为实验接口，暂不挂 iOS / Android 下载徽章。无需修改 `.gitattributes` 来放大语言占比。

| 语言和职责 | 从调用方能追到的证据 | 下一步 |
| --- | --- | --- |
| Rust 负责文档和确定性计算 | [内核安装文档](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/renderer.rs#L3559-L3617)集中做校验、规范化和共享资源处理 | 桌面、移动、MCP 复用同一份文档语义和编辑事务 |
| C11 负责扫描和平台接口 | [大 JSON 扫描](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-runtime/src/large_json.rs#L163-L175)调用 [原生扫描包装](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/src/lib.rs#L443-L474)，另有 SHA-256、CoreText、IOSurface | 为每个目标编译、链接并运行一个 C 样例，区分启用的平台实现和占位分支 |
| C++17 负责结构规整、可批量的运算 | [普通合成](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-color/src/blend.rs#L360-L402)进入 [像素 SIMD](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/src/pixel_simd.rs#L410-L465)，[曲线差异检测](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/device.rs#L1711-L1757)进入 [缓冲 SIMD](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/src/gpu_buffer_simd.rs#L242-L277) | 用标量对照、真实调用频率和端到端耗时决定是否扩展。字符串重复查找优先在数据结构层消除 |
| TypeScript、WASM、WGSL / GLSL | [原生构建脚本](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/build.rs#L28-L33)遇到 wasm32 提前返回，WASM 内核有独立的 Rust SIMD / 标量分支 | 区分 Electron 内的 WASM 和本地原生进程。C++ 热点优化不会自动加快 WASM |
| Swift、Kotlin、JNI | [Swift](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/bindings/apple/FutureoxMobileEngine.swift)、[Kotlin](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/bindings/android/FutureoxMobileEngine.kt)、[C 头文件](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/include/futureox_mobile_ffi.h)已存在 | 原生端管理窗口、生命周期和输入，Rust 管理会话。优先做出可安装的只读样例 |

## 2. 跨平台第一关是单独构建每个交付物

### 2.1 三条独立构建路径实际失败

本机为 Apple M2 Pro、16 GiB 内存、macOS 26.3 arm64，Apple Clang 17、Swift 6.2.3、Rust 1.99.1、Zig 0.16.0、Node 24.12.0、Bun 1.4.0。使用锁文件和本地依赖缓存。以下命令均在主线快照根目录执行，三条都以 101 退出。

```sh
cargo rustc --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib --crate-type staticlib -- --print=native-static-libs
cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib
cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --target wasm32-unknown-unknown --no-default-features
```

| 交付物 | 实际命中的依赖问题 |
| --- | --- |
| 移动库 | [移动包](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/Cargo.toml#L9-L18)关闭内核默认功能。`sketch_gradient.rs:158` 仍读取 `crate::fig::weight::KEY`，`paint.rs:305` 仍调用 `crate::heic_export::decode_ipcm`。两处均为 `E0433` |
| 独立原生 GPU 库 | [普通依赖](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/Cargo.toml#L17-L44)只开启 `extra-raster-formats`，同样报两处错误。测试依赖还会带入默认功能 |
| 精简 WASM 的 Rust 检查 | [模块条件](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/lib.rs#L50-L63)在 wasm32 保留 `fig`，仍缺 `heic_export`。对应 [构建脚本的精简开关](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/scripts/build-web.py#L346-L354)，此次未执行完整绑定生成或打包 |

普通的 `cargo check --locked --offline --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib` 也复现同样两处错误，可排除指定 `staticlib` 造成的影响。

**整仓构建可能掩盖单包错误。** 分别用 `cargo tree -e normal,build` 查包，桌面后端会启用两个功能。Cargo 在同一构建中可能[合并依赖功能](https://doc.rust-lang.org/cargo/reference/features.html#feature-unification)。现有 [workspace 测试](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/.github/workflows/core-quality.yml#L60-L96)和 [Windows 全目标检查](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/.github/workflows/repo-contracts.yml#L100-L114)值得保留，再把上面三条设为独立调用。不要在同一条命令里附带桌面后端。

建议将 [字重元数据键](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/sketch_gradient.rs#L154-L164)放到轻量共享模块，保留 `sourceWeightAxes` 的往返语义。把 [HEIC 解码](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/paint.rs#L300-L318)和导出功能分开。目标未提供解码时，在准入阶段用已有错误体系明确拒绝，保持原会话和像素，不可静默丢图。精简包补测普通 PNG、HEIC 拒绝与元数据往返。

对照实验在第一条命令的 `--` 之前追加 `--features futureox-design-kernel/document-interop,futureox-design-kernel/heic-export`，得到 macOS 静态库。用 Clang 和 Swift 分别链接并运行，读取单矩形样例，核对节点数、48 × 36 帧内的填充和背景像素。C 端还检查错误文档被拒绝后原有内容仍可渲染。该组合只用于定位依赖，不建议作为精简包的长期默认配置。

### 2.2 桌面缓存会漏掉两个模块的变化

在干净副本中一次只给一个源文件追加注释，调用 [桌面 buildInputs](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-desktop/scripts/build-inputs.mjs#L198-L217) 和 [WASM kernel_input_fingerprint](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/scripts/build-web.py#L208-L237)，逐次还原。桌面清单有 2,492 项，`design-model`、`design-text` 均为 0 项。

| 单独改动 | 桌面清单摘要改变 | WASM 指纹改变 |
| --- | --- | --- |
| `design-model/src/scene_hot_soa.rs` | 否 | 是 |
| `design-text/src/lib.rs` | 否 | 是 |
| `design-kernel/src/renderer.rs` | 是 | 是 |
| `design-native-accel/csrc/spatial_simd.cpp` | 是 | 是 |

[桌面脚本](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-desktop/scripts/build.mjs#L34-L51)可在检查 WASM 前就退出。其他条件都满足时，单改字形或索引算法可能复用旧包，造成性能或排版对照失真。这里实测了指纹，没有用旧安装包复现画面。

先补齐两个模块的 `src` 与 `Cargo.toml`，同步检查打包校验清单。再用 `cargo metadata --locked --format-version 1` 按每个目标的实际依赖图核对本地 crate，另列着色器、头文件、构建脚本、资源和编译选项。将上述四个变更测试固定到脚本测试中，失败时禁止复用旧包。

### 2.3 跨平台验证要能发现“编译通过，程序却用不了”

[现有脚本](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/scripts/verify-native-accel-cross.mjs#L13-L41)执行 `node scripts/verify-native-accel-cross.mjs --require-zig --json`，返回 54 项通过、0 跳过，包含宿主 Swift 类型检查。六个 Zig 目标是 macOS、Linux GNU、Windows GNU 各自的 x86_64 与 arm64。这里的目标文件检查不验证 MSVC 链接、Android NDK 或 iOS SDK。

我比对了 [build.rs](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/build.rs#L35-L92) 和脚本的文件列表，又做了 **16 项补测，全部通过**。其中 `spatial_simd.cpp` 六目标，`linux_dmabuf.c` 两个 Linux 目标，`win_dxgi_shared.cpp` 两个 Windows GNU 目标。另在六目标用 C11 静态断言检查策略、相机和触控结构体分别为 24、32、64 字节，`phase`、`reserved` 偏移分别为 44、56。使用 `-O3 -Wall -Wextra -Werror -c`，C++17 另禁用异常、RTTI 和浮点收缩。

建议维护一份按目标列出翻译单元的清单，构建和验证都读它。必须存在的编译器、SDK、源文件或符号缺失就让相应发布检查失败。保留快速检查，同时给最终用户标注最后通过的阶段。

| 交付目标 | 建议固定的编译环境 | 交付前还需验证 |
| --- | --- | --- |
| macOS arm64 / x86_64 | Xcode、Clang、SDK、统一的最低系统版本 | Rust、FreeType、C/C++ 和调用方一致。本次 C 初次链接出现对象目标 26.2 高于调用方 26.0 的警告，指定 26.2 后重链通过。产品最低系统版本仍需独立决策 |
| Windows x64，后续 ARM64 | MSVC、Windows SDK、C++17、`/fp:precise`、现有静态 CRT 配置 | 真机启动打包产物，检查 DirectWrite、共享帧和依赖 DLL。Windows GNU 只覆盖另一套工具链 |
| Linux x64 / arm64 | 明确最低 glibc 基线，固定 sysroot、GCC 或 Clang | 在基线发行版链接、启动，验证字体、Vulkan 和 CPU 输出，分别记录架构 |
| Electron 的 WASM | `wasm32-unknown-unknown`、wasm-bindgen 0.2.130，按仓库锁定 Rust、Node 和 Bun | 标准和精简配置分别检查。对照 SIMD 开关和生成绑定，避免跳过有条件的代码 |
| iOS 与 Android | 见下节。移动构建独立于桌面打包器 | 先做链接、安装、冷启及正确性，再宣称平台支持 |

## 3. 手机端先交付一个能打开设计的阅读器

主线的 [仓库边界](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/AGENTS.md#L5-L12)限定本地桌面客户端。建议本仓维护内核、C ABI 和一致性样例，手机应用壳单独维护，按提交锁定依赖。首版聚焦离线打开、选页、缩放、平移和正确显示文字。绘制、撤销和保存等到共享编辑事务接通后再开放。

### 从头文件到手机有三段距离

1. **先产出宿主能链接的库。** 目前 Cargo 默认产物是 `rlib`。[Rust 链接说明](https://doc.rust-lang.org/reference/linkage.html)区分了 Rust 依赖和供外部调用的静态库。保留日常 `rlib`，交付时显式构建 `staticlib`。Apple 端分别生成 `aarch64-apple-ios`、`aarch64-apple-ios-sim`，用 [XCFramework 的 library 与 headers 选项](https://developer.apple.com/documentation/xcode/creating-a-multiplatform-binary-framework-bundle)打包。Android 首选 `arm64-v8a`，加 `x86_64` 模拟器。用 [Gradle + NDK CMake](https://developer.android.com/studio/projects/gradle-external-native-builds) 把 Rust 静态库和 JNI 源文件链接为 Kotlin 期望的 `libfutureox_design_mobile_ffi.so`，检查六个 JNI 入口、[16 KB 页对齐和设备运行](https://developer.android.com/guide/practices/page-sizes)。只把 Rust 改成 `cdylib` 不会自动把 JNI 桥编入。
2. **在目标 SDK 中验证绑定。** [JNI 源码](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/bindings/android/futureox_jni_bridge.cpp#L13-L49)在非 Android 环境使用替代声明，[字体匹配](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/csrc/android_font_ndk.c#L1-L12)也有非 Android 分支。验证脚本对 Kotlin 只检查文件存在。手机发布检查应强制使用真实 `jni.h`、编译 Kotlin、在应用内加载共享库，检查 Swift ABI 及字段偏移。本机当前选用 Command Line Tools，没有可用的 iPhoneOS SDK，本次也未用 Android NDK 构建。
3. **让阅读器能选择并验证页面。** [载入接口](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/src/lib.rs#L253-L285)接受 UTF-8 文档 JSON，[渲染入口](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/src/lib.rs#L175-L205)固定选 `pages.first()`。先明确受支持的文件容器、资源和版本，再复用现有读取器，不能假定每个 `.fd` 都能直接传 JSON。增加可选择活动页的版本化接口，切页时撤销旧帧。手机最小样例应有两页不同背景、内嵌图和多语文字，拒绝无效页后仍能展示原页。

### 移动端性能先看两次解析和一次整帧搬运

**同一份 JSON 被解析和校验两遍。** 桥层先 `from_str::<Document>`、`validate`，又把原 JSON 传给 [Engine::load_document](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/renderer.rs#L1360-L1364)，[内核安装](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/renderer.rs#L3565-L3577)再次校验。会话还单独保存一份 `Document` 以读页和节点数。

| 矩形数 | C ABI 载入 P50 / P95 | 直接调用内核 P50 / P95 |
| --- | --- | --- |
| 1,024 | 6.59 / 6.92 ms | 4.23 / 4.53 ms |
| 4,096 | 28.85 / 30.29 ms | 18.57 / 19.43 ms |

这是 macOS 主机的两种入口对比，非手机实测。每组交替载入两份横向相差 1 像素的合成文档，预热 4 次再计 31 次，不计读盘。差值包括桥接和旧对象释放，不能全部归因给解析。建议由内核执行一次完整准入，成功后返回节点数和可选页摘要，桥层只留摘要和会话。保留宿主字节上限、内核容量、字体和模型校验，任何失败都不替换旧状态。

**当前输出还要搬运整帧。** [两个渲染函数](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/src/lib.rs#L512-L575)都先取得 `Vec<u8>`，随后复制到调用方缓冲或写进 [IOSurface](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/csrc/apple_iosurface.c#L126-L175)。以 1170 × 2532 RGBA8 计算，单帧 11,849,760 字节，若每秒 60 次全部复制，仅目标写入就约 678 MiB/s。这是理论流量，不代表已经跑到 60 帧。JNI 直连缓冲不能消除前面的拷贝。

先在真机分开测光栅、复制和呈现。复制明显时，试用由宿主分配、有上限的前后帧缓冲，让最后一次编码写入未发布的后缓冲。校验格式、行距、尺寸和生命周期，成功且版本仍有效才交换。失败、进入后台、屏幕旋转、取消或内存压力下保留最后有效帧。精确导出和读回独立验收。

**取消笔画时应同时撤销预测点。** [触摸状态](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-mobile-ffi/src/lib.rs#L414-L455)只有一份最近提交点和预测点。C 调用实测，笔画从 (0, 0) 到 (3, 4)，预测 (20, 35)，取消后弧长归零但仍返回 (20, 35)。第二个指针开始也会重置前一条笔画的累计长度。建议首版按设备和指针归属限定一支活动笔，手指交给相机。取消、换页、换文档后明确返回“预测无效”，以有效位区分真正的原点。输入采样率不能作为屏幕刷新率宣传。

### 手机多语文本要独立测试

[Android 字体样本](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/src/android_font.rs#L29-L48)用 `encode_utf16().take(32)` 截断。31 个 ASCII 字符后接一个 😀，截到第 32 个编码单元只保留高代理项 `D83D`。这是样本构造问题。检索未见内核字体路径调用这个包装函数，尚不能认定手机画面已出现缺字。接入时按完整字符簇截断，保留 UTF-16 长度上限，并使用 [NDK 返回的匹配长度](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/csrc/android_font_ndk.c#L74-L89)处理剩余文本。用同一字体文件、字形索引、轴值和混排样例比较换行与基线，平台字体替代差异另列。

## 4. 渲染性能从哪下手

最有实测依据的是 CPU 图片填充。原生 GPU 端也有与图片字符串长度有关的工作，值得在真机上优先测。渐变和纹理回放另列在导出小节，避免把它们算进日常拖动画布的收益。

### 4.1 优先修复同一张原图的重复查询

[普通图片填充](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/paint.rs#L2413-L2452)先用 `images.image(uri)` 取得原图尺寸，计算要用的缩小层级。层级为 0 时，它又执行 `image_at_selected_level(uri, 0)`，重新取同一张图。[缓存命中路径](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/paint.rs#L196-L245)先 `contains_key` 再 `get_mut`，两个操作的键都是完整字符串。即使像素已解码，长 data URI 仍会反复参与查找。

临时实验只改了一个分支。当 URI 以 `data:` 开头且 `level == 0` 时，直接把本次已经取得的 `base` 交给 `SampleImage::Surface`。所有其他层级和源文件引用继续走原函数。没有修改采样、色彩、图像准入或缓存预算。

| 矩形与填充 | 原版 P50 | 复用原图 P50 | 原版 P95 | 复用原图 P95 |
| --- | ---: | ---: | ---: | ---: |
| 1 个图片矩形 | 0.92–0.93 ms | 0.62–0.63 ms | 1.09–1.16 ms | 0.90–1.05 ms |
| 8 个同图 | 5.67–5.92 ms | 3.32–3.38 ms | 6.31–6.45 ms | 3.57–3.64 ms |
| 64 个同图 | **43.07–43.82 ms** | **24.88–25.01 ms** | 46.19–49.31 ms | 25.63–25.76 ms |
| 8 个同图 + 56 个纯色 | 6.27–6.48 ms | 3.93–3.97 ms | 6.43–6.95 ms | 4.14–4.23 ms |
| 64 个纯色 | 0.83–0.86 ms | 0.84–0.86 ms | 0.85–1.21 ms | 0.986–0.993 ms |

纯色对照均未执行新分支，P50 区间重叠。混合组每行放一张图片，其余用纯色。它和 8 个图片矩形的测试都能受益，说明判断优先级时应先看画面中内嵌图的使用次数与编码长度。

#### CPU 对照实验的复现条件

在 macOS arm64 上用 `desktop-dev` 和第 2 节补开两个功能的内核，直接调用 Rust `Engine::render`，默认 Analytic、无网格、非透明、背景 `#102030`、缩放 1。将 [仓库自带截图](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/docs/assets/workspace.png)（1600 × 980）编码为 362,274 字符的 PNG data URI。在 336 × 336 视口中按每行 8 个、首个起点 (0, 0)、横纵起点间隔 40、矩形 32 × 24、`cover` 排列。相机横向偏移循环 0、0.25、0.5、0.75。A 为主线，B 为显式开启临时编译开关的变体。按 A、B、B、A 分别启动进程，每种规模预热 4 帧，测 31 帧，计时只包围 `Engine::render`。表中区间是两轮各自统计量的最小和最大值。

三组纯图片测试的 31 帧均含 4 种不同画面。将每帧原始 RGBA 按顺序拼接，1、8、64 个图片矩形的 SHA-256 前 12 位依次为 `28b86d2f6acd`、`f96bfcd94a0e`、`49081ced9dbf`。按场景将各轮完整输出与 A 第一轮做 `cmp` 比较，表内五组和单个纯色矩形对照均逐字节相同。**这是特意放大长 URI 成本的合成场景。** 64 个矩形的中位耗时降幅约 43%，不能外推到普通稿件、发布构建或 GPU。下一步再覆盖真实混合稿、不同图、小图、非零 mip、透明边缘、色彩管理、文件引用和预算拒绝对照。确认实际稿件也受益后再合入。

### 4.2 GPU 绘制前，先测图片键和临时数组的开销

**原生 GPU 每次合成都会重新注册驻留图片。** [Frame::new](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/device.rs#L2386-L2433)将全部驻留图的键克隆到本帧的 `persistent_ids`。[合成器](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/compositor.rs#L409-L440)在去重前逐项取尺寸，之后还有 `into_owned` 和 `key.clone()`。[image_key](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/compositor.rs#L725-L733)对零级直接使用 URI，其他级在末尾追加层级。[瓦片合成](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/tile_cache.rs#L1911-L1922)也会进入这条路径，一次屏幕刷新可能有多次合成。

- 用实际 `Images::image` 对上面的截图预热后连续查 64 次，P50 为 17.92 ms。一次查找加 63 次 `Arc` 克隆为 0.27 ms，返回对象相同。另用 Rust 模拟 8 个字符串键的克隆和建表，单键 64 KiB 时中位数 0.43 ms，单键 1 MiB 时为 7.04 ms。前者是内核函数测量，后者只测数据结构，两个数字不可相加。
- 先给同一合成批次中已准入的不可变图片复用尺寸和基础图。再由引擎分配会话内短句柄，将层级、颜色域、调整参数及资源代次纳入纹理身份。相同摘要仍须有完整相等性证明。禁止使用文档自报的 ID、孤立指针或单个哈希当作相等证明。未在本次采样的驻留图可以延迟注册，同时仍计入预算。源文件权限失效、图片替换、设备丢失或会话切换要清除对应引用。
- 保持屏幕像素相同，分别改变 URI 长度、同图引用次数、驻留但不可见的图片数和合成次数。只在受控实验中计数，观察每次建表字节、CPU 编码 P95 和实际呈现间隔。如果实际输入都是短引用，先保留现状。

**提交前多生成一份浮点字节数组。** [floats](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/device.rs#L2165-L2172)分配 `Vec<u8>`，[上传函数](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/device.rs#L2701-L2752)再传给队列。小端主机上的 [现有实现](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/src/gpu_buffer_simd.rs#L296-L318)已经整块复制。单独测量这次数组分配和复制，8 MiB 和 31.64 MiB 的中位耗时为 0.17 和 0.84 ms，未包含队列或 GPU。可先仅对连续、已校验、同步借用的 `&[f32]` 使用安全字节视图，大端保留显式转换。不能省略有限值检查、更新先后顺序、脏区镜像或资源生命周期验证。这只省调用方临时数组。

**Electron WebGPU 也有类似的临时数组。** [uploadRgba8](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/kernel/gpu/webgpu.ts#L2970-L2998) 和 [uploadAtlasRgba8](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/kernel/gpu/webgpu.ts#L3081-L3109) 在非托管分支将 `Uint8Array` 再传给 `new Uint8Array(bytes)`。[该构造方式会复制数据](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/TypedArray#syntax)，而 [writeTexture 可接受原类型的视图](https://developer.mozilla.org/en-US/docs/Web/API/GPUQueue/writeTexture#parameters)。先统计各分支的命中次数。仅在普通、固定长度、非共享且内容稳定的缓冲上试验直接传入已验证的视图，覆盖非零 `byteOffset` 子数组。保留共享或可变缓冲的快照、提交顺序、纹理失效处理及全部校验。尚未量到该分支在日常交互里的占比。

### 4.3 先确认空间索引的使用频率

[Rust 空间索引](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-model/src/scene_hot_soa.rs#L553-L593)在原生目标上有 [C++ 批量相交检测](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-native-accel/src/spatial_simd.rs#L168-L204)，一次至少 8 项才进入这个分支。

[query_page_viewport_nodes](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/lib.rs#L765-L784)每次都重建 `WorldSupport` 和两级空间索引，再查询并转回字符串。对同一份 4,096 矩形稿、同一查询框 `[20, 40, 400, 400]`，每次重建的 P50 为 9.76 ms。预先构建一次、之后仍返回字符串的查询为 0.018 ms，110 个结果及顺序相同。后者不含首次构建、变更和缓存维护成本。

[WASM 导出](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/lib.rs#L2974-L2986)存在，源码检索没有发现桌面 TypeScript 对 `query_page_viewport_ids` 的直接调用。目前没有证据表明该函数拖慢了日常缩放。若手机阅读器需要频繁查询，可按页面、布局、字体、几何及效果版本复用索引。纯相机移动更新查询矩形，改动后先失效。用保守边界和原绘制顺序做差分检查，未知边界始终保留。没有实际调用需求时不占用额外常驻内存。

### 4.4 单独评估两条精确导出路径

[场景编译](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/gpu.rs#L2964-L3000)对这两类数据有 `rgba8 && profile.is_export()` 条件。以下只做研究和对照，未改变生产导出路径。

| 机会 | 证据 | 验证方式 |
| --- | --- | --- |
| 未裁剪纹理避免准备裁剪表 | [TS](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/kernel/gpu/renderer-glass-and-replay.ts#L262-L299) 和 [原生合成器](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/compositor.rs#L1527-L1544)都先取 1024 × 1024 × 4 的表。[WGSL](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu-packet/shaders/vector.wgsl#L1008-L1021) 和 [GLSL](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/kernel/gpu/vector.glsl#L754-L765) 在未裁剪时提前返回 | 仅未裁剪时复用符合绑定要求的只读占位纹理。冷启动最多避免一次 4 MiB 表准备，缓存命中时不能按瓦片重复算。扩展 [现有测试](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/kernel/gpu/renderer.test.ts#L810-L854)，覆盖关、开、混用和资源回收 |
| 水平或垂直线性渐变分离坐标与抖动 | [参数计算](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-kernel/src/figma_gradient.rs#L134-L158)逐像素输出 `[t, noise, 0, 0]`。[原生 mode 42](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu/src/compositor.rs#L1846-L1873)每相位生成整场，[着色器](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/design-studio/crates/design-gpu-packet/shaders/vector.wgsl#L1044-L1056)只读前两项 | 可研究每相位一维 `t` 与按全局像素坐标取模的 512 × 512 抖动表。保留 f32 位型、负坐标取模和原有四相位顺序。斜向、软件参考、色彩托管与 HDR 继续用原路径 |

后一项用 `1024 × 512`、原点 `(-37, 13)`、缩放 1.25 的非软件样本检查 0°、90°、180°、270° 各四相位。一维坐标和周期表在 CPU 重组出的 **8,388,608 组四通道参数逐位一致**。原稠密场每相位 8 MiB，生成 P50 约 19.06 ms。没有测量新着色器，也没有据此证明 PNG、GPU 成帧或所有坐标都一致。

### 4.5 怎样决定值得发布

1. 先验证工作区和安装包指纹，再按 CPU、Electron WebGPU、本地原生 GPU 分开跑。记录冷启动、稳定平移、连续缩放、拖动松手到首张精确帧、后台恢复。采集 P50、P95、超出实际刷新周期的帧占比、峰值内存与上传字节，单列 60 Hz 的 16.67 ms 和 120 Hz 的 8.33 ms 参考线。
2. 每个实验只改一个变量，受信宿主显式开启，保留默认关闭的对照。相同输入、视口、DPR、字体与预算按 ABBA 交替。支持取消和过期结果丢弃，预算只来自宿主。任何精确像素差异、内存越界或旧帧发布都应阻止启用。
3. 分开比较交互显示、最终帧、PNG、读回、HDR 与软件参考。不能为了交互速度减少精确路径采样或降低浮点精度。诊断默认关闭，限定聚合计数和样本上限，不记录文档或节点标识、URI、路径、正文和原始异常。

## 5. 界面多语言的瓶颈在第三种语言接入

[客户端语言类型与偏好读取](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/interface-preference.ts#L135-L164)、[消息表](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-client/src/interface-messages.ts#L539)、[桌面偏好文件](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-desktop/src/native-locale.mjs#L6-L52)和 [主进程切换入口](https://github.com/luckyzifan/futureox-design-editor/blob/d03c8572e89bbba9af19ec829e95df3468040fe1/frontend/design-desktop/src/main.mjs#L945-L956)都依赖 `zh-CN` 与 `en`。调用主线 `resolveSystemLocale` 实测，`zh-TW`、`zh-Hant-HK` 映射至 `zh-CN`，`ja-JP`、`ar-EG` 映射至 `en`。如果只增加一个日语词典，主进程仍会拒绝新值，其他面板还会进入中文分支。

对 `frontend/design-client/src` 下 1,169 个 TS / TSX 文件做文本扫描，排除 `generated` 目录以及文件名含 `.test.`、`.spec.`、`.d.ts` 的文件。`locale == 'en' ?` 或 `locale === 'en' ?` 这类表达式命中 **130 个文件、952 处**，兼容单双引号和空白。仅 `PrototypePlayer.tsx` 有 88 处，`Inspector.tsx` 有 76 处。这个数衡量迁移范围，不能当作漏译条数。

建议用一条完整操作验证第三种语言。可先拿日语作为工程样例，正式语种由目标市场决定。按以下顺序完成，现有用户的语言偏好和文件格式保持兼容。

1. 在构建期从同一份支持列表生成 TS 类型、桌面校验和移动资源清单。偏好优先于系统语言，按系统候选顺序匹配具体地区、文字及语言，最后采用明确的默认值。未知 IPC 值仍拒绝。增加一门语言时不再逐处扩大二选一分支。
2. 先迁移“打开文件 → 选中图层 → 修改尺寸 → 导出 → 错误提示”。使用稳定消息键、具名参数和复数规则，给菜单、快捷键提示、工具栏、无障碍名称复用。用户图层名、文档正文、命令 ID 与错误码不参与翻译。
3. 构建时检查缺键、参数和复数分支。加长约 35% 的伪翻译并测试从右到左的界面（RTL），覆盖两套 UI 模式、窄窗和手机竖屏。切换语言后保留焦点、输入法组合、选区、视口和撤销栈，文档内容与导出结果不变。界面方向、画框顺序和设计稿文字方向分别管理。

## 6. 如何排除已有 issues 和 PR

2026-12-14 通过 [GitHub 仓库记录接口](https://api.github.com/repos/luckyzifan/futureox-design-editor/issues?state=all&per_page=100)按创建时间升序分页，检索全部可见标题和正文，以及 **637 条会话评论**。单独的 PR 行内评论接口返回 0 条。共 **1,402 条 issue**（58 开放、1,344 关闭）和 **1,464 条 PR**（5 开放、1,272 已合并、187 关闭未合并）。最高编号 #2867，#161 单查返回 404，未猜测其内容。

按具体函数、文件名、英文术语及中文同义词交叉检索，复核相近记录和五个开放 PR 的变更文件。图片缓存检索包括 `image_at_selected_level`、`with_sketch_bitmap`、驻留图和 URI 哈希，依赖组合检索包括 `mobile-ffi`、`no-default-features` 和 `heic-export`。去重依据是触发条件、代码路径和拟解决的行为。未逐行阅读每个历史补丁或所有审批记录。下表是排除依据，正文提出的是未在这些材料中找到同因方案的候选项。

| 已有记录 | 本次剔除的内容及范围 |
| --- | --- |
| [#1358](https://github.com/luckyzifan/futureox-design-editor/pull/1358)、[#2391](https://github.com/luckyzifan/futureox-design-editor/pull/2391)、[#2396](https://github.com/luckyzifan/futureox-design-editor/pull/2396) | 首页英文化和演示、mimalloc、libdeflate、LUT 映射、CoreText、已有 crate 拆分。本文仅补语言职责、调用证据和交付状态 |
| [#1948](https://github.com/luckyzifan/futureox-design-editor/issues/1948)、[#1996](https://github.com/luckyzifan/futureox-design-editor/pull/1996)、[#2250](https://github.com/luckyzifan/futureox-design-editor/issues/2250)、[#2298](https://github.com/luckyzifan/futureox-design-editor/pull/2298) | 已知英文漏译、Windows 原生菜单和系统语言处理。重点转到第三语言跨进程一致性 |
| [#1674](https://github.com/luckyzifan/futureox-design-editor/pull/1674)、[#2322](https://github.com/luckyzifan/futureox-design-editor/issues/2322)、[#2851](https://github.com/luckyzifan/futureox-design-editor/pull/2851)、[#2853](https://github.com/luckyzifan/futureox-design-editor/pull/2853) | 已有构建是否过期的检查、重复编译和此前格式功能检查。本文实测的是新模块未纳入桌面指纹、当前快照的独立包构建 |
| [#1488](https://github.com/luckyzifan/futureox-design-editor/issues/1488)、[#2025](https://github.com/luckyzifan/futureox-design-editor/issues/2025)、[#2128](https://github.com/luckyzifan/futureox-design-editor/pull/2128)、[#2217](https://github.com/luckyzifan/futureox-design-editor/issues/2217) | 泛化的 SIMD、半精度、间接绘制、回读流水线、时间戳、共享内存 IPC 与请求背压 |
| [#2102](https://github.com/luckyzifan/futureox-design-editor/pull/2102)、[#2415](https://github.com/luckyzifan/futureox-design-editor/pull/2415)、[#2446](https://github.com/luckyzifan/futureox-design-editor/pull/2446)、[#2555](https://github.com/luckyzifan/futureox-design-editor/pull/2555)、[#2675](https://github.com/luckyzifan/futureox-design-editor/pull/2675) | 超大图片窗口、稀疏上传、平移与多选复用、列式裁剪和曲线分页。本文聚焦普通内嵌图的重复取图和键成本 |
| [#2006](https://github.com/luckyzifan/futureox-design-editor/issues/2006)、[#2064](https://github.com/luckyzifan/futureox-design-editor/pull/2064)、[#2831](https://github.com/luckyzifan/futureox-design-editor/issues/2831) | Windows 触笔优先级、双指缩放和导入文本截断。本文核查独立移动 ABI 状态与 Android 字体匹配样本 |
| 开放 PR [#2863](https://github.com/luckyzifan/futureox-design-editor/pull/2863)、[#2864](https://github.com/luckyzifan/futureox-design-editor/pull/2864)、[#2865](https://github.com/luckyzifan/futureox-design-editor/pull/2865)、[#2866](https://github.com/luckyzifan/futureox-design-editor/pull/2866)、[#2867](https://github.com/luckyzifan/futureox-design-editor/pull/2867) | 排除已在处理的着色器、阴影、图像调整、编辑、格式与预算问题。#2863 正改图片键，短句柄方案需保留它区分调整参数的语义，待合并后重测 |

## 7. 本次验证记录

| 本地命令 | 当前工作区 `73e6fada5` 含原有改动 | 主线 `d03c8572e` 干净源码快照 |
| --- | ---: | ---: |
| `node scripts/check-repo-contracts.mjs` | 0 违规 | 0 违规 |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 25 通过 | 28 通过 |
| `bun run --cwd frontend/design-client test:render-contracts` | 108 通过 | 125 通过 |
| `bun run --cwd frontend/design-mcp test` | 210 通过 | 221 通过 |

主线通过 `git archive` 单独取出，JS 检查复用工作区已安装依赖，快照不含 Git 索引。原生实验使用独立目标目录，首次从源码编译，后续复用不变依赖。`cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib` 在 macOS arm64 上 20 项通过，包括 C/C++ 对照、CoreText 和 IOSurface 内存往返。第 2 节中的三类独立构建仍然失败。

没有运行 GitHub Actions、正式发行包、真实 Electron GPU 性能验收、Windows / Linux 桌面启动或 iOS / Android 真机测试。本文未修改产品代码和默认渲染策略。
