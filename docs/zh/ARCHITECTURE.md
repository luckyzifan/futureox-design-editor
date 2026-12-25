# Futureox Design 架构与数据流转

本文档是 Futureox Design 当前主线代码库（纯本地离线 Electron 桌面客户端）的系统架构与核心数据流说明。设计取舍与机械门禁以仓库根目录的 [AGENTS.md](../../AGENTS.md)、[scripts/check-repo-contracts.mjs](../../scripts/check-repo-contracts.mjs) 与 [scripts/check-ratchets.mjs](../../scripts/check-ratchets.mjs) 为最高事实源。

> 配合阅读：[English](../ARCHITECTURE.md) · [开发流程、隔离分支与分层验证指南](DEV_WORKFLOW.md) · [多语言与着色器边界](LANGUAGE_BOUNDARIES.md) · [标准化 7 阶段验收流程](../testing/STANDARD_ACCEPTANCE_FLOW.md)

---

## 1. 产品定位与六大架构不变量

本仓库**仅构建纯本地离线的 Electron 桌面客户端与本机 SQLite 工作区**。独立浏览器 Web 编辑器、云端工作区、PostgreSQL/HTTP 服务端与实时协作能力全部拆分在独立的 `futureox-design-web` 仓库，由 `scripts/check-repo-contracts.mjs`（`pure-local-desktop-only`）硬性拦截。

| 原则 | 架构含义 | 强制门禁 / 关键代码入口 |
| --- | --- | --- |
| **1. 纯本地离线桌面** | 文件与工作区留在用户本机；不引入云端同步、协作光标或 Web 后端。 | `scripts/check-repo-contracts.mjs` (`pure-local-desktop-only`) |
| **2. 精确输出优先** | PNG/SVG/PDF 导出、读回、HDR 与软件参考路径永不为交互优化让步；实验渲染开关一律默认关闭。 | `frontend/design-client/src/kernel/render-flag-policy.ts` |
| **3. 宿主策略主导** | 刷新率、GPU 预算、适配器选择、文件权限和插件权限仅由可信 Electron 主进程决定，不由文档或调用方推导。 | `frontend/design-desktop/src/display-policy.mjs`、`gpu-working-budget.mjs`、`gpu-preference.mjs` |
| **4. 失败关闭与原子提交** | 拒绝未知字段与越权操作；磁盘写入采用哈希乐观锁 + 同目录原子替换，不静默跳过或局部提交。 | `design-studio/crates/design-desktop-backend/src/protocol.rs`、`frontend/design-desktop/src/atomic-replace.mjs` |
| **5. 内容无关的有界诊断** | 本地诊断默认关闭、内存有界，不泄露文档/节点 ID、本机路径、载荷或原始异常文本。 | `frontend/design-client/src/kernel/frame-measurements.ts`、`frontend/design-desktop/src/host-diagnostic-log.mjs` |
| **6. 诚实验证边界** | 单测、jsdom、CPU 或对象编译只证明各自路径，不外推为真 GPU Electron 或真机验收。 | [STANDARD_ACCEPTANCE_FLOW.md](../testing/STANDARD_ACCEPTANCE_FLOW.md) · [LOCAL_REGRESSION_FLOW.zh-CN.md](verification/LOCAL_REGRESSION_FLOW.zh-CN.md) |

---

## 2. 总体系统分层架构

Futureox Design 采用 **“单一 Rust 语义内核 + Electron 可信宿主 + 沙箱化 React 渲染器 + 可选进程外/进程内原生引擎”** 的分层架构：

```mermaid
flowchart TB
    subgraph Ext["外部本机客户端（同机同用户）"]
        AICli["Claude / Codex / Kimi / DSH"]
        MCP["frontend/design-mcp\nstdio / Loopback HTTP 适配器"]
        AICli <--> MCP
    end

    subgraph Renderer["Electron Renderer 进程（沙箱开启 / Node 禁用 / contextIsolation）"]
        UI["React UI / 图层 / 检查器 / Canvas.tsx"]
        Auto["共享自动化事务层\nsrc/automation/ + Editor.change"]
        PluginHost["QuickJS 插件宿主\nsrc/plugins/（无 unsafe-eval）"]
        RenderSched["画布调度与呈现\nProgressiveSurface / tile-scheduler / WebGPU & CPU Worker"]
        Wasm["design-kernel WASM\n（文档 / 布局 / 历史 / 场景编译 / 精确 CPU 参考）"]
        UI --> Auto
        PluginHost --> Auto
        Auto --> Wasm
        UI --> RenderSched
        RenderSched --> Wasm
    end

    subgraph Main["Electron 主进程（可信宿主：frontend/design-desktop）"]
        HostPolicy["宿主策略中心\n刷新率 / GPU 预算 / 内存准入 / 窗口权限"]
        Dialogs["原生文件与目录授权\nworkspace-roots / host-file-picker"]
        AutoBridge["本地自动化桥\nautomation-bridge（Unix Socket / 命名管道）"]
        NativeBridge["原生渲染与 N-API 桥\nnative-render (FRB1/FRS1) / native-napi-bridge"]
        PluginProc["原生插件与 UI 网络代理\nnative-plugin-host / plugin-ui-network"]
    end

    subgraph Native["Rust 原生进程与进程内加速（design-studio）"]
        Backend["design-desktop-backend\nstdio 64 MiB 帧 / SQLite / 原子写 / recovery-v1"]
        GPU["design-gpu (design-render)\nwgpu Metal·DX12·Vulkan / CPU Tiled（无 tokio）"]
        Napi["design-native-napi（opt-in）\n进程内 Node-API v8 内核桥"]
        Agent["design-agent\n独立本地 Tokio Agent 进程"]
        Probe["design-display-probe\n广色域 / SDR 白电平 / ICC 摘要探测"]
        NativeCli["Native CLI 插件子进程\nfutureox.native-plugin@1 (ABI v1/v2)"]
    end

    subgraph Disk["本机持久存储"]
        FD[".fd / .fig / .sketch / .svg / .pdf"]
        SQLite["SQLite 工作区与目录\ncatalog-v1.sqlite3 / clientStorage"]
        Recovery["崩溃恢复区\nuserData/recovery-v1 (≤16 快照)"]
    end

    MCP <-->|"本机 Socket + 临时令牌"| AutoBridge
    AutoBridge <-->|"IPC 路由（受限方法白名单）"| Auto
    HostPolicy -->|"启动参数 + 冻结 preload 策略"| RenderSched
    UI <-->|"不透明能力句柄 IPC"| Dialogs
    Dialogs <-->|"JSON-Lines stdio"| Backend
    RenderSched -.->|"opt-in 探针 / 原生渲染 IPC"| NativeBridge
    NativeBridge <-->|"FRB1 / FRS1 SHM"| GPU
    NativeBridge -.->|"FUTUREOX_NATIVE_NAPI=1"| Napi
    HostPolicy --> Probe
    Main <--> Agent
    PluginProc <-->|"SHA-256 策略校验 + 进程协议"| NativeCli
    Backend <--> FD
    Backend <--> SQLite
    Backend <--> Recovery
```

### 2.1 当前主线模块版图

工具链基线：Rust `1.99.1`（见 [rust-toolchain.toml](../../rust-toolchain.toml)）、`wasm-bindgen-cli 0.2.130`、Bun `1.5.0`（见 [.bun-version](../../.bun-version)）、Node `26+`、Electron `44.7.0`。

#### 前端与本地自动化包（`frontend/`）

| 包路径 | 职责与边界 |
| --- | --- |
| `frontend/design-client` | 共享 React UI、工具状态机、自动化事务引擎（`src/automation/`）、QuickJS 插件运行时（`src/plugins/`）、画布调度与 WebGPU/CPU Worker（`src/kernel/`）；核心代码不直接依赖 Node/Electron API。 |
| `frontend/design-desktop` | Electron 主进程、preload 冻结能力暴露、宿主策略（显示刷新率/GPU 预算/冷启动退避/内存清理）、原生文件授权、Rust Sidecar 生命周期、本地 MCP Socket 桥、插件窗口隔离与三端打包脚本。 |
| `frontend/design-mcp` | 本机 MCP 协议适配器（stdio / Loopback HTTP），提供 `design_*` 及受控兼容门面，转发至主进程 `automation-bridge.mjs`，自身不维护第二套文档模型、不做文档 eval。 |

#### Rust Workspace Crates（`design-studio/Cargo.toml`，共 19 个）

| 层次 | Crate | 核心职责与安全属性 |
| --- | --- | --- |
| **基础与加速层** | `design-foundation` | 统一错误码（`error_codes.rs`）、基础数学、RGBA8 采样原语、取消令牌与内存账本。 |
| | `design-native-accel` | C11 字节扫描与硬件 SHA-1/256、C++17 SIMD 像素/色彩/GPU 缓冲区差异核、跨平台 mmap 帧槽、CoreText/DirectWrite 字形轮廓桥；每个内核配有 Rust/WASM 标量 oracle。 |
| | `design-noise` | 确定性压缩数值查找表（LUT）、裁剪权重表与 Gabor 位移场。 |
| **核心引擎层** | `design-geometry` | 2D 矢量路径、有理曲线、布尔运算、吸附、智能参考线与瓦片/缩放规划。 |
| | `design-color` | 扩展线性 / Display-P3 / HDR 色彩空间、ICC/cICP 解码、预乘混合、渐变、mipmap 与认证滤镜（patch 审定版 `vendor/moxcms`）。 |
| | `design-raster` | CPU 扫描线覆盖率、解析区间程序、光栅蒙版与拖动阶段性能计数。 |
| | `design-text` | 纯 Rust 字体模型、OpenType/AAT 塑形（`harfrust`/`skrifa`）与无 hinting 字形轮廓测量。 |
| | `splash-glyph` | 内置 FreeType 灰度字形光栅化（对齐 Poppler Splash 加载标志）。 |
| | `design-runtime` | 宿主拥有容量准入、流式大 JSON 索引、有界渲染遥测、原生工作线程池与 FFmpeg 视频编码桥。 |
| | `design-formats` | 有界 Sketch 归档与历史、FIG Kiwi 流、PDF 对象解析（与场景及渲染器解耦）。 |
| | `design-gpu-packet` | 共享 v7 GPU 场景包 DTO 与**唯一可编辑 WGSL 着色器主源**（`shaders/`），`#![forbid(unsafe_code)]`。 |
| | `design-model` | 文档 Schema、分页节点存储与热路径 SoA 投影，`#![forbid(unsafe_code)]`。 |
| **内核与渲染层** | `design-kernel` | 单一编辑内核：文档模型、自动布局、撤销历史、格式互操作、场景图、WASM 导出与精确 CPU 参考渲染，`#![forbid(unsafe_code)]`。 |
| | `design-gpu` | 原生 `wgpu`（Metal / DX12 / Vulkan）与 CPU 瓦片渲染二进制 `design-render`；生产二进制不链接 `tokio`，`#![forbid(unsafe_code)]`。 |
| **宿主与跨端层** | `design-desktop-backend` | 本机文件会话、SQLite 目录与工作区、原子保存、崩溃恢复与插件存储 sidecar，`#![forbid(unsafe_code)]`。 |
| | `design-native-napi` | 可选 opt-in 进程内 Node-API v8 内核桥（`FUTUREOX_NATIVE_NAPI=1`），消除 stdio 帧编解码与子进程跳转，panic 全部经 `catch_unwind` 转为结构化错误。 |
| | `design-agent` | 独立本地 Tokio Agent 核心，负责页面生成、细节编辑路由与工具协议适配。 |
| | `design-display-probe` | 可信宿主显示器探测（Windows 高级色彩、SDR 白电平与 ICC 摘要）。 |
| | `design-mobile-ffi` | 零 JSON C ABI 移动端宿主桥（Apple Swift + IOSurface、Android Kotlin + C++17 JNI/NDK）。 |

#### 本地开发与工程验证工具（`tools/`）

- `tools/fastscan`（Go）：Content-Defined Chunking 与本地指纹/CAS 加速工具。
- `tools/rendercheck`（Go）：本地渲染检查与比对工具（CI 均在 `-race` 下执行 `go vet` / `go test`）。
- `tools/canvas-frame-meter`、`tools/desktop-render-ab`、`tools/architecture-probes`、`tools/webgpu-compare`：帧率窗口采集、交替 A/B 性能矩阵、微基准与 WebGPU 对比工具。

---

## 3. 四条核心数据流转

### 3.1 数据流 1：编辑事务、历史与本地持久化

所有会改变文档内容的入口（鼠标/键盘交互、检查器输入、AI Agent、QuickJS 插件、外部 MCP 客户端）**全部汇聚到同一套共享事务通道**，保证文档不变量、撤销粒度与持久化一致性。

```mermaid
sequenceDiagram
    participant Caller as UI / 插件 / MCP / Agent
    participant Auto as automation/ 事务路由
    participant Editor as Editor.change & WASM Kernel
    participant Host as Electron 主进程 (权限/哈希校验)
    participant Backend as design-desktop-backend (Rust)
    participant FS as 本机磁盘 (.fd / SQLite / recovery-v1)

    Caller->>Auto: 结构化操作请求 (含 expectedRevision)
    Auto->>Auto: 白名单校验 / 拒绝未知字段 / 权限交集检查
    Auto->>Editor: 原子事务提交 (batch.apply / Editor.change)
    Editor->>Editor: Rust 模型校验 → 布局重算 → SoA 投影 → 生成单步历史
    Editor-->>Caller: 返回新 revision 与受影响范围

    Note over Editor,FS: 显式保存或自动恢复快照（异步分片，不阻塞交互帧）
    Editor->>Host: 请求保存（仅传不透明文件句柄 + 上次观测内容哈希）
    Host->>Backend: stdio JSON-Lines (≤64 MiB 帧；大文档 1 MiB 有序分片；待处理 ≤8)
    Backend->>FS: 校验目标磁盘哈希防外部静默覆盖 → 同目录临时文件 fsync → 原子替换
    Backend->>FS: 更新 SQLite 目录元信息 / 写入 recovery-v1 (≤16 份配额)
    Backend-->>Host: 返回新内容哈希与持久化确认
    Host-->>Editor: 仅在确认成功后清除 dirty 状态
```

关键硬约束：
- **单源语义**：UI、MCP 与插件不能自行拼装第二套节点模型或直接改写底层 JSON；规范错误码集中维护于 `design-studio/crates/design-foundation/src/error_codes.rs` 与 `frontend/design-client/src/kernel/error-codes.ts`。
- **并发与乐观锁**：保存携带最后一次观测的磁盘哈希，发现外部修改立即拒绝覆写；`recovery-v1` 若存在损坏快照与可用快照并存，只告警保留，永不静默删除。
- **不透明能力边界**：`catalog-v1.sqlite3` 只存工作区目录元数据（上限 32 根目录 / 512 文件每根 / 2048 扫描条目），不存文档正文，也不在重启后自动恢复文件系统权限——每次新进程需经原生选择器重新授权。

---

### 3.2 数据流 2：画布渲染、帧节拍与精确导出

渲染链路严格分离 **“交互呈现路径”** 与 **“精确输出/读回路径”**，并区分四个独立计时指标。

```mermaid
flowchart LR
    HostPol["宿主策略注入\n--desktop-display-frequency (Hz)\nCORE_GPU_WORKING_BUDGET_MIB\nCORE_GPU_PREFERENCE"] --> Sched

    Scene["WASM design-kernel\n文档状态 + 脏区计算 + 瓦片规划"] --> Sched["渲染调度器\nProgressiveSurface.tsx\ntile-scheduler.ts\nnavigation-refinement.ts\ngpu/raster-queue-pacer.ts"]

    Sched -->|"常规交互显示（默认）"| WebGPU["WebGPU Worker\nv7 GPU 场景包 + 共享 WGSL\n本地 WebGPU 设备驻留呈现"]
    Sched -->|"--core-cpu-only / 降级 / Windows 冷启动首帧"| CPU["精确 CPU 瓦片 Worker\n与导出同源的软件参考实现"]
    Sched -.->|"opt-in 探针 / 原生渲染 IPC"| NativeGPU["design-render --serve\nMetal / DX12(FXC|DXC) / Vulkan / CPU Tiled\nFRB1 (≤48 MiB) 或 FRS1 SHM"]
    Sched -.->|"opt-in FUTUREOX_NATIVE_NAPI=1"| NapiPath["design-native-napi\n进程内 Node-API v8 零子进程跳转"]

    Scene -->|"PNG / SVG / PDF / HDR / 读回"| Exact["精确导出与软件参考路径\n（不受交互帧预算或冷启动超时影响）"]
```

关键数据与节拍约束：
1. **宿主刷新率驱动瓦片预算**：主进程通过 `screen.getDisplayMatching(...)` 获取窗口所在屏幕刷新率并实时推送（`design-desktop:display-frequency`），渲染器按 $\min(16\text{ ms},\ 1000/\text{Hz})$ 计算单帧瓦片预算（60 Hz 为 16 ms，120 Hz 约 8.33 ms），导航精修预算钳制在 `[4, 16] ms`。可用 `CORE_TILE_FRAME_BUDGET_MS`（1–34 ms）做 A/B 固定对比。
2. **共享 WGSL 单一主源**：`design-studio/crates/design-gpu-packet/shaders/` 是唯一可编辑着色器源码；WebGL2 回退所需的 GLSL ES 3.00 由受限 Python 生成器生成并用 `--check` 强校验；Metal MSL / DX12 HLSL / Vulkan SPIR-V 由 `naga` 在测试中统一编译校验。
3. **Windows 冷启动无缝接力**：Windows GPU 启动默认开启 `CORE_GPU_COLD_START_PROGRAMS=auto`（特化着色器入口）与 `CORE_GPU_COLD_START_REFERENCE=auto`（在后台 Dawn/DXC 异步编译管线期间先展示精确 CPU 首帧，GPU 首帧就绪后立即接管，且退场 Worker 采用 `quiesce` 排空避免卡住 Chromium 合成线程）。
4. **原生侧车传输协议**：
   - `FRB1`（默认）：`4B 魔数 "FRB1"` + `4B LE 元数据长度 (≤64 KiB)` + `4B LE 像素长度 (≤48 MiB)` + UTF-8 JSON 元数据 + 原始 RGBA8 像素；校验 `session` 与递增 `id` 一致。
   - `FRS1`（opt-in `CORE_FRAME_TRANSPORT=shm`）：宿主预分配 48 MiB 槽位文件 `frame.rgba`，`design-render` 写入偏移 0 后仅经 stdout 返回 12B `FRS1` 头 + 元数据，零像素跨管道拷贝。
5. **四项计时口径绝不混用**（见 `frame-measurements.ts`）：
   - **UI rAF 回调间隔**：主线程 `requestAnimationFrame` 节奏，不等于物理屏幕刷新或实际重绘率。
   - **Worker 队列提交率**：渲染任务提交至 GPU/CPU Worker 的速率。
   - **Input-to-Submit / 相机变化提交延迟**：输入事件到达至新相机帧发出的耗时。
   - **Release-to-Exact 延迟**：拖动/缩放松手至精确原生清晰帧最终呈现的耗时。

---

### 3.3 数据流 3：文件导入、格式互操作与安全准入

```mermaid
flowchart LR
    Picker["Electron 原生选择器\nshowOpenDialog / showSaveDialog\n（仅宿主持有真实绝对路径）"] --> Cap["宿主容量与协议准入\ndocument-capacity.mjs\nkernel-admission.mjs"]
    Cap --> Parse["Rust 格式解析与校验\ndesign-formats + design-kernel\n.fd / .fig (Kiwi) / .sketch (ZIP) / .svg / .pdf"]
    Parse --> Guards["Fail-Closed 边界守卫\n有限数值 / 层级环路 / SVG <use> 环路\n压缩炸弹 & 解压体积上限"]
    Guards -->|"校验通过"| Copy["生成独立本地工作副本\n保留源文件只读不覆写"]
    Guards -->|"越界或损坏"| Reject["结构化错误码拒绝\n保持当前画布与未保存状态不受污染"]
```

- **打开与导入分离**：直接打开原生 `.fd` 进入绑定文件会话；导入 `.fig` / `.sketch` / `.svg` / `.svgz` / `.pdf` 时产出独立本地工作副本，原始文件保持完好。
- **渲染器零任意路径权限**：前端 Blob 导出受来源窗口校验、已知扩展名白名单、原生保存对话框与 64 MiB 上限约束；远程下载与子帧导航全面禁止。

---

### 3.4 数据流 4：插件沙箱与本地 MCP 隔离

```mermaid
flowchart TB
    subgraph JSPlugin["Figma / Sketch 风格 JS 插件"]
        Manifest["manifest.json 校验\n(api 1.0.0 / 路径越界拦截 / ≤16 UI 页 ≤512 KiB)"]
        QJS["QuickJS 沙箱执行\n（固定宿主操作集，无 unsafe-eval）"]
        UIWin["独立沙箱插件 UI 窗口\nconnect-src 'none' / Node 关闭"]
        NetBroker["plugin-ui-network.mjs\n公共 IPv4 HTTPS 代理\n拒绝私网 IP / 重定向 / 凭据\n每窗 ≤32 请求、≤4 并发、≤1 MiB/响应"]
        Manifest --> QJS
        QJS <-->|"postMessage"| UIWin
        UIWin -->|"显式 fetch()"| NetBroker
    end

    subgraph NativePlugin["Native CLI 插件 (futureox.native-plugin@1)"]
        Policy["宿主策略文件校验\nSHA-256 / 可选 Ed25519 / 权限交集 / 可选平台沙箱包装"]
        Proc["独立原生子进程（Swift / Rust / C++ / Go / C#）\n协议 v1 (单次) 或 v2 (双向宿主 RPC)"]
        Policy --> Proc
    end

    subgraph LocalMCP["本地 MCP 自动化 (frontend/design-mcp)"]
        McpClient["外部 AI 客户端 (stdio / Loopback HTTP)"]
        Socket["automation-bridge.mjs\n本机 Socket + 单次会话 Token\n≤4 连接 / ≤8 并发 / 8~32 MiB 帧"]
        Grant["分层权限授权\n文档只读 vs 读写 / 工作区库 / 应用偏好独立确认\n撤权即时断开并失效缓存"]
        McpClient <--> Socket
        Socket --> Grant
    end

    SharedTx["共享自动化事务层 + Editor.change\n（单步撤销 / 失败不局部落库）"]
    SQLiteStore["本地 SQLite\nplugin clientStorage"]

    QJS --> SharedTx
    QJS <--> SQLiteStore
    Proc --> SharedTx
    Grant --> SharedTx
```

详细协议与边界见：
- 插件兼容性矩阵：[PLUGIN_SUPPORT_MATRIX_20261220.md](PLUGIN_SUPPORT_MATRIX_20261220.md)
- Figma 插件宿主 v1 契约：[FIGMA_PLUGIN_HOST_V1.md](../FIGMA_PLUGIN_HOST_V1.md)
- Native CLI 插件 ABI v1/v2：[NATIVE_PLUGIN_ABI_20261220.md](NATIVE_PLUGIN_ABI_20261220.md)
- 本地 MCP 接入与权限撤权：[ELECTRON_LOCAL_MCP.md](ELECTRON_LOCAL_MCP.md) · [FIGMA_MCP_FACADE.md](../FIGMA_MCP_FACADE.md)

---

## 4. 关键契约与可执行真相源速查

| 主题 | 权威文件 / 命令 |
| --- | --- |
| 仓库架构边界、Electron 卫生、Markdown 链接与 Skill 格式 | `node scripts/check-repo-contracts.mjs` |
| 代码债务棘轮与 3000 行单文件预算 | `node scripts/check-ratchets.mjs` + `scripts/ratchet-baseline.json` |
| 渲染开关极性与默认关闭实验列表 | `frontend/design-client/src/kernel/render-flag-policy.ts` |
| 自动化 / MCP 操作覆盖清单 | `frontend/design-client/src/automation/operation-coverage.ts` |
| 规范错误码对照 | `design-studio/crates/design-foundation/src/error_codes.rs` · `frontend/design-client/src/kernel/error-codes.ts` |
| 标准化 7 阶段验收与 OS 矩阵 | `node scripts/run-acceptance.mjs --dry-run` · `node scripts/run-platform-matrix.mjs --dry-run` |
