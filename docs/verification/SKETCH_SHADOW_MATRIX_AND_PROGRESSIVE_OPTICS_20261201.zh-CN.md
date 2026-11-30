# Sketch 18 类阴影矩阵与渐进模糊原生光学对齐验证报告（2026-12-01）

- **关联议题**：`Refs #177`、`Refs #473`
- **基线提交**：`180dcf1766f5178c40a915fb662441f402dd39d3`（`origin/main`）
- **验证环境**：macOS（Apple M2 Pro，16 GB 统一内存），原生 `/Applications/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool` `Version 2025.1.3 (203472)`，Apple Metal 硬件后端（`futureox-design-gpu` / `design-render --backend metal`），CPU 分析光栅（`design-render --backend cpu`，`rasterProfile: "analytic"`），以及 macOS 原生 CoreImage `CIMaskedVariableBlur` 探针。
- **合并零冲突验证**：`gh pr diff 1534 | git apply --check` 与 `gh pr diff 1535 | git apply --check` 均 `0` 冲突通过。

---

## 1. 核心根因诊断

### 1.1 Issue `#177`：历史高残差成因与本轮原生 `sketchtool 2025.1.3` 新发现的 3 项真实几何/叠放缺陷

1. **历史 `#177` 吸烟枪复核（已由既有提交闭合的部分 + 仍存的真实缺口）**：
   - 历史 `#177` 记录中 `drop-hard` 出现 `2.393%`（`1568 / 65536`）像素 `RGB delta > 16`，精确对应全部可见阴影像素在线性光混合（`188`）与编码态 sRGB 混合（`128`）之间相差 `60` 个色阶；`drop-wide64` 在 `2×/3×` 曾触发预算拒绝。在当前 `origin/main`（`180dcf176`，含编码态 sRGB `colorSpace=1`、编码态 Display P3 `colorSpace=2`、轮廓预提取及 `radius=64` 内存账本适配）上，使用 Sketch 对应的 `rasterProfile: "analytic"` 与 ICC 转 sRGB 口径复测后，**18 个基础矩阵单元**（17 类阴影 + 独立编组 `proper-group-opacity`）在 `1×/2×/3×` 下对 `sketchtool 2025.1.3` 已达到 `2×/3×` 全部 `0.000%` `RGB > 16`，且 `drop-wide64` 在 `1×/2×/3×` 下 `0` 预算拒绝（`3×` Apple Metal 峰值纹理内存 `241.7 MiB <= 256 MiB`）。
   - `stroke-only-shadow` 在原生 Sketch 中由 `8px` 描边环投射阴影且**不裁剪空心内部**，与当前 CPU / Metal 输出一致（`2×` `0.000% > 16`，`maxRGB = 4`）。
   - `drop-rotated37` 在原生 Sketch 中随图层旋转变换 `(offsetX, offsetY)`，与当前 CPU / Metal 一致（`2×` `0.000% > 16`，`maxRGB = 6`）。

2. **本轮通过扩展原生 `sketchtool 2025.1.3` 诊断矩阵定位并修复的 3 个真实渲染缺陷**：
   - **缺陷 A — 多重外阴影（`style.shadows`）叠放顺序颠倒（`diag-multiple-diff`：`1.517% > 16`，`maxRGB = 90`）**：
     原生 Sketch 的 `style.shadows` 按**自底向上**顺序绘制（`shadows[0]` 在最底层，`shadows[1]` 叠在 `shadows[0]` 之上，重叠区实测 `[103, 42, 194]`），而内核外阴影 `"shadow"` 与 Figma 一致采用贴近图形优先的逆序合成（基线输出 `[193, 43, 105]`，红蓝完全颠倒）。内阴影 `style.innerShadows` 经 `sketchtool` 实测原本即与内核同序（无需翻转）。修复：在 `interop.rs` 导入 `.sketch` 时反转外阴影列表、导出 `.sketch` 时反向还原，并同步对齐 `adaptable_model` 与 `sketch/preview/display.rs`。
   - **缺陷 B — 旋转矩形阴影 `spread` 沿屏幕轴膨胀而非图层局部轴（`diag-rot37-spread-pos`：`1.686% > 16`，`maxRGB = 128`）**：
     基线对所有非零 `spread` 使用屏幕轴可分离形态学 `morphology_alpha` / GPU Mode `5`，导致 `37°` 旋转矩形沿水平/垂直屏幕方向做 Chebyshev 方盒膨胀，拐角偏离达 `128` 色阶。
   - **缺陷 C — 圆角矩形外/内阴影 `spread` 的拐角半径未按 `r + d` 偏移（`diag-round12-spread-pos` `maxRGB = 127`、`diag-round12-spread-neg` `maxRGB = 128`、`diag-inner-round12-spread-pos` `maxRGB = 81`）**：
     原生 Sketch 对矩形 `[0, 0, w, h]` 在图层局部空间偏移至 `[-d, -d, w + 2d, h + 2d]`（外阴影 `d = +spread`，内阴影 `d = -spread`），直角保持 `0`，非零圆角半径变为 `max(0, r_i + d)`；而可分离形态学在圆角处将圆心沿对角线平移 `(±spread, ±spread)` 却保留原半径 `r_i`，产生 `spread * (sqrt(2) - 1)` 的对角鼓包/内缩误差。
   - **修复方案**：新增独立模块 `design-studio/crates/design-kernel/src/sketch_shadow_optics.rs`，在 CPU（单平面与 4 平面相干路径）与 GPU（`GpuScene.shadow_spread_paths` + `compositor.rs::spread_alpha_surface` + `tile_cache.rs` 见证哈希 + `packet.rs` 曲线分区）统一生成解析局部偏移轮廓，并按 Sketch 文档/阴影来源门控，确保纯 Figma 文档行为逐比特不变。

### 1.2 Issue `#473`：渐进模糊原生光学探针与 GPU 径向等半径切片对齐

1. **宿主 `sketchtool` 版本边界核实**：
   本机安装的 Sketch CLI 为 `2025.1.3 (203472)`（文档 schema `168`），早于引入 `isProgressive` 渐进模糊的 Sketch `2026.x`——因此 `sketchtool 2025.1.3` 将 `isProgressive: true` 退化为均匀 `radius` 渲染（`uniform-12.png` 与 `linear-12.png`、`radial-ellipse.png` 在 `2025.1.3` 下完全相同）。在全部均匀控制组（`clear`、`uniform-12`、`uniform-6`）上，CPU 与 Apple Metal 对 `sketchtool 2025.1.3` 均达到 `0.000% > 16`（`maxRGB <= 4`）。
2. **macOS 原生 CoreImage `CIMaskedVariableBlur` 探针结论**：
   通过 Swift 调用系统原生 `CIMaskedVariableBlur`（校准半径 `12 * 0.75 * sqrt(2) = 12.73`）在 `160×120` 椭圆径向场（`aspect = 0.6`）上实测对比：全分辨率等半径高斯切片（constant-radius Gaussian plates）相对 `CIMaskedVariableBlur` 的 `MAE = 0.407 / 255`，显著优于单遍可分离变半径盒滤波栈（`MAE = 0.999 / 255`，黑白阶跃处 `>16` 像素从 `106` 降至 `12`）。同时定位到基线 CPU 在 `y = 0` 顶行出现 `39` 色阶跳变的原因是降采样 `upsample_bilinear` 在 `sy < 0` 时采样了越界透明零值（在飞 PR `#1534` 已在 CPU 侧切换为全分辨率积分图切片修复该边界）。
3. **GPU（Apple Metal / WebGPU）径向渐进模糊重大缺口修复**：
   基线 `design-gpu/src/compositor.rs::sketch_blur_ramp` 未实现陡峭径向场的等半径切片调度，仍走单遍可分离盒滤波栈，导致 **CPU 与 Apple Metal 在陡峭径向场景严重失配**：
   - `layer-radial`：`1×` 差异 `11,400` 像素、`2×` 差异 **`46,164` 像素**；
   - `radial-ellipse` / `radial-ellipse-05`：`1×` 差异 `3,604` 像素、`2×` 差异 `14,536` 像素；
   - `radial-cropped`（`11°` 旋转裁剪 + `saturation = 0.4`）：`1×` 差异 `4,439` 像素、`2×` 差异 `17,857` 像素。
   我们在不触碰 `sketch_progressive_blur.rs`（避免与 `#1534` 产生任何行冲突）的前提下，于 `sketch_shadow_optics::gpu_radial_plate_schedule`、`vector.wgsl`（`sketchBlurBox` 的 `u(12).y == 2.0 / 3.0` 区间插值与锐利端混合分支）及 `compositor.rs::sketch_blur_ramp` 实现了全分辨率 GPU 等半径高斯切片合成。

---

## 2. Issue `#177`：18 类基础矩阵 + 诊断扩展矩阵实测对比表

### 2.1 18 类基础阴影矩阵（原生 `sketchtool 2025.1.3` vs CPU vs Apple Metal）

> 筛查阈值严格保持 `RGB delta > 16/255` 且超标像素占比 `< 1%`，参考图对 Display P3 原生导出按内嵌 ICC 转 sRGB，无对齐、重采样或篡改参考。

| 序号 | 单元名称 | sRGB `1×` CPU vs 原生 (`>16%` / `maxRGB`) | sRGB `2×` CPU vs 原生 (`>16%` / `maxRGB` / `MAE`) | sRGB `2×` Metal vs 原生 (`>16%` / `maxRGB`) | sRGB `2×` CPU-Metal `maxRGB` | sRGB `3×` Metal vs 原生 (`>16%` / `maxRGB` / 峰值显存) | Display P3 `2×` CPU vs 原生 (`>16%` / `maxRGB`) |
| ---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `control` | `0.000%` / `0` | `0.000%` / `0` / `0.0000` | `0.000%` / `0` | `0` | `0.000%` / `0` / `48.5 MiB` | `0.000%` / `1` |
| 2 | `drop-hard` | `0.000%` / `1` | `0.000%` / `1` / `0.0239` | `0.000%` / `1` | `0` | `0.000%` / `1` / `76.2 MiB` | `0.000%` / `1` |
| 3 | `drop-blur4` | `0.000%` / `13` | `0.000%` / `9` / `0.0733` | `0.000%` / `9` | `0` | `0.000%` / `1` / `76.2 MiB` | `0.000%` / `2` |
| 4 | `drop-blur16` | `0.000%` / `3` | `0.000%` / `7` / `0.1911` | `0.000%` / `7` | `0` | `0.000%` / `8` / `90.6 MiB` | `0.000%` / `3` |
| 5 | `drop-fractional` | `0.003%` / `18` | `0.000%` / `8` / `0.0673` | `0.000%` / `8` | `0` | `0.000%` / `4` / `74.2 MiB` | `0.000%` / `3` |
| 6 | `drop-spread-positive` | `0.000%` / `1` | `0.000%` / `6` / `0.2288` | `0.000%` / `6` | `0` | `0.000%` / `8` / `97.7 MiB` | `0.000%` / `5` |
| 7 | `drop-spread-negative` | `0.000%` / `1` | `0.000%` / `3` / `0.0405` | `0.000%` / `3` | `0` | `0.000%` / `4` / `94.5 MiB` | `0.000%` / `3` |
| 8 | `inner-hard` | `0.000%` / `1` | `0.000%` / `1` / `0.0112` | `0.000%` / `1` | `0` | `0.000%` / `1` / `73.2 MiB` | `0.000%` / `1` |
| 9 | `inner-blur12` | `0.000%` / `2` | `0.000%` / `4` / `0.0446` | `0.000%` / `4` | `0` | `0.000%` / `5` / `84.1 MiB` | `0.000%` / `4` |
| 10 | `inner-spread-positive` | `0.000%` / `2` | `0.000%` / `3` / `0.0574` | `0.000%` / `3` | `0` | `0.000%` / `4` / `92.8 MiB` | `0.000%` / `4` |
| 11 | `inner-spread-negative` | `0.000%` / `1` | `0.000%` / `3` / `0.0295` | `0.000%` / `3` | `0` | `0.000%` / `4` / `89.9 MiB` | `0.000%` / `4` |
| 12 | `drop-multiple` | `0.000%` / `2` | `0.000%` / `7` / `0.2025` | `0.000%` / `7` | `0` | `0.000%` / `10` / `131.8 MiB` | `0.000%` / `6` |
| 13 | `group-opacity` | `0.000%` / `1` | `0.000%` / `3` / `0.0880` | `0.000%` / `3` | `0` | `0.000%` / `4` / `85.3 MiB` | `0.000%` / `2` |
| 14 | `drop-rotated37` | `0.000%` / `3` | `0.000%` / `6` / `0.1164` | `0.000%` / `6` | `0` | `0.000%` / `8` / `93.5 MiB` | `0.000%` / `6` |
| 15 | `stroke-only-shadow` | `0.000%` / `10` | `0.000%` / `4` / `0.1146` | `0.000%` / `4` | `0` | `0.000%` / `7` / `82.6 MiB` | `0.000%` / `8` |
| 16 | `drop-colored` | `0.000%` / `1` | `0.000%` / `6` / `0.0804` | `0.000%` / `6` | `0` | `0.000%` / `8` / `85.3 MiB` | `0.000%` / `5` |
| 17 | `drop-wide64` | `0.000%` / `8` | `0.000%` / `10` / `0.8031` | `0.000%` / `10` | `0` | `0.000%` / `10` / `241.7 MiB` | `0.000%` / `5` |
| 18 | `proper-group-opacity` | `0.000%` / `1` | `0.000%` / `2` / `0.0709` | `0.000%` / `2` | `0` | `0.000%` / `3` / `91.8 MiB` | `0.000%` / `2` |

### 2.2 扩展诊断单元修复前后对比（原生 `sketchtool 2025.1.3` vs CPU vs Apple Metal）

| 诊断单元 | 尺度 | 修复前 CPU vs 原生 (`>16%` / `maxRGB`) | 修复后 CPU vs 原生 (`>16%` / `maxRGB` / `MAE`) | 修复后 Metal vs 原生 (`>16%` / `maxRGB`) | 修复后 CPU vs Metal (`diffPx` / `maxRGB`) | 说明 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `diag-multiple-diff`（红/蓝双外阴影叠放） | `2×` | **`1.517%` / `90`** | **`0.000%` / `11` / `0.1322`** | **`0.000%` / `11`** | `0 px` / `0` | 闭合 `style.shadows` 自底向上叠放顺序 |
| `diag-rot37-spread-pos`（`37°` 旋转 + `spread=+8`） | `2×` | **`1.686%` / `128`** | **`0.155%` / `25` / `0.1017`** | **`0.155%` / `25`** | `0 px` / `0` | 闭合局部轴向膨胀（残余仅为旋转抗锯齿边 1px 相位） |
| `diag-circ12-spread-pos`（圆角 `r=12` + `spread=+8`） | `1×` | `0.293%` / `127` | **`0.000%` / `12` / `0.0268`** | **`0.000%` / `12`** | `0 px` / `0` | 圆角半径解析偏移为 `r + spread = 20` |
| `diag-circ12-spread-pos`（圆角 `r=12` + `spread=+8`） | `2×` | `0.290%` / `127` | **`0.002%` / `20` / `0.0256`** | **`0.002%` / `20`** | `0 px` / `0` | 消除 Chebyshev 对角鼓包（`127 -> 20`） |
| `diag-circ12-spread-neg`（圆角 `r=12` + `spread=-6`） | `1×` | `0.104%` / `128` | **`0.000%` / `10` / `0.0079`** | **`0.000%` / `10`** | `0 px` / `0` | 圆角半径解析收缩为 `r - 6 = 6` |
| `diag-circ12-spread-neg`（圆角 `r=12` + `spread=-6`） | `2×` | `0.099%` / `128` | **`0.005%` / `20` / `0.0076`** | **`0.005%` / `20`** | `0 px` / `0` | 消除负向形态学拐角失真 |
| `diag-inner-circ12-spread-pos`（圆角内阴影 `spread=+8`） | `1×` | `0.188%` / `77` | **`0.000%` / `12` / `0.0151`** | **`0.000%` / `12`** | `0 px` / `0` | 内阴影孔洞解析收缩为 `r - 8 = 4` |
| `diag-inner-circ12-spread-pos`（圆角内阴影 `spread=+8`） | `2×` | `0.183%` / `81` | **`0.016%` / `28` / `0.0277`** | **`0.016%` / `28`** | `0 px` / `0` | `>16%` 降低 `11.4×`，`CPU == Metal` 零差异 |
| `diag-stroke-inside-shadow` / `outside` / `hard` | `2×` | `0.000%` / `<= 4` | `0.000%` / `<= 4` / `<= 0.1264` | `0.000%` / `<= 4` | `0 px` / `0` | 内/中/外描边单边框投射与原生一致 |

---

## 3. Issue `#473`：16 组渐进模糊与径向切片 CPU / Apple Metal 对比表

| 用例 | 尺度 | vs `sketchtool 2025.1.3` (`>16%` / `maxRGB`) | 修复前 CPU vs Metal (`diffPx` / `maxRGB`) | 修复后 CPU vs Metal (`diffPx` / `>16%` / `maxRGB` / `MAE`) | Metal 绘制调用 / 峰值纹理 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `clear` | `1×` / `2×` | `0.000%` / `0` | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `16` / `18.3 MiB` (`2×`) |
| `uniform-12` | `1×` / `2×` | `0.000%` / `3` | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `50` / `39.6 MiB` (`2×`) |
| `uniform-6` | `1×` / `2×` | `0.000%` / `4` (`1×`), `3` (`2×`) | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `25` / `31.3 MiB` (`2×`) |
| `linear-12` | `1×` / `2×` | 仅 `2026+` 支持渐进 | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `25` / `34.9 MiB` (`2×`) |
| `linear-half` | `1×` / `2×` | 仅 `2026+` 支持渐进 | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `25` / `34.9 MiB` (`2×`) |
| `linear-full` | `1×` / `2×` | `0.000%` (`1×`) / `0.868%` (`2×`) | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `25` / `34.9 MiB` (`2×`) |
| `linear-multi` | `1×` / `2×` | 仅 `2026+` 支持渐进 | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `66` / `38.8 MiB` (`2×`) |
| `radial`（缓坡） | `1×` / `2×` | 仅 `2026+` 支持渐进 | `0 px` / `0` | `0 px` / `0.000%` / `0` / `0.0000` | `49` / `37.8 MiB` (`2×`) |
| `radial-ellipse`（`aspect=0.6`） | `1×` | 仅 `2026+` 支持渐进 | `3,604 px` / `38` | **`964 px` / `0.101%` / `39` / `0.0776`**（内部 `0% > 16`） | `100` / `10.4 MiB` |
| `radial-ellipse`（`aspect=0.6`） | `2×` | 仅 `2026+` 支持渐进 | `14,536 px` / `48` | **`4,126 px` / `0.098%` / `48` / `0.0804`**（内部 `0% > 16`） | `118` / `40.2 MiB` |
| `radial-ellipse-05`（`aspect=0.5`） | `1×` | 仅 `2026+` 支持渐进 | `3,550 px` / `38` | **`934 px` / `0.101%` / `39` / `0.0767`**（内部 `0% > 16`） | `149` / `10.9 MiB` |
| `radial-ellipse-05`（`aspect=0.5`） | `2×` | 仅 `2026+` 支持渐进 | `14,504 px` / `48` | **`4,108 px` / `0.098%` / `48` / `0.0804`**（内部 `0% > 16`） | `176` / `42.0 MiB` |
| `radial-cropped`（`11°` 旋转 + `sat=0.4`） | `1×` | 仅 `2026+` 支持渐进 | `4,439 px` / `60` | **`3,385 px` / `0.195%` / `61` / `0.1847`** | `123` / `11.5 MiB` |
| `radial-cropped`（`11°` 旋转 + `sat=0.4`） | `2×` | 仅 `2026+` 支持渐进 | `17,857 px` / `78` | **`13,513 px` / `0.201%` / `78` / `0.1992`** | `141` / `44.9 MiB` |
| `saturation-multi`（`sat=0.4` 多停靠点） | `1×` / `2×` | 仅 `2026+` 支持渐进 | `3 px` (`1×`), `0 px` (`2×`) | `3 px` (`1×`), `0 px` (`2×`) / `0.000%` / `<= 1` | `86` / `38.4 MiB` (`2×`) |
| `layer-12` / `layer-linear` / `layer-half` | `1×` / `2×` | 透明背景导出口径差异 | `<= 1 px` / `<= 1` | **`0 px` / `0.000%` / `0` / `0.0000`** | `15` / `19.5 MiB` (`2×`) |
| `layer-radial`（陡峭径向图层模糊） | `1×` | 仅 `2026+` 支持渐进 | **`11,400 px` / `10`** | **`0 px` / `0.000%` / `0` / `0.0000`** | `43` / `6.2 MiB` |
| `layer-radial`（陡峭径向图层模糊） | `2×` | 仅 `2026+` 支持渐进 | **`46,164 px` / `11`** | **`0 px` / `0.000%` / `0` / `0.0000`** | `52` / `24.9 MiB` |

> 注：`radial-ellipse` / `radial-ellipse-05` 上剩余的 `0.098%–0.101%` CPU-Metal 差异完全集中在镜头上下边缘 `4px` 带内——原因是当前 `origin/main` 的 CPU `blur_plate` 仍走 `downsample_average + upsample_bilinear`（越界零采样），而本分支的 Metal GPU 已采用无损全分辨率等半径切片；待在飞 PR `#1534`（CPU 全分辨率积分图切片）合入后，该边界差异将同步归零。

---

## 4. 回归测试与门禁执行记录

```bash
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml --profile desktop-dev -p futureox-design-kernel \
  --test sketch_shadow_and_progressive_native_parity \
  --test sketch_shadow_matrix_measure \
  --test sketch_srgb_composite \
  --test progressive_background_blur \
  --test sketch_blur_import \
  --test sketch_adaptable_color \
  -- --test-threads=2

CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml --profile desktop-dev -p futureox-design-gpu --lib -- --test-threads=2

CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml --profile desktop-dev -p futureox-design-gpu \
  --features hardware-tests --test sketch_shadow_and_progressive_metal -- --test-threads=1 --nocapture

gh pr diff 1534 | git apply --check
gh pr diff 1535 | git apply --check
```

## 5. 剩余边界说明（为何使用 `Refs` 而非 `Fixes`）

- **`Refs #177`**：18 类阴影矩阵与圆角/旋转 `spread`、多重阴影叠放顺序、`.sketch`/`.fd` 往返、撤销重做、`1×/2×/3×` 导出及 Apple Metal 硬件回读均已验证通过；但 `#177` 验收项中还包含打包桌面端 Electron GUI 自动化回放与非矩形任意自由曲线（Bézier）路径的解析偏移 `spread`，按诚实门禁口径保留 `Refs #177`。
- **`Refs #473`**：陡峭径向渐进模糊的 Apple Metal GPU 等半径切片合成已补齐并与 CoreImage `CIMaskedVariableBlur` 完成交叉探针验证；但本机未安装 Sketch `2026.3.1` 原生 CLI，无法生成 `2026.3.1` 渐进模糊金标参考图以宣告关闭 `#473` 的原生残差验收项，因此保留 `Refs #473`。
