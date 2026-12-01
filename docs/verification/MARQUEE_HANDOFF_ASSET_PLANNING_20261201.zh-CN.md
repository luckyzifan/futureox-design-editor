# 框选、开发交付列表与批量导出规划

2026-12-01 在 Apple M2 Pro、16 GiB、macOS 26.3 arm64 上验证。主线为 `b10342ba264ae94b41f26e497da424766735b10c`，合并候选为 `f6ca72a04965da8c10635c94ff3be3909b67ee79`。本次提交两处产品改动，分别复用画布所属快照的父子索引，以及开发模式下当前文档的交付列表与页面归属。图层的高亮、编辑后刷新及跨页导航沿用现有行为。

## 采用的优化

基线与候选有独立的 Git 工作树、前端依赖及应用配置，使用同一 WASM、输入和测试驱动。按主线 → 候选 → 候选 → 主线串行运行，两次进程内中位数取均值。机器有其他本地负载，绝对耗时仅适用于本次测试。输入均为仓库内的 `01有料素材.fig`，SHA-256 为 `90eb4dc4d09b67cbcc7afa790bb373c28560f97e2111e8adfcfa269bc2afb82c`。

| 9,403 节点文档上的操作 | 主线 | 候选 | 行为核对 |
| --- | ---: | ---: | --- |
| 单次框选指针更新 | 3.514 ms | 0.016 ms | 40 次移动和释放阶段分别调用全量父表入口 40、2 次，候选均为 0。逐次选中顺序与独立根节点相交判断一致。 |
| 开发模式悬停图层，事件派发到 React DOM 提交 | 72.238 ms | 0.871 ms | 3 个用户页面的 24 个交付项，逐项核对名称、状态、所属页和顺序。 |
| 普通设计模式悬停，同一对照 | 0.692 ms | 0.675 ms | 每次均核对 DOM 和编辑器的当前悬停图层。 |

框选经过实际 FIG 导入、Editor.load、Canvas 的移动和释放事件处理。React 钩子、宿主及动画帧由测试驱动控制。预热 8 次后采样 32 次，P95 为 4.779 → 0.044 ms。后续 Electron 回放另外验证实际鼠标框选。图层面板在 Chrome 158.0.8127.37 的独立无头浏览器中运行，1280 × 820、DPR 1。每批 12 次悬停，预热 3 批，采样 9 批。两项计时都不含文件导入和最终画面呈现。

## 暂缓的导出优化

批量导出的实验在同一规划内复用编辑后页面的几何。以 `1048309d2` 为对照，775 节点的 WFP 图标库改名后，100 个预设的暖规划从 97.551 ms 降至 2.768 ms。首次方案拖慢已打开文档的缓存路径，移除二次遍历后重测了原件、117 和小文件。六组完整规划的字段和顺序均一致。

只加载 32 节点的 Emergency icons 文件，保留一个原始预设，用 8 个新进程按 BAAB、ABBA 两种顺序复核。每个进程预热 128 次，采样 33 批，每批 128 次。改名后每批折算到一次规划的 P50，中位数从 0.0385 ms 升到 0.0454 ms。各次结果有重叠，尚未建立小文件无回退的证据。最终提交保留原规划器及文件名处理实现。实验版本可检出 PR 历史中的 `f1aa45a11`。测量输入固定新导入文档的本地标识，以便完整任务摘要跨进程可比。

## 实际应用与回归

- Electron 44.7.0、1280 × 820、DPR 2。两版分别在独立配置中打开真实 WFP Sketch 文件，键盘改名、用鼠标从画板外拖框选中原画板，再通过导出面板把 ZIP 写到临时磁盘。仅自动代选保存路径，宿主校验、归档、编码和写盘均走产品路径。每份 ZIP 有 96 个 SVG 和 1 份清单。4 个同名预设按预期报告冲突。逐一计算交付字节的 SHA-256，并验证两个版本的文件名、顺序、状态和内容，汇总摘要均为 `ed9c85017721314ca4650516b6f495ded8e64e92761ac5ac6bec7d9ec2978ea3`。
- `117.sketch` 的主线与候选都取得 WebGPU 细节帧，完成 3200% 放大与缩回、反向缩放和平移、移动、正反旋转、改变尺寸、面板编辑、撤销重做、取消及 SQLite 保存重开。两版均为 20 个步骤、零页面异常，9 项提交几何逐值一致。WFP 与 117 原件都复核了文件摘要。19 张整画布截图中 17 张的 SHA-256 完全相同。移动后的截图有 2,269 个像素不同，调整尺寸中的截图有 241 个像素不同，两者均局限于 1,564 像素高画面的底部 147 像素。较早主线的同版本重复回放也出现了手势中截图差异。
- 两版 TypeScript 检查与生产 Vite 构建均通过。Vitest 29 套、262 项通过；客户端 Node 合约 263 项通过。主线上的新增工作量断言分别捕获 40 次框选父表请求和 2 次交付列表重算，候选均为 0。旧浅渲染测试没有展开抽出的 SVG 手柄，本次修正驱动后，缩放、取消和锁定用例通过。
- CPU/WASM 的 20 项 Figma 根参考符合已有分级，11 项完全一致、5 项有限舍入、2 项随机抖动、2 项保留已跟踪差异。完整 G2/G5 矩阵、十份 117、100 图标各三倍率编辑前后全量栅格导出、Windows/Linux 及发布安装包未运行。可按 Git 提交回滚，无存储迁移。

最终分支又合入主线 `a148f31d2` 的命令搜索和历史回归用例，合并提交为 `7ec9cb022`。实测的框选、图层列表及 Rust/WASM 源码与上表一致。在该合并提交重新完成类型检查、生产 bundle 构建和新增对照的 7 套 136 项测试，再次用 Electron 复核两个原件。图标 ZIP 的有序摘要和 117 的 9 项提交几何均与上表基线一致。

## 构建与复跑

Rust 1.99.1、wasm-bindgen 0.2.130、Node 26.0.0、Bun 1.4.0。实际加载的 desktop-dev WASM 使用此次取出的内核源码重建，SHA-256 为 `1b544c11853ec9b03909529a5b1950566d0d8333bec2e6fa5b8792b96820bda1`。从上述主线同步构建原生 desktop-dev 程序，核对 635 项源码与构建输入，并校验两版加载的二进制摘要。design-prepare 为 `a8bbba270a06f5618c3ea8f1843c213ad9b7c8df71dfddf2951c392b0fb9f3c0`，SQLite sidecar 为 `89633740ce58cea58f171f47d1693f84fa949c32494498b743191f38a70485bc`。WFP 原件摘要为 `1285e22d5f77b244d8f3185778086bd3ba21baac1910443afc6c7eaa8171ed93`，117 原件为 `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`。

从独立工作树安装锁定依赖。对照旧版时将同一套基准脚本及对应测试文件复制进对照树，保留其生产源码。框选工作量断言在主线上预期以非零退出，退出前会写出测量结果。`CHROMIUM_PATH` 可指定已安装的 Chrome。

```sh
mkdir -p test-results
python3 design-studio/scripts/build-web.py --profile desktop-dev
CANVAS_MARQUEE_FIG="$PWD/testing/fixtures/user-regression-20261109/01有料素材.fig" \
CANVAS_SELECTION_CPU_METRICS="$PWD/test-results/marquee.jsonl" \
  node scripts/run-test.mjs -- bun run --cwd frontend/design-client test --maxWorkers=1 src/canvas-selection-cpu.test.tsx -t 'marquee samples reuse'
node scripts/run-test.mjs -- node frontend/design-client/scripts/benchmark-layer-handoff.mjs
node scripts/run-test.mjs -- bun run --cwd frontend/design-client scripts/benchmark-all-assets-plan.ts
node scripts/run-test.mjs -- bun run --cwd frontend/design-client scripts/benchmark-all-assets-plan.ts --batch-controls --fixture='Emergency icons.sketch'
```

桌面常规构建入口为 `node frontend/design-desktop/scripts/build.mjs --fast`。本次对照的两个生产渲染器加载前述相同的 WASM 和原生程序。使用各自桌面构建复跑以下用例。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture="$PWD/testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP Icons.sketch" --open-only --wfp-export
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture="$PWD/testing/fixtures/user-regression-20261109/117.sketch" --layer=117
```

同一版本的客户端回归命令如下，从 `frontend/design-client` 运行。

```sh
node ../../scripts/run-test.mjs -- bun run test --maxWorkers=1 \
  src/all-assets-plan.test.ts src/all-assets-run.test.ts src/shared-export-pool-and-binfmt.test.tsx \
  src/sketch-group-export-bounds.test.ts src/export-metadata.test.ts src/dev-status.test.tsx \
  src/all-assets-layout.test.ts src/Layers.navigation.test.tsx src/layer-tree.test.ts \
  src/selection-hierarchy.test.ts src/canvas-selection-workflows.test.tsx src/figma-basic-ops.test.ts \
  src/figma-canvas-chrome-parity.test.ts src/figma-canvas-chrome-parity.test.tsx src/displayed-picking.test.ts \
  src/selection-queries.test.ts src/hover-picking.test.ts src/precise-picking.test.ts \
  src/selection-hierarchy-return.test.tsx src/canvas-selection-cpu.test.tsx src/electron-app-export-ownership-entry.test.tsx \
  src/selection-content-lockstep.test.tsx src/kernel/interaction-resize-locality.test.ts src/kernel/motion-affine-preview.test.ts \
  src/export-options.test.ts src/export-regions.test.ts src/export-native.test.ts \
  src/export-pdf-vector-selection.test.ts src/automation/export.test.ts
node ../../scripts/run-test.mjs -- sh -c 'bun run test:render-contracts && bun run test:renderer-contracts && bun run test:node-entries && node --test src/export-button-contrast.test.mjs src/layers-rename.test.mjs'
node ../../scripts/run-test.mjs -- bun run test:figma-root-references
```

定向 Vitest、Node 合约及 CPU 像素检查输出的 SHA-256 分别为 `381da7ac414c7315deda563bd57ee4e714bbe091d9007435264d6e1d35625d24`、`ee554eacc8628e7915b0f6d1e522e8ac7c3c8fb65a5e3011ef9cfd0da4ce5714`、`730c7899f459c2f327d6314b297f3c4c129734104d5b0bed71038c09feafbbb6`。
