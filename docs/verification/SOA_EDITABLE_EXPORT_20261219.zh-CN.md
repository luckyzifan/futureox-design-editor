# 空间索引、AI 编辑和可编辑文件交付

基线为 `main` 的 `edafa9229`。测试设备为 macOS 26.3、Apple M2 Pro、Node 24.12.0、Electron 44.7.0。前端使用本次从 Rust 源码重新构建的 desktop-dev SIMD128 WASM。不同测试组有重叠，结果分开报告。

## 面向 AI 的工作流

1. 用 `design_node_find` 的 `params.regions` 指定 1–32 个矩形。区域按世界坐标解释，包含接触边界，命中多个区域也只返回一次。结果遵守原有页面、子树、可见性、锁定和分页规则。它查询的是 `node.get` 的世界包围盒，无法用来判断某个像素是否真的可见。
2. 根据命中的图层标识，通过共享操作注册表执行 `design_batch_apply`，再读一次 `design_document_get`。文档标识、会话和版本应来自当前编辑器。
3. 使用 `design_document_exportFiles` 请求 `["fd","sketch","fig"]` 中的一到三种。一次调用只使用一份已提交快照。桌面文件 Worker 负责编码，MCP 一次性发布整组本地资源。调用者不提供磁盘路径。传输总预算为 32 MiB，含 64 KiB 封装预留及 base64 的开销。
4. 保留 FD 原件。Sketch 和严格 FIG 编码会报告格式限制。遇到过期版本、格式不支持、取消、权限不足或超限，不能交付部分文件。

完整参数见 [MCP 操作示例](../ELECTRON_LOCAL_MCP.zh-CN.md) 和 [工具目录](../../frontend/design-mcp/README.md)。

## 数据与计算路径

| 能力 | 本次修改和边界 |
|---|---|
| SoA 与写时复制 | 画布按 256 个绘制序号分块保存双精度边界。格网和大图层使用数字序号。局部更新只复制受影响的边界块和格网单元。多选手势使用世界矩阵与父逆矩阵各六列，保留原浮点运算顺序。Rust 两级空间索引把画板包围盒也改为连续列，先向外取整后 SIMD 粗筛，保留原有双精度判断 |
| 增量依赖 | AI 区域索引只缓存最近一次不可变快照。沿文档生产者证明的变更集更新尺寸行；祖先矩阵改变时，按子树传播世界坐标失效。结构变化、缺少证明或可变文档走完整构建。画布原有脏区、滤镜和遮罩依赖规则保留 |
| 二进制增量 | 本地 Graph 的普通用户和 AI 纯变换批次使用 FTD1。帧携带基本版本、UTF-8 ID 和六个小端 f64。只覆盖 4–4,096 项、保守编码上限 512 KiB 的批次。混合编辑、带特殊权限的操作和含负零的变换保留原通道。Rust 先完整解码，再调用同一原子事务，拒绝过期、截断、非法浮点和尾随字节 |
| GPU 驱动绘制 | 在已有纯色向量分箱能力之上，计算着色器按 16 × 16 区域生成可见列表和间接绘制参数。每个分箱独占屏幕区域，内部仍按绘制顺序着色。只有驱动证明底图已经清零时才允许跳过空分箱。新增缓冲计入原有预算 |
| WASM Threads | 仅针对 1–16 MiB 缩小像素预览的 Q12 整数还原。隔离环境、共享内存和至少 4 个逻辑处理器可用时，两个 Worker 用共享 WASM 内存和原子游标分块。等待两者结束并核对总字节数才发布。普通显示、HDR 和导出保留原规则 |
| CUDA | 独立编译特性与宿主运行开关共同控制原生 Q12 预览转换。仅面向 x86-64 Linux 或 Windows。临时结果在传输和同步成功后才覆盖接收缓冲。无 CUDA 的普通构建不需要 CUDA Toolkit |
| PGO、Zig | 新增独立 release 插桩和训练流程，补齐 Zig 的 ARM64 汇编调用分支检查。详见 [PGO 和 Zig 记录](NATIVE_PGO_AND_ZIG_20261219.zh-CN.md) |

### 已有能力与在途 PR

- 沿用主线的 [Rayon 与有界原生池](../../design-studio/crates/design-runtime/src/worker_pool.rs)、独立瓦片调度、[图像扫描线并行](../../design-studio/crates/design-color/src/scanline_parallel.rs)、[GPU 几何暂存缓冲](../../design-studio/crates/design-kernel/src/gpu/scratch.rs)、[持久化历史](../../design-studio/crates/design-kernel/src/snapshot.rs) 和 [mmap 场景归档索引](../../design-studio/crates/design-kernel/src/scene_store/archive.rs)。
- Rust 画板查询复用原有 AVX2、SSE2、NEON 和 WASM SIMD128 分派。仓库其他像素路径已有 AVX-512，未将所有查询声明为 AVX-512。
- [#4150](https://github.com/luckyzifan/futureox-design-editor/pull/4150) 中的顶点双区间、纹理池、原生局部瓦片编译和呈现策略不在本次差异中。[#4153](https://github.com/luckyzifan/futureox-design-editor/pull/4153) 的渲染准备变换协议与这里的编辑历史 FTD1 使用不同边界。

## 开关与验证

交互渲染实验默认关闭。前端构建可分别设置 `VITE_DESIGN_GPU_DRIVEN_BINS=1`、`VITE_DESIGN_WASM_THREADS=1`。原生 NVIDIA 候选需构建 `futureox-design-gpu` 的 `cuda-preview` 特性，另由宿主设置 `FUTUREOX_CUDA_PREVIEW=1`。文档与调用请求不能启用这些路径。

```sh
bun run --cwd frontend/design-client build:kernel:reuse
bun run --cwd frontend/design-client typecheck
bun run --cwd frontend/design-client test --maxWorkers=2 src/spatial-columns.test.ts src/selection-transform.test.ts src/automation/core.test.ts src/automation/mcp-e2e.test.ts src/kernel/transform-delta.test.ts src/kernel/gpu/preview-q12.test.ts
bun run --cwd frontend/design-mcp test
node --test frontend/design-desktop/test/automation-bridge.test.mjs
node frontend/design-client/scripts/check-indirect-bins.mjs
node frontend/design-client/scripts/build-q12-module.mjs --check
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel -p futureox-design-model -p futureox-design-native-accel --lib -- graph_api:: scene_hot_soa preview_q12 spatial_simd
cargo check --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib
```

- 客户端类型检查和同时启用两个新前端开关的 Vite 构建通过。35 个定向文件共 413 项通过。MCP 245 项、桌面自动化桥 18 项、Rust 定向 40 项通过。真实编解码器将同一版本的 FD、Sketch 和 FIG 重开，检查图层名、类型、坐标与尺寸。未用第三方 Sketch 或 Figma 应用打开。
- 隔离 Electron 窗口在 Apple Metal 3 上比较 113 × 75 的 RGBA32F 纹理。透明和非透明底图分别覆盖 64、4、33 个图形及无可见图形四种情况，合计 1,084,800 字节一致。共享内存的 Q12 对照使用两个 Node Worker，覆盖每对通道与 alpha 字节及末尾不足一块的输入。未测编辑器整机帧率。
- 另一次扩大范围的客户端检查发现 `editor-move-preview-reuse.test.ts` 的两项色标差异。原始基线可以复现。在隔离副本对 7 个文件做双向对照，未引入 [#4142](https://github.com/luckyzifan/futureox-design-editor/pull/4142) 时 66 项通过、2 项失败，叠加该 PR 三个相关文件后 68 项通过。本 PR 未复制该修复、修改断言或跳过该文件的测试注册。

## 空间索引的合成对照

Node 24.12.0，8,192 个图层，128 列，间距 32，边界宽高 20。复用场景已有的绘制序号表。四轮 ABBA，每组八个样本，下表为整批操作的耗时中位数。每次比较都检查命中数量，独立抽查命中的标识和顺序。

| 工作负载 | 基线 | 候选 |
|---|---:|---:|
| 40 次建立索引并查询 | 29.35 ms | 14.20 ms |
| 6,000 次 384 × 384 框选 | 161.65 ms | 38.25 ms |
| 350 次大范围查询 | 11.55 ms | 9.20 ms |
| 800 次同格局部更新 | 3.90 ms | 3.45 ms |
| 80,000 次 1 × 1 点查询 | 22.75 ms | 23.45 ms |

点查询在这组合成输入中略慢。以上数字只覆盖索引本身，不包含真实指针事件、Rust 编译、GPU 提交和物理显示。
