# macOS Sketch 宿主字体回退、USWDS 全画板核验与 1× 矢量图标边缘归因（2026-12-01）

关联任务：`Fixes #82`，`Refs #1263`，`Refs #891`。

本报告记录在 Apple M2 Pro（macOS 26.3 + 原生 `sketchtool 2025.1.3` + 真实 Metal WebGPU 后端）上针对 `#1263`、`#82`、`#891` 三项任务的根因定位、代码修复、像素级对照数据与回归测试结果。未执行项在文末按实际原因标注为 `NOT_RUN`。

---

## 1. 测试环境与样本指纹

| 项目 | 观测值 |
| --- | --- |
| 操作系统 | macOS 26.3 (`BuildVersion 25D125`, `Darwin 25.3.0 arm64`) |
| 硬件 / GPU | Apple M2 Pro（12 核，16 GB 统一内存，`Metal` `IntegratedGpu`） |
| Rust 工具链 | `rustc 1.99.1 (58cf8f9c3 2026-10-13)` |
| 原生 Sketch CLI | `/Applications/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool` `Version 2025.1.3 (203472)` |
| 基线提交 | `origin/main` `180dcf176` |
| `/System/Library/Fonts/Helvetica.ttc` | `2,369,592` B，SHA-256 `25eceb458d4baf628ee0b6a135a9f8ac5ec7b2826646720834bd2bf00dfc825a` |
| `117.sketch`（本地只读） | `5,013,257` B，SHA-256 `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| `uswds-colors.sketch`（本地只读） | `2,014,749` B，SHA-256 `64ae57e92d8500e003334f5cdaeab37089af5d43e1f8825e180ae34eafbfe995` |
| `camping.sketch`（本地只读） | `6,403` B，SHA-256 `67082c404a54da750e46106fc86fbcdc504ae92196bc1bcea4a9f99d5769bcd4` |
| `Emergency icons.sketch`（仓库内） | `12,774` B，SHA-256 `2744e5dab4cfc649fde5c9b270973daebf2b1d7ac9d3d6bd910609fbf443593b` |
| `[Legacy] WFP Icons.sketch`（仓库内） | `198,126` B，SHA-256 `1285e22d5f77b244d8f3185778086bd3ba21baac1910443afc6c7eaa8171ed93` |

---

## 2. Issue `#1263`：WASM 宿主字体链路、macOS `Helvetica.ttc` 名称表与样式级字体描述往返

### 2.1 三项具体故障与修复

1. **Bug A — `render-kernel.ts` 及无原生 `design-prepare` 的 WASM 车道宿主字体死胡同与跨文档残留**：
   - **旧行为**：`RenderKernel.installDocumentHostFonts()` 仅在 `this.preparation?.hostFonts === true` 时请求 `host_fonts_v1` 并写入仅用于解码位图的 `this.assets`（且未先 `detachImageDecoder()`，亦未校验异步返回时的 `revision` / `contentOwner`）；当 `RenderKernel` 运行在无 `PreparationChannel` 的纯 WASM 车道（`!this.preparation`，此时 `this.assets` 正是执行 `load_document` / `compile_gpu_packet` / `render_png` / `render_region_png` 的活跃 `VectorEngine`）或运行在浏览器/桌面 WASM `preparation-worker.ts` 车道时，既不会解析并注入 `DesktopBridge.fonts` 的本机字体，也不会在切换文档所有者时清空 WASM 侧的 `LocalFonts`（因 `wasm32` 目标上 `adopt_sketch_source_fonts` 不主动重置 `self.local`）。
   - **新行为**：
     - 新增 `frontend/design-client/src/kernel/host-font-resolver.ts`，按与 `font.rs::sketch_source_names_by_node` 相同的优先级提取 `sketchContainers.nodeMetadata`、`designSystem.fontSources` 与文本节点 `bindings.sketchSourceFonts` 中的源字体名，并在无原生 `design-prepare` 但存在 `DesktopBridge.fonts` 时匹配并读取本机字面（遵守单字面 20 MiB、总载荷 24 MiB、最多 16 项上限）。
     - `RenderKernel.load_document` 在纯 WASM 车道与 WASM `preparation-worker.ts` 车道均支持按文档解析并安装本机字体，切换文档或请求失败时重置为 `'[]'`；通过 `(revision, contentOwner)` 栅栏丢弃旧文档所有者的乱序异步回复；在共享位图解码器（`shareImageDecoder`）场景下先 `detachImageDecoder()` 再写入，杜绝跨车道污染。
     - `client.ts` 与 `render-worker.ts` 将解析后的 `localFonts` 随文档同步与 `document-fallback` 一并传递，保证画布编译（`compile_gpu_packet`）与 PNG 导出（`render_png` / `render_region_png`）使用同一套宿主运行时字面。
     - 修复 WASM 绑定 `VectorEngine::load_local_fonts`（`lib.rs` / `renderer.rs::Engine::install_local_fonts`）：此前直接调用 `self.inner.fonts.install_local_fonts_json` 未重置 `self.paths`、`layout_dirty`、`world_support` 与 `frame_scene`，导致前后两份文档引用同名 `sketchSourceFonts` 时第二次切换回包内字体仍复用上一份文档缓存的宿主字形轮廓；现已与 `Engine::load_font` 对齐完整几何与场景缓存失效。

2. **Bug B — macOS `/System/Library/Fonts/Helvetica.ttc` Platform 1 Encoding 0 名称表与测试修复**：
   - `/System/Library/Fonts/Helvetica.ttc` 的 6 个字面（含 face 0 `Helvetica` Regular）仅在 Macintosh `platform_id = 1, encoding_id = 0` 记录中存储 `FAMILY`（`id = 1`）与 `POST_SCRIPT_NAME`（`id = 6`），`ttf_parser::Name::to_string()` 对其返回 `None`。
   - 统一 `face_name_value` 与 `pick_name_table_value` 的语言优先级：Unicode 记录始终优先（`0x0409` 英语优先），仅在无有效 Unicode 记录时回退到可打印 ASCII 范围（`0x20..=0x7e`、非空、无控制字符、长度 `<= 200`）的 Macintosh Roman 记录，并优先选取 `language_id == 0`（Macintosh English）。
   - 修复 `font::tests::name_table_reader_matches_parsed_faces_without_reading_the_body` 在 macOS 上硬编码 Linux `/usr/share/fonts/truetype/...` 路径导致的 panic，为 macOS 增加 `/System/Library/Fonts/Helvetica.ttc` 与 `/System/Library/Fonts/HelveticaNeue.ttc` 不读字形表体的名称表一致性校验，并新增 `macos_helvetica_ttc_platform_one_name_resolves_and_matches_wasm_local_fonts` 验证 `Engine::load_document` 解析 `Helvetica.ttc` 后与 `host_font_payload_json -> install_local_fonts_json`（WASM 路径）逐字节一致。

3. **Bug C — Sketch 样式级 `MSAttributedStringFontAttribute`（含 `117.sketch` 4 处 `YouSheBiaoTiHei` 与可变字体 `variation` 轴）往返**：
   - 扩展 `interop.rs::is_plain_style_font_descriptor`，在保留 `(name, size)` 校验基础上支持带合法有限数值 `variation` 轴字典（最多 16 轴）的样式级 `fontDescriptor`，避免可变字体样式级描述在 `.sketch -> .fd -> .sketch` 往返时丢失。
   - 对本地只读 `117.sketch` 实测 `import_sketch_report -> encode_authored_json (.fd) -> decode_authored_json -> export_sketch`：**全部 106 个文本图层的 run 级字体描述与全部 4 个样式级 `YouSheBiaoTiHei` 描述 100% 原样保留（0 丢失）**。

### 2.2 `117.sketch` 原生 `sketchtool 2025.1.3` 1× / 2× 实测对照

本机未安装 `117.sketch` 引用的 7 款外部商业/第三方字体（`YouSheBiaoTiHei`、`DINPro-Medium`、`DINPro-Regular`、`Alibaba PuHuiTi` Regular/Medium/Bold、`Barlow-Medium`）。CoreText 探针确认原生 `sketchtool` 对缺失字体先落到 `Helvetica.ttc`（ASCII/数字），汉字级联到 `PingFangSC-Regular`；当启用 macOS 本机 UI 轮廓桥（`futureox-sketch-font-outlines`）时，2× 下正文汉字改走 `.PingFangUITextSC-Regular`，106 个文字帧 `>16` 像素减少 `16,958`：

| 倍率与路径 | 原生 PNG SHA-256 | 渲染 PNG SHA-256 | 106 文字帧面积 | 文字帧平均最大 RGB 差 | 文字帧 `>16` | 文字帧 `>64` | 标题帧 `F2742E35` `>16` | 标题溢出区 `>16` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1× (`1922×1080`) 包内回退 | `fd42fda5dac8...` | `2bf0fd01dc47...` | `275,720` | `16.3728` | `50,102` | `23,788` | `6,426` | `1,078` |
| 2× (`3844×2160`) 包内回退 | `4cb28b07e0a5...` | `f311fc4aed0d...` | `1,102,880` | `15.8112` | `149,556` | `93,374` | `17,214` | `3,912` |
| 2× (`3844×2160`) 含本机 `PingFangUI` 轮廓桥 | `4cb28b07e0a5...` | `58a13eebd179...` | `1,102,880` | `16.0309` | `132,598` | `89,045` | `25,988` | — |

> 注：画板外区域存在 `43,551`（1×）/ `169,269`（2×）个 `>16` 像素，定位自 `117` 内嵌的 8 个 `68×68` 子 `artboard`（如 `画板 17`）：`sketchtool export artboards` 导出父画板时将嵌套子画板留白，而内核按可见嵌套 `frame` 正常绘制图标内容，属已知导出语义差异而非文字偏移。`#1263` 仍保持打开（`Refs #1263`），因本机未装上述 7 款外部源字体且未在本子任务内启动 Electron GUI。

---

## 3. Issue `#82`：`USWDS colors` 全画板 `3193×3821` 原生 `sketchtool` + Metal WebGPU 核验

### 3.1 `sketch/preview/display.rs` 栅格配置修复

- `USWDS_COLORS_TEXT_20261110.md` 指出 `sketch/preview/display.rs::display_snapshot` 将非色彩管理的 sRGB Sketch 会话硬编码为 `RasterProfile::Figma`，导致原生会话预览走字形轮廓而非 FreeType 灰度设备掩码（`50v` 裁片在 `Figma` 下有 `127/264` 像素 `>0`，而 `Analytic` 下为 `0/264`）。
- 已修复 `display_snapshot`：仅当文档显式请求 `linearSrgbComposite` 时使用 `RasterProfile::Figma`，默认编码 sRGB Sketch 文档统一使用 `RasterProfile::Analytic`，与 `interop::import_sketch_report` 保持一致。

### 3.2 全尺寸 `3193×3821`（`12,200,453` 像素）对照结果

为严格控制字体身份，将仓库内随测的 5 款字体（`PublicSans-Regular/Light/Bold/SemiBold.otf` 与 `RobotoMono-Regular.ttf`）以 `MSJSONFileReference` 嵌入临时副本后，使用 `sketchtool 2025.1.3` 分别导出 `export artboards`（独立画板 `A95E5573-27FE-4764-B0E8-B50ABE3593B4`）与 `export pages`（整页含画板背后 19 个同级编组），并与 `design-render --backend metal --no-tile-cache --compare-cpu`（Apple M2 Pro Metal WebGPU 与 CPU 逐像素比对）在相同 `3193×3821` 视口白底合成后比较：

| 对比范围（`3193×3821 = 12,200,453` px） | 原生 PNG SHA-256 | Metal PNG SHA-256 | CPU vs Metal 差异像素 | `>0` 像素 | `>1` 像素 | `>16` 像素（占比） | `>64` 像素 | 最大通道差 | 平均 RGB 差 | 文字框内 `>16` | 细线 `>16` | 色板矩形 `>16` | 其余 `>16` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 独立画板 `uswds-colors` vs `sketchtool export artboards` | `bf685d09069a...` | `1c3668f09dc2...` | **`0`** | `90,426` | `83,652` | **`48,765` (`0.3997%`)** | `10,732` | `171` | `0.2118` | `48,151` (`98.74%`) | `614` (`1.26%`) | **`0`** | **`0`** |
| 整页 `USWDS colors` Page 0 vs `sketchtool export pages` | `087f9eddb27f...` | `53118c6e63ab...` | **`0`** | `152,135` | `136,794` | **`76,623` (`0.6280%`)** | `14,931` | `180` | `0.3251` | `76,009` (`99.20%`) | `614` (`0.80%`) | **`0`** | **`0`** |

- **全板结论**：
  1. Apple M2 Pro Metal WebGPU 与 CPU 在 `12,200,453` 个像素上 **0 像素差异（`maxChannelError = 0`）**。
  2. 全板 `>16` 比例分别为 **`0.3997%`**（画板）与 **`0.6280%`**（整页），均远低于 `1%` 筛查线。
  3. 全部 `790` 个色板矩形内部与边缘的 `>16` 像素为 **`0`**；非文字区域的 `614` 个 `>16` 像素全部来自 `y = 1162` 处 `1px` 虚线分隔线的相位抗锯齿；其余差异全部位于文字字形边缘（CoreText 灰阶光栅化 vs FreeType 无提示灰阶掩码），而 `sketch_uswds_colors_measure` 的 952 页 Quartz 文本矩阵基线误差为 `0.000000`、横向起点误差为 `0.000000`。

---

## 4. Issue `#891`：三份 1× 矢量图标边缘差异归因与 Apple Metal WebGPU 复测

### 4.1 CPU vs Apple M2 Pro Metal WebGPU 实测（含此前 `NOT_RUN` 的 `camping.sketch`）

通过 `design-render --backend metal --no-tile-cache --compare-cpu` 在同一 1× `analytic` 网格白底条件下运行全部三份文件，同时对照归档内 `previews/preview.png` 与本机 `sketchtool 2025.1.3` 新导出 PNG：

| 样本与 ROI | 尺寸 / 像素数 | CPU vs Metal 差异像素 | Metal RGBA SHA-256 | 相对归档 `preview.png` (`>0` / `>1` / `>16` / `max`) | 相对 `sketchtool 2025.1.3` (`>0` / `>1` / `>16` / `max`) | 最大差异坐标与像素 `(preview vs metal)` |
| --- | --- | ---: | --- | --- | --- | --- |
| `camping.sketch` 全板 `(0,0,24,24)` | `24×24` (`576`) | **`0`** (`max=0`) | `e8462d9cfef3...` | `36` / `16` / **`0`** / **`14`** | `36` / `16` / **`0`** / **`14`** | `(5,7)`: `[14,14,14,255]` vs `[0,0,0,255]` |
| `Emergency icons.sketch` 全板 `(0,0,63,58)` | `63×58` (`3,654`) | **`0`** (`max=0`) | `f3ad2fd7ea6e...` | `159` / `70` / **`3`** / **`20`** | `161` / `65` / **`2`** / **`20`** | `(43,27)`: `[232,143,112,255]` vs `[231,128,92,255]` |
| `[Legacy] WFP Icons.sketch` 图标区 `(360,115,81,81)` | `81×81` (`6,561`) | **`0`** (`max=0`) | `ab6a657cedcb...` | `63` / `6` / **`0`** / **`15`** | `60` / `57` / **`0`** / **`10`** | `(426,182)`: `[3,127,207,255]` vs `[1,123,192,255]` |

### 4.2 精确几何与色彩空间数学归因

1. **`camping.sketch` `(5,7)` 最大差 `14` 的精确原因（覆盖采样量化，而非线性光混合）**：
   - 画板内新月布尔减图层 `Oval(0,0,5,5) - OvalCopy(2,-1,5,5)` 在画板坐标系下外圆圆心为 `(5.5, 5.5)`、半径 `r = 2.5`，下切点位于 `(5.5, 8.0)`。
   - 在像素 `(5,7)`（`x ∈ [5,6], y ∈ [7,8]`）内，圆的真实二维面积覆盖率为 $\alpha_{2\mathrm{D}} = 0.983248$，全部未覆盖面积 $1 - \alpha_{2\mathrm{D}} = 0.016752$ 集中在最底端狭条 $y \in [7.94949, 8.0]$（若按线性光 sRGB 编码 `sRGB_encode(0.016752)` 应为 `35/255` 而非 `14/255`）。
   - 内核 CPU 与 WebGPU 共享的 8 行解析面积积分器在 $y = 7 + (k + 0.5)/8 \in \{7.0625, \dots, 7.9375\}$ 采样：最低采样行 $y = 7.9375$ 处半弦长 $\sqrt{2.5^2 - 2.4375^2} = 0.5555 > 0.5$，水平跨度 $[4.9445, 6.0555]$ 完全覆盖 $[5,6]$，故 8 行解析覆盖率精确为 $8/8 = 1.0 \Rightarrow (0,0,0,255)$；CoreGraphics 在切点狭条保留约 `14/255` 抗锯齿灰度（对称左切点 `(3,5)` 同理为 `12/255`）。

2. **`Emergency icons.sketch` `3` 个 `>16` 像素（最大差 `20`）的精确原因**：
   - 文档 `colorSpace = 0`（非色彩管理）。若为线性光混合，`(45,28)` 与 `(34,41)` 的红白边缘将变亮至约 `(216,168,171)`，但实测 `preview.png` 为 `(207,100,115)`、`sketchtool 2025.1.3` 为 `(206,100,114)`，反而比当前 `(208,117,130)` **更暗**（对应上层徽章 `l3-large` 覆盖率高约 `0.08`），而 `(43,27)` 处 `l2-large` 覆盖率低约 `0.08`（`(232,143,112)` vs `(231,128,92)`）。
   - 将本内核布尔求差后的 `svg_paths` 直接送入原生 `CoreGraphics` 光栅化（`icon-coregraphics.swift`），在 `(43,27)` 得 `(229,130,95)`（与本内核 `(231,128,92)` 仅差 `3` 码），证明 `17~20` 码残差来自 Sketch 原生 `MSImmutableShapeGroup` 复合布尔/圆角曲线离散与 CoreGraphics 抗锯齿核的细微差异，CPU 与 Metal WebGPU 在全部三份样本上严格逐字节一致。

---

## 5. 执行的验证命令与回归测试

```sh
# 1. Rust 字体名称表（含 macOS Helvetica.ttc platform 1）与宿主字体单元测试
CARGO_BUILD_JOBS=2 cargo test --locked -p futureox-design-kernel --lib -- --test-threads=2 font::tests::

# 2. Rust Sketch 往返、USWDS 度量/显示快照与图标边缘回归测试
CARGO_BUILD_JOBS=2 cargo test --locked -p futureox-design-kernel \
  --test sketch_fonts_uswds_icons_1263_82_891 \
  --test sketch_uswds_colors_measure \
  --test sketch_native_display \
  --test sketch_native_preview_contract \
  -- --test-threads=2

# 3. 便携 WASM 构建与前端 RenderKernel / 宿主字体解析 Vitest 回归测试
CARGO_BUILD_JOBS=2 python3 design-studio/scripts/build-web.py --profile desktop-dev
cd frontend/design-client && bun x vitest run --maxWorkers=2 \
  src/kernel/render-kernel.test.ts \
  src/kernel/render-kernel-host-fonts-1263.test.ts \
  src/kernel/preparation-worker.test.ts \
  src/kernel/preparation-worker-wasm.test.ts

# 4. 桌面预览协议契约测试与并发 PR 零冲突检查
cd frontend/design-desktop && node --test test/sketch-preview-contract.test.mjs test/preparation-protocol.test.mjs
gh pr diff 1534 | git apply --check
gh pr diff 1535 | git apply --check
```

---

## 6. 未运行项（`NOT_RUN`）与开放边界

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| Electron 桌面窗口 GUI 交互复测 | `NOT_RUN` | 受共享 16 GB 机器子代理约束，不在本子任务内拉起 Electron GUI 窗口 |
| `117.sketch` 7 款未嵌入商业/第三方源字体实装对比 | `NOT_RUN` | 本机未安装 `YouSheBiaoTiHei`、`DINPro`、`Alibaba PuHuiTi`、`Barlow` |
| `#891` 中 Adam7 隔行 PNG 样本（`WFP Favicons`、`semantic-ui`）与 2× 图标导出 | `NOT_RUN` | 不在本次三份 1× 核心样本复测范围内，故 `#891` 保持 `Refs #891` 不提前关闭 |
| Linux / Windows 打包产物核验 | `NOT_RUN` | 本机为 macOS arm64 |
