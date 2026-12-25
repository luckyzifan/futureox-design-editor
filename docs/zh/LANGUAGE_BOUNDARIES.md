# 多语言与着色器边界

本文记录 Futureox Design 在 TypeScript/Electron、Rust、C/C++、Go、C#、Swift、Kotlin、Zig 与着色器语言之间的边界。核心原则是：**纯本地桌面客户端、精确渲染与导出优先、宿主策略不由文档推导、失败关闭与原子提交、内容无关的有界诊断**。语言只在能带来可验证收益且不复制语义的位置扩展。

## 运行时与平台边界

| 语言/工具 | 位置 | 使用规则 |
| --- | --- | --- |
| TypeScript / Electron | 桌面 UI、插件宿主、画布与 GPU 调度 | 共享客户端核心不依赖 Node/Electron；不引入云端或协作后端。 |
| Rust | 编辑内核、文档/格式、WASM、原生 sidecar、GPU/wgpu 合成器 | 单一语义实现；原生与 WASM 共用参考路径。 |
| C / C++17 / AArch64 汇编 | `design-native-accel/csrc` 的平台 API 与 SIMD 叶子内核 | 仅用于平台 SDK、精确 intrinsics 和受审计的窄 C ABI；每个内核都有 Rust/WASM 标量 oracle 与逐位测试，保持 `-ffp-contract=off` / `/fp:precise`。 |
| Go | `tools/fastscan`、`tools/rendercheck` | 只用于本地构建/开发工具。CI 在 race detector 下运行 `go vet` 与 `go test`；不进入桌面产品运行时或文档语义。 |
| C# | 当前未使用 | 不引入 .NET 运行时或 sidecar；Windows 原生集成继续使用现有 C/C++（DirectWrite/DXGI）或 C++/WinRT/Rust `windows` 边界。只有出现独立的 Windows 外部工具需求时才考虑。 |
| Swift | `design-mobile-ffi/bindings/apple/FutureoxMobileEngine.swift` 与 Apple 测试/oracle 工具 | 只做 Apple 宿主包装（C ABI、触摸、IOSurface、smart-guide snap 等）。由 `swiftc -typecheck -warnings-as-errors` 对照 C 头验证；核心逻辑仍在 Rust。 |
| Kotlin / C++ JNI | `design-mobile-ffi/bindings/android` | 只做 Android 宿主包装与零拷贝 direct-buffer JNI 适配。Kotlin `external fun` 与 JNI 导出符号一一对应检查；继续补 Gradle/示例宿主和真机验收后再扩大 API。 |
| Zig | `scripts/verify-native-accel-cross.mjs`、`scripts/verify-mobile-bindings.mjs` | 作为 hermetic `zig cc`/`zig c++` 交叉编译验证器（6 个桌面目标 + Android JNI/ABI 目标），不写 Zig 运行时业务代码，也不替代正式平台链接/签名工具链。 |
| WGSL / GLSL / CUDA | `design-gpu-packet/shaders` 与 `frontend/design-client/src/kernel/gpu` | WGSL 是唯一可编辑着色器主源；GLSL ES 3.00 仅由受限生成器服务 WebGL2 回退；MSL/HLSL/SPIR-V 由 naga 校验/生成；CUDA 仅保留 opt-in 预览实验。禁止手写第二份 MSL/HLSL 业务着色器，也不执行任意用户 Shader Fills。 |

## 着色器约束

- `design-studio/scripts/generate-rational-glsl.py` 及两个同源生成器必须通过 `--check`，生成的 GLSL 不得使用 GLSL ES 保留标识符（例如局部名 `sample`）。
- `design-gpu/tests/suite_gpu_shaders` 用 naga 校验共享 WGSL 并生成 Metal MSL、DX12 HLSL、Vulkan SPIR-V；前端独立 WGSL 模块也纳入同一编译门槛。
- 显示路径采样显式使用 `textureSampleLevel(..., 0.)`，避免隐式导数依赖。
- 精确导出、PNG/PDF/SVG/HDR 与软件参考路径不得为显示优化让步；任何 GPU 扩展必须先有 CPU/WASM 参考逐位或逐像素对照及真实 GPU 验收。

## 验证入口

```sh
python3 design-studio/scripts/generate-rational-glsl.py --check
python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check
python3 design-studio/scripts/generate-certified-rational-glsl.py --check
python3 -m unittest design-studio/scripts/test_generate_rational_glsl.py
node scripts/verify-mobile-bindings.mjs --require-zig
node --test scripts/verify-mobile-bindings.test.mjs
(cd tools/fastscan && go vet ./... && go test -race ./...)
(cd tools/rendercheck && go vet ./... && go test -race ./...)
```

对象编译、Swift 类型检查或主机单元测试不等于真实 Android/iOS 链接、真机运行、Electron GPU 或跨平台安装包验收；这些范围在 PR/验证记录中单独标明。
