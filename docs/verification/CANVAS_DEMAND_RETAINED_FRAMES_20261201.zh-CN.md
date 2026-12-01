# 可见范围准备与位姿帧复用验证

2026-12-01，macOS 26.3，Apple M2 Pro arm64。Rust 1.99.1、Bun 1.4.0、Node 26.0.0。前置提交为 `ae16825aa223dddcb7454ff05ca9366af671feff`，即 [PR #1547](https://github.com/luckyzifan/futureox-design-editor/pull/1547) 的验证提交。候选源码为 `984ff864ce4ad9c06292d379b6a349146c413c55`。原生示例和集成测试使用 `desktop-dev`，定向 Rust 单测使用 `test`，前端定向测试使用无 SIMD、无 wasm-opt 的 `dev` WASM。

## 改动与复杂度

| 路径 | 改动与范围 |
| --- | --- |
| 画布 Worker | 瓦片包围窗一次归并，`T` 块瓦片继续用 `O(T)` 时间，临时空间从 `O(T)` 降到 `O(1)`。大场景仅请求一个可见瓦片时可直接使用局部准备窗，密集源的共享批次沿用现有策略。 |
| 同相机位姿 | 对纯叶节点页维护已准备线段数和失效页根集合。全根枚举的 `O(R)` 准备步在有效证明下缩到 `O(K)` 个页根，其中 `K` 是失效根数。线段仍按整页准备窗计账。缺少证明或一次准备失败时重新走原守卫。 |
| 绘制片段 | 用片段内程序槽位记录每个路径的程序引用。捕获按首次引用查找已安装程序，重放为每个唯一程序重绑一次。稳定槽位按路径引用消耗，首用和绘制顺序保留。整帧仍组装完整输出包。 |
| 原生大源 | 为有保守世界边界的页根构建中位数 BVH。索引使用 `O(R)` 空间，构建按树层扫描与划分为 `O(R log R)`。视口查询访问相交分支与无已知边界的候选，再排序恢复绘制顺序。全相交场景仍可能访问全部根。索引所有权和构建暂存按现有世界边界预算计账。 |
| 解析型背景 | 精确组装帧对会读取视口边界的背景效果采用精确视口，回访使用既有 32 MiB、最多两个视口的缓存。世界瓦片仍按原依赖预算准入。取消后的精确绘制重试和资源预算检查已复测。 |

## 原生证据

`117.sketch` 用仓库实际夹具通过原生 Sketch 导入器载入，得到 752 节点、7 个背景模糊、0 个字体替换。解析型 RGBA 输出为 `1024×768`，每帧 3,145,728 字节。

| 测试 | 前置提交 | 候选 |
| --- | --- | --- |
| 4× 精确组装帧 | 世界瓦片预检报 `PNG backdrop dependency padding exceeds its 1024-pixel budget`。独立全量视口可正常出图。 | 完成，和独立全量视口逐字节相等。 |
| 1×、平移、同相机回访 | 原平移瓦片和全量视口相差一个绿色通道值。坐标 `(1021, 91)` 为 21 与 20。 | 三帧分别逐字节相等，最大通道误差均为 0。 |
| 超预算背景链 | 底层世界瓦片依赖预算为 1024 像素。 | 底层 `update_tiled_frame` 仍拒绝超限请求，驻留瓦片数为 0。 |

`benchmark_prepare_invalidation` 以 `CORE_DOCUMENT_MEMORY_BYTES=2147483648` 运行。3,000 和 10,000 节点夹具移动一个矩形后均只准备 1 个页根。每档的四个相机分别对比 `1100×1800` 共享准备窗、`514×514` 局部准备窗和新装载引擎。八组宽窄对照逐字节一致，最终位姿绘制包与 #1547 的记录一致。64 根局部位姿单测冷态准备 64 根，移动两个后准备 2 根。259 根大源单测在三个相机对照线性查询，输出顺序一致，窄视口执行的逐根边界查询少于页根总数的四分之一。

| 节点数 | 输入 SHA-256 | 绘制包 SHA-256 |
| --- | --- | --- |
| 3,000 | `c33f4b661b0b55cebc7c6a303eb19a373c892c0de18892952ed405248f0bef04` | `cf133677beb107a88536a36d21530f8eb5e7212dacbf90c6d5727247217c4c41` |
| 10,000 | `0aa3b9fae96346908c4e1e1133ebc8e5ab00a9876291aa1e00435ab9b0bf1622` | `ac2a503a37f4cc21852cb8ee81eca19e6bb94adb5942a102f1e60135878b77ee` |

四相机轮换的驻留恢复仍为 0 次。3,000 和 10,000 节点的位姿后编译 P50 分别观测到 22.67 ms 和 79.59 ms，四相机轮换的每次编译 P50 分别为 71.44 ms 和 115.22 ms。同机浏览器测试与本轮运行重叠，优化效果以工作量计数和精确字节为对照。缓存准入、布局截止传播和 GPU 绑定策略仍需独立跟踪样本才能评估。

| 输入或产物 | SHA-256 |
| --- | --- |
| `117.sketch` | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| `NotoSansSC.ttf` | `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da` |
| 前置 `pan_follow_117` | `9bea97720144a08d13a966db4608b8538b47c3156b5bf40b76bac6641e801894` |
| 候选 `pan_follow_117` | `af5aa9440ba5f72a1b658325a4249403103eb3e2001954d291ca1c925ac62dd7` |
| 候选准备基准二进制 | `59e37ac38f5adfb3d6e9d798fb6a9438c3299012430da37f8eaadb4260aafe3b` |
| 候选 `dev` WASM | `703d94dafa83ab40434e9319a9e031e871d5972c10161dfd510e1d1db5ab3859` |
| 候选 `desktop-dev` WASM | `ca506a912bff4b2d067f588bd5066a03fa019f24daa51986ea2ea358b88035f6` |

## 本地回归

- Rust 定向单测 91 项通过，涉及源投影、绘制包、分段预算、取消、缓存失效与重复相机。测试筛选中的 3 项手动用例保持忽略。
- Rust 瓦片与缩放集成 32 项通过，包括分数倍率、色彩管理输出、脏区与取消恢复。`futureox-design-gpu` 的本地 Cargo 检查通过。
- TypeScript 检查通过。14 个 Vitest 文件共 94 项通过，使用新构建的 WASM 验证准备 Worker 和绘制包。两组 Node 契约共 120 项通过，包含采样、效果资源寿命与错误后重试。
- 本机 Chrome 158.0.8127.37 的 WebGPU/WebGL2 `check-render-alignment.ts` 通过 89 条记录，包含 CPU 对拍、材质复用和真实网页画布棋盘格切换。Playwright 固定版下载多次断线，测试临时脚本显式引用本机 Chrome 和各自仓库的页面，保留原断言。
- 候选 `dev` WASM 的 Chrome 瓦片脚本触发 30 秒超时。前置和候选各自的 `desktop-dev` WASM 均通过原断言。候选在 WebGPU 下的 1× 和 2× 同尺寸瓦片分别为 2/2 和 6/6 像素精确，1× 整帧 196,608 像素精确。2× 跨尺寸整帧的诊断差异在前置和候选中相同。优化版同时复跑准备 Worker、绘制包和瓦片准备共 12 项，通过。
- 完整 Electron 连续交互、G5 固定规模矩阵、十份真实导入和批量图标导出均为 NOT_RUN。

## 复现

```sh
node scripts/run-test.mjs -- cargo build --locked --offline --profile desktop-dev \
  --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --example pan_follow_117 --example benchmark_prepare_invalidation
PAN_FOLLOW_117=1 PAN_FOLLOW_PHASE=viewport-parity node scripts/run-test.mjs -- \
  design-studio/target/desktop-dev/examples/pan_follow_117
CORE_DOCUMENT_MEMORY_BYTES=2147483648 node scripts/run-test.mjs -- \
  design-studio/target/desktop-dev/examples/benchmark_prepare_invalidation
node scripts/run-test.mjs -- cargo test --locked --offline --profile desktop-dev \
  --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --test tiled_renderer --test zoom_coverage_hold -- --test-threads=2
node scripts/run-test.mjs -- cargo check --locked --offline \
  --manifest-path design-studio/Cargo.toml -p futureox-design-gpu
node scripts/run-test.mjs -- cargo test --locked --offline \
  --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib -- --test-threads=2 \
  gpu::fragments::tests gpu::incremental_prepare_tests gpu::program_identity_tests \
  gpu::program_cache_invalidation_tests gpu::integrated_leaf_culling_tests gpu::pose_area_warm_tests \
  renderer::exact_viewport_tests renderer::cpu_frame_tests scene_demand::tests world_support::tests \
  source_compile::tests preparation::tests::native_cpu export::backdrop_budget_tests::world_tile_ \
  export::backdrop_budget_tests::genuinely_local export::backdrop_budget_tests::tile_padding
node scripts/run-test.mjs -- python3 design-studio/scripts/build-web.py --profile dev
cd frontend/design-client
node ../../scripts/run-test.mjs -- sh -c \
  'bun run typecheck && bun run test:render-contracts && bun run test:renderer-contracts'
node ../../scripts/run-test.mjs -- bun run test --maxWorkers=2 \
  src/kernel/tile-prepare-viewport.test.ts src/kernel/cpu-tile-frame.test.ts \
  src/kernel/render-worker-zoom-and-repair-1507.test.ts src/kernel/page-residency-cache.test.ts \
  src/kernel/page-residency-shared-budget.test.ts src/kernel/prepared-packet.test.ts \
  src/kernel/preparation-worker-wasm.test.ts src/kernel/gpu/scene-packet.test.ts \
  src/kernel/gpu/scene-packet-u16.test.ts src/kernel/gpu/scene-packet-wire-perf.test.ts \
  src/kernel/gpu/exact-filter-packet-layout.test.ts src/kernel/exact-tile-cache-witness.test.ts \
  src/kernel/interaction-pose-damage.test.ts src/kernel/owner-tile-worker-contract.test.ts
```

浏览器瓦片对照使用 `desktop-dev` 内核，可在准备好 Playwright 对应 Chromium 后运行 `bun run test:tile-frame`。WebGPU/WebGL2 材质与画布对照入口为 `bun run test:render-alignment`。
