# 内核拆分与 Bun 原生工具链（2026-12-11）

本文记录 `perf/kernel-split-bun-1211` 分支的实际改动与验证范围。遵循仓库约定：渲染正确性优先、失败即关闭（fail-closed）、诊断不含文档内容、验证范围如实陈述。

## 1. Rust 工作区拆分

### 1.1 已落地的新 crate：`futureox-design-gpu-packet`

从 `futureox-design-kernel` 中物理拆出设备无关的 GPU 包原语，成为叶子 crate（仅依赖 `serde` + `zmij`）：

- `crates/design-gpu-packet/shaders/`：全部共享 WGSL 着色器目录（`sampling`/`vector`/`byte-sampling`/`coverage64`/`sample-coverage`/`area`/`solid-batch`/`rational-filter`/`certified-rational`/`slide-blur` 及 `sketch-gradient-noise.json`）。
- `crates/design-gpu-packet/src/shaders.rs`：着色器目录常量（`VECTOR_SHADER`、`BYTE_VECTOR_SHADER`、`SOLID_BATCH_SHADER`、`exact_filter_shader()`、`area_shader()`、`SKETCH_GRADIENT_NOISE`），由 `gpu.rs` 原样迁出。
- `crates/design-gpu-packet/src/frame_wire.rs`：FGSC 精确二进制 serde 编码器（`encode`/`Batch`/`FrameSequence`/`encode_frame`），泛型 `T: Serialize`，与场景模型零耦合。

`design-kernel/src/gpu.rs` 通过 `pub use futureox_design_gpu_packet::shaders::{…}` 与 `use futureox_design_gpu_packet::frame_wire;` 复用，公共 API（`futureox_design_kernel::gpu::VECTOR_SHADER` 等）保持不变。`design-gpu` 的 `device.rs`/`dx12_shader.rs` 及全部测试/示例的 `include_str!("../../design-kernel/shaders/…")` 路径同步改为 `design-gpu-packet/shaders`。着色器/线编解码改动不再触发 18 万行内核重编译。

### 1.2 文档模型与字体引擎的解耦缝（为更深拆分铺垫）

内核核心是一个强连通分量：`scene` 内嵌字体类型，`layout`/`spatial` 通过 `Fonts` 度量文本，而 `Fonts` 的度量 API 又消费 `scene::Node`；同时 `renderer`/`gpu`/`export`/`pdf_export`/`fidelity`/`gpu::packet` 都含 `impl Engine` 固有块，受 Rust 孤儿规则约束必须与 `Engine` 同 crate。因此本次先建立解耦缝，而非强行物理切分核心：

- 新增 `design-kernel/src/text_model.rs`：从 `font.rs` 迁出文档级文本类型（`TextStyle`/`TextCase`/`TextVariation`/`TextParagraph`/`TextRun`/`FontResource`）、其准入校验（`validate_node`/`valid_run_variations`/`valid_font_id`）、`SketchSourceNames` 及 `TextMetrics` 度量 trait + `TextSize`。
- `font.rs` 通过 `pub use crate::text_model::{…}` 保持原有公共 API，并为 `Fonts` 实现 `TextMetrics`（委托给同一固有方法，行为逐位不变）。
- `layout.rs` 的 7 个函数改为泛型 `<F: TextMetrics>`，`spatial.rs`/`spatial_depth.rs` 改为 `&dyn TextMetrics`，仅依赖度量缝而非字体引擎。

该缝使后续把文档模型下沉为 `design-model`、字体引擎上浮为 `design-text` 成为可能；本次未物理移动 `scene`/`font` 等到独立 crate，强连通的渲染引擎核心仍留在 `design-kernel`。`design-model`/`design-text`/`design-interop-fig`/`design-interop-sketch`/`design-interop-formats` 的物理拆分作为后续工作。

## 2. Python 构建脚本 → Bun 原生

- 新增 `design-studio/scripts/build-web.ts`，使用 `Bun.Glob`（输入发现）、`Bun.CryptoHasher`（SHA-256 指纹）、`Bun.file`（读取）、`Bun.spawn`（cargo/wasm-bindgen/wasm-opt）。stamp 格式、指纹算法与共享缓存布局与原 Python 构建器逐字节兼容，`--if-stale` 复用与跨 worktree 水合继续可用。输入清单加入 `design-gpu-packet`。
- 删除 `design-studio/scripts/build-web.py`、`design-studio/scripts/test_build_web.py`、`scripts/run-python.mjs`。
- `frontend/design-client/package.json` 的 `build:kernel`/`build:kernel:reuse` 改为 `bun ../../design-studio/scripts/build-web.ts …`。
- `frontend/design-desktop/scripts/build-inputs.mjs`、`build.mjs` 注释、`.github/workflows/repo-contracts.yml` 注释、`test_wasm_variants.mjs` 注释同步更新；全部 `design-kernel/shaders` 路径引用改为 `design-gpu-packet/shaders`。

## 3. 顺序 `node --check` → 单进程 Bun.build 校验

- `frontend/design-mcp`：`check` 由 21 条串行 `node --check` 改为 `bun scripts/check-bundle.mjs`，单次 `Bun.build`（`write:false`、`packages:'external'`、`target:'node'`）在内存中校验全部 21 个 src 模块的语法与本地导入解析；Node 下回退到有界并行 `node --check`。
- `frontend/design-desktop`：`build:host` 改为 `bun scripts/check-host-syntax.mjs`，Bun 分支由 `Bun.Transpiler` 升级为单次 `Bun.build`（142 个 host 模块，语法 + 本地解析）；Node 下保留有界并行回退。

## 4. 纯逻辑测试迁移到 bun test

- `test:render-contracts`（9 个文件）与 `test:node-entries` 的 7 个纯逻辑文件改为 `bun test`；Bun 原生解析 TypeScript 与 `node:test`，无需 `node-ts-local-resolver`。`use-zoom-activity.test.mjs` 的 Node loader hook 改为仅在 Node 下注册（Bun 原生剥离 TS）。
- `shift-move-snapping.test.mjs`/`export-ownership.test.mjs` 依赖 Node `stripTypeScriptTypes` 的逐位剥离语义（Bun 转译器会做常量折叠，语义不同），保留在 `node --test`，由 `test:node-entries` 串联运行。
- 14 个纯逻辑 Vitest 套件改为 `import … from 'bun:test'`，新增 `test:bun` 脚本运行；同步从 `vitest.config.ts` 与 `tsconfig.json` 排除（避免 Vitest/tsc 收集 `bun:test`）。DOM/WASM 套件仍留在 Vitest/jsdom。

## 5. 前端懒加载与 QuickJS 去重

- `App.tsx`：`DevInspector`（诊断面板，eager 引入 `automation/export`）改为 `lazy(() => import('./DevInspector'))` 并以 `Suspense` 包裹；导出面板、PluginPanel（QuickJS 宿主）、AutomationPanel 原本已懒加载。
- QuickJS 去重：`frontend/design-client/package.json` 移除伞包 `quickjs-emscripten`（拉入 4 个 WASM 变体），改为直接依赖 `quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`（运行时唯一使用的变体）；`bun install --lockfile-only` 重新生成锁文件（不触碰符号链接的 node_modules），`--frozen-lockfile --dry-run` 校验通过。`vite.config.ts` 的 `vendor-quickjs` 分组精确匹配 core/release-sync/ffi-types；`verify-package.mjs` 与 `release-package-bytes.mjs` 的 WASM 白名单收窄为 release-sync，其余变体若入包即失败关闭。

## 6. 验证范围（如实陈述）

本机 macOS arm64，`desktop-dev` profile，`CARGO_BUILD_JOBS=2`，worktree 私有 `CARGO_TARGET_DIR`。详见提交说明与 PR。远程 GitHub Actions 未触发（提交含 `[skip ci]`；按用户要求推送分支并开 PR）。