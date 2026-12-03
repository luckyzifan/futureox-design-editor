# 本机快捷键方案与右键菜单一致性

2026-12-03 的 Sketch 布局对照 Mac 正式版 2026.4.1（238420）。Figma 保留自己的布局和按键方案。

## 使用方式

快捷键由当前界面布局决定。布局按钮、设置里的“快捷键方案”和工作区自动化的 `settings.patch` 都会同时切换布局和快捷键。旧的快捷键存储值不会覆盖当前布局。设置只影响本机应用或浏览器站点，不写入设计文件；相同存储域的窗口会同步更新。工具栏和画布、图层右键菜单都显示当前布局的实际绑定。

| 常用动作 | Figma-like | Sketch-like |
| --- | --- | --- |
| 选择 / 框选工具 | V | 按住 X 临时框选，松开后回到原工具 |
| 键盘框选 | macOS Option+Space，Windows Ctrl+Space；方向键移动，主修饰键调整选框 | — |
| 选择父图层 | 反斜杠或 Shift+Enter | Shift+Enter |
| 画板 | F 或 A | F |
| 钢笔 / 矢量绘制 | P | V |
| 铅笔 | Shift+P，保留 Alt+P 别名 | P |
| 切片 | S | E |
| 分区 | Shift+S | S 绘制分区，macOS ⌃S 编组为分区 |
| 组件 | Mod+Alt+K | macOS ⌘Y 根据选区创建组件、添加变体或组合为变体，C 或 Y 置入组件 |
| 适应内容 | — | macOS 桌面 ⇧⌘F 使文字、画框或分区适应内容 |
| 命令搜索 | Mod+K，以及键盘布局表的 US Mod+/、德语 QWERTZ Mod+,（S 仍是切片） | 默认 Mod+K。Mac 桌面可在设置中录入未占用的 ⌘ 字母组合 |
| 快捷键一览 | Ctrl+Shift+?，按类别显示当前键位，支持 US QWERTY 和德语 QWERTZ | — |
| 查找图层 | 桌面 Mod+F 打开左侧查找，不写入文档。浏览器保留 Mod+F | 底栏搜索过滤图层树；Ctrl+F 仅显示相关图层。桌面 Mod+F 仍是框选成画板 |
| 原型连线 | 原型模式拖动连接点 | I 从选区连线。无选区时点图层连线或拖出热区 |
| 预览 | Shift+Space | ⌘P 打开独立预览窗口，⇧0 适应窗口，⇧1 填满宽度，Z 实际大小 |
| 评论 | C | N 添加本地评论，⌘Return 提交，⌃N 显示或隐藏，⌃⇧N 显示或隐藏已解决项 |
| 画笔 | Draw 模式 B | 工具菜单 |
| 代码块 | Design 模式 B | — |
| 复制为 PNG | Mod+Shift+C | 菜单 |
| 切换轮廓 | Mod+Shift+O | — |
| 添加 / 移除自动布局 | Shift+A / Alt+Shift+A | ⌘L / ⌥⌘L，保留 Shift+S / Alt+Shift+S |
| 自动固定选区 | — | Sketch 布局 Shift+A；再按一次恢复原约束 |
| 自动固定容器的直接子图层 | — | Sketch 布局 Alt+Shift+A；一步撤销 |
| 去掉描边 | Shift+/ | 不绑定 |
| 去掉填充 | Mac ⌥ /（US Option 产生 ÷，物理键 Slash）；Windows 与 Linux 为 Alt+, | 此方案不含该键 |
| 交换填充和描边 | — | Sketch 布局 Shift+X |
| 隐藏或恢复选区描边 | — | Sketch 布局 Shift+B |
| 隐藏或恢复选区填充 | — | Sketch 布局 Shift+F |
| 键盘尺寸微调 | macOS：Cmd+方向键 1；Cmd+Shift+方向键 10；Windows/Linux 本批未增加绑定 | Mod+方向键 1；Mod+Shift+方向键 10 |
| 覆盖粘贴（保留目标） | Shift+Mod+V，单目标 | Shift+Mod+V，每个目标一份 |
| 粘贴样式并保留目标圆角 | — | macOS Sketch 布局 Ctrl+Alt+Cmd+V |
| 在原图层后面创建副本 | — | macOS Sketch 布局 Cmd+Shift+D |
| 选区居中，保持倍率 | 菜单 | 桌面 Mod+3；浏览器用菜单 |
| 缩放到选区所在的顶层画框 | — | macOS 桌面 Cmd+4；浏览器用缩放菜单 |
| 左、右、上、下对齐与水平、垂直居中 | — | macOS 桌面 Ctrl+Cmd+方向键 或 Ctrl+Cmd+H/V |
| 原始大小 / 适合全部 / 适合选择 | Shift+0 / 1 / 2 | 桌面 Cmd+0 / 1 / 2；浏览器 Shift+0 / 1 / 2 |
| 像素网格 | Shift+'（US QWERTY） | ⌃X |
| 吸附到像素网格 | Mod+Shift+' | Mod+Shift+' |
| 显示或隐藏全部布局参考线 | Shift+G，只改视图状态，不写入文档历史 | 既有 ⌃L（mac），不改 |

Figma-like 的 Shift+/ 对应官方键盘布局表中的 Remove stroke。US 键盘按住 Shift 时该键产生 `?`，物理键仍是 Slash。它清掉当前选区里每一个带描边图层的整组描边，包括隐藏描边、锁定图层、隐藏图层、与父图层一起选中的子图层、描边样式引用和描边宽度绑定。选区不变，一步撤销恢复同一图层。空选区、没有描边，以及没有被选中的子图层不写入历史；编组本身没有描边时不改组内图层。填充样式本身保持链接；若该样式还携带描边，解析会把描边写回，这条快捷键不解除填充样式。绑定不含 Control，因此不占用 ⌃⇧?。Mac 的 ⌥ / 去掉填充，Windows 与 Linux 的 US QWERTY 去掉填充是 Alt+,。Sketch 的 ⇧B 切换描边可见性不在这条绑定里。其它键盘布局把 Remove stroke 改到逗号或冒号等键上，本机预设仍按 US/Generic 的 Shift+/。

Sketch 布局的命令搜索复用现有编辑命令、对齐和几何入口，按名称、别名和完整快捷键过滤，并显示禁用原因。查询、高亮和焦点只留在界面会话里，不进入文档历史。Figma 布局的 S 仍是切片。Sketch 文档已改为 F=Frame；不是旧版 Artboard 的 A。Windows/Linux 用 Ctrl 替代 Cmd。Sketch 的 stack layout 在此只对应已有自动布局命令，不代表布局语义完全一致。双方原有的本地编组、复制属性、导出 PNG、反选等命令继续保留；抓手 H、区域缩放 Z 等共用工具仍可使用。Mod+Shift+C 复制 PNG 与 Mod+Shift+O 切换轮廓只在 Figma 布局拦截。Figma Design 的 B 进入代码块；同一布局的 Draw 模式仍用 B 进入画笔。Sketch 的画笔和 PNG 仍可从菜单访问。Sketch-like 的 E 归切片使用，橡皮不再显示错误的 E 提示。

浏览器保留 Cmd/Ctrl+R、Shift+Cmd/Ctrl+R、Cmd/Ctrl+F、Cmd/Ctrl+0/1/2/3/4；重命名用 F2，粘贴替换用菜单。桌面 Figma 方案的 Mod+F 打开左侧查找：默认当前页，可切到全部页面，按类型筛选，设置里有匹配大小写和全词匹配，上一条 / 下一条定位页面和图层，Escape 关闭并恢复焦点。查找和跳转不写入文档历史。文本输入、文本编辑和模态框仍拥有该快捷键。桌面 Sketch 的 Mod+F 将选区包入画框。Ctrl+Alt 输入在 Windows/Linux 原生入口交由 DOM 的 AltGraph 判断，避免把文本输入误当复制属性。

两套布局分别保存侧栏和检查器的宽度、开合状态。快捷键会随布局切换。下表列的是 macOS 画布拥有焦点时的按键。输入框、菜单和对话框保留键盘操作权。

| 操作 | 按键 |
| --- | --- |
| 从 Figma 切到 Sketch | ⌥⌘S |
| Sketch 中相加、联合、减去、相交、差集 | ⌥⌘A、⌥⌘U、⌥⌘S、⌥⌘I、⌥⌘X |
| 打开本地工作区、打开本机文件 | ⌘O、⇧⌘O |
| 关闭当前文档、打开文档颜色设置 | ⌘W、⇧⌘, |
| 在同级图层间或已进入的路径点间循环 | Tab、⇧Tab |
| 编辑矢量点、清除点选区、退出点编辑 | Return、Esc、再次 Esc |
| 直线、镜像角度和长度、镜像角度、独立 | 1、2、3、4（点编辑时） |
| 显示全部手柄，拖动手柄改成独立 | 按住 ⌥，⌘ 拖动手柄 |
| 在水平或垂直 Stack 中按排列方向移动，移到首尾 | ← → 或 ↑ ↓，加 ⇧ 移到首尾 |
| 选择匹配图层，包括同集不同变体中对应路径的图层 | ⇧⌘M |
| 切回 Figma 布局 | ⌥⇧⌘F |
| 在 Sketch 左栏底部查找图层 | ⌥⌘F |
| 显示选区所在画框内的图层，或恢复完整列表 | ⌃F |
| 展开祖先并在列表中定位选区 | ⇧⌘J |
| 循环选择顶层画框和图形，保持倍率 | fn← / fn→ |
| 前后切换本地文档 | ⌃Tab / ⌃⇧Tab |
| 切换左栏或检查器 | ⌥⌘1 / ⌥⌘2 |
| 显示或隐藏编辑界面 | ⌘. |

前两项是 Futureox 的布局切换键。Figma 的 ⌘F 查找和画布工具保持原来的按键。

## 安全与一致性

- 编辑器命令沿用 `dispatchEditorCommand` 和工具注册表，不新增第二套编辑操作。已有 Rust `ShortcutApi` 仍可单独验证解码能力，活动画布不再绕过当前预设调用旧工具表。
- 输入框、textarea、select、contenteditable、textbox/combobox、菜单和模态弹窗保留键盘所有权。原生菜单入口也检查焦点；文本控件的复制/撤销等仍转交文本编辑命令。
- 合成输入、229/Dead/Process、AltGraph、已处理事件和不匹配的修饰键不会触发画布命令。破坏性/切换命令不因按住重复执行；缩放和微移允许重复。
- 画布右键菜单的提示随平台与方案变化；忙碌/交互期间全部命令禁用。菜单的合成输入和重复 Enter 不会触发点击。
- 画布聚焦时，Shift+F10 / ContextMenu 键在当前选区附近打开菜单，并保留选择。Escape 恢复之前焦点。
- 预设绑定按方案、平台、宿主和 Figma Design/Draw 工具带缓存。工具提示随这些条件变化，不改绘制或渲染管线。

## 官方参考

以下为核对时可访问的官方页面，快捷键按 US/Generic 键盘语义适配；未复制完整第三方表：

- [Figma：快捷键与键盘操作](https://help.figma.com/hc/en-us/articles/360040328653-Use-shortcuts-and-quick-actions)
- [Figma：键盘布局和平台修饰键](https://help.figma.com/hc/en-us/articles/5665442977431-Select-keyboard-layout)
- [Figma：缩放和视图](https://help.figma.com/hc/en-us/articles/360041065034-Adjust-your-zoom-and-view-options)
- [Figma：铅笔工具](https://help.figma.com/hc/en-us/articles/4402723791511-Sketch-on-the-canvas-with-the-pencil-tool)
- [Figma：Design 中的代码图层](https://help.figma.com/hc/en-us/articles/44193259600535-Code-layers-in-Figma-Design)
- [Sketch：Mac 快捷键，页面更新于 2026-11-17](https://www.sketch.com/docs/shortcuts/mac/)
- [Electron：before-input-event 的 isComposing、isAutoRepeat 与菜单抑制](https://www.electronjs.org/docs/latest/api/web-contents#event-before-input-event)

## 验证范围与剩余差距

`shortcut-profiles.test.ts` 运行真实 Editor/WASM 的工具、复制、撤销、编组、显示隐藏和缩放状态变化，覆盖两种方案、三种平台、浏览器/桌面组合。`shortcut-dom.test.tsx` 使用真实 jsdom DOM 事件、React 选择控件和菜单；验证保存/重挂载、跨窗口 storage 事件、文本/模态保护、IME/repeat，以及菜单 Duplicate/Undo 和焦点恢复。原生 Node 测试覆盖真实 main 模块已注册的键盘处理器，替换的仅是 Electron/OS 边界。

这些测试不证明真实浏览器排版、Chromium/Electron OS 焦点顺序、键盘驱动、系统布局或 GPU 输出。桌面回归使用独立工作区与当前构建。实测结果见[初次验证](../../docs/verification/SKETCH_GHENT_20261203.zh-CN.md)及 [#1696 实窗复测](../../docs/verification/SKETCH_GHENT_FOLLOWUP_1696.zh-CN.md)。

在 238420 的 Mac 编辑窗口，按 3 高亮「镜像角度」，按 4 高亮「独立」。[官方按键表](https://www.sketch.com/docs/shortcuts/mac/) 列出的次序相反。本项目采用编辑窗口的次序，文件中保存的模式名不变。

以下限制仍然适用。

1. Figma 文档中的“工具激活后 Enter 插入新对象”和键盘框选不是当前 Canvas 的行为；现有 Enter 分支用于结束钢笔、深入选择或进入编辑模式。
2. Sketch 布局中 ⌘ 方向键沿用微调步长，按住 Shift 使用大步长。⌥⌘ 方向键在适用的画框上保留子层位置。自由位置和 Stack 内的换位分别处理。旋转容器、跨多组的选区和复杂矢量网络仍有未核验的组合。
3. Mac 桌面的 Sketch 命令栏支持自定义和还原。其他命令、插件快捷键和逐语言自定义没有全量配置入口。
4. 实窗覆盖了多级菜单、鼠标悬停、取消和部分键盘导航。尚未核对各种窄屏、硬件菜单键和原生输入法组合。

## 2026-10-19 流程核对补充

- 全选入口统一使用当前预设：Sketch-like 选择共同已进入容器的可见、未锁定直属兄弟；Figma-like 保留本地页级直属对象策略并修复隐藏/锁定过滤。后者不是已证明的 Figma 全部嵌套全选规则。
- Figma Windows/Linux 置顶/置底修正为 Ctrl+Shift+] / [；macOS 保持 Cmd+Option。Sketch-like 保留独立适配。
- Shift+Mod+V 现在路由独立“覆盖粘贴”，原目标保留；旧“粘贴到原位”仍在菜单且无冲突 accelerator。Figma-like 仅单目标；Sketch-like 每目标一份，父局部顶左定位是明确的本地适配，未验证原生 Sketch 旋转锚点。最多 64 个目标，展开 32 MiB/20000 层；独立 root-mask 需先编组，失败不部分应用。
- 覆盖粘贴共享命令含过期异步拒绝与单步撤销，输入控件的原生菜单命令转交文本 Paste；Cmd+3 保持落地后的 zoom，隐藏/空/异页选区不动，锁定可见对象可居中。
- 小地图/缩略导航已依用户要求移除，不属于待补兼容功能。
- 第一批历史回归 6 套件 89/89。其后综合影响回归 11 套件 169/169，TypeScript 检查通过。真实 Canvas 29/29 包含于该客户端影响集；原生模块 66/66 是单独的 Node 测试运行（又包含于其 desktop-contracts 157/157）。真实浏览器、Windows/macOS 键盘与 GPU 未运行。
- 逐操作官方来源、代码和差距见 [本地画布流程逐项对照](../../docs/LOCAL_CANVAS_WORKFLOW_COMPARISON.zh-CN.md)。

### macOS 尺寸键对照范围

真实 Figma UI 对照为 macOS Generic 键盘、画布聚焦、15° 父框内的单矩形，初始 60×60。顺序操作 Cmd Right/Left/Down/Up 得到 61×60、60×60、60×61、60×60；Cmd Shift Right/Left/Down/Up 得到 70×60、60×60、60×70、60×60，每次结果均由 AX 读取。只有初始 before 独立读取，其后 before 依操作顺序推导。此次实操未记录 x/y、每步焦点或 Undo，不据此声称位置锚点、多选、撤销或其他平台已与 Figma 全面对齐。自动回归的历史、重复键、IME 与锁隐藏检查是本实现的独立内部合同。
