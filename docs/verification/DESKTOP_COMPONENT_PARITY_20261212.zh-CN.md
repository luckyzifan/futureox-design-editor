# Figma 与 Sketch 桌面组件对照，2026-12-12

对照机为 macOS 26.3、Apple M2 Pro。基线为 `e3b4b36d5`，原版为 Figma Desktop 126.12.8 与签名 Sketch 2026.4.2（238559）。Futureox 使用 Electron 44.7.0、1440×940 实窗和 Apple 硬件 WebGPU。前端使用隔离分支的源码，WASM 复用已校验的缓存，原生二进制复用同一 Rust 源码的 `eea948942` 构建。WASM SHA-256 为 `d7a79f061780f672a89901ce63378e3cdcafeeb47ddfaae28e4639aa06c99bbf`。

## Figma 组件与布局

| 场景 | 实测 |
| --- | --- |
| 组件、实例及跨页导航 | 组件页和实例页都可打开。Futureox 实窗用快捷键把矩形变为主组件，使用右键菜单定位到另一页的来源，重置覆盖后恢复默认。Figma Desktop 显示组件宽高、12 px 水平间距与边距。 |
| 将更改推送到主组件 | 原版在实例上修改文字并把嵌套图标由 Blue 换成 Coral。推送后来源页的主组件显示 Coral。基线只推送文字，编辑过的实例也回到 Blue。候选中主组件、被编辑实例、未改动的另一个实例均收到文字和 Coral。一次撤销恢复主组件和对照实例的默认值，并保留当前实例原有覆盖。未能传给主组件的深层覆盖继续留在实例。[#2507](https://github.com/luckyzifan/futureox-design-editor/issues/2507) |
| 清晰帧与导航 | Futureox 用组件稿在同一硬件 WebGPU 窗口完成适合内容、200%、50%、150%、100%、空格平移与反向滚轮，共取得 7 个清晰帧。四个倍率的单次操作至清晰帧耗时约 76 至 131 ms。反向滚轮回放约 567 ms，包含输入序列。 |
| FIG 文件回读 | 原版打开 Futureox 的双页 QA 稿后保留主组件、实例连接、水平布局和文字外观，组件属性区域缺 Label 与 Icon，嵌套替换回到 Blue。随后在原版新建的 QA label 能编辑并覆盖。将原版另存副本解码，对照了属性定义、赋值和符号覆盖。[#2504](https://github.com/luckyzifan/futureox-design-editor/issues/2504) |

## Sketch 2026.4.2 符号与库

测试输入由仓库的 `matchingOverrideFixture(true)` 生成。原版签名应用的 sketchtool 执行了导出、迁移和符号 DOM 操作。原版的文档打开面板确认了选中的样本，打开后的原版检查器暂未取得可用的辅助功能树。

| 场景 | 实测 |
| --- | --- |
| 嵌套变体与覆盖 | 原版和 Futureox 都能将 Off 切到 On。两端保持 48×36 和四项覆盖。覆盖包含隐藏、文字 Ada、替换到 Accent、替换后文字 Tag。浅分离保留嵌套符号。Futureox 实窗另验证了替换选择器入口，以及撤销切换、分离后恢复链接。 |
| 外部组件库 | Futureox 实窗安装本地 Sketch 库，在置入选择器插入组件，把实例切至 On，再安装 v2。同一个实例仍链接同一来源 ID，状态保持 On。该步骤使用临时编辑器资料目录。 |
| 原版导出与兼容写回 | 原版实际导出 PNG、JPEG、SVG、PDF。自身迁移前后的 PNG 字节相同。Futureox 写回文件的原始 frame 尺寸和四项覆盖保持，原版重新导出 PNG 和 SVG 时由 48×36 变为 52×57。SVG 文字从 Helvetica 12 pt 变为 HelveticaNeue 28 pt。仅校正字体和字号的对照出图为 48×38，还有嵌套符号的边界差。[#2505](https://github.com/luckyzifan/futureox-design-editor/issues/2505) |

## Agent 复杂操作及性能

用真实编辑器和 Design MCP 的组件工具发现、批处理、差异列表与撤销入口验证两项组件属性修改。同一个批次中第二项无效时，第一项也没有生效。合法批次同时更新文字和嵌套图标，返回 5 条图层变更，对照实例保留原值，一次撤销恢复两项。会话回归套件使用本地测试响应覆盖流式工具状态。商业模型响应留待实测。

单层写入的前后快照改为复用项目认证的不可变节点，变更后的快照省去撤销用副本，差异收集达到 120 条即返回。对 4,096 和 16,384 层使用真实 Editor 产生的前后版本。两种实现交替测，预热四次后各取九次中位数。16,384 层的墙钟时间从 141.71 降至 77.50 ms，进程 CPU 时间从 142.55 降至 78.31 ms。4,096 层的墙钟时间从 37.73 降至 21.10 ms。测量包括两次快照和差异计算。构建夹具、模型、工具执行和画布重绘在计时范围之外。[#2506](https://github.com/luckyzifan/futureox-design-editor/issues/2506)

## 验证状态

- 定向 Vitest 共 81 个文件，614 项通过、4 项跳过、1 项失败。追加原生 FIG 的重复文字覆盖回归后，重跑相关五套共 49 项通过。唯一失败是当前基线同样出现的 117 图层归档摘要不符，收到了 `e63f75f4…`，旧预期为 `ea56f8a4…`。相关固定值已纳入上一轮待审的 FIG 文本修复。[PR #2483](https://github.com/luckyzifan/futureox-design-editor/pull/2483)
- TypeScript 检查、仓库契约、入口 25 项、渲染契约 108 项、MCP 210 项通过。两套隔离 Electron 实窗均记录 Apple GPU 清晰帧。未重新编译 Rust 或 WASM。
- 团队库发布与订阅、跨平台渲染、HDR 和此前的严格 PNG 参考差异仍有独立的验收范围。[PNG 参考 issue](https://github.com/luckyzifan/futureox-design-editor/issues/2478)

```sh
node scripts/check-repo-contracts.mjs
node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs
bun run --cwd frontend/design-client typecheck
bun run --cwd frontend/design-client test:render-contracts
bun run --cwd frontend/design-client test --maxWorkers=2 src/components.test.ts src/component-slots.test.ts src/component-update-residency.test.ts src/design-ai/nomi-phase2.test.tsx src/design-ai/mcp-agent-nomi.test.tsx
bun run --cwd frontend/design-mcp test
```
