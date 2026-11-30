# WGSL 着色器模块物理隔离与未接线原型清理，2026-11-30

基线 `94640a757`（执行期间无冲突变基至最新 `origin/main` `fa3eec5ad`），隔离分支 `refactor/shader-module-isolation-and-cleanup`。本记录只声明本次实际执行的静态 Naga IR 校验、Apple Metal 原生硬件测试、TypeScript/Node 契约测试与 Electron + Apple Metal WebGPU 真实文件回归；未采集 Metal GPU shader occupancy 硬件计数器或同机官方 Figma 桌面端帧率对照。

## 环境与产物指纹

- 系统与硬件：macOS 26.3 (`darwin-arm64`)，Apple M2 Pro，16 GiB 内存，Apple Metal，DPR `2`，Electron `44.7.0`（窗口内容尺寸 `1280×820`，`--desktop-isolated-profile`）。
- 工具链：`rustc 1.99.1`，`cargo 1.99.1`，`wasm-bindgen 0.2.130`，`node v24.12.0`，`bun 1.4.0`。
- 隔离桌面端构建（`node frontend/design-desktop/scripts/build.mjs --fast`，profile `desktop-dev`，基于 `fa3eec5ad` + 本分支工作树）：
  - `build-manifest.json`：`47dffe74f770f0c969f4c2954394bdaad9147fc83ca114786f564f0b0596d618`
  - `renderer/kernel/design_kernel_bg.wasm`：`231557c3a0c4275a7e25945f2b1b77ad154064eb575f1f9e1388e2152441db6e`
  - `renderer/assets/render-worker-*.js`：`4dc9cee71a9857427135a94ae137ebbebc62d367712c238c6ed9a691d4389d85`
  - `bin/design-prepare`：`aedb4eb7e8c4f7bec3e6ab925459c92e1246445c52487e7507a9c03202d0e707`
  - `sidecar/futureox-design-desktop-backend`：`74b7f9d5bffe481e01972a2046e1246a506c5c430116195d1dc86cab5152a71a`

## 结构性隔离与清理范围

1. **采样区间判定与连续解析覆盖拆分**：
   - 新增 `design-studio/crates/design-kernel/shaders/sample-coverage.wgsl`，承载离散采样区间分类（`cvBits`、`sampleBits`、`compare64`、`sampleInside`、`sampleOffset`、`firstSpan`、`spanWord`、`inPackedSpan`、`compactSample`、`sampleCoverage`），零 `var<private>` 数组，不依赖 `coverage64.wgsl`（`var<private> cvWords: array<u32, 35>`）或 `addRN`/`mulRN`。
   - `design-studio/crates/design-kernel/shaders/area.wgsl` 仅保留连续解析覆盖（`cvAxis`、`areaCoverage`）。
   - `frontend/design-client/src/kernel/gpu/sample-only-area-shader.ts` 直接导入 `sample-coverage.wgsl?raw`，移除对 `area.wgsl` 的文本下标切片耦合。
2. **原生与 WebGPU 合成器模块物理隔离**：
   - 新增 `design-studio/crates/design-kernel/shaders/solid-batch.wgsl`（删除旧胶水文件 `native-sampled-solid.wgsl`），将 `@group(1) @binding(0) var<storage,read> solidData`、`solidQuad`、`solidFragment`、`solidPlanesFragment` 从 `vector.wgsl` 移出。
   - `design-studio/crates/design-kernel/src/gpu.rs` 中 `VECTOR_SHADER` 与 `BYTE_VECTOR_SHADER` 不再拼接 `rational-filter.wgsl`、`coverage64.wgsl`、`area.wgsl`；新增 `SOLID_BATCH_SHADER` 与 `exact_filter_shader()`（承载浮点 `mode == 22.` 精确有理滤波）。
   - `design-studio/crates/design-gpu/src/device.rs` 在 `NativeGpu::new` 阶段校验 `exact_filter_shader()` 模块，并在 `self.floating && u[16] == 22.` 时通过 `OnceCell<wgpu::RenderPipeline>` 按需编译绑定。
   - 新增 `frontend/design-client/src/kernel/gpu/compositor-solid-shaders.ts`（`sampledSolidBatchWgsl` 与 `analyticSolidBatchWgsl`），将 `coverage64Shader`、`areaCoverageShader` 与 `@group(1)` 实心批处理入口从 `webgpu.ts` 的常规 `compositorCode` 中移出，在 `register('solid', ...)` 内按需编译独立 `GPUShaderModule`。
3. **清理未接线且无法通过编译的原型文件**：
   - 删除 5 个零生产引用原型文件：`renderer-optimizations.ts`、`glass-sdf-shader.ts`、`glass-effect-gpu.ts`、`stroke-compute.ts`、`adaptive-budget.ts`。
   - 完整保留 `stroke-compute.test.ts`（3 个 `test.todo`）与 `parallel-rendering.test.ts`（4 个 `test.todo`）共 7 个在册待办项及其被测模块。
   - 修复 `managed-background.test.ts` 对 `vector.wgsl` 中 `composedFragment` 包装拆分的源码漂移断言。

所有作者态色彩、HDR、浮点混合与导出数学保持未改，未修改 `desktopFullMath` 默认策略。

## 执行命令与结果

### 1. Rust 内核、Naga IR 静态校验与 Apple Metal 硬件测试

```bash
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib gpu
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests --test vector_shader_parse --test area --test arithmetic --test coverage64 --test gpu_ledger --test instanced_area_fills --test rational_filter --test sampling --test slide_blur_shader --test texture_clip -- --test-threads=1
FUTUREOX_TEST_117_SKETCH="/Users/Apple/Downloads/117.sketch" cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests --test native sketch_117_partitioned_cache_repaints_after_bitmap_edit -- --ignored --exact --nocapture
```

- `futureox-design-kernel --lib gpu`：**114 通过，0 失败，1 忽略**。
- `vector_shader_parse`（Naga WGSL 校验）：**5 通过，0 失败**。断言证明 `VECTOR_SHADER`、`BYTE_VECTOR_SHADER`、`SOLID_BATCH_SHADER` 的 `module.global_variables` 中 `AddressSpace::Private` 数量均为 `0`；仅 `area_shader()`（含 `cvWords`）与 `exact_filter_shader()`（含 `words`/`divisor`）持有各自的私有大数草稿数组。
- Apple Metal 硬件套件 `area`、`arithmetic`、`coverage64`、`gpu_ledger`、`instanced_area_fills`、`rational_filter`、`sampling`、`slide_blur_shader`、`texture_clip`：**全部通过（0 失败）**。
- `sketch_117_partitioned_cache_repaints_after_bitmap_edit`（Apple Metal 硬件 GPU，真实 `117.sketch`）：**1 通过，0 失败（25.52 s）**。
- `tests/native.rs` 全集说明：25 通过，1 忽略，4 项既有基线失败（`managed_float_preserves_hdr_gamut_alpha_and_filter_energy` `differentFloatWords=5596, max_absolute_error=0.0027241707`、`native_parametric_arcs_and_corners_match_cpu_exactly` `left: (16, 131)`、`native_stroke_markers_match_cpu_exactly` `left: (16, 182)`、`shared_precision_corpus_is_byte_exact` 13 个模糊用例）。已在干净 `origin/main` 分离工作树逐项复跑核实，错误数值完全一致，非本分支引入。

### 2. 前端类型检查、Vitest 与 Node 渲染契约测试

```bash
cd frontend/design-client
bun run typecheck
./node_modules/.bin/vitest run --maxWorkers=2 src/kernel/gpu/shader-module-isolation.test.ts src/kernel/gpu/sample-only-area-programs.test.ts src/kernel/gpu/managed-background.test.ts src/kernel/gpu/analytic-solid-batch.test.ts src/kernel/gpu/opaque-solid-batch.test.ts src/kernel/gpu/solid-batch-capacity.test.ts src/kernel/gpu/exact-filter-pass.test.ts src/kernel/gpu/stroke-compute.test.ts src/kernel/gpu/parallel-rendering.test.ts
bun run test:render-contracts
bun run test:renderer-contracts
bun run test:node-entries
```

- `bun run typecheck`（`tsc --noEmit`）：**通过（0 错误）**。
- 新增 `shader-module-isolation.test.ts` 及核心着色器/批处理 Vitest 套件：**9 文件全部通过（含 7 个保留 `test.todo`）**。全量 `src/kernel/gpu` 195 个测试文件中 **189 文件通过（2081 项通过 + 7 `todo`）**；其余 6 个文件（`texture-prefix-scan`、`backdrop-capture-admission`、`clip-mask-admission`、`multi-surface-admission`、`pending-pool-admission`、`resident-image-retirement`）在未修改 `main` 上以完全相同的断言失败（7 项失败），与着色器隔离无关。
- `test:render-contracts`：**65 通过，0 失败**。
- `test:renderer-contracts`：**55 通过，0 失败**。
- `test:node-entries`：**129 通过，0 失败**。
- 仓库入口与许可证检查：`node --test scripts/test-entrypoints.test.mjs frontend/design-desktop/test/test-runner.test.mjs` **24 通过，0 失败（残留临时目录 0 字节）**；`node scripts/check-license-coverage.mjs` 与 `node --test scripts/opensource-prep.test.mjs` **6 通过，0 失败**。`frontend/design-desktop` 单测 **598 通过，4 跳过，1 失败**（`automation-bridge-socket.test.mjs` 本地回环 HTTP 套接字用例，与渲染器无关）。

### 3. `~/Downloads` 真实设计文件 Electron + Apple Metal WebGPU 回归

使用 `node scripts/run-test.mjs` 串行启动隔离 profile 的真实 Electron 宿主连接本工作树 `frontend/design-desktop/dist`，校验原生密度 WebGPU 瓦片就绪（`tile.detailReady === "true"` 且 `tile.renderer === "webgpu"`）、`pageErrors === []` 及原始输入文件 SHA-256 前后逐字节一致：

| 真实夹具（`/Users/Apple/Downloads/`） | 大小 / 规模 | 输入文件 SHA-256（测试前后一致） | 执行脚本与覆盖路径 | 结果 |
| --- | --- | --- | --- | --- |
| `117.sketch` | 4.8 MiB，752 节点，1 页 | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` | `check-real-canvas-regression.mjs --layer=117`：打开 → 3200% 缩放 → 100% 返回 → 滚轮缩放与空格平移 → 拖动 → 旋转/回旋 → 缩放尺寸 → 属性 X 编辑 → 撤销/重做 → Escape 取消拖动 → SQLite 自动保存重开 | **PASSED**（15 步全绿，`pageErrors: []`） |
| `117.sketch` | 同上 | 同上 | `check-high-zoom-sketch.mjs --zoom-replay`：初始 → 800% → 3200% ↔ 100%/200%/300%/400%/500% 共 12 步 | **PASSED**（每步均为 `["WebGPU · 清晰"]`） |
| `Figma-817-native-original.fig` | 381 KiB，9,403 节点，4 页（图层 `21_404_Error`） | `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783` | `check-real-canvas-regression.mjs`：完整 16 步交互回归（含 `zoom-3200` 265 ms、几何编辑、撤销/重做、SQLite 自动保存重开与跨页 `page-roundtrip` 像素哈希精确复原 `22b1c795...`） | **PASSED**（16 步全绿，`pageErrors: []`） |
| `Futureox QA V3000 Clean.fig` | 51 KiB，3,051 节点，2 页 | `153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2` | `check-real-canvas-regression.mjs --open-only`：导入与原生密度 2× WebGPU 首屏渲染（805 ms） | **PASSED**（`pageErrors: []`） |
| `拓扑素材.sketch` | 113 MiB，124,399 索引对象（展开 831.8 MiB） | `b70f04948a8729d99224d94cd5328ad67673aa20d7c17d11bba3986c151c6c12` | `check-real-canvas-regression.mjs --material="深色" --open-only`：大文档源索引打开 + `深色` 画板（274 节点）WebGPU 渲染（2207 ms） | **PASSED**（`pageErrors: []`） |

## 明确未运行边界（`NOT_RUN`）

- Linux / Windows 原生 Vulkan / D3D12 硬件后端：`NOT_RUN`。
- Metal GPU Xcode Frame Capture / shader register occupancy 硬件计数器实测对比：`NOT_RUN`（本次仅以 Naga IR 静态证明私有大数数组 `cvWords[35]` / `words[44]` / `divisor[44]` 已从常规合成器与采样实心批处理模块物理移除，并通过真实 Metal / WebGPU 渲染与交互回归验证功能一致）。
- 同机官方 Figma 桌面端 ScreenCaptureKit 帧率与端到端延迟对照：`NOT_RUN`。
