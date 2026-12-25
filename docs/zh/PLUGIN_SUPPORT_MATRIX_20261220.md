# 插件格式 / API / 平台支持矩阵与缺口清单（2026-12-20）

本页固定当前实现边界，避免把“存在宿主”误解为“完整兼容所有插件格式或所有上游 API”。机器可执行的契约在：

- `frontend/design-desktop/src/plugin-package.mjs`（Figma / Sketch / native 本地插件装载、grant、策略）
- `frontend/design-desktop/src/native-plugin-host.mjs`（native CLI ABI 协议 v1/v2）
- `frontend/design-client/src/plugins/rich-host/coverage.ts`（Figma API 覆盖）
- `frontend/design-client/src/plugins/rich-host/`（Figma / Sketch QuickJS 宿主与测试）
- `docs/FIGMA_PLUGIN_HOST_V1.md`、`docs/NATIVE_PLUGIN_ABI_20261220.md`（中文见 `docs/zh/NATIVE_PLUGIN_ABI_20261220.md`）

## 1. 插件格式

| 格式 | 入口/扩展名 | 支持内容 | 明确不支持/边界 |
| --- | --- | --- | --- |
| Figma 风格本地插件 | 文件夹、`.zip`、`.figma` | `manifest.json`（`api: "1.0.0"`）、构建后的 JS 入口、同目录有限 TypeScript 剥离（`.ts`，非 TSX）、UI HTML、命令/参数、声明域名 `fetch`、插件 UI 沙箱窗口 | 不打包 npm/webpack 运行时；不支持 TSX/JSX、装饰器、路径别名、运行时 import；部分 Figma API 仍为 partial/unsupported（见下表和 `coverage.ts`） |
| Sketch 风格本地插件 | `.sketchplugin` 文件夹或 ZIP/`.sketchplugin` 归档 | `Contents/Sketch/manifest.json`、CocoaScript/JS、`@import` 展开、`sketch`/`sketch/dom`/`sketch/ui`/`sketch/settings`/`sketch/async` 兼容层、`DataSupplier`（文本/包内栅格图）、`Context.plugin.urlForResourceNamed`、`Contents/Resources`（编辑器侧资源合计不超过 2 MiB，最多 32 张图像，受包内文件上限约束）、PDF 第一页栅格化、`@skpm/child_process`/`NSTask` 受限进程桥、部分 `NS*`/`MS*`/`AppController` 兼容对象 | 不实现私有 `MSDocument`/`MSLayer` 完整编辑对象；不加载原生 Xcode `.framework`/nib（`print-export` 仍不可用）；无真实编辑器 action/export 自动派发；无文件拖放事件合成；同步 `getStringFromUser` 明确报 `unsupported_api`；`NSUserDefaults` 仅单次运行内存对象；`print-export`/Paddy 复杂选择编辑仍需原生宿主替代实现 |
| 原生 CLI 插件 | `<name>.nativeplugin` 文件夹或 ZIP，`schema: "futureox.native-plugin@1"`，`protocol: 1\|2` | 按 `platform-arch` 指定包内可执行文件；任意语言（Swift/C#/C++/Rust/Go…）实现 JSON stdin/stdout 协议；宿主策略 SHA-256/可选 Ed25519 签名、权限交集、超时/输出/输入上限、无 shell、净化环境、临时目录；协议 v2 支持 document.read/write、storage、network.fetch、ui.open/post/close、ui.message 事件和 host-owned sandbox wrapper | 仅进程 CLI ABI，不加载 `.dylib`/`.dll`/`.so` 到主进程；v2 文档写入是受限字段集合（非完整 Figma/Sketch API）；storage 为本机 `native-plugin-storage.json`；network 走宿主 HTTPS 代理；UI 是现有沙箱窗口且不授予 UI 网络；没有默认 OS 沙箱配置时需要策略 `sandbox.command` 才使用内核沙箱包装器（macOS sandbox-exec 已测，Linux/Windows 需宿主提供包装器）；归档可执行受 16 MiB ZIP 解压上限约束；Windows 要求 `.exe`；C# 需 self-contained apphost；需要宿主显式策略文件，否则一律拒绝 |

## 2. API 一致性

三者共享本地编辑器文档/事务是内部实现，但**公共 API 不是同一套**：

| 能力 | Figma 风格 | Sketch 风格 | Native CLI v1 |
| --- | --- | --- | --- |
| 插件入口 | `figma.*` QuickJS + 沙箱 UI iframe | `require('sketch')`/CocoaScript + 部分原生 ObjC 兼容对象 | 独立原生进程 + JSON stdio 协议 |
| 文档读取/编辑 | supported/partial（覆盖表逐项定义；原子 flush/undo） | supported/partial（通过 Sketch 兼容层映射到共享事务） | v2 部分支持：`document.read` 快照（≤500 节点，省略图片 data URL）+ `document.write` 受限 update/create（≤64 ops，单 undo 事务）；不伪装成 Figma/Sketch 完整节点 API |
| UI | `figma.showUI` 沙箱窗口 + postMessage（部分 API） | `sketch/ui` 提示/通知/输入（同步输入边界明确） | v2 部分支持：`ui.open`/`ui.post`/`ui.close`（复用 Electron 沙箱窗口）+ `ui.message` 事件；无 UI 网络授权、无富 API |
| 存储 | `clientStorage`（本地 SQLite/内存适配） | `Settings`/`clientStorage` 映射 | v2：宿主文件 `<userData>/native-plugin-storage.json`，单值 ≤128 KiB、单插件 ≤1 MiB、≤512 keys；非云端 |
| 网络 | manifest 声明域名 + 宿主代理 | 仅资源/进程桥；无通用网络 API | v2：`network.fetch` 必须经宿主 `plugin-ui-network` public HTTPS allowlist 代理；有效域名 = 清单与策略交集；无直接网络 RPC 绕过 |
| 包资源 | 不适用/未支持包资源目录 | `Contents/Resources` + URL/path API，白名单读取 | 单文件自包含可执行，不自动挂载包内资源 |
| 子进程 | 无 | 默认禁止。读取资源的授权不允许执行程序，仅受信任的宿主适配器可独立批准操作 | 可执行文件本身由宿主策略准入，无宿主 shell |
| DataSupplier | 无（Figma 不同模型） | 文本/图片一次性事务写入 | 无 |
| 事件/action | `figma.on('drop')` 可注册但无合成；selection/document 事件由面板转发 | actionContext 通过 host hook 注入；桌面未自动派发真实导出/选择 action | 请求/响应 + v2 `host-event`（`ui.message`）；无持久编辑器事件循环 |
| 跨格式统一 | **否**；Figma 与 Sketch 分别保持上游命名/语义；覆盖表是事实来源 | 同左 | 独立宿主 RPC 协议；不伪装成 Figma/Sketch API |

## 3. 平台与原生实现

| 平台/目标 | Electron 桌面壳 | 原生加速/平台层 | 实机验收状态 |
| --- | --- | --- | --- |
| macOS（Apple Silicon 为主） | Electron 44 + 平台菜单/文件对话框/窗口集成 | Rust/WASM 内核 + C11/C++17 SIMD；`coretext_outline.c`、`apple_iosurface.c` 链接 CoreText/CoreGraphics/CoreFoundation/IOSurface；原生 render loop Metal | 开发/部分真 GPU Electron 已验证；非全部版本矩阵 |
| Windows x64/arm64 | Electron + 平台菜单/文件对话框/进程树/原子替换/GPU 策略；CI `windows-2025` 构建与测试 | Rust/WASM 内核 + C11/C++17 SIMD；`dwrite_outline.cpp`、`win_dxgi_shared.cpp` 链接 DWrite；`design-render` 默认 wgpu/DX12（FXC/DXC 可配） | 有 CI 与打包工作流；真实 Windows 硬件 GUI/GPU 验收仍按发布记录逐次确认，未在本轮实机运行 |
| Linux x64（以及 Android 文件边界） | Electron + 平台菜单/文件对话框/MIME/窗口集成 | Rust/WASM 内核 + C11/C++17 SIMD；`linux_dmabuf.c`、平台共享内存；原生 render loop 使用 wgpu/Vulkan 配置 | 有 Ubuntu 容器构建/部分实窗记录；真实硬件 GPU/桌面验收未在本轮运行 |
| 移动绑定 | — | `design-mobile-ffi`：iOS Swift/IOSurface、Android Kotlin + C++17 JNI/NDK | 属于移动/跨平台 FFI 边界，不是 Electron 桌面实现 |
| Swift / C# 桌面重写 | **没有** | Swift 仅存在于移动端绑定 `design-mobile-ffi/bindings/apple/FutureoxMobileEngine.swift`；仓库没有 C# 桌面/后端实现；桌面原生层是 Rust + C11/C++17，而不是 Swift/C# 三套壳 | 原生 CLI 插件可用任意语言编译出的可执行文件（包括 Swift/C# 自包含 apphost/C++），但桌面程序本身未按语言重写 |

结论：Electron 桌面端是**跨平台共享壳 + Rust/WASM + C/C++ 平台层**，不是三平台各用 Swift/C#/C++ 重写。原生 CLI 插件 v1 支持 Swift/C#/C++ 等语言产出的可执行文件，但加载/执行策略统一由宿主控制。

## 4. 缺口清单（按优先级）

1. **Figma API 缺口**：以 `frontend/design-client/src/plugins/rich-host/coverage.ts` 的 `partial`/`unsupported` 行为准；包括云端/团队库、部分变量/样式/注释/参数提示等。没有完成全 Figma API 对齐。
2. **Sketch API 缺口**：私有 `MSDocument`/`MSLayer`/`MSDefaultStyle`、Xcode framework/nib、`print-export`、真实 action 自动派发、`drop` 事件合成、同步交互输入。
3. **Native CLI ABI 剩余缺口**：协议 v2 已有 document/storage/network/UI RPC 和可选宿主沙箱包装器，但文档写入仅为受限字段集合，未暴露完整 Figma/Sketch API；UI 不授予网络/无 DOM 插件消息双向富协议（仅 ui.message 事件）；无默认跨平台沙箱配置（Linux bwrap/Windows AppContainer 需宿主提供 `sandbox.command` 包装器并未实机验证）；不支持进程内动态库插件（有意限制）；无仓库内 C# 编译/运行验证（本机无 `dotnet`）。
4. **平台验收缺口**：Windows/Linux 真实硬件、真实 Electron 窗口、不同 GPU/驱动和签名/公证发布仍需对应环境验证；本轮验证是 macOS 离线 Node/QuickJS/本地可执行文件。
5. **插件分发/权限体验**：宿主策略文件为手工/宿主配置，尚无图形化“信任原生插件/检查签名”管理界面；发布签名、密钥轮换与撤销流程需后续设计。
