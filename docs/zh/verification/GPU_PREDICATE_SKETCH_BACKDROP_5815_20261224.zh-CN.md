# 2026-12-24 GPU 页面谓词缓存与 Sketch 背景模糊解析式区域修复（#5815）

- 平台：macOS `darwin/arm64`（Apple M4），仓库 worktree 分支 `fix/gpu-predicate-5815-1224`，基线 `origin/main` = `59c464799`。
- 工具链：`cargo --locked --profile desktop-dev -j 4`、`RUST_TEST_THREADS=2`；WASM 由 `bun run --cwd frontend/design-client build:kernel:reuse`（`build-web.py --profile desktop-dev --if-stale`）重建。
- 改动提交（本分支，两个独立根因分两个提交）：
  1. `fix(gpu)`：`design-studio/crates/design-kernel/src/gpu/analytic_regions.rs` 的 `Walk::node` 容器拒绝条件由 `doc.node_passes_backdrop(n)` 恢复为 `n.passes_backdrop()`（产品修复）。
  2. `test(kernel)`：`design-studio/crates/design-kernel/src/gpu/page_predicate_cache_tests.rs`「选中的效果」分支期望按 #4484 语义更新为 `true`（测试修复）。

## 逐项结论

### 第 1 项 `backdrop_samples_follow_ancestor_opacity_and_the_selected_effect`：测试期望过期，非产品回归

- 实测插桩确认：`opacity` 循环（1 → true、0 → false、0.125 → true）与「补丁 + 同文档重装」分支在 `main` 上全部通过，谓词与 `fidelity::has_backdrop` 一致；失败的迭代是 lens 同时挂「惰性 radius-0 + 有效 radius-2」两个可见 background-blur 且惰性槽可见的分支（期望 `false`、实际 `true`，且 `has_backdrop` 同为 `true`）。
- 引入提交：`c635fa29a`（2026-12-21，#4484/#4485）有意把 `selected_backdrop` 改为「第一个可见且活性（radius>0 / 色彩控制 / 玻璃激活）的槽」，修复 P0「radius:0 前置背景模糊吞掉后续有效玻璃」。该测试写于 `81ce89edd`（2026-12-03），编码旧语义；其第二条断言 `backdrop_samples == has_backdrop` 使旧期望在现语义下不可满足——不改产品就无法通过，而回退 `selected_backdrop` 会重新引入 #4484 渲染缺陷。
- 处理：仅更新该分支期望为 `true` 并注明 #4484 语义；其余断言（含 `opacity: 0` 祖先、补丁+重装、`has_backdrop` 一致性）原样保留，`visible=true` 迭代继续守住「惰性前置槽不得吞采样」。

### 第 2 项 `sketch_backdrop_keeps_the_sources_used_by_its_separate_gpu_filter`：产品回归，引入提交 `42fdaac1c`（#5149）

- 插桩定位：`analytic_regions::plan` 的游走在 `board`（普通 frame，子树含 Sketch backdrop）处因 `doc.node_passes_backdrop(board)` == true 整体拒绝 → `plan` 返回 `None` → 回退整页 extent（zoom=64 时 6801×6801 ≈ 46M 像素）→ `"GPU surface budget exceeded"`。
- 因果实证（同机 `git checkout` 到两个提交分别构建运行）：`42fdaac1c~1`（`49c99ae43`）该测试通过，`42fdaac1c` 失败。`42fdaac1c` 把游走容器拒绝从 pass-through 混合扩大到「子树含 Sketch backdrop 的普通容器」，使 Sketch 导入的默认 `blend:"normal"` 编组/画框内任何 Sketch 背景模糊在 zoom ≥ 32 的高倍缩放直接硬错误，与已关闭 #475/#5497「合法高倍必须渲染、真超预算才拒绝」的验收相悖。本项不是 #5818-A 那类「随宿主内存漂移的预算阈值」：失败由文档结构确定性触发，与宿主配置无关。
- 修复：`Walk::node` 只拒绝 pass-through 混合容器。游走的内容证明仅两类：不透明实心框内部（`solid_frame_interior` 已 -2px 内缩，遮蔽容器背后内容）与同容器先前兄弟 patch；其余均为几何断言。#5149 之后渲染端对这类容器按穿容器真实合成采样其子层 Sketch backdrop 的独立 GPU 滤镜，因此下降进容器仍精确；`solid_shadow`、`foreground_region_supported` 的 `node_passes_backdrop` 保守拒绝与 #5149 的 `passthrough` 编译字段、渲染端合成全部未动。测试断言未放宽（仍要求 6 轴滤镜计划）。

## 实测证据（命令与结果）

- 基线（未改动 `59c464799`）：
  - `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -j 4 -p futureox-design-kernel --lib -- gpu::page_predicate_cache_tests gpu::analytic_regions::tests` → 14 通过 / 2 失败（即本 issue 两项）。
  - 同命令 `-- gpu::` 全脸 → 127 通过 / 2 失败（失败集合恰为本 issue 两项，无其他既有失败）。
- 改后（同一命令）：
  - 定向两用例 → 2 通过 / 0 失败。
  - 两模块全集 → 16 通过 / 0 失败。
  - `gpu::` 全脸 → 129 通过 / 0 失败（失败集合较基线只减不增）。
  - `-p futureox-design-kernel --lib` 全量（无过滤）→ 1516 通过 / 8 失败 / 8 忽略；未改动 `main` 同命令基线为 1514 通过 / 10 失败 / 8 忽略，失败集合逐名对比后差异恰为本 issue 两项，其余 8 个失败全部在 `gpu::` 之外（components / export / fig / fig_open_capacity / font / optics / preparation / scene）且两边完全一致，为 `main` 既有失败，其中 `export::tests::png_records_srgb…` 与 `fig_open_capacity::synthetic_over_64_mib…` 即 issue #5818-A 记录的宿主容量类既有失败（归 #5818 的在途修复，本 PR 未触碰）。
- 仓库级检查：`node scripts/check-repo-contracts.mjs` 通过（0 violations）；`node scripts/check-ratchets.mjs` 通过（15 项 held or fell，文件行数预算合规）；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` → 45 通过 / 0 失败。
- WASM 与前端：磁盘余量 54 GB（≥ 15 GB），`bun run --cwd frontend/design-client build:kernel:reuse` 成功（2m36s，输出 `src/generated/design-kernel`）；`bun run test --maxWorkers=2 src/wave5g-5149.test.tsx` → 5 通过 / 0 失败（#5149 容器隔离/玻璃套件在重建后的 WASM 上保持通过，确认本修复未回退 #5149 行为）；`bun run test:render-contracts` → 132 通过 / 0 失败。

## 未验证范围

- 未在真实 GPU / Electron 实窗验证（AGENTS.md 原则 6：以上均为本机单测/契约结果，不外推为真实 GPU 验收；`117.sketch` 等真实文档的实窗高倍缩放行为需另行验收）。
- 未在 Windows / Linux 或其他 GPU 驱动运行态验证。
- 未运行 design-kernel 之外的 Rust crate 测试（改动只影响 design-kernel 的 GPU 编译路径，`analytic_regions::plan` 仅被 `gpu.rs:6033` 调用）。
