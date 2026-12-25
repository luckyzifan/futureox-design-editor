# 第三轮多层优化：CPU 滤波/采样、WASM 编码、GPU 着色器与导入路径 · 2026-12-21

**结论**　在不改变精确整数语义、逐位舍入、非有限输入拒绝、归档准入诊断与既有协议下降级的前提下，基于 `origin/main` `711ebd8c2`（初版基于 `30bb3ae9d`；分支 `perf/round3-optimizations-1221`；本轮内容已由 #4813 合并，后续第 4 轮验证基于最新 `origin/main` `5dbc98960`）：

- **CPU 颜色/精确滤波**：`certified_filter.rs` 在现有通道扫描中记录首末非零位置，去掉 `blur_q64_prefix` 每行四通道的两次线性 support 扫描，并把 `width` 与每通道误差界移出逐像素循环；`blend.rs::sample_rgba8` 对内部 2×2 texel 使用一次连续 `interior_texels` 读取替代四次独立 `at` 查询。
- **WASM 像素编码**：`wasm.rs::encode_float_rgba8` 保留长度/有限性检查后，将标量逐像素 `Pixel::straight_rgba8` 改为已有 `native_accel::premul_f32_to_rgba8`（wasm32 simd128 与标量回退共享同一接口）。
- **GPU 着色器**：`vector.wgsl`、DX12 override 与生成 `vector.glsl` 将 `bytePreview` 的 `wy` 提出内层 x 循环；`texture-prefix.wgsl::prefixRational` 复用系数 1 加载；`sample-coverage.wgsl` 增加共享 header 的分类 helper，`area.wgsl`/`area.glsl`、`solid-batch.wgsl` 四平面与 `sample-only-area-shader.ts` 的多阶段采样只取一次 header。
- **GPU 主机**：`tile_cache.rs::global_key` 通过现有 `Sha256Writer` 流式序列化 `roots` 与 `color_management`，去掉每次全局键的 `Vec`/`String` JSON 临时分配；移除不再使用的 `digest` helper。
- **导入/导出**：`pdf.rs::keyword` 返回 `Cow<'a, str>`，只在实际构造 `Obj::Keyword` 时分配；`fig/schema.rs` 按 `ExportSchemaFeatures` 缓存最多 32 份 schema（含 deflate schema 字节），重复导出不再重建且重复编码字节一致；`import_any`/`import_fig_report` 复用一次归档读取结果（保留 Sketch 读取器/旧 sniff 的失败回退、归档限额诊断与 fig2sketch fallback）。
- **前端交互**：`NativeSourceSurface` 的 ACK 可见瓦片过滤复用已有 `Set` 并合并同一分支的重复 `plan()`；`interaction-renderer` 与 `page-translation` 用 `WeakMap<InteractionPlan, Set<string>>` 缓存成员集合，替代每次输入/补丁的 `Array.includes` 扫描。

Apple M4 / macOS 15.5 arm64，`rustc 1.99.1`，`desktop-dev` profile：`sample_rgba8` 2,000,000 次内部采样三轮对照旧标量查找为 65.86→19.51 ms（3.38×）、51.89→16.99 ms（3.05×）、52.15→35.45 ms（1.47×）；共享机器负载下绝对值为单次进程测量，仅用于确认快路径方向。实际 wasm32+simd128 构建的 `encode_float_rgba8` 与 Rust 标量参考 101,936 像素 / 407,744 字节逐字节一致，并拒绝 NaN。热路径着色器、CPU 单测、WASM 构建、前端单测与契约检查详见第 3 节；未做真实 Metal/Electron 窗口帧时或 Windows/Linux 实机计时。

## 1. 范围与约束

- 基线：初版基于 `30bb3ae9d`，提交前 `git fetch origin --prune` 并变基到最新 `origin/main` `711ebd8c2`；期间仅有 `docs/verification/README.md` 索引与本次改动重叠并已合并，其余改动文件与上游区间无重叠；未合并或改动其他开放 PR 的工作树。
- 保持精确性：`certified_filter` 仅在原有前缀区间计算外记录 support 边界并上提常量；`blend` 内部快路径使用与 `sample_rgba8_index` 相同的 `interior_texels` 顺序，返回与旧 `self.at` 路径逐位一致；WASM 转换复用 `pixel_simd` 的已认证标量参考实现；WGSL/GLSL 只去除重复读取，不改变表达式顺序或累加顺序。
- 失败关闭：PDF/FIG 异常路径保留原错误类型与文本；导入归档先尝试 Sketch 归档读取器，任何失败都回退原 `read_fig_zip` sniff，因此超出 `read_fig_zip` 限制的输入仍返回原 `archive resource limit` 诊断；`fig2sketch` fallback 保留。
- 生成物：`area.glsl` 由 `design-studio/scripts/generate-rational-glsl.py` 重新生成；`generate-rational-glsl.py --check` 通过。

## 2. 改动与等价性论证

### 2.1 `design-color/src/certified_filter.rs`

`prepare_channel` 在原有有限性/指数扫描中记录 `first_nonzero`/`last_nonzero`（使用 `usize::MAX` 作为真正空哨兵，覆盖 0 号像素非零的情况）。`blur_q64_prefix` 直接用这对索引构造原 `first.saturating_sub(reach)..=last.saturating_add(reach)` 窗口，不再对四个通道的 `i128` 前缀 `values` 做 `position`/`rposition` 两次扫描。`width` 与 `error = (0xff_ffff << span) * width` 对每个通道只计算一次并传入 `prefix_bits`；无前缀通道的 `Option` 计算不参与输出。增加 0 号像素与后续/尾部像素同时非零的回归测试，直接卷积逐 bit 对比。

### 2.2 `design-color/src/blend.rs`

`sample_rgba8` 只在非整数采样点进入 2×2 字节插值分支，内部区域通过 `interior_texels` 一次取出 `[TL, TR, BL, BR]`，边界/越界仍走原 `self.at` 四查询路径；整点采样保持原单次 `at` 路径。新增覆盖内部、边界、越界与半像素坐标的逐 bit 标量参考测试。

### 2.3 `design-kernel/src/wasm.rs`

`encode_float_rgba8` 保留 `length <= 8_388_608 * 4`、4 的倍数和全有限检查，用 `values.as_chunks::<4>()` 取得 `&[[f32; 4]]` 后调用 `premul_f32_to_rgba8`。该函数在非 wasm 走 C++ SIMD、wasm32+simd128 走 `pixel_simd` 向量路径、其余走 `scalar_premul_f32_to_rgba8`；标量参考与旧 `Pixel::straight_rgba8` 具有相同的 alpha 舍入、零 alpha 无 RGB 拖尾、`a == 1` 和 `a <= 1e-10` 分支。除 Rust 单测外，额外以实际 wasm 产物对拍。

### 2.4 着色器

- `vector.wgsl` / `dx12/vector.wgsl` / `vector.glsl`：`bytePreview` 的行权重 `wy` 只依赖 y，提出 x 循环；w/x 的 `previewCDF` 表达式和累加顺序不变。
- `texture-prefix.wgsl`：`prefixRational` 先取一次 `first = prefixCoefficient(1u)`，再用同一值计算 `slope` 和 `intercept`，去掉一次重复系数加载。
- `sample-coverage.wgsl`：将原 `sampleCoverage` 主体抽为 `sampleCoverageWithHeader(..., header)`，单次调用的 `sampleCoverage` 仍读取 header 一次；`areaCoverage` 与 `solidPlanesFragment` 四个 plane 复用同一次 `cvFetch(0u)`，`areaSamplesFragment` 四阶段和 sparse 路径复用 header。`solidAreaCovered` 保留给单点路径；多平面入口一次性设置原 `solidAreaProgram` 基准，后续 `sampleInside`/`compactSample` 的读取相对基址不变。

### 2.5 `design-gpu/src/tile_cache.rs`

`global_key` 现在按与原 `digest(&[...])` 完全相同的顺序向 `Sha256` 写入各字段，并用 `sha2::Sha256` 的 `Sha256Writer`（4 KiB 栈缓冲）配合 `serde_json::to_writer` 序列化 `roots` 与 `color_management`。JSON 序列化器输出流与原 `to_vec`/`to_string` 字节流一致，且流式写入不改变哈希分片边界。新增 `streamed_global_key_matches_serialized_digest` 对无 color management 与 Display P3 managed 两种场景逐字节校验旧摘要。

### 2.6 导入/导出

- `pdf.rs`：`Parser::keyword` 返回 `Cow<'a, str>`；`true/false/null` 不分配，其他关键字仅在构造 `Obj::Keyword` 时 `into_owned()`。原 `from_utf8_lossy` 的无损/替换行为不变。
- `fig/schema.rs`：`ExportSchemaFeatures` 增加 `Hash/Eq`，进程内静态缓存保存 `(Vec<TypeDef>, deflated schema bytes)` 的 `Arc`，上限 32 项；互斥锁异常或缓存满时仍按原路径重建，不返回部分结果。新增重复 `encode_snapshot` 字节相等断言。
- `import_any` / `import_fig_report`：`import_any` 先用 `import_sketch` 同源的 `sketch::archive::read` 读取一次，Sketch/FIG 标记命中后直接进入同一解析器；未命中或读取失败则回退原 `read_fig_zip` 分支，因此 `Error::Unsupported("archive resource limit: ...")`、PDF 分支、`NotAZip("neither ...")` 与原诊断保持。`import_fig_report` 对 ZIP `.fig` 只读一次，直接复用 `import_fig_native_files`；native 失败时仍以原始 bytes 走 `import_fig_via_converter`；`import_fig_report_files` 供 `import_any` 复用已读归档。`fig.rs` 只抽取 `parse_fig_files`/`finish_fig_archive`，无算法变化。

### 2.7 前端

- `NativeSourceSurface` ACK 回调已有 `const ids = new Set(actual.ids)`，`visibleTiles` 直接用 `ids.has`；`complete && !scaleMatches` 分支只计算一次 `plan()`。
- `interaction-renderer` 的 `pose` 补丁成员判断与 `captureMoveOverlay` owners 判断复用已有 `selectionIds(plan)` `WeakMap` 集合；`page-translation` 增加同构 `selectionIds` `WeakMap` helper，替换 covers/apply/updateHandoffPose/selection 校验中的数组 `includes`。

## 3. 验证（实际运行）

环境：macOS 15.5 arm64（Apple M4），`rustc 1.99.1`、`cargo 1.99.1`、`bun`/`vitest 5.1.2`、`desktop-dev` profile，共享 `design-studio/target` 缓存；所有命令在仓库根运行。

| 检查 | 结果 |
|---|---|
| `cargo test --locked --offline --profile desktop-dev -p futureox-design-color -p futureox-design-formats --lib` | **通过**：`design-color` 82 passed（含 2 个新增测试），`design-formats` 38 passed |
| `cargo test ... -p futureox-design-gpu --lib tile_cache` | **通过**：28 passed（含流式 `global_key` 摘要对拍） |
| `cargo test ... -p futureox-design-gpu --test suite_gpu_shaders` | **通过**：15 passed / 0 failed / 17 ignored（ignored 为既有真实 GPU 测试；含 `cross_backend_shaders::all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv` 与 `vector_and_solid_batch_share_identical_winding_kernel`） |
| `cargo test ... -p futureox-design-kernel --test fig_interop_contract --test sketch_import_admission --test sketch_archive_admission` | **通过**：57 + 20 + 1 passed |
| `cargo test ... -p futureox-design-kernel --test suite_fig` | **163 passed / 2 既有无关失败**：`sketch_117_preserves_the_complete_legacy_kiwi_message` 读取 Git LFS pointer；`issue_4624_sketch_entry_bytes_limit_message_preserves_prefix_and_reports_hint` 随宿主可用内存浮动落入既有 compression-ratio 分支（当前 diff 未改 `sketch/archive.rs` 或 `import_sketch`） |
| `cargo test ... -p futureox-design-kernel --lib fig` | **181 passed / 2 既有无关失败**：`youliao_underline...` 为 LFS pointer；`overlay_presets_masks_and_custom_easing_fail_closed` 为未改动的 `fig/export/easing.rs` 路径既有测试期望 |
| `cargo check ... -p futureox-design-kernel --lib --target wasm32-unknown-unknown` | **通过**（保留 4 条既有 dead-code 警告；无新增 wasm 警告） |
| `python3 design-studio/scripts/build-web.py --profile desktop-dev --output-dir <temp>` + `wasm-bindgen --target nodejs` + Node 对拍脚本 | **通过**：实际 wasm32 simd128 `encode_float_rgba8` 对 101,936 像素/407,744 字节与 `scalar_premul_f32_to_rgba8` 逐字节一致；NaN 输入抛错拒绝 |
| `bun run --cwd frontend/design-client test -- <11 个定向文件>` | **通过**：11 files / 298 tests（含 `sample-only-area-programs`、着色器隔离/优化/前缀扫描、`NativeSourceSurface`、`interaction-renderer`、`page-translation`、驻留缓存/策略） |
| `bun run --cwd frontend/design-client test:render-contracts` | **通过**：131 passed |
| `bun run --cwd frontend/design-client typecheck` | **通过**（无输出） |
| `python3 -m unittest discover -s design-studio/scripts -p 'test_generate_rational_glsl.py'` | **通过**：6 tests |
| `python3 design-studio/scripts/generate-rational-glsl.py --check` | **通过**：生成 GLSL 与 WGSL 同源 |
| `node scripts/check-repo-contracts.mjs` | **通过**：0 violations |
| `node scripts/check-ratchets.mjs` | **既有 21 项基线与超限，未新增**：全部位于未改动文件（`compositor.rs`、`gpu.rs`、`App.tsx` 等）；本次改动文件行数均在限制/既有基线内 |
| `rustfmt --edition 2024 --config skip_children=true --check <changed Rust files>`、`git diff --check` | **通过** |

边界说明：

- `sample_rgba8` 微基准为单进程、共享主机上的单函数采样对照，不是 Electron 拖拽帧时；`sample_rgba8` 只改变内部 2×2 查询路径。
- 未运行真实 Metal/WebGPU/Vulkan/DX12 readback、Electron 实窗、Windows/Linux/Android/iOS 或 x86_64 实机；跨后端仅验证 Naga 解析/校验与 MSL/HLSL/SPIR-V 生成（既有 `suite_gpu_shaders` 的 ignored 项均未执行）。WASM 只验证了实际构建产物的 `encode_float_rgba8` 数值路径。
- 导入路径的收益是消除一次整包解压/解码读取：42,065,426 字节 Sketch 夹具上独立测得的 `read_fig_zip` 读取约 18–26 ms；共享主机下整条导入计时有明显噪声，因此不把该数值外推为端到端加速比。
