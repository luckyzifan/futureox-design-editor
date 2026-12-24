# Figma 布局图层列表多选视口锚定回归验证（#5807，2026-12-24）

- **基础提交**：`origin/main`（`59c464799`）
- **分支**：`fix/canvas-blank-5822-1224`
- **平台**：macOS `darwin/arm64`（Apple M4），jsdom + Vitest 单测；**未**运行真实 Electron、Linux CPU 渲染或 GPU。

## 问题与根因

Linux 机器（构建 `59c464799`）上，Figma 布局在约 1766.7% 缩放下选中 `矢量 2`（画布左下方的蓝色 L），再在图层树 Ctrl+点击远处的 `矢量 3` 后，缩放数字不变，画布却平移到两个选中图层之间的空白区（巨大的「指标名称」文本），所有被选中的描边都离开画面；Sketch 布局同样多选则 L 留在原处。

根因在 `frontend/design-client/src/canvas-camera.ts` 的 `revealInView`：面板选区的显示策略是「平移不缩放」，当选区联合包围盒大于视口时，原实现把画面重新居中到联合包围盒的中点。对两个相距 238 世界单位、各 10×10 的小图层，中点正 是两层之间的空白，重新居中后两个选中端点都落在视口外（按 issue 数据与 934×640 画布计算，`矢量 2` 落在屏幕 x≈-1635，`矢量 3` 落在 x≈2393）。Figma 布局的图层树选择会发布 `requestReveal`（`Layers.tsx` 的 `choose()`），Sketch 布局刻意不发布，因此差异只出现在 Figma 布局。

## 改动

- `frontend/design-client/src/canvas-camera.ts`：`revealInView` 的超视口分支改为逐轴判断——该轴上选区与当前视口相交（即用户已能看到选区的一部分）时相机在该轴保持不动；只有完全在视口外的超视口选区才重新居中。未改变：可见选区不动、可容纳选区的最小平移、缩放永不变、完全离屏超视口选区的居中、键盘框选路径（其超视口分支在调用处已先走 `fitBounds`）。
- `frontend/design-client/src/canvas-camera.test.ts`：把原「超视口选区居中」用例的夹具改为完全离屏的选区（原夹具的包围盒包含整个视口，按新契约应保持不动）；新增 `revealInView keeps a partly visible oversized selection anchored instead of re-centring (#5807)`，用 issue 的真实数字（1766.7%、934×640、238×10 联合包围盒）断言可见端点保持可见、横轴锚定，并断言旧居中结果确实把两个端点都移出屏幕。
- `frontend/design-client/src/figma-layer-multiselect-reveal-5807.test.tsx`（新增）：jsdom 回放 issue 流程——Figma 布局、issue 相机、经真实 `Layers` 组件单击 `矢量 2` 后 Ctrl+点击 `矢量 3`，跟随 `Canvas.tsx` 的 reveal 决策，断言多选后缩放不变、`矢量 2` 始终在画面内。

## 测得的证据

- 未修改的 `origin/main` 上，两个新测试均失败（2 failed / 70 passed，7 个相关测试文件）；改动后同一集合 72/72 通过。
- 定向 Vitest（`--maxWorkers=2`）：`canvas-camera.test.ts`、`canvas-layer-feedback.test.ts`、`figma-specs-2661.test.tsx`、`sketch-2026-parity-2240-2245-2246.test.tsx`、`sketch-layer-list-camera.test.tsx`、`sketch-compat-canvas-4823-4826.test.tsx`、`figma-layer-multiselect-reveal-5807.test.tsx` — 7 文件 72 通过 0 失败。
- `bun x tsc --noEmit`（design-client）— 通过。
- `bun run test:render-contracts` 132 通过；`bun run test:renderer-contracts` 56 通过；`bun run test:node-entries` 273 通过。
- `node scripts/check-repo-contracts.mjs` — 0 违规；`node scripts/check-ratchets.mjs` — 15 项保持或下降；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` — 45 通过。

## 未验证范围

- 真实 Linux x86_64 CPU Electron 实窗中的截图对照（issue 的证据来自远程 Linux 机器，本机无法复现该环境）。
- 真实 Figma 应用在同样多选场景下的确切相机行为未逐一对照；本修复依据的是 issue 明确的期望（已可见的选中内容不得被移出画面），超视口选区在轴上相交时保持相机是该期望的最小实现。
- GPU / WASM 渲染像素未涉及（纯相机逻辑改动，不触碰任何渲染输出路径）。
