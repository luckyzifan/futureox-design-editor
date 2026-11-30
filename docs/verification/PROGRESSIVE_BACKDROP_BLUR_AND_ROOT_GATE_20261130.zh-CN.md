# 渐进背景模糊闭环与 Figma 20 根参考 CPU 像素门禁，2026-11-30

基线 `d8ad121a3`（`origin/main`），隔离工作树分支 `feat/progressive-backdrop-blur-and-root-fidelity-gate`。本记录只声明本次实际执行的 Rust CPU 渲染/导入测试、Apple Metal 原生硬件 GPU 对拍、生产 WASM（`desktop-dev`）像素门禁、TypeScript 类型检查与 Vitest/Node 契约测试；未在本轮启动 Electron GUI 或采集外部官方 Figma/Sketch 桌面端实时窗口截图。

## 环境与产物指纹

- 系统与硬件：macOS 26.3 (`darwin-arm64`)，Apple M2 Pro，Apple Metal。
- 工具链：`cargo` / `rustc`（workspace locked），`node v24.12.0`，`bun`，`python3 design-studio/scripts/build-web.py --profile desktop-dev`。
- 构建产物校验哈希（测试运行期间）：
  - `public/kernel/design_kernel_bg.wasm`：`a932501328a99f8ed10448cf562421a886fa0ffe4df79a7de4bddbaaaa7d97d5`
  - `public/fonts/NotoSansSC.ttf`：`a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da`

## 修复与新增范围

### 1. Issue #320：渐进背景模糊（Uniform / Linear Progressive）端到端闭环

1. **GPU 默认 `analytic` 路径三盒高斯渐进核对齐（Mode 66）**：
   - `design-studio/crates/design-kernel/shaders/vector.wgsl` 与 `frontend/design-client/src/kernel/gpu/vector.glsl` 新增 `progressiveGaussian`（合成器模式 `66`，零 `var<private>` 全局数组，保持 `#1480` 的着色器模块隔离契约），用闭式三盒组合权重精确复现 CPU `effects::variable_endpoint_gaussian` 的局部 `sigma` 三盒高斯核，并用双单精度锚点拆分 `(p0_hi, p0_lo)` / `(p1_hi, p1_lo)` 消除大平移下的 `f32` 端点舍入漂移。
   - `design-studio/crates/design-gpu/src/compositor.rs`（`progressive_gaussian`）、`frontend/design-client/src/kernel/gpu/renderer.ts`（`analyticGaussianBackdrop`）、`compositor-modes.ts` 与 `progressive-backdrop-order.ts` 接入模式 `66`：SDR `figma` 继续走可分离字节帐篷核（模式 `65`），默认 `analytic` 浮点合成走三盒高斯渐进核（模式 `66`），色彩管理/裁剪浮点走双端点混合（模式 `46`）。
2. **CPU `figma` 纯穿透裁剪容器背景采样一致性**：
   - `design-studio/crates/design-kernel/src/raster.rs` 新增 `SampleMasks::intersect`，`renderer.rs`（`paint_node`）对无填充/无描边/无自身效果且 `opacity == 1` 的纯 `pass-through` 容器直接向子层透传底层 `targets` 与合成裁剪掩码（与 `compositor.rs`、`renderer.ts` 的纯穿透组不引入隔离语义一致），消除旋转背景模糊子层跨越裁剪框边界时在 CPU `figma` 路径误采样透明空洞的问题。
3. **检查器背景模糊卡饱和度控件与旧版 Schema 升级闭环**：
   - `frontend/design-client/src/BlurEffectPanel.tsx` 在 Figma 模式下对 `background-blur` 始终展示 `饱和度`（默认显示 `1`，未编辑时不写入 `colorControls` 以保持旧均匀文件字节级不变；编辑时在均匀与渐进模式下均初始化并更新 `colorControls.saturation`）。
   - `frontend/design-client/src/Inspector.tsx` 在 `BlurEffectPanel` 编辑回调中按需单调提升旧文档 `schemaVersion`（`gradientBlur`/`inactiveGradientBlur` → `>= 9`，`colorControls` → `>= 17`，`gaussian-blur`/`motion-blur` → `>= 18`，`zoom-blur` → `>= 19`），确保旧版均匀背景模糊 `.fd`（如 `schemaVersion = 4`）直接切换渐进或调整饱和度可通过校验并完整支持撤销/重做与 `.fd` 保存重开。
   - `frontend/design-client/src/model-feature-admission.test.mjs` 补齐图层模糊与背景模糊渐进字段在节点、停用缓存、共享样式、动画关键帧与组件实例覆盖上的 Schema 9 准入断言，以及背景模糊渐进 + `colorControls` 的 Schema 17 准入与图层模糊互斥拒绝断言。

### 2. Issue #1265：20 个根 Figma 参考 PNG 的仓库本地 CPU 像素门禁

- 新增 `frontend/design-client/scripts/check-figma-root-references.ts`（`bun run test:figma-root-references`）与 `frontend/design-client/src/figma-root-references.test.ts`：
  - 使用内置 Node `zlib.inflateSync` + PNG IHDR/CRC-32/SHA-256 严格校验，不依赖外部 Python/Pillow；任一参考图缺失、越界软链、未登记 PNG、尺寸或哈希不符均显式失败（退出码 `1`）。
  - **11 个精确零差根参考**（含 `rectangle`、`pass-through`、`rotated-curve`）强制 `differentPixels === 0` 且 `maxChannelDelta === 0`。
  - **5 个 `#1265` 1–3 码舍入差异根参考**（`group-blur`、`group-inner-shadow`、`group-shadow`、`pass-through-blur`、`large-nested`）显式绑定逐用例像素数与通道差上界，不再无票静默忽略。
  - **4 个既有在册问题根参考**（`backdrop-blur` → `#179`，`layer-blur` / `blur-radii` → `#282`，`shadow` → `#284`）显式标注归属 issue 类别 `tracked-open-issue` 并锁定当前基线上界，不扩大 `#179`/`#282`/`#284` 的零差宣称范围。

| 根参考用例 | 尺寸 | 实测差异像素 / 总像素 | 实测最大通道差 | 门禁分类与归属 | 参考 PNG SHA-256 前缀 | 实测 RGBA SHA-256 前缀 |
| --- | --- | ---: | ---: | --- | --- | --- |
| `alpha-curve`、`coverage-overlap`、`coverage-overlap-2x`、`curve`、`isolated-opacity`、`mask-outside`、`mask-overlap`、`pass-through`、`pass-through-opacity`、`rectangle`、`rotated-curve`（共 11 例） | 128×128 至 768×256 | `0` | `0` | `exact`（严格 0 差） | 与 `cases.json` 一致 | 精确匹配 |
| `group-blur` | 128×128 | `2,423 / 16,384` | `2` | `bounded-rounding` (`#1265`) | `d283f2529f49a946…` | `91c361a8944b0209…` |
| `group-inner-shadow` | 128×128 | `646 / 16,384` | `1` | `bounded-rounding` (`#1265`) | `99009e13d09b2630…` | `9350927fac10a2f9…` |
| `group-shadow` | 128×128 | `509 / 16,384` | `3` | `bounded-rounding` (`#1265`) | `498dd9938ff542f6…` | `a6d866a158931e56…` |
| `pass-through-blur` | 128×128 | `3,535 / 16,384` | `2` | `bounded-rounding` (`#1265`) | `243e28c28288d349…` | `0a30577e787d2759…` |
| `large-nested` | 1024×768 | `34,683 / 786,432` | `2` | `bounded-rounding` (`#1265`) | `b2d88ddb3045f91f…` | `8814eafcf78b0255…` |
| `backdrop-blur` | 128×128 | `3,795 / 16,384` | `4` | `tracked-open-issue` (`#179`) | `1a957889f9e36d84…` | `36a59abd7fdd12fc…` |
| `layer-blur` | 128×128 | `1,665 / 16,384` | `1` | `tracked-open-issue` (`#282`) | `cb58bf174ad8f0d1…` | `3010ea49dc6c7a01…` |
| `blur-radii` | 512×128 | `11,238 / 65,536` | `2` | `tracked-open-issue` (`#282`) | `1c9b48593e5c0405…` | `c64a7c3aa5a75e16…` |
| `shadow` | 128×128 | `307 / 16,384` | `1` | `tracked-open-issue` (`#284`) | `40ba48ba82e27967…` | `6b49319c86f3c0fa…` |

## 执行命令与实测结果

```bash
# 1. Rust 内核与 Apple Metal 原生硬件 GPU 对拍
cd design-studio
cargo test --locked -p futureox-design-kernel --lib gradient_blur -- --test-threads=2
cargo test --locked -p futureox-design-kernel --test progressive_background_blur --test sketch_blur_import --test figma_glass_appearance --test coherence --test blur -- --test-threads=2
cargo test --locked -p futureox-design-gpu --features hardware-tests --test vector_shader_parse -- --test-threads=1
cargo test --locked -p futureox-design-gpu --features hardware-tests --test native progressive_background_blur_matches_the_cpu_on_the_device -- --exact --nocapture --test-threads=1

# 2. 生产 WASM 重建与前端门禁
cd ..
python3 design-studio/scripts/build-web.py --profile desktop-dev
cd frontend/design-client
bun run typecheck
bun run test:figma-root-references
bun run test:figma-pixels
bun run test:node-entries
bun run test:render-contracts
bun run test:renderer-contracts
./node_modules/.bin/vitest run --maxWorkers=2 \
  src/blur-canvas-edit.test.tsx \
  src/figma-root-references.test.ts \
  src/import-fig-progressive-blur.test.ts \
  src/kernel/gpu/progressive-background-mode.test.ts \
  src/kernel/gpu/shader-module-isolation.test.ts \
  src/kernel/gpu/display-arithmetic.test.ts \
  src/kernel/interaction-patch-transforms.test.ts \
  src/kernel-adaptation.test.ts \
  src/cpu-incremental.test.ts
```

- `futureox-design-kernel`（`gradient_blur`、`progressive_background_blur` 11 项、`sketch_blur_import`、`figma_glass_appearance`、`coherence`、`blur`）：**全部通过（0 失败）**。
- `futureox-design-gpu`（`vector_shader_parse` Naga 校验 `AddressSpace::Private == 0`，以及 Apple Metal 硬件 `progressive_background_blur_matches_the_cpu_on_the_device` 覆盖 `analytic` 与 `figma` 条纹圆角透镜、饱和度、旋转裁剪组与均匀/渐进对比）：**全部通过（最大通道差 `<= 1`，0 失败）**。
- `bun run typecheck`：**通过（0 错误）**。
- `bun run test:figma-root-references`：**20 / 20 通过**（`exactZeroDiff: 11`、`boundedRounding: 5`、`trackedOpenIssue: 4`、异常计数全 `0`，退出码 `0`）。
- `bun run test:figma-pixels` 全量 27 参考包非退化核验：`match: 339`、`different: 57`、`missing: 7`（既有未落地文字模板）、`invalid: 0`、`uncomparable: 150`、`render-error: 0`、`uniqueComparisons: 247`，与修改前 `d8ad121a3` 基线逐项完全一致（207 个严格 0 差唯一比较零退化）。
- `bun run test:node-entries`（130 项）、`test:render-contracts`（65 项）、`test:renderer-contracts`（55 项）、`progressive-backdrop-order.test.mjs`（3 项）：**全部通过（0 失败）**。
- Vitest 9 个目标测试文件：**57 / 57 全部通过（0 失败）**。

## 明确未运行边界（`NOT_RUN`）

- Electron 桌面端真实窗口 GUI 回归（`check-real-canvas-regression.mjs`）：`NOT_RUN`。
- Linux / Windows 原生 Vulkan / D3D12 硬件后端：`NOT_RUN`。
- 官方 Figma / Sketch Barcelona 桌面端新导出渐进背景模糊原件的外部逐像素对拍：`NOT_RUN`（本轮验证基于仓库内冻结参考集、Rust CPU、生产 WASM 与 Apple Metal 硬件 GPU）。
