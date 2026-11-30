# 2026-11-30 交互位姿终端端口不再克隆 FGSC

关联故障：[#893](https://github.com/luckyzifan/futureox-design-editor/issues/893)。主进程 `MessagePortMain` 不能把 `ArrayBuffer` 放进转移列表，而且会先把整条消息序列化再抛 `TypeError`。#1380 用 1 字节探测避开了那次被丢掉的序列化，但主进程到渲染进程的 FGSC 拷贝还在。

本提交让桌面交互车道在渲染进程里的准备 worker 上编译，再用进程内 `MessagePort` 把精确缓冲移交给持有 WebGPU 的渲染 worker。拒绝 `ArrayBuffer` 转移的端口不再把载荷放进 `postMessage`；同一进程里改写入共享内存，发送端精确缓冲被分离。FGSC 几何格式、资源确认和准备队列上限没有改。

没有把编译挪到 GPU 线程。2.5 秒的 8 MiB 结构化克隆里，91% 的样本落在 libc 的 128 字节向量拷贝；进程内转移的中位时间是 0.02 ms 量级。编译留在准备 worker，渲染 worker 在等待期间仍能接收更新的输入。

## 环境

| 项 | 值 |
| --- | --- |
| 基线 | `91d59264b3f068030d8f5af3e4d7d186e924e078` |
| 机器 | Linux x64，内核 6.12.113+，Node v22.23.4，rustc 1.99.1 |
| 本机内存策略 | `DOCUMENT_BYTE_LIMIT` = 536870912 |
| GPU | `/dev/dri` 不存在 |

重跑拷贝计时：`node frontend/design-desktop/scripts/measure-pose-terminal-copy.mjs`。原生位姿包：在 `design-studio` 用 release 构建并运行 `benchmark_pose_packet`（本机链接需要 `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`）。火焰图见 [pose-terminal-copy-flame.svg](pose-terminal-copy-flame.svg)。

## 拷贝大小和延迟

去掉第一次之后的 10 次。结构化克隆代表 `MessagePortMain` 的载荷拷贝。转移后发送端 `byteLength` 为 0。

| 载荷 | 结构化克隆中位 / p95 | 共享内存写入中位 | 进程内转移中位 |
| --- | --- | --- | --- |
| 256 KiB | 0.294 / 0.425 ms | 0.059 ms | 0.022 ms |
| 1 MiB | 1.559 / 1.780 ms | 0.059 ms | 0.013 ms |
| 8 MiB | 1.206 / 6.508 ms | 0.485 ms | 0.019 ms |
| 10 MiB | 4.162 / 16.018 ms | 0.612 ms | 0.021 ms |

拒绝转移的端口实际发出的描述只有约 75 字节，不包含 FGSC。256 KiB 包的测试断言这条消息的 JSON 短于 512 字节，共享视图的首尾字节与源相同，源 `byteLength` 为 0。

8 MiB 结构化克隆，2.5 秒，2402 个样本：2187（91.0%）在 libc 128 字节向量拷贝循环，117 在同一 libc 的其它地址，98 在 libc 之外。

## 原生位姿包和 CPU 像素

`benchmark_pose_packet`，每板 400 个椭圆，共 1604 个节点，1440×1030、缩放 0.8 的整页包。release，rustc 1.99.1。这是 CPU 编译和 CPU `render_png`，不是 WebGPU 呈现。

| 观测 | 结果 |
| --- | --- |
| 原始 FGSC | 4,724,645 字节；首次请求 81.20 ms；编译 63.15 ms；编码 18.00 ms |
| 同一原始包的结构化克隆 | 中位 2.465 ms，p95 4.667 ms |
| 同一原始包的进程内转移 | 中位 0.035 ms；发送端缓冲已分离 |
| 拖动包（曲线已确认） | 线上 1,271,480 字节；7 次拖动请求中位 38.00 ms（阶段编译中位 19.97 ms，编码中位 17.12 ms） |
| Unix 管道拷贝 | 原始包中位 0.850 ms；已确认拖动包中位 0.178 ms |
| CPU 像素 | 位姿前 160×120 `render_png` 14.46 ms；位姿后 14.71 ms，PNG 10,031 字节，与位姿前不同；撤销后与位姿前一致 |

160×120 的 CPU 栅格和 1440×1030 的 FGSC 不是同一帧。这里的“位姿到像素”只证明这次 CPU 栅格跟着位姿变了，不证明 WebGPU 呈现或屏幕扫描。

在这组 1604 节点上，原生编译比 4.7 MB 结构化克隆大一个数量级。去掉 Electron 拷贝消除的是额外缓冲和它的尾延迟，不是编译本身。渲染进程内 WASM 编译同一夹具的时间没有测。

## 测试

| 命令 | 结果 |
| --- | --- |
| `node --test frontend/design-desktop/test/preparation.test.mjs` | 13 通过，退出码 0 |
| `frontend/design-client` 里对 `src/kernel/preparation-channel.test.ts` 关闭 `setupFiles` 后跑 vitest | 14 通过，退出码 0。默认 setup 要读尚未构建的 WASM，所以这次没有用它 |

交互编译走进程内端口时，宿主端口看不到 `compile_gpu_packet`；8 KiB 缓冲转移后发送端 `byteLength` 为 0。`host_fonts_v1` 仍走宿主，字体 JSON 再交给位姿 worker。能转移的 `MessageChannel` 仍直接移交精确缓冲。池化子视图的底层缓冲留在发送端。非二进制回复不带转移列表。

超限 codec 用例在本机不能分配一条 512 MiB 的字符串（V8 `Invalid string length`）。测试改为用多段 1 MiB 字符串越过同一限额，codec 仍拒绝。

## 未运行

| 项 | 状态 |
| --- | --- |
| Electron 主进程到渲染进程的实机端口 | NOT_RUN。没有启动 Electron。结论来自 Electron 44.7.0 的 `MessagePort::PostMessage`：先 `SerializeV8Value`，再只接受 `MessagePort` |
| macOS、Metal、官方 Figma 桌面 | NOT_RUN |
| 硬件 WebGPU、软件 WebGPU、GUI 帧 | NOT_RUN。无 `/dev/dri` |
| wasm32 与原生包逐字节对照 | NOT_RUN |
| G2/G5 全矩阵、真实 117 | NOT_RUN |

桌面交互车道因此不再走原生 `derive_document_v1` 的进程内分叉。推导失败时仍使用原来的整份文档回退，再由渲染进程里的 Rust/WASM 准备 worker 编译。宿主字体目录仍由原生 `host_fonts_v1` 提供，并安装到位姿引擎。画布车道仍走原生准备。
