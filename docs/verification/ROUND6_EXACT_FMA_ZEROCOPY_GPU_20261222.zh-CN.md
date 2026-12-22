# 第六轮多层精确优化：补偿 FMA 原生内核、着色器索引、恢复/HEIC 单缓冲与前端零拷贝 · 2026-12-22

**结论**　在不改变逐位浮点/整数结果、颜色与像素输出、文档 JSON 字段/顺序/校验、归档字节、错误文本与既有资源限额的前提下，基于最新 `origin/main` `366d05a74` 在独立分支完成本轮优化：

- **原生 C/C++/SIMD**：新增 `unorm255_simd.hpp` 的精确补偿 FMA `x/255` 转换（`f32x4_fma`/`f32x8_fma`/`f32x16_fma`），仅在运行时探测到 AVX2+FMA 或 AVX512F+FMA 时启用；接入 `box_blur_simd.cpp` 的预乘 sRGB8→F32、`pixel_simd.cpp` 的 RGBA8↔premul 转换与 `quantize_rgba8`、`gpu_buffer_simd.cpp` 的 UNORM8→F32；`pixel_simd.cpp` 为 Normal 合成增加全透明跳过与全不透明直拷快速通道，为 `premul_f32_to_rgba8` 增加全不透明/量化 alpha 为零快速通道。既有 NEON/SSE/AVX2/标量回退路径保持不变。
- **CPU/颜色**：`box_filter/box_alpha.rs` 将精确单位 alpha 行的三阶段无分支快路径扩展到带 `skip` 区间（区间内直接写 `1.0`，区间外走精确均值）；新增与通用路径逐 bit 对比测试。
- **GPU 着色器/主机**：`dense-paint-shader.ts` 在图集宽度为 2 的幂时用移位/掩码替代逐像素除法与乘法取行；`certified-prefix.wgsl` 对首行索引提前返回；`texture-prefix.wgsl` 的系数/分母前缀字改用 `rfPoint`/`rfNextPoint` 行内增量寻址，避免逐字线性索引除法；`box-prefix.ts` 在分带循环外复用 uniform 参数数组（`uniform()` 同步拷贝到 uniform arena）。
- **后端/格式/内核**：`large_document.rs` 恢复校验在 `source` 部件路径与长度匹配时复用已计算的源 SHA-256，并用 `mem::take` 移出 additions；`large_document/projection.rs` 移除 `json_projection` 内重复的 `document.validate()`（`project()` 保持原校验点）；`heic/encode.rs` 将 `ftyp`/`meta`/`mdat` 写入单个预分配缓冲区并显式返回 4 GiB 超限错误；`vector_geometry.rs` 在 `stroke == None` 时只校验一遍填充曲线、`paths()` 复用解码后的填充路径；`scene.rs` 的 `same_geometry` 仅对经过 `VectorGeometry::validate` 保证有限坐标的 `vector_geometry: Option<Arc<VectorGeometry>>` 先用 `Arc::ptr_eq` 短路。
- **前端/桌面**：`NativeSourceSurface.tsx` 的 CPU 瓦片绘制改用零拷贝 `rgba8ImageData`（普通 `ArrayBuffer` 借用原 offset/length，共享缓冲才快照）；`render-worker.ts` 对自持有完整 CPU 瓦片字节缓冲直接用 `ownedTileBuffer` 转移，子视图/SharedArrayBuffer 仍精确复制；`import-fig-archive.ts` 的 stored 成员返回归档内的精确子视图而非 `.slice()` 副本；`document-compact-json.ts`/`document-compact-json.mjs`/`immutable-document.ts` 以 `for...in` + `Object.hasOwn` 替代 `Object.keys`/`entries`/`values` 临时数组，保持自有可枚举键顺序。

共享主机 macOS 15.5 arm64（Apple M4，`rustc 1.99.1`、`desktop-dev` profile、`bun`/`vitest 5.1.2`）的实际验证见第 3 节；本轮没有新增真实 Metal/WebGPU/Electron 窗口帧时或跨平台实机测量，x86_64 FMA 路径仅做了交叉语法检查与 Rust 常量逐字节对拍，见边界说明。

## 1. 范围、调研与约束

- 基线：`origin/main` `366d05a74`（`Merge #5145`）；远端 fetch 后确认仍为该提交，无变基冲突。未触碰共享根工作区中其它会话的未提交文件。
- 调研来源与取舍：Sketch 官方文件格式/版本说明（2026.2–2026.4 文件更新）与 Figma 工程博客（WebGPU 渲染、Rust/WASM 加载、缓存、组件/矢量/图层管线）用于确认保留现有序列化与导入诊断边界；W3C WebGPU/WGSL 规范与 WebGPU Fundamentals 优化指南用于确认 `firstLeadingBit`/私有变量与主机 uniform 复用语义；Pillow-SIMD / AllSIMD 精确内核与整数 alpha 合成文献用于核对 FMA/unorm 精确转换与半透明/多像素快速通道的逐位条件；Rust/WASM/Naga 文档用于确认 FMA 与 WGSL 模块组合验证方式。未引入改变精确输出或默认开启实验开关的近似算法。
- 精确性：所有 x86 新内核都以补偿 FMA 常量复现 IEEE-754 `f32(x)/255.0f`，并在调用方处理 `-0.0` 与 NaN/Inf 回退；着色器优化仅替换等价索引算术；JSON 键遍历只去除临时数组而不改变键序；归档 stored 成员与 CPU 瓦片零拷贝均保留只读借用约定。
- 生成物：本轮未改动 `rational-filter.wgsl`/GLSL 生成输入，`*.glsl` 无改动；组合后的 `densePaintWgsl` 与 `prefixModule(true/false)` 经 Naga 解析与校验。

## 2. 改动与等价性论证

### 2.1 原生 C/C++/SIMD

- `design-native-accel/csrc/unorm255_simd.hpp`：对整数 `x ∈ [0,255]`，IEEE-754 `f32(x)/255.0f` 等于 `fma(x, r_hi, x * r_lo)`，其中 `r_hi = fl(1/255.0f)`、`r_lo` 为紧邻下一可表示负修正项（`-2.319175824e-10f`）。`f32x8_fma`/`f32x16_fma` 使用硬件单次舍入 FMA；零 lane 用比较选择保留原值（保持 `-0.0` 符号）。`gpu_buffer_simd.rs` 新增测试遍历全部 256 个字节并与 `x / 255.0_f32` 比较 `to_bits()`。
- `box_blur_simd.cpp`：`premultiplied_srgb8_avx2_fma` 保留原有整数 `premul_byte_exact` 向量计算（乘 alpha、+128、二次修正移位），仅将两次 `_mm256_div_ps(...,255)` 替换为精确 FMA 转换；尾部继续调用标量实现。分派要求同时具备 AVX2 与 FMA 特性位，缺一即回退现有 AVX2/SSE/标量路径。
- `pixel_simd.cpp`：`rgba8_to_premul_f32_avx2_fma` 以相同 pshufb 解交织后对四个通道使用 FMA 转换，随后仍以原顺序 `mul(channel, alpha)`；`quantize_rgba8_avx2_fma` 保留原 `clamp(0,1)`（含 `-0.0`/NaN 位模式）、`*255`、`round-to-nearest-even`，仅将有限结果的 `/255` 替换为 FMA；NaN/Inf 由 `cmp_unord` 选择回退到原 `_mm256_div_ps`。所有分派均要求对应 SSE4.1/AVX2/FMA 特性全集。
- `pixel_simd.cpp` 快速通道：`premul_f32_to_rgba8` 的 NEON/x86 在四像素 alpha 全为 `1.0` 时使用与通用路径完全相同的 `quantize` 掩码/半整数舍入逻辑（通用路径此时 `a_nonzero` 恒真、`denom=1`）；四像素量化 alpha 全为零时输出全零字节（通用路径中所有通道被 `a_nonzero` 掩码清零）。`composite_over_normal(_opacity/_masked)` 在所有源 alpha `<=0` 时跳过（原结果等于目标像素），在四像素源 alpha 全为 `1.0` 时直拷源像素（原 `copy` 掩码选择源值，逐位包含 NaN payload）。
- `design-color/src/box_filter/box_alpha.rs`：`filter_exact_unit_alpha_line` 的精确三阶段滑窗只在分母为精确可表示窗口且源线满足 `exact_unit_line` 时执行；新增 `skip` 参数化后，`[x0,x1)` 内写 `1.0`，其余位置与原精确快速路径相同。测试将带多种跳过区间的新快路径与强制走通用滑动和路径 (`exact_line=false`) 逐位比较，并验证区间内为 `1.0`。

### 2.2 GPU 着色器与主机

- `dense-paint-shader.ts`：两个 fragment 入口读取 `atlasColumns=textureDimensions(atlas).x` 后计算 `atlasPow2=(w&(w-1))==0` 与 `atlasShift=highestBit(w)`（`highestBit` 来自共享 `vector.wgsl` 数学前缀）；`word(i)` 在 2 的幂宽度下用 `i>>shift` 与 `i&(w-1)` 取行列，非 2 的幂保留原 `i/w` 与 `i-row*w`。对 2 的幂 `w`，`i>>log2(w)=floor(i/w)` 且 `i&(w-1)=i mod w`，索引完全相同。
- `certified-prefix.wgsl`：`prefixCertifiedPoint(index,size)` 当 `index < size.x` 时直接返回 `(index,0)`；因 `index % width == index` 且 `index / width == 0`，与原取模/除法结果一致。
- `texture-prefix.wgsl`：`prefixCoefficient`/`prefixDenominator` 先读取维度并把起始索引转换为二维点，随后用 `rfNextPoint` 行内递增、行末回绕到下一行；对于线性纹理 `rfPoint(index)` 与 `rfLoadPoint` 等价于原 `rfLoad(index)`，逐字序列完全相同，但消除每字除法。
- `box-prefix.ts`：分带循环外创建一次 `params=u.slice()` 并设置固定字段，循环内仅修改 `params[200]=at` 后调用 `uniform(params)`；`webgpu.ts::uniform()` 同步执行 `this.uniformData.set(u, ...)` 拷贝到 arena，因此后续修改不会影响已记录绑定。

### 2.3 后端、格式与内核

- `design-desktop-backend/src/large_document.rs`：`load_checkpoint` 先计算 `source_digest = hash_range(&directory.join("source"), 0..original_bytes)` 并比较 `checkpoint.source_hash`，随后逐部件校验时仅当 `part.file == "source"` 且 `part.base_bytes == original_bytes` 复用该摘要（同一路径、同一起始 0、同一长度，哈希输入相同）；其余部件与所有 addition 仍单独 `hash_range`。符号链接/文件类型/限额/摘要比较顺序保持不变；`part.additions = std::mem::take(&mut checkpoint.additions[p])` 移出原本克隆后仅写入 `parts` 的数据，后续代码不再读取 `checkpoint.additions`。
- `large_document/projection.rs`：`json_projection` 不再单独调用 `document.validate()`；唯一调用方 `project()` 在设置工作集 id、归一化 `raster_profile` 后仍保留 `document.validate().map_err(issue)?`，校验时机与错误文本不变，仅去掉对已解析文档的重复校验。
- `design-formats/src/heic/encode.rs`：`assemble` 用一次预分配同时写入 `ftyp`、`meta`、`mdat` 头及彩色/alpha NAL；与原先 `mdat_payload`/`mdat` 再拷贝相比字节序列完全相同。`mdat` 大小以 `u64` 计算并检查 `<= u32::MAX`，超限返回 `"HEIC file exceeds 4 GiB"` 而非原 `iso_box` 断言 panic。
- `design-kernel/src/vector_geometry.rs`：`validate` 抽出 `validate_curves`，先验证 `fill`（`fill=true`），仅当 `stroke` 为 `Some` 时再验证描边（`fill=false`）；原先 `stroke == None` 时第二遍重复验证同一 `fill` 产生相同结果。`paths()` 解码一次 fill，`stroke == None` 时 `fill.clone()`；`Path::clone` 保留 `commands`/`coverage_bias`/`coverage_center` 并重置不可变缓存的 `local_control_hull` 为空 `OnceLock`，与重新 `decode` 的新对象状态一致。
- `design-kernel/src/scene.rs`：`same_geometry` 仅对 `vector_geometry` 在 `Arc::ptr_eq` 成立时直接视为相等（同一不可变所有者），否则仍走原结构 `==`；`VectorGeometry::validate` 保证填充/描边曲线与 corner source 坐标均为有限值，因此 `PartialEq` 对同一验证通过的几何具有自反性，比较结果与原先结构比较一致。`network`/`derived_path` 保持原结构比较。

### 2.4 前端与桌面

- `frontend/design-client/src/kernel/NativeSourceSurface.tsx`：CPU 瓦片分支将 `new ImageData(new Uint8ClampedArray(tile.bytes), iw, ih)` 替换为 `rgba8ImageData(tile.bytes, iw, ih)`；后者校验尺寸与长度后，对普通 `ArrayBuffer` 在原始 `byteOffset`/`byteLength` 上创建 `Uint8ClampedArray` 视图（零拷贝），对 `SharedArrayBuffer` 仍复制快照，返回相同 `ImageData` 像素。
- `render-worker.ts` 与 `tile-readback-transfer.ts`：新增 `ownedTileBuffer(bytes)`：当 `bytes.buffer` 是普通 `ArrayBuffer` 且视图覆盖整个缓冲区时返回原缓冲区直接转移；子视图或 `SharedArrayBuffer` 用 `new Uint8Array(bytes).buffer` 精确复制。替代原先 CPU 瓦片每次都 `bytes.slice()` 的复制；新增测试覆盖完整所有、子视图、共享缓冲三种情况。
- `import-fig-archive.ts`：经长度/CRC 校验后的 stored 成员 `retain` 路径使用 `content ?? data`（`data` 已是进入归档字节的精确子数组），不再 `.slice()` 复制；deflate 成员仍使用解压得到的独立 `content`。测试断言 stored 成员与输入归档共享同一 `ArrayBuffer` 且内容一致；消费方不修改返回的只读成员。
- `frontend/design-client/src/document-compact-json.ts`、`frontend/design-desktop/src/document-compact-json.mjs`、`immutable-document.ts`：序列化/水合/投影/验证/冻结遍历使用 `for...in` 配合 `Object.hasOwn` 跳过继承属性，替代 `Object.keys`/`Object.entries`/`Object.values` 的中间数组；ECMAScript 自有可枚举字符串键的枚举顺序（整数索引升序后插入序）与原方法一致，写回与投影顺序保持不变。

## 3. 验证（实际运行）

环境：macOS 15.5 arm64（Apple M4），`rustc 1.99.1`、`cargo 1.99.1`、`bun`/`vitest 5.1.2`、`desktop-dev` profile；命令在仓库根、`design-studio` 或对应前端工作区执行。

| 检查 | 结果 |
|---|---|
| `cargo test --profile desktop-dev -p futureox-design-native-accel --lib` | **通过**：85 passed（含新增全字节 FMA 除法逐位对拍；NEON 快速通道由既有逐位测试覆盖） |
| `cargo test --profile desktop-dev -p futureox-design-color --lib` | **通过**：84 passed（含新增带 skip 精确单位 alpha 行逐位测试） |
| `cargo test --profile desktop-dev -p futureox-design-formats --features heic-export --lib heic` | **通过**：5 passed（含 HEIC 编解码往返） |
| `cargo check --profile desktop-dev -p futureox-design-kernel -p futureox-design-desktop-backend` | **通过**（仅既有 dead-code 警告） |
| `clang++ -std=c++17 -arch x86_64 -mavx2 -mfma -fsyntax-only ...`（`box_blur_simd.cpp`、`pixel_simd.cpp`、`gpu_buffer_simd.cpp`） | **通过**（当前 arm64 主机 Rosetta 不暴露 AVX2/FMA，仅作 x86_64 语法/类型检查） |
| Naga 解析+校验组合后的 `densePaintWgsl`、`prefixModule(true)`、`prefixModule(false)` | **通过**：三个组合 WGSL 模块均解析并校验成功 |
| `cargo test --profile desktop-dev -p futureox-design-kernel --lib vector_geometry` | **通过**：4 passed（1488 filtered；`tests/vector_geometry.rs` 未注册为独立 Cargo test target，以 lib 测试覆盖） |
| `cargo test --profile desktop-dev -p futureox-design-desktop-backend --lib json_projection` / `checkpoint_tests` | **通过**：5 passed / 16 passed（分别过滤 251/240 项；含恢复/回滚/索引与投影定向测试） |
| `bun run --cwd frontend/design-client typecheck` | **通过**（`tsc --noEmit` 无错误） |
| `bunx vitest run` 定向前端文件（`document-compact-json`、`immutable-document`、`NativeSourceSurface`、`NativeSourceSurface.pipeline`、`render-worker-image-hydration`、`document-json-admission`、`tile-readback-transfer`、着色器/前缀测试 9 文件） | **通过**：3 files/30 tests + 3 files/150 tests + 9 files 首轮 144 passed/1 timeout（既有 41.3s 大归档用例默认 30s 超时），该用例加 `--testTimeout=120000` 单独重跑通过 |
| `node --test test/compact-paint-wire.test.mjs test/compact-json-projection.test.mjs`（`frontend/design-desktop`） | **通过**：6 passed |
| `bun run --cwd frontend/design-client test:render-contracts` | **通过**：131 passed |
| `bun run --cwd frontend/design-client test:render-diagnostics` | **通过**：20 passed |
| `node scripts/check-repo-contracts.mjs` | **通过**：0 violations |
| `node scripts/check-ratchets.mjs` | **通过**：15 ratchets held or fell，file line budgets respected |
| `git diff --check` | **通过** |

边界说明：

- 以上 Rust/前端测试为离线单元/契约/源文本与 Naga 编译级验证；未执行真实 Metal/WebGPU/Vulkan/DX12 硬件帧、Electron 实窗、Windows/Linux/Android/iOS 或 x86_64 实机。Rosetta 2 报告 `avx2=0 fma=0`，因此 x86 FMA 内核无法在本机运行，仅由 Rust `f32::mul_add` 全字节对拍与 `-arch x86_64 -mavx2 -mfma -fsyntax-only` 验证；NEON 快速通道由 arm64 单元测试逐位验证。
- `frontend/design-client/src/import-fig-archive.test.ts` 全文件默认 30s 超时下，既有 >64 MiB 多图归档用例在本机用时约 41s 超时；以 `--testTimeout=120000` 重跑该用例通过（41.29s），与大归档吞吐相关的耗时并非本轮 stored 视图改动导致。
- 未改动 `rational-filter.wgsl` 或 GLSL 生成器输入，因此未重新生成或校验 `*.glsl`；组合着色器通过 Naga 验证。
- 真实 x86/Windows/Linux 实机、移动平台与 Electron/GPU 帧时均未测量；本轮结论不外推端到端帧率或吞吐提升。
