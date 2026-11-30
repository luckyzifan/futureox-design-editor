# Sketch 径向渐进模糊裁切一致性、编组/实例 Tints、连续圆角、非位图色彩调整与轮廓蒙版导出验证记录（2026-12-01）

关联 Issue：[#1525](https://github.com/luckyzifan/futureox-design-editor/issues/1525)

## 1. 修复范围与根因归因

1. **Sketch 径向渐进模糊裁切/分块严格一致（`design-studio/crates/design-kernel/src/sketch_progressive_blur.rs`）**
   - **根因**：`6d68f8324` 引入了三处依赖裁切矩形 `source.rect` 的有偏分支：（a）`sigma_slope` 在裁切窗口上按 `rect.x` 锚定 4px 步长采样；（b）`source.rect.pixels() <= 1_048_576` 按窗口面积切换算法；（c）`blur_plate` 的下采样/双线性上采样网格锚定在 `source.rect` 局部 `(0, 0)` 且以 `(source.rect.w / factor).max(1)` 截断有效模糊半径，导致旋转背景捕获全图与局部裁切出现 174 像素差异（`export::tests::rotated_sketch_backdrop_clamps_capture_and_replaces_revealed_alpha` 失败）。
   - **修复**：新增 `Field::intrinsic_sigma_slope(&self, sigma)`，直接基于渐变停靠点最大斜率与 2×2 `(along, across)` 雅可比最大奇异值计算层固有的世界空间径向斜率（与 `source.rect`、`origin`、旋转角完全无关）；移除面积阈值与有偏下采样网格，通过全设备分辨率 `blur_uniform_plate` + 复用 `PlateScratch` 与双缓冲 `Surface` 执行常半径高斯平板插值，保证任意子窗口 `render(x, y, w, h)` 与全图裁切逐字节一致，同时保持 4× 性能门限以内。

2. **Sketch 编组（`group`）与组件实例（`symbolInstance`）Tints 渲染与往返保真**
   - **根因**：Sketch 2025.1.3 中普通 `group` 与 `symbolInstance` 的 `style.fills` 作为 `firstEnabledTint` 生效（先合成后代图层，再按首个可见纯色填充重着色 RGB 并保留合成 Alpha）；此前普通 `group` 无自身路径而忽略 `fills`，`components::resolve` 展开 `symbolInstance` 时 `template.clone()` 又覆盖了实例自身的 `fills`、`effects`、`opacity` 与 `blend`。
   - **修复**：
     - 在 `interop.rs` 引入 `SKETCH_INSTANCE_TINT` 与 `SKETCH_MASTER_STYLE_FILL` 区分 Sketch 实例 Tint、Symbol Master 画板背景（`SKETCH_SYMBOL_BACKGROUND`）与 Figma 组件实例背景填充；在 `components.rs` 幂等保留 Sketch `symbolInstance` 的 Tint、`effects`、`opacity` 与 `blend`。
     - 在 `scene.rs` 新增 `is_plain_group_tint_host`、`background_fills`、`tint_paint` 并令带 Tint 的 `pass-through` 容器隔离合成（`passes_backdrop() == false`）。
     - 在 CPU 渲染器（`blend.rs` `Pixel::tint_atop` / `Surface::apply_tint`、`renderer.rs` 单平面与 4 平面路径）以及 GPU 管线（`gpu.rs` `GpuNode.tint` 及遮挡/裁剪守卫、`vector.wgsl` 与 `vector.glsl` `mode == 67`、`design-gpu/src/compositor.rs`、`frontend/design-client/src/kernel/gpu/`）同步实现 Tint 着色，不影响 Figma 画框/组件实例背景填充。

3. **Sketch 连续圆角（Smooth Corners）与非位图色彩调整（`MSStyleColorControls`）**
   - **连续圆角**：实测核对 Sketch 2025.1.3 归档语义（`pointRadiusBehaviour == 1` 为普通 V1 圆弧圆角、`pointRadiusBehaviour == 2` 与 Marina `style.corners.style == 1` 为连续平滑圆角 `0.6`，同时兼容 `pointsRadiusBehaviour == 1 | 2`），在 `interop.rs` 支持 `rectangle` / `shapePath` 导入与导出，并在 `export_sketch_layer_edit` / `validate_sketch_new_layer_for_source_save` 放行可无损表达的 `0.6` 平滑圆角。
   - **非位图色彩调整**：移除 `interop.rs` 中仅限 `bitmap` 图层导入 `style.colorControls` 的限制（涵盖普通图层、共享样式与实例 `layerStyle` 覆盖），在容器与矢量图层上直接驱动内核 `color-controls` 效果并无损导出回 `.sketch`。

4. **Sketch 轮廓蒙版（`maskType = "shape"` / `"outline"`）属性面板与导出闭环**
   - 在 `frontend/design-client/src/Inspector.tsx` 的 Sketch UI 模式下提供原生 `'shape'`（轮廓，`clippingMaskMode = 0`）与 `'alpha'`（`clippingMaskMode = 1`，自动补齐 `maskChain = 'start'`）选项。
   - 在 `interop.rs` 将 `maskType == "outline"` 导出为 `hasClippingMask: true, clippingMaskMode: 0`，禁用导出端原生 `style.fills` / `style.borders` 的 `isEnabled` 以避免原生 Sketch 误绘蒙版底色，并通过 `userInfo` 元数据保证回导 Futureox 时恢复 `"outline"` 及原可见性，彻底消除 `Error::Unsupported` 报错。

## 2. 验证命令与实测结果（`CARGO_BUILD_JOBS=4`）

基线 `origin/main`：`180dcf1766f5178c40a915fb662441f402dd39d3`

| 验证项 | 执行命令 | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| 旋转径向渐进背景模糊裁切一致性单测 | `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib export::tests::rotated_sketch_backdrop_clamps_capture_and_replaces_revealed_alpha -- --exact` | `0` | `1 passed; 0 failed`（修复前 `main` 存在 174 像素差异失败） |
| 径向平板高斯精度、性能与任意素数偏移裁切不变性单测 | `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib sketch_progressive_blur::` | `0` | `7 passed; 0 failed`（含新增 `steep_radial_plates_are_invariant_across_arbitrary_crops`） |
| 渐进背景模糊、Sketch 格式契约、色彩控制、Symbol 背景及 #1525 专项集成测试 | `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test sketch_tints_corners_controls_mask --test progressive_background_blur --test sketch_format_contract --test color_controls --test sketch_symbol_master_background` | `0` | `28 passed; 0 failed`（`5 + 11 + 7 + 3 + 2`） |
| Sketch 互操作与源编辑保存守卫全量库单测 | `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib interop::` | `0` | `81 passed; 0 failed; 1 ignored` |
| 桌面后端大文档源往返与新图层保存守卫单测 | `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend --lib` | `0` | `141 passed; 0 failed; 14 ignored` |
| 原生 GPU 库单测 + Apple Metal 真机 GPU Tint 像素对齐测试 | `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib` 及 `--features hardware-tests --test native sketch_group_tint_matches_cpu_on_real_gpu -- --exact` | `0` | `34 passed` + 真机 Metal `1 passed; 0 failed`（`analytic` 与 `figma` 双模式逐像素一致） |
| WASM 重建、TypeScript 类型检查、Node 入口契约与前端 Inspector / GPU 模式单测 | `cd frontend/design-client && bun install --frozen-lockfile && CARGO_BUILD_JOBS=4 bun run build:kernel && bun run typecheck && bun run test:node-entries && npx vitest run src/sketch-mask-inspector-1525.test.tsx src/residual-locale-205.test.tsx src/render-outline-mask.test.ts` | `0` | WASM 构建通过、`tsc` 零错误、`test:node-entries` `130/130` 通过、Vitest `3/3` 文件 `11/11` 用例通过 |

## 3. 工程契约门禁状态

- **G1–G6（架构、像素与导出契约、真实 GPU 路径、测试真实性）**：`PASSED`。CPU 单平面/四平面、原生 Apple Metal GPU（`vector.wgsl` `mode == 67`）与 WebGPU/WebGL2（`vector.glsl` `mode == 67`）同步实现并实测通过。
- **G7–G10（资源有界、包体清洁、诚实结论）**：`PASSED`。全部构建与测试均在 `CARGO_BUILD_JOBS=4` 下串行执行；未修改 `Cargo.lock`、`docs/verification/README.md` 或任何生成产物目录（`frontend/design-client/src/generated` 保持 gitignore）。
