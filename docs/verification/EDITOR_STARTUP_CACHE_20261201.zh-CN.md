# 编辑器冷启动、文件导入和跨重启缓存

2026-12-01 · macOS 26.3 arm64 · Apple M2 Pro · 16 GiB · Electron 44.7.0 · Metal WebGPU · 1280 × 820 · DPR 2。起点为上一轮性能分支的 `cf69e95f7775a0b9772b036df4bb4a6f8512db7e`，候选为包含本记录的代码。使用 Node 26.0.0、Bun 1.4.0 和 Rust 1.99.1。当前源码重建了 `desktop-dev` SQLite sidecar，内核源文件与起点一致，装配前校验并复用此前构建的 WASM、`design-prepare`、`design-render` 和本地代理。渲染器为 Vite production bundle。

## 修改

- Electron 窗口和后端健康检查重叠，插件扫描从建窗前移到后台。普通桌面首页先显示最近 48 条元数据，剩余条目延后读取。点继续编辑后才恢复最近正文，Finder 指定文件仍走原先的恢复和所有权检查。
- 版本化的构建资源允许缓存。WASM 编译复用已拥有的字节，图片缓存复用实际执行内核的摘要。小图片资源摘要在 Worker 内有界复用。桌面冷画布先调度当前视口，原有概览任务在空闲时补做。
- 常规 Sketch、PDF、SVG、SVGZ 和 JSON 在受限 Worker 完成导入和文档准备。SVG 的 Worker XML 解析器与现有图层转换共用同一条校验路径。原生 FD 的 ID 冲突检查使用 SQLite 头部元数据。
- 最近项目的 WebP 预览可跨进程保留，按工作区、文档、保存修订、内容摘要及渲染资源身份校验，预算为 8 条／8 MiB。复用预览时，当前文档的 WebGPU 细节帧仍独立完成。FIG 转换缓存按源内容与当前导入构建和字体身份校验，维持独立的 4 条／32 MiB 压缩预算和每份 24 MiB 展开上限。命中后仍分配新的文档身份并通过 TS 和 Rust 校验。
- 大型 Sketch 使用起点已有的本机索引和工作副本复用，原件哈希校验保留。

## 真实 Electron 文件矩阵

同一份隔离桌面配置关闭并重启。冷启动首页 DOM / 编辑器就绪为 2225 / 2863 ms，重启为 950 / 1577 ms。重启后首页列出项目，点继续编辑后加载原文档，实际解码并显示已保存 WebP 预览，预览显示后 2976 ms 达到 WebGPU 细节帧就绪。重新选择相同 FIG 文件时，记录了压缩转换缓存命中，并创建另一个独立的文档 ID。忽略这个新 ID 后，两份 FIG 文档的模型 SHA-256 都为 `d620b423b2f49a371806e9c4b38811471414a4a23fa2446bf51500c57ee73748`。

| 输入 | 节点 / 页 | 选文件至文档就绪 | 文档就绪后等待细节帧 |
| --- | ---: | ---: | ---: |
| `01有料素材.fig` 冷打开 | 9403 / 4 | 4140 ms | 11922 ms |
| `01有料素材.fig` 重启后转换缓存命中 | 9403 / 4 | 2142 ms | 5905 ms |
| `117.sketch` | 752 / 1 | 1905 ms | 1899 ms |
| `futureox-desgin.svg` | 6 / 1 | 877 ms | 5 ms |
| 同一 SVG 的 gzip 版本 | 6 / 1 | 381 ms | 108 ms |
| 单页矢量 PDF | 2 / 1 | 384 ms | 3 ms |
| `futureox-desgin.fd` 初开、重复导入 | 3 / 1 | 372 / 378 ms | 108 / 4 ms |
| 从已保存 FD 文档派生的原始 JSON | 3 / 1 | 372 ms | 106 ms |

228 MiB 的 `test.sketch` 通过实际文件输入进入原生大型源画布，索引对象数大于零。PNG 导入保持当前设计 ID，增加一个图层并进入 WebGPU 细节帧就绪。实际取回的带指纹 JS 为 `immutable`，入口 HTML 为 `no-store`。18 个运行阶段通过，原件哈希一致，页面错误为 0。表中耗时为同一构建的单次阶段观测，首个可见画面、文档就绪和完整 WebGPU 细节帧分别有不同的完成条件。

原始夹具的 SHA-256 为 `90eb4dc4d09b67cbcc7afa790bb373c28560f97e2111e8adfcfa269bc2afb82c`（FIG）、`d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`（117）、`19c5306e4eb304e20288eb13d6caba11be4e63dc6e24f0d084da93d82bdbf66d`（FD）、`6884cd789c51c574ba61dbde59c857ab2a27516d110527b76d4f4db54a9fcdf9`（SVG）、`f3d2d7fca436fc36a34a676c7b6a716a786fdf76462cf8c914b6aacea58725ce`（PNG）与 `f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60`（大型 Sketch）。脚本在隔离目录生成 PDF、SVGZ 和 JSON，本次哈希分别为 `9e8af89b24acf9f942a61e517bc9c68c533956b065c1a4545369b0ed919d3847`、`fbdaa6086f7d4cbed02d170d6e95914c2a946171a333bb84c83ba4be626968ee`、`5db42f7f8bcd985ceaf3a1ec5194dc87064d7444ca61ee72dff4baa07d8956ef`。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-startup-formats.mjs \
  --sketch=/absolute/117.sketch --large-sketch=/absolute/test.sketch
```

## 本地专项

- 类型检查通过。Vitest 16 套 316 项通过，覆盖首页数据来源、会话恢复、导入取消与资源身份、SVG 兼容、图片解码缓存、页面驻留和连续缩放。
- `test:renderer-contracts` 与 `test:figma-root-references` 通过，分别验证渲染资源契约和 WASM 的 Figma 根画面参考。
- 真实 SQLite sidecar 2 项通过，新增元数据查询、限量列表与非法边界检查。大型源文档的 `autosave_recovery_reopen_skips_second_copy_when_allocation_is_blocked` 通过，实际受限空间下命中可恢复工作副本。
- 用 Electron 自带的 Node 24.21.0 执行 16 项宿主合约，全部通过。独立安装的 Node 26 已移除插件测试使用的类型转换模式，对应两项在该独立运行时失败。

| 最终产物 | SHA-256 |
| --- | --- |
| 桌面构建清单 | `64264ce1a604e68867a239a8b591c8e3a393f5997601e6a7bb036b8edfb973f5` |
| WASM | `005509fb4c7e8cc6d928ebf1d2de1e8a2712401263694b05f79e86863500bbed` |
| SQLite sidecar | `48da6a340d8ad59d83aaa557f51cabc23f870575860808514cc77b3e65200976` |
| `design-prepare` | `d24ed9ed4d6e51d8cf9a7eeae485ddda644da302d7315ee1021810798e6bef27` |
| Vite 入口 | `deca2f552b5807976dd45cef548b65357c1204f1992c360bf0e9bf27cc757e91` |
| 渲染 Worker | `d403925ff00437b402995315951cb36224bb7c58a83cfbebe6cd49166cd230ee` |
| 导入 Worker | `e23a9cd4e63094f94432ab820b2f78a8969ab6a99e88c1a36b832702142f0aa4` |

整机 RSS、跨设备提速、长时多窗口压力及 G2/G5 全矩阵仍待量化。SQLite 继续使用现有持久化格式，回滚可直接撤销该提交，缓存可重新生成。
