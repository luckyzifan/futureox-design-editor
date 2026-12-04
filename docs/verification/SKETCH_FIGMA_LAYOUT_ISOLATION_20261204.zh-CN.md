# Sketch 2026.4.1 布局切换、剪贴板和跨容器强制全选

2026-12-04，macOS 26.3（25D125），Apple Silicon Mac14,10。官方 Sketch 2026.4.1（238420）。对照基线 `5cc0576263b4318f0a6e2e53582f190951a00215`。

## 布局与快捷键

- 基线 Electron 的 `before-input-event` 在 Sketch 布局仍转发了 `copy-as-png`。修复后此键由活动布局的快捷键配置处理。Sketch 的显式复制 PNG 菜单仍可用。
- 回放在同一份 Atelier 测试文档内三次往返 `⌥⌘S` 与 `⇧⌥⌘F`，核对实际窗口、原生菜单、面板宽度、选区和导出到剪贴板的格式。测试只记录该进程的 PNG 剪贴板写入，保留系统剪贴板。
- Figma `⌘F` 查找图层，`⇧⌘C` 复制 PNG。Sketch `⌘F` 把选区编为画框且可撤销，`⌃2` 和 `⌃1` 在资源和画布之间切换。
- 官方快捷键页将 `⇧⌘C` 用于分享页面、分区和顶层画框链接。测试范围是本地文件和本机应用的菜单与编辑操作。[Sketch Mac 快捷键](https://www.sketch.com/docs/shortcuts/mac/)

## 选择

- Sketch 238420 中选 Spot 和 Strip，普通全选排除隐藏的 Accent。强制全选得到 Accent、Spot、Strip。基线 Electron 得到 Nest、Strip。
- 锁定 Panel、隐藏 Accent 后，从 Chip 与 Spot 第一次强制全选得到 Accent、Chip、Panel、Spot。再次强制全选得到 Art、Stack、Wash。对照应用和 Electron 使用合成的 Atelier 图层树。
- 切回 Figma，原有普通全选范围仍为 Art、Stack、Wash，`⌃⌘A` 后 Chip 和 Spot 保持选中。

## 构建与回放

测试源码 `f69af2650da5662cd3acdc37b7b8e0f543d51023`，Electron 44.7.0。普通 `--fast` 开发入口使用仓库的 Rust 原生后端。release WASM 使用 opt-level 1、16 个 codegen units、禁用 LTO。用 manifest 全量输入和实际加载的 WASM 确认来源。

| 项目 | 结果 |
| --- | --- |
| Electron 布局隔离 | 1280 × 660 窗口，Sketch 两栏 `238 / 270`，Figma 两栏 `272 / 241`。真实画布帧完成后截图 |
| 剪贴板 | 测得 4 次 `560 × 336` PNG 写入，其中 3 次 Figma 快捷键、1 次 Sketch 菜单 |
| 选择与窄窗 | 1280 × 660、1040 × 660，简体中文和英文。历史菜单和布局流程通过 |
| 组件库和资源 | 外部库原生重开、刷新、撤销。五类资源的复制、删除确认与撤销均通过，脱离实例前后原生 RGBA 完全一致 |
| 宿主与渲染器 | 125 个宿主测试通过。11 个界面测试文件共 233 项，基线和候选均通过 |
| 构建 manifest SHA-256 | `4592e91fb04ae841aabb00174e16971172ecb79c631d0db45866f4cd57015ebb` |
| 渲染器 WASM SHA-256 | `b7b5a87c1f4b9ab7580a8c1b9f904b5bf029f71ad7dade85a2f20277d1b30d9d` |
| 本地后端 SHA-256 | `73febde427802c79c73f6114786e8cb6158b5ef7364dbbbf81e2268fd0e09baa` |

复用 [桌面构建和原生 Sketch 环境](SKETCH_LIBRARY_RENDER_20261204.zh-CN.md)。Sketch 路径通过 `SKETCHTOOL` 指定，资源像素重开检查需要带 Pillow 的 `PYTHON`。

```sh
set -e
for test in sketch-figma-isolation sketch-cross-container-selection ghent-ui ghent-copy-css sketch-library-edit sketch-resource-actions
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-$test.mjs"
done
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-sketch-layout-selection.mjs
```
