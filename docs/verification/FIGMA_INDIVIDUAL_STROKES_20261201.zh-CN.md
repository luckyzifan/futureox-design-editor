# Figma 独立四边描边（Individual Strokes）验证记录（2026-12-01）

对照 Issue `#1508`（`[Figma 描边与容器保真] 缺少独立四边描边（Individual Strokes）`）。基线为 `origin/main` `180dcf176`。本机环境为 macOS（Darwin arm64），Rust / Cargo（`--locked`）与 Bun / Vitest / WASM（`desktop-dev`）。

## 变更摘要

1. **权威四边独立描边模型与 Schema 38 门禁**：
   - 在 Rust `Node`（`scene.rs`）与 TypeScript `DesignNode`（`model.ts`）新增可选字段 `stroke_weights: Option<Box<[f64; 4]>>` / `strokeWeights?: [number, number, number, number]`（顺序为 `[top, right, bottom, left]`），支持无显式矢量网络的 `rectangle`、`frame`、`section`（含 `component`、`componentSet` 与 `instance`），完整保持旧版标量 `stroke.width` 的 100% 向后兼容，且 `std::mem::size_of::<Node>() <= 1024` 断言继续满足。
   - 新增 Schema `38` 准入门禁（`individual_stroke::INDIVIDUAL_STROKE_SCHEMA = 38`、`Document::requires_schema38`、`hasSchema38Features`），覆盖节点字面量 `strokeWeights`、`strokeWeights.0..3` 变量绑定以及组件实例覆盖 `instance.overrides[*].strokeWeights`；保持 `model-feature-admission.test.mjs` 既有契约全绿并新增 Schema 38 正反向测试。
2. **`.fig` 精确导入、变量绑定与组件实例覆盖**：
   - Rust（`fig.rs`、`fig/document.rs`、`fig/components.rs`）与 TypeScript（`import-fig.ts`、`import-fig-document.ts`、`import-fig-components.ts`）精确导入 `borderStrokeWeightsIndependent` 与 `[borderTopWeight, borderRightWeight, borderBottomWeight, borderLeftWeight]`，单边 `1px` 分割线（`Bottom = 1, Top = Left = Right = 0`）不再退化为四边 `1px` 矩形框。
   - `design_system.rs` 与 `variable-editing.ts` / `automation/design-system.ts` 支持 `strokeWeights.0..3` 的 `STROKE_FLOAT` 数字变量作用域、模式切换（先解析 `strokes.*.width` 再叠加 `strokeWeights.*`）及实例覆盖（`BORDER_TOP_WEIGHT`..`BORDER_LEFT_WEIGHT`）。
3. **独立模块精确几何生成与多后端一致性（CPU / WebGPU / PNG / SVG / PDF）**：
   - 新增独立模块 `design-studio/crates/design-kernel/src/individual_stroke.rs`，按 `align: inside | center | outside`、四角独立圆角 `radii`、平滑圆角 `smoothing`、尖角 `miter` / `bevel` / `round` 及虚线生成精确预对齐闭合带状轮廓（四边全 `> 0` 时生成内外双环，部分边 `> 0` 时生成无退化重合边的精确边带，四边全 `0` 时输出空几何）。
   - 接入 CPU 光栅化（`renderer.rs` 跳过二次 `fill` 覆盖率相乘避免覆盖率平方）、WebGPU 场景编译（`gpu.rs` 输出预对齐 `align = "center"` 描边几何）、SVG 导出（`svg_export.rs` 与 `Renderer.tsx`）、PDF 矢量导出（`pdf_export.rs`）、命中检测（`hit_test` / `preciseHit`）、包围盒与脏区计算。
4. **属性检查器与 MCP 自动化描述符**：
   - `StrokeProfilePanel.tsx`、`MultiStylePanel.tsx` 与 `Inspector.tsx` 新增「四边描边 / Individual strokes」（`全部 / All`、`上 / Top`、`下 / Bottom`、`左 / Left`、`右 / Right`、`自定义 / Custom` `[上, 右, 下, 左]`）选择器、数值输入与 Figma 模式单边变量插槽，支持单步撤销/重做与中英文切换。
   - `automation/node-input-descriptors.ts` 暴露可空四元数组 `strokeWeights`。

## 门槛状态

| 门 | 状态 | 说明 |
| --- | --- | --- |
| Schema 38 准入与旧版兼容 | PASS | `model-feature-admission.test.mjs` 与 Rust `Document::validate` 全绿 |
| Figma 根参考像素门（20 例） | PASS | 11 个精确基线用例（含 `rectangle`、`pass-through`、`rotated-curve`）全部 `0` 像素差异 |
| CPU / PNG / SVG / PDF / `.fd` 往返 | PASS | Rust 集成测试与 Vitest 端到端测试逐像素一致 |
| PR `#1524` 冲突检查 | PASS | `gh pr diff 1524 \| git apply --check` 零冲突通过 |

## 实测命令与结果

1. **Rust 内核单元与集成测试**：
   ```bash
   cargo test --locked -p futureox-design-kernel --lib individual_stroke -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --lib non_uniform_border_weights -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --lib svg_export -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --lib pdf_export -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --test individual_strokes -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --test fig_instance_overrides -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --test fig_import_acceptance -- --test-threads=2
   ```
   全部通过（退出码 `0`）。其中 `individual_strokes` 验证 `.fig` 导入 `Bottom=1, T=L=R=0` 分割线在 `[4..44, 4..28]` 画框内仅 `y=27` 绘制精确 `1px` 黑色横线，上/左/右边缘保持纯白背景且 `.fd` 编解码后 RGBA 逐字节一致。

2. **TypeScript 类型检查、准入契约、Figma 像素基线与端到端 Vitest**：
   ```bash
   python3 design-studio/scripts/build-web.py --profile desktop-dev
   cd frontend/design-client
   bun run typecheck
   bun run test:node-entries
   bun run test:figma-root-references
   bunx vitest run --maxWorkers=2 \
     src/figma-individual-strokes-1508.test.tsx \
     src/import-fig-overrides.test.ts \
     src/automation/node-input-descriptors.test.ts \
     src/center-dashes-inspector.test.tsx
   bunx vitest run --maxWorkers=2 src/import-fig-fidelity.test.ts -t "non-uniform FIG border weights"
   ```
   全部通过（退出码 `0`）：`tsc --noEmit` 零错误，`test:node-entries` 131 项全绿，Vitest 覆盖 `.fig` 底部分割线导入、圆角四边不同粗细 `inside`/`center`/`outside`、属性面板单选与多选编辑、单步撤销/重做、`STROKE_FLOAT` 变量绑定与模式切换、MCP `node.update`、`.fd` 往返及 PNG/SVG/PDF 导出。

## 未运行项

- 真实硬件 WebGPU / Electron Metal 窗口回读与安装包签名公证未在本次无头验证中执行。
