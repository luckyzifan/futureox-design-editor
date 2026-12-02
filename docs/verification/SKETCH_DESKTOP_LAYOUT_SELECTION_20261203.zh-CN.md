# Sketch 2025.1.3 的布局、选区和文件往返

本轮以 macOS 26.3 arm64 上安装的 Sketch 2025.1.3（203472）为准。原生键鼠对照使用新建的临时文档。文件对照使用该版本附带的 `sketchtool`。负对照基线为 `9c78f0976`，整合进 `61c9e7474` 后重新验证。界面参考随版本有差异，例如 #456 的底部搜索框取自 2026.3.1。

## 原生交互与编辑器结果

| 操作 | 在原生 Sketch 观察到的结果 | 编辑器验证 |
| --- | --- | --- |
| 普通点选、Shift 点选、编组、Command 点选子层 | 可以先选整个编组，再穿透到其中一个矩形 | 画布命中、Shift 多选、层级与键盘回归 |
| 空选区的 Tab 和 Shift+Tab | 从当前页最底或最上层开始。后续按图层列表顺序循环 | 旧版首次按键未被画布处理，修复后按图层 ID 逐步断言 |
| Return、Esc、同级切换 | Return 选全组内直接子层。全选时 Tab 收束为最上面的子层，Shift+Tab 收束到最下面。Esc 回到父组 | 同一输入在 Canvas、Editor 和左侧选中行交叉核对 |
| 锁定图层 | 空选区可用 Shift+Tab 定位最上方的锁定层，从可编辑兄弟继续切换会跳过它 | 覆盖锁定、隐藏、跨页隔离和表单焦点 |
| 普通选区外观 | 当前浅色窗口的活动行与矩形描边为橙色，失焦行变灰，角点白填灰边。25×25 和 30×30 的静止样本都没有尺寸胶囊 | 检查 DOM 与 GPU 选区命令、窗口焦点切换及拖动描边。原生拖动中逐帧像素仍未验收 |
| 图层搜索与页面面板 | 左栏宽 230 pt，图层搜索在页面上方。输入名称时页面列表保持可见 | 搜索、类型组合、相关图层、页面折叠和恢复；图层行高 27 px |
| 空选区检查器 | 空白画布显示文档色彩配置和页面颜色。选中图层时显示设计或原型 | 色彩设置走现有编辑器，取消后再选恢复之前的选项卡 |
| 排列、蒙版与层叠 | 原生菜单含六个按画框对齐方向、轮廓与透明度蒙版、层叠主轴与交叉轴设置 | 真实 Editor 事务、撤销重做。两种蒙版经 Sketch 导出 64×64 PNG，中心 alpha 分别为 255 和 64，范围外均为 0 |
| 编组中的层级提升 | 上移后位于原父组之后，置顶后成为当前页最前的顶层。样本目标的画布坐标在两次操作中都保持 (130,102) | 核对父项、绘制顺序、旋转与多来源选择及一次撤销 |
| 旧版 Smart Layout 和画框模板 | 设置六种方向或清除布局，选择器可以取消。模板在 Sketch 归档中使用 `isTemplate` | FD 和 .sketch 往返核对轴、锚点、子项顺序与模板标记 |
| 普通容器原位转换 | Group、Frame、Graphic 间转换保留原 ID，两子项的顺序和世界坐标一致。包含固定边的样例收紧至 (505,5,93,68) | 原档与候选输出各由 Sketch 导出三幅图，三对 93×68 图片的 RGBA 均逐字节一致 |

在两份独立的 Sketch 空白文档中分别按 R 与 O。拖出矩形或椭圆后都只有一个选中图层，直接点击空白后仍是一个图层、选区为空。项目旧版在此时仍处于绘制模式，会意外再增加一个图层。现有回归同时核对对象数、选择和一次撤销的结果。[画布选择用例](../../frontend/design-client/src/canvas-selection-workflows.test.tsx) · [桌面交互回放](../../frontend/design-desktop/scripts/check-sketch-layout-selection.mjs)

## 文件与原生读回

| 输入和操作 | 核对内容 | 结果 |
| --- | --- | --- |
| 官方解包样本导入 | 生产 WASM 直接载入原件，核对页面、顶层 ID 和顺序；另以 Sketch 的迁移输出为输入 | 联合版本直接导入 74/74。独立分支曾核对全部 77 页、93 个顶层图层。联合版本末轮另存参照有 1 份自身损坏，剩余 73 份均通过 |
| 官方样本整档导出 | 检查 Futureox 写出档的 ZIP CRC、页面引用与页序，然后分别由 Sketch 读入模型、重新保存 | 原生读取 75/75。独立分支有一次另存 75/75；联合版本三轮另存分别为 73/75、74/75、74/75 |
| 5 份回归文件的整档往返 | 同一版本 Sketch 将原记录和导回结果导出成 PNG，按画板或母版 ID、尺寸及解码 RGBA 比较 | 21/21 完全一致，包括空间模糊、文本布局、外部库消费者、两版母版 |
| 参考线 | 页面和画板上的六条水平、垂直参考线，包括负值和小数。编辑、导回、Sketch 再保存 | 六条坐标均保留；旧记录中的对象写法也可更新 |
| 真实 117 文件 | 经过生产导入核对结构 | 1 页、752 个节点、106 个文本层 |
| 桌面文件工作流 | 从实际文件输入打开 117 和 library-v1，在图层面板改名，通过文件菜单导出兼容 .sketch，再用原生 Sketch 读取 | 两份文件都保存了新名称、保留页数，原件 SHA-256 未变 |
| 选区 PNG 规格 | 前缀、固定宽度、透明底以及按透明像素裁切 | 完整及选区导出经 Sketch 解码核对。裁切示例从 256×192 得到 90×90，半倍为 45×45 |
| 选区 Symbol | Smart Layout 方向及锚点、原 Symbol ID、实例背景、覆写开关和克隆子层路径 | 原生重新打开后保留可编辑字段 |
| 嵌套 Symbol 替换 | WFP StepNavigation 实例与六个依赖母版，替换后继续解析文字覆盖 | 源档和回写经 Sketch 导出的 SVG 都为 246×59，在 (0,15) 绘制 `Skipped item` |
| 含过期引用的 Bootstrap 文档 | 桌面源工作副本中改名、撤销、重做和整档导出；比较原件与输出归档 | 4,978 个索引对象。旧覆盖逐项保留、仅被编辑的页面变化，原件哈希一致，Sketch 能重新打开输出 |

悬空覆盖仍会触发严格导入错误。桌面提供保留原始记录的工作副本，可继续编辑有效画板。该差别继续由 [#1628](https://github.com/luckyzifan/futureox-design-editor/issues/1628) 跟踪。

在连续两层都只有一个子项的原生样本中，执行“上移”后，Sketch 保存的页面清空，撤销后恢复三个原始对象。当前编辑器保留被提升的图层，该特殊情况单独记录在 [#1652](https://github.com/luckyzifan/futureox-design-editor/issues/1652)。

## 复跑入口

在仓库根目录运行。桌面验收使用独立 profile。本机 Sketch 命令行工具和仓库规定的字体依赖用于原生结果核对。

```sh
node frontend/design-desktop/scripts/build.mjs --release
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-sketch-layout-selection.mjs
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-sketch-file-workflow.mjs
node scripts/run-test.mjs -- node frontend/design-client/scripts/check-sketch-native-import.mjs
node scripts/run-test.mjs -- node frontend/design-client/scripts/check-sketch-native-export.mjs
```

逐像素用例用同一版本的 Sketch 对源档与回写档执行 `sketchtool export artboards`，选项为 `--formats=png --scales=1 --include-symbols=YES --use-id-for-name=YES`。按 ID 配对后用 Pillow 解码为 RGBA，比较尺寸与完整字节。文件位于 [回归样本目录](../../testing/fixtures/regression)。

桌面交互在 Electron 44.7.0 的实际窗口验证，画布报告 `gpu`。窗口视口分别为 1280×660、1040×660，分别验证中文和英文，布局断言检查用户可点击区域及相对位置。文件工作流默认使用 library-v1，在命令末尾传入 117.sketch 的路径可复跑真实文件。验收使用生产前端、release WASM 和同一源码的 debug 本地文件后端及 design-prepare。WASM SHA-256 为 `ab8d0bfbac051aa27c8e781f45cf09a6b5e00fcf404dbbdc7c66e92b2cf08509`。工作流同时核对输出改名成功及输入未改写。

联合 Rust 运行 81 项常规测试，并显式运行两项真实归档用例和一项源工作副本测试，合计 84 项通过。桌面宿主 111 项在串行复跑通过，之前有一轮插件启动等待超时。客户端 64 个测试文件首次执行 527 项，525 项通过。布尔快捷键用例在默认时限内单独复跑通过。内嵌大中文字体的 SVG 用例在默认 30 秒内多次超时，以单次命令的 120 秒上限运行后全部字节、重导入和撤销断言通过。仓库的默认测试时限保持 30 秒。追加的容器、层级和旧版菜单组合 11 项通过，其中有与前述套件重叠的用例。

## 验收边界

75 份项目输出均由原生模型读取器验证。21 个画板/母版的渲染提供该样本集的逐像素证据。其他画板、字体、第三方插件、Sketch Workspace 云服务和所有文档组合仍没有逐项对照结论。此次范围是 Sketch 桌面功能，未进行 Figma 布局验收或性能测量。

已在直接来自官方 JSON 的样本和项目回写件上分别观察到 `sketchtool migrate` 返回成功、其另存件却缺少 `document.json`。同一输入的 300 次独立复验均得到有效归档，触发条件尚未确定。测试用原生 `diff` 独立验证读取，用 `migrate` 验证保存。坏归档的 `diff` 退出码为 24。两项分别记账，任一失败会使复验退出非零。通过 `SKETCH_IMPORT_EVIDENCE_DIR` 和 `SKETCH_EXPORT_EVIDENCE_DIR` 可保留失败样本。[原生另存异常 #1657](https://github.com/luckyzifan/futureox-design-editor/issues/1657)
