# 2026-12-24 容量边界测试固定预算边界，不随宿主内存漂移（#5818 A 部分）

- 日期：2026-12-24；平台：macOS（Apple M4，物理 16 GB）；构建 profile：Rust `desktop-dev`。
- 分支：`test/capacity-budget-5818-1224`（基于 `origin/main` = `59c464799`）。Refs #5818（A 部分），B 部分另行处理。

## 问题与根因

内核内存预算 `memory_budget_bytes()`（`design-runtime/src/capacity.rs`）按可信宿主读取推导：优先 `CORE_DOCUMENT_MEMORY_BYTES` 启动覆盖，否则探测宿主可用内存（macOS Mach 统计、Linux meminfo+cgroup、Windows GMS）取一半并夹取到 `[8 B, 4 GiB]`，探测失败回退 512 MiB。产品上限（导出边长/像素、PDF 导入节点数、FIG 图片尺寸/编码字节等）都从该预算 `scaled(base, divisor, cap)` 推导。5 个容量边界单测硬编码了 512 MiB 地板档位的常量（如 `validate_size(16385)`、40_001 节点、8193px），宿主预算超过对应档位后这些「超限」值落在合法区间，断言失效——是测试夹具漂移，不是产品缺陷（上限缩放本身有 `capacity.rs` 单测和 `scaled` 显式天花板约束，失败关闭语义未被削弱）。

本机实测默认预算：`macOS available=6,842,892,288 → working=3,421,446,144`（约 3.19 GiB），`export_max_side=26_104`、`max_pixels=213,840,384`、`pdf_import_node_limit=104_414`——即 16385 / 8001×8000 / 40_001 全部落在合法区间，5 项测试在默认环境全部复现失败。

## 改动

改为断言当前进程固定预算的精确边界（上限处接受、上限 +1 处拒绝），不再依赖某一档位常量：

1. `design-kernel/src/export/tests.rs`（`png_records_srgb_...`）：`validate_size(max_side(), 1)` 接受、`max_side()+1` 拒绝；`validate_size(isqrt(max_pixels()), isqrt(max_pixels()))` 接受、各 +1 拒绝。
2. `design-kernel/tests/export_regions.rs`（`invalid_regions_fail_before_any_frame_allocation`）：`region_plan` 在 `width=max_side` 与 `width=max_side、height=max_pixels/max_side` 处接受；`+1` 后两者均拒绝。固定策略断言（scale/坐标/非有限值）保持不变。
3. `design-kernel/tests/pdf_import.rs`（`node_budget_is_enforced`）：预算上限 `pdf_import_node_limit()`；单页 PDF 每页框占 1 个 id，故 `limit-1` 个矩形（恰好占满 `limit` 个 id）导入成功且节点数恰为 `limit`，`limit` 个矩形拒绝并报 `pdf node budget exceeded`。
4. `design-kernel/src/fig_open_capacity.rs`（`synthetic_over_64_mib_...`）：该测试子进程固定 `CORE_DOCUMENT_MEMORY_BYTES=4 GiB`，此时 `fig_image_data_uri_limit()` 位于 64 MiB 天花板；改为「按前缀公式折算的最大可编码图片接受、编码超限 1 字节拒绝」。原 10 MiB「超限」断言是旧档位残留（4 GiB 下 64 MiB 天花板为 `capacity.rs` 显式常量并有独立单测），非产品缺陷。
5. `design-runtime/src/capacity.rs`（`product_limits_scale_with_pinned_memory_in_child_processes`）：子进程档位表补充 `export_max_side`（512 MiB → 16384；4 GiB → 32768），锁回原 `16385` 断言覆盖的地板档位映射。
6. `design-client/src/import-fig-image.ts`：导出既有模块常量 `MAX_FIG_IMAGE_DIM`（与既有 `MAX_FIG_IMAGE_URI_BYTES` 导出同例，行为不变）。
7. `design-client/src/import-fig-broken-images-3783.test.ts`：改为断言进程实际捕获的 `MAX_FIG_IMAGE_DIM` 边界（恰好上限的图片仍是 image fill、上限 +1px 降级占位填充并在警告中报出该上限）。原尝试用 `vi.hoisted`/顶层语句设 `CORE_DOCUMENT_MEMORY_BYTES=536870912` 固定 512 MiB 档位无效：`import-fig-image` 在 vitest setup 阶段（`test-setup` → `kernel/picking` → `model`）已被求值捕获宿主预算，测试内设环境变量为时已晚（已用探针验证），故采用边界断言方案。

## 证据（main 未改动版 vs 修改后）

默认环境（本机预算 ≈3.19 GiB）：

- main：`png_records_srgb...`、`invalid_regions_fail_before_any_frame_allocation`、`node_budget_is_enforced`、`synthetic_over_64_mib...`、`import-fig-broken-images-3783.test.ts`（5 个中第 5 个用例）全部失败（断言位置分别为 export/tests.rs:809、export_regions.rs:139、pdf_import.rs:621、fig_open_capacity.rs:321、3783.test.ts:114）。
- 修改后：同一默认环境 5 项全部通过。
- 漂移证明：`CORE_DOCUMENT_MEMORY_BYTES=536870912`（512 MiB 档）时 main 上 1/2/3/5 本来就通过、4 仍失败（子进程内部固定 4 GiB，陈旧 10 MiB 断言与宿主无关）；`=4294967296`（4 GiB 档）时 main 上 1/2/3 失败——同一测试随环境变量在两档间翻转，证实「随宿主内存漂移」机制。

修改后（每项跑 3 种预算设置：默认、512 MiB、4 GiB，全部通过）：

- `cargo test ... -p futureox-design-kernel --lib -- png_records_srgb... synthetic_over_64_mib...`：2/2 通过 × 3 设置。
- `cargo test ... -p futureox-design-kernel --test suite_export -- export_regions::invalid_regions_fail... pdf_import::node_budget_is_enforced`：2/2 通过 × 3 设置；整包 `suite_export` 78/78 通过（默认环境）。
- `-p futureox-design-kernel --lib -- export::tests::`：75/75 通过。
- `-p futureox-design-runtime --lib`：70/70 通过（连续 4 次）。
- `bun run test --maxWorkers=2 src/import-fig-broken-images-3783.test.ts`：5/5 通过 × 3 设置（外部 4 GiB 环境变量同样通过，证明不再漂移）。
- `bun x tsc --noEmit`：0 错误；`test:render-contracts`、`test:renderer-contracts`、`test:node-entries` 通过。
- `node scripts/check-repo-contracts.mjs` 0 violations；`node scripts/check-ratchets.mjs` 15 项 held；`node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` 通过。

## 既有失败 / 未验证范围

- `-p futureox-design-runtime --lib` 全量并行运行中 `worker_pool::tests::worker_pool_caller_unwind_cancels_active_helpers` 出现过 1 次失败（"caller unwind" panic），单独运行 2 次通过，恢复 main 后全量 3 次与修改后全量 4 次均通过——判定为与本次改动无关的偶发时序抖动，未计入本改动，也未修改该测试。
- 未验证：真实 Electron 实窗、Linux/Windows、GPU、真实 Figma 导出文档；fig_open_capacity 大档位测试依赖 `figma-materials-native-2026-10-08.fig` 夹具（仓库内既有）。
- 预算推导分支（Linux cgroup、Windows GMS）未在本机触发，仅有单测覆盖。
