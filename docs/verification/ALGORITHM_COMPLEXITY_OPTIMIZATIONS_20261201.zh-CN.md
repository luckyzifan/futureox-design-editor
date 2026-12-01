# 绘制准备与文档算法复杂度优化

基线 `618e563ea54f0326002586709598ee14fdbf9bf4`，候选实现 `a7557f4d8524a20aaba03e7b3913971b7a1c6858`。本轮验证在 Apple M2 Pro、macOS 26.3 上进行，使用 Rust 1.99.1、Node 24.12.0 和 Bun 1.4.0。

## 工作量和空间

| 路径 | 优化 | 空间与正确性 |
| --- | --- | --- |
| 绘制准备 | 尺寸、局部命令、描边参数和容差相同的矩形共享轮廓。重复轮廓的构建次数随不同几何键数增长 | 条目上限 4,096，字节上限 16 MiB。四段矩形命令按位匹配。带零长度接缝的网络继续保留原路径所有权。[描边缓存](../../design-studio/crates/design-kernel/src/resident_strokes.rs) |
| 图层树和命中 | 搜索从复制祖先的 `O(nh)` 降到一次 `O(n)` 后序标记。场景生成时用共享祖先链，密集命中桶合并处理删除 | 场景只在读祖先时展开完整数组。由根索引组合场景时可读取已知根。命中沿用原绘制秩。[图层树](../../frontend/design-client/src/layer-tree.ts) · [命中索引](../../frontend/design-client/src/geometry.ts) |
| 区域依赖和矢量 | 直接读取绘制序号，消除每个背景单元的线性查找。编译入口只构建需要的闭包。矢量找面的转向从扫描邻接项改为半边位置直查 | 按绘制单元和半边各保留少量派生数据。排序、绕向和出图范围规则沿用现有实现。[源依赖](../../design-studio/crates/design-kernel/src/scene_demand.rs) · [矢量找面](../../design-studio/crates/design-kernel/src/scene.rs) |
| 编辑、布局和排版 | 局部校验直接打开变更节点。Fill 预取上限，Grid 一行用一个 `u64`，动画布局在排序前取深度。均衡断行的宽度探测共享字簇查找 | 全局校验继续验证结构、引用和深度。Grid 探测的行内跨度变为位运算。Fill 和断行保留原比较及运算顺序。[布局](../../design-studio/crates/design-kernel/src/layout.rs) · [字体排版](../../design-studio/crates/design-kernel/src/font.rs) |
| 组件、变量和选区导出 | 组件校验和定义默认值复用借用的模板键表，变量单链用循环，选区导出在当前请求内记忆蒙版子树的包含结果 | 作用域限于当前文档或请求。变量判环、模式、覆盖和导出分支仍按原输入判断。[组件](../../design-studio/crates/design-kernel/src/components.rs) · [导出](../../design-studio/crates/design-kernel/src/export.rs) |
| SQLite 和 MCP | SQLite 续页使用复合主键范围条件。MCP 上下文复用最近一个不可变页面的拓扑，重试请求规范化一次连接输出 | 无数据库迁移。MCP 拓扑索引仅保留 ID 和父 ID，快照身份采用弱引用。键排序和幂等指纹保持原格式。[历史分页](../../design-studio/crates/design-desktop-backend/src/workspace.rs) · [MCP 上下文](../../frontend/design-client/src/automation/context.ts) |

## 验证

SQLite 3.53.1 的 `EXPLAIN QUERY PLAN` 显示复合主键同时匹配 `document_id=? AND revision<?`。MCP 独立协议检查和 189 项 Node 测试通过。

原生内核定向 Cargo 套件 75 项通过，1 项完整拓扑语料用例按原标记忽略。补跑布局与 FIG 原型 29 项全部通过。实际 SQLite 工作区套件 16 项通过，包括 2,050 条修订分页、进程重开、锁等待取消、失败原子性和幂等重试。首轮内核套件中，重叠模糊精确导出用例在未优化 CPU 构建中运行超过 7 分钟后停止。定向复跑显式排除这一例。

```sh
CARGO_BUILD_JOBS=2 cargo test --locked --offline --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib -- --test-threads=2 resident_strokes::tests \
  scene_demand::tests layout::grid_tests layout::stack_tests design_system::mode_scope_tests \
  components:: render_index::tests geometry_snapshot::early_support_tests \
  balance_keeps_line_count balance_keeps_the_line_count selection_export rect_drag face \
  --skip overlapping_blur_support_exports_with_bounded_surfaces
CARGO_BUILD_JOBS=2 cargo test --locked --offline --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib -- --test-threads=2 layout::text_anchor_direction_tests \
  layout::space_between_tests layout::hug_clamp_tests layout::wrap_tests \
  layout::stack_invariant_tests layout::measured_truth_tests layout::grid_read_scope_tests fig_prototype::tests
CARGO_BUILD_JOBS=2 cargo test --locked --offline --manifest-path design-studio/Cargo.toml \
  -p futureox-design-desktop-backend --test workspace -- --test-threads=2
```

定向内核和工作区运行日志 SHA-256 分别为 `4a7825e0f204e2a0e6cf394179d2c1b860a80560391c1b01381d1b6d521e19df` 和 `59ae64164a4a94ca2d7cd219c4584ccd921f1104ffe4cb0db042eb68680bc68b`。

主线与候选的生产图层搜索对拍 72 组，覆盖 300、3,000、20,000 节点、深度 0、15、64、四种查询和两种排序。输出行、深度与搜索上下文标记逐项相等。开发版 WASM 的实际 `VectorEngine.compile_gpu_packet` 用 5,000 个同规格描边矩形构建 1 个轮廓，缓存命中 5,302 次，保留 1,764 字节。

首轮开发版 WASM 回归有 226 项通过。两个场景缓存用例缺少 `fonttools==4.61.1`，17.8 MiB 字体导入用例超过原有 20 秒上限。安装规定的隔离字体依赖后，Canvas 场景套件 28 项通过。随后重建 `desktop-dev` WASM，并用同一阈值、固定字体依赖和单 worker 完整复跑。TypeScript 检查与 13 个套件的 229 项测试全部通过。

优化版 WASM SHA-256 为 `69f276d7603cec2d705831f1aa84305f2ba69938558d3d8b6326469f2afefc15`。锁文件 SHA-256 为 `76a5e872ba721aba79d3c6c5f0fce411a16adbf5a22f02936db33c273cc0cf5f`。

```sh
CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=2 \
  python3 design-studio/scripts/build-web.py --profile desktop-dev
cd frontend/design-client
bun run typecheck
node ../../scripts/run-test.mjs -- sh -c '
  set -eu
  python3 -m venv "$FUTUREOX_TEST_RUN_DIR/font-python"
  export PYTHON="$FUTUREOX_TEST_RUN_DIR/font-python/bin/python"
  "$PYTHON" -m pip install -r ../../testing/font-fixtures-requirements.txt
  bun run test --maxWorkers=1 src/layer-tree.test.ts src/canvas-scene-snapshots.test.ts \
    src/automation/context.test.ts src/automation/core.test.ts src/automation/bulk.test.ts \
    src/automation/design-system.test.ts src/components.test.ts src/component-slots.test.ts \
    src/component-update-residency.test.ts src/figma-prototype-1509.test.ts \
    src/import-fig-layout.test.ts src/variable-modes.test.ts src/kernel/component-pose-kernel.test.ts
'
```

### 原生绘制准备对照

主线和候选都运行 `desktop-dev` 的 `benchmark_prepare_invalidation`。每档冷载入和首次编译各取 11 个样本，位姿和相机各取 31 个预热后样本。每个暖样本为 4 次执行的平均值。绘制包与各自新装载引擎逐字节一致，候选与主线的样例及最终绘制包 SHA-256 也一致。其他 Cargo 构建在两次运行期间活跃，wall 仅记录观测值。

| 场景 | 描边构建 主线 / 候选 | 描边驻留字节 主线 / 候选 | 位姿后编译 p50 主线 / 候选 | 循环切相机 p50 主线 / 候选 |
| --- | ---: | ---: | ---: | ---: |
| 3,000 个同尺寸描边矩形 | 3,000 / 1 | 7,860,000 / 1,892 | 44.84 / 30.52 ms | 81.71 / 63.44 ms |
| 10,000 个同尺寸描边矩形 | 1,415,610 / 1 | 10,731,520 / 1,892 | 77.75 / 83.75 ms | 146.48 / 239.71 ms |

两种规模的描边查询总次数相同。10,000 节点候选在首次扩展后命中 1,494,559 次。位姿后编译 p95 分别为主线的 110.82 / 159.67 ms 和候选的 98.72 / 112.35 ms。端到端交互延迟仍需要无构建争用、带 GUI 和硬件呈现的对照。基准源码固定了矩形规格、相机、位姿序列和包对照。[原生准备基准](../../design-studio/crates/design-kernel/examples/benchmark_prepare_invalidation.rs)

| 输入或输出 | SHA-256 |
| --- | --- |
| 3,000 节点输入 | `c33f4b661b0b55cebc7c6a303eb19a373c892c0de18892952ed405248f0bef04` |
| 10,000 节点输入 | `0aa3b9fae96346908c4e1e1133ebc8e5ab00a9876291aa1e00435ab9b0bf1622` |
| 3,000 节点共同绘制包 | `cf133677beb107a88536a36d21530f8eb5e7212dacbf90c6d5727247217c4c41` |
| 10,000 节点共同绘制包 | `ac2a503a37f4cc21852cb8ee81eca19e6bb94adb5942a102f1e60135878b77ee` |
| 主线原生基准 | `1ad0d48d8cb492cb8a576c4611e65442d606b4b818526d2bb74c4a96bba8418f` |
| 候选原生基准 | `4fba0262219765c4f1970a3800caabab23f108613985b40a58bb0ff69f68c898` |
| 候选基准输出 | `796b863e8d3674459ebae6ffd2f657f2658decdb61fd4eaccae9a74586fe8a9c` |

### 真实 Sketch CPU

以候选 `desktop-dev` 的 `pan_follow_117` 导入仓库的 `117.sketch`，得到 752 节点和 7 个背景模糊。分析型 1024×768 画布擷取三轮并行和一轮调用线程的瓦片，三轮并行平移在 591.4–938.0 ms 完成，同视角复用为 0.3–1.1 ms。四轮重访的累计光栅数保持 11。基础网格逐字节相等。真实平移与独立重载整帧相比，3,145,728 字节中仍有 1 字节相差 1。四轮 4× 均被 1024 像素背景支撑预算拒绝。中断探针返回 `PREVIEW_CANCELLED`，随后新平移能够产出帧。

| 输入或输出 | SHA-256 |
| --- | --- |
| 117.sketch | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| Noto Sans SC | `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da` |
| 候选真实文件 CPU 可执行文件 | `9bea97720144a08d13a966db4608b8538b47c3156b5bf40b76bac6641e801894` |
| 真实文件 CPU 日志 | `bae86b82fe02a615ed9f6bb2b12047b95bcce46210a53c6e126db50bbff5ca2d` |

```sh
CARGO_BUILD_JOBS=2 cargo build --locked --offline --profile desktop-dev \
  --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
  --example benchmark_prepare_invalidation --example pan_follow_117
node scripts/run-test.mjs -- design-studio/target/desktop-dev/examples/benchmark_prepare_invalidation
PAN_FOLLOW_117=1 PAN_FOLLOW_PHASE=all node scripts/run-test.mjs \
  -- design-studio/target/desktop-dev/examples/pan_follow_117
```

真实文件 CPU 4× 和同档逐字节结果保留其失败状态。G2 完整 GUI、G5 固定纯矢量／重效果六格、真实文件十份追加、硬件 GPU 和 600 次导出为 `NOT_RUN`。
