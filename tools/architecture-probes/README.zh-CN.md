# 跨语言性能与渲染精度验证

三轮初始对照的基线为 `306aebb022c0cd77d67704c163cef5ceb2fc6c18`。基线和候选均使用默认渲染策略，只有明确标注的实验单独开启。主分支的产品代码无需依赖这些脚本。

## 变更和边界

1. **构建与分帧**。将 [准备方法表](../../frontend/design-desktop/src/preparation-methods-v1.ts) 和 [FIG 备用缩略图](../../frontend/design-desktop/assets/branding/futureox-desgin-32.png) 纳入 [WASM 输入指纹](../../design-studio/scripts/build-web.py)。各自变化时，基线错误复用了同一键，候选改变了键。准备请求按含换行的 68 MiB 限额发送，恰好 71,303,168 字节的正文从一条超限行变成 68 个合法分块。前后各 1 字节的对照通过。SQLite 通道仍按正文计算 64 MiB。
2. **桌面响应**。[Sidecar](../../frontend/design-desktop/src/sidecar.mjs) 依据校验完成后的总长度选择解码线程。SQLite Worker 接管分块拼接、整包 JSON 解析和文档序列化。继续在主线程检查独立的分块信封、偏移和字节预算。等待解码时对 stdout 施加背压，同次读取的后续回执保持顺序。失败不能发布后续成功消息。
3. **原生传输**。后端和准备进程共用 [runtime 接收器](../../design-studio/crates/design-runtime/src/document_transport.rs)。借用 JSON 字段，直接解码进目标缓冲区，复用已存在的 C SIMD 规范 Base64 校验。保留每个进程的独立行上限、分块顺序、填充位和按到达量分配的约束。
4. **编辑快照**。在已认证且不可变的变换链上复用键顺序，保留普通对象、自有属性和冻结语义。相同的活动预览只有在当前编辑器、源快照和全部矩阵逐项吻合时才能复用。提交后回执失效。新变换仍需浅复制节点表，成本随节点数增长。负零和组件引用所有者保守地回到正常求解。
5. **GPU 与 CPU**。`VITE_DESIGN_SPARSE_VERTEX_UPLOAD=1` 仅允许显示路径在相同大小的顶点缓冲区上尝试分段写入。比较 IEEE 位模式，最多 8 段，过密或过碎时使用原单段写入。失败后丢弃镜像。读回、HDR 和软件参考不启用。`CORE_TILE_SERIAL_SCANLINES=1` 在多个原生瓦片工作线程已并行时，限制每个瓦片内的额外扫描线线程。两项都默认关闭。取消检查、采样、着色器和内存预算保持原样。
6. **格式与渲染模块**。[ZIP32 目录预检](../../design-studio/crates/design-kernel/src/interop/archive.rs) 由枚举与解压共用，继续拒绝超预算、伪造长度、重复路径和符号链接。FIG 改写只读取一次压缩包，原生导入直接移动已解压的图片缓冲区。将[后续图层的绘制依赖计算](../../frontend/design-client/src/kernel/gpu/suffix-demand.ts)移出渲染器，保留原导出接口。

## 本机对照结果

2026-12-11，macOS 26.3 arm64，Apple M2 Pro，16 GiB。Node 26.0.0，Bun 1.4.0，Rust 1.99.1，Electron 44.7.0。第一轮对照本地未改动的基线源代码，第二、三轮从同一提交导出源码后复测。三轮初测期间主线只更新了两份测试。之后主线合入 #2365 并引入 design-formats，以下三轮数字保留原测量范围。三轮均有其他编译任务运行，第三轮的系统负载相对较低，系统负载和内存压力明显波动。绝对耗时不宜跨规模、跨轮直接比较。

| 观测项 | 基线 | 候选 | 判读 |
| --- | ---: | ---: | --- |
| 外部 WASM 输入变化能否改变复用键 | 0 / 2 | 2 / 2 | 两个 Rust 源文件的正对照仍通过 |
| 恰好 68 MiB 请求的最大行长，含换行 | 71,303,169 B | 1,398,189 B | 候选 68 帧均在上限内 |
| 1 MiB 原始数据的 Base64 长度校验 | 1.726 ms | 0.250 ms | 41,472 组差分一致，仅计校验 |
| 首尾各改 1 个顶点字 | 4,194,304 B | 8 B | 1 次写入变为 2 次，独立硬件 WebGPU 画面一致 |
| 4 个瓦片并行时的合成扫描线任务 | 17.001 ms | 5.901 ms | 额外线程处理的行数从 1,536 降到 0，浮点位一致 |
| 原生 FIG 图片移交，合计 4 MiB | 2.855 ms | 0.004 ms | 8 份图片地址均保留，只计所有权交接 |

使用相同的 desktop-dev 和标准 SIMD 配置。基线从已验证的构建戳复用，候选重新构建，随后验证重复构建命中缓存。两版 WASM 的 SHA-256 前缀分别为 `1a060aa15c5d` 和 `d38bf7799f44`。36 份输出共 865,613 字节逐字节相同，合并后的 SHA-256 为 `1435d9331317cecc5318592e0bf174332113f86ae3d3d5ead74b1c7a386c5c82`。

硬件 WebGPU 两次运行都报告 `fallback=false`。对照画面与候选画面共比较每幅 16,384 字节，SHA-256 为 `e34cc7ad29500a40183ea7a3103ae9ba1b2c7d54c67e907eb687aaba28286e06`。

### 局部姿态发布

每格为同一进程中基线 → 候选的中位数，单位 ms。每个规模每版各测 16 次。节点表复制仍然是线性操作。重复数据只有在编辑器传递了当前活动快照、且回执完全匹配时才能复用。

| 节点数 | 第一轮 | 第二轮 | 第三轮 | 第三轮重复相同输入 |
| ---: | ---: | ---: | ---: | ---: |
| 3,000 | 7.49 → 5.27 | 3.63 → 0.94 | 2.46 → 0.92 | 2.53 → 0.016 |
| 20,000 | 447.75 → 127.26 | 126.35 → 38.77 | 37.36 → 8.90 | 34.36 → 0.024 |
| 40,000 | 84.69 → 25.78 | 494.57 → 150.48 | 76.71 → 21.01 | 81.56 → 0.024 |

### 响应解码的取舍

按完整响应长度选择路径。64 MiB 恰好为一帧，再增加 1 字节会分为 65 帧。每组每版各 6 次，单位 ms。最后一帧的同步调用测量从输入完整行到返回，文档可用时间则还包含等待和发布字符串。二者不能相加。

| 响应长度 | 轮次 | 最后一帧同步调用 | 最后一帧到文档可用 |
| --- | --- | ---: | ---: |
| 64 MiB | 1 | 0.21 → 6.80 | 1,815 → 2,403 |
| 64 MiB | 2 | 0.17 → 15.37 | 2,835 → 2,803 |
| 64 MiB | 3 | 0.07 → 0.84 | 891 → 782 |
| 64 MiB + 1 B | 1 | 1,384.51 → 7.57 | 2,241 → 3,179 |
| 64 MiB + 1 B | 2 | 1,033.51 → 1.86 | 1,454 → 1,852 |
| 64 MiB + 1 B | 3 | 684.31 → 2.09 | 1,128 → 1,053 |

**分块场景改善的是主线程响应性。** 从尾帧到文档可用的等待时间，前两轮分别增加约 42% 和 27%，第三轮缩短约 7%。第二、三轮进程 CPU 时间分别从 178.7 增至 234.7 ms、从 197.3 增至 250.2 ms。线程交接有额外成本，不能认定整体延迟有稳定改善。单帧两版都用 Worker，基线在微任务里开始派发，候选在收到完整行时直接发给 Worker 后等待。排队位置会影响同步调用的计时。这个实验包含合成的大字符串、真实 Worker 和替身子进程，不包括磁盘、Rust 处理、先前分块或实际窗口首帧，不能推断整次打开更快。

## 复测方式

在候选仓库根目录运行。需要与仓库匹配的客户端和桌面依赖、Rust 工具链和 wasm-bindgen。两个 Python 对照脚本从 Git 中读取基线源码，浅克隆需包含基线提交。所有文档负载均为合成输入。测试脚本不接受远程文档、执行策略或权限参数。

### 前后对照

`BASE` 指向已检出基线的本地仓库根目录，须有前端依赖。按 A、B、B、A 顺序成对运行，第一组预热丢弃。每行 measurements 的第一个对象是基线，第二个是候选。姿态每档 16 次，响应每档 6 次，时间为中位数。

```sh
node tools/architecture-probes/paired.mjs "$BASE" pose
node tools/architecture-probes/paired.mjs "$BASE" transport
python3 tools/architecture-probes/inputs.py
node tools/architecture-probes/bench.mjs framing
python3 tools/architecture-probes/scanners.py
python3 tools/architecture-probes/fig-images.py
```

- `publishMs` 在姿态测试中是调用变换生产函数的时间，`repeatMs` 是同一活动预览重复到达的时间。两者都不包括 React、GPU 或整次手势。
- 在响应测试中，`finalMs` 是最后一条已分帧数据交给 Sidecar 到调用返回的时间。`publishMs` 是已经得到回复后获取文档字符串的时间。`finalToPublishedMs` 覆盖从最后一条数据交给 Sidecar 到字符串可用的全部等待，包含 Worker 往返。它不含前序分块、读取磁盘或数据库查询。第二、三轮记录了同期进程 CPU 时间 `cpuMs`，包含主线程和 Worker。两侧都检查相同的 SHA-256。
- `scanners.py` 比较校验函数，不包含解码或文件 I/O。`fig-images.py` 比较 ZIP 解压之后的 8 份 512 KiB 图片移交，检查实际地址和内容。两者均丢弃预热后各取 12 个批次的中位数。

### 浮点、PNG、设备和并行验证

在基线和候选中分别用 `python3 design-studio/scripts/build-web.py --profile desktop-dev --if-stale` 构建对应内核。保持相同 profile、标准 SIMD 和工具链。

```sh
node tools/architecture-probes/precision.mjs \
  "$BASE/frontend/design-client/src/generated/design-kernel" \
  frontend/design-client/src/generated/design-kernel
node tools/architecture-probes/bench.mjs geometry
frontend/design-desktop/node_modules/.bin/electron tools/architecture-probes/electron-geometry.cjs
cargo run --offline --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-color --example nested_bands
```

- WASM 两个独立实例直接比较 36 组非空输出。三档缩放下覆盖解析、Figma 和软件光栅的 RGBA 和 PNG，以及带超白值的线性浮点、Display-P3 和 Rec.2100 PQ PNG。要求每个字节一致。
- Electron 探针使用临时本地配置和实际 WebGPU 设备。比较 4 MiB 顶点缓冲区的首尾变更，验证画面在编辑后确实改变，再对照两种上传方式的结果。它使用独立的双三角形场景，不代表完整编辑器交互验收。
- CPU 探针使用四个并行的 512 × 512 合成瓦片，比较内层扫描线调度开、关两种方式，逐个比较浮点通道的位模式。它不包含解析、布局或设备呈现。

## 本轮回归范围

- 仓库静态契约零违规，脚本入口 25 项、渲染契约 108 项、MCP 210 项、渲染器契约 55 项均通过，客户端 TypeScript 类型检查通过。桌面传输与容量相关测试、WASM 构建脚本测试均通过。MCP 在基线曾遇到一次环回连接重置，完整复跑通过，合入主线的测试隔离更新后再次通过。
- 新 WASM 运行的定向 Vitest 套件覆盖快照、历史补丁、组件、图像、图层边界与设备镜像。旧版的缩放测试把 4 → 3 当作小幅变化，且默认假定解析光栅不会进入高斯分带。修正测试输入后保留相机阈值内外、普通缓存命中和高斯重试可用性开、关的对照。测试等待实际 Worker 回执，产品取消阈值和超时未改动。9,403 节点的外部文件性能样例未提供，相关用例跳过。
- Chromium Headless Shell 153（Playwright 1243）上执行 `bun run --cwd frontend/design-client test:render-alignment`，默认和显式开启稀疏上传分别通过 89 项。每组 42 项 CPU 与 WebGPU/WebGL2 读回比较和 42 项显示比较的最大通道差为 0，另有 4 项缓存检查与 1 项棋盘格 UI 检查。高负载时曾超时。临时延长等待的诊断不计入通过结论，以上两组均使用原始脚本和产品的 30 秒超时。
- 未运行全量 Rust 工作区、完整编辑器连续手势、跨平台发布或签名验收。

## 正确性门槛

不要用单个微基准推广实验开关。除仓库契约和相关单测外，变更默认显示路径前还要按[拖拽帧预算门禁](../../docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md)检查真实窗口的帧间隔、松手收敛及像素哈希。跨平台收益需要分别测试。
