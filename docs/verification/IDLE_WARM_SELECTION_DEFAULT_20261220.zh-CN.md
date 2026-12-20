# 选择与视口空闲预热默认开启（2026-12-20）

本记录覆盖 `VITE_DESIGN_TEXT_SELECTION_WARM`、`VITE_DESIGN_VECTOR_SELECTION_WARM`、`VITE_DESIGN_VIEWPORT_POSE_WARM` 从严格 opt-in 提升为默认开启（仅精确 `'0'` 关闭），以及 `VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT` 继续保留严格 opt-in 的决定。范围仅限本机 Apple Silicon macOS 真 GPU Electron 实窗与定向自动化测试；不代表 Windows、Linux、软件参考或其他刷新率/窗口配置（**NOT_RUN**）。

## 1. 逐开关决定

| 开关 | 决定 | 依据 |
| --- | --- | --- |
| `VITE_DESIGN_TEXT_SELECTION_WARM` | 默认开启（`isDefaultOnFlagEnabled`，精确 `'0'` 关闭） | 6 个夹具 A/B 中选中文本叶子后首个交互帧由无帧/131–300 ms 降至 18–86 ms；不再启动拖拽活性捕获；像素/撤销一致。 |
| `VITE_DESIGN_VECTOR_SELECTION_WARM` | 默认开启（`isDefaultOnFlagEnabled`，精确 `'0'` 关闭） | 6 个夹具中首个交互帧由无帧/97–226 ms 降至 24–95 ms；不再启动拖拽活性捕获；像素/撤销一致。 |
| `VITE_DESIGN_VIEWPORT_POSE_WARM` | 默认开启（`isDefaultOnFlagEnabled`，精确 `'0'` 关闭） | 4 个合成夹具（300/3000/8192/20000）无选择内阴影矢量拖拽中，首个交互/移动姿态和 DOM 交互态均更早出现，3 个夹具基线在拖拽释放前未呈现交互帧；无拖拽活性捕获。 |
| `VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT` | 保留严格 opt-in（`=== '1'`） | 唯一作用是等待已呈现的 overview 确认再放行矢量选择预热。真实 A/B 的 `overview-vector` 与单独 `vector` 收益相当且首个交互帧未更快；未观察到独立收益，且涉及 `ResidentCompositeSurface.tsx` 一行。保留契约测试（开启/关闭/不匹配文档/高倍率不确认）。 |

## 2. 发现并修复的具体阻塞

1. **`prepare()` 内发布 `settledViewport` 后未重新评估空闲预热。** 叶子预热要求 `settledViewportMatches()` 为真；原先该证明在 `prepareCurrent()` 返回后才写入，而同一次 `prepare()` 不会再次调用 `scheduleIdleWarm()`，导致文本/矢量选择预热在真实窗口的首次停稳 prepare 中不会入队（需要等无关的后续 React prepare 或 overview 确认）。现在发布证明后立即调用 `scheduleIdleWarm()`；新增“单次 settled prepare 即预热”测试。
2. **`viewportStandbyProps()` 在已停稳且无选择的视口中不搜索附近内阴影矢量。** 原实现只在 `settledDocument !== props.document`（未停稳）分支扫描附近候选；已停稳时若 `resident` 不存在则直接返回原 props，导致真实窗口缩放到 `zoom >= 2` 停稳后 `VIEWPORT_POSE_WARM` 永不预热。现在已停稳但尚无 resident 时同样落入附近候选扫描（仍要求无选择、非手势、非导航、analytic/WebGPU、`zoom >= 2`、内阴影且 containedForeground）；单元测试与真实 Electron 探针确认 `idleWarm` 从 0 变为 1。

## 3. 安全测试与行为契约

新增 `frontend/design-client/src/kernel/interaction-selection-idle-warm.test.ts`（29 项）并扩展契约测试：

- 文本/矢量选择预热：默认开启（取消环境变量）与精确 `'0'` 负控；仅单个选中叶子、`zoom*dpr < 2`、无可见效果、非页面直系子级、非多选、analytic/WebGPU/有共享客户端/允许空闲预热；手势、导航、错误状态、未停稳画布均拒绝。
- 隐藏捕获：`renderIntent: 'preview'`、`livePreview: true`、不改变文档/外部选择、不发布为可见选择（`items()` 为空、`isActive()` 为假、`presentedInput.sequence` 为 0），首次真实手势复用预热 tile。
- 生命周期与竞态：相机/文档/选择/epoch/ready/dispose 取消并回收迟到像素；失败按上下文只尝试一次并吸收，真实设备丢失不吸收；活跃手势不延迟且不产生重复捕获；撤销恢复 handoff 仅在对应文本/矢量开关开启时重新预热。
- overview 契约：矢量预热在 `OVERVIEW_WARM_AFTER_PRESENT=1` 时需要匹配文档/页面/epoch/视角/尺寸/DPR 的确认，错误确认或高倍率确认被拒绝；关闭/精确 `'0'` 时不等待确认；文本预热不依赖 overview。
- 视口姿态预热：已停稳空选择路径；低倍率、非内阴影、无空闲权限、无共享客户端、非 analytic/WebGPU、活动手势、导航、已有选择、精确 `'0'` 均拒绝；取消/回收覆盖相机/文档/选择/epoch/ready/dispose。
- 注册表与构建转发：`render-flag-policy.test.mjs` 断言三个开关在 `PROMOTED_DEFAULT_ON_FLAGS` 且不在 opt-in 列表，仅精确 `'0'` 关闭并检查运行时使用 `isDefaultOnFlagEnabled`；`build-inputs.test.mjs` 断言桌面 `rendererSwitchEnvironment` 不会把它们强制成 `'0'`，`'0'`/`'1'` 环境值按原样透传。

三处改动均为预览/交互通道的可选空闲工作：不修改精确渲染、PNG/导出/读回、HDR 或软件参考路径，也不从文档内容/调用方字段扩大授权。

## 4. 真实 120 Hz Electron A/B

环境：Apple M2 Pro（19 核 GPU，16 GiB），macOS 26.3，内置 Liquid Retina XDR（Electron 报告约 120.0000076 Hz，DPR 2），Electron 44.7.0 / Chromium 152.0.7977.130，Metal WebGPU，`desktop-dev` 生产 Vite renderer（探针仅在 `window.__perfActive` 下记录，所有臂相同）。可见窗口 1280×820，隔离 profile/工作区，真实 CDP 指针按下/120 Hz 移动/松开；初始选择与视角程序化设置。每个夹具按 ABBA 交错两跑/臂；共享主机同时运行其他代理任务，原始 JSON 保留每次 `loadavg`（约 9–27）供安静环境复测。

夹具：合成 `.fd` 300/3000/8192/20000 节点（含可预热文本、描边矢量、静止形状蒙版内阴影矢量）；真实 `01有料素材.fig` 与 `Figma-817-native-original.fig`（9,403 节点；含文本/矢量叶子，**不含**带静止形状蒙版的可见内阴影矢量，因此视口场景对真实夹具不适用并如实记为未测）。真实夹具文本目标 `iPhone XR features t`，矢量目标 `Background`。

指标：`firstInt` = 指针按下到首个交互呈现帧；`firstMoved` = 指针按下到首个移动姿态回执；`dom` = 指针按下到合成器 DOM 交互态变化；`activeStarts` = 拖拽窗口内启动的活动捕获请求数；`warmMs` = 停稳后空闲预热捕获耗时；`exactMs` = 松手到精确帧就绪；`rAFp95` 为拖拽期间页面 rAF 间隔。下表为中位数（每臂 2 次；`—` 表示未出现对应事件）。

| 夹具 / 场景 | 基线 `firstInt / firstMoved` | 预热 `firstInt / firstMoved` | 基线 `activeStarts / activeEnd` | 预热 `activeStarts` | 基线 / 预热 `dom` ms | 基线 / 预热 `exactMs` | 基线 / 预热 `warmMs` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 / text | 157.8 / 157.8 | **52.1 / 89.1** | 4 / 107.3 | **0** | 39.1 / 31.3 | 77.5 / 104.1 | 0 / 17.5 |
| 3000 / text | — / — | **54.3 / 378.2**（单跑 25.2 / 73.2） | 2 / 121.1 | **0** | 41.8 / 23.0 | 173.6 / **130.1** | 0 / 26.4 |
| 8192 / text | — / — | **33.4 / 88.3** | 1 / — | **0** | 48.3 / 27.2 | 184.6 / **93.0** | 0 / 19.2 |
| 20000 / text | — / — | **43.1 / 305.9** | 1 / — | **0** | 70.9 / 39.1 | 460.6 / **223.8** | 0 / 22.2 |
| 01有料 / text | — / — | **35.4 / 446.7** | 1 / 303.0 | **0** | 77.2 / 30.9 | 1104.1 / **236.7** | 0 / 95.7 |
| Figma817 / text | 299.5 / 624.7 | **54.2 / 522.0** | 1 / 238.6 | **0** | 71.2 / 48.7 | 987.3 / **460.4** | 0 / 213.7 |
| 300 / vector | 106.6 / 106.6 | **24.3 / 83.5** | 3 / 66.5 | **0** | 34.4 / 20.7 | 66.4 / 77.2 | 0 / 21.3 |
| 3000 / vector | 178.2 / 178.2 | **25.9 / 57.4** | 3 / 99.3 | **0** | 46.3 / 22.6 | 66.5 / 64.0 | 0 / 18.9 |
| 8192 / vector | — / — | **40.9 / 202.9** | 1 / — | **0** | 70.7 / 36.8 | 249.0 / **131.7** | 0 / 29.1 |
| 20000 / vector | — / — | **49.8 / 224.8** | 1 / — | **0** | 76.6 / 46.6 | 500.1 / **164.0** | 0 / 24.4 |
| 01有料 / vector | — / — | **94.7 / 383.2** | 1 / 236.0 | **0** | 73.5 / 29.0 | 548.2 / **246.3** | 0 / 195.2 |
| Figma817 / vector | — / — | **37.0 / 428.0** | 1 / 245.3 | **0** | 60.8 / 32.1 | 830.3 / **296.3** | 0 / 321.7 |
| 300 / viewport | 252.7 / 252.7 | **140.0 / 214.5** | 2 / 217.2 | **0** | 134.0 / 111.9 | 139.0 / 155.9 | 0 / 61.8 |
| 3000 / viewport | — / — | **155.5 / 195.9** | 1 / — | **0** | 171.6 / 115.7 | 303.9 / **165.9** | 0 / 144.5 |
| 8192 / viewport | — / — | **155.5 / 204.8** | 1 / — | **0** | 189.5 / 117.0 | 263.2 / 262.1 | 0 / 149.1 |
| 20000 / viewport | — / — | **388.8 / 538.1** | 1 / — | **0** | 229.2 / 126.0 | 545.1 / **352.1** | 0 / 163.4 |

补充：`overview-vector` 在 3000/20000/01有料 的 `firstInt` 中位数为 39.7–95.7 ms（与 `vector` 同量级或略慢），`warmMs` 与 `vector` 相近；其确认计数在 2 次运行中均为 2 次（首个停稳前方未满足，确认后才预热），未显示额外收益。各预热臂 `idleStartsDuringDrag` 均为 0；`viewport` 场景的首个交互帧仍受无选择点击选择层的约 100–220 ms 主线程停顿影响（基线同样存在且更长），该停顿不由本开关引入。`300 / viewport` 松手收敛中位数（139.0 → 155.9 ms）落在单跑波动范围内（两次原始值 113.8/139.0 对 116.1/155.9），未观察到一致回退。

### 逐位一致与正确性

- 所有 70 次 A/B 运行均完成拖拽、真实键盘 Undo 且无页面错误/致命错误；`committed`、`moved`、`undoRestoredTransform`、`undoPixelMatchesBefore`、`nodeCountStable` 全部为真；选择与选区轮廓可见。
- 每个夹具/场景的全部臂之间，合成器整帧 RGBA SHA-256 在初始、停稳后、Undo 三态均唯一（1/1/1），即基线/预热默认/实验臂像素逐位一致。截图哈希在多数状态一致；少数初始/Undo 截图因瞬时焦点/悬停 chrome 不同而不同，停稳后合成器像素一致。
- 活动拖拽期间未出现额外空闲捕获（`idleStartsDuringDrag=0`）；预热臂不启动活动捕获（`activeStarts=0`），等待空闲捕获的失败被吸收且不发布为可见选择。
- 精确 PNG/导出/读回路径未修改；仓库 `test:render-contracts`（含 `render-flag-policy` 极性与精确不变式）通过。

### 空闲开销

预热捕获为每次停稳上下文一次：合成夹具 17–29 ms（text/vector）与 58–163 ms（viewport，视口倍率更高）；真实 9,403 节点夹具 96–322 ms。进程级内存（`app.getAppMetrics` workingSetKB 前后差）在共享主机上噪声较大（基线也呈大幅波动），不据此声称内存收益/回退；CPU 空闲采样 `cpuPercent` 基线约 2–6%，预热臂相近。预热只在 `allowIdleWarm`（桌面显示策略）且精确停稳、空闲、无手势/交接/错误时调度一次，失败后同上下文不重试。

## 5. 提升后默认构建与 `'0'` 负控复验

提升代码后重新构建三套生产 Vite renderer bundle：环境变量全不设置（`promoted-default`）、三个开关精确 `'0'`（`promoted-kill`）、显式 `'1'`（`promoted-exp`）。产物核对：默认 bundle 的 Vite env 对象不含三个键、helper 收到 `undefined` 故开启；kill bundle env 字面量为 `` `0` ``；exp bundle 为 `` `1` ``。

配对 ABBA（`kill → default → default → kill`）在 3000/20000/01有料 的文本与矢量场景、3000/20000 的视口场景共 32 跑，另加 synthetic-3000 三种场景各一跑 `=1` 对照，共 35 跑全部 exit 0/无错误：

- `promoted-default` 16/16 次空闲预热 1 次、活动捕获 0 次；`promoted-exp` 3/3 次空闲预热 1 次、活动捕获 0 次；`promoted-kill` 16/16 次空闲预热 0 次、活动捕获 1–4 次。
- 3000/text：default `firstInt` 19.4 ms、`firstMoved` 51.6 ms、exact 89.8 ms；kill `firstInt` 155.9 ms、exact 85.9 ms；exp 20.5/51.7 ms。
- 3000/vector：default 29.5/61.5 ms，kill 135.1/135.1 ms，exp 24.7/54.2 ms；20000/text 与 vector 的 kill 均无交互帧，default `firstInt` 36.7/45.5 ms、`firstMoved` 303.8/202.8 ms。
- 3000/viewport：default `firstInt/firstMoved` 135.4/161.9 ms，kill 278.1/278.1 ms，exp 143.7/163.3 ms；20000/viewport default 300.3/522.3 ms，kill 无交互帧。
- 每个夹具/场景所有臂的合成器 RGBA 哈希在初始/停稳后/Undo 三态均唯一（1/1/1）；截图哈希各状态跨臂也均唯一（1/1/1）；拖拽/撤销正确性全部通过。

无探针 clean production bundle 在 synthetic-300 上对 text/vector/viewport 的 default/kill/exp 各跑一次：初始、拖拽后、Undo 合成器像素哈希跨臂完全一致；default 的合成器 DOM 进入交互态耗时 16.4/21.2/97.8 ms，kill 为 64.8/100.4/300.6 ms；松手收敛 default 732.8/739.2/700.1 ms、kill 710.6/1045.7/1025.0 ms（clean 检查器固定等待，绝对值只作方向核对）。选择状态与轮廓在全部运行中可见，节点数稳定。合并最新 `origin/main`（`28c68baf5`）后重新构建 clean bundle 并完成 text default/kill 对拍（像素、截图哈希一致），全部自动化门禁复跑通过。

## 6. 复现与验证

- 结果与原始数据保存在本机 `.local/perf-idle-warm-1220/`（`harness/`、`fixtures/`、`raw/eval-matrix/`、`raw/post-promotion/`、`citations.md`），不入库；本机 `build-inputs.test.mjs`、注册表测试、定向 Vitest、typecheck 见 PR 正文与报告。
- 引用（均已实际抓取核对）：web.dev INP / Rendering performance；MDN `requestIdleCallback`、`Scheduler.postTask`、`PointerEvent.getCoalescedEvents`；WICG Prioritized Task Scheduling；Chromium RenderingNG architecture / data structures；React `startTransition` / `flushSync`；Figma WebGPU 渲染博客。完整 URL 与核对点见 `.local/perf-idle-warm-1220/citations.md`。

## 7. 限制

- 仅一台 M2 Pro / macOS 26 内置 120 Hz 屏 / Electron 44.7.0 / Metal WebGPU / DPR 2；未测外接显示器、Windows、Linux、软件渲染、HDR 或电池状态。
- 共享主机有其他代理构建/基准并发（loadavg 约 9–27），单次移动姿态延迟存在明显抖动（例如 3000/text 预热 73–378 ms）；ABBA 与负数控制可归因方向，但绝对毫秒数应在安静主机复测。CDP screencast/页面 rAF 是合成器/主线程观察，不等同面板物理扫描；未声称物理 120 FPS。
- 真实 `.fig` 夹具不含可用的内阴影+静止形状蒙版矢量，因此 viewport 开关仅在合成夹具上实测；`overview-vector` 未在 300/8192/Figma817 全矩阵重复，仅作组合对照。
- `isDefaultOnFlagEnabled(import.meta.env, ...)` 在 Vite 生产包中读取内联的构建期 env 对象字面量（三个开关在默认构建中不出现，`'0'`/`'1'` 以字面量烘入）；未像严格 opt-in 的 `=== '1'` 分支那样常量折叠为布尔分支，运行时仅多一次极小函数调用，未观察到帧时间回归。
