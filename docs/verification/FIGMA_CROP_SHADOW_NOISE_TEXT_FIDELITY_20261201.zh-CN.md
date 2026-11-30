# `.fig` 图片 `CROP` 变换、`showShadowBehindNode` 阴影镂空、原生 `NOISE` / 逐效果混合模式及文字截断与混排装饰保真验证记录（2026-12-01）

关联 Issue：[#1526](https://github.com/luckyzifan/futureox-design-editor/issues/1526)

## 1. 交付范围与实现摘要

1. **`.fig` 图片 `CROP` 缩放模式与 `paint.transform` 精确逆映射（`fig.rs`、`import-fig.ts`）**
   - 在 Rust 原生导入器（`fig.rs`）与前端导入器（`import-fig.ts`）中允许 `imageScaleMode == "CROP"`，映射为 `fit = "stretch"` 并解析 `p.transform`（`m00..m12`）。
   - Figma `.fig` 的图片矩阵将归一化节点坐标 `[0, 1]²` 映射到纹理 UV `[0, 1]²`，而内核 `Paint.transform`（`paint.rs` / `gpu.rs`）定义为 UV `[0, 1]² -> 节点 [0, 1]²`；因此对 `CROP` 及非单位 `STRETCH` 矩阵精确求逆（`transform.inverse()`），奇异矩阵记录 `singular image crop transform` 兼容说明并跳过无效填充，同时修复 `import-fig.ts` 此前在 `FILL`/`FIT` 图片上误挂未求逆 `transform` 的问题。

2. **外投影 `showShadowBehindNode` 半透明内部镂空与历史参考图零回归（`scene.rs`、`renderer.rs`、`gpu.rs`、`compositor.rs`）**
   - 将 `Effect.show_shadow_behind_node` 升级为 `Option<bool>`（省略时为 `None`，保持全部历史 FD/JSON 与 20 张根级 Figma 参考图 100% 逐字节一致；`.fig` 导入 `DROP_SHADOW` 时按 Figma 默认填充 `Some(false)` 或显式 `Some(true)`）。
   - 当 `!node.clip && effect.show_shadow_behind_node == Some(false) && node.has_visible_fill()` 时，`effective_shadow_paint_alpha` 恢复统一半透明填充的完整轮廓并在图形内部按 `1.0 - fill_coverage` 镂空投影；当 `showShadowBehindNode == Some(true)`、`clip == true` 或无可见填充时，投影正常保留在半透明区域后方。

3. **`.fig` 原生 `NOISE` 效果与逐效果 `blendMode` 合成（`scene.rs`、`fig.rs`、`renderer.rs`、`vector.wgsl`、`compositor.rs`、`vector.glsl`、`renderer.ts`）**
   - 在 `Effect` 上新增可选 `blend`（默认 `"normal"`，省略序列化）与 `noise: Option<NoiseParameters>`（支持 `monotone` / `duotone` / `multitone`、`density`、`noiseSize: [f64; 2]`、`secondaryColor`、`seed`），同步补齐 `PLUS_DARKER -> linear-burn`、`PLUS_LIGHTER -> plus-lighter` 及全量 Figma 混合模式映射。
   - `.fig` 的 `type == "NOISE"` 直接导入为可执行 `Effect { kind: "noise", ... }`（区分 `MULTITONE` 的 `e.opacity` 与 `MONOTONE`/`DUOTONE` 的 `e.color.a` 有效不透明度，自动提升 `schema_version >= 13`）。
   - CPU（`renderer.rs`）、原生 Metal/wgpu（`vector.wgsl` + `compositor.rs`）与 WebGPU/WebGL2（`vector.glsl` + `renderer.ts` + `compositor-modes.ts`）全链路支持单色/双色/多色噪点与 `shadow` / `inner-shadow` / `noise` 逐效果混合模式（含非 `normal` 外投影逆序独立背景合成）。

4. **`.fig` 多行截断 `maxLines`、混排 `textDecoration` 继承与非均匀 `GRID` 保真导入（`font.rs`、`fig.rs`、`fig/components.rs`、`import-fig-text.ts`、`import-fig.ts`）**
   - 混排文字装饰继承：当 `runs` 非空且节点声明顶层 `textDecoration`（`UNDERLINE` / `STRIKETHROUGH`）时，未显式设置 `textDecoration` 的 `styleOverrideTable` 片段与未覆盖的 `styleID == 0` 字符区间自动继承顶层装饰，显式 `"NONE"` 片段正确清除装饰。
   - 多行省略截断：`TextStyle` 新增 `max_lines: Option<u32>`（触发 `schema_version >= 37`），当 `textTruncation == "ENDING"` 时在 `font.rs` 的 `apply_ending_truncation` 中同时支持固定高度盒与 `HEIGHT` 自适应盒按 `maxLines` 行数截断并追加 `…`，完整保留底层可编辑 `node.text`。
   - 非均匀 `GRID` 保真降级：当 `stackMode == "GRID"` 含固定像素或非等比 `FLEX` 轨道（如 `1fr / 2fr`）时，不再抛出 `Err(layout_unsupported)` 中断整份 `.fig` 打开，而是完整保留子图层原始 `transform` 与尺寸并在 `nodeMetadata` 记录 `stackMode=GRID(non-uniform tracks retained with authored child geometry)`（缺省/损坏轨道仍严格拒绝）。

## 2. 验证命令与实测结果

### 2.1 Rust 内核与真实 Apple Metal GPU 对拍测试（`CARGO_BUILD_JOBS=4`）

- `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib fig::tests`：**85 passed; 0 failed**（含新增 `image_crop_transform_inverts_node_to_uv_and_renders_cropped_quadrant`、`show_shadow_behind_node_knocks_out_translucent_interior_only_when_false`、`noise_effects_and_per_effect_blend_modes_import_and_render`、`mixed_runs_inherit_base_text_decoration_and_preserve_explicit_none`、`max_lines_ending_truncation_clamps_lines_and_keeps_text_editable`）。
- `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test fig_interop_contract`：**30 passed; 0 failed**（含 `noise_and_grain.fig` 真实样本原生 `NOISE` 导入校验）。
- `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test fig_import_acceptance`：**11 passed; 0 failed**（含非均匀 `1fr / 2fr` `GRID` 子节点几何保留与损坏轨道拒绝校验）。
- `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --test vector_shader_parse`：**通过**。
- `CARGO_BUILD_JOBS=4 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests --test native figma_crop_shadow_behind_noise_and_effect_blends_match_cpu_on_real_gpu`：**1 passed; 0 failed**（真实 Metal GPU 与 CPU 渲染最大通道误差 `<= 2`）。

### 2.2 WASM 重建、Schema 契约与 20 张根级 Figma 参考图门禁

- `cd frontend/design-client && CARGO_BUILD_JOBS=4 bun run build:kernel`：WASM release 产物构建成功。
- `bun run typecheck`（`tsc --noEmit`）：**0 errors**。
- `bun run test:render-contracts`：**65 passed; 0 failed**。
- `bun run test:renderer-contracts`：**55 passed; 0 failed**。
- `bun run test:node-entries`：**130 passed; 0 failed**。
- `bun scripts/check-figma-root-references.ts`：**`"passed": true, "pass": 20`（20/20 全部通过，含 `shadow.png` 零回归）**。
- Vitest `.fig` 导入与 GPU 模式套件：
  - `src/import-fig-text.test.ts`（7/7）、`src/import-fig-layout.test.ts`（39/39）、`src/kernel/gpu/shadow-mode.test.ts`（1/1）全部通过；
  - `src/import-fig-fidelity.test.ts` 新增 `#1526` WASM 端到端像素断言与 `src/import-fig-capacity.test.ts`（含非均匀 `GRID`、`Figma Draw Playground` 8,908 节点及 `gold-preview.fig` 38,323 节点）全部通过。

## 3. 隔离边界确认

- 未修改 `Inspector.tsx`、`App.tsx`、`docs/verification/README.md`、`Cargo.lock` 或 `rust-toolchain.toml`，确保与并行 UI PR 零冲突。
