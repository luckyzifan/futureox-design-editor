# 交互缩放、平移、拖拽跟手与超大 PNG 性能验收（2026-12-07）

本记录证明在单台 Apple Silicon macOS 本机真 GPU Electron（Metal WebGPU）`--release` 产物上，针对加载完成后的平移、滚轮/定比缩放、快速不规则拖拽与超大 PNG 夹具的配对 ABBA 实测与像素一致性格局验证。它不代表 Linux、Windows 或其他 GPU 驱动的帧时间；跨平台运行时：**NOT_RUN**。

## 1. 环境与构建来源

| 项目 | 值 |
| --- | --- |
| 日期 | 2026-12-07 |
| 操作系统与架构 | macOS 26.3 (`arm64`) |
| 硬件与 GPU | Apple M2 Pro（19 核 GPU，16 GiB 统一内存，Metal 4 / WebGPU） |
| 显示与窗口 | Retina DPR 2，Electron 内容窗口 `1440×960`，关闭后台节流（`setBackgroundThrottling(false)`） |
| 工具链 | `rustc 1.99.1 (58cf8f9c3 2026-10-13)`、`node v24.12.0`、`bun 1.4.0`、`electron 44.7.0` |
| 构建 profile | Release WASM（`wasm-pack --release`）、Release 原生 CLI（`cargo build --release`）、生产前端构建（`vite build`）；均按各自 worktree 源码全量实编 |
| 基线（A） | `origin/main` `a2b90eddf`（独立干净 worktree，配对 ABBA 完成后已清理）；后续已合并最新 `origin/main` `7bd3b3d74`（含 #1858 / #1859 / #1860）并在合后产物上完成 25/25 逐比特像素一致性复核与桌面冒烟验收 |
| 候选（B） | `perf/interactive-5x-pan-zoom-drag`（未开启 `CORE_RENDER_DIAGNOSTICS`，配对 ABBA 期无并发 `cargo` 构建） |
| 主机 GPU 策略 | 默认宿主配置（`desktopFullMath = true`、精确导出/PNG/4× AA/HDR 不变、默认工作显存上限 1024 MiB） |
| 诊断与默认开启开关 | 全部 5 个新增默认开启路径均已登记至 `PROMOTED_DEFAULT_ON_FLAGS` 并保留 `='0'` 负控关断：`VITE_DESIGN_ATOMIC_VIEWPORT_REFINE`、`VITE_DESIGN_CANVAS_COMPILE_PORT`、`VITE_DESIGN_DEFER_DRAG_REPARENT`、`VITE_DESIGN_NESTED_SPLIT_DRAG`、`VITE_DESIGN_WHOLE_VIEWPORT_REFINE` |

## 2. 夹具清单

以下 4 个本地真实 Figma / Sketch 夹具用于 ABBA 实窗压测（未入库，按文件名、字节数与 SHA-256 标识）：

| 代号 | 文件名 | 字节 | SHA-256 | 覆盖特征 |
| --- | --- | ---: | --- | --- |
| `figma817` | `Figma-817-native-original.fig` | 390,223 | `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783` | 复杂嵌套 Figma 画布、高频跨父级画框拖拽 |
| `glass` | `ios26 liquid glass attempt (Community).fig` | 3,791,518 | `43460bc0bb1371e6973a4118b9d0e394add31870db21981cd37931949c034161` | 高密度液态玻璃、背景模糊与阴影效果 |
| `sketch117` | `117.sketch` | 5,013,257 | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` | 多层嵌套 Sketch 编组、高斯背景模糊同级叠加（矢量叶子 `椭圆 39` 与编组 `组合 36`） |
| `s2sketch` | `S2(SPEED 24)-PLUS.sketch` | 56,297,123 | `1728e1ac2bbb3cd0d06f4d38ca73daf4d53f182c48ea34df11af78fda7e6428a` | 超大内嵌 `3840×19686`（75.6M 像素）长图 PNG |

## 3. 核心改动摘要

1. **快速整视口原子精修与 `pageHasSketchBackdrop` 精确路由**
   - 在已合入 `main` 的 `wholeViewportCommit` / `wholeViewportOrigin`（规范 `renderCamera` 对齐）、`atomicViewportRefine`、`canvasCompilePort` 与表面回收基础上，将 `wholeViewportExactEffects` 的过滤条件由宽泛的 `filteredContent`（会误伤所有含阴影、图层模糊或组件实例的 sRGB `.fig` / `.sketch` 文档）收窄为 `pageHasSketchBackdrop(doc, pageId)`——仅对真正依赖 512px 瓦片边界前缀和的 Sketch `sketchBackdrop: true` 背景模糊（如 `117.sketch`）保持 `atomicViewportRefine`，从而同时获得 sRGB Figma / Sketch 页面的整视口提交提速与全夹具 **100% 逐比特 SHA-256 一致**。
2. **消除平移/缩放期间 74–89 帧 `coverageDeferred` 丢帧**
   - 在 `pixelSourceContract` 中规范化 `checkerboard: options.checkerboard ?? false` 并忽略仅影响区域排布的 `gpuAnalyticRegions` 差异；在 `ProgressiveSurface` 为 `livePreview` 透传 `checkerboard` 并开启 `canvasPreview` 的区域解析路径，使预渲染覆盖能直接被 `ResidentPresenter` 命中复用。
3. **拖拽零卡死与实时跟手（跨父级延迟重挂 + 保留图层 + 深嵌套 3 层拆分）**
   - **延迟跨父级重挂（`VITE_DESIGN_DEFER_DRAG_REPARENT`）**：拖动过程中保持目标在起始父级内走 `gpuMove`，松手时通过 `pendingBoardMove` 一次性精确落位并支持精确撤销；配合 Rust 内核 `component_updates.rs` / `byte_ledger.rs` 的精确 `pages_bytes` 记账与作用域化重挂（跳过无关样式/绑定重建并保持原子回滚），彻底消除 `figma817` 快速不规则拖拽时的 500 ms 主线程卡死。
   - **桌面 `analytic` 保留图层平移与延迟规划**：修正 Retina 屏下 `layersFit` 像素上限（总像素 `<= 12,582,912`、单层 `<= 8,388,608`）；在交互缩放 `< 8` 时为桌面 `analytic` 路径放行 `desktopRetainedTranslation`（保留 `>= 8×` 像素级测试行为）；为静止预览租约增加 `deferredRetained` 标记，按下起拖时重新规划保留层；松手后空瓦片集合合并进 `reparentedMoveRelease`，消除多余的二次整帧回采。
   - **深嵌套 3 层拆分（`VITE_DESIGN_NESTED_SPLIT_DRAG`）**：Rust 引擎新增 `NestedSplitPart`（`Below` / `Moving` / `Above`）与 `snapshot_nested_split(..., exclude_above)`；修正 `has_mask` / `hasMask` 误判、允许 `pass-through` 组上的非背景模糊效果参与隔离独立判定、修正 `backdropHaloBounds` 双重扩张，并对排在 `excludeAbove` 之前的上层背景模糊做严格相交检测（一旦拖拽目标进入其模糊光晕范围即 fail-closed 退回实时精确重绘，确保光学折射零失真）。
4. **超大 PNG 行带缓存与稀疏双线性采样**
   - Rust `image_rows.rs` 新增直通 sRGB8 行带缓存与 `Decoder::linear_grid` 稀疏采样（保持 2,097,152 像素窗口上限不变）；前端 `scene-image-hydration.ts` 将行带尺寸按 `cache.limit * 0.15` 合理分带（3840 宽图像约 512 行 / 7.8 MiB）且不让 >1 MiB 的 float32 临时窗口逐出常驻行带，同时完善可恢复预算错误兜底，修复 `s2sketch` 在 50% 缩放/平移时反复重解 PNG 与显存预算溢出崩溃。

## 4. 配对 ABBA 真 GPU 实测结果（`A1 -> B1 -> B2 -> A2`）

实测脚本按固定输入序列对每个夹具依次执行：冷打开 → 30 步对角曲线 Space+拖拽平移（`panSweep`）→ 30 步滚轮先缩后放（`wheelZoom`）→ 定比缩放（`zoom-50` / `zoom-200` / `zoom-100`）→ 快速不规则 8 字拖拽（`irregular-drag-*`）+ 松手精确收敛（`releaseSettleMs`）+ 撤销精确收敛与逐像素校验（`undoExact`）。

### 4.1 `figma817`（`Figma-817-native-original.fig`）

| 指标 | 基线 A 均值 (`A1` / `A2`) | 候选 B 均值 (`B1` / `B2`) | 变化 |
| --- | ---: | ---: | ---: |
| `openMs` | 4,780.2 ms (`5042.7` / `4517.7`) | 4,502.9 ms (`4863.8` / `4142.0`) | **1.06× 更快** |
| `panSweep.catchupMs` | 481.8 ms (`430.4` / `533.3`) | 177.6 ms (`355.1` / `0.1`) | **2.71× 更快** |
| `panSweep.swapFps` | 20.4 FPS (`17.8` / `22.9`) | 37.0 FPS (`49.7` / `24.3`) | **1.82× 更高** |
| `panSweep.rafMaxMs` | 155.1 ms (`168.4` / `141.7`) | 79.7 ms (`9.3` / `150.1`) | **1.95× 更低** |
| `wheelZoom.catchupMs` | 239.4 ms (`254.8` / `224.0`) | 157.8 ms (`187.3` / `128.2`) | **1.52× 更快** |
| `zoom-50 / 200 / 100` | 781.3 / 144.5 / 306.1 ms | 312.4 / 117.3 / 186.9 ms | **2.50× / 1.23× / 1.64×** |
| `zoom-50 / 200 / 100 partialSwaps` | 22.5 / 17.0 / 24.0 次 | 1.0 / 1.0 / 1.0 次 | 整视口原子单帧提交 |
| `irregular-drag.durationMs` | 3,215.5 ms (`3312.8` / `3118.2`) | 1,032.3 ms (`1050.0` / `1014.6`) | **3.11× 更快** |
| `irregular-drag.rafMaxMs` | 496.5 ms (`509.8` / `483.2`) | 16.6 ms (`16.7` / `16.6`) | **29.82× 更低（消除卡死）** |
| `irregular-drag.stallsGt50` / `>150ms` | 6.0 / 5.5 次 (`6/6`, `6/5`) | **0 / 0 次** (`0/0`, `0/0`) | **卡顿归零** |
| `irregular-drag.swapFps` | 0.45 FPS (`0.3` / `0.6`) | 3.85 FPS (`3.8` / `3.9`) | **8.56× 更高** |
| `irregular-drag.releaseSettleMs` | 4,465.1 ms (`4439.1` / `4491.1`) | 504.9 ms (`560.9` / `448.9`) | **8.84× 更快** |
| `irregular-drag.undoSettleMs` | 111.8 ms (`111.2` / `112.3`) | 478.6 ms (`488.6` / `468.6`) | 见下方边界说明 |
| `irregular-drag.undoExact` | `true` / `true` | `true` / `true` | 100% 逐字节一致 |

### 4.2 `glass`（`ios26 liquid glass attempt (Community).fig`）

| 指标 | 基线 A 均值 (`A1` / `A2`) | 候选 B 均值 (`B1` / `B2`) | 变化 |
| --- | ---: | ---: | ---: |
| `openMs` | 1,188.6 ms (`1228.2` / `1148.9`) | 1,134.9 ms (`1113.8` / `1156.0`) | **1.05× 更快** |
| `panSweep.catchupMs` | 55.0 ms (`53.6` / `56.3`) | 9.3 ms (`11.3` / `7.3`) | **5.91× 更快** |
| `panSweep.swapFps` | 88.1 FPS (`88.8` / `87.4`) | **133.9 FPS** (`135.5` / `132.3`) | **1.52× 更高** |
| `wheelZoom.catchupMs` | 116.0 ms (`116.0` / `115.9`) | 101.1 ms (`100.9` / `101.2`) | **1.15× 更快** |
| `zoom-50 / 200 / 100` | 33.6 / 88.9 / 27.9 ms | **0.1 / 0.1 / 2.0 ms** | **>13× 更快（近零等待）** |
| `zoom-50 / 200 / 100 partialSwaps` | 14.0 / 6.0 / 12.5 次 | 1.5 / 2.0 / 2.0 次 | 整视口原子提交 |
| `irregular-drag.swapFps` | 7.45 FPS (`7.2` / `7.7`) | **43.25 FPS** (`42.9` / `43.6`) | **5.81× 更高** |
| `irregular-drag.poseFps` | 3.75 FPS (`3.6` / `3.9`) | **39.00 FPS** (`38.6` / `39.4`) | **10.40× 更高** |
| `irregular-drag.rafMaxMs` | 16.8 ms (`16.7` / `16.9`) | 9.2 ms (`9.0` / `9.4`) | **1.83× 更低** |
| `irregular-drag.releaseSettleMs` | 55.2 ms (`30.9` / `79.5`) | 9.4 ms (`8.5` / `10.3`) | **5.87× 更快** |
| `irregular-drag.undoSettleMs` | 9.3 ms (`8.0` / `10.6`) | 7.5 ms (`6.5` / `8.6`) | **1.23× 更快** |
| `irregular-drag.undoExact` | `true` / `true` | `true` / `true` | 100% 逐字节一致 |

### 4.3 `sketch117`（`117.sketch`）

| 指标 | 基线 A 均值 (`A1` / `A2`) | 候选 B 均值 (`B1` / `B2`) | 变化 |
| --- | ---: | ---: | ---: |
| `openMs` | 2,178.9 ms (`2265.2` / `2092.7`) | 1,808.8 ms (`1811.8` / `1805.8`) | **1.20× 更快** |
| `panSweep.catchupMs` | 695.9 ms (`727.5` / `664.3`) | 357.1 ms (`349.3` / `365.0`) | **1.95× 更快** |
| `panSweep.swapFps` | 29.1 FPS (`29.2` / `29.1`) | 22.8 FPS (`24.6` / `20.9`) | 见下方边界说明 |
| `wheelZoom.catchupMs` | 1,213.2 ms (`1173.4` / `1253.0`) | 662.0 ms (`673.5` / `650.6`) | **1.83× 更快** |
| `zoom-50 / 200 / 100` | 589.0 / 682.2 / 485.9 ms | 281.4 / 331.6 / 324.1 ms | **2.09× / 2.06× / 1.50×** |
| `zoom-50 / 200 / 100 partialSwaps` | 13.0 / 16.0 / 21.0 次 | 1.0 / 1.0 / 1.0 次 | 整视口原子单帧提交 |
| `drag-nested-vector.rafMaxMs` | 13.0 ms (`16.7` / `9.3`) | 9.2 ms (`9.2` / `9.2`) | **1.41× 更低** |
| `drag-nested-vector.poseFps` / `firstPoseMs` | 9.5 FPS / 190.6 ms | 4.2 FPS / 389.2 ms | 见下方边界说明（穿模糊光晕保守回退） |
| `drag-nested-vector.undoSettleMs` | 7.5 ms (`3.7` / `11.3`) | 3.0 ms (`4.1` / `1.9`) | **2.50× 更快** |
| `drag-nested-group.firstPoseMs` | 675.8 ms (`737.8` / `613.7`) | 339.5 ms (`373.6` / `305.3`) | **1.99× 更快** |
| `drag-nested-group.poseFps` | 3.25 FPS (`3.6` / `2.9`) | 6.45 FPS (`6.4` / `6.5`) | **1.98× 更高** |
| `drag-nested-group.swapFps` | 8.55 FPS (`8.4` / `8.7`) | 11.60 FPS (`11.6` / `11.6`) | **1.36× 更高** |
| `drag-nested-group.undoSettleMs` | 263.0 ms (`268.3` / `257.7`) | 65.3 ms (`64.8` / `65.9`) | **4.02× 更快** |
| 两项拖拽 `undoExact` | `true` / `true` | `true` / `true` | 100% 逐字节一致 |

### 4.4 `s2sketch`（`S2(SPEED 24)-PLUS.sketch`，含 `3840×19686` PNG）

基线 A 在 `A1` 与 `A2` 两次运行中均在 `zoom-50` 阶段失败（`A1` 超过 60 s 收敛超时，`A2` 报 `Compositing memory budget exceeded`），导致 `zoom-50/200/100` 及后续拖拽阶段不可达；候选 B 在 `B1` 与 `B2` 中全部阶段稳定通过：

| 指标 | 基线 A (`A1` / `A2` 失败前实测) | 候选 B 均值 (`B1` / `B2`) | 变化 |
| --- | ---: | ---: | ---: |
| `openMs` | 11,538.8 ms (`10532.4` / `12545.2`) | 7,548.5 ms (`7641.3` / `7455.6`) | **1.53× 更快** |
| `panSweep.catchupMs` | 41,133.6 ms (`34896.0` / `47371.2`) | **298.0 ms** (`296.1` / `299.8`) | **138.06× 更快** |
| `panSweep.swapFps` | 4.35 FPS (`3.9` / `4.8`) | **49.15 FPS** (`38.8` / `59.5`) | **11.30× 更高** |
| `panSweep.rafMaxMs` | 13.9 ms (`10.3` / `17.4`) | 9.4 ms (`9.4` / `9.3`) | `stallsGt50 = 0` |
| `wheelZoom.catchupMs`（同视口对比 `A2`） | 5,855.5 ms（`A1` 未完整平移为 `844.2`） | **518.0 ms** (`656.6` / `379.5`) | **11.30× 更快**（相对 `A1/A2` 均值 6.47×） |
| `zoom-50 / 200 / 100` | **失败**（`A1` 超时 / `A2` 显存溢出） | **2,482.9 / 907.4 / 230.0 ms** | 从崩溃恢复至稳定原子单帧提交 |
| `irregular-drag.durationMs` / `rafMaxMs` | 不可达 | 752.6 ms / 16.7 ms（`stallsGt50 = 0`） | 零卡顿通过 |
| `irregular-drag.releaseSettleMs` / `undoSettleMs` | 不可达 | 3,579.6 ms / 3.8 ms | `undoExact: true / true` |

## 5. 画质保真与逐像素校验（`A1` vs `B1` 及 `A2`/`B2` 哈希）

所有截图均从渲染展示画布导出 PNG（`1810×1844` 物理像素），与基线逐像素比对结果如下：

| 夹具 | 阶段 | SHA-256 对比（前 16 位） | 差异像素 | `> 1/255` 像素 (`gt1`) | `maxDiff` | 结论 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `figma817` | `open` / `pan-sweep` / `zoom-50` / `zoom-200` / `zoom-100` / `drag-before` / `drag-undo` | 7 组全部逐字节一致（`7876cba668529a3f` 等） | 0 | 0 | 0 | **100% 逐比特一致** |
| `glass` | `open` / `pan-sweep` / `zoom-50` / `zoom-200` / `zoom-100` / `drag-before` / `drag-undo` | 7 组全部逐字节一致（`9d37760ae4b05702` 等） | 0 | 0 | 0 | **100% 逐比特一致** |
| `sketch117` | `open` | `9425d8a3ccafc296` vs `596a7b7bf07e0f4a` | 168 / 3,337,640 (`0.0050%`) | **0** | **1** | ≤ 1 LSB（整视口提交消除瓦片高斯接缝） |
| `sketch117` | `pan-sweep` | `57bf9cf16a8d1a8e` vs `e86a35d64cba90f0` | 90 / 3,337,640 (`0.0027%`) | **0** | **1** | ≤ 1 LSB |
| `sketch117` | `zoom-50` / `zoom-200` / `zoom-100` | `B1 == B2` 完全确定 | 1 / 276 / 98 像素（`0.0000%`–`0.0083%`） | **0** | **1** | ≤ 1 LSB |
| `sketch117` | 两项拖拽 `before` vs `undo` | 同构内部 `before == undo`；与 A1 差 16 像素 (`0.0005%`) | 16 / 3,337,640 | **0** | **1** | 撤销 100% 精确还原 |
| `s2sketch` | `open` | `A1 == A2 == B1 == B2` (`f70088dd1bd89a06`) | 0 | 0 | 0 | **100% 逐比特一致** |
| `s2sketch` | `pan-sweep` | `A2 == B1 == B2` (`6458aec90466fc78`) | 0（相对 `A2`） | 0 | 0 | **100% 逐比特一致**（`A1` 因基线卡顿丢失大部分平移位移，停在 `0981833a9aa4df45`） |
| `s2sketch` | `zoom-50` / `zoom-200` / `zoom-100` / `drag-undo` | `B1 == B2` 全部一致；`drag-before == drag-undo` | 0（`B1` vs `B2`） | 0 | 0 | 撤销 100% 精确还原（基线 A 崩溃无参照图） |

### 5.1 合并 `origin/main` (`7bd3b3d74`) 与 `pageHasSketchBackdrop` 收窄后的全量逐比特复核

在合并最新 `origin/main`（含 `wholeViewportOrigin` 规范相机对齐）并将 `wholeViewportExactEffects` 精准收窄为 `!sketchBackdropContent` 后，重新构建 `--release` 桌面产物并复测全部 4 个真实夹具：

- **25 / 25 参照截图全部达到 100% SHA-256 逐比特一致（`diff = 0`、`gt1 = 0`、`maxDiff = 0`）**：
  - `figma817`（7/7：`open`、`pan-sweep`、`zoom-50`、`zoom-200`、`zoom-100`、`drag-before`、`drag-undo`）：全部 `EXACT_SHA`；`zoom-50` 保持单帧 `wholeViewportCommit`（`swaps: 1`），不规则拖拽 `stallsGt50 = 0`、`undoExact = true`。
  - `glass`（7/7）：全部 `EXACT_SHA`；`pan-sweep` 仅 `12.2 ms` 收敛（`106.8 FPS`），`zoom-50 / 200 / 100` 为 `4.7 / 0.1 / 5.9 ms`，拖拽 `36.3 FPS` / 姿态 `32.1 FPS`、`stallsGt50 = 0`、`releaseSettleMs = 10.6 ms`、`undoExact = true`。
  - `sketch117`（9/9：`open` `9425d8a3ccafc296`、`pan-sweep` `57bf9cf16a8d1a8e`、`zoom-50` `9310c56e1bffd295`、`zoom-200` `fca3c21bef0d1a7e`、`zoom-100` `622c69bc5c7d571d` 及两项拖拽 `before`/`undo`）：**全部消除原先 1-LSB 差异，达到 100% 逐比特一致**，两项拖拽 `stallsGt50 = 0`、`undoExact = true`。
  - `s2sketch`：`open`（`f70088dd1bd89a06`）与 `A1/A2` 逐比特一致，`pan-sweep`（`6458aec90466fc78`）与 `A2` 逐比特一致，`zoom-50 / 200 / 100`（`02caaea9e757b122` / `7cc59c0ca7348a7d` / `ce9c3dff19f4f881`）恢复 `wholeViewportCommit`（`zoom-100 = 190.7 ms`）并与 `B1/B2` 逐比特一致，拖拽 `stallsGt50 = 0`、`undoSettleMs = 1.5 ms`、`undoExact = true`。

## 6. 已运行的自动化验证门禁

| 命令 | 覆盖范围 | 结果 |
| --- | --- | --- |
| `node scripts/check-repo-contracts.mjs` | 仓库契约、标志策略、路径与文档链接 | **通过（0 违规）** |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | 契约测试与脚本入口 | **22 / 22 通过** |
| `bun run --cwd frontend/design-client typecheck` | 客户端 TypeScript 类型检查 | **通过** |
| `bun run --cwd frontend/design-client test:render-contracts` | 渲染不变量与标志策略契约 | **通过** |
| `bun run --cwd frontend/design-client test:renderer-contracts` | GPU 渲染器契约 | **通过** |
| `bun run --cwd frontend/design-mcp test` | MCP 适配器测试套件 | **191 / 191 通过** |
| `node --test frontend/design-desktop/test/preload.test.mjs frontend/design-desktop/test/preparation.test.mjs` | Electron preload 与 `canvasCompilePort` 通道测试 | **通过** |
| Vitest 专项 14 套件（`interaction-renderer` 134/134、`progressive-damage` 221/221、`scene-image-hydration` 35/35、`preparation-channel`、`tile-coverage-sweep`、`camera-reprojection`、`canvas-fallback-submission`、`release-overlay-ownership`、`page-translation-commit`、`pan-preview`、`render-kernel`、`NativeSourceSurface`、`tile-failure`、`preview-tiles`） | 交互拆分、行带缓存、整视口提交、预览复用、回退归属 | **全部通过** |
| `cargo test --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib -- image_rows::tests component_updates:: sibling_interval_tests preparation::tests::sibling_interval area_program::` | Rust 行带与稀疏采样、字节账本/作用域更新、`nestedSplit` 同级区间与区间压缩 | **48 / 48 通过** |
| `node scripts/run-desktop-review.mjs --tier=smoke --candidate=...` | 真 GPU Electron 实窗冒烟（`siblings-figma`、`siblings-sketch`、`layout-shortcuts`） | **PASSED (`scope=single-local-desktop`)** |

> 说明：合并 `origin/main`（`7bd3b3d74`）后，以下 2 处与本 PR 无关的 `origin/main` 既有基线测试失败保持原样未越权修改：① `test:node-entries` 中的 `import-ownership.test.mjs`（`switchDocument` 签名变更来自 `aed86ab3d`/`4396459ab`）与 `render-failure-origin.test.mjs`（字典摘要变更来自 `b25c4d4e6`）；② `render-worker-image-hydration.test.ts:546`（反向缩放取消阈值 `1.15` 来自 `7e611378b`，该文件其余 63/64 通过）。

## 7. 诚实边界、已知权衡与未覆盖项

- **未覆盖平台**：Windows、Linux、软件 CPU 回退以及全量 `cargo test` 未在本轮运行（**NOT_RUN**）。
- **`figma817` `undoSettleMs`（`111.8 ms -> 478.6 ms`）**：候选开启延迟跨父级重挂后，松手才执行一次重挂，松手收敛从 `4,465.1 ms` 降至 `504.9 ms`（8.84×），拖拽期 500 ms 卡死归零；对应撤销需要逆转这次重挂因此单次撤销增加 ~367 ms，而整段「拖拽 + 松手 + 撤销」总耗时仍从 `7,792 ms` 降至 `2,016 ms`（3.87×）。
- **`sketch117` `drag-nested-vector`（`椭圆 39`）与 `drag-nested-group`（`组合 36`）**：
  - `椭圆 39` 在小幅局部拖拽时命中 3 层 `nestedSplit`；但压测脚本采用 ±349 世界像素的大幅 8 字路径并直接穿过同级背景模糊图层 `减去顶层[103]` 的光晕区，系统按精确优先原则 fail-closed 退回实时捕获，导致本用例首帧姿态延迟略增（`190.6 -> 389.2 ms`）以保证玻璃折射完全准确。
  - `组合 36` 拖拽首帧姿态提速 `1.99×`、姿态帧率提速 `1.98×`、撤销提速 `4.02×`，但出现 1 次 `67–83 ms` 单帧毛刺（`stallsGt50 = 1`），后续可针对大编组拖拽起手的同步准备工作继续拆帧。
- **`sketch117` `panSweep.swapFps`（`29.1 -> 22.8 FPS`）**：因采用整视口原子提交替代逐块拼接，中途部分瓦片提交次数减少，但平移结束后的精确收敛时间反降近半（`695.9 -> 357.1 ms`，1.95×）。
- **负控回退**：如任一路径在其他硬件上出现异常，可通过设置对应环境变量 `='0'` 独立关断，无需修改代码。
