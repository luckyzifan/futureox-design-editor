# Windows 内核 band 绘制与低层适配（2026-12-08）

本记录只证同一台 Windows 11 机器、同一夹具、`release` 示例程序上的结果：视口带绘制与字节 oracle、Windows 定位读/更换重试/并行度/内存探测的实现边界。它不是 Electron 端到端帧时间，也不是与基线提交的 A/B 对比，**不代表 macOS/Linux 或打包安装包**。

## 环境

- Windows 11（内核 10.0.22621）x64，i9-12900H（20 逻辑核），64 GiB 内存
- Rust 1.99.1（`rust-toolchain.toml`），`cargo run --release`（workspace release profile，Thin LTO），`CARGO_BUILD_JOBS=4`
- 夹具：`testing/fixtures/user-regression-20261109/117.sketch`，5,013,257 字节，SHA-256 前缀 `d494693eadf269e7`

## 源码

- 分支 `fix/windows-kernel-lowlevel-r5`，基于 `48cadb71`
- 提交：display-budget 缓存、band paint（含预取/有界 dirty/测试）、scene-store 独立句柄、storage replace 重试与长路径、统一并行度、Windows 内存探测

## 测试

| 命令 | 结果 |
| --- | --- |
| `cargo check -p futureox-design-kernel --all-targets` | 通过 |
| `cargo test -p futureox-design-kernel --lib capacity::tests` | 6 passed |
| `cargo test -p futureox-design-kernel --lib scene_store::tests` | 18 passed, 1 ignored |
| `cargo test -p futureox-design-kernel --test tiled_renderer` | 35 passed |
| `cargo test -p futureox-design-desktop-backend --lib storage` | 10 passed, 1 ignored |
| `node scripts/check-repo-contracts.mjs` | 0 violations |

## 基准

### 1. 整数平移（opt-in tiled display，字节 oracle）

```
PAN_REUSE_117=1 PAN_TILED_DISPLAY=1 PAN_REUSE_FILE=<117.sketch> \
  cargo run --release -p futureox-design-kernel --example pan_reuse_117
```

| 指标 | 结果 |
| --- | --- |
| 每步 shift 与未保留全帧逐字节比对 | 通过（任一差异会 panic） |
| shift mean / p95 / max | 100.95 / 199.83 / 205.38 ms |
| full mean / p95 / max | 445.39 / 488.25 / 496.28 ms |
| mean ratio（full ÷ shift） | **4.41x** |

前 5 步 shift 约 160–205 ms，第 6 步后降到 15–75 ms（预热与 dirty 收敛过程），本记录保留全部步进值，不取最优步。

### 2. 全帧 present 与 band 合成

```
CPU_PRESENT_117=1 CPU_PRESENT_SKETCH=<117.sketch> \
  cargo run --release -p futureox-design-kernel --example cpu_present_117
```

| 指标 | 结果 |
| --- | --- |
| 全帧 `full_ms` | 384.4 ms（sha256 `da22dc62…`） |
| serial bands | 2101.4 ms，differ_bytes=0，max_channel=0 |
| parallel bands | 1196.9 ms，differ_bytes=0，max_channel=0 |
| parallel vs serial bands | 1.756x |
| parallel bands vs full | 0.321x（此示例把整板拆成 band 重画，比整帧慢） |

band 路径的收益在增量平移（上表 4.41x），不是把整帧替换为 band 重画；本记录不把 0.321x 包装成加速。

## 未验证 / 边界

- 未运行 Electron 宿主、WebGPU/GPU 帧或打包产物；数值是原生 CPU 示例时间。
- 未做与 `48cadb71` 基线的同机 A/B；`pan_reuse_117` 的对照是同一代码内的未保留全帧。
- Windows 内存探测只验证返回正可用字节并落在预算边界内；宿主机注入仍优先。
- scene-store 并行读与 storage 重试只覆盖单元测试路径，未在真实大文件/杀软占用下压测。