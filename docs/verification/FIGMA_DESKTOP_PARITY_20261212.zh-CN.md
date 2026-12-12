# Figma Desktop 对照验收，2026-12-12

本轮从主线 `78c0f1388` 建立隔离分支。对照机为 macOS 26.3、Apple M2 Pro，原版为 Figma Desktop 126.12.8。Futureox 实窗使用 Electron 44.7.0、1440×940 窗口、DPR 2 和 Apple 硬件 WebGPU。候选使用分支的前端、WASM 和桌面宿主源码，复用本机预构建的原生 sidecar。以下结果覆盖指定样本和操作。

## 原版文件和四种图层导出

从 Figma 的 Save Local Copy 保存一个有两个可见页、五个场景节点和颜色变量的 QA 文件。Futureox 可以导入、导出和再导入。两个可见页的图层类型、父子次序、尺寸、变换、填充及选定视口的 RGBA 摘要相同。将写回文件导入 Figma Drafts，原版能打开两页、切到第二页并显示对应画板。第一页的对照画板位置为 (240, 24)，大小为 130×180。

在两个产品的图层检查器实际下载同一画板的四种 1× 格式。PNG 和 JPEG 用相同的 Pillow 解码，PDF 另用 pypdf 读取内容流。

| 格式 | Figma Desktop | Futureox Electron | 结果 |
| --- | --- | --- | --- |
| PNG | 130×180，RGB (124, 92, 214) | 同尺寸、同颜色 | 23,400 个像素逐 RGBA 相同 |
| JPEG | RGB (124, 92, 215) | RGB (123, 91, 214) | 23,400 个像素有差，最大通道差 1。两侧均为 4:4:4，两张量化表的系数都为 1。[#2482](https://github.com/luckyzifan/futureox-design-editor/issues/2482) |
| SVG | viewBox 为 `0 0 130 180` | viewBox 为 `240 24 130 180` | 尺寸一致，项目保留了画布坐标原点。[#2182](https://github.com/luckyzifan/futureox-design-editor/issues/2182#issuecomment-7639597848) |
| PDF | 130×180 pt，单页矢量路径 | 130×180 pt，单页图像 | 页面资源分别有 0、1 个图像。[#2182](https://github.com/luckyzifan/futureox-design-editor/issues/2182#issuecomment-7639597848) |

文字对照使用独立草稿。修复前，右对齐图层和共享样式均写成 LEFT，显式 135% 行高在原版显示 163.4%。候选文件在原版检查器中同时显示右对齐和 **135%**。原版另存的一对负控中，Auto 对应 PERCENT 100，手填 100% 对应 RAW 1。图层、共享样式及文字区段的原生字段有单独的回归检查。[#2472](https://github.com/luckyzifan/futureox-design-editor/issues/2472) · [#2477](https://github.com/luckyzifan/futureox-design-editor/issues/2477)

## 文件样本与像素基线

取仓库的 12 份 FIG，包括自动布局换行、圆角、矢量、组件、原型、分区和噪点。11 份通过导入、验证、导出和再导入，合计 14 个可见页。`broken_images.fig` 因缺少引用的图片资源在导入时被拒绝。

用相同 CPU 渲染器、相同字体、同一 256×256 视口比较每个可见页的往返。候选 14 页中有 11 页完全一致。其中 `noise_and_grain.fig` 原生的 0.87 倍文字行高现可保留，往返差异从 6,843 像素降为 0。余下三份原型样本的第一页分别差 99、174、18 像素，Auto 行高的写回和旧文件回读仍需对照。[#2474](https://github.com/luckyzifan/futureox-design-editor/issues/2474) · [#2475](https://github.com/luckyzifan/futureox-design-editor/issues/2475)

固定 PNG 参考另外运行 `test:figma-pixels --by-exporter`。559 条记录中有 345 条完全相同，53 条有差，7 条文字模板缺参考图，154 条缺少可直接比较的场景映射。相同输入会复用比较，实际有 249 个不同输入。53 条非零记录包含 28 对不同的参考与输出摘要，最大通道差 3。基线与候选的逐条结果相同。严格门禁退出码为 1。[#2478](https://github.com/luckyzifan/futureox-design-editor/issues/2478)

## 交互、Agent 和性能

| 操作 | 实测 |
| --- | --- |
| 缩放及平移 | Electron 实窗执行适合选区、200%、50%、150%、100%、空格拖动和反向滚轮。检查器确认画布到达对应相机位置及硬件清晰帧。导航回放计时含输入和等待，仅用于此次样本。连续帧率另有跟踪。[#1507](https://github.com/luckyzifan/futureox-design-editor/issues/1507) |
| 选择 FIG 后追加或打开 | 修复前文件输入中已有 1 个文件，两项操作仍禁用。候选中两项立即可用，实点追加后展开分组可见新图层，再实点打开能切到独立文档。[#2473](https://github.com/luckyzifan/futureox-design-editor/issues/2473) |
| Agent 页面发现 | 双页文件的普通上下文、流式系统提示、默认元数据均使用用户可见页。内部 CANVAS 仍可作为文件结构和组件引用存在。[#2469](https://github.com/luckyzifan/futureox-design-editor/issues/2469) |
| 大页 Agent 上下文 | 同一生产函数每档预热 2 次后取 5 次中位数。2,048 个标题从 199.76 降至 0.73 ms，4,096 个从 925.57 降至 1.64 ms，均返回 64 个节点。计时不含网络、推理和渲染。[#2468](https://github.com/luckyzifan/futureox-design-editor/issues/2468) |
| 聊天图层引用 | 编辑后复查四个引用的 Node 微基准中，10 万个键重建集合的中位数为 30.78 ms。候选直接在现有字典查询，同口径低于 0.01 ms。计时不含整帧更新。[#2479](https://github.com/luckyzifan/futureox-design-editor/issues/2479) |
| Agent 新会话 | 原版实点可见四组任务、Summarize page，以及可定位和移除的选区引用。Futureox 空会话提供四条斜杠命令。复杂任务入口与独立取消提示中的选区仍有差异。[#2476](https://github.com/luckyzifan/futureox-design-editor/issues/2476) |

## 本地验证范围

- 62 个定向 Vitest 文件，517 项通过，4 项跳过。追加现有、已删和继承属性名引用的回归后，再跑助手生命周期及 FIG 保真两套，共 78 项通过，与前述统计有重叠。覆盖导入布局、画布选区和快捷键、字体、检查器、组件、原型，以及 Agent 批量编辑、撤销、流式工具回合和过期结果保护。流式模型响应用测试宿主回放。
- `node scripts/check-repo-contracts.mjs` 通过。仓库脚本与入口测试 25 项通过。客户端 TypeScript 检查通过。渲染契约 108 项、渲染器契约 55 项通过。
- MCP 套件 210 项通过。套接字集成 6 项通过、1 项跳过。
- 原始 WASM 从匹配源码摘要的缓存复用。文字写出逻辑经两轮增量 WASM 验证，桌面回放复用原生二进制。上述桌面实测覆盖 macOS。HDR 输出、其他操作系统、多人协作与外部模型生成结果仍待独立验收。

复查固定像素基线及文件写回可使用以下命令。对应 WASM 的 SHA-256 为基线 `7db71ea74c9996162e42e41d5450e1b4077127ed98caa3eda2d21ffa9ab41471`、候选 `f12d15e0c5946ee5fb27d11e3ab75f734e0d40d374f6698d89b9b0c6e69d9176`。

```sh
bun run --cwd frontend/design-client build:kernel:reuse
bun run --cwd frontend/design-client test:figma-pixels --by-exporter
bun run --cwd frontend/design-client test --maxWorkers=2 src/import-fig-fidelity.test.ts src/import-fig-layout.test.ts src/design-ai/agent-context.test.ts src/design-ai/agent-lifecycle.test.tsx src/design-ai/mcp-agent-nomi.test.tsx
```
