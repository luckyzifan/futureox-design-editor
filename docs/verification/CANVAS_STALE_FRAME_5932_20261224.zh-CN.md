# Sketch CPU 高倍缩放拖动/旋转/撤销短暂陈旧画面（#5932，2026-12-24）

## 结论与范围

本记录只证明前端类型检查、仓库契约与基于 jsdom 的调度/DOM 回归；**未**在真实 Linux CPU Electron 窗口、真实 GPU 或真实像素上验收。测试替身只替代渲染设备边界与 2D 画布上下文，不声称软件渲染画面或帧时。

基线为 `origin/main` `59c464799`，分支 `fix/canvas-stale-frame-5932-1224`。

## 根因（与 #5923 的区分）

#5923 只处理“松手保持态的 `gestureFollow` 在后续 `edit` 提交时重新瞄准等待文档”。#5932 操作链（拖动→旋转→拖动→连续撤销）中，后续动作都是新手势或 `undo`（`undo`/`redo` 分支原本就立即释放覆盖层），不会出现保持态期间的新 `edit` 提交，因此 #5923 不覆盖本 issue。实际定位到的三处独立问题：

1. **统一高斯模糊被误判为不可预览**：`frontend/design-client/src/edit-preview.ts` 的 `supportsEditPreview` 白名单只列了 `blur`、`shadow`、`inner-shadow`、`background-blur`，漏了 `gaussian-blur`。`117.sketch` 的 `Image` 图层有可见 `gaussian-blur`，于是整页 CPU 实时 SVG 编辑预览被关闭，旋转后及撤销后只能等数秒后的精确 CPU 帧，选框已按 `#5761` 跟随实时文档而位图仍停在旧文档。
2. **叶子拖拽快照未计入描边外溢**：`frontend/design-client/src/gesture-follow.ts` 的 `cpuLeafTranslationPlan` 只用 `entries` 几何框加特效半径，未加描边宽度。`矢量 2` 是 10×10、2px 居中描边的开放 L 路径（渲染像素超出几何框约 1 单位），抬起快照与旧位置挖洞只覆盖几何框（外加 2 CSS px），旧位置残留外溢描边、新位置被裁切，画面呈“碎成几块蓝色块”。
3. **Sketch 移动提交保持期仍隐藏选框/手柄且沿用旧 chrome 文档**：`mountGestureFollow` 在 `drawSelection: false`（Sketch 移动）时隐藏真实选择框与手柄，并在 `holdForCommit`/`waitFor` 等待慢 CPU 精确帧期间保持隐藏，每帧 `reconceal` 还会重新隐藏；同时 `Canvas.tsx` 的 `staleCpuCommitFrame` 把 `holding` 覆盖层也当作活动交互排除，导致实时选框无法以当前文档几何显示。

## 改动

- `frontend/design-client/src/edit-preview.ts`：`supportsEditPreview` 接受均匀 `gaussian-blur`（`Renderer.tsx` 已有 `feGaussianBlur` 分支）；渐进/渐变模糊仍因 `gradientBlur` 被拒绝，`motion-blur` 等仍 fail-closed。
- `frontend/design-client/src/gesture-follow.ts`：
  - `cpuLeafTranslationPlan` 的 `pad` 计入可见描边宽度（含 `sideWeights` 最大值，按 `width * 2` 保守外扩，与旋转合成快照的 `rotationPaintPad` 口径一致）。
  - `mountGestureFollow` 在 `drawSelection` 为 false 的提交保持期恢复选择反馈可见性，并让 `reconceal` 在保持期跳过重新隐藏；绘框覆盖层保持原行为，避免与 #5923 测试的 Figma 保持态契约冲突。
- `frontend/design-client/src/Canvas.tsx`（等行数替换，7255 行不变）：`staleCpuCommitFrame` 仅在覆盖层仍处于活动定位（非 `holding`）时阻止实时 chrome；提交保持态允许有效实时选框，`holding` 覆盖层仍由 `gestureFollow.current` 防闪烁。
- `frontend/design-client/src/canvas-stale-frame-5932.test.tsx`：新增 3 项回归（高斯模糊预览门控与渐进模糊负向对照、描边叶子快照外扩、挂载 Canvas 的拖动/旋转/拖动/撤销链）。

## 验证（实际命令与结果）

| 检查 | 结果 |
| --- | --- |
| `bun run test --maxWorkers=1 src/canvas-stale-frame-5932.test.tsx ...`（8 文件）@ 修复前 | 7 个既有文件 42/42 通过；新增文件 3/3 失败（基线失败：gaussian-blur 被拒、描边框不扩、挂载链预览不激活） |
| 同一 8 文件集合 @ 修复后 | 8 文件 45/45 通过 |
| 单独 `bun run test --maxWorkers=1 src/canvas-stale-frame-5932.test.tsx` @ 修复后 | 3/3 通过 |
| 本地真实 `117.sketch` 临时诊断（下载到 `/tmp`，SHA-256 `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`，未提交） | `supportsEditPreview` 由 false 变 true；同一条拖动/旋转/拖动/三撤销链在旋转、松手保持与每次撤销后均激活 `canvas-edit-preview` 且选中框可见；该临时测试已删除 |
| `bun x tsc --noEmit`（`frontend/design-client`） | 通过（0 错误） |
| `node scripts/check-repo-contracts.mjs` | PASSED（0 violations） |
| `node scripts/check-ratchets.mjs` | PASSED（15 ratchets held or fell；`Canvas.tsx` 保持 7255 行） |

跳过/未运行：未运行全量 Vitest、桌面宿主套件、Rust/WASM 构建或测试；`117.sketch` 在仓库内是 Git LFS 指针，未改动夹具；新增回归使用最小内联合成夹具。

## 未验证与已知边界

- 未在真实 Linux CPU Electron 窗口验证真实像素、60Hz 帧间隔或 `117.sketch` 全页 SVG 预览的交互性能；jsdom 只验证 DOM/调度状态。
- 未在真实 WebGPU/Metal/软件参考输出、HDR 或导出路径验证；精确 CPU 帧仍是最终权威，SVG 预览仅临时显示且不参与导出/就绪判定。
- 真实 `117.sketch` 上启用 SVG 预览后的每帧开销与较大文档的帧时未在本机测量；现有 `large-document-edit-preview` 契约通过。
- #5923 的保持态行为未被本分支改动（其 Figma 测试期望保持期隐藏选择框的路径保持原样）。
