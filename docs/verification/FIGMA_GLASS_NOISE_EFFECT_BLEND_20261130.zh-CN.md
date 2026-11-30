# Figma 非矩形玻璃 Splay/堆叠光学、逐效果混合模式与三模式 NOISE 验证报告（2026-11-30）

## 1. 变更范围与前置基线

- **前置基线**：`origin/main` @ `fa3eec5adf2b02d31742a937371a453577705f6f`
- **关联议题**：`#1486`（Figma Glass 非矩形/平滑圆角 `splay` 与堆叠光学统一）、`#1487`（逐效果 `blendMode` 与结构化多模式 `NOISE` 渲染）
- **核心改动**：
  1. **非矩形/平滑圆角玻璃 `splay` 与堆叠不重算规则（`#1486`）**：
     - 在 `GlassMaterial`（`material.rs`、`vector.wgsl:materialGlass`、`vector.glsl:materialGlass`、`compositor.rs`、`renderer.ts`）中贯通 `splay`（`u(11).y`），使用 IEEE-754 RNE 算术实现与 `optics.rs` 一致的 `light_start = 0.35 * (1 - splay)` 高光扩散曲线；`splay == 0` 保持 0 ULP 位级恒等。
     - 扩展 `optics::next_glass_consumer` 与 `gpu.rs` `has_glass` 判定，使椭圆、平滑圆角矩形、多边形、星形、矢量路径等任意单叶玻璃图层堆叠时，底层玻璃在重叠区仅贡献普通填充/描边而不重复折射或磨砂。
  2. **逐效果混合模式 `Effect.blend`（`#1487`）**：
     - 在 `Effect`（`scene.rs`、`model.ts`、`node-input-descriptors.ts`）新增可选 `blend` 字段，并在 `.fig` 双端导入（`fig.rs`、`import-fig.ts`）中将 `DROP_SHADOW` / `INNER_SHADOW` 的非 `NORMAL` 混合模式映射为可执行字段（`FOREGROUND_BLUR` 等非混合类效果仍诚实保留 `effectBlendMode=` 回执）。
     - 在 CPU（4 采样相干 + 1 采样解析）、Rust GPU（Metal `wgpu`）、WebGPU 与 WebGL2 中统一实现内阴影逐效果混合及外阴影对父级背景板的逐像素真实混合（并在 `render-dependency.ts` 标记 `reason: 'backdrop'`，避免跨背景误复用缓存）。
  3. **结构化三模式 `NOISE`（`NoiseParameters`：`mono` / `duotone` / `multitone`）（`#1487`）**：
     - 支持 `mode`（单色/双色/多色）、`noiseSize`、`density`、`secondaryColor`、`secondaryOpacity` 与自定义 `Effect.blend`（默认 `soft-light`）；四端使用一致的 `f32` RNE 局部晶格坐标与哈希，同时保持 `.fig` 未标定源 `NOISE` 元数据回执契约不变。

## 2. 验证矩阵与实测结果

| 层级 | 命令 / 场景 | 结果 | 关键指标 |
| --- | --- | --- | --- |
| Rust 单元与光学契约 | `cargo test --locked -p futureox-design-kernel --test figma_glass_noise_blend --test optics --test glass --test fig_interop_contract` | PASS | 非矩形 `splay=0` 0 位差；堆叠椭圆玻璃与预期零误差；`.fig` 回执契约 100% 通过 |
| Apple Metal 真机对齐 | `cargo test --locked -p futureox-design-gpu --features hardware-tests --test glass_noise_blend_metal --test vector_shader_parse` | PASS | 浮点 RNE 层（`splay=0.75` 椭圆+平滑圆角堆叠、`multiply`/`screen` 外阴影 + `overlay` 内阴影、旋转 `mono`/`duotone`/`multitone` 噪点）CPU vs Metal **0 像素差 / 0 码差**；非色彩管理 `Rgba8Unorm` 硬件层 ≤1 LSB |
| WASM + 前端契约 | `bun run build:kernel && bun run typecheck`、Vitest 6 套件、`test:renderer-contracts`、`test:render-contracts`、`test:node-entries` | PASS | `tsc --noEmit` 0 错误；schema / MCP / 生命周期契约全部通过 |
| Figma 冻结像素基准 | `bun run test:figma-pixels` | PASS（0 回归） | `material-parameters` 23/23、`optics` 41/41、`optics-holdout` 8/8、`optics-world` 72/72、`optics-combined` 71/72（仅既有 `#1486` `OpticsQA-frost-1.5-1x`）全部 `match` |
| Electron + WebGPU 真机（`~/Downloads`） | `Figma-817-native-original.fig`、`Futureox QA V3000 Clean.fig`（3051 节点）、`117.sketch`（752 节点）全链路回归 | PASS | 3200% 缩放、反向滚轮平移、移动/旋转/缩放/属性编辑、撤销重做、SQLite 自动保存重开与跨页往返均 0 `pageErrors`，原文件 SHA-256 完全未改动 |

## 3. 未运行 / 既有基线边界说明

- `.fig` 二进制导入中的原始 `NOISE` 仍按 G4/G8 诚实保留于 `bindings.figNoiseEffects`（待 Figma 官方 `NOISE` 种子与采样表完成像素级标定后再接入自动转译）。
- `design-gpu` `tests/native.rs` 中与本 PR 无关的 4 项 Apple Metal 既有基线差异保持不变。
