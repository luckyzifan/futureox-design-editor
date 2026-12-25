# 本地测试使用方式

从仓库根目录执行以下命令。测试规范和发布门槛分别见测试贡献指南和渲染优先验收规范。

使用[本地回归与实窗性能验收](../docs/verification/LOCAL_REGRESSION_FLOW.zh-CN.md)选择快跑、现成 Electron 产物对照和性能用例。

## 准备依赖

使用仓库固定的 Rust 工具链、Node.js 26+、Bun 1.5.0（锁定于 `.bun-version`）、Python 3 和 `wasm-bindgen-cli 0.2.130`。以下命令用于首次配置和 WASM 重建。[Rust 工具链](../rust-toolchain.toml)

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
(cd frontend/design-client && bun install --frozen-lockfile && bun run build:kernel)
(cd frontend/design-desktop && bun install --frozen-lockfile)
```

Windows（PowerShell）用同样的命令；`bun` 与 `node` 都在 PATH 上即可：

```powershell
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
Push-Location frontend/design-client; bun install --frozen-lockfile; bun run build:kernel; Pop-Location
Push-Location frontend/design-desktop; bun install --frozen-lockfile; Pop-Location
```

`.sh` 入口（`test-high-zoom.sh`、`test-new-features.sh`）需要 Git for Windows 提供的
`bash`。Windows 上可用等价包装脚本，参数原样转发：

```powershell
powershell -NoProfile -File test-high-zoom.ps1 --list
powershell -NoProfile -File test-new-features.ps1 --log-dir .\test-results
```

没有 `bash.exe` 时包装脚本以退出码 2 失败并说明原因，不会伪装成已运行。MCP
的 `test:integration` 在 Windows 使用命名管道（`\.\pipe\futureox-design-*`），
Unix 套接字的权限与符号链接用例在 Windows 显式跳过并给出理由。桌面宿主全套
单测在 Windows 使用 `npm run test:windows-ci`：它运行能通过的套件，并逐条打印
被排除套件或单个用例的原因（见 `frontend/design-desktop/test/windows-ci-exclusions.mjs`）。

Rust 变更后，从当前源码重建用于前端测试的 WASM 和受影响的原生程序。只跑 Node 合约时，按具体测试安装依赖。包含 Git LFS 指针的外部夹具需先取回对应文件。测试脚本按原始错误报告缺少的构建、库或输入。

## 按改动选择入口

| 范围 | 仓库根目录命令 |
| --- | --- |
| TypeScript 与指定 Vitest 用例 | `(cd frontend/design-client && bun run typecheck)`。用 `bun run test src/相应文件.test.ts` 指定用例，或用 `bun run test` 运行默认 Vitest 配置 |
| 共享客户端 Node 合约 | `(cd frontend/design-client && bun run test:render-contracts && bun run test:renderer-contracts && bun run test:node-entries)` |
| 相机交接或高倍率 | `(cd frontend/design-client && bun run test --config camera-handoff.vitest.config.ts)` 或 `bash test-high-zoom.sh` |
| 桌面宿主合约 | `(cd frontend/design-desktop && bun run build:host && bun run test)` |
| Rust 基础与几何叶节点 crate | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-foundation -p futureox-design-noise -p futureox-design-geometry -p futureox-design-runtime` |
| Rust 内核和 SQLite 后端 | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel -p futureox-design-desktop-backend`（纯核心渲染/场景图检查可加 `--no-default-features --lib` 跳过可选格式子系统） |
| 标准化 7 阶段验收与紧缩性能门禁 | `node scripts/run-acceptance.mjs --stages=contracts,concurrency,human-ops,boundaries,perf-gate,cleanup-audit` 或单跑 `node scripts/capture-perf-report.mjs --check` |
| MCP 协议与客户端 | `(cd frontend/design-mcp && npm run check && npm test)` |
| MCP 实际本机传输 | `(cd frontend/design-mcp && npm run test:integration)`，使用测试 bridge 和真实 Unix socket |
| Electron 运行与打包 | 先构建当前应用，再按[桌面开发说明](../frontend/design-desktop/README.md#develop-and-test)运行 `test:smoke`、`test:e2e-regression` 或打包验收。硬件 GPU 和打包交互另选具名驱动 |
| 统一分层端到端回归流水线 | 先构建 `node frontend/design-desktop/scripts/build.mjs --release`，再运行 `node scripts/run-test.mjs -- node scripts/run-regression-suite.mjs`（支持 `--list`、`--tier=fast\|standard\|full`、`--stage=<id>`、`--json-out=/abs/report.json`） |
| 运行器与夹具策略 | `node --test scripts/test-entrypoints.test.mjs scripts/run-regression-suite.test.mjs testing/fixture-policy.test.mjs frontend/design-desktop/test/test-runner.test.mjs` |

包脚本的确切选择见 [客户端](../frontend/design-client/package.json)、[Electron](../frontend/design-desktop/package.json)和 [MCP](../frontend/design-mcp/package.json)的清单。`*.test.mjs` 通常由 Node 测试运行器收集，`*.test.ts(x)` 通常由 Vitest 收集，以包脚本和专用配置为准。本工作树按包提供执行入口；`.github/workflows/` 的运行范围见各工作流定义，Issue/PR 模板本身不运行测试。

`test:preparation` 对照当前源码构建的原生 `design-prepare` 与 WASM。二进制使用非默认位置时通过 `DESIGN_PREPARE_BINARY` 指定。

```sh
cargo build --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --bin design-prepare
(cd frontend/design-desktop && bun run test:preparation)
```

显式 SQLite/sidecar 合约需要当前源码构建的 `futureox-design-desktop-backend`。运行前检查对应测试的二进制路径。`DESIGN_TEST_SKETCH`、`DESIGN_TEST_FIG` 和 `SKETCH_FIXTURE` 接收可选外部语料。`DESIGN_REQUIRE_PRIVATE_FIXTURES=1` 使前两项在缺输入时失败。

字体生成测试需要 Python 3.10+ 和 [fontTools 锁定版本](font-fixtures-requirements.txt)。先在测试虚拟环境安装该清单，再通过 `PYTHON` 指向该环境的解释器。可单独运行 `bun run test src/automation/multifont-e2e.test.ts`，默认字体与导出文件随测试清理。调试时用 `MULTIFONT_EVIDENCE` 保留输出。

## 隔离临时环境

会创建测试 profile、构建副本或临时工作树的命令使用隔离运行器。[run-test.mjs](../scripts/run-test.mjs)

```sh
node scripts/run-test.mjs -- node --test frontend/design-desktop/test/test-runner.test.mjs
node scripts/run-test.mjs --worktree=baseline=HEAD^ --worktree=candidate=HEAD -- git status --short
```

运行器从调用目录启动命令。提供 `--worktree` 时取已提交版本，在第一个 detached checkout 中开始执行，其余 checkout 可通过 `FUTUREOX_TEST_RUN_DIR/<name>` 访问。用当前含未提交变更的工作区时省略 `--worktree`。将临时安装包、SDK、配置和生成文件置于 `FUTUREOX_TEST_RUN_DIR` 或其 `tmp/` 内。仓库正常的增量构建依赖仍按构建命令使用。

手工创建隔离 `git worktree` 并行开发或验证 PR 时，避免复制 `node_modules` 或冷编译整套 `target/`：直接运行 `node scripts/prepare-worktree.mjs --worktree=/abs/path/to/worktree`，它会将三个前端包的 `node_modules` 符号链接到主仓库、通过 APFS `cp -cR` / Linux `--reflink` 零额外磁盘块克隆 `desktop-dev/{deps,build,.fingerprint}`（无 `.cargo-lock` 锁竞争），并水合已编译的 WASM 绑定；任务合并或放弃后立即移除临时 worktree 与本地分支。实窗像素门禁默认严格要求原生密度 WebGPU 帧；仅在验证已记录的精确 CPU 冷启动回退契约时显式传入 `--accept-cpu-fallback`（或 `FUTUREOX_ACCEPT_CPU_FALLBACK=1`）。

工作树建在主检出目录之内（例如 `.local/worktrees/`）时，Cargo 会把主检出的 `.cargo/config.toml` 与工作树里的同一份叠加，`[target.<triple>] rustflags` 出现两次，原生单元的指纹随之改变，克隆来的缓存会被整体重编。脚本此时输出 `cargo.stackedConfig: true` 和 `recommendedEnv.CARGO_ENCODED_RUSTFLAGS`（宿主目标的单份 flags）；在该工作树运行 cargo 前导出这个变量，克隆的依赖单元即按主检出的指纹复用。配置里的 rustflags 无法还原成单份时输出 `cargo.nativeReusable: false` 与原因，此时不要自行覆盖。

运行器设置 `TMPDIR`、`TMP`、`TEMP`，退出时按顺序关闭可追踪的测试进程、注销它创建的工作树并删除临时目录。macOS 和 Linux 的 SIGINT/SIGTERM 路径覆盖该次运行的进程组。另行分离的浏览器或 Electron 会话由各自驱动关闭。尽量以前台命令启动测试。

## 输出与结论

普通合约测试输出到终端。高倍和新功能脚本使用 `--list` 查用例，使用 `--log-dir "$PWD/test-results"` 时写入日志。需要截图、CPU profile 或 JSON 明细时传给驱动输出目录。以下命令用指定文件做桌面高倍检查。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-high-zoom-sketch.mjs \
  --fixture=/absolute/fixture.sketch
```

临时调试时可另加 `--output="$PWD/test-results/high-zoom"`。私有对照通过参数或环境传入输入。`DESIGN_FIGMA_REFERENCES` 指向含 `cases.json` 的参考目录，`DESIGN_CACHE_FIXTURE` 指向缓存回归所需的本地作者文档 JSON。源码与历史构建有固定哈希的用例需要与之匹配的输入。

真实 Sketch 和 FIG 的交互对照使用各自源码构建的桌面应用。脚本通过实际文件输入打开原件，在独立配置目录运行，记录原件哈希、窗口截图、模型几何及工作副本重开结果。

```sh
node frontend/design-desktop/scripts/build.mjs --release
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/absolute/117.sketch --layer=117
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/absolute/test.sketch --material=banner-中文
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/absolute/Figma-817-native-original.fig --layer=02_E-Commerce_Products
```

大 Sketch 使用 `--material` 指定完整画板中的一个可编辑素材。FIG 文件的导入和首帧检查使用 `--open-only`。比较不同版本时，可用 `--application` 指向相应工作树的绝对 `frontend/design-desktop` 路径，并分别保存结果到新建的 `--output` 目录。

### Figma 静态参考 CPU 像素门禁

准备当前源码的 WASM，然后从仓库根目录执行。默认检查 20 个固定 SHA-256 和尺寸的根 PNG、仓库内参考包及其已声明的案例。`--root-only` 可只运行根案例。

```sh
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels --root-only
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels --by-exporter
DESIGN_FIGMA_REFERENCES=/absolute/optional-pack \
  node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels
```

`--by-exporter` 读取参考包自身的 PNG 导出来源。已确认的 Chrome 界面导出使用 `figmaBrowser`，MCP 下载使用 `figma`。报告的 `countsByExporter` 分别给出两端结果，重复出现的原图可按完全相同的 PNG 字节追溯来源，其余未归属项列为 `unattributed`。每项仍校验原 PNG 哈希并比较全部 RGBA 字节。桌面导出对话框中的「PNG 渲染参考」可选择同一目标，默认跟随文档。


命令用生产 WASM 的 CPU `figma` 路径，与内置纯 JS 确定性 PNG 解码器得到的原始 RGBA 逐字节比较，不依赖 Python 或 Pillow。JSON 输出包含每个案例的状态、差异像素数、第一个差异及双方 RGBA 哈希。像素差异、缺图、校验失败或渲染错误使退出码为 1。标记为不可比较的映射和未配置案例的 PNG 会列出原因。仓库文字模板缺少引用 PNG 时逐项显示为 `missing`，采样条件记录在 `text-2026-10-09/provenance.json`，不得用合成渲染替代。外部参考包是额外输入，保留它的 `cases.json` 格式。

汇总包中重复出现的参考仍逐项核验文件。文档、渲染参数和参考 PNG 三者一致时复用同一比较，报告中的 `reused` 标出这些行。

这条门禁测量静态 PNG 和 CPU 渲染。Figma 原生窗口、编辑操作、Products 和 GPU 路径需要相应的实测记录。

### Figma 文字像素对照

在 Figma 校准文件中运行生成脚本，用已配置的 sRGB 设置导出选中画板。保留 `KernelTextQA-*.png` 和 `KernelTextQA-*@2x.png` 文件名。准备脚本按七组 1×、2× 画板核对尺寸，并为原像素文件计算 SHA-256。[画板生成脚本](../frontend/design-client/public/fidelity/text-2026-10-09/create-in-figma.js)

```sh
node scripts/run-test.mjs -- sh -c '
  pack="$FUTUREOX_TEST_RUN_DIR/text-references"
  node frontend/design-client/scripts/prepare-figma-text-references.mjs "$1" "$pack" &&
    (cd frontend/design-client && DESIGN_FIGMA_REFERENCES="$pack" bun run test:figma-software)
' sh /absolute/path/to/figma-pngs
```

为 `test:figma-software` 加 `--prepare-only` 可检查清单、尺寸和哈希。默认 `figmaSoftware` 与可选的 `--raster-profile=figma` 都对 CPU、WebGPU、WebGL2 逐个读回 RGBA。比较浏览器 PNG 时，`--raster-profile=figmaBrowser` 走产品支持的 CPU 导出入口。报告记录实际 profile 和后端。

将需要长期引用的实际结论写成 Markdown。可复跑的断言、脚本、必要金图和小型固定夹具保留在代码与夹具目录。复核完成后删除本轮临时日志、截图、profile、数据库副本与构建副本。结论格式和已有记录见验证结论。

### ICON100 与十份真实 117 的导入和导出

安装上文的前端依赖与 WASM，并为 `@playwright/test` 安装匹配的 Chromium。ICON100 使用带 Pillow 的 Python 3；可用 `PYTHON` 指定解释器。真实 117 使用 Git LFS 的 `testing/fixtures/user-regression-20261109/117.sketch`，运行时核对输入大小与清单 SHA-256。从仓库根目录运行以下命令。

```sh
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-icons
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-117-copies
```

保存 JSON 时，给 ICON100 传入一个新的绝对输出文件路径。给 117 依次传入同一原始文件的绝对路径和一个新的绝对输出文件路径。脚本使用本机回环地址和独立的浏览器进程，同时记录源码提交、工作树状态、WASM 哈希和浏览器版本。

ICON100 的两份 ZIP 各有 100 个图标的三档 PNG，独立 Python 像素模板复核每一项。117 脚本在同一空文档中十次调用生产导入操作，验证每份节点、资源、撤销/重做、跨副本编辑隔离及 FD 重开后的十个实际导出。

同一组用例还有双后端设备丢失恢复。它需要可用的图形桌面和带 WebGPU/WebGL 2 的有窗口 Chromium。默认使用 Playwright 匹配的完整 Chromium，也可以用 `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome` 选择本机 Chrome。测试使用独立临时浏览器配置，可给命令传入新的绝对 JSON 输出路径。

```sh
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-device-recovery
```

在每个后端上，先核对提交前取消、收到首块后取消，随后用既有开发测试接口执行实际 GPUDevice 销毁或 WebGL 上下文丢失。切换文档后检查替代设备、编辑、撤销、重做和 PNG 完整像素。

### 变换、缩放和阴影的成对对照

为同一个平台的两个工作树分别构建当前内核与 Electron。以下命令在候选根目录运行。`BASE` 是已构建的对照工作树绝对路径。性能测量期间暂停其他构建和计时。

```sh
node scripts/run-test.mjs -- bun frontend/design-client/scripts/check-spatial-pose-capacity.mjs
node scripts/run-test.mjs -- bun frontend/design-client/scripts/benchmark-affine-preparation.mjs "$BASE"
CANVAS_NESTED_POSE_METRICS=1 node scripts/run-test.mjs -- bun run --cwd frontend/design-client test --maxWorkers=1 --reporter=verbose --disableConsoleIntercept --silent=false src/canvas-nested-pose.test.ts -t replay
for revision in "$BASE" "$PWD" "$PWD" "$BASE"; do
  node scripts/run-test.mjs -- bun frontend/design-client/scripts/benchmark-nested-drag.mjs "$revision" 20000
done
```

场景包用两份 WASM 交替执行。画布几何对照要在两个工作树中运行同一份 `canvas-nested-pose.test.ts`。窗口回放会在各自独立的配置中打开同一生成器构造的 FD。程序选中嵌套叶子后由 Playwright 向真实窗口派发鼠标动作。可选 `--trace-json` 记录编辑期间整份文档序列化的耗时和 UTF-16 长度。诊断和普通计时应分开。`benchmark-nested-drag.mjs` 还支持 `--variant`、`--thresholds` 与 `--json-out`（多选、Auto Layout 拖出、Alt 复制、跨画板、缩放、手型平移变体及 §8 阈值门禁），指标定义与运行方式见 `docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md`。

硬件阴影测试从 Git 读取对照的 GPU 模块与着色器，双方使用同一场景包。省略 `--sampled` 测单平面，添加 `--controls` 测混合、HDR 和高倍分条。

```sh
node scripts/run-test.mjs -- sh -eu -c '
  node frontend/design-client/scripts/benchmark-shadow-passes.mjs --baseline "$1" --sampled --output "$FUTUREOX_TEST_RUN_DIR/shadows.json"
  cat "$FUTUREOX_TEST_RUN_DIR/shadows.json"
' sh "$(git -C "$BASE" rev-parse HEAD)"
```

117 的第三个位置参数可指定新的私有 FD 输出路径。生成器将十次真实导入的页面排成三列，验证保存重开后的布局、历史与独立编辑。以下命令在两个桌面重放相同 FD，输出合成画布的哈希，退出时删除原始截图和 FD 副本。也可以给图标、导入和采样测试设置 `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome`。

```sh
node scripts/run-test.mjs -- sh -eu -c '
  out="$FUTUREOX_TEST_RUN_DIR"
  node frontend/design-client/scripts/check-real117-append.mjs "$PWD/testing/fixtures/user-regression-20261109/117.sketch" "$out/import.json" "$out/grid.fd"
  for name in base candidate; do
    tree="$PWD"
    if [ "$name" = base ]; then tree="$1"; fi
    node frontend/design-desktop/scripts/check-real-canvas-regression.mjs --application="$tree/frontend/design-desktop" --open-only --verify-compositor-pixels --fixture="$out/grid.fd" --output="$out/$name"
    cat "$out/$name/result.json"
  done
' sh "$BASE"
```
