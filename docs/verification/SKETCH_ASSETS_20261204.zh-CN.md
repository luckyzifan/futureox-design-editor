# Sketch 2026.4.1 资源视图的桌面对照

[问题 #1712](https://github.com/luckyzifan/futureox-design-editor/issues/1712) · [PR #1713](https://github.com/luckyzifan/futureox-design-editor/pull/1713) · [总清单 #1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [组件库、颜色与文件的上一轮验证](SKETCH_LIBRARY_OPERATIONS_20261204.zh-CN.md)

2026-12-04，在 Mac 版 238420 上打开仓库官方 80 色库的临时副本，切到资源视图。对照原生辅助功能树、窗口截图和原生保存的资源关键词。项目使用同一色板，在带有组件和可编辑画框的 Atelier 文档内完成交互、硬件画面与实际下载验证。Sketch 的用户原稿和已安装的库未改动。

## 复测场景

| 操作 | 实测结果 |
| --- | --- |
| `⌃2` 切换到资源，`⌘4` 显示颜色 | 1280 × 660 pt 下，左侧分组栏宽 230 pt，右侧检查器宽 262 pt。标准卡片左上角为 (251, 117)，边长 265 pt。紧凑模式边长 126 pt，显示四列。自然排序按 50、75、100 排列。 |
| 检查窄窗口 | Electron 实际内容宽度为 1040、1000 和 1280 pt 时，分类、置入、新建、尺寸和 RGBA 控件的中心可点。请求 880 pt 时桌面最小宽度为 1000 pt。 |
| 选择、编组、移动 | ⌘ 单击和 ⇧ 方向键多选。⌘G 生成 Brand/编组。撤销保持原来两项的选区，重做恢复目录。双击目录改名为 Surface，把其中一项拖入 Dark 后撤销。⌃1 回画布，原先选中的图层仍选中。 |
| 资源改名和关键词 | ⌘R 和菜单都聚焦右侧名称栏。Esc 取消。关键词独立于名称、分组和 ID。根据关键词过滤色板，从画布按 Y 搜索组件，双击缩略图定位来源。 |
| 编辑颜色 | RGB、HSB、HSL、HEX、透明度、色盘拖动及撤销。多选不同色值显示「混合」，原有 100% 的共同字段保留。仅批改透明度后得到 #FF9900 和 #AA8D52，均为 75%。 |
| 复制和删除色板 | ⌘D 创建唯一名称，首次加 2，复制关键词并清空选区。删除前先取消，再确认。已绑定的图层保留原色。一步撤销恢复引用。 |
| 真实文件 | 先后下载两份 .sketch，分别用原生工具迁移。检查 80 个色板及第一项的名称、ID、RGBA、层的 swatchID。核对样式、组件和颜色的 userDescription。确认删除后剩 79 色，目标层不再绑定，四通道值完全相同。 |
| 两套布局 | 画布和资源选择相互独立。切换到 Figma 后原生资源编辑入口和卡片退出。组件、画框与图形的缩略图调用现有图层选择导出，未更改 Figma 布局。 |

参考 [Sketch 资源视图](https://www.sketch.com/docs/interface-and-settings/the-mac-app-interface/the-assets-view/)、[组件](https://www.sketch.com/docs/components-and-styles/components/)、[颜色变量](https://www.sketch.com/docs/components-and-styles/color-variables/) 和 [Mac 快捷键](https://www.sketch.com/docs/shortcuts/mac/)。测量基于实际 Mac 窗口。项目仍保留布局切换、本地搜索栏和悬停时可供应用或插入资源的按钮。

## 回归

45 组 Electron 实测通过。包含上一轮 44 组及新增资源流程。产品回放包括 SQLite 自动保存、完整退出和重开、四种文件导出与回读，页面异常数为 0。

- 173 个前端测试文件，1,530 项通过。桌面 Node 模块 142 项、覆盖层独立入口 8 项、客户端 Node 入口 131 项和渲染合约 65、55 项通过。
- Sketch 51 组内核测试共 364 项全部通过，含默认跳过项。Metal 5 项、内核格式互操作 70 项、后端 150 项通过。后两组分别有 1 项和 14 项默认跳过。初次启动缺少 Carbon 样本，从本机的公共样本目录提供输入后重跑了全部 51 组。
- 官方 74 个导入样本直接打开，75 个导出文件全部由 Sketch 首次重开。五个像素回归样本的 21 个画框一致。在四份旧原稿中仍可见原生解码诊断。追加逐项检查时发现[返回链接的显式动画会被改写 #1714](https://github.com/luckyzifan/futureox-design-editor/issues/1714)。该项另行修复。

## 复现

在[上一轮](SKETCH_LIBRARY_OPERATIONS_20261204.zh-CN.md)构建和原生环境下，先运行其桌面与文件回归，再运行以下增量检查。

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-parity-assets.mjs
cd frontend/design-client
node ../../scripts/run-test.mjs -- bun run test src/sketch-assets.test.ts src/sketch-2025-ui-inspector-1528.test.tsx src/app-operation-flows.test.tsx
```

基线 `d62de94400c7bedfdaa6ea42fe2eccc225072aaa`，候选 `a050686d75d10241b253c2431ef9ff33c270b8a8`。macOS 26.3、M2 Pro、Metal、DPR 2、Electron 44.7、desktop-dev。

| 构建物 | SHA-256 |
| --- | --- |
| 桌面构建清单 | `84c438a9dc8b92878d5c3e73e70588a80d60b248c9e6d3421be49dc2925fa68c` |
| 客户端和桌面 WASM | `56b2c6f4717ff9c0ba992d906fc4c85497fe6859f69fc6e8a4c090ff6d70f4a0` |
| 原型 HTML | `1aa2dc1d5dc3837404758ab9161d3ed0b8307b002b43985aabf0d71d35bd517d` |
| 桌面后端 | `342b2b2d0e65b323718958d4519a86ff5ae0800db365d48e17b633dfec6f536d` |

## 限制

- 本地单模式原生色板才支持复制和删除。有别名、原型、复杂覆写或未解析的原生引用，无法安全解除时，整次删除会被拒绝。未直接编辑外部库文件。
- 色盘和 HSL、HSB 控件显示和编辑 8 位颜色。单独改 RGBA 的某个字段时保留其余分量的原始精度。超出 sRGB 或 Display P3 有界范围的颜色不进入这套控件。只核对了拷贝菜单入口，未写系统剪贴板或编译生成的 Swift、Objective-C。
- 图层样式卡片预览使用首个纯色，文字样式卡片显示字体示意。无法单独渲染的组件或模板显示分类图标。仍需继续核对外部库管理、完整样式编辑、各类资源的复制删除、其他键盘布局和小于 1000 pt 的窗口。未做性能验收。
