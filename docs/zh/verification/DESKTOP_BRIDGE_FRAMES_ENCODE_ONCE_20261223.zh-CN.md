# 桌面桥接帧只编码一次 · 2026-12-23

## 范围与基线

- 分支 `perf/desktop-bridge-frames-encode-once-1223`，基线 `origin/main` `50df0c5858726f0874ee99f36ed41edca607704d`；改动、测试与本文档在同一提交。
- 平台：macOS 26.3（arm64）、Apple M2 Pro（12 核：8 性能 + 4 能效）、16 GB，共享机器，测试与基准期间 load average 7–26；Node v26.0.0（V8 14.6.202.33-node.19，测试与基准都在它上面运行）、Bun 1.4.0（只作为任务运行器）。Electron 44.7.0 内嵌 Node 24.21.0，本次没有运行 Electron。
- 改动两处“把一行 JSON 交给流”的代码：
  - `frontend/design-desktop/src/native-render.mjs` 的 `enqueueRequest` 单帧分支：`frame`、`stats` 与小文档 `load` 命令写入 design-render 子进程的 stdin；
  - `frontend/design-desktop/src/automation-bridge.mjs` 的 `send`：本地自动化桥的回复写入 Unix domain socket。
- 分块上传路径（`loadChunk`）、背压、超时、错误处理、准入与全部预算常数未改。

## 改动

改动前两处都先拼出 `JSON.stringify(x) + '\n'` 字符串，用 `Buffer.byteLength` 量它，再把字符串交给 `write`。`Writable.write(string)` 在默认的 `decodeStrings` 下会再做一次 `Buffer.from(chunk, encoding)`（Node v24.21.0 `lib/internal/streams/writable.js`，`_write`，第 470–477 行）：

```js
    if (typeof chunk === 'string') {
      if (encoding === 'buffer') {
        throw new ERR_UNKNOWN_ENCODING(encoding);
      }
      if ((state[kState] & kDecodeStrings) !== 0) {
        chunk = Buffer.from(chunk, encoding);
        encoding = 'buffer';
      }
```

`writeOrBuffer`（第 550–551 行）在这之后才读 `chunk.length`。于是旧路径对整行分配并遍历了三次：`+ '\n'` 生成 cons 字符串，`Buffer.byteLength` 把它摊平（再分配并复制一整份），流里的 `Buffer.from` 第三次分配并编码。

改动后只编码一次：

1. `native-render.mjs`：

   ```js
   const json = `${JSON.stringify(command)}`
   bytes = Buffer.byteLength(json) + 1
   frame = Buffer.allocUnsafe(bytes)
   frame.write(json, 0, bytes - 1, 'utf8')
   frame[bytes - 1] = 10
   ```

   `bytes - 1 > MAX_FRAME_BYTES`、`pendingBytes` 记账与 `flush()` 里的 `stdin.write(request.frame, error => …)` 不变。`request.frame` 在单帧路径上由字符串变成 Buffer（分块路径本来就是 Buffer）；源码里 `.frame` 的唯一读者就是这一处写入，测试夹具都是 `JSON.parse(bytes.toString())`，没有断言依赖字符串表示。
2. `automation-bridge.mjs`：`json`、`size`、超限分支与 `socket.writableLength + size` 守卫不动，只把 ``socket.write(`${json}\n`)`` 换成持有相同字节的 Buffer（`size + 1` 字节，末尾 LF）。

### 与任务给出的写法的一处偏离

任务给出的写法是 `const json = JSON.stringify(command)`。`JSON.stringify` 在命令不可序列化时返回 `undefined`：默认的 frb1 协议下 `command` 总是对象，但旧的 json 协议下 `command === msg`。旧代码此时写出字符串 `"undefined\n"` 并记 10 字节；照字面写法，`Buffer.byteLength(undefined)` 会在预算检查之前抛 `ERR_INVALID_ARG_TYPE`。模板字符串 `${…}` 对字符串恒等（`` `${s}` === s ``，不复制），对 `undefined` 得到 `"undefined"`，字节与记账于是和旧代码逐项相同。有一个用例专门钉住这一点，反向对照里去掉 `${}` 只有该用例失败。

## 等价性

### 为什么字节与记账相同

- `Buffer.byteLength(json + '\n') === Buffer.byteLength(json) + 1`：`'\n'` 恰好 1 个 UTF-8 字节，UTF-8 长度对字符串拼接可加。
- `Buffer.from(json + '\n', 'utf8')` 就是 `json` 的 UTF-8 字节后跟字节 10；`frame.write(json, 0, bytes - 1, 'utf8')` 的上限正好等于 `json` 的完整 UTF-8 长度，整串写入（返回 `bytes - 1`），再手工放 LF。
- `JSON.stringify` 自 ES2019 起把孤立代理项转义成 `\udXXX`，到达编码器的永远是合式的 UTF-16，两条路径不会出现替换字符上的差异。

### 仓库内差分用例（新增 7 项，都在既有测试文件里用既有夹具）

| 文件 | 覆盖 |
| --- | --- |
| `test/native-render-queue.test.mjs`（json 协议） | 11 条命令：ASCII、中文、emoji（合法代理对）、孤立代理项 `\ud800` 与 `\udbff`、控制字符 U+0000/0001/001F/007F、换行/制表/回车、引号与反斜杠、U+2028/2029/FEFF、空载荷（`''`、`{}`、`[]`、`null`、`-0`）；大小 0、64 KiB、1 MiB（两字节的 `é`）、1 MiB、9 MiB（中文）、8 MiB、16 MiB。每条断言 stdin 实际收到的字节等于 `Buffer.from(JSON.stringify(command) + '\n', 'utf8')`，`pending.bytes` 与 `pendingBytes` 等于 `Buffer.byteLength(JSON.stringify(command) + '\n')`，回复后回到 0 |
| 同上 | JSON 行恰好 64 MiB：通过，帧长 64 MiB + 1，记账 64 MiB + 1，字节等于旧表示；再多 1 字节 → `NATIVE_RENDER_TOO_LARGE`，第二帧同样大小 → `NATIVE_RENDER_BUSY`（96 MiB），两者都没有写入也没有记账 |
| 同上 | 不可序列化的命令仍写出 `undefined\n` 并记 10 字节 |
| `test/native-render-binary-queue.test.mjs`（默认 frb1） | 4 条带 `session`/`id` 的命令，最大 16 MiB，同样的字节与记账断言 |
| `test/automation-bridge.test.mjs` | 19 条回复：同样的字符类别，外加 `{}`、`[]`、`null`、`0`、`false`、`undefined`（键被丢弃）、`NaN`、`-0`，大小到 1 MiB 与 90 万个中文字符；每条写入的字节等于 `Buffer.from(JSON.stringify({ id, result }) + '\n', 'utf8')` |
| 同上 | 普通信封恰好 8 MiB 通过（帧长 8 MiB + 1），多 1 字节被替换成 `FRAME_TOO_LARGE` 错误行（字节等于旧表示）；`document.export` 的 32 MiB 信封同样两个边界；`socket.writableLength + size` 恰好 40 MiB 仍然写入、多 1 字节销毁连接 |
| `test/automation-bridge-socket.test.mjs` | 真实 Unix domain socket：按字节分帧的客户端收到约 2.2 MB 的回复（多字节字符会被拆在两个 chunk 之间），字节等于 `Buffer.from(JSON.stringify({ id, result }) + '\n', 'utf8')` |

既有的 `MemorySocket` 夹具用 `JSON.parse(value)` 解析写入，对字符串与 Buffer 结果相同，不需要改任何既有断言；新用例比较时先把旧写法交出的字符串转成字节。

### 对照

- **正向对照**：把两个源文件换回基线内容跑这 12 个测试文件：119 项，118 通过 / 0 失败 / 1 跳过。新用例在旧代码上同样通过，说明它们是旧表示的差分 oracle，而不是只对新实现成立。
- **反向对照**：每次向新代码注入一处缺陷，跑受影响的测试文件，然后恢复并核对 SHA-256。

| 注入的缺陷 | 结果 |
| --- | --- |
| native-render：末尾 LF 写成 0 | 8 个文件合跑：没有 TAP 汇总，退出码 7。单跑 `native-render-queue`：第 1 个既有用例即失败（夹具的 `JSON.parse` 抛错，`writes` 为空），进程随后因未捕获异常中止 |
| native-render：`bytes` 不加 1 | 67 项：24 通过 / 43 失败 |
| native-render：`write` 少写 1 字节 | 67 项：25 通过 / 42 失败 |
| native-render：去掉 `${}` | 67 项：66 通过 / 1 失败，只有 `undefined` 用例 |
| automation-bridge：末尾 LF 写成 0 | 单跑内存文件：20 项，3 通过 / 17 失败（`Unexpected non-whitespace character after JSON`）；4 个文件合跑：真实 socket 用例等不到换行，退出码 7 |
| automation-bridge：少分配 1 字节 | 单跑内存文件：20 项，19 通过 / 1 失败——18 个既有用例全部通过（没有换行 `JSON.parse` 照样成功），只有字节 oracle 发现；4 个文件合跑退出码 7 |
| automation-bridge：`write` 少写 1 字节 | 52 项：22 通过 / 29 失败 |

## 性能

基准脚本不进仓库，要点如下，可以据此复现：

- **量什么**：只量“编码 + 写入”这一步的进程 CPU 时间（`process.cpuUsage()` 的 user + system）。旧：`frame = json + '\n'; bytes = Buffer.byteLength(frame); sink.write(frame, cb)`；新：`bytes = Buffer.byteLength(json) + 1`、`allocUnsafe`、`write`、LF、`sink.write(frame, cb)`。`JSON.stringify` 两侧相同，在计时窗口之外只做一次；旧路径的 cons 字符串每次写入重新拼出，摊平的成本确实落在窗口里。
- **怎么交替**：每轮先后顺序互换（旧新／新旧），共 40 轮，另加 3 轮预热。两种汇：`PassThrough`（没有系统调用）与真实管道（子进程 `node -e "process.stdin.resume()"` 的 stdin，与生产里的 `child.stdin` 同类）。两个窗口：同步（只包住这一步的调用）与到写入完成（到 `write` 回调触发，含内核分批取走整帧时本进程的开销）。每个窗口批量写入多次再取均值（64 KiB 200 次、1 MiB 24 次、8 MiB 4 次、16 MiB 2 次），空窗口的 `cpuUsage` 差值中位数是 0 µs。
- **机器是共享的，而且有负载**：两遍基准期间 load average 7.5–8.9。绝对值随负载明显波动，只看同一轮内两侧的比例；两遍独立运行（第一遍没有“混合”行）的结果并列给出。这些数字不是帧时间或输入延迟，也不包含子进程解析。

### 纯 ASCII 帧，真实管道（两遍的范围，每次写入）

| 帧 | 每窗口写入 | 同步 min 旧 → 新 | 同步 p50 旧 → 新 | 到写入完成 min 旧 → 新 | 到写入完成 p50 旧 → 新 |
| --- | --- | --- | --- | --- | --- |
| 64 KiB | 200 | 14 → 10 µs | 20 → 14–15 µs | 22.3–25.7 → 18.0–19.4 µs | 27.8–30.0 → 20.9 µs |
| 1 MiB | 24 | 188–200 → 110–112 µs | 202–303 → 116–117 µs | 309–397 → 210–215 µs | 330–426 → 223–237 µs |
| 8 MiB | 4 | 1.53 → 0.85 ms | 1.76–2.34 → 0.88 ms | 2.59–3.39 → 1.83–1.91 ms | 2.90–4.14 → 1.93–2.04 ms |
| 16 MiB | 2 | 4.48–4.58 → 1.70–1.71 ms | 4.84–5.21 → 1.75 ms | 6.87–7.29 → 3.84–3.87 ms | 7.45–7.62 → 4.06–4.07 ms |

同步 min 的比值（两遍）：64 KiB 1.40× / 1.40×，1 MiB 1.68× / 1.82×，8 MiB 1.79× / 1.80×，16 MiB 2.68× / 2.63×。到写入完成的 min 比值：64 KiB 1.43× / 1.15×，1 MiB 1.47× / 1.85×，8 MiB 1.41× / 1.78×，16 MiB 1.90× / 1.78×。

### 纯 ASCII 帧，`PassThrough`（两遍的范围）

| 帧 | 同步 min 旧 → 新 | 同步 p50 旧 → 新 |
| --- | --- | --- |
| 64 KiB | 13 → 8 µs | 15–16 → 10–11 µs |
| 1 MiB | 186 → 106 µs | 193–195 → 109–110 µs |
| 8 MiB | 1.50 → 0.84 ms | 1.57–1.60 → 0.87 ms |
| 16 MiB | 4.47–4.54 → 1.68 ms | 4.75–4.88 → 1.72–1.75 ms |

### 两字节字符串帧（第二遍新增“混合”行）

| 帧 | `PassThrough` 同步 min 旧 → 新 | 同步 p50 旧 → 新 | 管道到写入完成 min 旧 → 新 | 到写入完成 p50 旧 → 新 |
| --- | --- | --- | --- | --- |
| 1 MiB 全中文（两遍） | 1.16 → 1.08 ms | 1.24 → 1.11 ms | 1.25–1.29 → 1.21–1.22 ms | 1.29–1.34 → 1.24 ms |
| 16 MiB 全中文（两遍） | 19.6–19.8 → 17.5 ms | 20.2–20.3 → 17.7–17.8 ms | 21.4–21.8 → 19.6–19.7 ms | 22.1–22.9 → 19.9–20.0 ms |
| 1 MiB 99 ASCII + 1 中文（一遍） | 1.98 → 1.76 ms | 2.18 → 1.79 ms | 2.21 → 1.91 ms | 2.28 → 1.92 ms |
| 16 MiB 99 ASCII + 1 中文（一遍） | 32.1 → 28.3 ms | 35.4 → 28.7 ms | 33.0 → 30.8 ms | 33.6 → 31.1 ms |

四行两遍合计的比值范围：min 1.04–1.21×，p50 1.04–1.24×。

### 小帧（另跑一遍，到写入完成）

| 帧 | `PassThrough` min（p50）旧 → 新 | 真实管道 min（p50）旧 → 新 |
| --- | --- | --- |
| 192 B | 4.7 → 4.6 µs（5.6 → 5.7 µs） | 6.2 → 6.5 µs（7.2 → 7.1 µs） |
| 4 KiB | 6.4 → 5.7 µs（8.1 → 6.6 µs） | 7.3 → 7.9 µs（8.6 → 8.8 µs） |
| 16 KiB | 9.2 → 7.5 µs（11.1 → 9.5 µs） | 10.9 → 10.5 µs（12.4 → 11.5 µs） |

### 读法

- **交互帧持平**：一两百字节的 `frame`/`stats` 命令是最频繁的帧，两侧都是 5–7 µs，改动对它们没有可测影响；4 KiB 经真实管道同样持平（0.93–0.98×，噪声带内），16 KiB 省约 1–2 µs。这一组只跑了一遍。
- **纯 ASCII 大帧收益明确**：单帧 `load` 命令同步“编码 + 写入”的 CPU 时间 64 KiB 13–14 → 8–10 µs，1 MiB 186–200 → 106–112 µs，8 MiB 1.50–1.53 → 0.84–0.85 ms，16 MiB 4.47–4.58 → 1.68–1.71 ms（按 min 约低 29–38%、41–44%、44%、62–63%）。经真实管道到写入完成：16 MiB 6.9–7.3 → 3.8–3.9 ms，8 MiB 2.6–3.4 → 1.8–1.9 ms，1 MiB 309–397 → 210–215 µs；64 KiB 的 min 比值在两遍里是 1.43× 与 1.15×，落进噪声带。收益来自少掉的那一次整帧分配与复制。
- **含中文或 emoji 的帧收益小**：比值只有 1.04–1.24×，即 CPU 时间低 3–19%。字符串一旦含一个超出 Latin-1 的字符（哪怕 100 个字符里只有 1 个）就是两字节表示，V8 的 UTF-8 编码器成为主成本（混合内容约 2 ms/MiB），两条路径都要付，去掉的那一次复制只占这部分。

## 其它检查

| 命令 | 基线 | 分支 | 说明 |
| --- | --- | --- | --- |
| `node --test test/native-render-{admission,binary-queue,chunked-load,frame,lifecycle,queue,shm,tree-kill}.test.mjs test/automation-bridge{,-socket}.test.mjs test/automation-storage-bridge.test.mjs test/workspace-automation.test.mjs`（`frontend/design-desktop` 下） | 112 项：111 通过 / 0 失败 / 1 跳过 | 119 项：118 通过 / 0 失败 / 1 跳过 | 基线 112 个用例名全部保留，新增 7 个；跳过项相同（`trusted automation IPC persists only allowlisted preferences…`，需要 `FUTUREOX_BACKEND_TEST_BINARY`） |
| `node --test test/*.test.mjs`（234 个文件） | — | 1590 项：1558 通过 / 13 失败 / 2 取消 / 17 跳过，48.6 s | 本机禁止运行 cargo：PATH 去掉 cargo 后以 `--test-reporter=tap --test-concurrency=4` 运行。13 项失败与 2 项取消（共 15 个 `not ok`）全部在 5 个文件里：11 项因为没有构建 `futureox-design-agent`（含 2 项等不到 agent 而在 15 s 超时），4 项是发布清单用例、因为没有 `cargo`（`cargo tree failed`、`native_crate_not_in_graph`）；把这 5 个文件换回基线源码重跑，15 条 `not ok` 用例名逐项相同 |
| `bun run --cwd frontend/design-desktop build:host` | — | PASSED，206 个宿主模块 | — |
| `node scripts/check-repo-contracts.mjs` | — | PASSED，0 违规 | |
| `node scripts/check-ratchets.mjs` | — | PASSED，15 项 held or fell | 无计数上升 |
| `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` | — | 45/45 | |
| `bun run --cwd frontend/design-client test:render-contracts` | — | 132/132 | 本次改动不涉及 |
| `bun run --cwd frontend/design-mcp test` | — | 264/264 | 本次改动不涉及 |

## 未验证的范围

- **没有运行 Electron**：全部性能数字来自 Node v26.0.0（V8 14.6）上的合成微基准。Electron 44.7.0 内嵌的 Node 24.21.0 只通过阅读该标签下 `lib/internal/streams/writable.js` 的源码确认字符串解码行为，没有在那个版本上运行任何代码。
- **没有真实的 design-render 子进程、真实文档或 GUI 窗口**：管道另一端是一个只做 `stdin.resume()` 的 Node 子进程。单帧 `load` 在生产里只发生在文档 ≤ 16 MiB 且转义后 ≤ 64 MiB 时，真实文档的 ASCII/两字节构成没有采样。
- **不是帧时间或输入延迟**：只量主进程“编码 + 写入”这一步的 CPU 时间，不含 `JSON.stringify`、子进程读取与解析、GPU。也没有做真实 GPU / 实窗验收；本改动不涉及渲染。
- **收益范围有限**：一两百字节的交互帧持平；含任意非 Latin-1 字符的帧只有 1.04–1.24×。
- **机器共享且有负载**：绝对值随负载波动到 1.5–2×，只比较同一轮内两侧的比例。
- **全量桌面测试有 13 项环境性失败**（见上表），本机条件下无法让它们通过，也没有在基线上重跑整套 234 个文件，只重跑了失败所在的 5 个文件。
- 未在 Windows、Linux、x86 或 Bun/JSC 上运行；Windows 命名管道（`\\.\pipe\…`）上的 automation 回复写入未运行。

## 顺带量到、未改动

- 两字节字符串的 UTF-8 编码是这条路径剩下的主成本：16 MiB 的混合内容帧编码要 30 ms 量级，是同样大小纯 ASCII 帧（约 1.7 ms）的 18 倍。任何含中文或 emoji 的文档都落在这里。本改动没有触及它，也没有评估让文档字符串保持单字节表示是否可行。
