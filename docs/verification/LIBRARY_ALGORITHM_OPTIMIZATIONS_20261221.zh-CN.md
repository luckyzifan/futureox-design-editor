# 项目级库与算法优化验证（2026-12-21）

基线：`origin/main` `711ebd8c2`（隔离 worktree `perf/research-libs-1221`）。
主机：macOS 15.5 / Darwin 24.5.0 arm64（Apple M4 16 GiB），Rust 1.99.1，Node v26.8.2 / Electron 44.7.0。开发与测试期间宿主机同时运行多个编译任务，因此本文不把本机墙钟微基准当作帧时结论；性能依据是所替换算法的上游基准、复杂度/指令数变化与逐位对拍，实际运行结果只记录功能验证范围。

## 1. 研究范围与外部依据

并行审查了桌面 shell、Rust 数据/格式/文本层、几何/光栅/内核/GPU 算法层以及 TS/Electron/MCP 层，并结合以下公开资料核对候选（均为只读代码与文档调研）：

- **SIMD 字节/子串搜索**：BurntSushi/memchr README 与 docs.rs（x86_64 AVX2、AArch64、wasm32 SIMD 及 SWAR 回退；其基准显示 prebuilt/oneshot 子串搜索较 std 有数倍几何平均优势，算法含 Generic SIMD 预过滤与 Two-Way）。https://github.com/BurntSushi/memchr ，https://docs.rs/memchr/latest/memchr/
- **SIMD UTF-8 验证**：simdutf8 0.1.5 文档（基于 simdjson 的向量验证实现，basic API 对合法 UTF-8 最快，compat API 保持 std 错误语义）；simdjson 论文/实现背景。https://docs.rs/simdutf8/0.1.5/simdutf8/ ，https://github.com/simdjson/simdjson
- **快速非加密哈希**：foldhash 0.2.0 文档与上游基准（Apple M2 字符串 hash-only 约 2–6× SipHash，自带随机种子；项目已在 scene/render/gpu 文档可控映射中使用同款 `foldhash::quality::RandomState`，本 PR 继续用于失败关闭的内存内去重与读缓存）。https://github.com/orlp/foldhash ，https://docs.rs/foldhash/0.2.0/foldhash/
- **libdeflate / libdeflater 1.27.0**：项目已用于 `.fig` DEFLATE 解压与锁文件/本地缓存中的原生 C 库绑定；本 PR 只扩展其到 PDF FlateDecode 读路径，WASM 保持纯 Rust `miniz_oxide`。https://github.com/ebiggers/libdeflate
- **SIMD Base64**：Muła & Lemire, “Faster Base64 Encoding and Decoding Using AVX2 Instructions”, ACM TWEB 2018, arXiv:1704.00605；项目已有 `futureox_design_native_accel::canonical_base64_decode*`（NEON/AVX2/SSE2 + wasm simd128 + 标量 oracle），本 PR 将其接到剩余大型 image/font data-URI 解码点。
- **硬件 SHA-256**：项目 `design-native-accel` 的 ARMv8 Crypto / x86 SHA-NI 引擎（含 NIST/分块边界测试），参考 ARM ACLE 与 Intel SHA Extensions；只替换一次性大输入摘要（≥1024 字节 data URI、字体子集、导出缓存键），小输入仍保留 `sha2` 内联路径。
- **IEEE CRC-32 / Adler-32**：zlib `crc32.c` 的 slicing-by-8 查表与 `adler32.c` 的 NMAX=5552 延迟取模算法；公开算法参考 https://github.com/madler/zlib/blob/develop/crc32.c 与 https://github.com/madler/zlib/blob/develop/adler32.c 。
- **XXH64（Zstd 内容校验和）**：RFC 8878 §3.1.1 规定的内容校验和为 XXH64 低 32 位；按 xxHash 规范（https://github.com/Cyan4973/xxHash/blob/dev/doc/xxhash_spec.md ）把 64 位状态拆成两个 32 位无符号字与 16 位分肢乘法，避免逐字节 `BigInt` 分配。
- **评估但未纳入默认路径**：`zstd-rs`/`zstddec`/`pure-xxhash`（当前无锁文件/本地缓存依赖，或改变压缩写入字节契约）、`zune-png`（需要真实打包与色彩配置回归矩阵）、`robust`/`rstar`/`spade`/`kurbo`/`lyon`（不在锁文件/缓存，且会改变布尔/路径容差与输出拓扑）、`taffy`/`fontdb`/`subsetter`（语义与现有精确契约不兼容）、V8 `JSON.stringify` 无 replacer 投影（需重写文档压缩编码器，风险另评）、QuickJS ArrayBuffer 二进制桥（需改插件宿主协议，列为后续高价值项）。

## 2. 已落地改动

| # | 变更 | 文件/入口 | 外部库/算法 | 回归与精确性 |
| --- | --- | --- | --- | --- |
| 1 | 格式解析器的 SIMD 扫描 | `design-formats/src/fig.rs`（Kiwi NUL 终止字符串）、`pdf.rs`（`%PDF-`/`startxref`/`endstream`）、`sketch/archive.rs`（ZIP EOCD/ZIP64） | `memchr 2.8.3`（`memchr`/`memmem::find`/`rfind_iter`），`simdutf8 0.1.5`（Kiwi 字符串 UTF-8 验证） | 错误值/错误字符串与拒绝集合不变；无 unsafe；原有全部格式测试通过；Kiwi 字符串先以向量化 NUL 查找定位，再以 simdutf8 验证后一次 `to_owned`，不改变任何字节 |
| 2 | PDF FlateDecode 原生解压 | `design-formats/src/pdf.rs::inflate_zlib_bounded`；`pdf-interop` feature 启用原生可选 `libdeflater` | `libdeflater 1.27.0` 原生解压，WASM 继续 `miniz_oxide` | 保持 64 MiB 上限、倍增缓冲循环、截断/畸形/超限统一 `"pdf flate stream decompression failed"`；新增与 `miniz_oxide` 的逐字节 oracle、截断、错误 Adler-32、尾随垃圾、精确上限边界测试 |
| 3 | 读缓存哈希器 | `design-model/src/read_cache.rs` | `foldhash::quality::RandomState`（随机种子，已是项目依赖） | 仅替换哈希函数；保留完整键比较、冲突处理、淘汰顺序与容量/字节统计；读缓存 4 项测试与既有碰撞测试通过 |
| 4 | 补全 SIMD Base64 大输入接线 | `design-kernel/src/data_uri.rs`（新增无 trim 的 `decode_base64_exact`）、`scene.rs`、`paint.rs`、`navigation_image.rs`、`interop_resources.rs`、`pdf_export.rs`、`interop/sketch_export.rs`、`design-model/src/image_rows.rs` | 既有 `canonical_base64_decode` SIMD（NEON/AVX2/SSE2/wasm simd128） | 仅对规范填充输入走 SIMD，其余（含空白/非规范填充/非法字符）回退 `base64::STANDARD.decode`，接受集合和错误类型与原来一致；未引入 trim；`data_uri` 新增精确空白拒绝对拍测试；`image_rows` 全部 10 项测试通过 |
| 5 | 剩余大型 SHA-256 走硬件引擎 | `design-kernel/src/scene.rs`（验证摘要/重复图 URI 键）、`fig/export.rs`（图片键与 brush 增量流）、`interop/sketch_export.rs`（导出缓存键）、`pdf_subset.rs`（字体子集标签） | `futureox_design_native_accel::sha256_digest` / `Sha256Stream`（ARMv8 Crypto / SHA-NI / C11 回退 / wasm `sha2`） | FIPS 180-4 输出与原 `sha2` 逐字节一致，仅大输入路径切换；已有硬件向量/分块边界测试覆盖；字体子集标签与导出缓存键不变 |
| 6 | 大 JSON 去重索引快速哈希与 128 位指纹 | `design-runtime/src/large_json.rs`（`short_names`、`keys`、`fragment_keys`、`KeyFingerprint`） | `foldhash 0.2.0` 随机种子（quality 双状态拼 128 位指纹），替换每字段 `sha2`+SipHash | 只影响内存内重复键检测；碰撞只会误拒（fail-closed），绝不接纳重复/损坏文档；`FragmentKeyBudget` 计数不变；29 项 large_json/fragment 测试通过 |
| 7 | TS 共享校验和算法 | `frontend/design-client/src/shared/checksums.ts`，`animation-export.ts` 与 `import-fig-archive.ts` 复用共享 CRC | IEEE CRC-32 slicing-by-8 查表（zlib/Intel 算法），Adler-32 zlib NMAX=5552 延迟取模；无新依赖 | 所有长度 0–130、跨 5552 边界（5551/5552/5553/11111/12000）、随机缓冲区与 97 字节分块链式 CRC 逐位对拍标量参考；既有 PNG/ZIP/FIG/动画导出测试通过 |
| 8 | FIG Zstd 校验和 32 位对实现 + 声明长度帧单次写入 | `frontend/design-client/src/import-fig-zstd.ts`（`xxh64Low32` 重写、`decompressFigZstd` 预分配 declared 输出） | XXH64 规范（RFC 8878 内容校验和）；纯 32 位无符号对 + 16 位分肢乘法替代逐字节 `BigInt`；声明的帧长度直接写入单一 `Uint8Array`，去除 `chunk.slice()`+二次合并 | 保留原有 BigInt 参考作为逐位 oracle，覆盖 0–16300 长度的全部尾部/32 字节条带；checksum 不匹配/多帧/skippable/截断/超限测试保持；不改变任何输出字节或校验规则 |

## 3. 验证记录（实际执行）

- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-formats --lib`：39 passed / 0 failed（含新增 PDF 原生/回退对拍、截断/超限测试）
- `cargo test ... -p futureox-design-model --lib`：36 passed / 0 failed（含 `image_rows` 10 项、`read_cache` 4 项）
- `cargo test ... -p futureox-design-runtime --lib`：58 passed / 0 failed（含 29 项 large_json/fragment 测试）
- `cargo test ... -p futureox-design-runtime --lib capacity::`：6 passed
- `cargo test ... -p futureox-design-native-accel --lib`：84 passed（既有硬件 SHA/Base64/NEON 用例；本 PR 未新增该 crate 改动）
- `cargo test ... -p futureox-design-kernel --lib data_uri`：3 passed；`--lib pdf_subset`：3 passed；`--lib duplicate_invalid_image_uri`：1 passed
- WASM 独立构建（`--locked --offline --profile desktop-dev --target wasm32-unknown-unknown`）：`design-formats --lib --no-default-features --features pdf-interop`、`design-formats --lib`（默认 features）、`design-model --lib`、`design-runtime --lib`、`design-kernel --lib` 全部通过
- `bun run --cwd frontend/design-client test src/import-fig-zstd.test.ts src/shared/checksums.test.ts src/png-rgba.test.ts`：20 passed；`src/import-fig-archive.test.ts` 等 9 个 FIG/PNG/校验和测试文件共 178 passed / 2 failed / 2 skipped；2 个失败均在 `import-fig-fidelity.test.ts`，原因是隔离 worktree 内 LFS 夹具 `testing/fixtures/user-regression-20261109/117.sketch` 仍为 132 字节 Git LFS pointer（主目录同样未拉取），在 `zip` 解析阶段报 `Could not find EOCD`，与本次改动无关
- `bun run --cwd frontend/design-client typecheck`：通过（`tsc --noEmit` 无输出）
- `bun run --cwd frontend/design-client test src/animation-4448.test.ts src/plugins/rich-host/plugin-host.test.ts`：107 passed / 0 failed
- `bun run --cwd frontend/design-mcp test`：249 passed / 0 failed
- `node scripts/check-repo-contracts.mjs`：0 violations；`node scripts/check-native-memory-safety.mjs`：PASSED（address, undefined）
- `node scripts/check-ratchets.mjs`：既有 21 项基线违规（与 `origin/main` 一致；本 PR 未新增规则类型）；`git diff --check` 无输出

**未运行/不声称**：未在真实 Electron 窗口、Windows/Linux/Android/iOS 实机或真实 GPU 上做整机帧时验收；本 PR 改动为纯 CPU/解析/校验和路径，不涉及着色器、GPU 像素输出或文档格式写入字节（PDF/PNG/FIG 压缩写入编码器保持不变）。本机高负载下未把微基准数字外推为产品帧率收益。
