# Sketch 钉扎、堆叠溢出与 Smart Layout 重排验证（2026-11-30）

对照 issue #1225、#1222、#1217。基线 `d8ad121a3`（`origin/main`）。本机为 macOS，CPU / `desktop-dev` 标量 WASM + Vitest + Node 测试完成验证；未在本子代理内启动 Electron GUI 或桌面 Sketch 应用。

## 改了什么

1. **#1225（6 位 `resizingConstraint` 单边钉扎 + 尺寸灵活与导出保真）**
   - `interop.rs`：`constraint_anchor` 将轴位 `3`（`0b011`：钉起始边 + 尺寸灵活）映射为 `Anchor::Start`，将轴位 `6`（`0b110`：钉结束边 + 尺寸灵活）映射为 `Anchor::End`，不再导入收成整轴 `Anchor::Scale`；`sketchLegacyConstraints` 继续保留原始 6 位 `mask` 与基准锚点用于按父级比例求尺寸及原样写回（`27`、`11`、`54`、`30`、`51` 等不会突变为 `63` 或 `15`）。
   - `layout.rs` + `interop.rs`：`authored_sketch_frame` 通过 `sketch_binding` 同时读取 `node.bindings` 与 `designSystem.sketchContainers.nodeMetadata` 中的 `sketchSourceTransform`；当含旋转或翻转（含垂直翻转与双轴翻转）的单边钉扎图层随父级缩放改变尺寸与位移但 2×2 线性基底未变时，求解器与 `.sketch` 导出均保持原始 `rotation`、`isFlippedHorizontal`、`isFlippedVertical` 与被钉住的画框边。
   - `design_system.rs` + `frontend/design-client/src/kernel/picking.ts`：多画板/多根节点的 `layoutPageIsland` 在剥离 `designSystem` 进行局部求解时，临时注入并回收 `sketchSmartLayout`、`sketchLegacyConstraints`、`sketchFixedUnpinnedAxes`、`sketchModernLayout`、`sketchSourceTransform`，避免多根节点页面缩放画板时退回整轴 `Scale`。

2. **#1222（Sketch 堆叠居中/终点溢出钳制与检查器一致性）**
   - `LayoutPanel.tsx`：Sketch 模式下隐藏 `unsafe-center` / `unsafe-end` 选项，并将九宫格对齐面板（`align-pad`）与子项 `alignSelf` 同步经 `safeAlignment` 归一化；编辑时将残留的允许溢出值收口为安全 `center` / `end`。
   - `layout.rs` / `interop.rs`：安全 `Center` / `End` 在超出容器（如 `100×40`、间距 `0`、两项 `80×10`）时保持起点 `(0, 0, 80, 10)` 与 `(80, 0, 80, 10)`，未超出时（`200×40`、间距 `10`）保持 `x=15` 与 `x=105`；普通不换行安全 `Center` / `End` 导出为原生 `justifyContent: 1/2`、`alignItems: 1/2` 且不写 `stackAlignment` 允许溢出回执，重开后框不变。

3. **#1217（Sketch `MSImmutableInferredGroupLayout` Smart Layout 检查器回显与编辑重排）**
   - `sketch_smart_layout.rs` + `layout.rs` + `interop.rs`：保留静态导入框字节不变；直接子图层显隐或改尺寸时按归档间距与 `layoutAnchor`（`0` 起点、`1` 居中、`2` 终点）重排并服从 `minSize` / `maxSize`（居中/终点锚点在被 `minSize`/`maxSize` 钳制时同步保持组内对齐锚点）；当 `node.layout` 为显式 `Flow::None` 时同样执行 Smart Layout 重排并在 `.sketch` 导出时写回 `MSImmutableInferredGroupLayout`（含 `axis`、`layoutAnchor`、`minSize`、`maxSize`）。
   - `component_updates/pose.rs` + `frontend/design-client/src/kernel/translation-preview.ts`：当移动 Smart Layout 组内的子图层时拒绝无布局 `pose` 快路径，确保进入布局求解，同时保留移动 Smart Layout 组自身的 `pose` 快路径。
   - `LayoutPanel.tsx`：Sketch 模式回显归档方向与锚点（支持省略默认 `layoutAnchor=0`、`MSInferredGroupLayout` 类名及 `layout.mode === 'none'`）。

## 门槛

| 门 | 状态 | 说明 |
| --- | --- | --- |
| Rust 内核布局与 `.sketch` 往返单测 | PASS | 8 个集成测试集（97 项）+ `layout` / `component_updates` / `interop::` 单元集（171 项）+ `sketch_document_metadata`（15 项）全部通过 |
| `desktop-dev` WASM + TypeScript `tsc --noEmit` | PASS | 0 类型错误 |
| 前端 Vitest Sketch 钉扎 / 堆叠 / Smart Layout / Pose 测试 | PASS | 12 个测试文件共 146 项通过，覆盖单步撤销与 `.sketch` 导出回读 |
| Node 入口契约（`test:node-entries`） | PASS | 129 项全部通过 |
| 桌面 Sketch 应用 / Electron GUI 实机窗口 | NOT_RUN | 子代理禁止启动 Electron GUI，本机未对桌面 Sketch 窗口交互录屏 |

## 实测命令与结果

```bash
# 1. Rust 内核集成与单元测试
cd design-studio
cargo test --locked -p futureox-design-kernel \
  --test sketch_frame_constraints \
  --test sketch_stack_roundtrip \
  --test sketch_smart_layout \
  --test layout \
  --test sketch_format_contract \
  --test sketch_native_native_contract \
  --test sketch_native_flip_contract \
  --test sketch_native_resize_ancestry_contract \
  --test sketch_document_metadata \
  -- --test-threads=2
cargo test --locked -p futureox-design-kernel --lib layout -- --test-threads=2
cargo test --locked -p futureox-design-kernel --lib component_updates -- --test-threads=2
cargo test --locked -p futureox-design-kernel --lib interop:: -- --test-threads=2

# 2. 重建 WASM（desktop-dev）
cd ..
python3 design-studio/scripts/build-web.py --profile desktop-dev

# 3. 前端类型检查、Vitest 与 Node 入口测试
cd frontend/design-client
bun run typecheck
bunx vitest run --maxWorkers=2 \
  src/sketch-inspector-pinning.test.tsx \
  src/layout-command-ui.test.tsx \
  src/sketch-smart-layout-readback.test.tsx \
  src/sketch-smart-layout-reflow.test.ts \
  src/kernel/translation-preview.test.ts \
  src/kernel/translation-preview-kernel.test.ts \
  src/sketch-selection-export.test.ts \
  src/automation/sketch.test.ts \
  src/property-locale-batch3.test.tsx \
  src/layout-suggestions-ui.test.tsx \
  src/layout-suggestion-locale-fifth.test.tsx
bunx vitest run --maxWorkers=2 src/app-operation-flows.test.tsx \
  -t "Sketch Shift\\+A|Sketch Auto Pin|Sketch Tidy|Sketch inspector resolves frame distances|Sketch stack|stacking controls"
bun run test:node-entries
```

关键几何核对：

| 场景 | 期望 | 实测 |
| --- | --- | --- |
| `#1225` 父级 `100×80 → 200×140`，子项 `(20, 30, 40, 10)`，`mask=27` / `11` / `54` | `(20, 30, 80, 17.5)` / `(20, 30, 80, 10)` / `(80, 82.5, 80, 17.5)`，导出保留原 `mask` | 一致（含多画板页面与旋转/翻转往返） |
| `#1222` 横向堆叠 `100×40`、间距 `0`、两项 `80×10`，Sketch 居中/终点 | `a=(0, 0, 80, 10)`、`b=(80, 0, 80, 10)`；`200×40` 间距 `10` 时 `x=15`、`x=105` | 一致，重开无框偏移 |
| `#1217` WFP `Links` 隐藏 `Group 2`；`anchor=1/2` 隐藏/加宽与 `minSize=160` | 静态导入不动，编辑后按锚点重排并可单步撤销，导出保留 `MSImmutableInferredGroupLayout` | 一致 |

## 未跑

Electron 真窗回归（`check-real-canvas-regression.mjs`）、硬件 WebGPU 回读、macOS 桌面 Sketch 2026.3.1 / 69.2 窗口点按比对。
