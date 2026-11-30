# 桌面端超大 `.fig` 运行时编解码、原生曲线缓冲与关闭竞态修复验证（2026-12-01）

## 1. 背景与定位范围

针对真实桌面端 Electron 44.7.0 + Apple Metal WebGPU 加载高密度与超多嵌入位图 `.fig` 设计稿（关联 `#1362`、`#1367`、`#1485`）的实窗回归验证，定位并消除以下四处运行时瓶颈与关闭竞态：

1. **原生 `design-prepare` 大文档解析区间曲线缓冲上限过窄（`#1367` 桌面实窗后续）**：
   - `design-studio/crates/design-kernel/src/gpu.rs` 中 `large_packet`（将聚合曲线存储缓冲上限从 `2_000_000` floats / `8 MiB` 放宽至 `8_000_000` floats / `32 MiB`，仍远低于 WebGPU 128 MiB 基线绑定上限）此前仅对 `native_source_storage()`、`interactive_effects` 或 `>514px` 视口开启；普通 `.fig` 导入走 `design-prepare` 进程准备 `514×514` 瓦片时误落回 WASM 级 `8 MiB` 上限，导致 `gold-preview.fig`（38,323 展开节点）首帧报 `GPU analytic interval program budget exceeded`。
   - 修复：在非 `wasm32` 目标（`cfg!(not(target_arch = "wasm32"))`）的原生 `design-prepare` 通道启用 `large_packet`，同时保持浏览器 WASM 目标的 `2_000_000` floats 预算及分块回退不变。

2. **桌面端后台 Worker 超大 JSON 整包序列化/反序列化导致 V8 Zone OOM 退出（`#1362` 桌面实窗后续）**：
   - `Figma Draw Playground (Community).fig`（原始归档 `79.5 MiB`、含 113 张位图，展开后文档 JSON 达 `231.4 MiB`）进入画布后：
     - `frontend/design-desktop/src/preparation-worker.mjs` 在 `load_document` 时对含 `231.4 MiB` 字符串参数的请求执行整包 `JSON.stringify(request)`，触发 V8 `JsonStringifier` C++ `Zone` 段内存耗尽（`FATAL ERROR: Zone Allocation failed - process out of memory`），导致主进程异常中止；
     - `frontend/design-desktop/src/workspace-sqlite-worker.mjs` 对超 4 MiB 文档执行全量 `TextDecoder` + `JSON.parse` 构建数百兆对象图；
     - `frontend/design-desktop/src/resident-document-codec.mjs` 在增量压缩路径先拼接超大 V8 `ConsString` 再调用 `deflateSync`；
     - `frontend/design-desktop/src/document-capacity.mjs` 的 `assertDocumentSerialization` 对每个对象分配临时 `Object.entries(...).filter(...)` 元组数组。
   - 修复：
     - `preparation-worker.mjs`：对 `>= 4 MiB` 的字符串参数采用 UTF-16 代理对边界安全的 64 KiB 分块流式编码直写预计算 `wireBytes` 大小的 `Buffer`；
     - `workspace-sqlite-worker.mjs`：对 `>= 4 MiB` 的 UTF-8 文档字节执行零对象图分配的 `isUtf8`（拒绝 BOM）+ RFC 8259 JSON 对象语法状态机校验并直接拼帧；
     - `resident-document-codec.mjs` + `document-codec-worker.mjs`：超过压缩阈值时直接向单块 `Buffer` 写入 UTF-8 字节后交由 `deflateSync` 压缩；
     - `document-capacity.mjs`：`assertDocumentSerialization` 改为基于 `Object.keys` 的零元组遍历。

3. **导入采纳后后台落盘尾段与窗口关闭竞态**：
   - `frontend/design-client/src/desktop-session.ts` 的 `replace()` 在调用 `onAdopted()` 切入画布后继续等待 `updateRecovery()` 完成超大工作区副本首次落盘；若在此非交互尾段收到窗口关闭请求，`requestClose()` 因 `this.active` 非空直接返回 `false` 拒绝关闭（而显式 `save()` 原生对话框期间拒绝关闭是预期契约）。
   - 修复：仅对 `replace()` 采纳后的后台 `updateRecovery()` 尾段标记 `postAdoptPersisting`，使 `requestClose()` 等待该尾段落盘完成后再进入正常关闭审批，同时保持显式 `save()` 期间同步拒绝关闭行为不变；并在 `automation-bridge.mjs` 发送状态前补充 `!window.webContents.isDestroyed()` 守卫。

## 2. 真实本地验证记录

### 2.1 真实 Electron 44.7.0 + Apple Metal WebGPU 端到端实测（Apple M2 Pro / macOS）

均使用只读原始测试夹具（前后校验 SHA-256 零改动），通过 `check-real-canvas-regression.mjs` 驱动真实桌面窗口、Rust `design-prepare`、SQLite sidecar 与 Metal WebGPU 瓦片管线：

| 夹具文件 | 输入字节 / SHA-256 前缀 | 展开节点 / 页数 | 结果 | 首帧 `detailReady` 耗时 | 渲染密度 / DPR | 画布截图 SHA-256 | 页面错误 |
| --- | --- | ---: | --- | ---: | --- | --- | ---: |
| `Figma Draw Playground (Community).fig` | `79,541,074` (`cae93e80a516...`) | `20,990` / `2` | **PASSED**（含干净退出） | `6,841 ms` | `density=2, dpr=2` | `8ed481e6dde91d637f957a548910bd145498a1ed7bcfc81b7dd29b481256c414` | `0` |
| `gold-preview.fig` | `550,091` (`8e54efe5f1e1...`) | `38,323` / `2` | **PASSED**（含干净退出） | `17,143 ms` | `density=2, dpr=2` | `dcaab5976f4ade3dd90ba30386b656192f8ad4689c34b59df165c57f9d0862ac` | `0` |
| `Figma-817-native-original.fig` | `399,005` (`5b49ec3664b5...`) | `9,403` / `4` | **PASSED**（全量 21 步交互） | `4,489 ms` | `density=2, dpr=2` | 见全步回归报告 | `0` |
| `117.sketch` | `7,943,407` (`d494693eadf2...`) | `752` / `1` | **PASSED**（全量 20 步交互+重开） | `1,954 ms` | `density=2, dpr=2` | 见全步回归报告 | `0` |

### 2.2 单元与契约回归测试

- `npm --prefix frontend/design-desktop run build:host`：通过。
- `node --test frontend/design-desktop/src/resident-document-codec.test.mjs frontend/design-desktop/test/workspace-sqlite-worker.test.mjs frontend/design-desktop/test/transport-and-capacity-fastpath.test.mjs frontend/design-desktop/test/preparation.test.mjs`：**27 / 27 通过**（含新增 `>4 MiB` 流式 JSON 对象校验测试与代理对跨 64 KiB 块边界编码一致性测试）。
- `cd frontend/design-client && npx tsc --noEmit && npx vitest run --maxWorkers=2 src/desktop-session.test.ts`：**71 / 71 通过**（含新增 `postAdoptPersisting` 关闭等待与显式 `save()` 否决回归测试）。
- `cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test gpu_interaction -- --test-threads=2`：通过。
