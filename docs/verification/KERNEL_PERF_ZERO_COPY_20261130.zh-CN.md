# 内核紧凑节点默认启用、流式 Zstd 解压、手绘零 JSON 拟合与补丁容错验证，2026-11-30

基线 `fa3eec5ad`（`origin/main`），隔离分支 `perf/compact-nodes-streaming-zstd-and-zero-copy-freehand`。本记录仅声明本次实际执行的 Rust 单元测试、WASM Release 构建、Vitest / Node 契约与 Node/WASM 基准实测结果。

## 环境与产物指纹

- 系统与硬件：macOS 26.3 (`darwin-arm64`)，Apple M2 Pro，16 GiB 内存。
- 工具链：`rustc 1.99.1`，`cargo 1.99.1`，`wasm-bindgen 0.2.130`，`node v24.12.0`，`bun 1.4.0`。
- 重建 Release WASM（`frontend/design-client/public/kernel/design_kernel_bg.wasm`）：`ef732fdb0cdac9040daf6a659508f45948c00d6bb7db5c56dc283cdb89240e17`。

## 改动范围与实测指标

1. **默认开启 `compact-node-vectors`（`thin-vec`）**：
   - `design-studio/crates/design-kernel/Cargo.toml` 将 `compact-node-vectors` 纳入 `default` features（并补齐 `font.rs` 3 处列表标记单测中的 `.into()` 类型转换），使每个 `Node` 中的 4 个低频冷集合字段（`guides`、`layout_grids`、`export_settings`、`text_runs`）从三字长 `Vec<T>` 缩减为单指针 `ThinVec<T>`（64 位平台每节点减少 `64 B`，`wasm32` 每节点减少 `32 B`；以 124,399 节点大文档计减少约 `7.59 MiB` 常驻结构体内联开销），序列化与渲染语义逐位不变。
2. **`.fig` 消息块单遍流式有界 Zstd 解压（`fig.rs:zstd_decompress_bounded`）**：
   - 替换原先从 `1 MiB` 起每次 `TargetTooSmall` 倍增重分配零填充缓冲并从头重跑 `decode_all` 的循环，改为 `ruzstd::decoding::StreamingDecoder` + `io::Read::take(limit + 1)` 单遍流式解压，严格保持 `256 MiB`（`RUSTSEC-2026-0344`）解压炸弹硬上限。
3. **高频手绘采样零 JSON 往返二进制 ABI（`freehand_packed`）**：
   - 新增 `freehand::fit_packed` 与 `#[wasm_bindgen] pub fn freehand_packed(triples: &[f64], tolerance: f64, pressure_tolerance: f64) -> Result<Vec<f64>, JsValue>`，前端 `fitFreehand` 复用单个 `Float64Array` 视图直接传递采样点并解包曲线控制点与压感宽度点，消除每次 `pointermove` 的 `JSON.stringify`、`serde_json` 编解码与 `JSON.parse`（保留 `freehand_json` 兼容入口）。
   - Node + Release WASM 同机实测（`2048` 采样点 × `200` 次迭代，含完整最小二乘 + Newton 三次贝塞尔拟合与压感简化）：
     - `freehand_json`：`882.47 ms`（单次 `4.412 ms`）
     - `freehand_packed`：`543.43 ms`（单次 `2.717 ms`），**端到端提速 `1.62×`**（单次节省 `1.695 ms`），且输出边数、顶点与 `widthProfile` 与 `freehand_json` 精确一致。
4. **修复 `document-patch.ts` 省略空 `fills` / `strokes` 时的空指针崩溃**：
   - `normalizePatchNode` 对 `n.fills` 与 `n.strokes` 判空兼容 Rust `#[serde(default)]` 最小文档，`FORMA_QUICK=1 bun run test:preview-materials` 验证 `precision-corpus.json` 中 `Managed rotated texture`、`MaterialQA-glass-neutral`、`MaterialQA-frost-1` 等用例不再抛出 `TypeError: Cannot read properties of undefined (reading 'some')`（`check-preview-materials.ts` 剩余的驻留瓦片读回长度断言问题已在 #1487 跟踪）。

## 执行命令与结果

```bash
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib fit_packed_matches_fit_json_bit_for_bit
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib streaming_zstd_decodes_single_pass_and_enforces_hard_limit
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib default_compact_node_vectors_shrink_cold_node_fields_to_pointer_size
(cd frontend/design-client && bun run build:kernel && bun run typecheck)
(cd frontend/design-client && ./node_modules/.bin/vitest run --maxWorkers=2 src/document-patch.test.ts src/freehand.test.ts && bun run test:render-contracts && bun run test:node-entries)
```

- 新增及关联 Rust 内核测试：**全部通过**。
- `bun run typecheck`：**通过（0 错误）**。
- `document-patch.test.ts`、`freehand.test.ts`、`test:render-contracts`（65/65）、`test:node-entries`（129/129）：**全部通过**。
- 未运行边界（`NOT_RUN`）：Linux / Windows 原生打包与完整 Electron GUI 回归在本分支标记为 `NOT_RUN`。
