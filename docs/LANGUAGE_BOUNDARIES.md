# Language and Shader Boundaries

[Chinese (docs/zh)](zh/LANGUAGE_BOUNDARIES.md)

This document defines the boundaries in Futureox Design across TypeScript/Electron, Rust, C/C++, Go, C#, Swift, Kotlin, Zig, and shader languages. Core principles: **pure-local desktop client, exact rendering and export first, host-owned policy never derived from documents, fail-closed atomic commits, and content-free bounded diagnostics**. Additional languages are used only where they deliver measurable value without duplicating document semantics.

## Runtime & Platform Boundaries

| Language / Tool | Location | Rules of Use |
| --- | --- | --- |
| TypeScript / Electron | Desktop UI, plugin host, canvas and GPU scheduling | Shared client core has zero Node/Electron dependencies; never introduce cloud or collaboration backends. |
| Rust | Editing kernel, documents/formats, WASM, native sidecars, GPU/wgpu compositor | Single semantic implementation; native and WASM share the exact reference path. |
| C / C++17 / AArch64 assembly | Platform APIs and SIMD leaf kernels in `design-native-accel/csrc` | Restricted to platform SDK bridges, exact intrinsics, and audited narrow C ABIs; every kernel pairs with a Rust/WASM scalar oracle and bit-level tests, keeping `-ffp-contract=off` / `/fp:precise`. |
| Go | `tools/fastscan`, `tools/rendercheck` | Local build and development utilities only. CI runs `go vet` and `go test -race`; never enters desktop product runtime or document semantics. |
| C# | Not used | Do not introduce a .NET runtime or sidecar; Windows native integration stays on C/C++ (DirectWrite/DXGI) or C++/WinRT/Rust `windows` boundaries. Reconsider only if a standalone external Windows tool requires it. |
| Swift | `design-mobile-ffi/bindings/apple/FutureoxMobileEngine.swift` and Apple test/oracle helpers | Thin Apple host wrapper only (C ABI, touch, IOSurface, smart-guide snapping, etc.). Checked with `swiftc -typecheck -warnings-as-errors` against the C header; core semantics remain in Rust. |
| Kotlin / C++ JNI | `design-mobile-ffi/bindings/android` | Thin Android host wrapper and zero-copy direct-buffer JNI adapter. Every Kotlin `external fun` is checked 1:1 against exported JNI symbols; expand API only alongside Gradle/sample host and real-device acceptance. |
| Zig | `scripts/verify-native-accel-cross.mjs`, `scripts/verify-mobile-bindings.mjs` | Used strictly as a hermetic `zig cc`/`zig c++` cross-compilation verifier (6 desktop targets + Android JNI/ABI targets); no Zig runtime product code and not a substitute for official platform link/sign toolchains. |
| WGSL / GLSL / CUDA | `design-gpu-packet/shaders` and `frontend/design-client/src/kernel/gpu` | WGSL is the single editable shader source; GLSL ES 3.00 is generated only by constrained generators for WebGL2 fallback; MSL/HLSL/SPIR-V are validated/generated via `naga`; CUDA remains an opt-in preview experiment only. Never hand-write a second MSL/HLSL production shader and never execute arbitrary user Shader Fills. |

## Shader Constraints

- `design-studio/scripts/generate-rational-glsl.py` and its two sibling generators must pass `--check`, and generated GLSL must not use GLSL ES reserved identifiers (such as a local named `sample`).
- `design-gpu/tests/suite_gpu_shaders` validates shared WGSL via `naga` and compiles Metal MSL, DX12 HLSL, and Vulkan SPIR-V; standalone frontend WGSL modules are held to the same compilation gate.
- Display-path sampling uses explicit `textureSampleLevel(..., 0.)` to avoid implicit derivative dependencies.
- Exact export, PNG/PDF/SVG/HDR, and software-reference paths never yield to display optimizations; any GPU expansion requires a CPU/WASM bit- or pixel-exact oracle and real-GPU acceptance.

## Verification Entry Points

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

Object compilation, Swift type-checking, or host unit tests do not substitute for real Android/iOS linking, physical device execution, Electron GPU runs, or cross-platform installer acceptance; report each scope separately in PRs and verification records.
