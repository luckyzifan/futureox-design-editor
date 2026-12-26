# 本地回归与实窗性能验收

## 日常快跑

```bash
node scripts/run-regression-suite.mjs --tier=fast
node scripts/run-regression-suite.mjs --tier=fast --concurrency=1
node scripts/run-regression-suite.mjs --list
```

快跑使用 Node、Bun 和已安装的前端 JS 依赖，覆盖 AGENTS.md 四组规定检查、渲染策略、Electron 宿主、MCP 和验收入口本身。无需 Rust、生成的 WASM、Electron 构建或下载目录内的样本。静态检查阶段上限 40 秒，桌面宿主与 MCP 阶段上限 25 秒。GitHub 的仓库契约工作流也执行入口和比较器测试。

用 `--stage=client-domain-vitest` 跑现成 WASM 的布局、裁切、局部瓦片、画布交接、创建和 FIG 协议用例。`--tier=standard` 加入已构建的 Electron 产品回归。`--tier=full` 继续跑 Sketch 互操作和 Figma 标尺校准。只有显式选择 `--stage=rust-kernel-and-interop` 才运行有编译环节的 Cargo 测试，阶段上限五分钟。

## 控制并发与保留失败证据

快跑、标准和完整回归在可并行阶段默认同时运行至多两个命令。`--concurrency=1` 适合内存紧张或其他编译任务占用 CPU 时使用。可手动选 1 至 8，或用 `auto` 自动选择至多 4。排队时间也计入阶段原有时限。直接调用 Node 测试或 Vitest 时，每个命令至多两个工作进程，串行模式减为一个。包脚本仍可能自行启动子进程。

并行命令的 stdout 和 stderr 各保留最后 512 KiB，超过上限时注明省略字节数。结果按命令声明顺序输出。启动异常以及超时后退出码为零都会判为失败，后续阶段标记为 `NOT_RUN`。`--json-out` 需要绝对路径，记录所选并发、首次失败的命令和退出码。

需要按平台检查时，用 `node scripts/run-acceptance.mjs --dry-run --stages=contracts,platform-matrix` 查看计划。当前两阶段有四项完全相同的检查，只有同一次运行中成功的结果才会复用，详见[标准验收说明](../testing/STANDARD_ACCEPTANCE_FLOW.md)。

## 准备与复用

1. 将当前 main 和待验收提交的实际合并树分别检出。两边用相同的 Electron 版本、构建档和构建时功能开关。
2. 每棵工作树使用源文件指纹匹配的 `frontend/design-desktop/dist`。需要新产物时，用现有的 `node frontend/design-desktop/scripts/build.mjs --fast` 显式构建一次。发布档的验收使用两份现成的 release 构建。包依赖按仓库安装说明准备。
3. 实窗入口读取各工作树的构建清单，检查源文件和运行产物时效，再核对构建档、平台、架构、Electron 版本和 native feature。报告保留清单和 WASM 哈希。用例脚本和本文在运行时指纹之外，可以复用同一份产物。合并前若 main 或候选头更新，刷新合并树并复测受影响项。

## Mac 实窗运行

```bash
node scripts/run-desktop-review.mjs --list
node scripts/run-desktop-review.mjs --tier=smoke --candidate=/absolute/candidate
node scripts/run-desktop-review.mjs --tier=quick \
  --baseline=/absolute/main --candidate=/absolute/candidate \
  --fixture-dir=/absolute/Downloads --json-out=/absolute/pr-qa.json
node scripts/run-desktop-review.mjs --case=cold-111-forward --case=cold-111-reverse \
  --baseline=/absolute/main --candidate=/absolute/candidate \
  --fixture-dir=/absolute/Downloads --rounds=2 --json-out=/absolute/111-qa.json
```

`smoke` 验证两套布局的重叠拖动、创建占位层及组件快捷键。`quick` 验证两套布局的画布操作及真实 `117.sketch` 深层文字、矢量拖动。功能断言在候选构建上运行，性能用例用两份构建配对。用多个 `--case` 运行受影响的操作。`full` 执行可直接在本机运行的用例。大文件精修有单独的时限，具体见 `--list`。

实窗性能对照采用新配置目录、可见 Electron 窗口、硬件 WebGPU 和实际鼠标、滚轮、键盘输入。A/B 都固定 1,024 MiB 宿主预算，`image-pressure-256` 两边均使用 256 MiB。`--rounds=2` 在第二轮反转先后顺序。每轮连续拖动默认取三次，`--repeats` 可选一到五次。

把同一工作树同时传给 baseline 和 candidate，可以校准本机抖动。该模式仍严格比较像素，异常时延写入 `TIMING_VARIANCE`。实际性能验收使用两棵工作树的产物对照。

以下六个用例需要显式选择，使用本地原稿副本。每轮 FD 导出都以上一轮重开的文档为输入。检查范围包括当前页的像素和各页指定字段。跨应用原生格式还需分别验证。

拖动报告里的 `-held` 表示指针按下到松开的时长。没有观察到移动姿态时，`-first-motion` 记为 `null`。对照报告在 `incomplete` 中列出有效配对数。基线能观察到、候选版丢失的姿态会导致检查失败。以上记录来自应用层，不代表屏幕物理刷新率。

```bash
node scripts/run-desktop-review.mjs --candidate=/absolute/candidate \
  --fixture-dir=/absolute/private-copies --json-out=/absolute/new-review.json \
  --case=fd-reopen-sketch117 --case=fd-reopen-fig --case=fd-reopen-glass \
  --case=child-resize-sketch117 --case=child-resize-fig --case=child-resize-glass
```

| 用例 | 操作与判定 |
| --- | --- |
| `siblings-figma`、`siblings-sketch` | 在有位置偏移的画板拖动后层，前层保持遮挡。新建矩形后验证占位层世界位置、清理和撤销还原。 |
| `drag-117`、`quick-undo-117` | 连续拖动深层矢量和文字，记录松手、撤销及移动帧。快速撤销在松手约 46 ms 后发出，记录实际事件间隔。逐像素检查撤销。 |
| `fd-reopen-sketch117`、`fd-reopen-fig`、`fd-reopen-glass` | 用文件菜单连续导出三次 FD 副本，每次重开为新文档。检查图层顺序、几何、文字分段、实例和同相机精确帧像素。 |
| `child-resize-sketch117`、`child-resize-fig`、`child-resize-glass` | 对嵌套子层依次拖动、旋转、再次拖动、调整尺寸，然后逐步撤销、重做、再撤销。每步检查目标、父级、效果参数、尺寸、变换和像素。 |
| `cold-111-forward`、`cold-111-reverse` | 各启动新窗口进入真实源画板，200% 清晰后立即选择并拖动带投影的深层椭圆。记录松手前移动帧、精确最终帧和撤销。 |
| `cold-sketch`、`cold-fig` | 本机文件冷导入至第一个原生清晰帧，比较时间、画布尺寸、采样率和像素。 |
| `navigate-sketch`、`navigate-fig` | 200%、50%、150%、100% 缩放，空格平移，正反连续滚轮。记录每次到清晰的耗时和静止像素。 |
| `image-window`、`image-pressure-256` | 在大文件的 S7 Dual Plus 定位投影小图层。验证正常预算的 50%、100%、226.7% 以及紧预算的 100%、50%。 |
| `dense-topology` | 实文件概览、完整画板精修及 1000×700 窗口。每步要求原生清晰帧。 |
| `document-opening`、`source-opening`、`source-menu-opening` | 从导入入口打开普通 FIG 和大型 Sketch，从文件菜单打开大型 Sketch。检查失败清理、同一个进度指示从读取交接到画布，以及实际帧或可见预览出来后退场。 |
| `workspace-opening-figma`、`workspace-opening-sketch` | 在两套布局分别打开两个本机项目，检查首次加载的状态。点击标签、Sketch 快捷键和首页重访已就绪项目时，核对画布帧和加载层。 |
| `layout-shortcuts`、`layout-isolation`、`compact-chrome`、`selection-colors` | 图层选择、快捷键隔离、组件来源及实例替换、紧凑窗口和选区颜色。 |
| `library-operations`、`resource-actions`、`font-roundtrip` | 实窗编辑外部库、复制删除资源、字体权重、导出和回导。 |
| `native-formats`、`native-sketch-export`、`wide-gamut-effects`、`metal-shader-exactness` | 现有 FIG、Sketch、PNG、宽色域效果和 Metal 着色器读回检查。用 `--list` 查看需要原生 Sketch 的用例。 |
| `native-frame-recovery` | 直接启动 Metal sidecar，在合法帧之间发一次缺参数的请求，核对错误、后续后端和两帧 RGBA。 |
| `native-fig-assets` | 从 Figma Desktop 回出的合成文档再次导入，检查变量集合、模式、共享填充和绑定。显式选用。 |

本地样本名为 `111.sketch`、`117.sketch`、`Figma-817-native-original.fig`、`test.sketch` 和 `topology-verified-20261027.sketch`。入口读取所选用例需要的文件，新实窗场景在临时目录使用副本。报告记录样本键、长度和哈希。

原生 Sketch 用例使用 2026.4.1 的 `sketchtool`，通过 `--sketchtool=/absolute/Sketch.app/Contents/MacOS/sketchtool` 或 `SKETCHTOOL` 提供。测试原生 Figma 时，在编辑器打开合成文件 `frontend/design-desktop/test/desktop-review/native-assets.fd`，导出 FIG 并导入 Figma Desktop 的 Drafts，点开变量和样式面板，再用 Save local copy 取回 `native-assets.fig`。运行 `--case=native-fig-assets --fixture-dir=/absolute/return` 检查回出文件。

打包版 HDR 和软件参考路径沿用已有的 [Electron 画布交互检查](../../testing/README.md)。从已校验的包运行以下用例，使用对应的 HDR 或软件设计样本。

```bash
node frontend/design-desktop/scripts/check-canvas-interaction.mjs \
  --app=/absolute/tagged/Futureox.app/Contents/MacOS/futureox-desgin \
  --hdr-fixture=/absolute/hdr.fd --cache-probe
node frontend/design-desktop/scripts/check-canvas-interaction.mjs \
  --app=/absolute/tagged/Futureox.app/Contents/MacOS/futureox-desgin \
  --software-fixture=/absolute/software.fd
```

## 合并判定

精确帧的相机、物理尺寸、DPR 和像素哈希必须匹配。性能检查取中位数和最慢样本，同时检查移动帧骤降。首帧、导航和单次编辑各有测量容差。跨平台共享渲染改动使用 Mac 实窗结果作为合并依据，Windows 专属改动按 Windows 审核规则处理。

退出码 0 表示本次选择的用例通过，1 表示验收或像素失败，2 表示参数或前置条件不足。仓库回归入口的阶段超时返回 124。JSON 报告保留每项的实际状态和耗时，未执行项为 `NOT_RUN`。
