# Figma / Sketch 兼容补齐、操作对照与无损性能验证纪要（2026-12-08）

## 1. 环境、构建与产物摘要

- **日期 / 平台 / 硬件**：2026-12-08，macOS `26.3`（Build `25D125`），`darwin/arm64`（Apple M2 Pro），Metal 硬件 WebGPU（`gpuVendor: apple`，`isFallbackAdapter: false`），Retina `DPR = 2`，窗口 `1440×940`，`CORE_GPU_WORKING_BUDGET_MIB=1024`，`CORE_RENDER_DIAGNOSTICS=0`。
- **工具链与本地参照应用**：Rust `1.99.1 (58cf8f9c3 2026-10-13)`，Node `v24.12.0`，Bun `1.4.0`，Electron `44.7.0`，本地 Sketch `2025.1.3 (203472)`（`sketchtool` 与离线沙箱化 `fig2sketch`），本地 Figma Desktop `126.12.8`。
- **源码基线与候选分支**：基线 `origin/main`（`c31a104d1`），候选分支 `feat/figma-sketch-parity-compat-perf`，桌面构建 profile 为 `--release`。
- **本次实测 `--release` 产物 SHA-256**：
  - `frontend/design-client/public/kernel/design_kernel_bg.wasm`：`33ce4ad1ad3dcc853b078f93eaf7ff2b5e540e3585343c0904cb68dceaeb618a`
  - `frontend/design-desktop/dist/sidecar/futureox-design-desktop-backend`：`7224f0cff6dd84ba298f875b2364a2cc93dd810301ed4fbc56d3adea8ce4b325`
  - `frontend/design-desktop/dist/bin/design-render`：`e2be9339841787540e8afb8809b7f964a5a63e437522279a3fae3aa1a2258`
  - `frontend/design-desktop/dist/build-manifest.json`：`aa60b6c0bd520454bb392ce8f0236739bc9ef5c0e3e29154b0d312605e5c495b`

## 2. 本次变更内容概览

1. **老版本 `.sketch` 全量兼容与严格外部库边界（`interop.rs`）**：
   - 补齐 Sketch 导入期缺失的 `schema_version` 版本声明（斜体 `text_runs` 升至 schema 27、锚点曲线模式升至 schema 28、复合路径/矢量几何升至 schema 16、画笔/动态描边/插槽/大小写/重复升至 schema 15、Grid 轨道与定位升至 schema 38），修复 `origin/main` 上 `free-sketch-bootstrap5-ui-kit.sketch` 以及 `[Legacy] WFP UI Kit.sketch`、`WFP Logos.sketch` 触发的 `InvalidDocument` 校验回归。
   - 精细化 `admit_sketch_symbols` 判定：在无已声明外部库且实例与其覆盖目标均归属本地主组件时，允许将历史缺失本地 UUID 覆盖保留为休眠覆盖并输出显式告警（解除 35 页 `[Legacy] WFP Template.sketch` 阻塞）；对已声明外部库、未解析外部库及外部主组件实例保持严格失败关闭。
2. **Figma 2025/2026 `.fig` 原生导入与导出对齐（`fig/export.rs`、`fig/components.rs`、`fig.rs`、`import-fig.ts`）**：
   - 原生 Kiwi 导出支持 **Progressive Background Blur**（`BlurOpType::PROGRESSIVE`、`startOffset`、`endOffset`、`startRadius`，对前景渐进模糊、Sketch 曲线斜坡、未激活斜坡及无包围盒共享样式继续失败关闭），完整打通 `ios26 liquid glass attempt (Community).fig` 导出与重开。
   - 原生 Kiwi 导出与客户端/内核导入双端支持 **Figma Draw `DynamicStrokeSettings` + `strokeSeed`**（字段编号 `448` / `482`）与 **`VariableWidthPoints`**（字段编号 `447`）。
   - Rust 内核导入与原生 Kiwi 导出双端支持 **Figma 2026 Component Slots**（`ComponentPropType::SLOT = 7`、`ComponentPropNodeField::SLOT_CONTENT_ID = 4`，`schemaVersion >= 15`；已填充实例 `slot_contents` 导出保持显式失败关闭）。
   - 新增 Kiwi 类型/字段全部通过 `ExportSchemaFeatures` 按需条件注入，不影响普通文档既有二进制编码。
3. **Figma / Sketch 一一对应快捷键与对照文档（`shortcut-profiles.ts`、`editor-commands.ts`、`editor-shortcuts.ts`、`docs/OPERATIONS_PARITY.zh-CN.md`）**：
   - 补齐 `toggle-rulers`（Figma `Shift+R`、Sketch macOS `Ctrl+R`，保留 Windows/Linux 浏览器 `Ctrl+R`）、`text-align-left/center/right/justify`（Figma `Mod+Alt+L/T/R/J` 含 macOS Option 字符映射；Sketch macOS `Mod+Shift+{/|/}`）。
   - 新增 [Figma / Sketch 功能与操作快捷键一一对照表](../OPERATIONS_PARITY.zh-CN.md) 并在 `docs/README.md` 与 `docs/USAGE.zh-CN.md` 建立索引。
4. **无损缩放像素加载与多画板/穿透组交互拖拽提速（`canvas-effect-sampling.ts`、`ProgressiveSurface.tsx`、`page-background.ts`、`interaction-layers.ts`）**：
   - 新增 `pageHasTileLatticeEffects(doc, pageId)` 判定：递归核查当前页可见节点、组件主源、覆盖效果与 `designSystem.styles`，使不含滤波效果的组件实例/纯色样式未管理分析页能够安全启用单次整视口提交（`wholeViewportCommit`），而含真实滤镜/阴影或缺失主源/样式的页面继续保守保留 512px 瓦片晶格。
   - 在 `pixelSourceContract` 中归一化 falsy `checkerboard`（`false` 与缺省一致），消除视图合同误判与无效缓存失效。
   - 解除 `buildSiblingIntervalLayers` 的 `page.children.length > 16` 陡降回退，将多画板场景（如 24+ 画板）前后静止同级合并为至多 2 个静止 GPU 合成层，并准入无裁剪/无填充 `pass-through` 编组作为父容器。

## 3. 全量本地 `.sketch` / `.fig` 语料库往返与本地 Sketch CLI 验证

| 语料类型 | 样本总数 | 实际测试 | 导入通过 | 导出通过 | 重开通过 | 本地 Sketch CLI（`sketchtool` / 离线沙箱 `fig2sketch`） | 未通过/边界项说明 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 本地唯一 `.sketch`（v97–v188） | 44 | 36（≤60 MB） | **35 / 36** | **33 / 35** | **33 / 33** | **33 / 33（100%）** `sketchtool metadata` 通过 | `uswds-project.sketch` 为预期失败关闭（缺失外部库符号）；2 个 56.3 MB 文件导出触发 64 MB 默认 WASM 序列化预算上限；8 个 >60 MB 文件跳过 WASM 路径 |
| 本地唯一 `.fig` | 35 | 35 | **34 / 35** | **31 / 34** | **31 / 31** | **31 / 31（100%）** `fig2sketch` + `sketchtool metadata` 通过 | `broken_images.fig` 为预期负向夹具（缺图拒收）；`gold-preview.fig` / `uswds-design-kit-beta.fig` 为预期失败关闭（不支持 `$root.height` / `$root.bindings` 覆盖）；`Figma Draw Playground (Community).fig`（79.54 MB）整包导出触发 64 MB WASM 预算上限，抽取其全部 25 个真实 `dynamicStroke` + 2 个真实 `variableWidthPoints` 样本切片导出/重开/`fig2sketch`/`sketchtool` **100% 零损耗通过** |

重点修复样本验证结果：
- 历史遗留 `.sketch`：`free-sketch-bootstrap5-ui-kit.sketch`（12 页 / 4,757 节点）、`[Legacy] WFP UI Kit.sketch`（5 页 / 3,215 节点）、`WFP Logos.sketch`（2 页 / 5,964 节点）、`[Legacy] WFP Template.sketch`（35 页 / 4,424 节点）全部通过导入、导出、重开与 `sketchtool metadata`。
- Figma 2025/2026 `.fig`：`ios26 liquid glass attempt (Community).fig` 完整通过导入、原生渐进模糊导出、重开与 `fig2sketch`；包含 Progressive Background Blur + Dynamic Stroke（含 `seed: 4242`）+ Variable Width Profile + Component Slot 的综合 `.fig` 样本通过双端往返与 `fig2sketch`/`sketchtool` 验证。

## 4. 实机 GPU Electron（`--release`）性能基准、逐像素零失真与端到端验收

### 4.1 缩放像素加载成对 ABBA 基准与逐像素 SHA-256 一致性（24 画板含组件实例与共享颜色样式）

对照设计：候选文档 `fast`（启用 `pageHasTileLatticeEffects` 单次整视口提交 `wholeViewportCommit`）与基线对照 `tiled`（相同 24 画板 + 视口外 `(-50000, -50000)` 单个阴影节点强制走 512px 瓦片晶格，视口内绘制几何完全一致）。所有计时均包含 UI 缩放菜单交互至精确 WebGPU 帧就绪的完整墙钟时间：

| 缩放阶段 | `fast`（ABBA 均值，ms） | `tiled` 对照（ABBA 均值，ms） | 变化 | 精确内容位图 SHA-256（`1810×1804`） | 像素差异 |
| --- | --- | --- | --- | --- | --- |
| `50%` | `160.5`（179.7 / 141.3） | `186.1`（187.9 / 184.2） | `-13.8%` | `3ee773857bcf7ccb...` | **0 px（哈希完全一致）** |
| `100%`（首次） | `164.0`（141.3 / 186.7） | `153.9`（154.2 / 153.5） | 含菜单抖动 | `e3a87f92a9b6d911...` | **0 px（哈希完全一致）** |
| `200%` | `129.7`（135.0 / 124.4） | `147.9`（156.8 / 138.9） | `-12.3%` | `48cb52a32eb54b63...` | **0 px（哈希完全一致）** |
| `400%` | `116.0`（116.2 / 115.8） | `130.3`（129.5 / 131.0） | `-11.0%` | `a9da8cd22dda4bf5...` | **0 px（哈希完全一致）** |
| `100%`（回访） | `55.7`（52.1 / 59.2） | `62.7`（55.5 / 69.9） | `-11.2%` | `e3a87f92a9b6d911...` | **0 px（哈希完全一致）** |

### 4.2 26 根节点多画板与 `pass-through` 编组快速不规则拖拽（25 点折线）

| 目标图层 | GPU 合成层计划 | 实时姿态帧数 | 有效帧率 | 首帧响应（含 20ms 按住等待） | 释放精确落帧 | 撤销恢复落帧与像素哈希 |
| --- | --- | --- | --- | --- | --- | --- |
| `MoveRect`（26 根节点画板内子图层） | 5 层（此前 `>16` 回退 `null`） | **25 / 25** | **54.0 FPS** | `64.8 ms` | **`24.6 ms`** | `110.9 ms`（与拖前哈希 100% 一致） |
| `PassRect`（无裁剪 `pass-through` 编组内） | 2 层（此前回退 `null`） | **24 / 25** | **53.7 FPS** | `50.5 ms` | **`14.2 ms`** | `45.0 ms`（与拖前哈希 100% 一致） |

### 4.3 实机 Electron 快捷键 E2E 与真实修复夹具精确渲染

- **快捷键 E2E**：Figma 模式 `Shift+R` 标尺切换、`Mod+Alt+L/T/R/J` 文本左/中/右/两端对齐、Sketch 模式 `Ctrl+R` 标尺切换、`Mod+Shift+{/|/}` 文本对齐全部在实机 Electron 窗口验证 **PASS**。
- **真实夹具实机精确 WebGPU 首帧**：
  - `[Legacy] WFP Template.sketch`（35 页）：`9709.4 ms`（`1892×1880`，`2142dfc94f23ceae`，0 报错）
  - `free-sketch-bootstrap5-ui-kit.sketch`（12 页）：`13212.7 ms`（`1892×1880`，`ff4e9782d38829da`，0 报错）
  - `ios26 liquid glass attempt (Community).fig` 原文件 vs 导出重开文件：`2140.0 ms` vs `2109.3 ms`（`1810×1804`，**两者 WebGPU 内容位图 SHA-256 完全一致：`007af26cf8ac7651` === `007af26cf8ac7651`**）
  - `synthetic-figma-2026-parity.fig`：`781.0 ms`（`1810×1804`，`83fe85498dfe4f6f`，0 报错）
  - `figma-draw-real-slice.fig`（27 个真实 Figma Draw 节点）：`1283.3 ms`（`1810×1804`，`be15bcd04781d90e`，0 报错）
- **既有桌面实机回归套**：
  - `node scripts/run-desktop-review.mjs --tier=smoke`：**PASSED**（`siblings-figma`、`siblings-sketch`、`layout-shortcuts`）
  - 扩展实机用例：`layout-isolation`、`compact-chrome`、`metal-shader-exactness`、`native-frame-recovery`、`workspace-opening-figma`、`workspace-opening-sketch` 全部 **PASSED**；`check-sketch-resource-actions.mjs`（带本地 `SKETCHTOOL`，含 `sketchtool migrate` 与 PNG 逐字节一致校验）**PASSED**；`check-figma-navigation.mjs` **PASSED**。

## 5. 自动化契约与单元测试汇总

- `node scripts/check-repo-contracts.mjs`：通过（0 违规）
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：23 / 23 通过
- `bun run --cwd frontend/design-client typecheck`：0 错误
- `bun run --cwd frontend/design-client test:render-contracts`：全部通过
- `bun run --cwd frontend/design-client test:renderer-contracts`：55 / 55 通过
- `bun run --cwd frontend/design-mcp test`：191 / 191 通过
- `cargo test -p futureox-design-kernel --test sketch_override_admission --test fig_interop_contract` 与 `--lib fig::export`：全部通过（含新增历史 WFP/外部库边界测试与 Figma 2025/2026 往返及失败关闭测试）
- `frontend/design-client` 针对性 Vitest（`shortcut-profiles`、`editor-commands`、`figma-ui3-parity-1527`、`electron-dimension-shortcut-profiles`、`interaction-layers`、`page-translation-commit`、`navigation-zoom`、`progressive-damage`）：427 / 427 通过；`import-fig-fidelity` 新增 Figma 2026 端到端往返测试通过（注：`import-fig-fidelity.test.ts:1127` 固定旧哈希与 `import-fig-overrides.test.ts:305`、`preparation-package.test.mjs` 为 `origin/main` 既有问题，非本次变更引入）。

## 6. 验证边界声明

- 本次实机桌面验收仅覆盖 **macOS 26.3 arm64（Apple M2 Pro Metal WebGPU）未签名本地 `--release` 构建**。
- Windows（D3D11 / DirectComposition / 安装包）与 Linux（DEB / RPM / 桌面窗口）未在本次运行，状态为 **NOT_RUN**。
- 本地已安装 Sketch 为 `2025.1.3 (203472)`，因此强依赖 `sketchtool 2026.4.1 (238420)` 版本断言的脚本（如 `check-parity-formats.mjs`）不在本机环境运行范围内。
