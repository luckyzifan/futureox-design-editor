# Futureox Design 路线图 · Roadmap

[简体中文](#当前方向) · [English](#english)

## 当前方向

Futureox Design 处于**开发者 Alpha**。当前重点是把日常设计与文件操作打磨可靠，再逐步扩展创作能力。本页描述优先级；具体进度、复现和验收以关联 Issue 与验证记录为准，不承诺发布日期。

| 优先级 | 方向 | 接下来关注什么 |
| --- | --- | --- |
| 1 | **画布连续性** | 连续缩放、快速反向、平移、旋转与选择框同步；未关闭的实窗帧率与停手收敛见 [#1507](https://github.com/luckyzifan/futureox-design-editor/issues/1507) |
| 2 | **大文件与重效果** | 完整源画布、视口准备、停手精修、资源生命周期与真实素材性能；保持既有画质和预算边界 |
| 3 | **文档与格式可靠性** | FIG／Sketch 导入中的字段保留、可编辑性与明确限制；撤销、保存重开和导出回归 |
| 4 | **跨平台开发体验** | 从源码启动已覆盖 Windows／PowerShell；CI 在 ubuntu 与 windows-2025 跑仓库合约、宿主单测、crate 检查与 WASM 构建，并从当前检出构建 Windows 安装包；真实桌面、GPU 与签名验收仍需各自环境。索引里仍开放的是 [#84](https://github.com/luckyzifan/futureox-design-editor/issues/84)、[#85](https://github.com/luckyzifan/futureox-design-editor/issues/85)、[#88](https://github.com/luckyzifan/futureox-design-editor/issues/88) |
| 5 | **开放的参与入口** | 更清晰的文档、原创公开夹具、可复现的问题和范围清晰的 PR；持续维护中英文首页 |

## 当前非目标与未来准入条件

- **Figma 2026 Code Layers（代码图层）与 Shader Fills（着色器填充）**：当前版本明确不执行任意用户代码或自定义着色器，也不静默展平为纯色或空白几何。导入含 `CODE_LAYER`（或 `codeLayer` 元数据）与 `SHADER` / `SHADER_FILL` 填充的 `.fig` 文件时，内核与客户端以 fail-closed 方式输出结构化、有界、不含文档原始内容与路径的 `unsupported_feature` 诊断（`figma_code_layer`、`figma_shader_fill`），并将代码图层保留为不可执行的占位容器、跳过未支持着色器填充。
- **未来若支持时的硬性前提**：必须具备完全隔离的沙箱执行边界（禁止宿主文件系统、网络或 DOM 越权）、由宿主控制的 CPU/GPU 时间与内存预算（绝不由文档内容或调用参数推导），并与精确 PNG/PDF/SVG/HDR 及软件参考导出路径严格隔离。

## 已有基础

Rust 文档与编辑内核、共享网页／桌面客户端、本地工作区、设计文件适配和 MCP 接口已经在代码库中持续演进。功能层面的实现与缺口以各主题文档与验证记录为准，各主题入口见[文档索引](README.md)。历史记录具有各自的版本与环境，不替代当前组合版本验收。

## 怎样参与

33 项在当前 main 上的开闭见 [2026-12-08 对照](verification/ISSUE_INDEX_91_20261208.zh-CN.md)，讨论集中在[索引 #91](https://github.com/luckyzifan/futureox-design-editor/issues/91)。你可以提交一个最小复现、核对该对照里仍开放的条目，或提出能改善真实设计工作流的方案。准备开发时先读[贡献指南](../CONTRIBUTING.md)，较大调整先在 Issue 中讨论。

渲染目标与验收方法见[渲染开关与精度不变量](../frontend/design-client/src/kernel/render-flag-policy.ts)与[本地回归流程](verification/LOCAL_REGRESSION_FLOW.zh-CN.md)。单个修复合入后，仅更新它已经证明的范围；完整连续交互、固定规模矩阵和性能目标仍分别验收。

## English

Futureox Design is a **Developer Alpha**. The priority is dependable everyday editing and file workflows, followed by broader creative capabilities. This is a direction of work, not a release schedule. Issues and verification records track actual progress.

1. **Canvas continuity:** continuous and reversed zoom, pan, rotation, and synchronized selection chrome; the open real-window frame-rate and settle record is [#1507](https://github.com/luckyzifan/futureox-design-editor/issues/1507).
2. **Large documents and effects:** full-source canvases, viewport preparation, refinement, resource lifetimes, and real-file performance within existing quality and memory limits.
3. **Reliable documents and formats:** FIG/Sketch field preservation, editability, explicit limits, undo, save/reopen, and export regression coverage.
4. **Cross-platform development:** source setup now documents Windows/PowerShell; CI runs repository contracts, host suites, crate checks, and a WASM build on ubuntu and windows-2025, and builds the Windows package from the current checkout. Real desktop, GPU, and signing acceptance still need their own environments. The index items still open are [#84](https://github.com/luckyzifan/futureox-design-editor/issues/84), [#85](https://github.com/luckyzifan/futureox-design-editor/issues/85), and [#88](https://github.com/luckyzifan/futureox-design-editor/issues/88).
5. **Open participation:** approachable documentation, original public fixtures, reproducible reports, focused PRs, and aligned Chinese/English introductions.

The Rust kernel, shared web/desktop client, local workspaces, format adapters, and MCP interface provide existing foundations. The capability review and [documentation index](README.md) describe their scope. Historical results apply to their recorded versions and environments.

The 33-item index is reread against current main in the [8 Dec 2026 reconciliation](verification/ISSUE_INDEX_91_20261208.zh-CN.md). Discussion stays on [issue #91](https://github.com/luckyzifan/futureox-design-editor/issues/91). See [CONTRIBUTING.md](../CONTRIBUTING.md#english) before a larger change. Rendering acceptance follows the engineering contract; individual fixes do not establish complete interaction, scale, or performance acceptance.

### Current Non-Goals & Future Prerequisites

- **Figma 2026 Code Layers & Shader Fills:** Futureox Design explicitly does not execute embedded code layers or custom shader fills, and does not silently flatten them to solid fills or plain blank geometry. Importing `.fig` files containing `CODE_LAYER` (or `codeLayer` metadata) or `SHADER` / `SHADER_FILL` paints fails closed with structured, bounded, content-free `unsupported_feature` diagnostics (`figma_code_layer`, `figma_shader_fill`), keeping code layers as non-executable placeholders and omitting unsupported shader paints.
- **Future prerequisites:** Any future implementation must enforce a fully isolated execution sandbox (no host filesystem, network, or DOM escalation), host-owned GPU/CPU time and memory budgets (never document- or caller-derived), and strict isolation from exact PNG, PDF, SVG, HDR, and software-reference export paths.
