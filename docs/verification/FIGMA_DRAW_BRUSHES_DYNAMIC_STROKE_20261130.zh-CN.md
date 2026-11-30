# Figma Draw 画笔、可变宽度与动态描边保真验证（2026-11-30）

对照 Issue #1485。基线为 `origin/main` `d8ad121a3`。本机为 macOS arm64，使用 `cargo test --locked -p futureox-design-kernel`、`build-web.py --profile desktop-dev`、TypeScript 类型检查、Node 准入测试、`check-figma-pixels.ts` 与 Vitest 验证。官方参考样本 `/Users/Apple/Downloads/Figma Draw Playground (Community).fig` 全程只读读取，校验 SHA-256 为 `cae93e80a516c494dc866a1f092c29bdbef3427ec92044651cdeb0be8e48da90` 未变。

## 改动摘要

1. **实测 Figma Draw Stretch / Scatter 画笔预设与 `direction`（`forward` / `backward`）**：
   - 从官方 `Figma Draw Playground (Community).fig` 解码提取真实归一化轮廓与散布参数，升级 `heist`（`271:3535`）与 `bubblegum`（`478:3556`），新增 Stretch 预设 `noir`（`271:3557`）、`slasher`（`271:3545`）、`blockbuster`（`271:3537`）与 Scatter 预设 `shoegaze`（`478:3560`）、`honky-tonk`（`478:3562`）、`screamo`（`478:3564`）。
   - 在 Rust `VectorBrush` 与前端 `model.ts` / `vector-brush.ts` / 画笔工具栏与 `VectorBrushPanel.tsx` 增加可选 `direction?: 'forward' | 'backward'`（`backward` 沿引导路径翻转画笔首尾朝向）。
2. **参数化 `.fig` 画笔导入与 `clip=true` / `styleID != 0` 烘焙兜底（`fig.rs >= 2188`）**：
   - 解析 `strokeBrushGuid` 指向的 `BRUSH` 节点（`STRETCH` / `SCATTER`），映射源轮廓、`stretchStrokeSettings.orientation`、`scatterStrokeSettings`（`gap`、`wiggle`、`rotation`、`angularJitter`、`sizeJitter`）、`strokeSeed` 与 `variableWidthPoints` 为可编辑 `node.vector_brush`，并清理手绘抬笔零弦长微环；仅在超出预算或不可参数化表示时回退至 `strokeGeometry` 烘焙。
   - 修复 `bake_brush_stroke`：解析 `styleID != 0`（查询 `vectorData.styleOverrideTable`），并在 `clip=true` 容器外描边/居中描边场景将烘焙轮廓挂为父级同级节点（Auto Layout 父级自动标记 `absolute: true`），不再静默丢弃。
3. **实时手绘画笔拖拽预览与 `widthProfile` 压感宽度调制**：
   - 修复 `brushPreviewSettings` 与 `freehandNode`，使 Figma 模式下 `pointermove` 拖拽实时渲染 Stretch / Scatter 画笔与方向，同时保持 Sketch 模式为普通中心线路径。
   - 移除 `applyDrawBrushStyle` 中删除 `stroke.widthProfile` 的逻辑；在 `vector_brush/stretch.rs`（区间算术导数认证）与 `vector_brush.rs` 支持 `widthProfile` 沿引导弧长调制 Stretch 与 Scatter 宽度。
4. **多子路径 / 奇偶孔洞画笔源与 `DynamicStroke`（`frequency`、`wiggle`、`smoothen`）**：
   - 放宽 `vector_brush.rs` 源轮廓与引导拓扑限制，支持多闭合子路径、`evenodd` 孔洞源（通过精确贝塞尔反向绕序归一化保持三次曲线）及多子路径引导线。
   - 在 `Node` 建模并实现确定性 `DynamicStroke`（`frequency`、`wiggle`、`smoothen`、`seed`），沿认证弧长扰动并经 Catmull-Rom 三次样条平滑后驱动描边轮廓与矢量画笔；在 `fig.rs` 支持导入 `dynamicStrokeSettings` 与 `complexStrokeProperties`。
5. **官方 `.fig` 真值像素对照包与端到端测试**：
   - 新增 `frontend/design-client/public/fidelity/figma-draw-brushes-2026-11-30/`（6 组直接提取自 `Figma Draw Playground (Community).fig` `fillGeometry` / `strokeGeometry` blob 的参考 PNG、`cases.json` 与诚实记录来源及误差机制的 `provenance.json`），注册到 `check-figma-pixels.ts` 并新增 `src/figma-draw-brushes-1485.test.ts`。

## 门禁与边界声明

| 门禁项 | 状态 | 说明 |
| --- | --- | --- |
| G3 数值与预算 | PASS | 保持区间算术曲率/弧长误差预算与输出命令上限，未静默降级 |
| G6 参考真值诚实度 | PASS | 仅精确零像素差用例（`heist` 正/反向直线 Stretch，`differentPixels=0`）标为 `strictComparable: true`；曲线样条与随机相位差异用例诚实标为 `strictComparable: false` 并在 Vitest 校验实测墨迹 IoU |
| 官方 Figma 桌面实时截图 | NOT_RUN | 使用官方社区文件内嵌 `strokeGeometry` / `fillGeometry` 原始几何真值，未调用桌面 Figma 私有截图管线 |
| 硬件 WebGPU / 桌面打包 | NOT_RUN | 本次在隔离 worktree 完成内核 CPU/WASM 渲染与前端验证，未跑 Electron 打包签名 |

## 实测命令与结果

1. **Rust 内核与 `.fig` 互操作契约测试**：
   ```bash
   cd design-studio
   cargo test --locked -p futureox-design-kernel --test vector_brush --test fig_interop_contract -- --test-threads=2
   cargo test --locked -p futureox-design-kernel --lib fig:: -- --test-threads=2
   ```
   - `vector_brush`：15 passed, 0 failed（含正反向 `direction`、`widthProfile` 调制、`evenodd` 孔洞多子路径、`DynamicStroke` 确定性测试）。
   - `fig_interop_contract`：30 passed, 0 failed（含参数化 `STRETCH` / `SCATTER` 导入、`variableWidthPoints`、`dynamicStrokeSettings` / `complexStrokeProperties`、`clip=true` 容器与 `styleID != 0` 烘焙保留测试）。
   - `fig::` 单元测试：80 passed, 0 failed。

2. **WASM 构建、类型检查、准入契约、像素对照与 Vitest**：
   ```bash
   python3 design-studio/scripts/build-web.py --profile desktop-dev
   cd frontend/design-client
   bun run typecheck
   bun run test:node-entries
   bun run test:figma-pixels
   npx vitest run --maxWorkers=2 src/vector-brush.test.ts src/draw-brush-style.test.ts src/draw-brush-style-toolbar.test.tsx src/automation/node-input-descriptors.test.ts src/figma-draw-brushes-1485.test.ts
   ```
   - `bun run typecheck`：0 错误。
   - `bun run test:node-entries`：129 passed, 0 failed（`model-feature-admission.test.mjs` 未修改全绿通过）。
   - `bun run test:figma-pixels -- --root-only`：退出码 0（20/20 严格匹配）；完整扫描中新增包 `figma-draw-brushes-2026-11-30` 为 2 `match`（`heist-stretch-forward-271-3535` 与 `heist-stretch-backward-271-3535` 均为 `differentPixels = 0, inkIoU = 1.0000`）、4 `uncomparable`、`different = 0`、`missing = 0`、`invalid = 0`、`render-error = 0`（其余历史基线包保持 `main` 既有计数）。
   - 曲线/可变宽/动态描边真值实测墨迹 IoU：`heist-curved-411-3598` `0.9075`、`center-dots-scatter-524-3573` `0.8925`、`variable-width-ellipse-479-3588` `0.8458`、`dynamic-stroke-20-9569` `0.6892`。
   - Vitest 5 个测试文件全部通过（20 passed, 0 failed）。
