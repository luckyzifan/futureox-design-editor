# 桌面使用方式

按[快速开始](README.md#快速开始)构建并启动桌面应用。桌面默认打开本地工作区。英文步骤在 [README](../../README.md#quick-start)（[English](../USAGE.md)）。

| 任务 | 操作 |
| --- | --- |
| 打开原生文档 | 从文件菜单选择「打开本机设计文件」，或使用 Cmd/Ctrl+O。`.fd` 保留可编辑的文档结构 |
| 导入其他格式 | 选择「导入 Sketch / FIG / SVG / PDF」。检查导入消息中的不支持项、替代字体和其他兼容性限制（含 Figma 2026 Code Layers / Shader Fills 的结构化 `unsupported_feature` 诊断，不会静默展平或执行） |
| 打开大型 JSON 或 Sketch | 选择「打开大型 JSON / Sketch…」。按页和视口浏览，使用源工作台提供的编辑与导出入口 |
| 编辑与撤销 | 在画布或图层列表选择内容，在右侧属性面板修改。常用命令按当前快捷键预设执行 |
| 检查保存或恢复 | 等待自动保存回执。使用「本机项目目录」浏览工作区文件，使用「恢复未保存的设计」检查已有恢复快照 |
| 输出文件 | 用「导出设计副本 (.fd)…」保存独立文档；「导出图像 · 1x / 2x / 3x」选择目标与倍率（PNG、JPEG、WebP、TIFF、HEIC、PDF、SVG、Sketch、Figma；支持桌面原生保存对话框与导出到文件夹、JPEG 质量与透明底色、WebP 无损/有损质量、透明背景开关与棋盘格预览、切片「仅导出组内内容」与切片背景色，以及 Flex/Grid 近似 HTML/CSS 复制与打包导出）；「将画框导出为 PDF…」输出 PDF；「导出全部资产…」批量导出或直接保存到文件夹。大型源工作区使用「导出完整文件…」，并受单画板局部编辑边界约束；选区 Sketch 和其他格式受当前会话支持范围约束 |

导入后的修改写入独立工作副本。跨工具交换时，看导出结果中的格式、字体、效果和色彩限制，可同时保留原生 `.fd`。保存、还原或导出后可重开对应副本核对。更多本地操作与验收记录见[本地回归流程](verification/LOCAL_REGRESSION_FLOW.zh-CN.md)和[桌面开发说明](../../frontend/design-desktop/README.md)。

## 可选能力

- 纯本地边界（无云端协作 / 无 Web 后端）。本桌面客户端完全离线运行在本机文件与本机 SQLite 工作区上，不包含云端协作、服务器工作区、光标聊天、云端分支合并或 Web 后端连接（Web 编辑器与协作服务端统一在独立的 `futureox-design-web` 仓库维护；并行修改请通过独立 `.fd` 副本或外部 Git 协作，未支持的分支/合并请求均以 `unsupported_feature` 拒绝）。
- 本地 MCP。在应用内开启本地自动化并授权所需会话，按指南配置适配器。用 `tools/list` 查看当前权限下可用操作，先读取文档身份与修订，再编辑和复核。[MCP 接入](ELECTRON_LOCAL_MCP.md) · [操作指南](../../frontend/design-mcp/README.md)
- 插件。打开普通编辑文档，选择「插件」，运行内置样例或载入符合约束的文件夹／压缩包；本地原生插件使用 `.nativeplugin` 文件夹或归档，并需要宿主策略文件按插件 ID、平台、SHA-256（可选 Ed25519 签名）授权。支持的格式、API 与平台边界见[插件支持矩阵](PLUGIN_SUPPORT_MATRIX_20261220.md)，Figma 细节见[Figma 插件宿主](../FIGMA_PLUGIN_HOST_V1.md)，原生协议见[原生 CLI 插件 ABI](NATIVE_PLUGIN_ABI_20261220.md)。

启动、构建、测试和打包见[桌面开发说明](../../frontend/design-desktop/README.md#develop-and-test)与[本地测试使用方式](../../testing/README.md)。
