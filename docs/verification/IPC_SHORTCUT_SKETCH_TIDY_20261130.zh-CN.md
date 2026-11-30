# 终端位姿端口精确缓冲转移、Figma Design 代码快捷键与 Sketch Tidy 间距核验（2026-11-30）

本记录覆盖针对 `#893`、`#1337`、`#1206` 在当前分支上的代码改动与实际运行的 Node / Vitest 检查；未启动 Electron GUI 窗口或硬件 WebGPU 回归。

## 改动摘要

1. **终端位姿端口精确缓冲转移（`#893`）**
   - `frontend/design-desktop/src/preparation.mjs`（`poseReplyTransfers`、`poseReplyPlan`、`bindPosePreparationPort`）与 `frontend/design-client/src/kernel/native-preparation.ts`（`exactReply`）统一识别任意 `ArrayBufferView`（`ArrayBuffer.isView`），并显式排除 `SharedArrayBuffer`。
   - 当二进制视图独占底层 `ArrayBuffer`（`byteOffset === 0 && byteLength === buffer.byteLength`）时，把 `[view.buffer]` 放入终端端口 `postMessage(reply, transferList)` 转移列表，发送后发送端 `ArrayBuffer.byteLength === 0`（零拷贝分离），接收端保留完整 FGSC 字节及 `unpackedPoseBytes`、`packedPoseSplit` 等元数据。
   - 池化子视图（`byteOffset !== 0` 或 `byteLength < buffer.byteLength`）不转移底层共享池 `ArrayBuffer`，发送端池缓冲长度与邻近字节保持不变，接收端仅收到可见字节。
   - 非二进制回复（绘制损伤字符串、错误回复、无效请求提示）与 `SharedArrayBuffer` 视图不附带转移列表。`bindPosePreparationPort` 同时兼容 Electron `MessagePortMain`（`{ data }`）与 Node `worker_threads.MessagePort` 直接消息载荷。

2. **Figma Design 模式 `B` 快捷键切换到代码块工具（`#1337`）**
   - Figma `design` 工具带将 `B` 绑定到 `set-tool-code-block`（`code-block`），保持 Figma `draw` 工具带的 `B` -> `set-tool-brush`（`brush`）；从 `draw` 切回 `design` 时若当前激活工具仅属于绘制工具带（如 `brush`），自动收回到 `select`。
   - `Canvas.tsx` 对画布内活动文本编辑会话（`ownsTextEntry`）补充 `set-tool-*` 保护，配合既有 `shortcutTargetOwnsKeyboard`（`input` / `textarea` / `contenteditable` / 菜单 / 对话框），输入态按 `B` 不会触发工具切换。
   - 工具栏提示（`代码块 (B)` / `Code block (B)` 与 `画笔 (B)` / `Brush (B)`）、排列与编辑菜单项快捷键徽标、`ShortcutReference` 与 `CommandSearch` 均随 Design / Draw 模式同步更新。

3. **Sketch Tidy 不等距行/列直接填写间距与负间距支持（`#1206`）**
   - Sketch 多选检查器对大致成行或成列的不等距图层在「整理」（Tidy）按钮旁直接展示对应轴的间距输入（占位显示 `混合`），输入数值后以单步可撤销历史按该间距排开。
   - 对照本机 `/Applications/Sketch.app`（Sketch `2025.1.3`，build `203472`）静态 `Base.lproj/MSSpacingInspectorItem.nib`（`MSInlineUpDownTextField` 无 `NSMinimum` 下限），移除 `MultiSelectionInspector.tsx` 的 `min={0}` 与 `CanvasSmartSelection.tsx` 的 `Math.max(0, ...)` 下限夹取，支持负间距重叠排布及画布手柄拖入负间距。
   - `smart-selection.ts` 在单行与单列同时重叠时优先按中心散度（`centerSpread`）判定主轴，保证高窄卡片横向负间距重叠后仍保持水平间距轴。

## 环境

- macOS（Darwin arm64），Node `v24.12.0`，Bun `1.3.x`，`rustc` 开发档标量 WASM（测试完成后已清理构建产物）。
- 基线：`origin/main`（`d8ad121a3`）。
- 本机静态参考：`/Applications/Sketch.app` `2025.1.3`（`203472`，仅读取静态 `Info.plist` 与 `MSSpacingInspectorItem.nib`，未启动 GUI）。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `cd frontend/design-client && bun run typecheck` | 通过（退出码 0） |
| 客户端 Node 入口契约 | `cd frontend/design-client && bun run test:node-entries` | 129 / 129 通过 |
| 桌面宿主语法检查 | `cd frontend/design-desktop && bun run build:host` | 通过（退出码 0） |
| 终端位姿端口转移单测 | `node --test frontend/design-desktop/test/pose-port-transfer.test.mjs frontend/design-desktop/test/preparation.test.mjs` | 14 / 14 通过 |
| 桌面全量 Node 单测 | `cd frontend/design-desktop && node --test test/*.test.mjs` | 全部通过（1 项按环境 SKIP） |
| 智能选区、快捷键与准备通道 Vitest | `cd frontend/design-client && ./node_modules/.bin/vitest run --maxWorkers=2 src/smart-selection.test.ts src/canvas-utility-fresh.test.tsx src/shortcut-profiles.test.ts src/figma-chrome-shortcuts.test.tsx src/kernel/native-preparation.test.ts src/kernel/preparation-channel.test.ts src/draw-brush-style-toolbar.test.tsx` | 7 个文件全部通过 |
| Sketch Tidy 挂载工作流 Vitest | `cd frontend/design-client && ./node_modules/.bin/vitest run --maxWorkers=2 src/app-operation-flows.test.tsx -t "Sketch Tidy"` | 6 / 6 通过（覆盖 `x=0,50,90`、`y=0,2,1` 不等距填值、单步撤销、等距重设与负间距 `-5` / `-4` / `-15`） |
| 相邻快捷键与多选本地化 Vitest | `cd frontend/design-client && ./node_modules/.bin/vitest run --maxWorkers=2 src/property-locale-batch3.test.tsx src/workspace-ui.test.tsx src/shortcut-dom.test.tsx` | 3 个文件全部通过 |

## 未运行

| 项 | 状态 | 原因 |
| --- | --- | --- |
| Electron 桌面真实窗口回放（`check-real-canvas-regression.mjs`）、硬件 WebGPU | NOT_RUN | 本轮按隔离验证约束仅执行 Node `--test` 与定向 Vitest，不启动 Electron GUI |
| macOS Sketch 窗口交互录屏 | NOT_RUN | 仅静态核对本机 `Sketch.app` `2025.1.3` NIB 资源，未驱动桌面窗口 |
