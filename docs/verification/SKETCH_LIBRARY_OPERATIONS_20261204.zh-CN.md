# Sketch 库资源、文档颜色与实例圆角的对照

[PR #1710](https://github.com/luckyzifan/futureox-design-editor/pull/1710) · [总清单 #1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [换行、库符号、原型、蒙版和圆角覆盖率的上一轮对照](SKETCH_PARITY_20261204.zh-CN.md)

2026-12-04 从 #1707 合入后的 main 验证本地 Mac 编辑器。使用 Sketch 2026.4.1 (238420)、macOS 26.3、M2 Pro、DPR 2、Metal 和 Electron 44.7。取原生菜单名称、启用状态以及颜色替换选项为操作基准。用原生库和本地合成的文档对比导入、实际下载、sketchtool migrate、图层 PNG、撤销和重新打开。没有安装或更改用户的 Sketch 库。

## 新发现的问题

| 跟踪项 | 改动前 | 改动后 |
| --- | --- | --- |
| [#1708 库的颜色与样式](https://github.com/luckyzifan/futureox-design-editor/issues/1708) | 80 色的官方库显示“Sketch 文件中没有组件、模板或共享样式”。导入普通文档只能保留原生色板的原始记录。资源视图复制颜色值，新建色板后还会失去应用入口。 | 取色器和资源视图能按原始 ID 绑定纯色。菜单支持按完整名称、分组和资源类型预览整份文档或当前选区，取消、勾选和一次撤销。刷新保留本地和远程色板及样式 ID。 |
| [#1709 查找并替换颜色](https://github.com/luckyzifan/futureox-design-editor/issues/1709) | 只有检查器内的选区颜色。 | 从编辑菜单或命令栏打开。按颜色值或变量 ID 查找，分别控制包含同色不同透明度和保留原透明度。支持为纯色新建并绑定本地变量。跳过锁定及受保护项目。 |
| [#1711 实例 Auto 圆角](https://github.com/luckyzifan/futureox-design-editor/issues/1711) | 源组件半径 3，两个画框中本应分别为 16、10。旧文件丢失实例的角型。经 Sketch 渲染后，264、112 个像素的透明度差超过 16/255，最大差均为 255/255。 | 为每个实例写入它自己的自动圆角。重新导出的两张 64 × 64 原生 PNG 与输入稿的原生 PNG 逐像素相同。水平移动首项一单位变为 17、10，撤销回到 16、10。 |

两套布局共享文档和撤销历史。替换入口、资源面板及命令栏的新增操作只在 Sketch 布局生效。主组件、未勾选项、外部库文件和同名歧义项保持原样。

## 本地组件库操作

1. 安装仓库官方 80 色样本，在颜色弹窗搜索并应用 `Brand/colors.brand.beige.50`。核对画布选区颜色为 `#604a1e`。
2. 用两个测试库在同一文档中分别应用图层样式、文字样式和颜色变量。用原生「替换所选项目的组件库…」检查范围，再用「替换组件库…」切换分类和逐项勾选。
3. 验证一次撤销、重做、目标库新版刷新、正文不变、继承字号从 14 变为 20。对混合文字另测保留手动指定字号。
4. 在 Electron 下载 .sketch，检查外部色板和两类外部样式的本地与原始 ID。迁移后再检查一次，并读取两张原生图层 PNG。在 Electron 重开后核对实际画布和链接。切回 Figma 检查新增菜单不出现。
5. 在文档替换和资源面板分别新建颜色。核对原生重开后的 swatchID。单独验证透明色板的独立图层透明度、解除绑定、重复标识、未知记录和过期预览。

对照 [替换库](https://www.sketch.com/docs/libraries/renaming-and-replacing-libraries/)、[更新库组件](https://www.sketch.com/docs/libraries/updating-library-components/)、[颜色变量与查找替换](https://www.sketch.com/docs/components-and-styles/color-variables/)、[组件实例的自动圆角](https://www.sketch.com/docs/components-and-styles/styling/corners/) 及 [Mac API Swatch](https://developer.sketch.com/reference/api/#swatch)。

## 导出菜单逐项检查

采用 110 × 65 不透明纯色图层。实际下载并由 ImageIO、Quartz 或 Chromium 的 SVG 解码器核对尺寸和中心像素。矢量 PDF 同时检查没有嵌入位图。JPEG 和 JPG 是同一文件类型的两个菜单选项。

| 选项 | 项目读回 RGBA | 原生读回 RGBA |
| --- | --- | --- |
| PNG、SVG、WebP、PDF、矢量 PDF、TIFF | 255,158,104,255 | 255,158,104,255 |
| JPEG、JPG | 255,158,105,255 | 255,158,105,255 |
| HEIC | 255,158,104,255 | 255,158,105,255 |

九个选项都通过尺寸和色差检查。单色中心不能证明透明边缘、复杂渐变、编码器或所有色域相同。另有实际蒙版、渐隐、插值、ICC、圆角与组件的独立像素门槛。EPS 只保留历史预设。

## 验收与复现

在同一份 desktop-dev 构建上完成 44 组真实 Electron 实测。包含上轮 40 组及下列 4 组，均通过。SQLite 保存、退出后重新打开、硬件渲染和编辑前后 undo/redo 都在独立测试工作区进行。

- 74 个原生输入直接导入，75 个导出文件经 Sketch 第一次重开通过。21 个画框的两份原生 PNG 逐像素相同。Sketch 在读取 4 份历史对照原稿时打印了 hotspot 或 date 类记录的解码错误，同时导出了完整的对照画框。画框数量、ID 和 RGBA 均经过断言。这里无法证明那些历史记录仍可编辑。
- 前端 Vitest 172 个文件，1,526 项通过。原型独立入口 8 项、桌面 Node 136 项、测试入口 131 项、渲染合约 65 项、渲染器合约 55 项通过。
- 内核 51 个 Sketch 集成套件，364 项通过。原生 Metal 蒙版 5 项、格式互操作 70 项通过，后者另有 1 项默认跳过。桌面后端 150 项通过，14 项默认跳过。全仓 GLSL 生成检查和生成器测试通过。
- 单独的格式导出 45 项、Metal 阴影扩展 3 项和着色器解析 1 项通过于本轮的中间版本。没有计入上述最终构建结果。
- 中间测试曾在渐变的新增色标尚未生效时拖动，以及用无效页面 ID 生成跨页文档。修正后的测试先确认色标位置和数量，生成有效 ID，继续断言最终颜色、位置和历史。

和[上一轮](SKETCH_PARITY_20261204.zh-CN.md)使用同样的构建选项及原生工具路径。新增直接入口如下。

```sh
set -e
for name in palette find-color instance-corners formats
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-parity-$name.mjs"
done
node scripts/run-test.mjs -- cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test sketch_shared_styles --test sketch_container_pixels -- --include-ignored
```

起点为 `74b640577cc3f4cb6cad9f45193b820de28cfdd2`。验收代码为 `8c094acf69b55c4d5b26c2b4a499a0f2901e72cb`，随后的说明提交不改变其桌面构建输入。

| 文件 | SHA-256 |
| --- | --- |
| desktop-dev 清单 | `ef049c934df6a50854415d07cd1e87c9f23cfc0747546d10e75a59d0de7e2ad2` |
| WASM，桌面和客户端相同 | `fa53044c966bf7388a7fdd28c96a7c8789ca178384e62a6afde4cd844d97597d` |
| 原型 HTML | `bee5a77a2ad7514e0f9ef91f962ec9169d4f1ac98c744bdc3f2e786ad27b29c8` |
| 原生后端 | `004fdf1bac78d5e52460d7a8550fb91b661bcf197c66bef69c09374f13a6601a` |
| 官方 80 色 color-library.sketch | `78fb63a1e435ec4f1c042ef5e01ec6256a9023f1b3503a9fe82b72fc8b54b93a` |
| 合成 Atelier 输入 | `7014fe6f184a3bbf0d4f30dfa4192bdffe3d54dbc9aa918135c458629fe497af` |
| 合成双实例输入 | `92b264934638ff29e66573d7b0e253d6a7bde84dcd16d0d867a571ecb3ae5b8e` |

## 限制

只把身份唯一、类型和数值可解释的原生色板变成可执行变量。原生引用优先支持纯色填充和描边。样式中的复杂关联、可变外观颜色、无标识或超出设计系统限额的记录不能据此视为完整绑定。图层样式带独立覆写或混合引用时跳过替换。文档颜色查找不修改共享样式、库定义、实例派生层或锁定图层。不能向没有独立绑定能力的色标强行写入变量。

未更改 Figma 专用布局或执行性能验收。物理 HDR、所有仿射变换、每一种可导入的历史档、完整菜单及插件、协作和跨设备同步仍未全量验收。
