# Sketch 历史悬空覆盖准入、单子编组上移边界与 `sketchtool migrate` 归档竞态验证

- 日期：2026-12-03
- 平台与设备：macOS arm64、Electron `44.7.0`（Chromium `152.0.7977.130`，Metal WebGPU，DPR `1`）、原生对照 `sketchtool Version 2025.1.3 (203472)`
- 基线提交：`aade2ae8b3115d5d48da032654a7480e54f36f6c`（`origin/main`）
- 便携内核哈希：
  - `desktop-dev` WASM：`adab9256be3147cf08c8ef0179c753fd0c5828720175bb1fd1b364f9eb25e8b2`
  - `release` WASM（`build.mjs --fast`）：`4491f85cd9b409ee916ef90a64760f72e1f3dee3f21c9f88d1dd196f9b5fe725`
- 夹具标识与只读校验：
  - `testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch`（`42,065,426` 字节，SHA-256 `2b37806da88e99cfed9869f72f5b1e7ee2f6bbfb03ef5463b18c2fc3ca0a37de`，前后一致）

## 结论与边界

| 议题 | 根因与设计边界 | 实际验证结果 |
| --- | --- | --- |
| `#1628` 历史悬空覆盖准入与无损保留 | Bootstrap 5 UI Kit 共 12 页、856 个 `symbolInstance`，其中 157 个实例携带 279 条目标图层已从控件树删除的历史 `overrideValues`（如 `dropdown/secondary` 实例 `00EDE996-9837-4974-B8BE-A36FB496496E` 上的 `A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle`）。现对语法合法但路径缺失的历史覆盖予以准入，原样保存在原父实例的 `sketchStaleOverrides` 及 `.sketch` 导出 `overrideValues` 中，绝不按同名重绑到新增或既有图层；结构损坏、非法字段语法、非实例 `_symbolID` 目标及直接/间接嵌套控件替换环仍严格拒绝。同时修复同层 `_layerStyle` + `_image` 导出重名冲突，并将 `userInfo["com.futureox.design-kernel"]` 中的 `data:image/*` 外置至 `images/<sha1>`，避免 40 MB 位图在页面 JSON 内重复编码膨胀 | 12 页全量进入可编辑文档；中英文 UI 导入兼容提示默认展开并列出实例名、UUID 与 `overrideName`；导出 `.sketch`（约 40.3 MiB）经 `sketchtool diff`、`sketchtool migrate` 与重开核对，历史覆盖原样保留 |
| `#1652` 两层单子编组上移与撤销边界 | 原生 Sketch 2025.1.3 文件模型允许保留空 `group`，仅其 GUI `Arrange -> Move Up` 曾因级联清理空组误删两层父组产生空页。Futureox 在 Sketch 模式下补齐原生菜单 `Edit -> Select -> Select Children / Select Parent`（`编辑 -> 选择 -> 选择子级 / 选择父级`）及命令栏入口；`Page -> Group A (45,40) -> Group B (30,30) -> Target (55,32)` 执行两次“选择子级”自动展开 `A`、`B`，执行“排列 → 上移”后将 `Target` 提升至 `A` 下局部 `(85,62)`、世界坐标保持精确 `(130,102)`，保留容器且绝不产生空页，单步撤销恢复原 `A -> B -> Target` ID、层级与坐标 | Vitest 单元 + WASM `.sketch` 往返（含单子链与带兄弟节点对照组）及真实 Electron 窗口菜单操作、画布像素采样与撤销导出全部通过 |
| `#1657` `sketchtool migrate` 偶发漏写 `document.json` | 逆向核对 `SketchModel.framework`（`MSDocumentWriter` / `MSJSONZippedArchiver`）与 `BCFoundation.framework`（`BCZipWriter`）确认：`pushArchiveReferenceForObject:toSubpath:` 在 GCD 全局队列异步编码 `document.json` 时，子线程 `encodeReferenceObject:` 重入推入 `pages/*.json` 并并发消费 `popArchiveReference`，而主线程 `BCZipWriter close:` 仅等待已入队的 `archiveGroup`，未等待 `referencesPending`，偶发在 `document.json` 入队前关闭 CRC 合法的 ZIP 并以状态 `0` 退出。`check-sketch-native-export.mjs` 保持 Futureox 写出校验（`unzip -tqq`、`document.json`、页面引用、`sketchtool diff`）零重试即错即停，仅对已通过 `diff` 的同一份 `written` 文件识别该精确 oracle 签名、记录 `migrateOracleAnomalies` 并重试校验 | 单元模拟测试覆盖写出缺 `document.json` 即败、瞬态竞态记录与重试、持续缺失拒绝三类分支；实测 `75/75` 归档可读、`75/75` 首次迁移重开、`21/21` 画板 RGBA 逐像素一致 |

## 复跑命令

```sh
export CARGO_TARGET_DIR=/path/to/isolated-target CARGO_BUILD_JOBS=3

cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel \
  --test sketch_override_admission --test sketch_overrides \
  --test sketch_import_admission --test sketch_library_gain_measure

cargo test --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-desktop-backend --lib \
  source_working_copy_edits_a_valid_layer_while_preserving_a_dangling_symbol_override

node --test frontend/design-client/scripts/sketch-native-migrate.test.mjs \
  frontend/design-desktop/test/sketch-menubar-1264.test.mjs

bun run --cwd frontend/design-client typecheck
SKETCHTOOL=/Applications/Sketch.app/Contents/MacOS/sketchtool \
  bun run --cwd frontend/design-client vitest run --maxWorkers=2 \
  src/ImportNotice.test.tsx src/sketch-hierarchy-menu.test.ts \
  src/sketch-container-menu.test.ts src/sketch-container-layout-conversion.test.ts \
  src/command-search.test.tsx src/import-file-worker.test.ts \
  src/english-chrome-mounted-205.test.tsx src/sketch-library-locate.test.ts \
  src/SketchLibraryLocate.test.tsx

node frontend/design-desktop/scripts/build.mjs --fast
node frontend/design-client/scripts/check-sketch-native-export.mjs
node frontend/design-desktop/test/sketch-issues-ui-e2e.mjs
```
