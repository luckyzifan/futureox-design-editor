# 静态图像与批量导出四项缺陷（#5942）

- **日期与平台**：2026-12-24，macOS arm64。
- **候选基线**：`origin/main` @ `59c464799` 的隔离 worktree `fix/static-export-5942-1224`；本轮修改同时包含 Rust 与 TypeScript。
- **WASM 构建**：磁盘可用约 28 GiB；在互斥 cargo 锁内执行 `bun run --cwd frontend/design-client build:kernel:reuse`（`--profile desktop-dev`，SIMD）成功；产物 `design_kernel_bg.wasm` 为 37,037,911 字节，SHA-256 `417da032366582f92132d2a7367b56832385053a305adc36448c6cb6ff113b6f`。

## 改动

1. **Display P3 JPEG 底色（Matte）**：`design-kernel/src/export.rs` 抽出与 P3 渲染共用的 `convert_srgb8_to_display_p3`；`export_formats.rs` 的 JPEG 转码在 PNG `cICP` 标记为 Display P3 时先把 sRGB 底色转换到 Display P3 再与前景 Alpha 合成；sRGB 路径保持原始底色字节不变。新增 Rust 单元测试用 16×16 合成 P3 PNG（不透明 `#ff0000` 与 50% `#ff0000`）验证两区域解码像素均为 `[234, 51, 35]` 且 sRGB 路径不变。
2. **导出预设管理器 AVIF 门控**：`ExportPresetsManager` 使用 `supportsAvifEncode()` 过滤 AVIF 选项；不支持的运行时对既有 AVIF 预设显示「当前环境不可用」，并拒绝保存含 AVIF 的预设；支持的运行时仍暴露 AVIF。
3. **全部资产批量导出**：
   - `AllAssetsExport` 的已完成运行有效性键新增 `jpegQuality / jpegMatteColor / webpLossless / webpQuality`，任一编码选项变化即失效并清除旧 ZIP 链接。
   - `product-export.mjs` 新增 `existingAssetDirectoryTargets`；桌面 `export-assets-directory` 处理在写入前检查同名文件，沿用 `save-export-folder` 的确认对话框（取消/替换，默认取消），拒绝时返回 cancelled 且不写盘；确认后仍走原有校验、备份与原子发布流程。
4. **矢量 PDF 色彩空间**：`ExportPanel` 把 `pdf-vector` 纳入色彩空间下拉显示条件，并把显式 `sRGB` / `Display P3` 输出经 `exportPdfVector` 传入既有 `runPdfVector`（保留 P3 文档选择 sRGB 的 fail-closed 拒绝，并补充 P3 文档提示）；合成 P3 设置时补齐 `schemaVersion >= 3` 与非 `analytic` 覆盖档位以满足内核校验。

## 实际运行的验证

### Rust

- 候选：
  - `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib display_p3_jpeg_matte_converts_srgb_before_compositing_5942`：**1 passed / 0 failed**。
  - `build:kernel:reuse` 重建 WASM 成功（见上）。
- 说明：未在未改动的 `main` 上重跑该 Rust 用例（需额外完整重编译）；该用例断言的 P3 底色转换与 sRGB 不变路径由本次代码变更引入。

### 客户端 Vitest（`--maxWorkers=1`）

基线 `origin/main @ 59c464799`（9 个相关文件）：4 failed / 54 passed。既有失败：
- `production-guards-3181-3182.test.tsx`：`#3182 DocumentHistoryDialog` 恢复确认断言失败（1 项）。
- `ui-dialogs-settings-3174-3198.test.tsx`：`#3195 command-search.css` 断言（1 项）与 `#3182 DocumentHistoryDialog`（1 项）。
- `linux-preset-form-selects-3570-3571-3573-3574.test.tsx`：AVIF 出现在格式列表与当前期望不符（1 项，本 issue 第 2 项修复后通过）。

候选最终定向批（13 个文件，含上述基线文件与修改相关文件）：**11 files passed / 2 files failed，96 passed / 3 failed**；剩余 3 项与基线完全相同的既有 `#3182`/`#3195` 失败，无新增失败。通过文件包括：
- `export-presets-buttons-3331-3332.test.tsx`（含新增 #5942 AVIF 门控/标注/拒绝保存）
- `linux-preset-form-selects-3570-3571-3573-3574.test.tsx`
- `export-save-quality-slice-2157.test.tsx`（含新增 #5942 JPEG/WebP 选项缓存失效）
- `linux-export-image-selects-3562-3569-3572.test.tsx`（含新增 #5942 矢量 PDF 色彩空间选择与透传）
- `ghent-vector-export.test.ts`（含新增 #5942 矢量 PDF 显式 sRGB/P3 与 P3 文档拒绝）
- `AllAssetsExport.test.tsx`、`export-host-batch-presets-4439-4440-4442.test.tsx`、`issue-4441-export-slice-color.test.tsx`、`export-pdf-vector-selection.test.ts`、`linux-settings-misc-3385-3416.test.tsx`、`issues-5047-5051-5052-5064.test.tsx`。

`cd frontend/design-client && bun x tsc --noEmit`：**通过（0 错误）**。

### 桌面宿主与仓库检查

- `node --test --test-name-pattern "export-assets-directory writes nested relative" frontend/design-desktop/test/main.test.mjs`：**1 passed / 0 failed**（新增取消确认不覆盖、确认替换两段；使用临时目录与替身 Electron 对话框/消息框）。
- `node --test --test-name-pattern "save-export-file, save-export-folder" frontend/design-desktop/test/main.test.mjs`：**1 passed / 0 failed**。
- `node --test frontend/design-desktop/test/product-export.test.mjs`：**13 passed / 0 failed**。
- `node scripts/check-repo-contracts.mjs`：**0 violations**。
- `node scripts/check-ratchets.mjs`：**15 ratchets held or fell，行数预算满足**。
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`：**45 passed / 0 failed**。

## 未验证范围

- 未在真实 Electron 窗口、真实 macOS 系统保存对话框或真实编码器上采样验证 JPEG P3 字节；Rust 用例用 `image` crate 解码校验像素，未用 `sips`/`ffmpeg` 复查外部 ICC 解释。
- 未验证真实运行时的 AVIF 编码成功路径（测试中通过替换 `supportsAvifEncode()` 覆盖支持/不支持两种 UI 分支）；jsdom 本身没有原生 AVIF 编码器。
- 未验证 Linux/Windows 桌面宿主、真实文件夹覆盖确认对话框交互、批量导出实际写入磁盘后的系统文件监视行为；桌面测试为 Node 级临时目录与替身对话框。
- 未运行完整 `frontend/design-client` Vitest 套件、真实 GPU/Metal、`test:render-contracts`/`test:renderer-contracts`/`test:node-entries` 全套或设计桌面完整测试。
- 矢量 PDF Display P3 仍沿用既有 `runPdfVector` 的标签/管线语义（未把 sRGB 文档颜色值换算为 P3 数值）；本次只恢复选择器、透传显式输出并修复合成 P3 设置缺少覆盖率档位导致的失败，未改变既有 PDF 矢量颜色数值管线。
