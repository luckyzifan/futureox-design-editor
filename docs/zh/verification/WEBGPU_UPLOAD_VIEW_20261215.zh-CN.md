# WebGPU 上传视图复用 · 2026-12-15

## 范围

本次改动对应[跨平台渲染审查](../../doc/futureox-cross-platform-rendering-audit.zh-CN.md) §4.2 与[下一步计划](../../doc/futureox-next-steps.zh-CN.md) §4.2 的 Electron 上传项：非托管 WebGPU 驱动在 `uploadRgba8` / `uploadAtlasRgba8` 中把调用方的 `Uint8Array` 再传给 `new Uint8Array(bytes)`，每次上传复制一份整图字节。文档要求先确认 `writeTexture` 可接受原视图，并只对非共享、内容稳定的缓冲跳过复制。

## 改动

- 新增模块函数 `synchronousUploadView(bytes)`（`frontend/design-client/src/kernel/gpu/webgpu.ts`）：
  - **普通 `ArrayBuffer` 视图**：直接把调用方视图交给 `queue.writeTexture`。该调用同步把源字节复制进队列暂存，返回后调用方再修改同一缓冲不会影响本次上传。
  - **`SharedArrayBuffer` 视图**：仍先 `new Uint8Array(bytes)` 生成私有快照，避免另一线程在同步复制期间改写同一内存造成撕裂。
- `uploadRgba8`（非托管分支）与 `uploadAtlasRgba8`（非托管分支）改用该视图；托管（managed）分支不变，仍走 `unorm8ToFloat32` 浮点转换。

## 精度与生命周期

- 上传字节与改动前逐字节相同；纹理格式、`bytesPerRow`、尺寸校验、`box` / 前缀证明以及 `flushUnsubmittedTextureWrite`、`invalidateTextureCertificates` 的失效顺序均未改变。
- 非零 `byteOffset` 子视图按原偏移与长度上传；`writeTexture` 读取视图的缓冲区、偏移和长度。
- 共享缓冲仍保留快照，因此本改动不扩大共享内存的竞态面。

## 验证

在 macOS arm64、Node 24.12.0、Bun 1.4 上运行：

```sh
bun run --cwd frontend/design-client vitest run --maxWorkers=2 \
  src/kernel/gpu/webgpu-upload-view.test.ts \
  src/kernel/gpu/prefix-bound-upload.test.ts \
  src/kernel/gpu/opaque-filter.test.ts \
  src/kernel/gpu/image-resolve-step.test.ts \
  src/kernel/gpu/image-upload-validation.test.ts \
  src/kernel/gpu/certified-prefix-upload.test.ts
bun run --cwd frontend/design-client typecheck
node scripts/check-repo-contracts.mjs
```

结果：Vitest **6 文件 63 项通过**（含新增 4 项）；`tsc --noEmit` 通过；仓库契约 **0 违规**。

新增测试 `src/kernel/gpu/webgpu-upload-view.test.ts` 断言：

1. 普通 `ArrayBuffer` 视图以**同一实例**传给 `writeTexture`（改动前会复制）。
2. 非零 `byteOffset` 子视图保持缓冲、偏移与长度，上传字节与视图一致。
3. `SharedArrayBuffer` 视图生成**不同缓冲区**的同字节快照。
4. atlas 上传同样对普通缓冲跳过复制、对共享缓冲保留快照。

## 未覆盖

- 未在真实 GPU/Electron 窗口测量帧时或上传耗时；本次只证明避免了 JS 侧整图复制且上传字节一致。
- 非托管分支在日常交互中的命中占比仍未测量；托管分支不受影响。
- 未运行 Windows / Linux 实机或真实 GPU 读回验收。
