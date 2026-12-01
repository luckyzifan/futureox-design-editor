# Figma 网格、项目回访、画布命中、WebGPU 瓦片与 SQLite 保存

2026-12-01 · macOS 26.3 arm64 · Apple M2 Pro · 16 GiB · Electron 44.7.0 · Metal WebGPU · 1280 × 820 · DPR 2。分支起点为 `origin/main` 的 `618e563ea54f0326002586709598ee14fdbf9bf4`，先带入上一轮 `65f48da19`。候选为包含本记录的代码提交。运行使用 Node 26.0.0、Bun 1.4.0、Rust 1.99.1 和 wasm-bindgen 0.2.130。WASM 使用 dev profile，原生进程使用 `desktop-dev`，Electron 加载 Vite production bundle。最终装配先校验已从候选 Rust 源码重建的 WASM 和原生程序哈希，再重新执行类型检查、Vite 与桌面装配。

## 修改

- Grid 只向 WASM 传框架和直属子节点的布局投影，复用不可变节点的轨道，并裁掉视口外的网格单元。Rust 按前缀偏移求解行位置。
- 本机回访用 SQLite 的修订号和摘要验证已缓存的文档。命中时省去快照读回和重新准备，文档以新会话加载。文档缓存按 32 MiB 预算计费。另有最多两份、每份 1 MiB 的已保存版本预览，由原生密度帧接替。
- 画布命中索引复用顺序不变的根和层级排名，只更新受改动影响的命中分桶。矢量轮廓能从 Rust 取得准确边界时省去备用点集分配。
- 相邻前景 WebGPU 瓦片复用接收方已确认的 FGSC 曲线块。当前文档和页面已有可用精确画面时，视口外预取可按动画帧合批。首帧、可见瓦片与最终提交即时发布。
- 改名、位姿、显隐和不透明度等小编辑可通过有界差量 IPC。SQLite 从校验过的版本构造完整快照，写事务内再次核对当前版本，原子提交版本和幂等回执。快照编码移出普通保存的写事务，摘要计算用流式序列化，已拥有的资源负载可直接移入编码结果。

## 验证

| 入口 | 结果 |
| --- | --- |
| 类型检查和客户端专项 | `bun run typecheck` 通过。Vitest 串行 11 套 161 项通过。补齐回访后首个差量保存后，桌面会话与自动保存 2 套 78 项复跑通过，覆盖快照复用、版本变化、首个差量保存和丢回复后的原样重试。 |
| 渲染契约与 Figma 根参考 | `bun run test:renderer-contracts` 55 项通过。用重建的 WASM 运行 `bun run test:figma-root-references`，20 组通过。分类为精确相同 11、有限舍入 5、随机效果 2、已跟踪差异 2，无超预算或渲染错误。 |
| 原生准备进程 | `frontend/design-desktop/test/runtime/preparation-runtime.test.mjs` 4 项通过，实际 `design-prepare` 与 WASM 对照了准备包、编辑后结果与像素。 |
| 原生 SQLite | `frontend/design-desktop/test/workspace-mcp-sqlite.test.mjs` 2 项通过。覆盖命中时只返回元数据、未知字段保留、过期版本拒绝、异载荷阻断和进程重启后的幂等重试。后端 `workspace::lifetime_tests` 3 项通过，覆盖损坏旧头、旧快照释放与回滚。 |

初版合批影响了冷启动首帧。将合批范围限定到已有精确画面后的视口外预取后，页面驻留和连续缩放专门复跑的 6 项通过。一次与本机构建并行的 9403 节点局部修补计时中，单块修补为 1518.72 ms，全量瓦片计划为 1508.93 ms，计时断言失败。保留原阈值，随客户端专项串行复跑通过。该局部修补样本 `Figma-817-native-original.fig` 的 SHA-256 为 `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783`。

真实桌面样本为 `01有料素材.fig`（9403 节点、4 页）和 `noise_and_grain.fig`（3 节点）。输入 SHA-256 分别为 `90eb4dc4d09b67cbcc7afa790bb373c28560f97e2111e8adfcfa269bc2afb82c` 和 `ee3b467033f20fde9255f200eca0cb92e23ee6feeb9087a0f5b47f3a90d0a957`。

最终 Electron 构建完成导入、改名、往返切换、截取两份文档的 WebGPU 细节帧，以及关闭标签后从 SQLite 回读。编辑后的文档保存为第 2 版，匹配修订的响应带有 `snapshotOmitted: true`，原文件哈希保持一致，页面错误为 0。首次出帧和两次切回后的细节帧轮询分别为 19659、16481 和 12516 ms，均从文档身份已确认后计时。一次早期执行超过脚本默认的 5 秒身份等待，后续功能验收使用显式的 45 秒等待。上述数字是该构建的单次阶段采样，尚无同配置的基线对照。

| 最终产物 | SHA-256 |
| --- | --- |
| WASM | `005509fb4c7e8cc6d928ebf1d2de1e8a2712401263694b05f79e86863500bbed` |
| `design-prepare` | `d24ed9ed4d6e51d8cf9a7eeae485ddda302d7315ee1021810798e6bef27` |
| SQLite sidecar | `51873de77351fae44cbe8702cd22e3e3ae0d4830eb7bb5df63e7be8fa2af1338` |
| `design-render` | `15a7670bc459e3d3193fe51aaa04b09a4ea3c738b5f8c865ca7bcbeb3d8019a9` |
| Vite 主入口 | `88466e4d8e7f6ef8c364688ee45a5b75a203942c5489343ad1c23f7afbaeb274` |
| Vite 渲染 worker | `2b6883f04a1b02a58d382623a06e89f328909727c7cb678a39f3d2c7aea41dd9` |
| 桌面构建清单 | `b22d40108e09151e1b7f9ee1154cf8277ad97362001d1e891d4d8123c7468e3e` |

从仓库根目录复跑桌面验收。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture="$PWD/testing/fixtures/user-regression-20261109/01有料素材.fig" --open-only \
  --workspace-cycle-fixture="$PWD/testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/noise_and_grain.fig"
```

## 验证范围

本轮复用现有 SQLite 版本快照和 FD 资源格式。差量节省的是小编辑的跨进程序列化与传输，持久层仍写入完整的正常版本。可按提交回滚，无需数据迁移。整机 RSS 峰值、多窗口长时压力、300／3000／20000 规模的完整 G5 矩阵、完整 G2 实机交互矩阵与发布包电量均未测量。
