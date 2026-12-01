# Figma 文档切换、导入和渲染开销

2026-12-01 · macOS 26.3 arm64 · Apple M2 Pro · 16 GiB。起点为本地 `main` 的 `99fb895574262667c479ae511ed0711722609bdf`。候选在独立 worktree，使用 Rust 1.99.1、wasm-bindgen 0.2.130、Bun 1.4.0 和锁定依赖。

## 修改

- 当前文档落盘后才读取目标，普通切换只读取一次。忙碌后的延迟重试和刷新绑定最新导航。关闭标签立即丢弃其快照，工作区回退缓存新增 32 MiB 载荷上限，最多保留 8 份。
- 文档会话切换撤销旧交互通道的收据和已编译数据。原生/WASM 准备后端清退该通道，保留当前画布通道的收据和像素。
- `.fig` 解包直接写入有界缓冲区，Kiwi 消息字段表按类型复用，同一图片源的 Base64 文本在一次导入中只生成一次。
- 已证明为局部的页面编辑保留其他页瓦片。能直接准入的瓦片免建逐资源淘汰账本。CPU 和原生 GPU 的噪点/纹理少做一次无用的采样面合成，WebGPU 外阴影在各采样面编码消费后释放租约。

## 验证

| 入口 | 结果 |
| --- | --- |
| 新编译的 release WASM 和 TypeScript | `bun run typecheck` 通过。客户端专项 12 套 273 项通过，缩放与准备通道复跑 4 套 12 项通过，渲染契约 55 项通过。 |
| 基线客户端断言 | 两边固定为相同 WASM，切换、关闭清退、缓存字节上限、重复图片和页缓存五项断言在基线失败，在候选通过。脏文档切换读取次数为 2 → 1，同图三处引用的 Base64 调用次数为 3 → 1。 |
| 真实原生准备进程 | `test/runtime/preparation-runtime.test.mjs` 的 4 项通过。交互通道清退后旧场景无法编译，画布像素相同，重新建立交互通道后像素相同。配套桌面协议与传输测试 16 项通过。 |
| 20 组 Figma 根参考 | 基线和候选分别重新编译 release WASM，`test:figma-root-references` 均通过 20 项，20 组实际 RGBA SHA-256 逐项相同。严格 `test:figma-pixels --root-only` 与原始 Figma PNG 有 9 组差异，均为基线同样的输出。 |
| 原生 Metal | 使用 [#1526 噪点、裁切、阴影与混合用例](../../design-studio/crates/design-gpu/tests/native.rs) 的场景和 176 × 112 选项，由 release `design-render --backend metal --no-tile-cache --compare-cpu` 执行。55 像素有差异，实测最大通道误差为 1，满足该用例的 2 档阈值。CLI 的逐字节比较仍报差异。输入 SHA-256 为 `2b7edb989c6421ffe5abdf527e08f428c3df3c8119765e0ac91d7f365719a9bc`。 |
| 真实 Electron 双项目 | Electron 44.7.0，release，1280 × 820，DPR 2。经文件输入打开 `01有料素材.fig`（9403 节点、4 页）和 `noise_and_grain.fig`（3 节点），改名后立即往返项目标签，关闭第一个标签后从 SQLite 回读。第二个项目带新名称保存为第 2 版，第一个项目保持第 1 版。两个项目都提交对应文档的原生密度 WebGPU 帧并截帧，原文件 SHA-256 保持一致，页面错误为 0。 |
| 真实 SQLite 重启 | `workspace-mcp-sqlite.test.mjs` 使用当前 release sidecar 通过实际 SQLite 执行版本冲突、恢复及重启回读，最终版本为 3。 |

release WASM SHA-256 为 `4666c17d43f0cf5b1649742472de4811fd026b052ff7b0a34e4abd426a88f1d9`。基线 WASM 为 `e3c95f5e98a9eaebd2a1de8c567a7d0042bd9cdab431a381d9d11dfbfecd5b52`。原生准备程序为 `ecc99fdbae315a55e918d95477c4810045d6b6d8f7bf20c61887ba8b1e1414ab`，原生渲染程序为 `aceeb4f2145750d8da86fc2ed7f615fbfc526065cc96bbcbbaaf498901dcbbcc`。Electron 装配前重新校验独立构建的 WASM 和四个原生 release 二进制，实际构建清单 SHA-256 为 `c5cf2cce9e042ac218896be49de10e4e0ddb260fa66655b259b160aa2c0739ac`。

双项目样本 SHA-256 分别为 `90eb4dc4d09b67cbcc7afa790bb373c28560f97e2111e8adfcfa269bc2afb82c` 和 `ee3b467033f20fde9255f200eca0cb92e23ee6feeb9087a0f5b47f3a90d0a957`。首次打开后等待原生密度帧约 16.5 秒，切回两个项目后的该阶段分别约 5.1 秒和 4.1 秒。该次采样为就绪轮询，从核对当前文档身份后开始计时。

从仓库根目录复跑桌面验收。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture="$PWD/testing/fixtures/user-regression-20261109/01有料素材.fig" --open-only \
  --workspace-cycle-fixture="$PWD/testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/noise_and_grain.fig"
```

`.fig` 仍由导入线程读取整份输入，序列化文档沿用内联图片格式。本轮验证未覆盖整机内存峰值、长时多窗口压力、全 G2/G5 矩阵或 FPS 增益。回滚可撤销本提交，持久化格式沿用现有版本。
