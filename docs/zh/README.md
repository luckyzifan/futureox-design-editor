<p align="center">
  <img src="../assets/readme-banner.svg" alt="Futureox Design — 本地优先的画布，公开构建。" width="100%" />
</p>

# Futureox Design

<p align="center">
  <strong>本地优先的矢量与界面编辑器。文档语义在 Rust 里。</strong><br />
  开源的界面设计与矢量绘制画布，文件留在你的机器上。
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-3459D4?style=flat-square" alt="AGPL-3.0-only" /></a>
  <a href="ROADMAP.md"><img src="https://img.shields.io/badge/stage-Developer%20Alpha-D9A441?style=flat-square" alt="阶段：开发者 Alpha" /></a>
  <a href="../../rust-toolchain.toml"><img src="https://img.shields.io/badge/core-Rust-242938?style=flat-square" alt="核心：Rust" /></a>
  <a href="../../design-studio/crates/design-native-accel/build.rs"><img src="https://img.shields.io/badge/native-C11%20%2F%20C%2B%2B17%20SIMD-27665A?style=flat-square" alt="原生加速使用 C11 与 C++17" /></a>
  <a href="https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1"><img src="https://img.shields.io/badge/release-v0.0.0.1-3459D4?style=flat-square" alt="Release v0.0.0.1" /></a>
</p>

<p align="center">
  <a href="../../README.md">English</a> · <strong>简体中文</strong><br />
  <a href="#看一段真实操作">演示</a> ·
  <a href="#下载">下载</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="../README.md">文档</a> ·
  <a href="ROADMAP.md">路线图</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="#商业授权与付费服务">商业服务</a>
</p>

<p align="center">
  <img src="../assets/social-preview.png" alt="Futureox Design 桌面编辑器中的内置探索画布：渐变卡片、星形、文字和另一块色彩板" width="100%" />
</p>

<p align="center"><sub>桌面端里的内置探索画布。<a href="../assets/workspace.png">完整窗口</a> · <a href="../assets/README.md">这一帧如何截取</a>。</sub></p>

## 看一段真实操作

<a href="../assets/editor-demo.mp4"><img src="../assets/workspace.png" alt="播放 Futureox Design 的 18 秒桌面录像" width="100%"></a>

[播放 editor-demo.mp4](../assets/editor-demo.mp4)

<p align="center"><sub>
Ubuntu 24.04 上的 Electron 44.7.0，这台机器没有可用的显示 GPU。录像从首页开始，新建设计，打开内置探索画布，平移，从 87.8% 放大到 125%，选中星形并拖动。状态标记一直是 CPU。这段录像没有演示导出。
打开 MP4 会在 GitHub 的文件页播放。README 里的内嵌播放器只能由网页编辑器拖入文件生成；这里使用的令牌做不到那次上传。
<a href="../assets/README.md">录制说明</a>。
</sub></p>

## 同一次操作里的静止画面

<p align="center">
  <img src="../assets/star-edit.png" alt="星形在图层面板和检查器中被选中，拖动后位置为 X 165、Y 235" width="100%" />
</p>

<p align="center"><sub>拖动之后，检查器显示 X 165、Y 235。星形仍是 125×125，图层行停留在这颗星上。界面语言是默认的简体中文。</sub></p>

## 可以读、也可以改的编辑器

Futureox Design 是面向界面排版、矢量绘制和本地设计文件的开源 **Rust 矢量编辑器** 与 **界面设计工具**。它处在开发者 Alpha，目标是成为一个本地优先的 **Figma 替代** 和 **Sketch 替代**：Electron 工作区，不是照片编辑器，也不是这两款桌面应用的完成品。

**Rust 内核**负责文档、几何、布局、历史和文件含义。**WebAssembly** 把内核接到共享的 **React** 渲染器。Electron 补上本地窗口、文件和 SQLite 工作区。画布可以走 **WebGPU 或 CPU 路径**。本地 **Model Context Protocol（MCP）** 适配器调用的是界面使用的同一套编辑事务。

[原生加速层](../../design-studio/crates/design-native-accel/build.rs)使用 **C11** 扫描字节并接入平台接口，使用 **C++17 SIMD** 加速[像素合成](../../design-studio/crates/design-native-accel/csrc/pixel_simd.cpp)和 [GPU 缓冲区差异检测](../../design-studio/crates/design-native-accel/csrc/gpu_buffer_simd.cpp)。WebAssembly 构建走独立的 Rust 路径。跨语言边界、移动 FFI 与标准验收入口见[多语言与着色器边界](LANGUAGE_BOUNDARIES.md)及[标准化验收流程](../testing/STANDARD_ACCEPTANCE_FLOW.md)。

## 可以从这里开始看

| 方向 | 仓库里已经有的基础 | 继续阅读 |
| --- | --- | --- |
| **矢量与界面设计** | 形状、钢笔与路径、图层、文字、填充、描边和蒙版 | [桌面使用方式](USAGE.md) |
| **布局与复用** | 自动布局、组件与实例、变体、本地变量和样式 | [文档索引](../README.md) |
| **本地工作区** | 磁盘上的 Rust / SQLite、保存与恢复 | [桌面开发](../../frontend/design-desktop/README.md) |
| **设计文件** | 原生 `.fd`。FIG、Sketch、SVG、PDF 的导入入口，以及相应说明里写明的导出路径 | [本地文件后端](../../design-studio/crates/design-desktop-backend/README.md) |
| **自动化** | 本地 MCP 适配器，经共享事务查询、修改和导出 | [MCP 说明](../../frontend/design-mcp/README.md) |

文档索引标出的是模块、入口与可执行契约。它不表示每个边界、每块像素和每个操作系统都已验收。

## 开发者 Alpha

欢迎构建、试用，并告诉我们真实工作流在哪里断开。连续缩放、大文件、重效果、格式保真和跨平台桌面体验仍在进行。一项功能覆盖到哪里，以它自己的说明和验证记录为准。

当前方向见[路线图](ROADMAP.md)。[#91](https://github.com/luckyzifan/futureox-design-editor/issues/91)、[#131](https://github.com/luckyzifan/futureox-design-editor/issues/131) 与 [#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) 的最新状态对账见[2026-12-23 跟踪单核对](verification/TRACKER_AUDIT_1696_91_131_20261223.zh-CN.md)。

## 下载

已发布的桌面构建是 [**v0.0.0.1**](https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1)（2026-11-12）。本页不另发新版本。上面的演示是之后在 Linux 上从源码跑起来的窗口，不是那些安装包的复测。

| 平台 | 文件 | 该发布说明里写明的范围 |
| --- | --- | --- |
| macOS（Apple 芯片） | [DMG](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/futureox-design-0.0.0.1-macos-arm64.dmg) | 试过启动、新建设计和首帧。包是临时签名，尚未公证。 |
| Windows x64 | [ZIP](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/futureox-design-0.0.0.1-windows-x64.zip) | 核对过版本和架构。该说明里，实机启动仍待验。包未签名。 |
| Linux x64 deb | [deb](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/futureox-design-0.0.0.1-linux-x64.deb) | 在 Ubuntu 24.04 容器里试过安装、保存和恢复。图形界面检查受容器限制。 |

用 [SHA256SUMS.txt](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/SHA256SUMS.txt) 核对下载。[release-verification.json](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/release-verification.json) 记录各平台说明。

**Windows 现状。** 上表说的是 v0.0.0.1 的发布说明：那个 Windows ZIP 未签名，说明里也记着实机启动未验。当前源码由 `windows-2025` 运行器验证：仓库合约、宿主单测、crate 检查、WASM 构建，以及一个从当前检出构建、自行计算摘要、安装并驱动 Electron 会话的[工作流](../../.github/workflows/release-windows-desktop.yml)。本机验收仍取决于本机 GPU 与显示环境；本次改动没有在真实硬件上做该验收。

## 快速开始

准备 Git、[Rust 工具链](../../rust-toolchain.toml)、Bun 1.5.0（锁定于 `.bun-version`）、Node.js 26+ 和 Python 3。

原生构建还需平台编译工具。macOS 使用 Xcode Command Line Tools，Windows 使用 MSVC 和 Windows SDK，Linux 使用 GCC 或 Clang 及开发头文件。原生构建需要支持 C++17 的编译器，Zig 用于可选的交叉编译检查。

```bash
git clone https://github.com/luckyzifan/futureox-design-editor.git
cd futureox-design-editor
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
(cd frontend/design-client && bun install --frozen-lockfile)
cd frontend/design-desktop
bun install --frozen-lockfile
bun run dev
```

Windows（PowerShell；`.sh` 入口需要 Git for Windows）：

```powershell
git clone https://github.com/luckyzifan/futureox-design-editor.git
Set-Location futureox-design-editor
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
Push-Location frontend/design-client; bun install --frozen-lockfile; Pop-Location
Set-Location frontend/design-desktop
bun install --frozen-lockfile
bun run dev
```

Windows 上 WebView 就是 Electron 的 Chromium，不需要额外显示库。`bun run dev`
用 `desktop-dev` 配置构建，不做 LTO 链接。打包、签名和安装器步骤见
[桌面构建说明](../../frontend/design-desktop/README.md#windows-package-installer-signature-and-update-feed)；
动效导出用的 Windows FFmpeg 从固定 URL、校验 SHA256 的归档获取，不提交二进制。
已知限制：未提供证书时 Windows 包未签名、不做公证、安装器是按用户安装，GPU 验收不在 CI 内。

[桌面使用方式](USAGE.md) · [桌面开发与构建](../../frontend/design-desktop/README.md#develop-and-test) · [本地 MCP](../../frontend/design-mcp/README.md)

### 纯本地桌面定位（无协作、无 Web 服务端）

本仓库仅构建**纯本地离线的 Electron 桌面客户端**与本机 SQLite 工作区（`design-desktop-backend`），不包含任何云端协作、服务器工作区、光标聊天、同伴视角跟随或 Web 版本前后端代码。独立浏览器 Web 编辑器与 PostgreSQL/HTTP 协作服务端已全部拆分至独立的 `futureox-design-web` 仓库维护，并由 `scripts/check-repo-contracts.mjs`（`pure-local-desktop-only` 规则）做硬性门禁拦截。

## 仓库结构

```text
frontend/
├── design-client/                  本地 Electron 桌面客户端专用的 React 渲染器与 WASM
├── design-desktop/                 Electron 宿主、原生桥接与打包
└── design-mcp/                     本地 MCP 协议适配
design-studio/
├── crates/design-foundation/       统一错误码、基础数学、采样、取消令牌与内存账本
├── crates/design-native-accel/     C11 字节扫描、平台接口及 C++17 SIMD 像素与 GPU 缓冲区运算
├── crates/design-noise/            压缩数值查找表（LUT）、裁剪权重与 Gabor 位移场
├── crates/design-geometry/         2D 矢量路径、布尔运算、解析线段、吸附与瓦片规划
├── crates/design-color/            线性/P3/HDR 色彩、预乘混合、ICC/cICP 与图像平面
├── crates/design-raster/           光栅化、覆盖率、面积填充和拖动参数
├── crates/design-runtime/          宿主容量准入、流式大 JSON、有界遥测与工作线程池
├── crates/design-formats/          Sketch 归档与历史、FIG Kiwi 编解码、PDF 对象解析
├── crates/design-gpu-packet/       共享 GPU 场景包与唯一可编辑 WGSL 着色器主源
├── crates/design-model/            文档模型、分页节点存储与热路径 SoA 投影
├── crates/design-text/             文字塑形、字体回退与排版测量
├── crates/design-kernel/           文档、布局、历史、格式互操作、场景图与 CPU/WASM 渲染
├── crates/design-gpu/              原生 GPU 设备、资源与渲染（生产二进制无 tokio）
├── crates/design-desktop-backend/  本地文件、SQLite 与恢复
├── crates/design-agent/            本地 Agent 进程与工具适配
├── crates/design-display-probe/    原生显示器能力与刷新率探测
├── crates/design-mobile-ffi/       C ABI 与 Swift/Kotlin 移动端绑定
├── crates/design-native-napi/      原生 Node-API 加速桥接
├── crates/splash-glyph/            内置 FreeType 字形光栅化与 hinting
└── scripts/                        内核构建与验证工具
scripts/                            本地测试隔离及工程工具
docs/                               架构、使用说明、功能契约与验证结论
testing/                            测试命令与回归夹具
```

界面操作和自动化共用同一套编辑事务。桌面能力通过宿主适配接入。[架构与数据流转](ARCHITECTURE.md) · [开发流程与验证指南](DEV_WORKFLOW.md) · [多语言与着色器边界](LANGUAGE_BOUNDARIES.md) · [如何运行测试](../../testing/README.md) · [文档索引](../README.md)

## 一起把它做得更好

一次有用的改动可以很小：一份复现、一句更清楚的说明、一处翻译，或为一个会失败的边界提供原创夹具。

- **遇到问题**：用 [Bug 表单](https://github.com/luckyzifan/futureox-design-editor/issues/new?template=bug_report.yml)写下版本、步骤和预期结果。
- **有一条工作流**：在[功能建议](https://github.com/luckyzifan/futureox-design-editor/issues/new?template=feature_request.yml)里描述它。
- **准备改代码**：先读[贡献指南](CONTRIBUTING.md)，把差异保持在一件事上，再开 [Pull Request](https://github.com/luckyzifan/futureox-design-editor/pulls)。

较大的功能或架构调整，先在 Issue 里说清楚方向。渲染相关贡献遵循 [AGENTS.md](../../AGENTS.md) 与[渲染优先检查规范](../../.agents/skills/futureox-rendering-first/SKILL.md)，先处理真实的交互问题。

## 商业授权与付费服务

[社区版功能边界](COMMUNITY_SCOPE.md) · [公共协议与示例](https://github.com/luckyzifan/futureox-design-protocol)

遵守 [AGPL-3.0-only](../../LICENSE) 即可商用 Futureox Design。如需为闭源集成或私有化部署洽谈其他授权条款，请通过 [GitHub Issues](https://github.com/luckyzifan/futureox-design-editor/issues/new?template=commercial_support.yml) 联系我们。

我们也提供内网部署协助、设计文件兼容适配与迁移、功能定制、插件与 API 集成、AI 与 MCP 工作流开发、优先修复 Bug 及团队培训等付费服务。

Issue 内容公开可见。请简述需求，勿上传保密设计稿、源代码、密钥或客户资料。

## 贡献者

<p>
  <a href="https://github.com/luckyzifan"><img src="https://avatars.githubusercontent.com/u/148890608?s=96&amp;v=4" width="56" height="56" alt="luckyzifan" /></a>
  <a href="https://github.com/wangly19"><img src="https://avatars.githubusercontent.com/u/45115006?s=96&amp;v=4" width="56" height="56" alt="wangly19" /></a>
  <a href="https://github.com/cursoragent"><img src="https://github.com/cursoragent.png?size=96" width="56" height="56" alt="Cursor Agent" /></a>
</p>

[查看完整贡献记录 →](https://github.com/luckyzifan/futureox-design-editor/graphs/contributors)

[@luckyzifan](https://github.com/luckyzifan) · [@wangly19](https://github.com/wangly19) · [@cursoragent](https://github.com/cursoragent)

也感谢报告问题、参与讨论和测试的人，以及这个编辑器所依赖的开源项目。

## 许可证

Futureox Design 采用 [GNU Affero 通用公共许可证第 3 版](../../LICENSE)，仅适用第 3 版（`AGPL-3.0-only`）。详见[项目声明](../../NOTICE)和[许可范围](../LICENSE_COVERAGE.md)。

此前以 MIT 发布的版本保留[原有授权](../../LICENSES/MIT.txt)。依赖和单独授权的资源保留各自的许可，见[第三方声明](../../THIRD_PARTY_NOTICES.md)。

Copyright (c) 2026 Cookieboty and contributors
