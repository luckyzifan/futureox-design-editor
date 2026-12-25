# 渲染严格像素覆盖、纹理矢量路径复现与跨平台字体回退验证报告（2026-12-20）

- 关联议题：`Refs #2478 #1263 #2676 #2430`
- 基线提交：`origin/main` @ `037d98444`
- 测试环境：macOS arm64（Apple M2 Pro），Rust `desktop-dev` + `wasm32-unknown-unknown`（`kernelSha256: a8a041afe638a44e4d0ad7905837c7c9b34ee872e4ea272449f54562e777c7ed`），未放宽任何精确导出/PNG 误差阈值。

## 1. 改动范围

### 1.1 Figma 严格 PNG 参考覆盖与轴对齐矢量矩形纹理复现（`Refs #2478`）
- **矢量矩形纹理复现修复**：
  - `design-studio/crates/design-kernel/src/texture_replay.rs`：新增严格几何校验 `is_axis_aligned_rect_vector`，当 `vector` 节点的 `Network` 为 `[0, width] × [0, height]` 的单闭合直边四边回路（顺时针或逆时针、无曲线控制点、无空 `filledFaces`）时，与 `rectangle` 共享同一 exact Figma 纹理复现计划；曲边、非矩形多边形、开路径与空面仍保持返回 `None` 负对照。
  - `design-studio/crates/design-kernel/src/fidelity.rs`：在软件校准分派（`figmaSoftware`）中与 `texture_replay::is_axis_aligned_rect_vector` 对齐，确保 `figma` 与 `figmaSoftware` 双档位均与官方 `PathQA-unclipped-vector-{cw,ccw}.png` 逐字节一致。
  - `design-studio/crates/design-kernel/tests/texture_replay.rs`：新增 `axis_aligned_rect_vector_cw_and_ccw_match_rectangle_texture_replay_and_official_pngs` 回归测试（含 4 项负对照与官方 3 张 PNG 双档位 0 字节比对）。
- **严格参考清单补齐（零放宽、全部经 0 像素误差验证）**：
  - `frontend/design-client/public/fidelity/materials-2026-10-08/cases.json` 与 `combined-2026-10-08/cases.json`：将 11 项过期的 `schemaVersion: 4` 近似占位项（`MaterialQA-light-*`、`MaterialQA-depth-*`、`MaterialQA-refraction-1`、`MaterialQA-dispersion-*`）升级为 `material-parameters-2026-10-08/cases.json` 中既有的 `schemaVersion: 5` 独立玻璃参数读回（`+22` 严格一致；完整保留 `glass-frost-only` 与 `MaterialQA-frost-*` 旧磨砂兼容用例不变）。
  - 为仓库已有完整来源元数据/单测定义的 8 个未编目参考包补充 `cases.json`：
    - `phase-controls-2026-10-08/cases.json`（3 项）
    - `resolve-controls-2026-10-08/cases.json`（1 项：`ResolveQA-rectangle-1x`）
    - `numeric-controls-2026-10-08/cases.json`（8 项）
    - `numeric-refined-2026-10-08/cases.json`（9 项，含 33 条带 `NumericQA-color-strip`）
    - `exact-controls-2026-10-08/cases.json`（7 项）
    - `gradient-quantization-2026-10-08/cases.json`（3 项）
    - `texture-path-controls-2026-10-09/cases.json`（3 项：`rectangle` / `vector-cw` / `vector-ccw`）
    - `texture-ramps-2026-10-08/cases.json`（2 项：`TextureRamp-x-0`、`TextureRamp-y-0`）
  - 严格遵守 `capture-extent-controls-2026-10-09/provenance.json` 中“不计入外部接受分”的 `countingPolicy`，未对该目录添加清单。

### 1.2 生产宿主字体回退跨平台统一与多字重/版本化家族匹配（`Refs #1263`）
- `frontend/design-client/src/kernel/host-font-resolver.ts`：
  - 将 `indexDesktopFonts` 的系统回退从仅识别 macOS（`.SFNS-Regular`、`Helvetica`、`PingFangSC-Regular`）扩展为严格分级的跨平台 Latin/CJK 回退链：macOS 优先级保持 0/1 级完全不变；新增 Windows（`Segoe UI`/`Arial` + `Microsoft YaHei UI`/`Microsoft YaHei`/`Microsoft JhengHei UI`/`SimHei`）与 Linux（`Noto Sans`/`DejaVu Sans`/`Liberation Sans`/`Ubuntu` + `Noto Sans CJK SC`/`Source Han Sans SC`/`WenQuanYi Micro Hei`/`WenQuanYi Zen Hei`）常规直立体回退。
  - 将 `byFamily` 升级为完整字面列表，支持版本化/数字字重 PostScript 名称（如 `AlibabaPuHuiTi-2-65-Medium`）及多字重同家族匹配（如 `Barlow-Bold`），并严格保持斜体一致性（显式斜体请求如 `DINPro-Italic` 不会误绑到直立 `Regular`）。
- `design-studio/crates/design-kernel/src/font/host_font_catalog.rs`：
  - 在 `local_face_id` 中补充与客户端同构的版本化/数字字重别名解析 `versioned_source_font_alias_keys`（不剥离显式 `Italic`/`Bold` 后缀，保持 `ABeeZee-Italic` 负对照）。
  - 在非 macOS 平台的原生 `resolve_sketch_source_fonts` 中补充 `install_sketch_system_fallbacks_from_index`，使用与客户端一致的 Windows/Linux Latin+CJK 分级顺序注册 `sketch_system_fallbacks`，消除原生侧与 WASM 侧在 Windows/Linux 上的回退不一致。
- 回归测试：新增 `frontend/design-client/src/kernel/render-kernel-host-fonts-1263.test.ts` 跨平台分级与多字重/斜体负对照测试，以及 `design-studio/crates/design-kernel/src/font/tests/tests.rs` 中的 Rust 单元测试。

## 2. 实测验证结果

| 验证项 | 实测结果 |
| --- | --- |
| `bun run --cwd frontend/design-client test:figma-pixels --by-exporter` | `match`: **345 → 403（+58，0 字节误差）**；`browser.match`: **331 → 389（+58）**；`uncomparable`: **154 → 96（-58）**；`different`: **53 → 53**（`uniqueDifferentPairs: 28`，零回归）；`missing`: `7`；`invalid`: `0`；`render-error`: `0` |
| `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_image texture_replay` | `6 passed, 0 failed`（含官方 `PathQA-unclipped-{rectangle,vector-cw,vector-ccw}` 在 `figma` 与 `figmaSoftware` 双档位 0 字节一致） |
| `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_fig figma_glass_appearance` | `9 passed, 0 failed` |
| `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_fig figma_strict_parity_180` | `5 passed, 0 failed` |
| `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_fig figma_rounded_boolean_coverage` | `8 passed, 0 failed` |
| `cargo test --locked --profile desktop-dev -p futureox-design-kernel --test suite_fig figma_group_gradient_opacity` | `4 passed, 0 failed` |
| `cargo test --locked --profile desktop-dev -p futureox-design-kernel --lib font::` | `102 passed, 0 failed` |
| `cargo check --locked -p futureox-design-kernel --no-default-features` | 通过 |
| `bun run --cwd frontend/design-client typecheck` | 通过（0 错误） |
| `bun run --cwd frontend/design-client test --maxWorkers=2 src/kernel/render-kernel-host-fonts-1263.test.ts src/kernel/host-font-catalog-2656.test.tsx` | `13 passed, 0 failed`（含真实 macOS Sidecar `fonts.list`/`fonts.read` IPC 到 WASM `RenderKernel` 端到端测试） |
| `bun run --cwd frontend/design-client test:render-contracts` | `131 passed, 0 failed` |
| `node scripts/check-repo-contracts.mjs` | `0 violations` |
| `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` | `28 passed, 0 failed` |

## 3. 诚实验收边界（未关闭项说明）

本 PR 不宣称完全关闭 `#2478`、`#1263`、`#2676` 或 `#2430`：
1. **`#2478` 剩余差异**：53 条既有 `different`（28 对唯一差异，主要为 `blur` / `shadow` / `backdrop-blur` 核残差）与 7 条 `text-2026-10-09` 模板缺失仍保留待后续攻关；本 PR 严格遵循不放宽阈值、不伪造参考图的原则。
2. **`#1263` 商业字体缺失残差**：`117.sketch` 未内嵌的 7 款商业字体在未安装对应字库的宿主机上仍受限于原生替代字形度量；本机未安装 `Sketch.app` / `sketchtool`，未执行新的 `117.sketch` 整板 `sketchtool` 像素对拍；Windows/Linux 实机 Sidecar 端到端验证需在对应平台 Runner 完成。
3. **`#2676`（Sketch 2026.4.2 液态玻璃折射/色散）与 `#2430`（Sketch 74.1 v136 私有复杂旧稿像素差）**：
   - 当前验证主机未安装 `Sketch.app` / `sketchtool 2026.4.2`，且 `#2430` 对应的私有 v136 样本不在仓库内；
   - 相关核心文件（`optics.rs`、`spatial_material.rs`、`interop/sketch_export.rs`、`interop/sketch_styles.rs`、`font.rs`）当前分属在途 PR（`#4303`、`#4333`、`#4335`、`#4330`、`#4317`、`#4278`），为严格遵守零冲突原则且避免无实机参照的光学参数猜测，本 PR 未改动上述在途文件。
