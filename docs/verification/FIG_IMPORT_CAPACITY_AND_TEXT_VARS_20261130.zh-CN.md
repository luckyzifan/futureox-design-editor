# FIG 归档容量、万级矢量分层、组件展开与数值文字变量绑定验证（2026-11-30）

对照 issue #1362、#1339、#1367、#1327。基线 `d8ad121a3`（`origin/main`）。本机为 macOS arm64、Node v24.12.0、Bun 1.4.0、Rust workspace `--locked`。按照并发验证约束，本轮仅运行 Rust 单元/集成测试、WASM（`desktop-dev`）、TypeScript 类型检查、Node 入口契约与 Vitest，未启动 Electron GUI（`check-real-canvas-regression.mjs` `NOT_RUN`）。

## 改了什么

1. **Issue #1362（`Figma Draw Playground (Community).fig` 79.5 MiB 原件导入与编辑准入）**
   - `frontend/design-client/src/import-fig-archive.ts`：保留 64 MiB 单条目上限、200:1 展开比例与完整性校验的前提下，支持随总归档预算保留 `<= 64 KiB` 的 `meta.json`，并在任一条目越界或损坏时原子拒绝且不产生半成品状态。
   - `frontend/design-client/src/document-capacity.ts`：在 macOS Node 运行时通过固定路径 `/usr/bin/vm_stat` 统计 `Pages free:` + `Pages inactive:` 并对齐 `design-desktop/src/document-capacity.mjs` 预留比例，修复 Node `process.availableMemory()` 漏算可回收页导致会话容量被低估到 ~69.5 MiB 的问题。
   - `frontend/design-client/src/import-fig.ts`、`frontend/design-client/src/import-fig-nodes.ts`、`frontend/design-client/src/import-fig-document.ts`、`design-studio/crates/design-kernel/src/fig.rs`、`design-studio/crates/design-kernel/src/fig/singular.rs`、`design-studio/crates/design-kernel/src/image_adjust.rs`、`frontend/design-client/src/model.ts`：
     - Rust Kiwi 解码器/编码器补齐 `uint64`/`int64` 第 9 字节（shift 56）完整 8 位读写（对齐 `kiwi-schema` `readVarUint64`），修复大文件 64 位整数触发 `varint too long`。
     - 支持 Figma Draw `TRANSFORM`、`TEXT_PATH` 可编辑图层映射与源回执；跳过 `PATTERN`、`VIDEO`、`EMOJI` 填充并保留源回执与后续填充变量索引对齐；兼容 `GRAIN` 省略 `clipToShape` 及 `0` `noiseSize`。
     - 支持带均匀 `FLEX` 列且均匀 `FLEX`/`HUG` 行轨道的 `stackMode=GRID` 映射至内核 `Flow::Grid`（无轨道或非均匀轨道的 `GRID` 仍显式拒绝）。
     - 处理 `0px` 行高下限夹取、超大胶囊圆角（`> 1e7`）夹取回执、空子层 `NaN` 矩阵布尔组清理、关闭自动布局后的休眠 `STACK_SPACING` 绑定忽略、像素行高变量（`LINE_HEIGHT`）动态同步 `lineHeightPixels`，以及 `ImageAdjust.highlightShadowThreshold` Rust/TS JSON 字段对齐。

2. **Issue #1339（含 20,000+ 可编辑矢量和分组的多页大文件整体打开）**
   - 图层准入遵循会话内存预算（`assertFigSourceLayerCount` + 修复后的 macOS Node 会话预算），双页 `V3000`（3,000 矢量）+ `V20000`（125 行组 × 160 = 20,000 矢量，共 23,127+ 节点）整体导入、双页编辑、撤销/重做与 `.fd` 二进制保存重开均完整通过，保留深度/循环/解压炸弹护栏。

3. **Issue #1367（`gold-preview.fig` 组件展开与首帧解析区间程序预算回退）**
   - `gold-preview.fig`（3,194 导入节点 → 38,323 展开节点，1,504 实例）在桌面与 Node 会话预算下完整展开、编辑、撤销与 `.fd` 往返。
   - `frontend/design-client/src/kernel/render-worker.ts`：当请求携带 `previewTileFallback: true`（含未设置 `livePreview` 的 `ReferenceSurface` 首帧预览）遇到 `GPU analytic interval program budget exceeded` 或 `Scene path budget exceeded` 时，自动进入 `renderTiledPreview` 区域细分回退，避免首帧直接报错终止。

4. **Issue #1327（数值变量绑定的文字导入后保持动态绑定）**
   - `frontend/design-client/src/import-fig-document.ts`、`frontend/design-client/src/import-fig-components.ts`、`design-studio/crates/design-kernel/src/fig/document.rs`、`design-studio/crates/design-kernel/src/fig/components.rs`：解包 Figma 在 `parameterConsumptionMap` / `variableConsumptionMap` 上为数值转文字写入的一元 `STRINGIFY` 表达式（`dataType: "EXPRESSION"`, `expressionFunction: "STRINGIFY"`），保留 `TEXT` 节点的 `bindings.text` 可执行引用，同时继续过滤包裹在 `STRINGIFY` 内的 `PROP_REF` 组件属性引用，并对齐未知组件属性定义回执跳过行为。
   - 切换图层变量模式（如显式 `Mode 2` `'73'` 切回继承 `Auto / Mode 1` `'42.50'`）、直接修改变量数值（`'99.25'`）、`undo`/`redo` 以及 `.fd` 保存重开均保持实时联动。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| Rust 单元与集成门 | PASS | `fig_open_capacity`（6/6）、`design_system`（6/6）、`fig_import_acceptance`（11/11）、`fig_instance_overrides`（8/8）、`fig_interop_contract`（28/28）、`image_adjust`（7/7）全部通过 |
| WASM 构建与 TS 类型检查 | PASS | `build-web.py --profile desktop-dev`、`bun run typecheck`（0 错误）、`bun run test:node-entries`（129/129）通过 |
| Vitest 回归门（合成 + 真文件） | PASS | 13 个测试文件共 232/232 通过（归档容量、23k 双页矢量、`gold-preview.fig`、`Figma Draw Playground`、`uswds-design-kit-beta.fig`、`STRINGIFY` 数值文字变量及区域回退测试） |
| 只读样本 SHA-256 校验 | PASS | 读取前后逐一核对全部外部 `.fig` 原件 SHA-256 零改动 |
| Electron 桌面实窗回归 | NOT_RUN | 按并发子任务约束未启动 Electron GUI |

## 实测

### 1. Rust 内核测试

```bash
cargo test --locked -p futureox-design-kernel --lib fig_open_capacity -- --test-threads=2
cargo test --locked -p futureox-design-kernel --lib design_system -- --test-threads=2
cargo test --locked -p futureox-design-kernel --test fig_import_acceptance --test fig_instance_overrides --test fig_interop_contract --test image_adjust -- --test-threads=2
```

- `fig_open_capacity`：6/6 通过（含 >64 MiB 双大图合成 `.fig`、双页 23,127 节点矢量导入编辑与 `.fd` 往返、`gold-preview.fig` 3,194 → 38,323 展开编辑与 `.fd` 往返、`Figma Draw Playground (Community).fig` 79,541,074 字节原件导入展开与校验）。
- `design_system`：6/6 通过。
- `fig_import_acceptance`：11/11 通过（新增 `stringify_expression_number_text_binding_follows_mode_switches_edits_undo_and_fd_roundtrip` 与 `figma_draw_constructs_and_uniform_grid_import_without_aborting`）。
- `fig_instance_overrides`：8/8 通过。
- `fig_interop_contract`：28/28 通过。
- `image_adjust`：7/7 通过。

### 2. WASM、TypeScript 与 Vitest

```bash
python3 design-studio/scripts/build-web.py --profile desktop-dev
cd frontend/design-client
bun run typecheck
bun run test:node-entries
npx vitest run \
  src/import-fig-archive.test.ts \
  src/import-fig-capacity.test.ts \
  src/import-fig-layout.test.ts \
  src/import-fig-overrides.test.ts \
  src/import-fig-image.test.ts \
  src/fig-document.test.ts \
  src/fig-variable-live.test.ts \
  src/document-capacity.test.ts \
  src/model-image-adjust.test.ts \
  src/import-fig-uswds-admission.test.ts \
  src/kernel/program-budget-subdivision.test.ts \
  src/kernel/preview-budget-recovery.test.ts \
  src/kernel/render-worker-image-hydration.test.ts \
  --maxWorkers=2
```

- 备注：`src/import-fig-fidelity.test.ts:411` 中 Sketch 导出重开对齐断言（`unsafe-center`/`unsafe-end` vs `center`/`end`）为基线提交 `4051b593` 在 `interop.rs` 调整 Sketch 溢出对齐后的既有差异，因 `interop.rs` 属并行 PR 禁改范围，本轮保持原测试文件不触碰。

### 3. 外部只读样本 SHA-256 核验

- `/Users/Apple/Downloads/Figma Draw Playground (Community).fig`：`cae93e80a516c494dc866a1f092c29bdbef3427ec92044651cdeb0be8e48da90`（79,541,074 字节，未修改）
- `/Users/Apple/Downloads/Futureox-public-design-samples-20261104.s6PFHY/gold-preview.fig`：`8e54efe5f1e11a1bf3cce669a4de8e3fa42047f4325472da2d8cd3b152c2da33`（550,091 字节，未修改）
- `/Users/Apple/Downloads/Futureox-public-design-samples-20261104.s6PFHY/uswds-design-kit-beta.fig`：`df1c5bfdc6df46e93a2348f529788cba66083d22725198325b2dac352e64bdc8`（未修改）
- `/Users/Apple/Downloads/Futureox Figma 操作对照 2026-11-27 (Copy) (3).fig`：`90fb1349ac07d08432cf483bd33011db223e96f73fffb6f4c501fdebef642a3b`（未修改）
- `/Users/Apple/Downloads/Futureox Figma 操作对照 2026-11-27 (Copy) (1).fig`：`0f45f961f4decd19e14dddeedf968dcca510ecea59fec126a476c3c731bb735c`（未修改）

## 未跑

- Electron 桌面真窗口与硬件 WebGPU 回读（`check-real-canvas-regression.mjs`）。
