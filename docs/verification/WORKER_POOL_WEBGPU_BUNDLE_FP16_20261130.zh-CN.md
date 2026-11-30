# 持久 Rust 线程池 + WebGPU `GPURenderBundle` 缓存 + 交互层 `rgba16float` 带宽减半验证记录（2026-11-30）

关联 Issue：[#1488](https://github.com/luckyzifan/futureox-design-editor/issues/1488)

## 1. 交付范围与架构约束

1. **零外部依赖、100% 安全 Rust 持久工作线程池（`worker_pool.rs`）**
   - 在 `design-studio/crates/design-kernel/src/worker_pool.rs` 新增有界持久线程池（遵守 `#![forbid(unsafe_code)]`，零新增第三方 crate、零 `Cargo.lock` 变动），最多驻留 7 个休眠辅助线程加上调用线程共 8 路并发。
   - 支持嵌套饱和防死锁（池忙时退化为调用线程直接执行）、RAII panic 计数恢复（`ActiveHelperGuard`）与原子取消信号短路（`SharedCancelGuard`）。
   - 接入 `gpu.rs`（`compile_crop` 并行阈值由 `48` 降至 `16`，`parallel_root_map` `PARALLEL_ROOTS` 阈值由 `2048` 降至 `256`，利用 `SharedDocument` / `Arc<HashMap<String, Prepared>>` O(1) 零拷贝共享）以及 `read_cache.rs` 多帧并行缓存查询。

2. **WebGPU `GPURenderBundle` 渲染束录制复用（`render-bundle-cache.ts` + `webgpu.ts`）**
   - 在 `frontend/design-client/src/kernel/gpu/render-bundle-cache.ts` 实现带容量上限（`maxEntries = 256`）的 LRU `GPURenderBundle` 缓存，覆盖全屏单通道合成 pass 与 4 通道合并滤波 pass（`pass.executeBundles([bundle])`）。
   - 建立 `GPUTexture -> Set<key>` 反向索引：纹理 `destroy()`、曲线缓冲扩容、设备丢失或驱动 `dispose()` 时即时精确失效对应渲染束，杜绝 Dawn `Destroyed texture used in a submit` 校验错误；测试桩无 `createRenderBundleEncoder` 时透明回退直绘。

3. **交互态 `displayMath` 中间层 `rgba16float` 带宽与显存减半**
   - `selectManagedLayerFormat(managed, hdr, displayMath, halfFloatEnabled)` 仅在 `managed && displayMath && !hdr && halfFloatEnabled` 交互渲染态启用 `'rgba16float'`（`8` B/px，较 `'rgba32float'` 的 `16` B/px 降低 **50%** 读写带宽与临时图层显存）。
   - **严格保真门禁（G2）**：所有精确导出路径（`!displayMath` / `desktopFullMath`）、`hdr` 画布以及源线性浮点贴图上传均完整保留 `'rgba32float'`（`16` B/px）全精度，未受色彩管理的路径保持 `'rgba8unorm'`（`4` B/px）。
   - 同步适配 `variable-filter.ts`（`texture_storage_2d<rgba16float, write>`）、`copyColorRegion`、`finish(readback)`（`formatBytesPerPixel` + IEEE-754 `decodeFloat16ToFloat32` 含零/次正规数/无穷/NaN 完整解码）与 `stats()` 诊断指标。

## 2. 本地实测与硬件验证证据

### 2.1 Rust 持久线程池调度基准与内核单测

- `cargo test --locked -p futureox-design-kernel --test worker_pool -- --nocapture --test-threads=1`（Debug）：
  - `worker_pool = 7779 us (38.9 us/batch)` vs `std::thread::scope = 18821 us (94.1 us/batch)` → **`2.42x` 提速**（3/3 通过）。
- `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test worker_pool -- --nocapture --test-threads=1`（优化态 `desktop-dev`）：
  - `worker_pool = 3506 us (17.5 us/batch)` vs `std::thread::scope = 42749 us (213.7 us/batch)` → **`12.19x` 提速**（3/3 通过）。
- 内核与全工作空间契约检查：
  - `read_cache::tests::shared_hits_preserve_values_and_bounded_eviction`：1/1 通过。
  - `gpu_interaction`（7/7）、`gpu_painter_support_regions`（15/15）：全部通过。
  - `cargo check --locked --workspace --tests`：零错误通过。

### 2.2 WASM、TypeScript 与 WebGPU 单元/契约测试

- `bun run build:kernel` + `bun run typecheck`（`tsc --noEmit`）：零错误通过。
- Vitest GPU 套件（`--maxWorkers=2`）：
  - `render-bundle-cache.test.ts`、`renderer.test.ts`、`runtime-configuration.test.ts`、`bounded-shadow-kernel.test.ts`、`bounded-display-filter.test.ts`、`display-tent-radius.test.ts`、`dense-source-bytes.test.ts`：**7/7 文件、129/129 用例全部通过**。
- Node 渲染与模型契约套件：
  - `bun run test:renderer-contracts`、`bun run test:render-contracts`、`bun run test:node-entries`（129/129）：全部零失败通过。

### 2.3 真实 Electron + Apple Metal WebGPU `~/Downloads` 回归

基于 `node frontend/design-desktop/scripts/build.mjs --fast` 构建产物，串行执行 `check-real-canvas-regression.mjs`：

| 真实设计稿样本 | 节点 / 页数 | 状态 | `pageErrors` | 关键实测耗时与检查项 |
| --- | --- | --- | --- | --- |
| `/Users/Apple/Downloads/117.sketch` | `752` 节点 / `1` 页 | `passed` | `0` | `open` 12749 ms、`zoom-3200` 2881 ms、`move` 534 ms、`rotate` 842 ms、`resize` 540 ms、`undo`/`redo` + `sqlite-autosave-reopen` 全部通过（20 步） |
| `/Users/Apple/Downloads/Figma-817-native-original.fig` | `9403` 节点 / `4` 页 | `passed` | `0` | `open` 12184 ms、`zoom-3200` 399 ms、`move` 132 ms、`rotate` 269 ms、`property-edit` 262 ms、`undo` 260 ms、`redo` 260 ms、`page-roundtrip` 全部通过（21 步） |
| `/Users/Apple/Downloads/Futureox QA V3000 Clean.fig` | `3051` 节点 / `2` 页 | `passed` | `0` | `--open-only` 打开与首帧渲染 **1141 ms** 通过 |

### 2.4 `~/Downloads` 原始样本只读完整性校验（SHA-256）

- `117.sketch`: `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`（未改动）
- `Figma-817-native-original.fig`: `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783`（未改动）
- `Futureox QA V3000 Clean.fig`: `153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2`（未改动）
- `拓扑素材.sketch`: `b70f04948a8729d99224d94cd5328ad67673aa20d7c17d11bba3986c151c6c12`（未改动）

## 3. 已知主干基线说明（G6 / G10）

- 本分支未触碰 `rust-toolchain.toml`、`Cargo.lock`、`docs/verification/README.md` 及其他并行在途 PR 修改区域；`origin/main` 既有的 6 项 `src/kernel/gpu` 准入单测与 4 项 `design-gpu/tests/native.rs` 基线差异保持原状，本变更零新增回归。
