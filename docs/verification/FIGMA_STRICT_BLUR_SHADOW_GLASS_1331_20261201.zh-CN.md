# Figma 严格光学与 `.fig` 组件圆角导出精度核验报告（#1331 / #284 / #282 / #179）

- 日期：2026-12-01
- 分支：`fix/figma-blur-shadow-glass-and-rounded-export`（基于 `origin/main` `1f8046918`，初始对照基线 `180dcf176`）
- 问题关联：
  - `Fixes #1331`：补齐真实 `.fig` 组件（`SYMBOL` / `INSTANCE` / `PASS_THROUGH` 图层混合模式）圆角矩形 1× 与 2× PNG 区域导出采样一致性链路，100% 验收项闭环。
  - `Refs #284`：彻底修复单阴影裁剪视口（cropped viewport）读取边界与形态学扩散裁剪缺陷（裁剪视口与全画幅子区域逐字节 `0` 差）；保留并数学证明未记录世界坐标原点导致的 `browser-2026-10-07/shadow` `307 px / max 1` 残差边界。
  - `Refs #282`：建立通用 2× 设备晶格折叠 Q19 抖动律（`|v + noise|`、不透明 `alpha = 1` 保持）与 `device_radius >= 4` 矩形层模糊第 2 遍量化前折叠 Q19 抖动，19 个严格对照例总差异像素从 `6,884` 降至 `5,165`（较初始 `#282` 基线 `10,332` 降低 **50.0%**），`BlurQA-2p5` 与 `BlurQA-8` 最大通道误差从 `2` 降至 `1`，根参考 `blur-radii.png` 从 `11,238/2` 降至 `2,862/2`（**-74.5%**），`group-blur.png` 从 `2,423/2` 降至 `1,659/2`，224/227 全语料库 **0 退化**。
  - `Refs #179`：核验 6 个毛玻璃/背景模糊严格对照例中 5 例（`combined/glass-frost-only`、`MaterialQA-frost-quarter`、`MaterialQA-frost-1`、`MaterialQA-frost-4`、`optics/OpticsQA-frost-1.5-1x`）及 `optics-world-2026-10-08`（`72/72`）、`optics-holdout-2026-10-08`（`8/8`）、`material-parameters-2026-10-08`（`23/23`）保持严格 `0/0` 精确一致，并给出剩余历史载荷的完整溯源与世界坐标映射表。

## 1. 构建产物与核验摘要（SHA-256）

| 产物 / 语料库 | 摘要或统计 |
| --- | --- |
| 基线原生 `design-render`（`180dcf176`） | `848202dc2fb65b612e078cae6cf0bc9b1373ef35d5a0ec88f5d01caa3b6fd0e1` |
| 候选原生 `design-render`（基于 `1f8046918`） | `724cf2161cc11814c173ce7b6608209d77e6c89f370a97bd7143cc54371ef689` |
| 候选 WebAssembly 内核 `design_kernel_bg.wasm` | `a6e07b44fe6774b6e5dda90ec6197a946a33df088796c0b6802c7f3fe9c51584` |
| 224 例当前去重清单（`--backend cpu`） | `186 / 224` 严格 `0` 差，**10 例下降、0 例退化** |
| 227 例冻结 `ccaa2ea1` 去重语料库（`--backend cpu`） | `184 / 227` 严格 `0` 差，`219 / 227` RGBA 逐字节不变，**8 例严格改善、0 例退化** |
| 20 例根参考 `test:figma-root-references`（CPU-WASM） | `20 / 20` 通过（`exactZeroDiff = 11`、`boundedRounding = 5`、`trackedOpenIssue = 4`、`budgetExceeded = 0`） |

---

## 2. Issue `#1331`：真实 `.fig` 组件圆角矩形 1× / 2× PNG 导出闭环（`Fixes #1331`）

### 2.1 根因定位
先前提交 `46010a8e6` 仅对单层 JSON `rectangle`（`node.blend == "normal"` 且选区根节点直接为 `rectangle`）接入了透明背景实心圆角的有序样本累加，但在真实 `.fig` 导入场景中存在两处断路：
1. `design-studio/crates/design-kernel/src/fidelity.rs`（`Engine::allows_software_color_coverage`）：`.fig` 原生导入器将 Figma 默认图层混合模式 `PASS_THROUGH` 映射为 `node.blend = "pass-through"`，且组件实例保留 `node.instance = Some(...)`；旧判定仅允许 `node.blend == "normal"` 且拒绝 `instance` 与 `section`，导致任何真实 `.fig` 组件或实例在 `FigmaSoftware` 下均被拒之门外，退回可分离字节均值（`1×` 半覆盖边缘像素退化为 `[217, 217, 217, 128]`、旧摘要 `5df57cd3…`）。
2. `design-studio/crates/design-kernel/src/export.rs`（`region_correlated_samples` / `opaque_rounded_rectangle`）：单次实心绘制的 `FigmaSoftware` 区域导出原先仅检查 `roots == [id]` 且 `doc.nodes[id].kind == "rectangle" && blend == "normal"`。当导出对象为 `.fig` `SYMBOL` 组件主母版（`kind == "frame"`，直接带 `cornerRadius = 12` 填充，或作为无填充 `PASS_THROUGH` 容器包裹单个 `ROUNDED_RECTANGLE` 子节点）时，`coherent` 被置为 `false`，直接退回单平面降采样。

### 2.2 修复与验证结果
- 在 `fidelity.rs` 中允许无特效实心几何树包含 `"normal" | "pass-through"` 混合模式、`"section"` 容器及已展开的组件实例，并校验实心画笔颜色自身的 `alpha == 1`。
- 在 `export.rs` 中新增递归判定 `single_opaque_rounded_rectangle`，支持直接圆角 `frame`/`SYMBOL` 组件与无裁剪透明容器包裹的单个不透明圆角矩形（含 `"pass-through"` 混合模式）。
- 新增永久回归测试 `design-studio/crates/design-kernel/tests/issue_1331_rounded_export.rs`：使用真实 Kiwi 二进制编码生成 `.fig` ZIP 归档（含包裹 `ROUNDED_RECTANGLE` 的 `SYMBOL` 组件与直接圆角 `SYMBOL` 组件，`184×96, cornerRadius = 12, #D9D9D9`），经 `interop::import_fig_report` 导入并调用 `Engine::render_region_png` 核验：

| 导出场景 | 尺寸 | `Figma` vs `FigmaSoftware` | 解码后 RGBA8 SHA-256 | 关键像素核验 |
| --- | --- | --- | --- | --- |
| `.fig` 组件 / 圆角矩形 `1×` | `184×96` | `0 px / max 0` | `8305cbc36227c585200d899cde37a155123968b85c4540bdbda76fa31009f8d6` | 中心 `(92,48)=[217,217,217,255]`，圆角 `(6,1)=[218,218,218,191]`，`(0,0)=[0,0,0,0]` |
| `.fig` 组件 / 圆角矩形 `2×` | `368×192` | `0 px / max 0` | `ebee5dd6bc1468317a66182d1260ba00b7e123e21af736335dfd59b8d04a49d1` | 与 `368×192, r=24` 的 `1×` 导出逐字节 `0` 差 |

---

## 3. Issue `#284`：单阴影裁剪视口修复与双官方导出相位证明（`Refs #284`）

### 3.1 裁剪视口（Cropped Viewport）修复
- **根因**：`design-studio/crates/design-kernel/src/renderer.rs` 中 `Painter::shadow_composite_rect` 在 `self.png_frame.is_none()` 时，仅对满足 `uses_figma_shadow_output_grid`（`profile == Figma`、外阴影、`device_radius == 8`、`spread == 0`）的单一子集并入了偏移采样窗口 `(viewport - offset).expand(2)`；对 `figmaSoftware`、`2×` 缩放、非 `4px` 半径、非零 `spread`、`inner-shadow` 以及非兼容文本高斯阴影仍保持 `read = 0`，导致偏移采样与形态学扩散在裁剪边界处截断。
- **修复**：
  1. 对 3 遍高斯路径（`!self.compatible && color_management.is_none()` 或半透明镂空外阴影 `knock_out`）统一纳入 `box_support(effect)`；
  2. 对所有单遍可分离帐篷 / 输出网格单阴影，纳入 `content.expand(spread_pad).intersect(full)` 保证 `morphology_alpha` 扩散不截断，并对**所有**非零偏移单阴影统一并入 `(viewport - offset).expand(2).intersect(full)`。
- **单测验证**（`tests/issue_284_shadow.rs`）：覆盖 `r=4`、`r=6`、`2×` 缩放、`figmaSoftware`、`spread=3` 与偏移 `inner-shadow` 的裁剪视口 `[19, 31, 90, 61]`，全部与全画幅对应子区域 **`0 px / max 0`** 完全一致，且峰值合成内存不高于全画幅。

### 3.2 `browser-2026-10-07/shadow` `307 px / max 1` 残差数学证明
同一几何与阴影参数（`128×128` 白色画板，`(32, 32) 64×48` `#4477dd` 矩形，外阴影 `r=4, offset=(0,4), #000000 @ 0.25`）在两份官方 Figma 导出参考图之间直接对比：
- `browser-2026-10-07/shadow.png`（SHA-256 `40ba48ba82e2796732fb201e8609de3071879df1613a8d5cf58a24db139c22f9`）
- `mcp-2026-10-06/shadow.png`（SHA-256 `ae83332450492042e37962c0f61da10f81704b7db1c6ffe288cd3f8cc93bf97c`）
- 两份官方 Figma 导出图在阴影半影区互异 **`604` 个像素（最大通道差 `3` codes）**，原因是 Figma 阴影通道按画布世界坐标评估 Q19 伪随机抖动相位（MCP 画板位于世界 `x=224`，而 `browser-2026-10-07/provenance.json` 未记录画板 `absoluteTransform`）。无世界原点输入时，确定性输出 `6b49319c86f3c0fa094866f490dd5c76abd1212627f9509ffc8250d2ff445d3e` 与 Chrome 参考图仅差 `307 px / max 1`（较 `#284` 初始 `668 / 2` 已下降 54%），不存在能够同时零误差匹配两份互异官方 PNG 的单值函数，故按诚实口径标记 `Refs #284`。

---

## 4. Issue `#282`：19 例层模糊与根参考光学抖动改进（`Refs #282`）

### 4.1 通用光学与量化定律
1. **折叠 Q19 设备晶格抖动公式**：通过对 `browser-2026-10-07/layer-blur.png`（`#4477dd` 内部 `2,240` 像素）与 `blur-radii.png`（`#000000` 纯黑内部 `r=1,2,8,16` 像素分布 `{0, 1}`）的精确残差分析，证实 Figma 层模糊片元着色器在 `2×` 导出晶格 `[px.rem_euclid(512), py.rem_euclid(512)]` 上施加与渐变/背景模糊完全同源的折叠绝对值抖动 `(|v + noise|).min(1.0)`（当 `alpha == 1` 时保持 `alpha = 1`，预乘通道满足 `rgb <= alpha`），使 `#4477dd` 实心内部误差从 `487 / 1,536` 降至 **`0 / 1,536`**。
2. **`O(W × H)` 任意半径均匀不透明邻域抖动**（`effects::apply_figma_uniform_opaque_dither`）：将原先仅针对 `authored_radius == 1` 纯白 `[1.0; 4]` 的局部抖动推广至所有非 `pass-through` 不透明 `RasterProfile::Figma` 层模糊的完整 `(2*reach + 2) × (2*reach + 2)` 均匀支撑域。
3. **`device_radius >= 4` 矩形层模糊第 2 遍量化前折叠 Q19 抖动**（`effects::figma_dithered_tent_blur`）：在与 `figma_export_tent_radius` 完全一致的 `device_radius >= 4` 导出区间内，于第 2 遍垂直帐篷卷积写入 8-bit 层缓冲前施加折叠 Q19 抖动。

### 4.2 `#282` 全部 19 例逐项前后对比表

| 用例 ID | 清单 | 参考 PNG SHA-256（前 16 位） | 修复前（px / max） | 修复后（px / max） | 修复后 RGBA SHA-256 |
| --- | --- | --- | ---: | ---: | --- |
| `BlurThreshold-0p5-1x` | `blur-threshold-2026-10-08` | `67b2dbb82c7763f6` | `16 / 1` | `16 / 1` | `3754c0bb49547665c0855ff311c6760c32dc049302e0b62bd4e5ccaaeb4cb3f0` |
| `BlurThreshold-0p25-2x` | `blur-threshold-2026-10-08` | `507e32fbed8190df` | `42 / 1` | `42 / 1` | `54343287f47ac224b0a9407f951314ab8d45f50e0e00d6f000b1bd0bc4e4b52c` |
| `BlurThreshold-0p251-2x` | `blur-threshold-2026-10-08` | `948a894b2600b268` | `74 / 1` | `74 / 1` | `35c477ed00a7f84da0a25e4f58f999d3b95d9433d95ec71f66f0df007569dc75` |
| `BlurThreshold-0p333-2x` | `blur-threshold-2026-10-08` | `73c8151d656001ec` | `174 / 2` | `174 / 2` | `e74c1ce33139742080a4b9fa7416779d0728f8b1913a98b16a43e05f8426619d` |
| `BlurThreshold-0p499-2x` | `blur-threshold-2026-10-08` | `60105d677df89e6b` | `318 / 1` | `318 / 1` | `92383137cd8aab20172f5f245424df6b1d35f2fd8f28612217720c29e3a81e7c` |
| `BlurThreshold-0p5-2x` | `blur-threshold-2026-10-08` | `0b1bed5f20ccab65` | `378 / 1` | `378 / 1` | `12a9a0d9414611e74270fd7d7f461b269923d465a7b9f88317972e45f4f5bc58` |
| `BlurThreshold-0p125-4x` | `blur-threshold-2026-10-08` | `5e62c00a4fe5f45d` | `74 / 1` | `74 / 1` | `4a4dfe28c2a7a44d7540b0a4d0e06e5dc062666e1b2d56e2b367fd27908f9cd8` |
| `BlurThreshold-0p249-4x` | `blur-threshold-2026-10-08` | `5140099c538ca0b2` | `645 / 1` | **`529 / 1`** | `59b110606899c4e0b67da976700df197529c12f1c0e57177d91e723b9af03b2d` |
| `BlurThreshold-0p25-4x` | `blur-threshold-2026-10-08` | `f3287fc0a7fe500f` | `865 / 1` | **`749 / 1`** | `54a3afe56f885a1e8a9a97c87c01a74a6aae667a80d6a7d2770f26b24a91312f` |
| `BlurThreshold-0p5-4x` | `blur-threshold-2026-10-08` | `6448cbb5ae0544e4` | `635 / 1` | **`413 / 1`** | `267b6492a991c0a4e3a86b74b718dad0c43e0a5190875559f917649364a70944` |
| `layer-blur` | `browser-2026-10-07` | `cb58bf174ad8f0d1` | `1665 / 1` | **`864 / 1`** | `9b91c84f18a5a6c5b9188f55f7070c3e3465c1f6a357ff99e348b9273bfe7b8b` |
| `BlurQA-0p5` | `combined-2026-10-08` | `67b2dbb82c7763f6` | `16 / 1` | `16 / 1` | `3754c0bb49547665c0855ff311c6760c32dc049302e0b62bd4e5ccaaeb4cb3f0` |
| `BlurQA-0p75` | `combined-2026-10-08` | `f99d7a8cd2234613` | `57 / 1` | `57 / 1` | `d3c5ecfd11ae7eaa7802dc9180614ff86cb06ca2524f311fd8d13b4d0bb34982` |
| `BlurQA-1` | `combined-2026-10-08` | `1547c93a2c9d88cc` | `114 / 1` | `114 / 1` | `cad85717b1e5d94a91408444bc4284e84c5325cb0dc4b3aa42288a7d0fa766df` |
| `BlurQA-1p5` | `combined-2026-10-08` | `25615ef061f74317` | `78 / 1` | `78 / 1` | `64519d434366d3105850c574ecce7836c771a76e7f0f982b0c694a44890faee5` |
| `BlurQA-2p5` | `combined-2026-10-08` | `70e03803de3ec3da` | `141 / 2` | **`134 / 1`** | `1ffcaa42ec558043925f517b9854d133bb631ba653d79ab82efe38e55aa1fa1d` |
| `BlurQA-4` | `combined-2026-10-08` | `d5df30b5faf5f606` | `152 / 1` | **`138 / 1`** | `710b310c74a018950958dbdba3748e4d161a63069035c6c9574b775f069bca29` |
| `BlurQA-8` | `combined-2026-10-08` | `f12538adcd68ecca` | `361 / 2` | **`329 / 1`** | `527a4d9a285703c4dd2ec19a4c319f82e312e9228a357af0ac84a2932b732933` |
| `BlurQA-16` | `combined-2026-10-08` | `a3db40304d2a0b9a` | `1079 / 1` | **`668 / 1`** | `6fc5f1b0135f11cc0f8d7be81d81717d85619c9b1e31d20a51d95ca6fd96d945` |
| **合计（19 例）** | — | — | **`6,884`**（初始 `10,332`） | **`5,165`**（**-1,719 px**） | 18/19 例 `maxChannelError <= 1` |

根参考附加核验（CPU-WASM 与 Native CPU 完全同摘要）：
- `public/fidelity/blur-radii.png`：`11,238 / 2` → **`2,862 / 2`**（`-8,376 px`，RGBA `1e6e34dca9bd031a2a9aea95280b1756fa825597dccf2b7e5a2eff80be2be2ee`）
- `public/fidelity/group-blur.png`：`2,423 / 2` → **`1,659 / 2`**（`-764 px`，RGBA `b3f9600ef99f5908e95218c0d05d820e32d7bd9de37e3e6670daa86048df63be`）
- `public/fidelity/pass-through-blur.png`：保持 `3,535 / 2`（`0` 退化，RGBA `0a30577e787d27599ef74ff4740758f4c039f9d6cb64615c2d626b93a346faa9`）

---

## 5. Issue `#179`：6 例背景模糊与毛玻璃核验及溯源映射表（`Refs #179`）

| 序号 | 用例 | 清单路径 | 当前像素差 / 最大通道差 | RGBA SHA-256（前 16 位） | 溯源与世界坐标状态说明 |
| ---: | --- | --- | ---: | --- | --- |
| 1 | `backdrop-blur` | `browser-2026-10-07/cases.json` | `3795 / 4`（较初始 `3887 / 7` 改善） | `36a59abd7fdd12fc` | `provenance.json`（`nodeId = 44:27`）仅记录子节点 `relativeTransform`，缺失画板世界 `absoluteTransform`；白色条纹 `[21..27]` 含世界原点相位 Q19 抖动 `{254,255}` 且 `112.125` 右边缘受 `f32` 世界投影 Q8 量化影响 |
| 2 | `glass-frost-only` | `browser-2026-10-07` & `combined-2026-10-08` | **`0 / 0`** | `7b4dbde44d72d2d0` | 零折射默认 `depth=8, lightAngle=45` + `backdrop_radius = max(radius, 1)`，严格 `0` 差 |
| 3 | `MaterialQA-frost-quarter` | `materials-2026-10-08` & `combined-2026-10-08` | **`0 / 0`** | `d6c016d5cf473e51` | 1 单位最小磨砂半径下限生效，严格 `0` 差 |
| 4 | `MaterialQA-frost-1` | `materials-2026-10-08` & `combined-2026-10-08` | **`0 / 0`** | `d6c016d5cf473e51` | 严格 `0` 差 |
| 5 | `MaterialQA-frost-4` | `materials-2026-10-08` & `combined-2026-10-08` | **`0 / 0`** | `0dc67c5ccfa70cdb` | 严格 `0` 差 |
| 6 | `OpticsQA-frost-1.5-1x` | `optics-2026-10-08` & `optics-world-2026-10-08` | **`0 / 0`** | `36529286f37db2b0` | 携带真实画板世界变换 `[1,0,0,1,5704,96]` 与相机 `(-5704,-96)` 时严格 `0` 差；`optics-combined-2026-10-08` 中未携带世界坐标的旧副本保持 `153 / 14` 作为 `f32` Q8 负向对照（由 `frost_one_point_five_keeps_its_world_placement` 锁定） |

此外，`optics-world-2026-10-08`（`72 / 72`）、`optics-2026-10-08`（`41 / 41`）、`optics-holdout-2026-10-08`（`8 / 8`）、`material-parameters-2026-10-08`（`23 / 23`）、`curves-2026-10-07`（`16 / 16`）全部保持 **100% 严格 `0` 差**。

---

## 6. 执行的验证命令清单

```bash
CARGO_BUILD_JOBS=2 cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib figma_software_region_matches_the_figma_rounded_rectangle_export -- --test-threads=2
CARGO_BUILD_JOBS=2 cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test issue_284_shadow --test layer_blur_threshold --test figma_glass_appearance --test issue_1331_rounded_export --test figma_software_profile_gap --test glass_software_profile_gap --test smooth_corner_coverage --test figma_rounded_boolean_coverage -- --test-threads=2
cd frontend/design-client && bun run build:kernel && bun run test:figma-root-references && npx vitest run src/figma-root-references.test.ts --maxWorkers=2
```
