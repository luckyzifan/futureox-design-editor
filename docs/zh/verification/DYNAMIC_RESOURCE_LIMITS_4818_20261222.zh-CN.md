# 宿主内存与磁盘派生的动态资源预算（#4818）

2026-12-22。基线为 `ed5afc57f`。本改动把原先写死的产品配额（文档/宿主字体、样式栈、变量模式、导出与历史、代码生成、导入、媒体编码、GPU 缓冲与缓存等）统一改为由**受信任的宿主机内存与本地卷容量**派生的启动预算，并在 Rust、桌面宿主和渲染客户端三处保持一致。

## 原则与信任边界

- 预算只来自可信宿主启动配置：桌面宿主采样本机可用内存与用户卷 `statfs` 的可用/总字节，经启动参数和冻结的 `coreDesktop.resourceBudget` 桥传给渲染进程；子进程与 WASM 使用同一份 `CORE_DOCUMENT_MEMORY_BYTES`。文档、插件、渲染设置、MCP/RPC 参数和文件内容都不能提高上限。
- 选择器是纯函数：`frontend/design-client/src/resource-budget.ts`（渲染进程）、`frontend/design-desktop/src/resource-budget.mjs`（宿主）与 `design-studio/crates/design-runtime/src/capacity.rs`（Rust/WASM）共享同一组保守下限、上限与缩放系数。非法或缺失的读数按保守下限失败关闭；内存越界、磁盘可用量大于总量、非整数或非正数都会被拒绝。
- 进程启动后预算固定，后续请求只能在该上限内收窄，不能扩大。原 `document-capacity` 的文档序列化/节点/页面准入仍独立保留。

## 选择器概要

内存工作预算 `M` 取宿主可用内存扣留后的真实许可（至少 512 MiB 下限、最多 4 GiB 的 8× 预留工作区）；磁盘可用空间 `D` 由宿主本地卷采样。

| 类别 | 代表配额（均按 `M` 或 `D` 缩放并有上下限） |
| --- | --- |
| 文档与宿主字体 | 文档字体数/单文件/总量、宿主字体数/单文件/总量/载荷、平台回退字体数与载荷。基线不再写死 32 个 / 20 MiB / 24 MiB / 16 个 / 64 MiB。 |
| 样式与设计系统 | 单图层填充/描边/效果栈、变量模式数、导出设置与倍率/预设、网格渐变轴与烘焙尺寸、渐变色标/模糊色标、布局网格、多边形点数、文本码元、智能选择/交互选区/批量粘贴/形状构建/网格生成与布尔操作数。 |
| 历史、文档库与本地存储 | 自动修订与里程碑数、文档总数按磁盘可用量缩放；SQLite mmap/页缓存、heads/增量缓存与 Sketch 历史条数/字节按内存缩放；首页文件夹/置顶/星标/缩略图/最近文档同步缩放。 |
| 导入与导出 | 单边像素与单次批处理像素、单文件/归档/文件夹/拖动导出字节与文件数、PDF 画册页数/字节、Asset ZIP 项数、PDF 字体/节点/字节、FIG 图片字节/边长/像素、Web IR 节点/字符/数据 URI、SVG 导入字节与嵌入字体。 |
| 媒体与插件 | 动效音频/解码上限、FFmpeg 帧数/单帧/输出字节、插件图片/zip 上限；宿主导出、保存、缩放与目录写入校验使用同一组宿主选择器值。 |
| GPU 与桌面宿主 | GPU 工作预算上限随宿主内存扩大（仍保留 opt-in 与电源/启动约束）；原生 GPU 场景节点、命令数、瓦片缓存、表面预算由 Rust 容量函数派生，桌面内存策略不再固定封顶 8 GiB。 |

安全护栏不随产品配额放宽：递归/嵌套深度、ZIP 压缩比 200:1、单归档成员 64 MiB（与 #1362/#2817 兼容）、单次 IPC/传输帧分块、图片像素解码的瞬态分配上限等保持独立检查，并在超限时失败关闭。

## 关键接线

- `frontend/design-desktop/src/preload.cjs` 向渲染进程暴露冻结的 `resourceBudget`（内存、磁盘可用/总量），并将宿主 GPU 上限参数传给子进程；`memory-policy.mjs` 与 `gpu-working-budget.mjs` 从同一内存读数计算桌面与 GPU 上限。
- 桌面宿主 `main.mjs`、`export-save.mjs`、`product-export.mjs`、`ffmpeg-encode.mjs`、`recent-documents.mjs`、`security.mjs` 使用宿主选择器；字体选择器与单文件字体上限与渲染进程的文档字体预算一致。
- Rust `capacity.rs` 为运行时、内核、格式、GPU 与桌面后端提供动态函数；工作区 SQLite pragma、缓存、历史与导出/导入校验均改为调用它们。原生系统字体目录的 20 MiB 跳过阈值也改为动态字体预算，并提升字体缓存版本以丢弃旧的“过大”分类缓存。

## 验证范围

本次在当前 macOS 工作区运行了：`bun run --cwd frontend/design-client typecheck`、动态预算/强制边界的 Vitest 用例（含 `resource-budget.test.ts`、`resource-budget-enforcement.test.ts`、插件/字体/导出/导入/栅格与上下文用例）、宿主 `node --test` 的资源预算与主进程导入用例、`cargo test -p futureox-design-runtime --lib capacity`（含跨进程钉住内存缩放用例）、`cargo test -p futureox-design-desktop-backend --lib fonts::tests` 与 `workspace::capacity::tests`、`cargo test -p futureox-design-gpu --lib device::tests::`，以及相关 crate 的 `cargo check`、仓库契约与 ratchet 检查。未执行 Windows/Linux 实机、真实 GPU 帧时或完整客户端全量回归；依赖 Python `fontTools` 的字体夹具测试在本次环境中因缺少该工具未运行。本地预生成的 `design_kernel_bg.wasm` 未按本次 Rust 改动重新构建，因此依赖新 WASM 行为的渲染/网格用例不在本次通过声明的范围内。
