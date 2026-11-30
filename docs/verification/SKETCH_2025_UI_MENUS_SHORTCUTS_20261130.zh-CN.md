# Sketch 2025.1.3 菜单栏、检查器交互、命令栏、页面切页与快捷键收口（2026-11-30）

对照 issue #1264。基线是 `origin/main` `d8ad121a3`。本机为 macOS（Apple Silicon）、Node v24.12.0、Bun、Rust / `wasm32-unknown-unknown` dev 内核绑定，并静态核对了 `/Applications/Sketch.app` 2025.1.3（`CFBundleVersion` `203472`）的只读资源（`Base.lproj/MainMenu.nib`、`zh-Hans.lproj/MainMenu.strings`、`zh-Hans.lproj/Localizable.strings`、`CommandBarWindowController.nib`、`MSFlowHeaderInspectorItem.strings`、`MSFlowAnimationInspectorItem.strings`、`MSFlowFixLayerInspectorItem.strings`）。本轮未驱动原生 Sketch 2025.1.3 窗口录制回放，也未打包 DMG 或跑硬件 WebGPU。

## 对照与改动

| 检查项 | Sketch 2025.1.3 静态资源参考 | Futureox 实现与修复 |
| --- | --- | --- |
| macOS 菜单栏分组与路由 | `Base.lproj/MainMenu.nib`：`File / Edit / Insert / Layer (Transform, Path, Combine) / Text / Prototype / Arrange / Plugins / View / Window / Help` | `frontend/design-desktop/src/main.mjs`、`native-locale.mjs`、`preload.cjs`、`keyboard-shortcuts.mjs`：Sketch 模式下补齐 `Insert`（图形、多边形、星形、箭头、铅笔等）、`Layer > Combine > Flatten`（矢量合并）与 `Layer > Flatten Selection to Bitmap`（位图栅格化）分离、`Text > Convert to Outlines`、`Arrange`（倒序、层叠布局、制作网格）、`View`（适应画布、缩放至所选内容、`⌃X` 切换像素网格）、`Edit > Select Matching`（`⇧⌘M`）；补齐 `preload.cjs` 对 `frame-selection`、`hide-selection`、`lock-selection`、`flatten-to-bitmap`、`toggle-pixel-grid` 等命令白名单放行；修复 `keyboard-shortcuts.mjs` 在 macOS Sketch 下抢占 `⇧⌘A` 的问题；保持 Figma 布局 `Object > Group / Ungroup` 原样 |
| 普通图层检查器 `INTERACTION` 区 | `MSFlowHeaderInspectorItem.strings`（`交互`、`新增交互至图层。`、`从图层上移除链接。`）、`MSFlowAnimationInspectorItem.strings`（从右/左/底部/顶部滑入、持续时间、缓动）、`MSFlowFixLayerInspectorItem.strings`（`滚动时保持固定`） | `Inspector.tsx` 在 Sketch 模式普通可选图层上挂载内联 `SketchInteractionPanel`：无交互时显示紧凑 `交互` 标题、`+` 新增交互按钮与 `滚动时保持固定`；点击 `+` 或已有交互/热区时展开完整的 `链接到`（无 / 上一画框 / 画框列表）、`打开方式`、`触发方式`、`动画类型`（无、智能动画、溶解、从右/左/底部/顶部滑入）、`时长（毫秒）`、`缓动`、`点击后保持滚动位置`、`滚动时保持固定` 与 `−` 移除交互，全部走 `Editor.change` 单步撤销并经 `.fd` 编解码无损往返 |
| Command Bar 浮动窗形态、导航与最近使用 | `CommandBarWindowController.nib`（`626×500` 无遮罩浮动条）、`Localizable.strings`（`命令栏`、`S` / `⌘K`） | `CommandSearch.tsx`、`command-search.css`、`command-search.ts`：按 `data-ui-mode="sketch"` 区分 `626×500` 无遮罩毛玻璃浮动窗与窄窗自适应边界；焦点落到命令条内部按钮时 `⌘F` 聚焦搜索框，焦点已在搜索框时 `⌘F` 切换分组筛选并归还焦点；支持 `⌘↑` 父级/全部分组切换（含可点击 `← 全部命令` 药丸）与 `⌥⌘↑` 回到全部命令顶部；保持 MRU 最近使用在空查询与同分前缀匹配时优先且不污染撤销历史 |
| `Fn↑` / `Fn↓` 页面切换 | `MainMenu.nib` `_TtC6Sketch20PreviousPageMenuItem` / `_TtC6Sketch16NextPageMenuItem` | `PageList.tsx` 拦截无修饰键、非输入态的 `PageUp` / `PageDown` 派发 `previous-page` / `next-page`；`shortcut-profiles.ts` 在全部 `sketch-like` 上下文绑定 `PageUp` / `PageDown` |
| 缺失命令与快捷键残差 | `Layer > Path`（`Join`、`Close Path`、`Reverse Order`、`Rotate Copies…`）、`Flatten Selection to Bitmap`、`Select Containing Symbol`、`⌘⏎`、`⌥⌘O`、`⇧⌘M`、`⌃X` | `tool-registry.ts` 统一登记 `SKETCH_ACTION_COMMANDS`；新增 `sketch-flatten-bitmap.ts` 实现基于真实 CPU/WASM 区域导出的单步可撤销 `flatten-to-bitmap`（生成 PNG 图像填充图层，保留 `.fd` 往返）以及 Sketch `outline-stroke` 对描边、基础几何与文字字形的贝塞尔轮廓化；扩展 `sketch-path-commands.ts` 使 `reverse-order` 同时支持单条矢量路径反转与多选同级图层顺序倒置；修正 `editor-commands.ts` 中 `edit-selection`（`⌘⏎`）在实例上跨页跳主控件、在主控件上进入子图层编辑而非强行进入 `frameCrop`、在图形上进入矢量编辑；在 `shortcut-profiles.ts` 补齐美式键盘 `Option+O`（`ø`）匹配、`⇧⌘M`、`⌃X` 与 `toggle-pixel-grid` 命令互通 |

## 实测结果

1. 桌面主进程、预加载白名单与原生快捷键测试：

```bash
cd frontend/design-desktop
bun run build:host
node --test test/sketch-menubar-1264.test.mjs test/main.test.mjs test/preload.test.mjs test/keyboard-shortcuts.test.mjs
```

- `bun run build:host`：退出码 `0`。
- `node --test`：`117/117` 通过（退出码 `0`，`3.63s`），覆盖 Sketch 2025.1.3 全部顶层菜单及子菜单叶节点与 `preload.cjs` 白名单一一对应、中英文切换、Figma `Object` 菜单隔离及 macOS `⇧⌘A` / `⇧⌘M` / `⌥⌘O` / `⌘⏎` / `⌃X` 透传。

2. 前端类型检查与 Node 入口契约测试：

```bash
cd frontend/design-client
bun run typecheck
bun run test:node-entries
```

- `tsc --noEmit`：0 错误，退出码 `0`。
- `test:node-entries`：`129/129` 通过（退出码 `0`，`0.56s`）。

3. Sketch UI / 检查器 / 命令栏 / 菜单 / 快捷键 / `.fd` 往返 Vitest 套件：

```bash
cd frontend/design-client
bunx vitest run --maxWorkers=2 \
  src/sketch-2025-ui-parity-1264.test.tsx \
  src/SketchInteractionPanel.test.tsx \
  src/command-search.test.tsx \
  src/shortcut-profiles.test.ts \
  src/canvas-context-menu.test.ts \
  src/sketch-rotate-copies.test.ts \
  src/sketch-prototype-actions.test.ts \
  src/tool-registry.test.ts \
  src/components.test.ts \
  src/chrome-acceptance.test.tsx \
  src/figma-chrome-shortcuts.test.tsx
```

- `11/11` 测试文件、`166/166` 用例全部通过（退出码 `0`，`11.48s`）。
- 其中新增 `src/sketch-2025-ui-parity-1264.test.tsx`（`6/6` 通过）在真实 React/jsdom、`Editor` 与 WASM `.fd` 编解码器及 CPU 区域光栅器上逐项覆盖了普通图层检查器 `INTERACTION`（`+`/`−`、滑入方向、时长 `Escape` 取消、撤销/重做、`.fd` 保存重开）、Command Bar 窄窗与布局切换焦点保持（`⌘F` / `⌘↑` / `⌥⌘↑` / MRU）、`PageList` `PageUp`/`PageDown` 切页、`Rotate Copies` 取消与提交、`Join` / `Close Path` / `Reverse Order`（路径与同级图层）、`Flatten Selection to Bitmap` 栅格化撤销与 `.fd` 重开、`Select Containing Symbol` 与跨页 `⌘⏎`、以及 `⌥⌘O`（含美式 `ø` 文字/图形转轮廓）/ `⇧⌘M` / `⌃X`。

## 未执行边界

- 原生 Sketch 2025.1.3 GUI 自动化点击录屏对比：`NOT_RUN`（仅读取 `/Applications/Sketch.app/Contents/Resources/` 静态资源核对）。
- 完整 Electron 桌面窗口 GUI 截图、硬件 WebGPU / Metal、安装包签名与公证：`NOT_RUN`。
