# 深度优化第二轮验证（2026-12-22）

基线：`origin/main` `2161cb784`（rebase 后；初建隔离 worktree 时为 `1dd19d480`）。
主机：macOS 15.5 / Darwin 24.5.0 arm64（Apple M4 16 GiB），Rust 1.99.1，Node v26.8.2 / Electron 44.7.0。宿主机同时运行多个编译和测试任务（load average 常高于 30），本文的墙钟数据只作为同一进程内交替配对的方向性记录，不是产品帧时结论。

## 1. 外部依据与候选来源

本轮继续处理上一轮只读调研中保留的高价值候选，不引入新依赖：

- **QuickJS ArrayBuffer 二进制桥**：`quickjs-emscripten-core` 的 `QuickJSContext.newArrayBuffer` / `getArrayBuffer` 已在本地依赖中提供零 JSON 编解码的 ArrayBuffer 传递能力（https://github.com/justjake/quickjs-emscripten ）。主机侧使用已有 `shared/encoding.ts` 的原生 `Uint8Array#toBase64` / `Uint8Array.fromBase64`（MDN：https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/toBase64 、https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/fromBase64 ），旧浏览器/Node 回退到分块 `btoa`/`atob`。上一轮对 QuickJS 宿主的本地调研测得旧 guest 侧逐字符 Base64 在 1 MiB 输入约 1.08 s、4 MiB 触发 `InternalError: out of memory`；本轮修复该失败模式并保留旧 guest 解码器的精确接受集合。
- **消除 `JSON.stringify` replacer 投影**：V8 官方博客 “How we made JSON.stringify more than twice as fast”（2025-08）明确说明传入 `replacer` 会关闭原生快速路径（https://v8.dev/blog/json-stringify ）；`fast-json-stringify` PR #906 采用先构造仅含声明字段的普通对象、再交给裸 `JSON.stringify` 的同源模式（https://github.com/fastify/fast-json-stringify/pull/906 ）。本仓库 `document-compact-json.mjs` 原本使用 WeakMap 模式标记 + 每键 replacer；本轮改为显式投影并保留原省略/验证/键序规则。
- **颜色管理按行并行**：`moxcms` 的 `TransformF32Executor` 是 `Send + Sync`（https://github.com/awxkee/moxcms ），且仓库已有 `design-color::scanline_parallel` 持久有界线程池（按性能核拓扑建池、小图保持串行、WASM 无工作线程）。`WorkingTransform::apply` 在 ICC/宽色域/Display-P3 等 CPU 颜色变换上按完整行带切分到互不重叠的 `&mut [f32]` 输出行，工作线程各自持有行/灰度暂存量，保持逐像素运算顺序不变。

## 2. 已落地改动

| # | 变更 | 文件/入口 | 依据/算法 | 精确性与验证 |
| --- | --- | --- | --- | --- |
| 1 | QuickJS 插件宿主二进制桥 | `frontend/design-client/src/plugins/rich-host/plugin-base64.ts`（新增）、`runtime.ts`、`session.ts`、`prelude.ts`、`plugin-binary-message.ts` | 新增隐藏 `__hostBinaryEncode/Decode/Image` 原生函数：宿主用 `getArrayBuffer` 取 guest 字节、原生 Base64 编码/解码后以 `newArrayBuffer` 返回；`figma.createImage` 直接传字节，`session.createImageBytes` 统一做 mime/hash/上限检查；`figma.ui.postMessage` 中的二进制经同一宿主编码路径。宿主侧解包消息改用共享 `base64ToBytes`。 | 规范 Base64 走迭代字符扫描 + 原生解码（避免大字符串正则栈溢出）；非规范 padding 位置/尾随位回退到旧 guest 逐字符语义，`plugin-base64.test.ts` 以旧解码器为 oracle 覆盖 128+ 长度、特殊 padding、非法字符与错误串。隐藏调用不改变 `hostCalls` 预算（Base64 不计数，`imageCreate` 与旧路径一样计 1 次），并保留关闭/替换检测与原有上限错误。 |
| 2 | 文档紧凑 JSON 显式投影 | `frontend/design-desktop/src/document-compact-json.mjs` | 移除 WeakMap + `JSON.stringify(value, replacer)`；按 `rootCompactMode`/`compactChildMode` 递归构造普通对象/数组，再调用一次裸 `JSON.stringify`。 | 保持字段顺序、省略默认值、`format` 的 FIG 条件、`layout` stops 保留、`__proto__` 自有属性、null 原型 raw 容器、`toJSON` 与原型校验、循环引用 `TypeError`；所有既有客户端/桌面测试通过，另以 HEAD 旧实现作为 oracle 差分 1000 份文档/编辑器/布局/分片输出逐字节一致。 |
| 3 | 颜色管理行带并行 | `design-studio/crates/design-color/src/image_color.rs`、`image_color_prepared_tests.rs` | `WorkingTransform::apply` 在达到 `scanline_parallel::worth` 阈值时按行切分 RGBA32F 输出，经 `run_bands` 在现有持久池并行；ICC RGB/Gray 变换每个 band 独立行/灰度 scratch，非 ICC 按行调用同一 `ToWorkingTransform`；小图/ForceSerial/WASM 保持原串行路径。 | 逐像素运算顺序、编码 P3 后处理、Gray alpha 保留与有限范围拒绝不变；新增 1024×256 大图在 sRGB/P3/Linear/Rec2020/Display-P3 ICC/Gray ICC 与 encoded-P3 设置下，串行（ForceSerial）与并行结果逐位 `to_bits` 相同；`design-model` 全量 36 项与 `image_rows` 10 项通过。 |

## 3. 验证记录（实际执行）

- `bun run --cwd frontend/design-client typecheck`：通过（`tsc --noEmit` 无输出）
- `bun run --cwd frontend/design-client test src/plugins/rich-host/plugin-base64.test.ts src/plugins/rich-host/plugin-binary-bridge.test.ts`：3 passed（4 MiB Base64 往返、旧 padding 语义、2 MiB `createImage`、1 MiB `postMessage` 二进制往返、空输入与错误码）
- `bun run --cwd frontend/design-client test src/plugins/rich-host/plugin-base64.test.ts src/plugins/rich-host/plugin-binary-bridge.test.ts src/plugins/rich-host/plugin-host-2168.test.ts src/plugins/rich-host/image-fill-copy.test.ts`：20 passed
- `bun run --cwd frontend/design-client test src/plugins/rich-host/plugin-host.test.ts`：101 passed
- `bun run --cwd frontend/design-client test src/document-compact-json.test.ts src/paged-projection.test.ts`：16 passed
- `node --test frontend/design-desktop/test/compact-json-projection.test.mjs frontend/design-desktop/test/compact-paint-wire.test.mjs frontend/design-desktop/test/resident-document-codec.test.mjs frontend/design-desktop/test/document-json.test.mjs`：12 passed
- `node --test frontend/design-desktop/test/workspace-sqlite-worker.test.mjs frontend/design-desktop/test/transport-and-capacity-fastpath.test.mjs frontend/design-desktop/test/async-error-hardening.test.mjs`：20 passed
- `bun run --cwd frontend/design-mcp test`：249 passed / 0 failed
- `cargo test --locked --offline --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-color --lib`：81 passed / 0 failed
- `cargo test ... -p futureox-design-model --lib`：36 passed / 0 failed（含 `image_rows` 10 项）
- WASM 检查（`--target wasm32-unknown-unknown --profile desktop-dev`）：`design-color --lib`、`design-model --lib` 通过
- `node scripts/check-repo-contracts.mjs`：0 violations；`node scripts/check-native-memory-safety.mjs`：PASSED（address, undefined）
- `node scripts/check-ratchets.mjs`：与当前 `origin/main` 基线相同的 21 项既有违规（未新增规则类型）
- 差分验证：临时脚本对 `document-compact-json.mjs` 的 HEAD 版本与本轮投影版本运行 300 document + 300 editor + 200 layout + 200 editor-part 随机文档，输出字符串/异常完全一致（0 差异）
- 配对墙钟（Node 26，10k 节点合成文档 2,591,243 字节，同一进程交替运行 9 轮，高负载主机）：`serializeDocumentJson` 中位 600.0 ms → 306.4 ms；`serializeEditorDocument` 403.1 ms → 150.9 ms；两次输出逐字节相同；仅作方向性记录

**未运行/不声称**：未在真实 Electron 窗口、Windows/Linux/Android/iOS 实机或真实 GPU 上做验收；`zig` 未安装，未运行原生 C/C++ 交叉编译脚本（本次未修改 C/C++ 代码）；本机高负载下的墙钟数字不外推为产品帧率或启动时间。
