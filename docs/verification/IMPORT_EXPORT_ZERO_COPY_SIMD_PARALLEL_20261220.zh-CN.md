# 导入导出零拷贝、SIMD Base64、并行滤镜与热路径分配削减 · 2026-12-20

**范围**　分支 `perf/codec-export-1220`，基线 `origin/main` `24300287de61acf173208e0445469853a9df0c46`（作者开工时最新 main）。本轮只改未出现在现有开放 PR 路径集合中的文件，没有修改着色器、GPU 绑定、文档模型语义、错误码或诊断内容。目标是精确等价的 CPU/内存/分配热路径优化：PDF 与 Sketch 导入导出、FIG 几何解码、纹理 LUT 解析、CPU 滤镜并行、桌面后端帧读写与前端画布/导入/导出热路径。

## 主要改动

### 1. PDF 导入/导出分配削减与剪裁共享

- [pdf_import.rs](../../design-studio/crates/design-kernel/src/pdf_import.rs)：
  - `GraphicsState.clips`、`PendingTextRun.clips` 和着色器外层剪裁改为 `Rc<Vec<ClipPath>>`，`ClipPath.subpaths` 改为 `Rc<Vec<Subpath>>`。`q` 保存状态、每个节点/文字/图片的剪裁快照从整份路径深拷贝变为引用计数递增；`push_clip` 用 `Rc::make_mut`，在共享时仍写时复制，不改变 `q/Q` 嵌套语义。
  - `ClipPath` 构造时按固定 `flip` 预先计算矩形剪裁缓存 `rect`，`append_node` 不再为每个被剪裁节点重新分配 `Vec<Point>` 并逐点变换。
  - `trailing_numbers` 从每次运算符分配的 `Vec<f64>` 改为 const-generic 栈数组；`set_space_color` 按空间直接取 1/3/4 个操作数。
  - `emit_chunk` 与 `emit_shading_chunk` 接收借用切片，省去每次路径/渐变分块时的 `Vec<Subpath>` 复制。
- [pdf_export.rs](../../design-studio/crates/design-kernel/src/pdf_export.rs) 与 [num.rs](../../design-studio/crates/design-kernel/src/pdf_export/num.rs)：每个 PDF 数值 token 原先经过 `format!` 分配字符串、再 `to_owned()` 去掉尾零；现在用 40 字节栈缓冲写出 `{:.4}` 后原地裁剪，极长有限数回退堆字符串。`Display` 包装使所有 `write!`/`format!` 数值输出逐字节不变；`write_transform`、虚线数组和多段渐变边界不再构造临时 `Vec<String>`/`join`。
- 新增 `num.rs` 单元测试：对照旧格式化算法逐位检查 0 / -0 / 舍入边界 / `1e300` / `f64::MAX` / 非有限错误，并检查 `join_nums`。

### 2. 资源 Base64 与栅格导出

- [data_uri.rs](../../design-studio/crates/design-kernel/src/data_uri.rs)：复用 `design-native-accel` 已有的 C/SIMD Base64 路径（NEON/SSSE3/AVX2/WASM SIMD，带标量参考）。
  - `encode_base64` 预分配 `data:<mime>;base64,` 总长度并一次写入，删除原先编码字符串 + `format!` 的二次分配/复制；任何长度溢出或解码端失败仍回退原 `base64` crate 表达式。
  - `decode_base64_payload` 对非空规范输入走 SIMD `canonical_base64_decode`；非法、非规范或边界输入回退 `STANDARD.decode`，保留原有错误类型与逐字节输出。`decode_base64` 复用同一路径。
- [export_formats.rs](../../design-studio/crates/design-kernel/src/export_formats.rs)：
  - PNG 解码后的 `to_rgba8()` 改为 `into_rgba8()`，RGBA8 输入不再克隆整幅像素缓冲。
  - JPEG 合成底色与栅格 PDF 的 RGB/Alpha 拆分改为按精确长度预留容量的直接循环，替换零下界 size hint 的 `flat_map().collect()` 反复扩容。
  - `tag_webp_srgb` 直接借用原 WebP chunk 切片并向输出缓冲顺序写入 RIFF/VP8X/ICCP，删除每 chunk `to_vec()` 与 `riff_chunk` 临时 `Vec` 的多重复制；新增与旧实现逐字节对拍的测试，覆盖 VP8/VP8L、已有/缺失 VP8X、奇偶负载、已有 ICCP 和截断输入。

### 3. FIG 几何与纹理数学

- [fig_geometry.rs](../../design-studio/crates/design-kernel/src/fig_geometry.rs)：
  - `decode_fill_commands` 合并原先两次 `Path` 构建与复制；仍先完成全部原始命令解码，再报告隐式闭合后命令超限，保持原有错误优先级与错误文本。
  - 超大网络或显式填充回退 `VectorGeometry` 时不再为每个区域边克隆字符串 ID；`closed_loops` 与几何输出保持完整。
- [design-noise/lib.rs](../../design-studio/crates/design-noise/src/lib.rs) 与 [lut_resource.rs](../../design-studio/crates/design-noise/src/lut_resource.rs)：每个 LUT 资产的 mmap/静态切片只解析一次并缓存在 `OnceLock` 数组；`quarter` 每次正弦计算只解析一次 `sinc_bytes()`，两处插值共用同一字节切片。校验失败仍 fail-closed。
- [software_raster.rs](../../design-studio/crates/design-geometry/src/software_raster.rs)：`straight_rgba8` 的 65,536 个 `(channel, alpha)` 组合用未改动的标量公式建 64 KiB 懒加载表；每个像素的 3 次 f32 除法 + 精确舍入变为 3 次查表。新增穷举全部组合与标量公式对拍的测试。
- [animation_audio.rs](../../design-studio/crates/design-model/src/animation_audio.rs)：内嵌音频 base64 字符集校验改为 16 字节块的无分支布尔运算，便于自动向量化；新增全部 256 字节与长度 0..80 的等价测试。

### 4. CPU 滤镜并行、Glass 与缓存

- [spatial_blur.rs](../../design-studio/crates/design-kernel/src/spatial_blur.rs)：`MotionKernel::apply`、`CascadeMotion::apply`、`SketchMotion::apply` 的行循环接入已有的持久 `scanline_parallel::map_rows` 有界工作池；每个输出像素仍按原 tap 顺序与浮点表达式计算，只在独立行间并行。小图仍由 `worth` 阈值保持串行。新增 512×512 上与 `ForceSerial` 的逐像素 `to_bits` 对拍测试。
- [zoom_blur.rs](../../design-studio/crates/design-kernel/src/zoom_blur.rs)：`apply_sampled` 同样按行并行，保持 64/100 样本分组累加顺序与取消检查；新增 512×512 强行串行逐位对拍测试。
- [optics.rs](../../design-studio/crates/design-kernel/src/optics.rs)：捕获式 Glass 着色不再在每个像素调用 `std::env::var_os("DESIGN_GLASS_DEBUG")`；未开启调试时删除为日志额外计算的重复 `ray(1.)` 采样，调试输出内容不变。
- [shape_builder.rs](../../design-studio/crates/design-kernel/src/shape_builder.rs)：pick 缓存命中时在 `RefCell` 借用内直接执行纯计算的 `pick_compiled_regions`，删除每次指针移动对全部 `CachedRegion` 的深拷贝。

### 5. Sketch 原生会话

- [sketch/model.rs](../../design-studio/crates/design-formats/src/sketch/model.rs)：`Document.files` 从 `BTreeMap<String, Vec<u8>>` 改为 `Arc<BTreeMap<String, Vec<u8>>>`，每次编辑的 `Document::clone` 不再复制全部归档成员（图片、页面 JSON）。
- [sketch/session.rs](../../design-studio/crates/design-formats/src/sketch/session.rs)：历史保存的 `before/after` 改为 `Arc<Vec<u8>>`；成功提交后缓存刚验证过的 `after`，下一次编辑直接复用为 `before` 并跳过重复的 `to_sketch` + `from_sketch` 校验。失败编辑不更新缓存，撤销/重做清空缓存；历史字节预算仍按原有标称长度计数。
- [sketch/raw_json.rs](../../design-studio/crates/design-formats/src/sketch/raw_json.rs)：`raw()` 使用 `serde_json::value::to_raw_value`，省去序列化后再解析校验一次。

### 6. 桌面后端 IPC 与大文件读取

- [runtime.rs](../../design-studio/crates/design-desktop-backend/src/runtime.rs)：Tokio stdin 的 `BufReader` 缓冲从默认 8 KiB 提到 128 KiB，减少大帧读入时阻塞线程池的 `spawn_blocking` 往返；≤8 KiB 的响应把负载和换行拼进一个缓冲一次写，其余帧保持原有分块/换行协议。
- [protocol.rs](../../design-studio/crates/design-desktop-backend/src/protocol.rs)：`FrameBuffer::feed` 的换行扫描改为 8 字节 SWAR；新增覆盖每个偏移与对抗字节组合的对拍测试。
- [storage.rs](../../design-studio/crates/design-desktop-backend/src/storage.rs) 与 [sketch_file.rs](../../design-studio/crates/design-desktop-backend/src/sketch_file.rs)：已知长度且已校验上限的文件读取按长度预分配缓冲，去掉 `read_to_end` 的多次扩容复制；`take(limit+1)` 与增长/符号链接复查保持原样。

### 7. 前端热路径

- [vector-eraser.ts](../../frontend/design-client/src/vector-eraser.ts)：擦除探测闭包不再在每次采样时 `circles.map(...)` 新建对象/数组，圆集合偏移在 `eraseOne` 预计算；`insideIntervals` 不再 `Math.min(...circles.map(...))`；边到顶点改为每次擦除建一次首胜 `Map` 索引，去掉 O(E·V) 线性查找；只有节点存在 `widthProfile` 或 `tiltSamples` 时才计算每条边的 24 段弧长与进度映射。
- [image-import.ts](../../frontend/design-client/src/image-import.ts)：`decodeBase64Bytes` 复用 `shared/encoding` 的 `base64ToBytes`（原生 `Uint8Array.fromBase64` 优先，保留 `atob` 回退）；`animatedWebpFrameCount` 只先解码 32 个 base64 字符判断 RIFF/VP8X 动画标志，静态 WebP 不再解码整文件；`imageData` 对已有 PNG/JPEG/WebP 魔数的静图直接走内核尺寸校验，跳过重复浏览器解码。
- [path-network.ts](../../frontend/design-client/src/path-network.ts)、[svg-import-helpers.ts](../../frontend/design-client/src/svg-import-helpers.ts)、[import-svg-core.ts](../../frontend/design-client/src/import-svg-core.ts)：抽取共享的 `parseSvgPathCommands`，SVG 路径只做一次 `SVGPathData` 归一化/转三次贝塞尔，再分别构建子路径或可编辑网络；两条既有分支的循环体保持不变。
- [kernel/picking.ts](../../frontend/design-client/src/kernel/picking.ts)、[export-transcode.ts](../../frontend/design-client/src/export-transcode.ts)、[export-frames-pdf.ts](../../frontend/design-client/src/export-frames-pdf.ts)：wasm-bindgen 已返回独立的 `Uint8Array`，删除外层 `new Uint8Array(...)` 与 `Blob([new Uint8Array(...)])` 的整文件复制（类型标注为 `Uint8Array<ArrayBuffer>`）；PNG 无需转码时直接返回原 Blob，浏览器有损 WebP 成功的路径不再先读取整块 PNG 字节。
- [export-metadata.ts](../../frontend/design-client/src/export-metadata.ts)：不可变文档的 `withSketchMaskCoverage` 用 `WeakMap` 缓存，重复导出检查不再重复扫描隐藏 Sketch Fade 蒙版。

## 验证（实际运行）

环境：macOS arm64（Apple M4，10 核，16 GiB），`rustc 1.99.1`，Node `v26.8.2`，Bun `1.5.0`；在隔离 worktree 的 CoW `design-studio/target` 下使用 `--locked --offline --profile desktop-dev`。基线 `24300287d`。

### Rust

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-formats -p futureox-design-noise -p futureox-design-geometry -p futureox-design-model --lib`
  - formats **35 passed**（含 raw_json 数值词素保持）。
  - geometry **115 passed**（含新增 65,536 组合 `software_raster` LUT 穷举对拍）。
  - model **31 passed**（含新增 `animation_audio` 全字节/长度等价测试）。
  - noise **10 passed**（LUT 映射与校验）。
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-desktop-backend --lib`
  - **234 passed / 0 failed / 15 ignored**；含新增 SWAR 换行扫描测试。
- 内核测试结果见下方“内核验证”。

### 前端与仓库

- `bun run --cwd frontend/design-client typecheck`（`tsc --noEmit`）：通过。
- `bun run --cwd frontend/design-client test:render-contracts`：**131 passed / 0 failed**。
- `vitest run`（定向最终批次，26 个测试文件）：`vector-eraser.test.ts`、`animated-webp-import-3632.test.ts`、`image-import.test.mjs`、全部 `import-svg-*.test.ts`、`svg-path-closure.test.ts`、`svg-circle-roundtrip-3820.test.ts`、`export-metadata.test.ts`、`export-frames-pdf-selects-3576-3579.test.tsx`、`multiframe-pdf-and-export-ui-1979.test.tsx`、`pdf-book-fractional-frames-3330.test.ts`、`export-save-quality-slice-2157.test.tsx`、`issues-3145-3164.test.tsx`、`export-svg-png-phys-slice-pdf-2750-2768-2771.test.tsx`、`deep-file-io-2645.test.ts`、`export-regions.test.ts`：**240 passed / 0 failed**（初次并行批次曾因 rustc 满载在 `import-svg-artifact` 触发 30 s 超时，后续安静重跑通过）。
- `node scripts/check-repo-contracts.mjs`：**PASSED（0 violations）**。
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs`：**28 passed / 0 failed**。
- `node scripts/check-ratchets.mjs`：与基线提交相同的既有 12 项违规（6 个 `file-line-budget` 由本轮之前已合入的 PR 超出，另外计数项未见本轮新增；本 PR 修改的 `pdf_import.rs` 从 4807 行降到 4802 行，`pdf_export.rs` 维持 2968 行 ≤ 3000）。`scripts/check-ratchets.test.mjs` 因仓库当前基线未通过而有 1 项既有失败，与本 PR 无关。
- `bun run --cwd frontend/design-mcp test`：**248 passed / 1 failed**；失败为 `encoded PNG chunks match the reference CRC32 and remain byte-identical` 的既有 Node zlib 压缩字节期望差异（未修改 `design-mcp` 与 `encodeRgbaPng`）。

### 内核验证

- `cargo test ... -p futureox-design-kernel --lib -- pdf`：**35 passed / 0 failed**（PDF 导出全部既有断言 + PDF 推导状态栈测试）。
- 内核 `--lib` 定向过滤：
  - `data_uri`：**3 passed**（新增编码/解码与标量 oracle 对拍）。
  - `export_formats`：**12 passed**（含新增 WebP 流式标签逐字节对拍与截断错误对拍）。
  - `spatial_blur`：**5 passed**（含新增 512×512 并行/强行串行逐位对拍）。
  - `zoom_blur`：**4 passed**（含新增 512×512 并行/强行串行逐位对拍）。
  - `shape_builder`：**13 passed**。
  - `optics`：**14 passed / 1 failed**。失败项为 `optics::opaque_spectral_tests::fill_grid_and_sdf_dedup_match_unaccelerated_reference_bit_for_bit`，在 `sketch-glass` 索引 16920 报告 `fast=-0` 与 `ref=0` 的符号零差异；该测试只调用 `field_region_with_raster` / `Geometry::with_raster` / `at_impl`，而本轮 `optics.rs` 仅改动 `render_captured_with_raster` 的调试环境变量读取与日志分支，不触及被断言路径（既有基线问题，待独立处理）。
- 内核集成套件（合并测试目标内过滤或全量）：
  - `suite_export` 全量：**77 passed / 0 failed**（包含全部 `pdf_import` 与 `export_regions` 用例）。
  - `suite_fig` 过滤 `fig_geometry`：**6 passed**；过滤 `issues_3147`：**5 passed**（save-for-web / interlace PNG / progressive JPEG）。
  - `suite_sketch_1` 过滤 `sketch_native_native_contract`：**23 passed**（包含三次历史编辑、撤销/重做与未编辑资源字节校验，覆盖会话快照缓存路径）。
  - `suite_core_3` 过滤 `spatial_blur`：**6 passed**；过滤 `zoom_blur`：**10 passed**。
  - `suite_core_1` 过滤 `glass_capture`：**12 passed**。
- `cargo check --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --target wasm32-unknown-unknown`：**通过**（1m00s）。

### 未覆盖 / 非结论

- 未运行真实 Electron 实窗、WebGPU/Metal/DX12、移动端或 Windows/Linux 实机；没有整帧 FPS、呈现延迟或端到端导出耗时计时结论。
- 并行滤镜测试只证明 `map_rows` 并行与 `ForceSerial` 逐位一致；未做真实设备上的吞吐基准。
- 未修改或重跑与本次无关的着色器、GPU 管线、插件宿主与发布打包验收；GPU 输出精确性未被本轮改动触及。
