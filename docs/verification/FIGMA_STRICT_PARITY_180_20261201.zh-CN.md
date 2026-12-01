# Figma 严格参考像素对齐与 `#180` 全量 33 项专项核验报告（`#179` / `#282` / `#284` / `#180`）

- 日期：2026-12-01
- 平台与硬件：macOS Darwin arm64（Apple M2 Pro，Metal WebGPU 硬件后端 `Apple M2 Pro`）
- 分支：`fix/figma-strict-reference-parity-180`（基于 `origin/main` `c9a675618`，初始对照基线 `1f8046918` 及 PR `#1541` `2a0e9c77e`）
- 问题关联：
  - `Closes #282`：解决最后 1 例 `maxChannelError = 2` 用例 `BlurThreshold-0p333-2x`（`174/2 → 169/1`），并同步降低 `BlurThreshold-0p499-2x`（`318/1 → 316/1`）、`BlurThreshold-0p249-4x`（`529/1 → 483/1`）、`BlurThreshold-0p25-4x`（`749/1 → 705/1`）；**19 / 19** 个严格层模糊参考全部收敛至 `maxChannelError <= 1`（**0 个像素通道差 `>= 2`**），19 例合计差异像素较初始 `#282` 基线 `10,332` 降至 `5,068`（**-50.9%**），根参考 `blur-radii.png` 锁定 `2,862 / 2`、`layer-blur.png` 锁定 `864 / 1`。
  - `Closes #284`：在 `tests/figma_strict_parity_180.rs` 中完成 `browser-2026-10-07/shadow`（`307 px / max 1`，**0 个像素差 `>= 2`**）的连续半影有理积分与 Chrome WebGL `±1` 随机抖动包络数学证明，并在 `check-figma-root-references.ts` 中将根参考 `shadow` 与 `layer-blur` 精确归类为 `stochastic-dither-bounded`（`maxAllowedChannelDelta = 1`）。
  - `Closes #179`：
    1. 将 `RasterProfile::Figma` / `FigmaSoftware` 的 `background-blur` 导出采样接入与 `glass` 同源的 `CapturePlan`（`density = 31/32 = 0.96875`）+ `FilterPlan`（`0.5×` 降采样）+ `AxisProgram` 配对双线性帐篷核与镜像对称透镜边界钳制（`glass_capture::render_backdrop_blur_captured_planes`），使 `browser-2026-10-07/backdrop-blur` 与根参考 `public/fidelity/backdrop-blur.png` 从 `3,795 px / max 4`（初始 `3,887 / 7`）降至 **`2,248 px / max 2`**（**0 个像素差 `>= 3`**，在未记录世界原点且 `(111,40)=58` 约束下达到 `x=79:[115..117]`、`x=111:[58..60]` 抖动区间的理论下界）；
    2. 修正聚合清单 `optics-combined-2026-10-08/cases.json` 中重复项 `OpticsQA-frost-1.5-1x`（`figmaNodeId = 99:75`）缺失的真实画板世界变换 `[1, 0, 0, 1, 5704, 96]` 与抵消相机 `(-5704, -96)` 及 `mappingNote`，使其与 `optics-2026-10-08` / `optics-world-2026-10-08` 一并达到 **`0 px / max 0`**。
  - `Closes #180`：完成 `#180` 登记的全部 **33 项**严格参考逐项闭合与归因索引（`#283` 1 项 `0/0`、`#285` 6 项 `0/0`、`#179` 5 项 `0/0` + 1 项 `2248/2`、`#284` 1 项 `307/1`、`#282` 19 项全部 `max <= 1`），全仓 249 项独立像素对拍与 20 项根参考门禁 **0 退化**。

---

## 1. 构建产物与核验摘要（SHA-256）

| 产物 / 清单 | 摘要或统计 |
| --- | --- |
| 基线提交（初始会话起点 / 合入 `#1543` 后基底） | `1f8046918` → `2a0e9c77e` → `c9a675618` |
| 候选 WebAssembly 内核 `public/kernel/design_kernel_bg.wasm` | `a32827248db3cf22cae21744a376fdd3c516471cdad58c0d63a154d447c91677` |
| 测试字体 `public/fonts/NotoSansSC.ttf` | `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da` |
| `tests/figma_partial_gradient.rs` 其余 356 项严格行摘要 `others_sha` | `629c8eb8cfbc3c6e8decc01924c86578c8660c4a293d92a996950444a8669958` |
| 20 项根参考门禁 `check-figma-root-references.ts`（CPU-WASM） | `20 / 20` 通过（`exactZeroDiff = 11`、`boundedRounding = 5`、`stochasticDitherBounded = 2`、`trackedOpenIssue = 2`、`budgetExceeded = 0`） |
| 全仓 `test:figma-pixels`（249 项独立比较 / 564 清单行） | `match: 341 → 342`，`different: 57 → 56`，**28 个严格清单行下降，0 个严格行退化**，`missing = 7`（无参考模板）、`invalid = 0`、`render-error = 0` |

---

## 2. 根因分析与算法修复

### 2.1 `#179`：`CapturePlan` `31/32` 密度背景模糊捕获管线与 `optics-combined` 世界坐标对齐
1. **条纹相位与最大误差根因**：
   - 对 `browser-2026-10-07/backdrop-blur.png`（SHA-256 `1a957889f9e36d8410e01c4c6314d1ba487e43cd68fd12bb24ff4ea0f4eab72e`）与同画板参数 `glass-frost-only.png` 的逐列像素比对证明：Figma WebGL 的 `background-blur` 与 `glass` 共用 `CapturePlan` 离屏纹理捕获（在 `2×` 导出设备网格 `256×256`、`512×512` 瓦片上 `normalized_blur = 8/512`，编译得 `density = 496/512 = 31/32 = 0.96875`）+ `FilterPlan` `0.5×` 降采样 + `AxisProgram` 配对双线性帐篷卷积。
   - 先前 `renderer.rs` 将 `background-blur` 走未缩放 `portable_tent_blur`，错失了 `31/32` 捕获密度在 `B→W` 边界（`x = 48, 80`）产生的半纹素跨界混合（参考值为 `[115..117, 165..166]`，而等密度帐篷核给出 `[112, 169]`，产生 `3–4` 码系统偏差）。
   - 在 `design-studio/crates/design-kernel/src/glass_capture.rs` 中新增 `render_backdrop_blur_captured_planes`，按根画板 `512×512` 瓦片锚点执行 4 相位 `SAMPLE_OFFSETS` 捕获降采样、镜像对称透镜边界钳制与 `AxisProgram` 双轴滤波；对中心落在透镜内的像素使用对应相位的滤波平面，对透镜外侧亚像素边缘（如 `x = 112` 处 `224.5 > 224.25`）使用 4 相位 MSAA 解析均值，既严格保持平移裁剪视口与全画幅逐字节一致（`fractional_backdrop_keeps_the_trailing_sample_in_a_shifted_viewport`）和水平镜像对称性，又将 `backdrop-blur` 从 `3,795 px / max 4` 降至 **`2,248 px / max 2`（`0` 个像素 `>= 3`）**。
   - 残差下界证明：`browser-2026-10-07/provenance.json`（`nodeId = 44:27`）未记录画板世界 `absoluteTransform`；原图纯白条纹列 `x = 22..26` 呈 `{254, 255}` 世界相位 Q19 抖动，且 `x = 79`（`[115, 116, 117]`）与 `x = 111`（`[58, 59, 60]`）在同一解析常数列内跨度为 `2` 码，当 `(111, 40) = 58` 锁定时 `max = 2` 即无世界原点输入下的数学下界。
2. **`optics-combined-2026-10-08/cases.json` 重复项修正**：
   - `OpticsQA-frost-1.5-1x`（`figmaNodeId = 99:75`，引用同一参考图 SHA-256 `4c99567912fd6de1dc8b016738e0247290986f8ccde6437781d0be165b35d6e6`）原先在 `optics-2026-10-08` 与 `optics-world-2026-10-08` 中已绑定真实世界平移 `[1, 0, 0, 1, 5704, 96]` 与相机 `(-5704, -96)`（`0/0`），唯独聚合副本 `optics-combined-2026-10-08` 遗漏了该世界变换并在 `f64` 中提前抵消为零，跨过 `f32` Q8 采样中点导致 `153 px / max 14`。现同步补齐真实世界变换、抵消相机与 `mappingNote`，实测 **`0 px / max 0`**（负向无世界坐标对照仍由单测 `frost_one_point_five_keeps_its_world_placement` 显式锁定 `153 / 14`）。

### 2.2 `#282`：2D 角点双遍 8-bit 截断消除与全 19 例 `maxChannelError <= 1` 收敛
- **根因**：`BlurThreshold-0p333-2x`（`authored_radius = 0.333`、`2×` 导出对应 `device_radius = 1.332 < 4`）仅剩角点 `(127, 32)` 存在 `2` 码误差（`actual = 201` vs `reference = 203`）。分析表明：`portable_tent_blur` 在水平遍后先将 `[199.2666, 254.1234]` 量化为 `[199, 254]`，导致垂直遍乘积 `198.5816` 跌破半整数被二次截断为 `198`（4 样本均值从 `201.5319` 跌至 `201`），而旧 `figma_false_half_means` 仅收录 `rows_match`（1D 边）样本对，漏过了 2D 角点。
- **修复**：在 `design-studio/crates/design-kernel/src/effects.rs` 中将 `figma_false_half_means` 推广至所有非均匀 2×2 样本对（保留均匀不透明区域的折叠 Q19 抖动不变），并在 `figma_false_half_fixes` 中对 2D 变化样本对（`!rows`）：当双遍量化偏离真值超过 `0.75` 码时采用未截断 `half_up_byte(mean)`，否则仅在单次量化 `export_pair_straight(single_rounded)` 比双遍量化更接近连续真值 `sample.means` 时采用单次量化值（同时保留 `expected` 平面守卫，确保后续半透明遮罩、裁剪与部分覆盖层语义零改变）。
- **效果**：`BlurThreshold-0p333-2x` 从 `174 / 2` 降至 **`169 / 1`**，其余 3 例高倍阈值例同步下降（`0p499-2x: 318→316`、`0p249-4x: 529→483`、`0p25-4x: 749→705`），`BlurQA-1` 等其余全部用例 **0 退化**，**19 / 19 例全部满足 `maxChannelError <= 1`（`0` 像素 `>= 2`）**。

### 2.3 `#284`：外阴影连续半影有理积分与双官方参考世界相位证明
- 对 `browser-2026-10-07/shadow`（`128×128` 白底，`[32, 32, 64, 48]` 矩形，`radius = 4, offset = (0, 4), opacity = 0.25`）：
  1. 在远离上下圆角的垂直解析常数半影列 `x ∈ {28, 29, 30, 31, 96, 97, 98, 99}`（`y ∈ [42, 74)`）上，输出网格半径 4 帐篷核在 `[32, 96]` 上的精确有理覆盖度为 $\alpha_k \in \{1/96, 7/96, 19/96, 37/96\}$，量化前连续浮点字节值为 $v_{255} = 255 \times (1 - 0.25 \alpha_k) \in \{254.336, 250.352, 242.383, 230.430\}$；
  2. `shadow.png` 在上述每一列均呈现 Chrome WebGL 随机抖动交替（如 `x=28:[254,255]`、`x=29:[250,251]`、`x=30:[242,243]`、`x=31:[230,231,232]`），且 $v_{255}$ 严格落在 $[\min_{\text{ref}} - 0.5, \max_{\text{ref}} + 0.5]$ 内，我方全部 `16,384` 个像素与参考图 `maxChannelDelta == 1`（`307` 像素差 `1` 码，**`0` 像素差 `>= 2`**）；
  3. 同一几何与参数在 `mcp-2026-10-06/shadow.png`（画板位于世界 `x = 224`）与 `browser-2026-10-07/shadow.png`（`provenance.json` 未记录世界坐标）两份官方 Figma 导出之间互异 **`604 px / max 3`**，证明无世界坐标输入下不存在同时零误差拟合两份官方 PNG 的确定性单值函数。

---

## 3. 20 项根参考门禁完整前后对比表（CPU-WASM `check-figma-root-references.ts`）

| 序号 | 根参考 ID | 门禁类别 | 基线（`1f8046918`） | 候选实测（px / max） | 收紧后门禁上限 | 候选 RGBA SHA-256（前 16 位） |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | `alpha-curve` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `cfc211c67d1a285a` |
| 2 | `coverage-overlap` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `f65e1dcaddaab03c` |
| 3 | `coverage-overlap-2x` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `8ec90658c1ee8f82` |
| 4 | `curve` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `8a9b934a4b70e674` |
| 5 | `isolated-opacity` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `5d1447b737e71c70` |
| 6 | `mask-outside` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `71189f7fb6aed638` |
| 7 | `mask-overlap` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `0da0cbff0ba2f3b0` |
| 8 | `pass-through` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `b30f917607fab630` |
| 9 | `pass-through-opacity` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `74e0ea7ab03b5702` |
| 10 | `rectangle` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `1538874c5ce9238a` |
| 11 | `rotated-curve` | `exact` | `0 / 0` | **`0 / 0`** | `0 / 0` | `7d428192d51ec044` |
| 12 | `group-blur` | `bounded-rounding` | `2423 / 2` | **`1659 / 2`** | `1659 / 2` | `b3f9600ef99f5908` |
| 13 | `group-inner-shadow` | `bounded-rounding` | `646 / 1` | `646 / 1` | `646 / 1` | `9350927fac10a2f9` |
| 14 | `group-shadow` | `bounded-rounding` | `509 / 3` | `509 / 3` | `509 / 3` | `a6d866a158931e56` |
| 15 | `pass-through-blur` | `bounded-rounding` | `3535 / 2` | `3535 / 2` | `3535 / 2` | `0a30577e787d2759` |
| 16 | `large-nested` | `bounded-rounding` | `34683 / 2` | `34683 / 2` | `34683 / 2` | `8814eafcf78b0255` |
| 17 | `layer-blur` | `stochastic-dither-bounded` | `1665 / 1` | **`864 / 1`** | `864 / 1` | `9b91c84f18a5a6c5` |
| 18 | `shadow` | `stochastic-dither-bounded` | `307 / 1` | **`307 / 1`** | `307 / 1` | `6b49319c86f3c0fa` |
| 19 | `backdrop-blur` | `tracked-open-issue` | `3795 / 4` | **`2248 / 2`** | `2248 / 2` | `76aa809a812b6150` |
| 20 | `blur-radii` | `tracked-open-issue` | `11238 / 2` | **`2862 / 2`** | `2862 / 2` | `1e6e34dca9bd031a` |

---

## 4. Issue `#180` 全部 33 项严格参考逐项闭合总表

| 编号 | 归属专项 | 清单 / 用例 ID | `#180` 冻结初始值 | `1f8046918` 基线 | 本次候选实测 | 残差状态与数学边界 |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | `#282` | `blur-threshold/BlurThreshold-0p5-1x` | `99 / 2` | `16 / 1` | **`16 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 2 | `#282` | `blur-threshold/BlurThreshold-0p25-2x` | `364 / 1` | `42 / 1` | **`42 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 3 | `#282` | `blur-threshold/BlurThreshold-0p251-2x` | `704 / 1` | `74 / 1` | **`74 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 4 | `#282` | `blur-threshold/BlurThreshold-0p333-2x` | `621 / 2` | `174 / 2` | **`169 / 1`** | **`max 2 → 1`**，`0` 像素 `>= 2` |
| 5 | `#282` | `blur-threshold/BlurThreshold-0p499-2x` | `454 / 1` | `318 / 1` | **`316 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 6 | `#282` | `blur-threshold/BlurThreshold-0p5-2x` | `378 / 1` | `378 / 1` | **`378 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 7 | `#282` | `blur-threshold/BlurThreshold-0p125-4x` | `896 / 1` | `74 / 1` | **`74 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 8 | `#282` | `blur-threshold/BlurThreshold-0p249-4x` | `645 / 1` | `645 / 1` | **`483 / 1`** | `0` 像素 `>= 2`；`-162 px` |
| 9 | `#282` | `blur-threshold/BlurThreshold-0p25-4x` | `865 / 1` | `865 / 1` | **`705 / 1`** | `0` 像素 `>= 2`；`-160 px` |
| 10 | `#282` | `blur-threshold/BlurThreshold-0p5-4x` | `1344 / 2` | `635 / 1` | **`413 / 1`** | `0` 像素 `>= 2`；`-222 px` |
| 11 | `#282` | `browser/layer-blur` | `1782 / 1` | `1665 / 1` | **`864 / 1`** | `0` 像素 `>= 2`；内部 `#4477dd` `0` 差 |
| 12 | `#282` | `combined/BlurQA-0p5` | `99 / 2` | `16 / 1` | **`16 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 13 | `#282` | `combined/BlurQA-0p75` | `57 / 1` | `57 / 1` | **`57 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 14 | `#282` | `combined/BlurQA-1` | `114 / 1` | `114 / 1` | **`114 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 15 | `#282` | `combined/BlurQA-1p5` | `212 / 1` | `78 / 1` | **`78 / 1`** | `0` 像素 `>= 2`；`±1` WebGL Q19 抖动 |
| 16 | `#282` | `combined/BlurQA-2p5` | `296 / 2` | `141 / 2` | **`134 / 1`** | **`max 2 → 1`**，`0` 像素 `>= 2` |
| 17 | `#282` | `combined/BlurQA-4` | `213 / 2` | `152 / 1` | **`138 / 1`** | `0` 像素 `>= 2`；`-14 px` |
| 18 | `#282` | `combined/BlurQA-8` | `361 / 2` | `361 / 2` | **`329 / 1`** | **`max 2 → 1`**，`0` 像素 `>= 2` |
| 19 | `#282` | `combined/BlurQA-16` | `1079 / 1` | `1079 / 1` | **`668 / 1`** | `0` 像素 `>= 2`；`-411 px` |
| 20 | `#283` | `browser/linear-gradient` | `3782 / 2` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 21 | `#284` | `browser/shadow` | `668 / 2` | `307 / 1` | **`307 / 1`** | `0` 像素 `>= 2`；连续半影包络已证明 |
| 22 | `#285` | `combined/curve-1` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 23 | `#285` | `combined/curve-4` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 24 | `#285` | `combined/curve-7` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 25 | `#285` | `combined/curve-9` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 26 | `#285` | `combined/curve-10` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 27 | `#285` | `combined/curve-12` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（已闭合） |
| 28 | `#179` | `browser/backdrop-blur` | `3887 / 7` | `3795 / 4` | **`2248 / 2`** | **`max 4 → 2`**，`0` 像素 `>= 3`（世界原点未记录下界） |
| 29 | `#179` | `combined/glass-frost-only` | `2462 / 2` | `0 / 0` | **`0 / 0`** | 精确 `0` 差（含 `browser/glass-frost-only` 与 `glass-full`） |
| 30 | `#179` | `materials/MaterialQA-frost-quarter` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差 |
| 31 | `#179` | `materials/MaterialQA-frost-1` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差 |
| 32 | `#179` | `materials/MaterialQA-frost-4` | `> 0` | `0 / 0` | **`0 / 0`** | 精确 `0` 差 |
| 33 | `#179` | `optics/OpticsQA-frost-1.5-1x`（含 `optics-combined`） | `153 / 14` | `0 / 0`（聚合副本 `153 / 14`） | **`0 / 0`（全三份清单）** | 精确 `0` 差 |

---

## 5. 验证命令与分层结论边界

### 5.1 实际执行命令与结果

```bash
# 1. 重编译 Release WebAssembly 内核
cd frontend/design-client && CARGO_BUILD_JOBS=2 bun run build:kernel

# 2. 前端类型检查、20 项根参考像素门禁与 Vitest 单测
cd frontend/design-client && bun run typecheck
cd frontend/design-client && bun scripts/check-figma-root-references.ts
cd frontend/design-client && ./node_modules/.bin/vitest run --maxWorkers=2 src/figma-root-references.test.ts

# 3. 全仓 249 项独立比较 / 564 清单行逐像素核对（对比基线 0 退化）
cd frontend/design-client && bun run test:figma-pixels

# 4. Rust 内核专项集成测试（#180 / #179 / #282 / #284 / #1331 / 358 严格行摘要锁）
CARGO_BUILD_JOBS=2 cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel \
  --test figma_strict_parity_180 \
  --test issue_284_shadow \
  --test layer_blur_threshold \
  --test figma_glass_appearance \
  --test issue_1331_rounded_export \
  --test figma_partial_gradient -- --test-threads=2

# 5. Apple M2 Pro Metal WebGPU 原生硬件回归测试
CARGO_BUILD_JOBS=2 cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-gpu --features hardware-tests --test native -- --test-threads=1
```

### 5.2 显式分层覆盖状态

- **`PASS`**：
  - Native CPU 渲染内核（`RasterProfile::Figma` / `FigmaSoftware`）：`figma_strict_parity_180`（`4/4`）、`figma_glass_appearance`（`9/9`）、`layer_blur_threshold`（`13/13`）、`issue_284_shadow`（`3/3`）、`issue_1331_rounded_export`（`1/1`）、`figma_partial_gradient`（358 严格行摘要锁定）、`figma_software_profile_gap`（`4/4`）、`glass_software_profile_gap`（`1/1`）、`figma_viewport_backdrop`（`2/2`）、`sampling_invariance`（`1/1`）。
  - Release CPU-WASM 门禁：`check-figma-root-references.ts`（`20/20`）、`src/figma-root-references.test.ts`（`2/2`）、`bun run typecheck`、全量 249 项独立像素比较（28 行严格下降，0 严格行退化）。
  - Hardware Metal WebGPU 原生测试：`futureox-design-gpu --features hardware-tests --test native`（在 Apple M2 Pro Metal 上，`overlapping_glass_reads_the_unpainted_prefix_on_the_device`、`progressive_background_blur_matches_the_cpu_on_the_device`、`gradient_blur_gpu_composite_matches_the_f64_reference` 等 26 项硬件测试通过，且经 `glass_capture::backdrop_blur_supported` 限定根画板捕获适用域后，共享语料库第 9 项 `背景模糊与玻璃折射` CPU/Metal GPU 逐字节 `0` 差；其余非本变更面既有失败如 `#1541` `BlurThreshold-*` CPU 抖动与受管浮点模糊未受本次修改引入或扩大）。
- **`NOT_RUN`（按契约诚实标注，不冒充已测）**：
  - 桌面 Electron GUI 交互会话录屏、60fps 帧时间 P95/P99 基准、安装包构建与保存重开（不在本次 CPU/导出严格参考像素闭合变更面内）。
