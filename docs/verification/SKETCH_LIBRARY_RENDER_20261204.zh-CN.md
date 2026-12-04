# Sketch 组件库、实例、文字和渲染验证

[PR #1726](https://github.com/luckyzifan/futureox-design-editor/pull/1726) · [总清单 #1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) · [前一轮历史原型和导出验证](SKETCH_LEGACY_FLOWS_20261204.zh-CN.md)

对照环境为 Sketch 2026.4.1（238420）、macOS 26.3、Apple M2 Pro、Metal、DPR 2、Electron 44.7。实窗使用隔离配置和合成文档。库编辑和资源删除均作用于测试副本。原稿哈希在原生及 Electron 回放后保持一致。

## 组件库与资源

- 来源库可用时，⌘Return 打开被选实例的实际定义。首先选择一个标识不匹配的库验证拒绝。选中正确文件后定位变体，取消一次存储，再用 ⌘S 完成更新，返回两个已有实例。定义、原始库 ID、消费文档选择与文字覆写均有断言。
- 与组件库取消关联时，整个变体集成为本地资源。原实例仍关联该来源，再次导入同一个库会分配不同的本地标识。组件、图层样式、字符样式和颜色变量分别验证保存、更新及解除关联。来源由文件选择器提供，存储由系统保存对话框确认。
- 资源视图中，颜色变量、组件、两类样式和两类模板可复制或删除。以五类新增场景验证后缀、关键词、删除确认、取消、撤销和重做。删除组件分离已有实例。删除样式保留样式属性。删除模板保留已置入图层。缩小到 180 × 220 的分离实例保留名称、固定子层和继承的白色填充。原生导出图与分离前逐像素一致。
- 检查器替换不同尺寸的来源时，启用「替换时保留当前尺寸」得到 180 × 220，关闭时得到 100 × 88。两次原生重开都核对位置、实例名及选区。配置保存在本机，切换布局后可恢复。
- 图层样式解除保留手动改过的色值。取消关联并更新样式后，覆写成为本地样式。外部文字样式从 18 pt、#604A1E 更新为 29 pt、#BB7700，消费文档原生重开后使用新值。局部字号覆写和不同颜色的段落保留。

## 分离与图层编辑

- 238420 的 ⇧⌘Y 保留内层实例。⌥⇧⌘Y 分离全部内容。原生实窗的单层与递归样本分别保存并核对。源组件需确认后转为普通画框。项目还保留 ⌥⌘Y 别名。
- Electron 通过快捷键、原生菜单和检查器更多选项覆盖两种动作。测试默认、带覆写及显式倍率三组。每组原生 PNG 在分离、撤销和重开后保持同一哈希。Figma 模式的 ⌥⌘B 单独回放。
- 双层相对布局和原生正倍率 1.5 的样本，项目 PNG 与原生 PNG 的最大通道差从 255 降至 32。原生文件重开后预测的绑定、圆角和宽高可直接比对。
- Sketch 布局中，已有 FD 矢量覆写的实例允许继续拖点。普通继承路径仍受保护。FD 保存保留完整网络。导出的 .sketch 用私有数据保存路径，原生 Sketch 显示主组件路径，Futureox 重开可恢复覆写。保存提示标明这个边界。

## 文字与原型

- 固定文本尺寸从原生的两个尺寸字段读取。两个独立字体区段保留大小写、段落对齐、Skia 字重和宽度轴。经 Electron 导出和 Sketch 重开后的 1×、2× PNG 与原稿相同。Electron PNG 仍有超过 16 个色阶的边缘差异，1× 两个区域分别为 943、653 个像素，2× 为 2738、2190 个像素。
- 旧文字用例的原生参考分两种文件版本重新保存。第二段大小写未设置时与明确选择原样逐像素相同。只有给第二段明确指定大写才改变画面。测试独立核对 UTF-16 区段和原生回读。
- 当原型所需的 64 张位图达到 67,155,904 字节，数据 URI 达到 89,542,784 字节时，编辑器内预览仍可交互。色彩比对对带 ICC 的实窗截图执行 ColorSync 转换，64 个色块中心差均不超过 2。切换画框、返回、失焦后 Esc、选区和撤销通过。独立窗口数和超限 IPC 调用均为 0。

## 渲染和文件兼容性

| 样本 | 项目输出对比 Sketch 原生 PNG |
| --- | --- |
| 21° 旋转圆角蒙版，sRGB PNG | 1×、2×、4× 的最大通道差从 64、64、64 下降到 3、2、3 |
| 同一蒙版，Display P3 PNG | 最大差从 44、22、43 下降到 3、2、3，校验 16 位输出与颜色标签 |
| 同一蒙版，SVG 和矢量 PDF | SVG 最大差从 67 降到 40，PDF 从 29 降到 26，残差集中在曲边 |
| 有底色的遮罩 | 原生不透明兄弟层遮住下面的红色，项目消除遮盖错误。两种色域的 PNG 最大差为 2、2、3 |
| 非 Classic 线性、径向渐变 | sRGB 与 P3 的八份矢量 PDF 对比原生 PNG，最大差 7。检查渐变函数和透明度通道 |
| Display P3 SVG | 实测导入 Sketch 和 Futureox 两端导出的 SVG，保留 Display P3 纯色及色标透明度，写 .sketch 后由原生重开 |
| 半透明扩展 RGB | sRGB 和 Display P3 的输入样本原值及透明度导回保持。sRGB 预览显示提示。无法保真表达时，阻止矢量输出使用预览值 |

## 验收和复现

同一 desktop-dev 构建通过 76 组 Electron 工作流，包括 52 组既有回归和 24 组新增回放。原生 74 份样本直接导入。75 份导出文件由 Sketch 首次重开，21 张画框逐像素相同。桌面产品回放还验证 SQLite 保存与应用重启，页面异常数为 0。

- 前端 190 个文件，1,602 项通过。覆盖层 8 项，桌面 Node 142 项，客户端 Node 131 项，两组渲染合约 65、55 项均通过。
- Sketch 内核集成测试 51 组，374 项通过。Metal 6 项通过，格式互操作 72 项通过，1 项忽略。后端 150 项通过，14 项忽略。

从仓库根目录执行。构建前设置 `SKETCHTOOL` 指向签名版本的 CLI。公共样本及字体环境参照[首轮说明](SKETCH_GHENT_FOLLOWUP_1696.zh-CN.md)。

```sh
set -e
node frontend/design-desktop/scripts/build.mjs --fast
for test in sketch-library-edit sketch-resource-actions ghent-style-assets ghent-typography sketch-instance-points sketch-large-preview
do
  node scripts/run-test.mjs -- node "frontend/design-desktop/test/check-$test.mjs"
done
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-resource-actions.mjs --swap
for mode in --extended --svg --svg-import --pdf
do
  node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-color-parity.mjs "$mode"
done
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-parity-effects.mjs --rotated --p3
node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch-detach.mjs --overrides
```

| 构建物 | 标识 |
| --- | --- |
| 基线 | `52945f7e40db14a3cb15772371603a78bb815223` |
| 候选 | `5f1d6f76e33ba3bc628792fb3ead018ac818eaff` |
| 桌面构建清单 SHA-256 | `2cb997cec7f9d4c52ef4457bc2b9041052f9d01a095e59de346cc64adbf9ec55` |
| WASM SHA-256 | `0d5142fae47a19556fc383b8043ab6de0ab72e94b2759ade6953e02a40041e84` |
| 预览页 SHA-256 | `281a35e60fa7d3bddee77d5c69d2a33b61befe7eb9f012a1307c7f094a1effc0` |
| 桌面后端 SHA-256 | `dcdd0d4fcce68807bd69a5642628b65bd35a63fc5bf0e9ad6e0ea0c6c2beca5a` |

## 验证范围

库文件需要用户选取。内核按标识和安装版本查找来源，保存回执触发消费文档刷新。当前用例覆盖普通本地文件库。未验证云端共享库及其他设备同步。内联大原型提供导航，独立置顶和跟随编辑窗口的选区属于小文档独立窗口。HDR 已核对原稿数值，物理 HDR 输出留待对应设备验证。SVG 和 PDF 仍有部分曲边、混合色域及不受支持的渐变。变体集和外部库主来源受转换保护。所有旧稿、任意剪切、插件、已缺失的字体与全部系统输入法仍需按样本验证。

参考 [Sketch 资源视图](https://www.sketch.com/docs/interface-and-settings/the-mac-app-interface/the-assets-view/)、[库组件](https://www.sketch.com/docs/libraries/library-components/)、[库样式](https://www.sketch.com/docs/libraries/library-styles/)、[替换组件](https://www.sketch.com/docs/components-and-styles/replacing/)及[颜色配置](https://www.sketch.com/docs/designing/color-profiles/)。

