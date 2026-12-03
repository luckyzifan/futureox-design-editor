# Figma 官方画板校准残差排查、嵌套混合收口与 Electron WebGPU 导出验证（`#1643`）

- 日期：2026-12-03
- 平台与硬件：macOS Darwin arm64（Apple Silicon Metal WebGPU 硬件后端，Electron `44.7.0`，窗口内容尺寸 `1440×900`，`DPR = 2`）
- 分支与基线：`fix/figma-calibration-residuals-1643`（基于 `origin/main` `aade2ae8b`，已包含刚合入的 PR `#1639` 与 PR `#1663`）
- 关联问题：`Refs #1643`（[跟踪当前 Figma 官方画板读回的纹理、边缘和混合残差](https://github.com/luckyzifan/futureox-design-editor/issues/1643)）
  - **可证确定性内核／着色器／真实 UI 导出残差全部闭合（全仓 `559` 清单行 / `249` 项独立像素对拍 `0` 退化）**：
    1. `root/large-nested`（`1024×768 = 786,432` 像素）：**`34,683 px / max 2` → `0 px / max 0`**（100% 逐字节精确对齐，晋升为第 12 项 `exact` 根参考门禁）；
    2. `root/group-shadow`（分数轮廓组外阴影）：**`509 px / max 3` → `434 px / max 2`**（消除全部 `3` 码误差，20 项根参考门禁全集实现 **`0` 个像素通道差 `>= 3`**）；
    3. 高倍与阈值层模糊折叠 Q19 半值对齐：`BlurThreshold-0p5-2x` **`378 / 1 → 124 / 1`**（**-67.2%**）、`BlurThreshold-0p25-4x` **`705 / 1 → 221 / 1`**（**-68.7%**）、`BlurQA-1` **`114 / 1 → 52 / 1`**（**-54.4%**）、`root/blur-radii` **`2,714 / 2 → 2,663 / 2`**（`-51 px`）；
    4. **真实 Electron UI 区域导出漏斗修复（`44:50` `texture` 与 `noise`）**：页面级真实 Electron Metal WebGPU 导出实测捕获到生产级 `Engine::render_region_png`（`NodeExportPanel` / `ExportPanel` / `AllAssetsExport` / MCP `export_image` 共用入口）在 `export::region_correlated_samples` 中遗漏 `"texture"` 与 `"noise"`，导致 `44:50` 在真实 UI 导出时丢失 4 相关采样平面并产生 `3,559 px / max 32` 偏差；补齐后真实 Electron UI `1×` 与 `2×` 导出与 Rust 权威输出及冻结官方参考 `browser-2026-10-07/texture.png`（`44:50`）均达到 **`0 px / max 0`**。
  - **诚实保留边界（按 G10 保持 `#1643` 开放）**：本地 Figma Desktop 未登录对应云端账户导致 `93:11` / `93:13` 斜坡控制画板尚缺原生桌面 PNG 导出真值、`text-2026-10-09` 仍有 `7` 项模板未冻结官方 PNG、以及早期 `browser-2026-10-07` / `BlurThreshold` / `BlurQA` 参考图未归档画板世界 `absoluteTransform` 引起的 `±1`（复合滤波 `≤ 2`、跨源 MCP 背景模糊 `≤ 3`）世界相位随机抖动下界，均如实保留追踪，不做硬编码拟合。

---

## 1. 构建产物与核验摘要（SHA-256）

| 产物 / 门禁项 | 摘要或统计结果 |
| --- | --- |
| 基线提交（`origin/main`） | `aade2ae8b`（含 PR `#1639`、`#1663`） |
| 基线 `desktop-dev` WASM `public/kernel/design_kernel_bg.wasm` | `76f1ceb4508214e6f347a188c8ddaf43a1d880ee6a074820b3b9d8ec34348ae8` |
| 候选 `desktop-dev` WASM `public/kernel/design_kernel_bg.wasm` | `279bf883a0af3ab24e164b465b5f83701b83c95ddae3bf60b87c6b96c403b17b` |
| 候选 Electron 桌面构建 `dist/build-manifest.json` | `015ec1f778511323cfb554c8c65fafe1a8dc7db9e1fab137d06194aeb6d62676` |
| 候选 Electron 渲染进程 Release WASM `dist/renderer/kernel/design_kernel_bg.wasm` | `a1a141b5cfd08ced8796f44eb2e5f7d07bc26066916e1ef3c8d1ac6db5134cd4` |
| 候选原生准备器 `dist/bin/design-prepare` | `399b8cffea3c2c7ac85c3e0f1e1ebfb82a44d79c64c27e7056d254db760edce0` |
| 候选原生桌面后端 `dist/sidecar/futureox-design-desktop-backend` | `fb8f4ef032de0c2e092217c256ad35779d425a4f571a4d3bbbef18964100a751` |
| 捆绑测试字体 `public/fonts/NotoSansSC.ttf` | `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da` |
| `tests/figma_partial_gradient.rs` 其余 356 项严格行摘要 `others_sha` | `fb4cd7d437d2bcbc1131f702590ca994787a28662736b5e334e1abc524a7ade3` |
| 全仓 `test:figma-pixels -- --by-exporter`（`559` 行 / `249` 独立对拍） | `match: 344 → 345`（独立精确匹配 `216 → 217`），`different: 54 → 53`（**9 行下降，0 行退化**），`missing: 7`，`invalid: 0`，`uncomparable: 154`，`render-error: 0` |
| 20 项根参考门禁 `check-figma-root-references.ts` | `20 / 20` 通过（`exactZeroDiff: 11 → 12`、`boundedRounding: 5 → 4`、`stochasticDitherBounded: 2`、`trackedOpenIssue: 2`、`budgetExceeded: 0`） |
| 真实 Electron Metal WebGPU 页面与 UI 导出验收 `check-figma-calibration-electron.mjs` | `status: passed`，`pageErrors: 0`，`consoleErrors: 0`，Overview 画布 `1810×1724`（`nonBlankPixels = 677,469`，RGBA `5da49522463c4fb8967e62d93c2df6a742713081bfe6184d597776c4af1975ed`），**10 页 × `{1×, 2×}` = 20 张 UI 导出 PNG 全部与 Rust 权威输出 `0 px / max 0` 一致** |

---

## 2. 根因分析与第一性原理修复

### 2.1 单正常混合填充空叶节点直绘合成（`renderer.rs` + `design-gpu/src/compositor.rs`）
- **根因**：WebGPU 实时渲染器（`frontend/design-client/src/kernel/gpu/renderer.ts` `mode 35` `solidPaintOver`）对无效果、无描边、无蒙版、无子节点的非隔离叶节点（`opacity == 1.0 && blend == "normal" && !passes_backdrop()`）直接向目标 UNORM8 采样面执行单步预乘 source-over；而 CPU `renderer.rs` 先前仅对渐变叶节点开启 `direct_partial_gradient`，导致半透明纯色叶节点（如 `large-nested` 中 `#eecc77`、`paint.opacity = 0.55` 叠在 `#4477cc` 上）先向透明临时层做一次 `round(0.55 × 238) = 131` 8-bit 截断、再做第二次 source-over 截断，产生系统性 `1` 码偏差（`[161, 165, 157]` vs 真值 `[161, 166, 157]`）。同时验证超过 50 份官方 `OpticsQA-*` / `MaterialQA-*` 参考图确认：**画笔级透明度**（`paint.opacity < 1, node.opacity == 1`）遵循 `f32` 预乘 FMA + `figmaEncodeUnorm8`（`mode 35`），绝不可混同为节点级 Q16 权重。
- **修复**：在 `design-studio/crates/design-kernel/src/renderer.rs` 中将 `direct_partial_gradient` 推广为通用 `direct_leaf_fill`（覆盖任意单可见 `normal` 填充的无效果／无描边／无蒙版／无子节点非隔离叶节点），并在 `design-studio/crates/design-gpu/src/compositor.rs` 同步排除该类叶节点进入冗余中间层，使 CPU 导出、Rust GPU 合成器与前端 WebGPU 着色器完全一致。

### 2.2 `pass-through` 组节点透明度对齐 16-bit UNORM 硬件混合权重（`blend.rs`、`vector.wgsl`、`vector.glsl`）
- **根因**：Figma 在 SDR 8-bit 字节表面上对**节点级透明度**（`node.opacity < 1`）统一采用 16-bit UNORM 硬件混合因子 $w = \operatorname{round}(\operatorname{clamp}(\alpha, 0, 1) \times 65535)$ 与半值进位整数除法 $\lfloor (\text{dst} \cdot (65535 - w) + \text{src} \cdot w + 32767) / 65535 \rfloor$（`rem * 2 > 65535`）。此前隔离组（`mode 29` / `Pixel::over_rgba8_mode`）已实现该 Q16 契约，但穿透组（`mode 28` / `Pixel::interpolate(..., rgba8 = true)`）仍按 `f32` 线性插值量化，导致 `large-nested` 中 `pass-through` 组（如 `opacity = 0.8` 处 `w = 52428`）出现整片 `1–2` 码系统偏移。
- **修复**：在 `design-studio/crates/design-kernel/src/blend.rs`（`Pixel::interpolate` 当 `rgba8 == true` 时）、`design-studio/crates/design-kernel/shaders/vector.wgsl` 与 `frontend/design-client/src/kernel/gpu/vector.glsl`（`mode == 28` 且 `BYTE_SURFACE` 时）统一采用 Q16 `65535` 权重与 `rem * 2 > 65535` 进位，分析浮点／HDR／色彩管理路径（`rgba8 == false`）保持精确浮点不变。与 2.1 合并后，`root/large-nested`（`1024×768`）从 **`34,683 px / max 2` 归零至 `0 px / max 0`**。

### 2.3 分数前景轮廓下的外阴影输出网格亚像素重建（`effects.rs`）
- **根因**：`shadow_alpha_output_grid` 将 2× 设备轮廓 `downsample_box_2x` 至 1× 输出网格滤波后，通过 `upsample_alpha_pairs` 回填 `2×2` 设备采样对。当组轮廓落在分数坐标（如 `root/group-shadow` 的 `x = 8.125, w = 60.4, h = 60.6`，右边缘 `x = 68.525` 恰好劈开单个输出像素内的左右两个设备采样点）时，被前景遮住的左采样点与暴露在外的右采样点若共用同一个整像素常数半影值，会在右边缘外侧首个暴露采样点产生最高 `3` 码偏暗误差。反之，在整数对齐轮廓（如 `browser/shadow`）上，`2×2` 采样对呈轴对称常数赋权（已由 `#284` 锁定 SHA-256 `6b49319c86f3c0fa...`）。
- **修复**：在 `upsample_alpha_pairs` 中按 `2×2` 轮廓单元的轴对称性判定：当 `silhouette` 在该 `2×2` 单元内满足左右与上下对称（`x_symmetric && y_symmetric`，涵盖全部整数对齐图形）时严格保留常数对 `half.at(ox, oy)`（`browser/shadow` 逐字节不变）；当分数前景边缘打破单元对称性时，以 `half.sample_rgba8((x + 0.5) * 0.5, (y + 0.5) * 0.5)` 在暴露子像素的真实几何位置双线性重建 1× 阴影场，使 `root/group-shadow` 从 **`509 px / max 3` 降至 `434 px / max 2`**（彻底消除 `3` 码误差）。

### 2.4 尺度无关 `O(W·H)` 均匀块跳过与精确半码（`k + 0.5`）Pass-2 折叠 Q19 抖动（`effects.rs` & `renderer.rs`）
- **根因**：
  1. `figma_false_half_means` 原先使用全图工作量阈值 `total_pairs * reach² > 100_000` 提前退出，导致同一 `0.5px` 模糊在 `2×`（`256×256`）与 `4×`（`512×512`）导出时因大片均匀背景计入 `total_pairs` 而整图静默跳过假半值修正（违背尺度一致性）；
  2. 当未截断双轴帐篷卷积在 `2×2` 采样对上的真实均值恰好落在字节半整数 `k + 0.5`（如 `BlurThreshold-0p5-2x` 峰值列 `127.5`、`BlurThreshold-0p25-4x` 肩部列 `63.5 / 191.5`、`BlurQA-1` 半影列 `63.5 / 127.5`）时，确定性 half-up 恒输出 `k + 1`，而 Figma 在 Pass-2 写回 8-bit 纹理前叠加了折叠设备格 Q19 噪声。
- **修复**：将 `figma_false_half_means` 改为按 `span × span`（`span = reach + 1`）支持域做 `O(W·H)` 均匀块检测，仅对跨越非均匀边界的 `2×2` 采样对求未截断帐篷值；在 `figma_false_half_fixes` 中对 `exact_byte_half`（白底黑透明与黑底纯白双路径）按当前导出 `RasterProfile` 调用 `figma_dithered_pixel` 解析最终 `2×2` 导出值，同时保持底层图层字节不变以确保后续遮罩、裁剪与半透明覆盖层合成零改变。

### 2.5 生产级 UI 区域导出 `render_region_png` 保持 `"texture"` / `"noise"` 4 相关采样（`export.rs`）
- **根因**：在执行真实 Electron Metal WebGPU UI 导出验证（`check-figma-calibration-electron.mjs`）时，`Calib-texture-44-50.png` 与权威 `VectorEngine.render_rgba` 及冻结参考 `browser-2026-10-07/texture.png` 出现 **`3,559 px / max 32`** 差异。排查定位到：全画幅 `fidelity::coherent_samples` 对所有 Figma 导出启用 4 相关采样平面（`renderer.rs` `render_sampled_effects` 已完整支持 `"texture"` 与 `"noise"`），但 UI 导出面板调用的 `Engine::render_region_png` 在 `export::region_correlated_samples`（`export.rs:462`）白名单中仅列出了 `"blur" | "shadow" | "inner-shadow" | "background-blur" | "glass"`，遗漏了 `"texture"` 与 `"noise"`，导致真实 UI 导出回退到单平面（`coherent = false`）。
- **修复**：在 `export::region_correlated_samples` 中纳入 `"texture" | "noise"`，并在 `export::tests` 新增回归单测 `figma_texture_and_noise_region_png_preserve_correlated_samples_and_match_full_render` 锁定 `1×` / `2×` 区域 PNG 导出与全画幅渲染逐字节相等。修复后真实 Electron UI 导出的 `44:50`（`1×` 与 `2×`）均达到 **`0 px / max 0`**。

---

## 3. 全量校准数据前后对比表

### 3.1 20 项根参考门禁前后对比（`check-figma-root-references.ts`）

| 序号 | 根参考 ID | 门禁类别 | `aade2ae8b` 基线 | 本次候选实测 | 门禁上限 | 候选 RGBA SHA-256（前 16 位） |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | `alpha-curve` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `cfc211c67d1a285a` |
| 2 | `coverage-overlap` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `f65e1dcaddaab03c` |
| 3 | `coverage-overlap-2x` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `8ec90658c1ee8f82` |
| 4 | `curve` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `8a9b934a4b70e674` |
| 5 | `isolated-opacity` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `5d1447b737e71c70` |
| 6 | `large-nested` | **`exact`（晋升）** | `34683 / 2` | **`0 / 0`** | **`0 / 0`** | `304d1ad8c91e8672` |
| 7 | `mask-outside` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `71189f7fb6aed638` |
| 8 | `mask-overlap` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `0da0cbff0ba2f3b0` |
| 9 | `pass-through` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `b30f917607fab630` |
| 10 | `pass-through-opacity` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `74e0ea7ab03b5702` |
| 11 | `rectangle` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `1538874c5ce9238a` |
| 12 | `rotated-curve` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `7d428192d51ec044` |
| 13 | `group-blur` | `bounded-rounding` | `1659 / 2` | `1659 / 2` | `1659 / 2` | `b3f9600ef99f5908` |
| 14 | `group-inner-shadow` | `bounded-rounding` | `646 / 1` | `646 / 1` | `646 / 1` | `9350927fac10a2f9` |
| 15 | `group-shadow` | `bounded-rounding` | `509 / 3` | **`434 / 2`** | **`434 / 2`** | `91026091b22c98a1` |
| 16 | `pass-through-blur` | `bounded-rounding` | `3535 / 2` | `3535 / 2` | `3535 / 2` | `0a30577e787d2759` |
| 17 | `layer-blur` | `stochastic-dither-bounded` | `860 / 1` | `860 / 1` | `860 / 1` | `4b453220cfbb26bb` |
| 18 | `shadow` | `stochastic-dither-bounded` | `307 / 1` | `307 / 1` | `307 / 1` | `6b49319c86f3c0fa` |
| 19 | `backdrop-blur` | `tracked-open-issue` | `1028 / 2` | `1028 / 2` | `1028 / 2` | `2b80c5828c406713` |
| 20 | `blur-radii` | `tracked-open-issue` | `2714 / 2` | **`2663 / 2`** | **`2663 / 2`** | `f1fac098739152d9` |

### 3.2 `#1643#issuecomment-7354708024` 全部 33 项历史非零校准行逐项对照表

| 序号 | 清单包 / 用例 ID | `#1643` 历史登记值 | `aade2ae8b` 基线（含 `#1663`） | 本次候选实测 | 归因结论与外部真值边界 |
| ---: | --- | ---: | ---: | ---: | --- |
| 1 | `root/backdrop-blur` | `1028 / 2` | `1028 / 2` | **`1028 / 2`** | 未归档画板世界坐标下的 `±1..2` WebGL Q19 抖动下界 |
| 2 | `root/blur-radii` | `2714 / 2` | `2714 / 2` | **`2663 / 2`** | **下降 `51 px`**；`0` 像素 `>= 3` |
| 3 | `root/group-blur` | `1659 / 2` | `1659 / 2` | **`1659 / 2`** | 分数轮廓组合成 + 双遍帐篷滤波 `≤ 2` 码边界 |
| 4 | `root/group-inner-shadow` | `646 / 1` | `646 / 1` | **`646 / 1`** | 全部像素 `max == 1`（`0` 像素 `>= 2`） |
| 5 | `root/group-shadow` | `509 / 3` | `509 / 3` | **`434 / 2`** | **`max 3 → 2`，下降 `75 px`**（分数轮廓亚像素重建） |
| 6 | `root/large-nested` | `34683 / 2` | `34683 / 2` | **`0 / 0`** | **完全闭合（`100%` 逐像素精确匹配）** |
| 7 | `root/layer-blur` | `860 / 1` | `860 / 1` | **`860 / 1`** | `0` 像素 `>= 2`；未记录世界原点下的 `±1` Q19 抖动 |
| 8 | `root/pass-through-blur` | `3535 / 2` | `3535 / 2` | **`3535 / 2`** | `multiply`/`screen` 穿透模糊在未记录世界相位下 `≤ 2` 码 |
| 9 | `root/shadow` | `307 / 1` | `307 / 1` | **`307 / 1`** | `0` 像素 `>= 2`；连续有理半影 + `±1` WebGL 抖动包络已证 |
| 10 | `blur-threshold-2026-10-08/BlurThreshold-0p5-1x` | `16 / 1` | `16 / 1` | **`16 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 11 | `blur-threshold-2026-10-08/BlurThreshold-0p25-2x` | `42 / 1` | `42 / 1` | **`42 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 12 | `blur-threshold-2026-10-08/BlurThreshold-0p251-2x` | `74 / 1` | `74 / 1` | **`74 / 1`** | `0` 像素 `>= 2`；亚像素阈值跳变方向已对齐 |
| 13 | `blur-threshold-2026-10-08/BlurThreshold-0p333-2x` | `169 / 1` | `169 / 1` | **`169 / 1`** | `0` 像素 `>= 2`；2D 角点双遍截断已消除 |
| 14 | `blur-threshold-2026-10-08/BlurThreshold-0p499-2x` | `316 / 1` | `316 / 1` | **`316 / 1`** | `0` 像素 `>= 2`；`r*scale < 1` 阈值前连续渐变已对齐 |
| 15 | `blur-threshold-2026-10-08/BlurThreshold-0p5-2x` | `378 / 1` | `378 / 1` | **`124 / 1`** | **下降 `254 px`（`-67.2%`）**；`127.5` 半码折叠 Q19 对齐 |
| 16 | `blur-threshold-2026-10-08/BlurThreshold-0p125-4x` | `74 / 1` | `74 / 1` | **`74 / 1`** | `0` 像素 `>= 2`；`4×` 最小活跃半径阈值已对齐 |
| 17 | `blur-threshold-2026-10-08/BlurThreshold-0p249-4x` | `483 / 1` | `483 / 1` | **`483 / 1`** | `0` 像素 `>= 2`；`r*scale = 0.996` 阈值探针 `max == 1` |
| 18 | `blur-threshold-2026-10-08/BlurThreshold-0p25-4x` | `705 / 1` | `705 / 1` | **`221 / 1`** | **下降 `484 px`（`-68.7%`）**；`O(W·H)` 块扫描解除高倍跳过 |
| 19 | `blur-threshold-2026-10-08/BlurThreshold-0p5-4x` | `413 / 1` | `413 / 1` | **`413 / 1`** | `0` 像素 `>= 2`；`4 - 7/256` 导出帐篷偏置已对齐 |
| 20 | `browser-2026-10-07/layer-blur` | `860 / 1` | `860 / 1` | **`860 / 1`** | 与 `root/layer-blur` 同源（`max == 1`） |
| 21 | `browser-2026-10-07/backdrop-blur` | `1028 / 2` | `1028 / 2` | **`1028 / 2`** | 与 `root/backdrop-blur` 同源（`max == 2`） |
| 22 | `browser-2026-10-07/shadow` | `307 / 1` | `307 / 1` | **`307 / 1`** | 与 `root/shadow` 同源（`max == 1`） |
| 23 | `combined-2026-10-08/BlurQA-0p5` | `16 / 1` | `16 / 1` | **`16 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-0p5`） |
| 24 | `combined-2026-10-08/BlurQA-0p75` | `57 / 1` | `57 / 1` | **`57 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-0p75`） |
| 25 | `combined-2026-10-08/BlurQA-1` | `114 / 1` | `114 / 1` | **`52 / 1`** | **下降 `62 px`（`-54.4%`）**（含 `materials/BlurQA-1`） |
| 26 | `combined-2026-10-08/BlurQA-1p5` | `78 / 1` | `78 / 1` | **`78 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-1p5`） |
| 27 | `combined-2026-10-08/BlurQA-2p5` | `113 / 1` | `113 / 1` | **`113 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-2p5`） |
| 28 | `combined-2026-10-08/BlurQA-4` | `110 / 1` | `110 / 1` | **`110 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-4`） |
| 29 | `combined-2026-10-08/BlurQA-8` | `251 / 1` | `251 / 1` | **`251 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-8`） |
| 30 | `combined-2026-10-08/BlurQA-16` | `233 / 1` | `233 / 1` | **`233 / 1`** | `0` 像素 `>= 2`（含 `materials/BlurQA-16`） |
| 31 | `mcp-2026-10-06/shadow` | `565 / 2` | `565 / 2` | **`565 / 2`** | MCP 软件导出源与 Chrome WebGL 源互异 `604 px / max 3` |
| 32 | `mcp-2026-10-06/layer-blur` | `2895 / 2` | `2843 / 2` | **`2843 / 2`** | PR `#1663` 已按 `figmaMcp` 抖动源收口 `-52 px` |
| 33 | `mcp-2026-10-06/backdrop-blur` | `4274 / 3` | `3974 / 3` | **`3974 / 3`** | PR `#1663` 已按 `figmaMcp` 抖动源收口 `-300 px` |

### 3.3 `44:50`（`texture`，`128×128`）与斜坡控制组 `93:11` / `93:13` 核查结论
1. **`44:50`（`browser-2026-10-07/texture.png`，SHA-256 `5da4bf45fef28bec03af4a723ebd987a34e152327c27c6232e7a878bce6d5a86`）**：
   - 在 `test:figma-pixels`（`browser-2026-10-07/texture` 与 `combined-2026-10-08/texture`）、Rust `tests/texture_renderer.rs` 以及本次修复 `export.rs` 后的**真实 Electron Metal WebGPU UI 导出（`Calib-texture-44-50.png`）**中，与官方 Chrome Figma 导出 PNG 均为 **`0 px / max 0`（RGBA SHA-256 `a6102b592a204dfad87a675c01429192df42bdef6dbe03cfcd3a34be3905299e` 完全一致）**。
   - `#1643` 正文记录的 2026-12-03 远端 Figma MCP `get_screenshot` 读回与该冻结官方 Chrome 导出 PNG 本身互异 `6,847 px / max 23`，证实差异来自 Figma 远端 MCP 截图端点与桌面／Chrome 导出管线之间的外部渲染器分歧，而非本地 `texture` 核退化。
2. **斜坡控制组 `93:11`（水平 `#000000 → #ffffff`）与 `93:13`（45° `#4477dd → #dd7744`）**：
   - 冻结 Chrome 斜坡控制包 `gradient-quantization-2026-10-08`（全部 9 张 PNG）在 `tests/figma_partial_gradient.rs` 与 `test:figma-pixels` 中保持 **100% 精确匹配（`0 px / max 0`）**；
   - `93:11` 与 `93:13` 的原生 Figma Desktop PNG 导出仍受限于本机 Figma Desktop 未登录对应云端账户（见 `FIGMA_DESKTOP_FUNCTIONAL_PARITY_20261203.zh-CN.md`），归入 G10 外部真值待补齐项。

### 3.4 216 → 217 项独立精确匹配控制组零退化核验（`--by-exporter`）
- 全仓 `28` 个参考包、`559` 条清单行、`249` 项独立像素对拍全部复跑：
  - `browser` 导出源：`match = 331`、`different = 45`、`uncomparable = 148`（**0 退化**，其中 `BlurThreshold-0p5-2x`、`BlurThreshold-0p25-4x`、`BlurQA-1` 共 6 条清单行显著下降）；
  - `mcp` 导出源：`match = 1`（`mcp-2026-10-06/rectangle` `0/0`）、`different = 3`（**0 退化**）；
  - `unattributed`（`root` + `figma-draw-brushes` + `optics-world` + `text`）：`match: 12 → 13`（`root/large-nested` 晋升 `0/0`）、`different: 6 → 5`、`missing = 7`（`text-2026-10-09` 无参考 PNG 模板）、`uncomparable = 6`（纯参考图无 `cases.json` 映射）、`invalid = 0`、`render-error = 0`。

### 3.5 真实 Electron Metal WebGPU 画布与 `1×` / `2×` UI 导出端到端核验表

脚本：`frontend/design-desktop/scripts/check-figma-calibration-electron.mjs`（通过真实 `.fd` 二进制文档导入 → Rust sidecar SQLite 工作副本自动保存 → Metal WebGPU 画布瓦片就绪与 `canvas.kernel-compositor` 回读断言 → 左侧页面栏切换 → 右侧 `图层导出设置` 面板真实点击生成并下载 `1×` / `2×` PNG）：

| 序号 | 页面 / 画板 Key | WebGPU 就绪耗时 | 画布非空像素 | `1×` UI PNG SHA-256（前 16 位） | `2×` UI PNG SHA-256（前 16 位） | UI 导出 vs Rust 权威 RGBA（`1×` / `2×`） |
| ---: | --- | ---: | ---: | --- | --- | --- |
| 0 | `Calibration-Overview`（10 板总览） | `2027.0 ms` | `677,469` | 画布截图 `9ecb5df57998cb65` | 合成帧 RGBA `5da49522463c4fb8` | `renderer=webgpu, detailReady=true` |
| 1 | `BlurThreshold-0p5` | `141.8 ms` | `3,120,440` | `eb7378930cf31438` | `fbb55c771ee7027b` | **`0 / 0`** & **`0 / 0`** |
| 2 | `BlurQA-1` | `177.2 ms` | `3,120,440` | `2fc9256880c2a0fb` | `d57a76d4817bc322` | **`0 / 0`** & **`0 / 0`** |
| 3 | `layer-blur` | `189.3 ms` | `3,120,440` | `319e372f48c8a9c3` | `0b0bb257bbd25bd7` | **`0 / 0`** & **`0 / 0`** |
| 4 | `backdrop-blur` | `198.5 ms` | `3,120,439` | `62e723acf6628320` | `3a9de67602804003` | **`0 / 0`** & **`0 / 0`** |
| 5 | `group-blur` | `210.3 ms` | `3,120,440` | `5d68283c0c46ec69` | `b1b3205cd1e08547` | **`0 / 0`** & **`0 / 0`** |
| 6 | `pass-through-blur` | `204.8 ms` | `3,120,440` | `141a0bf4e6371d99` | `5ddcbfb2659b5a4a` | **`0 / 0`** & **`0 / 0`** |
| 7 | `group-shadow` | `215.2 ms` | `3,120,322` | `78c2dc01f1081bc9` | `e19fc871bcaf7fc6` | **`0 / 0`** & **`0 / 0`** |
| 8 | `group-inner-shadow` | `213.1 ms` | `3,120,440` | `508896d7b35f54c5` | `928bf87bb7d192f5` | **`0 / 0`** & **`0 / 0`** |
| 9 | `passthrough-q16-leaf` | `202.7 ms` | `3,120,440` | `31e85f8db17b9732` | `30d9a50499a7f5a0` | **`0 / 0`** & **`0 / 0`**（含 `[161,166,157,255]` 与 `[248,231,190,255]` 像素级断言） |
| 10 | `texture-44-50` | `5584.0 ms` | `3,120,440` | `bc951757825ef086` | `8595c823834c2a92` | **`0 / 0`** & **`0 / 0`**（且 `1×` vs 官方 `browser/texture.png` **`0 / 0`**） |

---

## 4. 复现命令与分层结论边界

### 4.1 实际执行并通过的验证命令（退出码均为 `0`）
```bash
# 1. Rust 内核校准、模糊阈值、阴影、纹理、局部渐变与 GPU 着色器语法门禁
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --test vector_shader_parse --lib
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --test layer_blur_threshold --test figma_strict_parity_180 --test figma_mcp_filter \
  --test issue_284_shadow --test texture_renderer --test figma_partial_gradient \
  --test figma_group_gradient_opacity --test figma_rounded_boolean_coverage \
  --test figma_software_profile_gap --test figma_glass_appearance
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --lib figma_layer_half_up_tests
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --lib blend_prepared_tests
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --lib export::tests

# 2. WASM 构建、前端类型检查、20 项根参考门禁与 Vitest 门禁
python3 design-studio/scripts/build-web.py --profile desktop-dev
bun run --cwd frontend/design-client typecheck
bun run --cwd frontend/design-client test:figma-root-references
(cd frontend/design-client && bunx vitest run src/figma-root-references.test.ts)

# 3. Electron 桌面包构建与真实 Metal WebGPU 画布 + 1x/2x UI 导出验收
node frontend/design-desktop/scripts/build.mjs --fast
node frontend/design-desktop/scripts/check-figma-calibration-electron.mjs --output=/path/to/isolated-output
```

### 4.2 诚实边界（G10）
- 本次提交已完成所有可在当前本地仓库真值下严格证明的内核、GPU 着色器与真实 Electron UI 导出修复，保持 4 相关采样、`desktopFullMath = true` 与浮点／HDR 路径零降级，且对全部 217 项精确匹配控制组零退化。
- Issue `#1643` 仍按 G10 保持开放，仅剩以下外部真值依赖项待具备官方环境时补齐：
  1. 在已登录云端账户的原生 Figma Desktop 中直接导出 `93:11` / `93:13` 斜坡画板 PNG，以彻底剥离远端 Figma MCP 截图端点的梯度量化差异；
  2. 为 `text-2026-10-09` 的 7 项文本校准模板采集并冻结官方 Figma PNG 参考图；
  3. 若需将历史 `browser-2026-10-07` / `BlurThreshold` / `BlurQA` 的 `±1..2` 码随机抖动进一步压至 `0/0`，需重新从记录了精确画板世界 `absoluteTransform` 的 Figma 源文件导出配套参考图。
