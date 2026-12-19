# 多语言边界与共享着色器同源验证（2026-12-20）

基线：`origin/main` `b4a35c3f6`（合并 #4218 后）。分支：`feat/polyglot-shader-boundaries-1220`。本次只改隔离 worktree，不修改 `main`。

## 实现

1. **C/C++17：颜色控制 3×4 矩阵 SIMD**
   - `design-native-accel/csrc/pixel_simd.cpp/.hpp` 新增 `futureox_cpp_simd_color_matrix_3x4_f32x4`：NEON（4 像素展开）、x86_64 AVX-512/AVX2（运行时特性派发）、SSE2 与 portable scalar 回退。
   - 与 `color_controls::apply_matrix` 保持完全相同的运算顺序：`((m0*r + m1*g) + m2*b) + m3*a`，不进行 FMA 收缩；alpha 逐位保持；`alpha == 0`（含 `-0.0`）保持原像素全部位不变；NaN alpha 仍按标量分支计算并保留原 alpha 位。
   - `design-color/src/color_controls.rs` 的无格式转换路径改用 SIMD 包装 `color_matrix_pixels_3x4`；WASM 与跨空间转换路径保持原标量/格式转换语义。
2. **Swift / Kotlin / JNI：补齐 smart-guide snap 宿主入口**
   - Swift `FutureoxMobileEngine.snapGuides(...)` 包装 `futureox_mobile_snap_guides_f64`，校验 4 元矩形、兄弟矩形数量上限 65536 与 4 倍数，返回 30 个 f64 字。
   - Kotlin `FutureoxMobileEngine.snapGuides(...)` 使用可复用 direct buffer；JNI 桥新增 `nativeSnapGuides`，验证 direct buffer 容量与 `double` 对齐后调用 Rust C ABI，拒绝负数量或越界。
   - `scripts/verify-mobile-bindings.mjs` 检查 Kotlin `external fun native*` 与 C++ JNI 导出符号一一对应、Swift/Kotlin 暴露 snap 入口，并在可用时运行 host C++、macOS `swiftc -typecheck` 与 Zig Android 三 ABI 的 JNI/C11 ABI 目标编译。
3. **Go 与 CI**
   - `core-quality.yml` 新增 `go-tools` job：在 race detector 下运行 `tools/fastscan` 与 `tools/rendercheck` 的 `go vet` / `go test -race`。
   - `repo-contracts.yml` 运行移动端绑定验证脚本，并把生成的 GLSL 同源检查接入 Linux 契约 job。
4. **WGSL / GLSL 同源与显示采样**
   - `generate-rational-glsl.py` 在代码区（保留注释）把 GLSL ES 保留标识符 `sample` 重命名为 `texel`；重新生成 `vector.glsl`，修复 generator 与手改漂移（函数顺序、`highp sampler2D`、`packed` 局部名等）；Python 单测新增保留标识符断言。
   - `resident-presenter.ts` 的显示采样显式使用 `textureSampleLevel(..., 0.)`，包括 2D array 四相位路径；补源码断言。
   - `cross_backend_shaders.rs` 将 `byte-box-scan.wgsl` 纳入 naga 校验与 MSL/HLSL/SPIR-V 生成门槛。
5. **C# 与语言边界**
   - 按分析结论不引入 C#/.NET 运行时或 sidecar；在 `docs/LANGUAGE_BOUNDARIES.zh-CN.md` 记录 C# 非目标及 C/C++、Go、Swift、Kotlin、Zig、WGSL/GLSL/CUDA 边界，并从 `docs/README.md` 链接。

## 已运行验证

环境：macOS arm64，Node 24.12.0，Go 1.26.3，Swift 6.2.3 (swiftlang-6.2.3.3.21)，Zig 0.16.0，Chrome headless（ANGLE SwiftShader WebGL2）。

| 命令/范围 | 结果 |
| --- | --- |
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib color_matrix` | 3 passed（3×3 既有测试、3×4 长度/尾部/偏移、合并场景） |
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-color --lib color_controls` | 4 passed |
| 临时 C++17 harness 对照 NEON 与标量逐位一致 | 通过 |
| Rosetta x86_64 SSE2 harness 对照标量逐位一致 | 通过（未覆盖 AVX2/AVX-512 运行） |
| `python3 design-studio/scripts/generate-rational-glsl.py --check`（另两个生成器同 `--check`） | 全部通过 |
| `python3 -m unittest design-studio/scripts/test_generate_rational_glsl.py` | 6 passed |
| Chrome headless ANGLE SwiftShader WebGL2 编译重新生成的 `vector.glsl` 非托管/托管版本与 `area.glsl` | 3/3 编译成功 |
| `vitest run gradient-shader-fastpath exact-hoist-shaders gradient-window sampling-shared-weights` | 4 files / 10 tests passed |
| `bun run --cwd frontend/design-client test:render-contracts` | 125 passed |
| `bun run --cwd frontend/design-client test:node-entries` | 261 passed |
| `node scripts/verify-mobile-bindings.mjs --require-zig --json` | 8 checks passed：host C++ JNI、Swift typecheck、Zig 三 Android ABI × JNI/C11 ABI |
| Zig 手动编译 `pixel_simd.cpp` 到 `x86_64-linux-gnu` / `aarch64-linux-gnu` / `x86_64-windows-gnu` / `aarch64-macos` | 4/4 `-Werror` 通过 |
| `node --test scripts/verify-mobile-bindings.test.mjs` | 5 passed |
| `(cd tools/fastscan && go vet ./... && go test -race ./...)` | passed |
| `(cd tools/rendercheck && go vet ./... && go test -race ./...)` | passed |
| `node scripts/check-repo-contracts.mjs` / `node scripts/check-ratchets.mjs` | 0 violations / 15 held |
| 独立 `naga 30.0.1` 程序校验 `byte-box-scan.wgsl`：WGSL parse/validate + MSL 2.1/HLSL SM5.1/SPIR-V 1.3 | 通过（使用已编译 libnaga；未完成整个 `suite_gpu_shaders` cargo 构建，CI 执行该测试） |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/invoked.test.mjs scripts/test-entrypoints.test.mjs scripts/verify-mobile-bindings.test.mjs scripts/run-regression-suite.test.mjs scripts/run-desktop-review.test.mjs scripts/run-platform-matrix.test.mjs scripts/capture-perf-metrics.test.mjs` | 83 passed |

## 未运行/未验证范围

- 未编译 Kotlin（本机无 `kotlinc`/Gradle/Android SDK）；Kotlin 仅静态符号契约检查，JNI C++ 做了 host 与 Zig Android ABI 目标编译，没有 Android 链接或真机/JVM 运行。
- Swift 仅 macOS `swiftc -typecheck -warnings-as-errors`；没有 iOS SDK 目标链接、Xcode 工程构建或真机运行。
- Zig 只编译对象，不证明 Android NDK JNI 链接、签名或运行时，也不替代正式 Android/Apple 工具链。
- 新 3×4 SIMD 内核在 host arm64 上运行 NEON 测试；x86_64 SSE2 路径在 Rosetta 临时 harness 中运行对拍；AVX2/AVX-512 路径仅由 Zig/host 编译检查覆盖，未在真实 x86_64 CPU 上运行。
- `byte-box-scan.wgsl` 的 naga 校验由独立程序和 CI 的 `suite_gpu_shaders` 覆盖；本地 cargo 完整 `suite_gpu_shaders` 构建因宿主机并发重编译未完成。Naga 生成 MSL/HLSL/SPIR-V 文本不等于真实 Metal/D3D12/Vulkan 驱动执行或 GPU 像素验收。
- 未运行 Electron 实窗、真实 Electron WebGPU、硬件 GPU 或 Windows/Linux 安装包验收。
