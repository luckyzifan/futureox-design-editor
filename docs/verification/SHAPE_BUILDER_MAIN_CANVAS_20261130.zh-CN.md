# Shape Builder 主画布直接交互、描边/渐变输入与可取消会话验证报告（Issue #1510）

- **日期**：2026-11-30
- **分支**：`feat/shape-builder-main-canvas-and-paint-stroke-inputs`
- **基线提交**：`d8ad121a3`（`origin/main`）
- **关联议题**：`#1510`（`[Figma Draw / 形状生成器] Shape Builder 仍为独立 SVG 弹窗预览且拒绝描边/渐变输入，未实现主画布直接交互（G9 门槛）`）

## 1. 本轮解决的问题与工程改动

1. **主画布直接 Shape Builder 工具模式（G9 合规）**
   - 新增 [`ShapeBuilderCanvasOverlay.tsx`](../../frontend/design-client/src/ShapeBuilderCanvasOverlay.tsx) 并接入 [`Canvas.tsx`](../../frontend/design-client/src/Canvas.tsx)、[`App.tsx`](../../frontend/design-client/src/App.tsx)、[`tool-registry.ts`](../../frontend/design-client/src/tool-registry.ts) 与 [`shortcut-profiles.ts`](../../frontend/design-client/src/shortcut-profiles.ts)。
   - 对齐 Figma Draw 快捷键 `M`（仅在 Figma Draw 模式下绑定 `set-tool-shape-builder`，不污染 Figma Design 或 Sketch 快捷键）及 Draw 工具栏按钮与菜单入口。
   - 在当前画布相机平移/缩放（`translate(view.x, view.y) scale(view.zoom)`）及画板（含 `clip: true` 的 `frame`）与周围参考图层保留的上下文中，支持平面区域实时悬停高亮、拖拽划线扫掠合并（含 `getCoalescedEvents`）、`Alt/Option` 点击/拖拽擦除、单击提取独立闭合区域。
   - 接入 `registerPendingEdit`：同一工具会话内的多次合并/擦除在 `Enter`、点击「完成」、切换工具（如 `V`）或保存/导出前统一提交为**单条原子 `Editor` 撤销记录**；`Escape` 立即取消会话并保持文档零写入。

2. **放宽输入限制：支持可见描边、开放分割线、渐变/图像填充空间映射与 64 源图形**
   - [`shape_builder.rs`](../../design-studio/crates/design-kernel/src/shape_builder.rs)：将源图形上限从 `16` 提升至 `64`（段预算 `16,384`、连通区域预算 `512`，超过 64 个选中区域的合并自动按 64 分块执行三次曲线求并）；支持可见描边展开（`inside`/`outside` 对齐与三次曲线 `fill_path` 求交/求差以避免多边形缝隙碎屑）与开放分割线（`line` 与开放 `vector` 半平面闭合切分闭合区域），并按画家序记录 `StyleSource { node, stroke, order }`。
   - [`shape-builder.ts`](../../frontend/design-client/src/shape-builder.ts)：支持 `linear`、`radial`、`angular`、`diamond` 渐变与 `image`（`stretch` / `cover` / `contain`，由内核仅读图像头与 EXIF/TIFF 方向返回原始尺寸）通过局部包围盒仿射逆映射 `B_target⁻¹ · B_source · T_source` 写入目标矢量的 `paint.transform`（自动提升 `schemaVersion >= 4`）；对描边展开、开放分割线宽度省略、图层模糊/阴影效果省略等非无损项在 HUD 与弹窗中显式提示。

3. **Rust 权威三次曲线命中缓存与可取消会话（G1 / G2）**
   - [`shape_builder.rs`](../../design-studio/crates/design-kernel/src/shape_builder.rs) 与 [`shape-builder-picking.ts`](../../frontend/design-client/src/shape-builder-picking.ts)：新增 `Mode::Pick` 与有界双槽 `PICK_CACHE`（预编译三次多项式与控制包络 AABB 裁剪），指针悬停与扫掠直接走 Rust/WASM 权威计算。
   - `createShapeBuilderSession`：浏览器/Electron 下通过 `geometry-worker.ts` 后台线程执行并在取消/新请求覆盖时立即 `worker.terminate()`，丢弃过期返回，保持 `uiStalls == 0`。

## 2. 门槛验证矩阵与实测结果

| 门槛 | 验证层级 | 测试命令 / 证据 | 结果 |
| --- | --- | --- | --- |
| **G1**（Rust 权威几何与命中） | Native Rust CPU + Regenerated WASM | `cargo test --manifest-path design-studio/Cargo.toml --locked -p futureox-design-kernel --lib shape_builder -- --test-threads=2`（10/10 通过，含 3200% 三次边界误差 `< 0.1px`、开放分割线四象限切分、可见描边、24 图形与缓存命中） | **PASS** |
| **G2**（可取消会话与不阻塞主线程） | Vitest + WASM (`shape-builder-main-canvas-1510.test.tsx`) | 验证并发预览覆盖时旧请求 `AbortSignal.aborted === true`、晚回结果被丢弃、`session.stats.uiStalls === 0` | **PASS**（CPU/JSDOM 层；真实硬件 GUI 帧计时见第 3 节边界说明） |
| **G3**（渐变/图像像素连续性、撤销重做、`.fd` 与 PNG/SVG 导出） | Regenerated WASM + `VectorEngine` CPU RGBA/PNG + `.fd` binfmt + SVG | 旋转矩形在 `linear` / `radial` / `angular` / `diamond` 四类渐变下经开放分割线切分前后，`VectorEngine.render_rgba` 采样切缝两侧内部像素各通道误差 `<= 1 LSB`；单次 `undo()` 精确还原原文档对象引用；`encodeDocumentBinary`/`decodeDocumentBinary`、`svgSource` / `vector.export`、`render_png` 全部通过 | **PASS** |
| **G9**（主画布直接交互） | React 19 + Regenerated WASM (`shape-builder-main-canvas-1510.test.tsx` 等 10 套套件） | 验证 Draw 模式 `M` 快捷键、缩放平移相机（`zoom=2.25`）与裁切画板（`frame`）上下文下悬停高亮、拖拽合并、`Alt` 擦除、`Enter` / 切工具原子提交、`Escape` 零写入取消 | **PASS** |
| **G10**（类型检查、Node 入口契约与增量隔离） | `tsc --noEmit` + `bun run test:node-entries` | `tsc --noEmit` 0 错误；`test:node-entries` 129/129 通过；清理全部临时构建产物 | **PASS** |

## 3. 诚实边界说明（NOT_RUN）

- 本轮在隔离工作树中完成了 **Rust 原生单元/精度测试、桌面开发配置 WASM 重建、TypeScript 全量类型检查、Node 契约测试、React DOM 主画布叠加层交互回放以及 `VectorEngine` CPU RGBA/PNG/SVG/`.fd` 闭环验证**。
- **NOT_RUN**：未在本轮无头隔离环境中启动真实 Electron 窗口或硬件 WebGPU 交换链采集屏幕截图与物理 GPU 帧耗时。
