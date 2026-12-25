# 着色器构建回归：重新生成 rational-filter.glsl 以同步 prechecked 首尾像素复用（#5827）

- **日期**：2026-12-24
- **分支**：`fix/shader-glsl-5827-1224`（基于最新 `origin/main` `59c464799`）
- **关联 Issue**：Closes #5827

## 1. 问题与根因

提交 `62348040f`（perf(webgpu)）修改了 `design-studio/crates/design-gpu-packet/shaders/rational-filter.wgsl` 的 `rfChannel`：先取首像素 `firstBits` 认证常量tap快速路径，并用 `var prechecked:bool` + `var lastBits:u32` 在大整数归约的 tap 循环里复用首（`tap==-reach`）/尾（`prechecked&&tap==reach`）像素的已认证比特，避免重复采样。但该提交没有重跑 `design-studio/scripts/generate-rational-glsl.py` 同步 WebGL2 的 `frontend/design-client/src/kernel/gpu/rational-filter.glsl`，两套模糊着色器重新失步。

未改动 main 上实测：`python3 design-studio/scripts/generate-rational-glsl.py --check` 退出码 1，输出 `Generated GLSL is stale: .../frontend/design-client/src/kernel/gpu/rational-filter.glsl`。

## 2. 改动

1. `frontend/design-client/src/kernel/gpu/rational-filter.glsl`：运行生成器重新生成。与 WGSL 逐行对照后确认生成器无需任何修改即可完整表达新结构：
   - `var prechecked:bool=false;` → `bool prechecked=false;`；`var lastBits:u32=0u;` → `uint lastBits=0u;`
   - 无初始化声明 `var sampleBits:u32;` → `uint sampleBits;`（由既有的 `(?:let|var) (\w+):([^=;]+)` 规则覆盖）
   - 三路复用分支逐语句保留：`if(tap==-reach){sampleBits=firstBits;}` / `else if(prechecked&&tap==reach){sampleBits=lastBits;}` / `else{sampleBits=floatBitsToUint(...)}`；`bitcast<u32>`→`floatBitsToUint`、`select`→`rfSelect`、`f32`→`float` 映射与既有规则一致。
   - 除 `rfChannel` 这一段外，生成的 GLSL 与 main 上已同步的部分逐字节相同（`git diff` 仅此一段）。
2. `design-studio/scripts/test_generate_rational_glsl.py`：新增 `test_rational_filter_prechecked_tap_reuse_is_transcribed`，把 WGSL 的 `prechecked`/`firstBits`/`lastBits` 结构锚点与生成 GLSL 的对应转写逐条锁定，防止再次漂移。

## 3. 测得的证据

| 检查 | main（未改动） | 改后 |
| --- | --- | --- |
| `python3 design-studio/scripts/generate-rational-glsl.py --check` | 退出码 1（stale） | 退出码 0 |
| `python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check` | —（未单独跑 main 基线） | 退出码 0 |
| `python3 design-studio/scripts/generate-certified-rational-glsl.py --check` | —（同上） | 退出码 0 |
| `python3 -m unittest design-studio/scripts/test_generate_rational_glsl.py` | `test_check_mode_regenerates_all_generated_shaders` 失败（1 失败 / 11 通过）；新增测试在 main 上不存在 | 12/12 全部通过 |
| `bun run test:render-contracts`（design-client） | 132 通过 / 0 失败 | 132 通过 / 0 失败（失败集合不变） |
| `bun run test:renderer-contracts`（design-client） | 56 通过 / 0 失败 | 56 通过 / 0 失败（失败集合不变） |
| `bun run test --maxWorkers=2 src/kernel/gpu/shader-module-isolation.test.ts` | —（未单独跑 main 基线） | 4 通过 / 0 失败 |
| `bun x tsc --noEmit`（design-client） | — | 0 错误 |

基线按规程用补丁往返取得（`git diff > patches/... && git checkout -- .`，跑完 `git apply`），未使用 `git stash`。

## 4. 没有验证什么

- **未在真实 GPU / WebGPU / WebGL2 实窗里验证像素**：本机未运行 `frontend/design-desktop/test/check-parity-shaders.mjs`（需要真实 Ghent/浏览器窗口与 GPU 驱动）与任何 Electron 实窗对比；「两后端对同一输入给出相同结果」的结论仅来自生成 GLSL 与 WGSL 的逐行文本对照 + 生成器翻译规则核验 + 仓库既有文本/合约测试。
- 未重建 WASM：`rational-filter.glsl` 只被 TS WebGL2 驱动经 `?raw` 导入（`exact-filter.ts`、`filter-probe.ts`），不进 Rust/WASM 内核；WGSL 与 Rust 均未改动。
- 未跑 Rust 侧 `design-gpu` 测试（改动不涉及 Rust/WGSL 文件）。
