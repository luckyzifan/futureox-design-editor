# 2026-12-24 Sketch 堆栈导出保留 Graphic 与 symbolMaster 的 groupBehavior（#5843）

- 日期／平台：2026-12-24，macOS（arm64），cargo `desktop-dev` profile，`CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=2`，全部 cargo 经 `/tmp/fox-issues/with-cargo-lock.sh` 互斥执行。
- 待测源码：worktree `fix/sketch-export-behavior-5843-1224`（基线 `origin/main @ 59c464799`）。
- 改动一（导出侧）：`design-studio/crates/design-kernel/src/interop/sketch_export.rs` 堆栈分支改为调用新增子模块 `interop/sketch_export/stack_behavior.rs` 的 `group_behavior(class, existing)`——已写好的 Graphic `groupBehavior=2` 不再被覆写；Frame 类（artboard/canvasFrame/symbolMaster）写 1；其余写 0（保留「键存在即标记现代堆栈」的原意图，见引入提交 99c4e409d 与条件扩大提交 f399033cc）。`sketch_export.rs` 7207 行（等于 ratchet 记录值，未超；`#[path]`+`mod` 2 行、调用点 6→4 行）。`convert.rs` 未改动。
- 改动二（重开侧）：模型有意规定 Graphic 是不带堆栈的静态容器（`scene.rs:3730` 校验、容器转换命令会先移除堆栈），因此保留 2 后重开含堆栈 Graphic 的归档会被 `document.validate()` 整体拒绝。`sketch_symbols.rs` 在导入校验前把 Graphic 上的非 None 布局落地为 None 并发显式警告 `graphic-stack-layout-omitted`——归档中的堆栈排布已固化在子图层 frame 上，与编辑器自身 Graphic 转换的处理一致；`sketch-import-warning-catalog.ts` 补该诊断的双语条目。

## 证据

- 新增回归测试 `tests/sketch_stack_roundtrip.rs::stacked_graphic_and_symbol_master_keep_their_group_behavior`：带堆栈的 Graphic（clip）、组件主源、普通组、普通画框导出后断言 `groupBehavior` 分别为 2/1/0/1；重开导入后 Graphic 仍 `graphic=true`、保留 `clip`、布局按模型落地为 None 且有显式警告，master 仍是组件主源且 reverseFlow 保留，普通组仍为组且 reverseFlow 保留。
- 基线（未改动 `origin/main` 代码，仅加测试）：`cargo test ... --test suite_sketch_2` → `223 passed; 2 failed; 2 ignored`。失败两项：新增测试（Graphic 的 `groupBehavior` 实得 0）与既有失败 `sketch_layout_parity_4615_4619::issue_4617_rotated_stack_children_unrotated_frame_and_90deg_relative_convergence`（main 既有，与本次改动无关）。
- `-p futureox-design-kernel --lib` 基线：`1514 passed; 10 failed; 8 ignored`（与既有 main 基线一致）。
- 修复后同目标与 `--lib`：失败集合与基线一致（见上方数字；新增测试转通过）。
- `node scripts/check-repo-contracts.mjs`、`node scripts/check-ratchets.mjs`、`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 通过。

## 未验证范围

- 本机未安装 Sketch.app／sketchtool：未与桌面版 Sketch 2026.4.2 实际打开导出的 `.sketch` 对照；Graphic/symbolMaster 的原生语义依据 issue 正文与仓库既有 Sketch 读写代码。
- 未运行整窗 Electron、GPU 或其他平台验收；WASM（`build:kernel:reuse`）与客户端 TS 定向测试在包含本提交的 #5844 分支上统一重建后验证（内核改动相同），本分支未单独重建。
