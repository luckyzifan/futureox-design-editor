# 多画板变换、缩放准备与阴影的性能和精度

本次处理 #1507、#59、#131 的部分交互成本。对照固定在已合入 #1675 的主线。复现用例分别测 React 主线程、场景准备、着色器和真实桌面窗口，耗时不能相加。

## 路径与判断

| 输入与旧成本 | 处理与限制 |
| --- | --- |
| 在高版本二维文档内移动或旋转。每个姿态都可能把整份节点表、字体和位图编码成 JSON，再由 WASM 解析、自顶向下验证，最后得到空投影 | 首次 `spatial_projections_json` 仍完整执行。Rust 只在没有投影、重复、组件或动画时给出剩余字节数。编辑器与屏幕回执必须来自私有变换记录及已拥有的不可变源。逐矩阵校验并保守扣除 256 字节，余量不够、未知来源或自定义序列化时仍完整校验。三维投影、编辑事务和历史提交的准入不变 |
| 画板内只移动一个图层，`CanvasSceneSnapshots` 重新计算整个根的矩阵、曲线极值与空间桶 | 从原父矩阵开始调用同一遍历器，按原序重建有变化的子树，从下往上重算祖先组的边界。命中边界沿用组自身的几何。工作量仍包括引用数组和索引表的复制，以及受影响组的直接子项遍历 |
| 每个高精度瓦片重新检查整页的背景效果。旋转一组或缩放一个带效果的叶子使整页边界失效 | `PageProperties` 分开记录背景依赖链和实际启用的采样。只有同页、同修订及独占索引可保留旁支。稀疏索引只存有贡献的路径，逐层用当前矩阵计算效果的读入范围。移动子树及祖先的旧边界被移除。共享快照或无证明的几何按原流程准备 |
| WGSL 加法消去高位时可循环移位 26 次，双线性分数约分也逐位循环 | 用无符号最高位索引求出位移，一次移到目标位或非正规数边界。归一化后的两个 24 位尾数之积最高位只能是 46 或 47。保留整数保护位、粘滞位及最近偶数舍入 |
| 四相阴影合成在整数像素中心还会计算三个权重为零的邻居，以传播非有限值 | 仅对可证明有限、单纯色、单阴影、无子层的 WebGPU 路径直接规范化中心值。保留四个独立覆盖相位、每个相位的分数偏移双线性采样、完整滤波核。HDR、多效果、复杂混合、重放或不满足整数格条件时保留原路径 |

调用链为 `Canvas` → `Editor.preview` → 当前及已显示场景 → `KernelClient` / render worker → `design-prepare` 或 WASM `Engine` → `compile_gpu_scene` → `GpuRenderer` → 合成画布。导出、网络、存储与手势身份的处理保持原样。没有新增依赖或开启实验，没有调高 GPU 预算或改变分辨率。

[WGSL 位扫描定义](https://www.w3.org/TR/WGSL/) 与 [Goldberg 的浮点算术分析](https://docs.oracle.com/cd/E19957-01/806-3568/ncg_goldberg.html) 用于核对位操作和舍入约束。[An Incremental Rendering VM](https://diglib.eg.org/items/769679b7-0fff-4ca6-a6f2-59f6412e8714) 提供了按依赖更新的参考。这里沿用原有渲染器，保真与性能结论来自本轮测量。

## 输入、环境与判定

- macOS 26.3 / 25D125，ARM64 M2 Pro，12 核 CPU、19 核 GPU、16 GiB 统一内存。Electron 44.7.0，窗口 1280 × 820、DPR 2，Apple Metal WebGPU。安装的 Chrome 158.0.8127.89 用于 GPU 与导出测试。
- Node 26.0.0，Rust 1.99.1，wasm-bindgen 0.2.130，Bun 1.4.0。桌面 `--fast` 使用原生 `desktop-dev`（opt-level 1），WASM 为 portable release，未开 SIMD、wasm-opt 或原生可选特性。Rust 单元测试另开 `mapped-source-snapshot`。桌面按默认策略分配内存。
- 性能检查中的 A 为旧版、B 为候选。对比相同输入和配置，保留冷启动、尾部和反向变化。场景包、相同精度的 GPU 读回、命中顺序和最终模型比较容差为 0。真实桌面移动后选择框按既有 2 CSS 像素门槛检查。可见窗口 rAF 间隔超过 250 ms 记为停顿。没有用回调或队列提交推算物理显示延迟。

基线源码为 `4b4b26404084262a627a0732cb3e893a343481cf`，被测实现和复跑脚本为 `59cc687461411cdde7c1617fa4cb3d6dc0987ae6`。二者工作树干净。早期测量的分支与 main 不同。#1675 合入后重新构建两侧，对照不混用两套数据。

实窗诊断发现，手势释放可以先完成 Rust 历史提交，React 才第一次读取最终姿态。中间候选在这一步仍整份序列化。最终版在同一弱映射里把已消费的编辑记录换成最多 256 个 ID 和来源的弱引用。只读场景使用新节点的矩阵，编辑证明立即失效，来源已回收则完整重建。

## 局部耗时和精度

### G4 / G6 画布几何和命中

十块画板，每块各移动一个嵌套叶子。Node 中运行真实 Editor 和 WASM，不开 GUI。ABBA 每轮预热 2 次、测量 9 次，每侧共 18 次。对照输入、最终作者模型和场景摘要一致。最终场景、组边界和命中查询均与同一快照的冷重建一致。表列编辑预览、场景、命中索引和总览的合计耗时，中位数 / P95，单位为 ms。

| Schema | 叶子 | 重建条目 | A 总耗时 | B 总耗时 | 仅场景中位数 |
| --- | --- | --- | --- | --- | --- |
| 2 | 300 | 320 → 20 | 1.561/4.240 | 0.424/2.480 | 1.30 → 0.19 |
| 2 | 3000 | 3020 → 20 | 9.271/14.346 | 0.981/1.386 | 8.26 → 0.15 |
| 2 | 20000 | 20020 → 20 | 61.051/98.146 | 6.483/48.050 | 53.89 → 0.29 |
| 38 | 300 | 320 → 20 | 2.833/3.753 | 0.251/0.352 | 2.62 → 0.11 |
| 38 | 3000 | 3020 → 20 | 28.363/32.497 | 0.981/1.483 | 27.19 → 0.13 |
| 38 | 20000 | 20020 → 20 | 223.212/261.720 | 6.327/8.791 | 214.63 → 0.25 |

WASM 的六组合成场景用 AB/BA 顺序对照。每动作 4 次预热加 16 次采样，另列首包。300、3,000 和 20,000 节点各含纯矢量组和多效果组，检查 1× 到 32× 折返、平移、拖动、旋转和叶子缩放。该次 486 对场景包逐字节相同。由于观察到其他构建，保留该轮精度结果，略去耗时。

64 个单阴影的四相渲染，两侧各 1,299 次绘制、峰值纹理 12,821,664 字节。候选 256 次命中整数中心条件，旧版为 0。分数偏移阴影链、HDR 阴影链、3200% 分条与网格的 RGBA32F 一致。

## 真实 Electron 画布

Playwright 在真实窗口给 2 万个叶子的十画板文档派发鼠标事件，拖动一个嵌套矩形，三次移动后坐标和合成画布哈希一致。旧版与第一版候选每次有一次约 1,311 万字符的整份 JSON 序列化，最终版三次均为 0。诊断并未用作无观察器的耗时比较。

带完整原件的两次预检，117 的 14 个静止位置、Products 的 15 个静止位置和十份 117 的整页均有同一 RGBA 摘要。运动中的 117 反向旋转及 Products 调整尺寸出现不同取样。时间点未按呈现姿态同步，无法据此确认运动中像素完全一致。

### 原生源会话与两种文件共同显示

Products 与 V3000 的两个 FIG 工作区完成切换、独立重命名和重开。另分别核验了以下同页布局和大型源会话。

- 同一空文档先经生产 `sketch.import` 导入 117，再经 `importFig` 与 `document.import` 追加 V3000。两次操作分别携带当前会话及预期修订，得到 753 和 3,052 个节点。3,805 个节点以两个根同屏，世界边界为 `(0,0,1922,1080)`、`(2042,0,1800,1200)`。编码并重新读取 FD 后边界相同。在两个新建 Electron 工作区中选择适合全部，画布 RGBA SHA-256 都是 `3618b497fb16bcce05323bee42e716e1861e482312334ff797f4ff7f9150532b`。额外输入 FIG 的摘要为 `153a736ebe603aceff6188ae7034e54e613e19e48b561dfa233984b74f82eea2`，合并 FD 摘要为 `dc66e7dc5a7e3fd607c33468f3b60a9e9bc255c5a3f42744aa7dd7679b5cc926`。这轮只核对正确性。
- `topology-verified-20261027.sketch` 含 124,399 个索引对象，选取 688 节点的“主框架03”。`test.sketch` 含 4,421 个索引对象，选取 7 节点的“banner-中文”。在真实原生源会话完成相机、变换、撤销、重做、取消和工作副本保存后重开。原件 SHA 保持不变。原件大小和摘要见[夹具清单](../../testing/fixtures/user-regression-20261109/manifest.json)。单个素材的成功不代表整份源文件同时运动的帧率。
- Figma Draw Playground 的末段校验单独采样 1 秒，间隔 2 ms。`Document::validate_edit_scope` 的 380 次样本中有 378 次经过 `vector_brush::node_paths`，359 次经过 `Mapper::map_edge`。这是另一个原生 CPU 成本，未将其推算为整个文件的耗时占比。采样与上述 A/B 分开。

## 覆盖范围与剩余问题

| 门槛 | 结果与范围 |
| --- | --- |
| G0、G1 | 定位到二维姿态全量跨 WASM、整画板几何重建、每瓦片全页扫描和阴影零权重邻居重复着色。本次没有另建模型、改变事务或引入依赖 |
| G2、G4 | 仅支持上文实测的窗口步骤和时段。完整运动帧的同一 pose、输入到实际像素的 P95 / 最大延迟、旧帧最长停留和显示器扫描均未证明。不能宣称达到全应用 33 / 100 ms 目标 |
| G3、G6 | 486 对场景包、硬件精确算术和所列 GPU 读回通过。命中索引、COW 所有权、3D、奇异矩阵、重复展开、手势取消和历史有针对性负对照。全套 Figma 静态参考仍有既存差异 |
| G5 | 300 / 3,000 / 20,000 矢量和效果的六格编译通过，每格完整动作链、GUI、物理持久化和逐图导出联合验收 NOT_RUN。真实 117、十次导入及同屏总览、ICON100 分别看上文。另有 Sketch 与 FIG 两份不同原件的同屏检查，未覆盖任意格式混排 |
| G7、G8 | 设备丢失后换文档和编辑、早取消及首块后取消通过。完整压力、迟到回执、分配失败、协作负载及网络抖动矩阵 NOT_RUN |
| G9、G10 | 未增加美术功能。仅交付本 PR 的代码、测试与记录，无存储迁移。PR 的前后 SHA-256 清单和临时 Git 索引演练绑定完整树。仅在前置一致时应用，回滚仅撤销本 PR，保留用户后续编辑 |

### 回归结果

- Rust 内核单测 1,215 项通过，11 项 ignored。唯一被筛出的真实 Figma Draw Playground 另跑 1 项通过。Metal 独立精确参考覆盖 109,629 组算术、644 组滤镜、56,749 个采样值，差异 0 位。Sketch 18 类阴影、渐进效果与旋转背景模糊的 3 项硬件回归通过。浏览器双线性采样 WebGPU 和 WebGL 2 各 8,110 项通过，包含 3,421 个走有界分支和 4,689 个拒绝该分支的输入。
- 主交互测试 12 个文件，265 项通过，另有 1 项需要外部预处理的 FIG，常规运行中跳过。相机交接另有 214 项，Node 渲染、渲染器、阴影分别为 65、55、11 项通过。套件有重合，不累计测试总数。真实 WASM 在 4,096 字节上限的前一字节、恰好上限及超一字节分别接受、接受、拒绝。
- 原始 117 每次独立导入，有 752 个源对象和 1 个新根。十份各自改色，检查对应关系、两种内嵌图片、原件 SHA、撤销 / 重做、FD 重开和不同的 PNG。ICON100 通过独立模板检查 600 张 PNG，含 100 次修改、取消、命名冲突和重试。WebGPU、WebGL 2 均在丢失设备后恢复，核对早取消 0 块、交付第一块后取消 1 块、前后 5 个帧和导出 2,560 像素。
- 旧版同输入在“复用旁支”“预览免全量传输”和“先提交再绘制免全量传输”上失败，新版通过。早期分支 `1d9f03de1` 用同一内核断言重放，旋转前后索引修订 1 与 2 不同，退出码 101。联合版本的对应断言通过。单阴影分支对照还检查了同屏四相命令及高倍分条的实际标志。
- `generate-mixed-effect-matrix.mjs` 的 300、3,000、20,000 三种重叠阴影和双模糊输入，另按[重效果瓦片请求](MIXED_ANALYTIC_EFFECT_TILES_20261202.zh-CN.md)独立核对。每种输入在 1× 原点、32× 的三个起点和 64× 的第一个起点编译 `analytic` 514 × 514 瓦片，15 / 15 对封包一致。这里只测编译。
- 在最早的 `1d9f03de1` 开发基线上曾遇到缺少 fontTools、缺 Playwright headless shell 与设备恢复时一次导出超时。分别使用隔离环境中的 fontTools 4.61.1、本机 Chrome 和重新执行原设备用例解决。未加长超时、修改像素容差或把这些运行合入计时。

### 仍失败的独立检查

- CPU `test:figma-pixels --by-exporter` 两侧均退出 1。559 行包含 249 个不同的比较，398 行可比。两侧每个实际 RGBA 摘要、尺寸、差异像素数和最大通道差均一致。相对外部参考 345 行匹配、53 行有差异、7 行缺图、154 行不可比，渲染错误 0。原始对照状态保持 FAIL。
- 1000 × 640 的中英文 Figma 模式工具栏在两侧同样被面板遮挡。1440 和 1180 宽度无此问题。工具栏修复属另一个 PR，未混入本增量。
- 通用 `generate-rational-glsl.py --check` 在两侧均因既有材质数组 `array<vec4<u32>,4>` 抛 KeyError。变更的双线性采样生成检查通过。其余材质生成器未在此修改。

## 复跑与证据范围

从仓库根运行。两侧各自用 `CARGO_BUILD_JOBS=2 GOMAXPROCS=2 node frontend/design-desktop/scripts/build.mjs --fast` 重建，包含 WASM、TypeScript 类型检查、Electron 客户端和 Rust 辅助进程。`run` 是以下简写。脚本、锁、二进制、输入和原始输出摘要对应本轮，即使同一源码重建也需重新核验。

```sh
run() { node scripts/run-test.mjs -- "$@"; }
run cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --features mapped-source-snapshot -- --test-threads=2 --skip figma_draw_playground_real_fixture_opens_when_present
# RUST_TEST_BIN 是上面运行日志给出的同一个内核单测二进制。
run "$RUST_TEST_BIN" --exact fig_open_capacity::figma_draw_playground_real_fixture_opens_when_present --test-threads=1
run cargo test --profile desktop-dev --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --features hardware-tests --test arithmetic --test sampling --test rational_filter --test sketch_shadow_and_progressive_metal -- --nocapture --test-threads=1
run bun run --cwd frontend/design-client test --maxWorkers=1 src/kernel/spatial-pose-picking.test.ts src/canvas-nested-pose.test.ts src/canvas-scene-snapshots.test.ts src/pose-document.test.ts src/kernel/gpu/shadow-filter-region.test.ts src/kernel/interaction-layers.test.ts src/kernel/interaction-renderer.test.ts src/electron-resize-rotate-boundaries.test.tsx src/canvas-scene-reuse-cpu.test.tsx src/kernel/picking-root-settle.test.ts src/kernel/navigation-backing.test.ts src/kernel/zoom-underlay.test.ts
run bun run --cwd frontend/design-client test:renderer-contracts
run bun run --cwd frontend/design-client test:render-contracts
run node --test frontend/design-client/src/kernel/gpu/shadow-basis.test.mjs
run python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check
run python3 design-studio/scripts/generate-rational-glsl.py --check
export PLAYWRIGHT_CHROMIUM_CHANNEL=chrome
run bun frontend/design-client/scripts/check-sampling.ts
run bun run --cwd frontend/design-client test:matrix-icons
run bun run --cwd frontend/design-client test:matrix-device-recovery
```

[计时和十份画板回放](../../testing/README.md#变换缩放和阴影的成对对照)列出完整命令。几何测试另固定 `CORE_DOCUMENT_MEMORY_BYTES=1073741824`。真实文件用 `check-real-canvas-regression.mjs --verify-compositor-pixels --fixture=… --layer=…`，两份原件的根名分别为 `117` 和 `02_E-Commerce_Products`。两侧只更换 `--application` 和独立输出目录。

仍未合入本基线的 #1674 提供 `assertCurrentDesktopBuild` 与真实 Electron 的 CPU、GPU、视图和工具栏冒烟。额外使用它的脚本副本，将应用路径指向本轮各自的 `frontend/design-desktop`。真实文件驱动从相同脚本分支加上本 PR 的 FD 总览支持。每次检查构建输入与 manifest，未给正式应用打测试补丁，也未把浏览器中的宿主替身计作 Electron。

## 构建与运行索引

以下文件均取自已核验的 Electron 构建，使用 SHA-256。

| 文件 | A | B |
| --- | --- | --- |
| build-manifest.json | `0a4273153632b6124e128df4d3a7ee8c8fd11e797527cbae558c9f49dd2b534f` | `bea6579cd4946fca95415c916d0970e3bf0a9915bd3b970447df9893a62cc483` |
| renderer/assets/index-*.js | `0926981d6448b93bad57dbb41b51cd62d4dda2ca206c9ca0985ff847035e1cf0` | `ecfb075fc19ac2923548e6be1047e89dc1d9d2e6d7edf24ed963ad66da8d68c7` |
| renderer/kernel/design_kernel_bg.wasm | `099f68853d44afcb3a7ec87b0452a9a0897d9c4945513328cd28dae377018d4d` | `6e26ccb0b647b944fb82bf9202a173d43f7da67d953ef85dd4b8efb2f4e52b74` |
| renderer/assets/render-worker-*.js | `72389cd20808730091ae4a9ff4cf731587ba6205049c3c6e82ff409fcb345c9e` | `b2001cbd5452804dcefb5038c1c333ab5624123723659d1ab8121266403f636a` |
| bin/design-prepare | `fd95fa479870be36b7653888cb87aee36567e7dcc59b49055cc03cbde9172cc7` | `be7f1987d565a306e2c73d453a7432f9c15f6650a832114bfcbd0a36fbccdad5` |
| bin/design-render | `8d8363ac6dc5514d9fec015a5ce5a8065cbb21e85880d70a204a105742bf4784` | `ddc1d95a7775b9f45a8ab181e8da92e19b04927594c3d6e7c57b3b66afa9af58` |
| sidecar/futureox-design-desktop-backend | `4af96f5760329696efdf6880ba44f08c6c75a6d98d0fee235a3bce1c263fd1fa` | `b66ddc30f3bff91fae071bd00bd9979737e733006c411b051096644c83e9c3fc` |

共同的依赖锁、字体以及输入文件如下。

| 文件 | SHA-256 |
| --- | --- |
| design-studio/Cargo.lock | `37276f1e52b42a9ba0eaa28bdfcc7e0e9615fe8cc9a1b416cff1f24f9a7fdd71` |
| frontend/design-client/bun.lock | `4c35adcf2dcbe6169e858649897a4d2a23febaf3795fe7aef72a474fc8051168` |
| frontend/design-desktop/bun.lock | `4e5e1e8dfd7e301e2ad350f4caaee33e1ae67d1d5eac3bdda3ad98e9db2ff7ce` |
| frontend/design-client/public/fonts/NotoSansSC.ttf | `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da` |
| testing/fixtures/user-regression-20261109/117.sketch | `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70` |
| Figma-817-native-original.fig | `5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783` |
| latest.fd | `1d2dc22be56776dd7a45b677f4a1951d7f94d13b0a8fad66662a131c0d4bf934` |

### 运行方式和取样边界

主交互工作量对照的 4 轮按 3 秒间隔观察构建进程、其他测试窗口、系统负载和交换区。17:39:18 至 17:39:51 轮内采样未发现并行编译或其他测试窗口，1 分钟系统负载为 7.09 至 8.03。进程检测不能保证物理设备独占。其它运行中发现并行重负载时只报告相等性或次数。后续复测单列于 [PR #1676](https://github.com/luckyzifan/futureox-design-editor/pull/1676)。

Schema 38 / 20,000 的输入 SHA-256 为 `148debd1dc90bebdd3fc7b54a00c9e7ab70932fb3f3fac7f16a610e5f156a1e9`，最终作者模型为 `79f2ec1295f828d633607f39679b893e87f5a4f21a14d9ca9bec8bc2af057dbf`，场景条目为 `f854b7f86eed89879b877218525244f9891564321b6aa2d4e81fe612099c57c1`。序列化诊断的中间候选为 `f8119a159`，只读来源修复为 `59cc68746`。二者 Rust、WGSL、GPU 驱动源码和 release WASM 一致，最终桌面重新构建并核对了 manifest 中的 3,282 个输入。

十份 117 的画布为 1490 × 1564，合成 RGBA SHA-256 为 `e05a3b9b8a8cefbf45a29f3bb62d89e009fcff5f5d6b80e04903252df8cfa681`。在实际窗口的 PNG 中另按世界边界、相机与 DPR 投影各根，向内取 3 设备像素，确认未裁出视口且每块均有内容。十份 117 的 978,600 个内部 RGB 像素与两文件混排的 494,865 个内部 RGB 像素均一致。十份布局两张 GUI 截图的差异位于画板下方的控件区域。

### 原始输出索引

复核后删除本轮临时配置、文件副本、构建、截图与日志。下表给出运行标识、上海时间和输出 SHA-256。窗口回放取 result.json，导入、导出、设备恢复与 GPU 浮点对照取结果 JSON，其他取 stdout 和 stderr 合并日志。

| 运行 | 时段 | 退出码 | 输出 SHA-256 |
| --- | --- | --- | --- |
| brush | 16:58:33–17:05:28 | 0 | `49756f637295d45bb26d33148e7e16880a50504c444ab9a4090c3d02d50b043f` |
| camera | 17:16:53–17:17:08 | 0 | `82b8d78a27877fe96ea7261346e8f9c9941b899f02f261ad5602db99f6a7fb35` |
| check-figma-view-tools-final | 17:25:00–17:25:07 | 0 | `629d5d20a1b5e6813dba0a3c6955cebce4daf52c4b53d53f1fabe1adf7ad6c21` |
| check-sketch-toolbar-hits-final | 17:25:07–17:25:15 | 1 | `6d15a03dcd81d936640d48966c3b465cf13c66db4eb53fb8c8918ef48c953b72` |
| controls | 17:11:31–17:11:56 | 0 | `9a6371ab8c882364956db3e8b97188e467b4ccd15ee0e0d717723636f6594b4c` |
| copies-final | 17:15:51–17:16:38 | 0 | `4e44376d43d445db82a3b64db1c6cd936bb2ab5e496d1fb5ce98cf25a2519f7e` |
| device-final | 17:16:53–17:17:09 | 0 | `0bd87db373f70d02f9a2f7b90f7150a388096f0ed74b79b93fea6e96e4d8bc05` |
| drag-confirm | 17:10:48–17:11:14 | 0 | `cfc9cb7a295e146ca4b3dbb978d42aea2952805072c67933f5181a397e1b15eb` |
| drag-prime-final | 17:25:17–17:25:32 | 0 | `55a51b4d826bcca117e42a0718292e62f31e57df6deadada8cd9c91cba64ae69` |
| fig | 17:01:09–17:01:12 | 0 | `447f025d07bfd89260a1e4e52b88f7e9d89fe645149c4752301c3c6a843dca2e` |
| gen | 17:00:25–17:00:26 | 0 | `8ccb826600e9f3f96b5bdc23786bc29607df065fae5871e22a53eab50b070b79` |
| glsl-a | 17:00:27–17:00:27 | 1 | `4ca4d6028bce55497177fe172c8bd9c13ac66ebba2292048ff3a61faa1e308c3` |
| glsl-b | 17:00:26–17:00:27 | 1 | `91d452a8e7c5bb85d8083930c302002088708897898bb9e1b51e9fddbf413307` |
| grid-prime-a | 17:26:20–17:26:49 | 0 | `085deb5cd6c5de0db138dfae343e9f39b46cae59bd04158dda8391098e0970a0` |
| grid-prime-b | 17:26:49–17:27:16 | 0 | `808e9d50fecdc586e6550cb099148a2179b3aa4bd62cfe28a3f9e01fb489611e` |
| headroom-final | 17:15:51–17:15:51 | 0 | `0e49d388101b921a8ad558dacb922f1353b69e682bc939dadf53346f9025f286` |
| icon-final | 17:16:39–17:16:53 | 0 | `7ae637449b583f31b881e93dbc670d8e7d0272ffad385d69f99086848a690e0e` |
| joint-a | 17:44:33–17:45:08 | 0 | `324ee27a30ab3e461461597bf9ffc32a77e227f9ee1602a8d77da926df0c4139` |
| joint-b | 17:45:08–17:45:40 | 0 | `63d145649cb268e99e8ffba1da3a98c010b7b6b3ee824b72805032517c6fccd4` |
| joint | 17:44:23–17:44:32 | 0 | `6ed36ef6dca5984462c795317fb76c0ff3e07b5a5bd3263c32d93eff061b2866` |
| metal | 16:57:29–17:04:49 | 0 | `2b61336ee204fbb767778f4917c0a3d0824f2645b43f806360b2bf6d63953804` |
| mixed | 17:03:16–17:03:21 | 0 | `29647648e1d6db77dd596d65712f379cf7cdc3f5671355e5c6f0045bb14e6ffc` |
| n-a1 | 17:39:18–17:39:29 | 0 | `5481f6acf33b2effe87de766979e4df5348bb3b1cd79f7ec6a1d70a4550bbd2f` |
| n-a2 | 17:39:42–17:39:51 | 0 | `48f7565ee1145956e15746caaab719c4deab58fa13dc57baf33c3502157170f7` |
| n-b1 | 17:39:29–17:39:36 | 0 | `c543cbbf99eeb618d1a1a0640bba2f82cbc91e008b4e1793c3617eb76fd8055f` |
| n-b2 | 17:39:36–17:39:42 | 0 | `27a35b289cd32db0b31630059d4501e2b6e36afa5c0b714a644a4ae7081c3d37` |
| packet | 17:25:52–17:26:00 | 0 | `44a7b3e840ec8348fb19ab01627f884399557371ee0ffdc0021a9c4c50c649a7` |
| provenance | 17:51:18–17:51:25 | 0 | `1aec7d6837a2a66010410e43387372b4656e875af6666dc3c3cecc2bf4cf821f` |
| pwarma | 17:28:35–17:29:14 | 0 | `1f3e6b49a57fefa4b4c21485b8e995da1ba535f73309dd32a07552c152676911` |
| pwarmb | 17:29:14–17:29:54 | 0 | `53b41a3de71448a6ca5372147912bcecb1e1d8a6159f353b4ba504bb61fe8e74` |
| refs-a | 17:17:45–17:21:09 | 1 | `29858cbfc6b4b2cf6ce7d607bba3871f9efdea599547371530980145d0a3557f` |
| refs-b | 17:21:09–17:23:58 | 1 | `990e4be8e8dfcbd440ab828a7dc9c9e5f713813e4bd474276a6e3643294002f6` |
| release-old | 17:14:31–17:14:34 | 1 | `68f5db5db671dad4b2dd47850de61e88833da47b08c32ae8f290d7d391891f05` |
| render-final | 17:17:11–17:17:13 | 0 | `3bf2be53c70ba3facd26e91a55c512a638ef12cfbec3d8828c846786f039372c` |
| renderer-final | 17:17:09–17:17:11 | 0 | `9cc7ff2861d24fca8dcef0260f81e3d644654a612f66e13973e53d7cf82cd337` |
| rustlib | 16:49:16–16:57:29 | 0 | `3d57c9ef199559e26f2f8db46d57c8b1e22f97715d5fa0487e0c4add4ca23827` |
| sampled | 17:39:51–17:40:10 | 0 | `f5221347bd25b6a3bd1eb51c829ccfaf01ea31fb672ed41c5d8b433a2649ca98` |
| sampler | 17:11:20–17:11:31 | 0 | `80db98255c786cc5eb1629bd2b28af166300e818afaec70797b254d7fe50ee57` |
| shadow-final | 17:17:09–17:17:09 | 0 | `0e8287675989563d1937d26a55cb1c40f3328cdd302d106d57dbf93f6b19ebd5` |
| smoke-final | 17:24:43–17:24:50 | 0 | `920cd467723422163c455bcbf43703265420c2ee3ca1624450fed106e2418532` |
| smoke-gpu-final | 17:24:50–17:25:00 | 0 | `be4ce16a55aecd003494ef3a28b4600dc4727da2716716c775f224784df82636` |
| stack | 17:12:02–17:12:15 | 0 | `f447926f8136c115f322c56284913dc62e14880516f43dfed967e092f17627e4` |
| swarma | 17:27:16–17:27:59 | 0 | `7090fe7da7767ca10bc6da3c30bd4d4dbd6d67e049b1a2910f565958e8dac402` |
| swarmb | 17:27:59–17:28:35 | 0 | `a9e472bcfc6c7c022b23cb2e073e0bcaf393f03bde6a5e4101b8164e0ca77fb7` |
| tabs-control | 17:55:13–17:56:41 | 0 | `a68beaee3e003a7ac7b8d9f1aa38be608ddfea0a53c6e4410955c66125853b68` |
| test | 17:31:08–17:31:39 | 0 | `42b1640f271d9820585bbbbe360d8e9c6f00630b4402999b978ce768bfafe91d` |
| toolbar-a | 17:14:20–17:14:30 | 1 | `9d4a09faadf8dad765ff535bc3c5a0b5864ec9ed313a8abe3d061c76086d8094` |
| topology | 17:29:55–17:31:07 | 0 | `93fd0aa9530a6367202e931e4c5263339c3207bbbe32aaa0f7a1407dafc3f21e` |
| vitest-final | 17:14:55–17:15:51 | 0 | `e89a347588e896bfd3b2bed6cc9f94e78c2f4f2fba95b451740c84ca9287cae1` |
| vitest-old | 17:09:48–17:09:53 | 1 | `eab6f60f1b33f9b63b43c0df56a5d5300faa83e0492286433f00bed0d2e85468` |
