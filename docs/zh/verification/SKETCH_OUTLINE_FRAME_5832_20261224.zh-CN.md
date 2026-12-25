# 2026-12-24 Sketch 转为轮廓不再产生画框并保留 maskChain/sketchFade（#5832）

- 平台：macOS arm64（darwin 24.5.0），工作区 `fix/sketch-outline-hotspot-5832-1224`，基线 `origin/main @ 59c464799`。
- 变更：`frontend/design-client/src/commands/outline-command.ts` 的 `buildGeometryOutlinePlan`：
  1. 包裹容器选择 `primitive ? 'frame' : 'group'` 时，Sketch 布局（`interfacePreference` 的 `uiMode === 'sketch'`）一律使用普通 `group`，不再把带填充+边框的普通矩形替换为 `kind: 'frame'` 画框；Figma 布局维持既有 frame 行为（`outline-compositing.test.ts` 在默认 Figma 模式断言 frame，故不动）。
  2. 多子层包裹分支与单子层直替换分支都补拷 `source.maskChain` 与 `source.sketchFade`（此前两分支都只拷 `mask`/`maskType`，导致「忽略底层蒙版」与「图层渐隐」在转为轮廓后丢失）。
- 证据：新增 `frontend/design-client/src/sketch-outline-frame-5832.test.ts` 4 例，走真实 Editor + WASM 几何内核（`geometry_json`）的 `sketchConvertToOutlines`（Sketch ⌥⌘O 实际入口）。改动前在同一工作区对未修改 tracked 文件运行：4/4 失败（frame、maskChain、sketchFade 丢失均被复现）；改动后 4/4 通过。
- 回归对比：文件名含 `outline`/`hotspot`/`flatten`/`prototype` 的 54 个既有测试文件（291 用例）在 main 基线失败 10 例（其中 4 例为上述新测试）；改后失败 5 例，全部为 main 既有失败（`outline-edit-entry.test.tsx` 2、`prototype-playback-shortcut.test.tsx` 2、`sketch-rotation-hotspot-modifier-3005.test.tsx` 1），失败集合未变大。`prototype-interactions-heading-3624` 基线 1 例失败、改后通过，判断为 flaky（Chromium 布局相关），未计入本修复。
- 其他验证：`bun x tsc --noEmit` 通过；`test:render-contracts` 132/132、`test:renderer-contracts` 56/56、`test:node-entries` 273/273 通过；`node scripts/check-repo-contracts.mjs` 通过；`node scripts/check-ratchets.mjs` 15 项 held，文件行数预算合规。
- 未验证：未在真实 Electron 窗口复测（issue 中的 Wave 23B 实窗现象未在本机重演）；本机未安装桌面版 Sketch 2026.4.2，无法与原生 `Layer > Convert to Outlines` 实窗对照，Sketch 语义依据 issue 正文的对照结论。
