# 客户端整图/整瓦片 RGBA 字节复制消除 · 2026-12-19

## 范围与基线

- 分支 `perf/no-copy-client-buffers-20261219`，基线 `origin/main` `70a0646cb`，实现提交 `b2aae2d15`（本文档单独提交）。改动只在隔离 worktree 内，未 push、未开 PR、未改主工作区。
- 平台：macOS 26.3（25D125）、arm64、Apple M2 Pro；Node v24.12.0、Bun 1.4.0、Vitest 5.0.1。
- 只涉及 TS/Web 客户端的两条整图/整瓦片 RGBA 字节复制：A) straight sRGB 上传的行填充复制；B) CPU 瓦片及 `KernelClient.importPresentation` 回退路径的 `Uint8ClampedArray` 整块复制。

### WebGPU `writeTexture` 行跨度规范

对照 W3C WebGPU 2026-11-16 Candidate Recommendation Draft（<https://www.w3.org/TR/webgpu/#dom-gpuqueue-writetexture>）的 `GPUQueue.writeTexture()` 步骤：

> unlike `GPUCommandEncoder.copyBufferToTexture()`, there is no alignment requirement on either `dataLayout.bytesPerRow` or `dataLayout.offset`.

该节引用的 "validating linear texture data" 只要求 `bytesPerRow >= bytesInLastRow`，并且 `offset + requiredBytesInCopy <= dataLength`。对 `rgba8uint`（1×1 texel block、4 字节/block），`bytesPerRow = width * 4` 且数据长度 `width * height * 4` 正好满足这些规则。256 字节行对齐只属于 `copyBufferToTexture` / `copyTextureToBuffer` 使用的 `GPUTexelCopyBufferInfo`，不适用于这里。

## 数据流

### A. straight sRGB 整图上传

改动前：

1. `WebGpuDriver.uploadStraightSrgb8(bytes, width, height)` 调用 `straightImageUploadRows()`。
2. 对宽度不是 256 倍数的图片，计算 `bytesPerRow = ceil(width * 4 / 256) * 256`，分配 `new Uint8Array(bytesPerRow * height)`，逐行 `set()` 复制 RGBA8 字节并留下行尾 padding。
3. `queue.writeTexture(...)` 接收这份临时 padded 数组。

改动后：

1. `straightImageUploadRows(bytes, width, height)` 保留宽度、高度、`bytes.length === width * height * 4` 校验，直接返回 `{ bytes, bytesPerRow: width * 4 }`，不再分配 padded staging，也不修改或重排调用方字节。
2. `uploadStraightSrgb8` 在写纹理的边界调用既有 `synchronousUploadView(image.bytes)`：普通 `ArrayBuffer` 原样传入同一个视图；`SharedArrayBuffer` 仍以 `new Uint8Array(bytes)` 生成私有快照，避免同步复制期间被其他线程改写。
3. `queue.writeTexture({ bytesPerRow: width * 4 }, [width, height])` 使用紧凑行跨度；sRGB 表写入、纹理创建顺序、宽度 >= 256 及长度校验保持原样。

`frontend/design-client/scripts/check-source-image-layer-bytes.ts` 与 `check-hosted-byte-image.ts` 已更新：两处都断言 `straightImageUploadRows` 返回调用方同一个 `pixels` 视图且 `bytesPerRow === width * 4`，浏览器侧继续从传入的 `bytesPerRow` 写入 SwiftShader。

### B. CPU 瓦片与 `importPresentation` 的 ImageData

改动前，两处都用 `new Uint8ClampedArray(bytes)` 先复制整块 RGBA，再 new `ImageData`：

- `render-worker.ts` 的 CPU 瓦片路径：`sampleCpuTile()` 返回 `bytes, width, height` → `new Uint8ClampedArray(bytes)` → `new ImageData(...)` → `createImageBitmap(...)`。
- `client.ts` 的 `importPresentation(tile)`：`tile.bitmap` 不存在时用同样的复制构造 `ImageData` 并 `createImageBitmap`。

改动后，新增共享 helper `frontend/design-client/src/kernel/rgba8-image-data.ts` 的 `rgba8ImageData(bytes, width, height)`，两处都调用它：

- 先校验宽度、高度是正安全整数，且 `bytes.byteLength === width * height * 4`。
- 普通 `ArrayBuffer`：构造 `new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)` 视图，保留原缓冲、`byteOffset` 和长度，不复制像素，不 detach 源缓冲（含 WASM 内存视图）。
- `SharedArrayBuffer`：保留 `new Uint8ClampedArray(bytes)` 的私有快照。
- 之后按原样 `new ImageData(data, width, height)`。

所有权与失败语义未改：CPU 瓦片路径原有的 `try { ... } catch { bitmap = undefined }` 仍覆盖 helper 的校验异常；失败时仍走 `bytes.slice()` 并 transfer 这份回退拷贝；取消时仍 `bitmap?.close()` 并抛 `PREVIEW_CANCELLED`。`importPresentation` 的 `ownedBitmap`、传输出错时的 `close()`、`tile.bitmap` 复用逻辑都保持原样。`bytes` 本身从未被 transfer；`createImageBitmap` 仍按浏览器语义生成位图（其内部解码/复制不在本次消除范围内）。

## 验证

以下均在实际 worktree（提交后的代码状态）运行。

```sh
bun run --cwd frontend/design-client vitest run --maxWorkers=2 \
  src/kernel/gpu/source-bitmap-grid.test.ts \
  src/kernel/gpu/webgpu-upload-view.test.ts \
  src/kernel/cpu-tile-frame.test.ts \
  src/kernel/cpu-tile-worker-pool.test.ts \
  src/kernel/native-source-cpu-tiles.test.tsx \
  src/kernel/rgba8-image-data.test.ts
```

结果：**6 文件 34 项通过**（`source-bitmap-grid` 12、`webgpu-upload-view` 5、`cpu-tile-frame` 5、`cpu-tile-worker-pool` 6、`native-source-cpu-tiles` 2、`rgba8-image-data` 4）。

补充相关测试：

```sh
bun run --cwd frontend/design-client vitest run --maxWorkers=2 \
  src/kernel/gpu/dense-source-bytes.test.ts \
  src/kernel/gpu/source-image-layer-bytes.test.ts \
  src/kernel/gpu/image-upload-validation.test.ts \
  src/kernel/gpu/linear-image-rows.test.ts
```

结果：**4 文件 39 项通过**（17 + 2 + 6 + 14）。

```sh
bun run --cwd frontend/design-client typecheck
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
```

结果：`tsc --noEmit` 通过；仓库契约 `PASSED`（0 violations）；ratchet `PASSED: 15 ratchets held or fell, file line budgets respected`（`render-worker.ts` 5541 行，低于基线 5542；`webgpu.ts` 5002 行，未增长）。

新增/更新的关键断言：

- `source-bitmap-grid.test.ts`：272×3 的不对齐宽度返回 `bytesPerRow = 1088`（不是 1280），`bytes` 与传入对象同一实例且 buffer 相同，`byteOffset`/`byteLength` 与紧凑长度一致，缓冲区没有行尾 padding；子视图保持 offset；长度或尺寸不符仍抛 `Invalid straight sRGB source`。
- `webgpu-upload-view.test.ts`：`uploadStraightSrgb8` 的 `writeTexture` 记录到 `{ bytesPerRow: 272 * 4 }` 和 `[272, 2]`，普通 ArrayBuffer 传同一视图，表上传不受影响，SharedArrayBuffer 仍是独立快照。
- `rgba8-image-data.test.ts`：普通缓冲 `data.buffer === bytes.buffer`、offset/length 一致且视图实时反映同一内存；SAB 得到新的 ArrayBuffer 快照；WASM `WebAssembly.Memory` 视图不被 detach；越界/长度不符在构造 `ImageData` 前拒绝。

两个真实 WebGPU 检查脚本（`scripts/check-source-image-layer-bytes.ts`、`scripts/check-hosted-byte-image.ts`）在本机运行到用例构造（含新的紧凑视图断言）后均输出 `{"status":"BLOCKED","reason":"DISPLAY is unset; ..."}` 并退出 2；因此**没有运行真正的 SwiftShader WebGPU 上传/像素对照**。

## 微基准（仅 JS helper，不是 Electron/GPU 帧时）

2026-12-19 在同一台 Apple M2 Pro / macOS 26.3 arm64 上，用临时未提交脚本导入当前源文件里的实际 helper。旧路径按改动前代码在基准里原地复现；`ImageData` 用只保存 `data/width/height` 引用的 fake 类隔离 typed-array 复制。每个项目先 warmup，再做 7 个 trial 的每调用平均耗时（`process.hrtime.bigint()`，取 trial 中位数）：straight 旧 60 次/trial，新 2000 次/trial；tile 旧 200 次/trial，新 2000 次/trial。输入：straight `1500×1000`（6,000,000 B，旧行跨度 6144 → 6,144,000 B），tile `512×512`（1,048,576 B）。

| 路径 | Node 24.12.0 旧 | Node 24.12.0 新 | Bun 1.4.0 旧 | Bun 1.4.0 新 |
| --- | ---: | ---: | ---: | ---: |
| `straightImageUploadRows` 1500×1000 | 1685.073 µs | 0.111 µs | 1925.436 µs | 0.047 µs |
| `rgba8ImageData` 512×512（对照旧复制+ImageData） | 158.014 µs | 0.341 µs | 138.360 µs | 0.110 µs |

重复运行中的旧路径有明显波动（例如 Node straight 中位数两次为 1656.714 / 1685.073 µs），以上是其中一次的代表值；新路径在所有运行中均为亚微秒量级。耗时只说明 helper 的 JS 校验+视图创建取代了整块字节复制，**不包含** `createImageBitmap` 解码、`queue.writeTexture` 的浏览器/GPU 复制或任何帧调度。

Node 分配量用独立进程、`--expose-gc`、保留输出数组后读取 `process.memoryUsage().arrayBuffers` 测得：straight 旧路径 20 次共增加 **122,880,000 B**（6,144,000 B/次），新路径 **0 B**；tile 旧路径 40 次共增加 **41,943,040 B**（1,048,576 B/次），新路径 **0 B**。新路径仍会分配 `Uint8ClampedArray` 视图和 `ImageData` 包装对象的小量元数据，未量化其 GC 成本；Bun 的 `arrayBuffers` 统计未用作分配结论。

## 未覆盖

- **未验证真实 Electron/WebGPU 上传**：没有在真实 Electron 窗口或硬件 GPU 上调用 `queue.writeTexture`，没有对 272 宽度的紧凑行跨度做真实 GPU 写回逐字节对照，也没有测真实上传耗时；两个 SwiftShader 检查脚本因 `DISPLAY` 未设置而 BLOCKED。
- **未验证真实 `createImageBitmap`/worker 端到端**：helper 单测使用 mock `ImageData`；没有在 Electron 的 worker 中验证 ImageBitmap 解码、取消/关闭时序或主线程 IPC 的所有权。
- **未做帧时验收**：上面的微基准是单线程 JS 合成测量，不是 Electron 帧时、GPU 队列时间或内存压力下的端到端结果；未跑 Electron 全量、Windows/Linux。
- **范围外**：`render-worker.ts` 另一条 GPU 结果字节回退路径（约 4208 行）仍存在 `new Uint8ClampedArray(result.buffer as ArrayBuffer)` 的整块复制，本次未改，不能把本结论外推到它或其它 surface 的 `ImageData` 构造。
