# 第二阶段画布并行与呈现

2026 年 12 月 19 日。基线为 `edafa9229`，实现为 `9117fb9e6` 和 `5926f3853`。六个实验均默认关闭。将表中单个开关设为字符串 `1` 可开展对照，取消设置或设为 `0` 即可恢复原路径。前端开关在构建时读取，原生开关由宿主在启动准备进程前设置。文档和渲染请求均无权修改策略。

## 范围与回退

| 开关 | 首批覆盖场景 | 限制与保护 |
|---|---|---|
| `VITE_DESIGN_DOUBLE_BUFFER_PRESENT` | 同倍率平移时，上一张位图已交给浏览器，Worker 可以在空出的画布上合成下一张 | 只增加一个在途位置。必须等前图确认和本图 GPU 完成，再发布下一张。过期预合成帧作废。预算不足时等确认，编辑、变焦、线性合成和终态质量请求不参与预合成 |
| `VITE_DESIGN_WORKER_OFFSCREEN_PRESENT` | 普通驻留 SDR 画布将 DOM 画布的控制权交给 Worker | 支持跨源隔离和共享内存时，每次挂接建立独立相机邮箱，过期平移进入原有合并队列。完整画面消息仍决定瓦片、覆盖层和确认。没有共享内存时沿用有序消息 |
| `FUTUREOX_PARALLEL_TILE_GEOMETRY` | 原生局部修补请求中，已有准备数据的独立叶节点填充程序用现有线程池并行生成 | 保留完整裁剪、相位、取消和原绘制顺序。至少 32 条准备记录、16 个待编译任务，最多 256 个任务，总边行工作估算上限 65,536。过滤遮罩、描边、效果和大范围候选。普通编译器继续处理未预编译的程序 |
| `VITE_DESIGN_PRESENTER_TEXTURE_POOL` | 单采样、整面覆盖写入的 RGBA8/BGRA8 呈现纹理及其绑定组 | 每个呈现器最多 8 项，字节上限取 16 MiB 和呈现预算的 1/16 中较小者。完成所属队列前缀后才允许复用。换新内容身份，空闲池先于必要分配让出预算 |
| `VITE_DESIGN_RESIDENT_VERTEX_BANKS` | 两组交替出现的显示顶点在已有 GPUBuffer 的两个区间内驻留 | 仅使用空余容量，单组至少 4 KiB 且不超过现有容量一半。按原始 32 位字比较，设备缓冲区重建或写入失败后失效。仍使用原有 Rust 绘制包传输格式 |
| `VITE_DESIGN_ADAPTIVE_TILE_BUDGET` | 根据已完成批次的每瓦片耗时预测后续成本，优先完成必需瓦片，再预取外围 | 只收紧宿主时间预算。可见工作保持优先，每个新调度帧保留推进机会。单个慢任务不能保证在帧期限内完成 |

两个呈现开关对应不同画布所有权。直连 Worker 的画布没有浏览器位图确认环节，因此不会在同一画布上叠加位图双缓冲。可分别对照。其余开关可独立启用。

## 本地硬件像素检查

平台为 macOS 26.3、Apple M2 Pro、Electron 44.7.0、WebGPU Apple Metal 3、BGRA8。使用 Node 24.12.0，安装客户端和桌面端依赖、准备客户端生成绑定后，在仓库根目录运行下列命令。

```sh
node frontend/design-client/scripts/check-present-pipeline.mjs
```

脚本使用临时用户目录和本地文件。独立 Worker 的原子位图路径使用独立 OffscreenCanvas，直连路径接收 DOM 画布的控制权。两种路径各跑默认和实验组，逐字节比较合成结果与确定性图案。实验组同时启用位图双缓冲、呈现器纹理池和顶点双区间。此脚本不采集用户文档。

| 检查对象 | 单组输入 | 默认结果 | 实验结果 |
|---|---|---|---|
| 原子位图 | 128 × 96，DPR 1，8 张平移位图 | 393,216 字节一致 | 393,216 字节一致 |
| Worker 直连画布 | 128 × 96，DPR 1，4 张后台纹理读回 | 196,608 字节一致 | 196,608 字节一致 |
| 同尺寸 SDR 纹理 | 释放后等队列完成，再申请 | 新纹理 | 复用原纹理 |
| 顶点缓冲区 | 现有 16 KiB，依次写入 A、B、A，每组 4 KiB | 写入 12,288 字节 | 写入 8,192 字节，三次读回正确 |

四组画面共比较 1,179,648 字节。顶点数字只表示此输入的写入量。这里没有测输入延时、GPU 耗时、实际显示帧率或整个编辑器吞吐量。直连检查覆盖实际画布移交和后台纹理，React 挂接、共享相机及请求合并另用定向测试覆盖。

## 定向检查

```sh
cargo test --locked --offline --profile desktop-dev -j 2 --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib -- gpu::warm::tests gpu::pose_area_warm_tests
cargo test --locked --offline --profile desktop-dev -j 2 --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib -- gpu:: preparation::tests --test-threads=2
bun run --cwd frontend/design-client typecheck
bun run --cwd frontend/design-client test:render-contracts
bun run --cwd frontend/design-client test:renderer-contracts
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs
bun run --cwd frontend/design-mcp test
```

- Rust 的两项串并行对照通过，扩大到内核 GPU 编译与准备进程模块后共 154 项通过，3 项独立基准按原设置忽略。局部修补使用 64 个椭圆与两块需求区域，候选并行准备 28 项，最终绘制包逐字节一致。首次对照只在两个独立会话的身份字段上发现差异。测试构建为两个独立冷编译器指定相同的模拟会话身份，仍比较完整包，不更改生产会话生成与校验。
- 17 个客户端定向 Vitest 文件共 240 项通过，1 项依赖外部 9,403 节点素材的计时用例跳过。客户端生成绑定复用了本机已有的 desktop-dev SIMD WASM，未用该产物证明新增原生并行路径。
- 额外启用双缓冲、纹理池、顶点驻留和自适应调度的配置下，20 个文件共 109 项通过。单独启用 Worker 直连后，5 个文件共 84 项通过、4 项依赖外部素材的用例跳过。各轮有重复用例，不能直接相加。
- 相机邮箱独立检查 3 项通过。渲染契约 125 项、渲染器契约 55 项、仓库入口与约束检查 45 项通过。
- Node 24.12.0 下 MCP 243 项通过。Node 26.0.0 下固定 PNG 编码字节断言失败，已在未修改的基线重现，本次未改动 MCP 编码。
- 未做 Windows、Linux、完整发布包、真实大文档和高刷新率实屏验收，未宣称 120/144/240 Hz 达标。启用前应将相同输入下的主线程回调、相机变化的 Worker 提交、物理呈现和松手到精确帧延迟分开记录，并单独核对导出、PNG、读回、HDR 和软件参考。
