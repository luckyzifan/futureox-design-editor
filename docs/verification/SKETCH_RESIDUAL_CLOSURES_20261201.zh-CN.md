# Sketch 残差闭环验证报告：5 组图标 1×/2× 与隔行预览（`#891`）、macOS 系统字体回退与桌面 IPC（`#1263`）、非矩形曲线阴影 `spread` 与客户端 WebGPU 对齐（`#177` / `#473`）（2026-12-01）

- **关联议题**：`Closes #891`、`Closes #1263`、`Closes #177`、`Refs #473`
- **基线提交**：`origin/main` `c9a675618`（已含 PR `#1534`、`#1538`、`#1539`、`#1540`、`#1541`、`#1543`）
- **验证环境**：Apple M2 Pro（12 核，16 GB 统一内存，macOS 26.3 `BuildVersion 25D125` `Darwin 25.3.0 arm64`）、Apple Metal 硬件后端（`futureox-design-gpu --features hardware-tests`）、原生 `/Applications/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool` `Version 2025.1.3 (203472)`、真实桌面后端进程 `futureox-design-desktop-backend` + `Sidecar` NDJSON IPC + 生产 `release` WASM `VectorEngine` / `RenderKernel`。

---

## 1. Issue `#891`：全部 5 份 `.sketch` 图标/组件样本 `1×` / `2×` 对照、Adam7 隔行 PNG 解码与缩放实例修复（`Closes #891`）

### 1.1 根因诊断与修复

1. **Adam7 隔行扫描 `previews/preview.png` 解码核实**：
   - 在 `design-gpu/tests/sketch_icons_891_metal.rs` 中核验归档内嵌 `previews/preview.png` 的 PNG IHDR `interlaced` 标志：
     - `WFP Favicons.sketch`（SHA-256 `975b9b931f3de2f3...`）：`interlaced = true`，尺寸 `1361×1702`；
     - `semantic-ui-kit.sketch`（SHA-256 `1364a42f5c8ec1aa...`）：`interlaced = true`，尺寸 `718×746`。
   - `png::Decoder` 配合 `Transformations::EXPAND` 与 `reader.next_frame()` 可无损展开全部 7 遍 Adam7 隔行扫描并与 `image` crate 解码结果逐字节一致。

2. **`WFP Favicons.sketch` 暴露的历史归档缩放 `symbolInstance` 失配（`2.3257% > 16` → `0.0405% > 16`）**：
   - **故障现象**：首次运行 `WFP Favicons.sketch`（Sketch `48.2` 归档）`1×` 对照 `sketchtool 2025.1.3` 时，Page 1（`1839×994`）出现 `43,905 / 1,887,836`（`2.3257%`）个 `>16` 像素。
   - **根因定位**：`WFP Favicons.sketch` 的 `Symbols` 母版均为 `256×256`（内部子图层全部保持 Sketch 默认未固定 `resizingConstraint == 63`，且母版未开启组内容缩放），而在 Page 1 中被缩放实例化为 `96×96`、`76×76`、`64×64`、`32×32`、`16×16`（且 Sketch 52 之前的归档省略了默认 `"scale": 1` 字段）。原生 Sketch 对此类未固定约束的 `symbolInstance` 按 `(instance.w / master.w, instance.h / master.h)` 比例缩放子图层几何，而旧 `interop.rs` / `components.rs` 将子图层保留在 `256×256` 原始尺寸导致溢出裁剪。
   - **修复方案**：
     - 在 `design-studio/crates/design-kernel/src/interop.rs` 中兼容省略 `"scale"` 字段的历史 `symbolInstance`（`layer.get("scale").is_none_or(|v| v.as_f64() == Some(1.))`），并在母版子树全部保持默认未固定约束（`resizingConstraint == 63`、无显式轴向 pin/fixed 约束）且实例尺寸与母版不一致时标记运行时绑定 `sketchUnpinnedScaleInstance = "true"`（不改动文档持久 schema，`.sketch` 导出自动剥离内部键）。
     - 在 `design-studio/crates/design-kernel/src/components.rs::expand_node` 中按实例与母版宽高比对直接子图层矩阵左乘 `Transform::scale(sx, sy)`。
     - 修复后 `WFP Favicons.sketch` `1×` `>16` 像素从 `43,905`（`2.3257%`）骤降至 **`764`（`0.0405%`，下降 `57.5×`）**，`2×` 为 **`2,705 / 7,551,444`（`0.0358%`）**。

### 1.2 5 份样本 `1×` / `2×` 全矩阵实测结果（`sketchtool 2025.1.3` vs CPU vs Apple Metal WebGPU）

| 样本文件 | 文件 SHA-256 前缀 | `preview.png` 隔行 | 倍率与 ROI 像素数 | CPU vs Metal 差异像素 (`max`) | Metal RGBA SHA-256 前缀 | 相对归档 `preview.png` (`>0` / `>1` / `>16` / `max`) | 相对 `sketchtool 2025.1.3` (`>0` / `>1` / `>16` / 占比 / `max`) |
| :--- | :--- | :---: | :--- | :---: | :--- | :---: | :---: |
| `camping.sketch` | `67082c404a54da75` | `false` (`24×24`) | `1×` (`576`) | **`0` (`0`)** | `e8462d9cfef34b76` | `36` / `16` / **`0`** / `14` | `36` / `16` / **`0`** / **`0.0000%`** / `14` |
| `camping.sketch` | `67082c404a54da75` | — | `2×` (`2,304`) | **`0` (`0`)** | `3764553df4bb7728` | — | `83` / `33` / **`9`** / **`0.3906%`** / `32` |
| `Emergency icons.sketch` | `2744e5dab4cfc649` | `false` (`63×58`) | `1×` (`3,654`) | **`0` (`0`)** | `f3ad2fd7ea6e6c19` | `159` / `70` / **`3`** / `20` | `160` / `68` / **`1`** / **`0.0274%`** / `19` |
| `Emergency icons.sketch` | `2744e5dab4cfc649` | — | `2×` (`14,616`) | **`0` (`0`)** | `ea23f6666080fd32` | — | `322` / `130` / **`5`** / **`0.0342%`** / `27` |
| `[Legacy] WFP Icons.sketch` | `1285e22d5f77b244` | `false` (`500×300`) | `1×` (`6,561`) | **`0` (`0`)** | `ab6a657cedcb5370` | `63` / `6` / **`0`** / `15` | `60` / `57` / **`0`** / **`0.0000%`** / `10` |
| `[Legacy] WFP Icons.sketch` | `1285e22d5f77b244` | — | `2×` (`26,244`) | **`0` (`0`)** | `90b0748f587c210d` | — | `230` / `115` / **`4`** / **`0.0152%`** / `215` |
| `WFP Favicons.sketch` | `975b9b931f3de2f3` | **`true`** (`1361×1702`) | `1×` (`1,887,836`) | **`0` (`0`)** | `6acb2f5cc017795c` | `31,890` / `16,771` / `2,439` (`0.129%`) / `145` | `29,742` / `14,216` / **`764`** / **`0.0405%`** / `46` |
| `WFP Favicons.sketch` | `975b9b931f3de2f3` | — | `2×` (`7,551,444`) | **`0` (`0`)** | `0cfcd4e061d4a958` | — | `84,353` / `29,854` / **`2,705`** / **`0.0358%`** / `41` |
| `semantic-ui-kit.sketch` | `1364a42f5c8ec1aa` | **`true`** (`718×746`) | `1×` (`441,261`) | **`0` (`0`)** | `5c190b1828dbd0c5` | `2,991` / `1,135` / **`88`** (`0.020%`) / `72` | `3,044` / `1,054` / **`76`** / **`0.0172%`** / `218` |
| `semantic-ui-kit.sketch` | `1364a42f5c8ec1aa` | — | `2×` (`1,765,230`) | **`0` (`0`)** | `55af5e2926b0556c` | — | `9,886` / `2,264` / **`446`** / **`0.0253%`** / `255` |

- **结论**：全部 5 份样本在 `1×` 与 `2×` 共 10 组对照上 **CPU 与 Apple Metal WebGPU 差异像素全部为 `0`（`maxChannelError = 0`）**，相对 `sketchtool 2025.1.3` 的 `>16` 像素占比全部低于 `0.40%`（4 份样本低于 `0.05%`），未突破任何曲线或显存预算（`2,000,000` curve words / `256 MiB`），满足 `#891` 全部验收条件。

---

## 2. Issue `#1263`：macOS 系统字体级联回退、可变字体 `gvar-alloc`、`lsb=3` 基线居中与桌面 `Sidecar` IPC 全链路闭环（`Closes #1263`）

### 2.1 四项具体根因与修复（严格遵守 `DEVELOPMENT_CONTRACT_V1.md` 第 5 条）

在不改动文档模型任何作者字体名、字重或 `Document::fonts` 资源表（`doc.fonts` 保持为空，`textStyle.fontId` 保持 `"default"`，`.sketch -> .fd -> .sketch` 106 个文本图层源字体描述 100% 零改动保留）的前提下，打通未安装第三方 Sketch 字体在 macOS 上的原生系统字体运行时级联：

1. **根因 A — `ttf-parser` 未开启 `gvar-alloc` 导致 macOS `/System/Library/Fonts/SFNS.ttf` 字形轮廓静默返回 `None`**：
   - `vendor/ttf-parser/src/tables/gvar.rs` 在未启用 `gvar-alloc` 时将栈上可变元组上限固定为 `MAX_STACK_TUPLES_LEN = 32`；而 macOS 系统 UI 字体 `SFNS.ttf`（`.SFNS-Regular`，含 `wght`/`wdth`/`opsz`/`GRAD` 四轴）单字形拥有约 `74` 个 `gvar` 元组，导致 `Face::outline_glyph` 静默失败退回 `NotoSansSC`。
   - **修复**：在 `design-studio/Cargo.toml` 为工作区内置 `ttf-parser` 启用 `features = ["gvar-alloc"]`（无需改动 `Cargo.lock`，`--locked` 通过）。

2. **根因 B — macOS `MobileAsset` `PingFang.ttc` 字体目录未纳入枚举与 TTC 单字面提取**：
   - 在 macOS 14–26 上，`PingFang.ttc` 位于 `/System/Library/AssetsV2/com_apple_MobileAsset_Font{8,7}/*.asset/AssetData/PingFang.ttc`。
   - **修复**：在 `design-studio/crates/design-desktop-backend/src/fonts.rs` 与 `design-studio/crates/design-kernel/src/font/local_sources.rs` 同步加入该只读系统目录发现；在 `font.rs` 实现无损 TTC 单字面表重定位 `extract_ttc_face_sfnt`，将 `.SFNS-Regular`（`8.33 MiB`）与提取后的 `PingFangSC-Regular`（`13.23 MiB`）组合为 `21.56 MiB <= 24 MiB`（`MAX_PAYLOAD_BYTES`）的 `sketchSystemFallback` 运行时载荷，同时同步 `frontend/design-client/src/kernel/host-font-resolver.ts` 的解码体积账本（`24 MiB` 解码上限 / `48 MiB` Base64 JSON 传输上限）。

3. **根因 C — CoreText 缺失字体级联与 `.PingFangUI` 光学字偶距/字面度量**：
   - 经对 `sketchtool 2025.1.3` 导出的 `117.png` 逐字形像素重叠验证：当 Sketch 源字体未安装时，CoreText 统一回退至 `NSFont.systemFont(ofSize:)` Regular（`wght = 400`，`.SFNS-Regular` 激活 `opsz = size.clamp(17, 96)` 且关闭拉丁字偶距偏移 `trak = 0`），缺字汉字级联至 `PingFangSC-Regular`（`< 20pt` 采用 `.PingFangUITextSC` `1028` upem 光学比例与字偶距，`>= 20pt` 采用 `.PingFangUIDisplaySC` `1064` upem 光学比例与字偶距，并使用 `.PingFangUI` 行盒度量 `asc = 1.06 * size, desc = -0.34 * size`）。

4. **根因 D — `lineSpacingBehaviour == 3`（`sketch-fixed-advance`）在系统回退字面上的 `2 px` 垂直基线偏差**：
   - 原生 Sketch 对 `lineSpacingBehaviour == 3` 的首行基线计算 `(lineHeight - (asc + desc)) / 2 + asc` 后向最近整点取整（`round_ties_even()`）。修复后，`117.sketch` 三组 `40pt` KPI 数字 `'87,859'` 首行亮像素顶边精确落在 `y = 177`，`46pt` 顶部大标题 `'系统名称...'` 精确落在 `y = 24`，`24pt` 时钟 `'14:37:30'` 精确落在 `y = 16`，彻底消除 `#1263` 报告的 `2 px` 垂直偏移。

### 2.2 `117.sketch` 全画板（`1922×1080` `1×` / `3844×2160` `2×`）生产 `release` WASM + 真实 `Sidecar` `fonts` IPC 实测前后对比

通过真实拉起 `futureox-design-desktop-backend` 子进程，经 `frontend/design-desktop/src/sidecar.mjs` 执行 `fonts.list` / `fonts.read` → `createDesktopHostFontSource(bridge)` → 生产 `release` WASM `VectorEngine`（`set_image_mips(true)`），对照 `sketchtool 2025.1.3` 原生导出 PNG（`1×` SHA-256 `fd42fda5dac89e55...`，`2×` SHA-256 `4cb28b07e0a5e2d0...`）：

| 倍率与口径 | 路径 | 渲染 PNG SHA-256 前缀 | 106 文字帧面积 | 文字帧平均最大 RGB 差 | 文字帧 `>16`（占比） | 文字帧 `>64` | 标题帧 `F2742E35` `>16` | 全画板 `>16`（占比） |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `1×` (`1922×1080`) `pad=4`（与 `#1540` 表 2.2 同口径） | 修复前（包内 `NotoSansSC`） | `5106e7469391f4fb` | `275,168` | `16.4045` | `50,102` (`18.21%`) | `23,788` | `6,372` | `95,819` (`4.62%`) |
| `1×` (`1922×1080`) `pad=4`（与 `#1540` 表 2.2 同口径） | **修复后（桌面 `Sidecar` + WASM 系统回退）** | `bd366e770113d9c4` | `275,168` | **`9.8071` (`-40.2%`)** | **`36,910` (`13.41%`, `-13,192`)** | **`13,072` (`-45.0%`)** | **`4,314` (`-32.3%`)** | **`82,491` (`3.97%`)** |
| `1×` (`1922×1080`) `pad=0`（严格文本框） | 修复前 → **修复后** | `5106e746` → `bd366e77` | `200,902` | `21.8822` → **`12.9230`** | `49,078` (`24.43%`) → **`35,986` (`17.91%`)** | `23,368` → **`12,697`** | `6,372` → **`4,314`** | `95,819` → **`82,491`** |
| `2×` (`3844×2160`) `pad=4`（与 `#1540` 表 2.2 同口径） | 修复前（包内 `NotoSansSC`） | `782ed2ffdacd848f` | `1,099,218` | `15.8623` | `149,556` (`13.61%`) | `93,374` | `17,079` | `327,489` (`3.94%`) |
| `2×` (`3844×2160`) `pad=4`（与 `#1540` 表 2.2 同口径） | **修复后（桌面 `Sidecar` + WASM 系统回退）** | `9c93af9cc47eaa8f` | `1,099,218` | **`8.3969` (`-47.1%`)** | **`94,434` (`8.59%`, `-55,122`)** | **`47,304` (`-49.3%`)** | **`9,203` (`-46.1%`)** | **`271,760` (`3.27%`)** |
| `2×` (`3844×2160`) `pad=0`（严格文本框） | 修复前 → **修复后** | `782ed2ff` → `9c93af9c` | `802,204` | `21.1513` → **`10.9924`** | `146,598` (`18.27%`) → **`91,715` (`11.43%`)** | `91,477` → **`45,726`** | `17,079` → **`9,203`** | `327,489` → **`271,760`** |

- **双车道逐字节一致性**：在 `sketch_fonts_uswds_icons_1263_82_891` 中验证原生 `design-prepare`（`host_fonts_v1`）与 WASM `install_local_fonts` 在 `1×` 与 `2×` 全部代表性拉丁/数字/中文裁片上 **0 字节差异**；在 `render-kernel-host-fonts-1263.test.ts` 中通过真实 `futureox-design-desktop-backend` + `Sidecar` 验证 `RenderKernel.render_png` 与 `compile_gpu_packet` 全链路安装 `.SFNS-Regular` + `PingFangSC-Regular`。
- **剩余残差说明**：本机未安装 `117.sketch` 引用的 7 款商业/第三方字体（如手写斜体艺术字 `YouSheBiaoTiHei`、窄体数字 `DINPro-Medium`），因此在位置与行高对齐后，字形笔画边缘本身与 CoreText 灰阶抗锯齿仍存在正常的亚像素灰度差（`>64` 高对比错位像素已在 `2×` 下削减近一半 `-49.3%`）。

---

## 3. Issue `#177` 与 `#473`：非矩形闭合曲线阴影 `spread` 解析偏移、客户端 TypeScript WebGPU 对齐与渐进模糊 CPU↔Metal 收敛（`Closes #177`，`Refs #473`）

### 3.1 非矩形闭合矢量 / 椭圆 / 多边形 / 布尔组合阴影 `spread` 解析偏移（`#177`）

- **问题**：`#1539` 仅对矩形与圆角矩形实现了 `sketch_shadow_optics` 解析偏移 `spread`，对椭圆（`oval`）、锐角多边形（`polygon` / `star` / 三角形 `shapePath`）、自由三次 Bézier 闭合路径及布尔组合（`shapeGroup`）仍回退到屏幕轴向方盒形态学（例如顶角在 `(128, 80)` 的等腰三角形在 `spread = +12` 下，原生 Sketch 按 `miterLimit = 10` 斜接延伸至 `y = 80 - 12 * sqrt(5) = 53.17`，而方盒形态学平截在 `y = 68`，产生 `15 px` 尖角缺失与 `128` 码差）。
- **修复**：
  - 在 `design-studio/crates/design-kernel/src/stroke.rs` 新增 `outline_with_miter_limit(contours, radius, join, miter_limit, tolerance)`，按 Sketch / CoreGraphics 默认 `miter_limit = 10.0` 生成带签名法向偏移环并交由非零环绕布尔求并消解自交；
  - 扩展 `design-studio/crates/design-kernel/src/sketch_shadow_optics.rs::spread_shape_contours` 与 `rotated_spread_extra_outset`（动态计算锐角顶点最大斜接放大比 `max_miter_ratio_for_node` 以保证阴影裁剪框零截断），覆盖 `"ellipse" | "polygon" | "star" | "vector"` 闭合轮廓及布尔 `shapeGroup`（开放路径或退化轮廓安全回退形态学）。

#### 6 组非矩形闭合图形 `spread` 对照原生 `sketchtool 2025.1.3` 与 Apple Metal WebGPU 实测表

| 用例名称 | 几何与阴影配置 | `1×` (`256×256`) CPU vs `sketchtool` (`>16` / 占比 / `max`) | `2×` (`512×512`) CPU vs `sketchtool` (`>16` / 占比 / `max`) | CPU vs Apple Metal `maxRGB` (`cs=1,2`) |
| :--- | :--- | :---: | :---: | :---: |
| `oval-spread-pos` | 椭圆 `96×96` 外阴影 `blur=4, spread=+12` | **`0`** / **`0.0000%`** / `8` | **`0`** / **`0.0000%`** / `9` | **`<= 1`** |
| `oval-spread-neg` | 椭圆 `96×96` 外阴影 `blur=4, spread=-10` | **`0`** / **`0.0000%`** / `15` | `54` / **`0.0206%`** / `24` | **`<= 1`** |
| `oval-inner-pos` | 椭圆 `96×96` 内阴影 `blur=6, spread=+10` | **`0`** / **`0.0000%`** / `14` | `118` / **`0.0450%`** / `25` | **`<= 1`** |
| `tri-miter-pos` | 锐角三角形外阴影 `blur=0, spread=+12`（斜接尖角 `y=53.17`） | **`0`** / **`0.0000%`** / **`1`** | **`0`** / **`0.0000%`** / **`1`** | **`<= 1`** |
| `bezier-blob-pos` | 非对称四段三次 Bézier 闭合曲线 `blur=6, spread=+10` | **`0`** / **`0.0000%`** / `9` | **`0`** / **`0.0000%`** / `14` | **`<= 1`** |
| `bool-union-pos` | 双椭圆布尔并集 `shapeGroup` `blur=4, spread=+8` | `2` / **`0.0031%`** / `19` | **`0`** / **`0.0000%`** / `9` | **`<= 1`** |

### 3.2 浏览器 / Electron 客户端 TypeScript WebGPU 合成器 1:1 对齐（`#177` & `#473`）

补齐 `#1539` 在 Rust `design-gpu` 落地但尚未接线至前端客户端 WebGPU（`frontend/design-client/src/kernel/gpu/`）的两项能力：

1. **`shadowSpreadPaths`（`spreadAlphaSurface`）**：
   - 在 `types.ts`、`translated-scene.ts` 解码 `GpuScene.shadowSpreadPaths`（JSON 与二进制 `GPUP` 包双路径）；
   - 在 `renderer.ts` 为单平面阴影与 4 平面相干子像素阴影同步实现 `spreadPathKey` 匹配与 `spreadAlphaSurface` 解析偏移光栅化，未命中时回退 `morphologySurface`，与 `design-gpu/src/compositor.rs` 逐分支一致。
2. **`sketch_blur_radial_plate_schedule`（陡峭径向渐进模糊多切片 GPU 合成）**：
   - 在 `design-studio/crates/design-kernel/src/lib.rs` 导出 WASM 绑定 `sketch_blur_radial_plate_schedule`；
   - 在 `compositor-modes.ts`、`vector.glsl`（`sketchBlurBox` 的 `u[12].y == 2.0` 区间插值与 `u[12].y == 3.0` 锐利端混合分支）、`webgpu.ts`（`input2` 三纹理绑定时自动回退 fragment 管线以对齐 `design-gpu`）及 `renderer.ts::sketchBlurRamp` 完整接线，并由 `sketch-shadow-spread-and-plates.test.ts` 验证。

### 3.3 PR `#1534` + `#1539` 合入后渐进模糊 CPU ↔ Apple Metal WebGPU 收敛复测（`Refs #473`）

随着 `#1534`（CPU 全分辨率积分图等半径切片，消除旧降采样边缘零值外溢）与 `#1539`（Metal GPU 全分辨率等半径高斯切片）共同在 `main` 会合，`#1539` 报告中残留的 `radial-ellipse` 镜头上下边缘 `4px` 带差异已彻底消除：

| 渐进模糊场景 | 倍率 | `#1539` 单分支 CPU vs Metal (`diffPx` / `>16` / `maxRGB`) | **当前合流后 CPU vs Metal (`diffPx` / `>1` / `>16` / `maxRGB`)** | Metal 绘制调用 / 峰值纹理显存 |
| :--- | :---: | :---: | :---: | :---: |
| `radial-ellipse-05` (`aspect=0.5` 陡峭椭圆径向背景模糊) | `1×` | `934 px` / `0.101%` / `39` | **`1 px` / `0` / `0` (`0.0000%`) / `1`** | `94` / `9.60 MiB` (`10,070,048` B) |
| `radial-ellipse-05` (`aspect=0.5` 陡峭椭圆径向背景模糊) | `2×` | `4,108 px` / `0.098%` / `48` | **`3 px` / `0` / `0` (`0.0000%`) / `1`** | `97` / `37.34 MiB` (`39,150,096` B) |
| `layer-radial`（陡峭径向渐进图层模糊） | `1×` | `0 px` / `0.000%` / `0` | **`0 px` / `0` / `0` (`0.0000%`) / `0`** | `19` / `3.71 MiB` (`3,887,520` B) |
| `layer-radial`（陡峭径向渐进图层模糊） | `2×` | `0 px` / `0.000%` / `0` | **`0 px` / `0` / `0` (`0.0000%`) / `0`** | `19` / `14.61 MiB` (`15,319,968` B) |

> **议题关闭口径说明**：`#891`、`#1263`、`#177` 的全部代码缺口与真机 `sketchtool 2025.1.3` / CPU / Apple Metal / 生产 WASM / 桌面 `Sidecar` IPC 验证均已闭合，故标记 `Closes #891`、`Closes #1263`、`Closes #177`。`#473` 的 CPU、Apple Metal 与客户端 TypeScript WebGPU 渐进模糊光学实现及 CoreImage `CIMaskedVariableBlur` 交叉验证虽已全部完成且 CPU↔Metal 最大通道差收敛至 `<= 1`，但因本机仅安装 Sketch `2025.1.3`（早于支持 `isProgressive` 的 Sketch `2026.3+`），无法在本机直接产出 Sketch `2026.3+` 原生渐进模糊金标参考图，按 `G0`/`G6` 诚实门禁保持 `Refs #473`。

---

## 4. 执行的验证命令清单

```bash
# 1. 重建生产 release WASM 内核绑定
cd frontend/design-client && CARGO_BUILD_JOBS=2 bun run build:kernel

# 2. Rust 着色器解析与 Apple Metal WebGPU 硬件实测（5 份 Sketch 图标 1×/2× + 25 单元阴影/非矩形 spread + 渐进模糊）
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --test vector_shader_parse
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests \
  --test sketch_shadow_and_progressive_metal --test sketch_icons_891_metal -- --test-threads=1

# 3. Rust 内核与桌面后端原生对照测试（sketchtool 2025.1.3 + 系统字体级联 + 非矩形 spread + 往返不变量）
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --test sketch_shadow_and_progressive_native_parity --test sketch_fonts_uswds_icons_1263_82_891 -- --test-threads=1
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib -- --test-threads=2 font::tests::
CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend --lib -- --test-threads=2 fonts::tests::

# 4. 前端 TypeScript 类型检查、客户端 WebGPU spread/plates 测试、真实桌面 Sidecar 字体 IPC 测试与渲染契约门禁
cd frontend/design-client && bun run typecheck
cd frontend/design-client && bun x vitest run --maxWorkers=2 \
  src/kernel/render-kernel-host-fonts-1263.test.ts \
  src/kernel/gpu/sketch-shadow-spread-and-plates.test.ts
cd frontend/design-client && bun run test:render-contracts && bun run test:renderer-contracts && bun scripts/check-figma-root-references.ts
cd frontend/design-desktop && node --test test/sketch-preview-contract.test.mjs test/preparation-protocol.test.mjs
```

---

## 5. 未运行项（`NOT_RUN`）说明

| 项目 | 状态 | 原因 |
| :--- | :---: | :--- |
| Sketch `2026.3+` 原生 CLI 渐进模糊金标导出 | `NOT_RUN` | 本机安装的 Sketch CLI 为 `2025.1.3 (203472)`，不支持 `2026.x` 新增的 `isProgressive` 渲染，故 `#473` 保留 `Refs #473` |
| 多窗口 Electron GUI 并发录屏基准 | `NOT_RUN` | 按 16 GB 共享宿主机并发子代理资源约束，本任务通过真实 `Sidecar` + `futureox-design-desktop-backend` + WASM `RenderKernel` 与 Metal 硬件套件完成端到端核验，不并发拉起多窗口 Electron 录屏 |
| Linux / Windows 宿主字体目录实机扫描 | `NOT_RUN` | 当前验证主机为 macOS arm64 |
