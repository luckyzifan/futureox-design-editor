# 导出面板动效预览 MP4/WebM 单文件保存校验 · 2026-12-24

- 关联议题：`Closes #5941`
- 基线：`origin/main @ 59c464799624a04f50a2907ec23a6a6cbfdb1644`（干净工作树）
- 分支：`fix/export-save-video-5941-1224`
- 环境：macOS arm64、Node `v26.8.2`、Bun `1.5.0`
- 范围：仅桌面宿主单文件/文件夹/拖出导出校验与原子写路径、前端保存过滤标签及定向回归测试；**未**修改 Rust/WASM、`product-export.mjs` 或 `AnimationPanel` 路径。

## 根因

`ExportPanel` 的「动效预览」保存按钮走 `saveSingleExport` → 桌面 IPC `save-export-file` → `frontend/design-desktop/src/export-save.mjs`。该模块的 `ALLOWED_EXPORT_EXTENSIONS` 没有 `mp4`/`webm`，因此 `sanitizeDefaultExportName` 在弹出保存对话框前就以 `EXPORT_SAVE_REJECTED`（`reason: 'extension'`）拒绝 100% 的 MP4/WebM 保存。`AnimationPanel` 走 `export-product-file` 的 `motion-mp4`/`motion-webm` 分支，故不受影响。

## 改动

1. `frontend/design-desktop/src/export-save.mjs`
   - 在 `ALLOWED_EXPORT_EXTENSIONS` 增加显式 `mp4`、`webm`（不增加通配符或 `mov`/`mkv`/`m4v` 等邻近格式）。
   - 新增 `VIDEO_EXPORT_MIME_TYPES`（`mp4: video/mp4`、`webm: video/webm`）与 `validateExportContent(extension, value)`：
     - `.mp4`：要求 ISO BMFF `ftyp` 位于偏移 4、长度 ≥ 16、box size 为合理的 4 字节对齐且不超过文件长度、major brand 属于既有视频品牌白名单（`isom`/`iso2`/`iso4`/`iso5`/`iso6`/`mp41`/`mp42`/`avc1`/`dash`/`MSNV`/`M4V `/`mmp4`）；拒绝 HEIC/QuickTime/M4A、错位 `ftyp`、截断头与跨容器改名内容。
     - `.webm`：要求 EBML `0x1A45DFA3`，且 64 字节头窗口内包含 WebM DocType `webm`；拒绝仅 EBML 头、截断头及改名 Matroska。
     - 其他既有格式保持原字节级校验，不新增魔数限制。
   - `validateFolderExportFiles`、`validateDragExportFiles` 在进入暂存前校验内容；`publishSingleExportFile` 与 `writeAtomicExportFile` 在快照上再次校验（扩展名随 plan 传递），沿用既有临时文件 + `O_EXCL`/`O_NOFOLLOW` + 写回读 + rename + 目录同步的原子写入与符号链接拒绝；内容不匹配时在创建临时文件前失败关闭并返回 `EXPORT_SAVE_REJECTED`（`reason: 'content'`）。
2. `frontend/design-desktop/src/register-exports.mjs`
   - `save-export-file` 在打开保存对话框前调用 `validateExportContent`，不匹配内容提前拒绝，不触碰磁盘。
3. `frontend/design-client/src/export-delivery.ts`
   - `FILTER_LABELS` 增加 `mp4`/`webm` 中英文过滤标签（`MP4 视频`/`MP4 Video`、`WebM 视频`/`WebM Video`）。
4. 测试
   - `frontend/design-desktop/test/export-save.test.mjs`：新增 #5941 回归用例，覆盖显式扩展名/MIME/过滤白名单、合法 MP4/WebM 单文件原子落盘、错误/截断/改名内容（含 PNG 冒充 MP4、HEIC/QuickTime/M4A brand、偏移错误 `ftyp`、MKV 冒充 WebM）拒绝且不产生目标或临时文件、既有目标不被覆盖、文件夹与拖出导出校验、既有 PNG/WebP/SVG 行为不变。
   - `frontend/design-desktop/test/export-save-video-5941.test.mjs`：通过 `registerExports` 真实处理 `save-export-file`，验证 MP4/WebM 写入、对话框过滤器、结果不暴露路径、错误内容在打开对话框前返回 `EXPORT_SAVE_REJECTED`。
   - `frontend/design-client/src/export-save-video-5941.test.ts`：验证保存过滤标签与 `saveSingleExport` 向宿主转发 MP4/WebM 字节和过滤器。

## 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `node --test frontend/design-desktop/test/export-save.test.mjs frontend/design-desktop/test/issue-5434-native-dialogs.test.mjs frontend/design-desktop/test/issue-5201-svg-export-filename.test.mjs frontend/design-desktop/test/large-export-limits-4650.test.mjs`（基线、改动前） | `23` 通过、`0` 失败、`0` 跳过 |
| `node --test frontend/design-desktop/test/export-save.test.mjs frontend/design-desktop/test/export-save-video-5941.test.mjs`（新增用例、未改源码） | `16` 项：`13` 通过、`3` 失败（3 个新增用例均因 main 缺少 `mp4`/`webm` 白名单失败） |
| `node --test frontend/design-desktop/test/export-save.test.mjs frontend/design-desktop/test/export-save-video-5941.test.mjs frontend/design-desktop/test/issue-5434-native-dialogs.test.mjs frontend/design-desktop/test/issue-5201-svg-export-filename.test.mjs frontend/design-desktop/test/large-export-limits-4650.test.mjs`（改动后） | `26` 通过、`0` 失败、`0` 跳过 |
| `bun run test --maxWorkers=2 src/export-save-video-5941.test.ts`（`frontend/design-client`） | `2` 通过、`0` 失败 |
| `bun x tsc --noEmit`（`frontend/design-client`） | 通过，退出码 0 |
| `node --test --test-name-pattern="save-export-file" frontend/design-desktop/test/main.test.mjs` | `1` 通过、`0` 失败 |
| `node scripts/check-repo-contracts.mjs` | `PASSED`，`0` violations |
| `node scripts/check-ratchets.mjs` | `PASSED`，`15` ratchets held or fell，文件行预算通过 |

## 未验证范围

- **未执行真实 Electron 窗口/保存对话框点击验收**：本记录只覆盖 Node 宿主处理器、原子写函数及前端 `saveSingleExport` 转发的自动化测试，不能替代真实 macOS/Windows/Linux 保存对话框与权限交互。
- **未执行真实 FFmpeg 编码 → 导出面板保存端到端验收**：本机 macOS arm64 无可用 `ffmpeg`（仓库内 `vendor/ffmpeg/linux-x64/ffmpeg` 是 Linux ELF，无法在 macOS 运行）；回归测试使用与 FFmpeg 输出结构一致的合成 `ftyp`/EBML 头，未在本次运行中重新生成真实 MP4/WebM 字节。`AnimationPanel` 既有路径未改动。
- **未验证 Windows/Linux 实机或 GPU 渲染**；本改动不涉及 GPU/渲染算法。
- 既有格式（PNG/JPEG/WebP/AVIF/SVG/PDF/TIFF/HEIC/FIG/Sketch/ZIP 等）按原行为保持字节级校验，仅运行了上述定向测试与仓库门禁，未运行全量桌面/客户端测试套件。
