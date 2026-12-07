# Figma / Sketch 功能与操作快捷键一一对照表

本文档对照官方 **Figma（含 2025/2026 Design、Draw、Grid、Glass、Progressive Blur、Slots、Variables）** 与 **Sketch（含 2025/2026 Athens 2025.1、Barcelona 2025.2、Copenhagen 2025.3、Dublin 2026.1–2026.2、Florence 2026.3、Ghent 2026.4）** 能力，说明当前桌面端的功能实现状态、文件往返边界与一一对应的快捷键映射。

可执行源码事实源：
- 快捷键解析：`frontend/design-client/src/shortcut-profiles.ts`
- 命令分发：`frontend/design-client/src/editor-commands.ts`、`frontend/design-client/src/editor-shortcuts.ts`
- 操作覆盖清单：`frontend/design-client/src/automation/operation-coverage.ts`
- `.fig` 导入与原生导出：`design-studio/crates/design-kernel/src/fig.rs`、`design-studio/crates/design-kernel/src/fig/export.rs`、`frontend/design-client/src/import-fig*.ts`
- `.sketch` 导入与原生导出：`design-studio/crates/design-kernel/src/interop.rs`

---

## 一、核心功能对照（Figma & Sketch 2025/2026）

状态说明：**已实现**（可编辑、可渲染、支持导入/导出或对应格式往返）；**部分支持**（可执行主干已实现，边界项保留源元数据并给出显式提示）；**显式拒收 / 待扩展**（失败关闭，不静默丢弃数据）。

| 能力领域 | Figma 对应能力 | Sketch 对应能力 | 当前状态 | 说明与往返边界 |
| --- | --- | --- | --- | --- |
| 布局容器与自动布局 | Auto Layout（水平/垂直/换行/绝对定位/Min-Max） | Athens Stacks / Copenhagen Wrap / Florence 负间距与相对尺寸 | **已实现** | 支持 `horizontal` / `vertical` / `wrap`、负间距、`min/max`、相对比例尺寸、`bordersAffectLayout`、`stackingOrder`、忽略布局 |
| 二维网格布局 | 2D CSS Grid Auto Layout（行/列轨道、Span、锚点） | — | **已实现** | 原生支持异构轨道（Fixed / Flex / Hug）、单元格锚点与跨度，并支持 `.fig` 原生导入与导出 |
| 液态玻璃材质 | Glass Effect（折射、深度、色散、高光、Splay、斜角） | Barcelona 2025.2 Glass | **已实现** | 原生 WebGPU / 软件参考渲染一致，支持 `.fig` 与 `.sketch` 双向导入与导出 |
| 渐进模糊 | Progressive Background Blur（双端半径与起止点） | Barcelona 2025.2 Progressive Blur（线性与径向） | **已实现** | 支持背景渐进模糊渲染、编辑、`.sketch` 往返及 `.fig` 原生 Kiwi `BlurOpType::PROGRESSIVE` 导出与重开；图层前景渐进模糊仍显式拒收 |
| 噪点 / 纹理 / 淡出 | Noise / Grain Texture | Fade（线性/径向透明渐变） | **已实现** | Noise 与 Texture 支持渲染及 `.fig` 导出；Sketch Fade 支持渲染与 `.sketch` 往返（`.fig` 导出显式拒收） |
| 圆角与独立描边 | 独立圆角、Corner Smoothing、独立四边描边权重 | Concentric Corners、Dublin 2026.1 独立边框 | **已实现** | 支持四角独立半径、平滑度、四边独立描边权重及变量绑定，支持 `.fig` 与 `.sketch` 双向往返 |
| Figma Draw 矢量画笔 | Dynamic Stroke（频率/抖动/平滑/种子）、可变宽度描边、画笔预设、Shape Builder、路径文字、Vector Networks | 矢量布尔与路径编辑 | **部分支持** | Dynamic Stroke 与 Variable Width Points 支持编辑、渲染及 `.fig` 原生导入/导出；内置矢量画笔支持导入与编辑（原生 `.fig` 导出暂对可编辑自定义画笔显式拒收）；Shape Builder（Draw 模式 `M`）与路径文字已实现 |
| 填充类型 | Solid / Linear / Radial / Angular / Diamond / Image / Tile | Solid / Gradient / Image / Pattern Tile | **部分支持** | 除 `PATTERN` 节点引用填充和 `VIDEO` 填充外均完整渲染与导出；`PATTERN` 与 `VIDEO` 保留源元数据并显式告警，导出失败关闭 |
| 组件与插槽 | Components / Variants / Properties（Bool/Text/Swap）/ 2026 Slots | Symbols / Ghent 2026.4 Component Variants / Overrides / Smart Layout | **部分支持** | 组件属性与变体支持 `.fig` / `.sketch` 双向往返；Component Slots 支持导入、编辑与 `.fig` 插槽声明（`SLOT` / `SLOT_CONTENT_ID`）往返，已填充实例 `slot_contents` 导出 `.fig` 时显式拒收 |
| 变量与共享样式 | Variables / Collections / Modes / Scopes / Code Syntax / Shared Styles | Color Variables / Shared Layer & Text Styles | **已实现** | 支持多模式变量、别名、作用域与共享样式；`.fig` 通过标准 `Internal Only Canvas` 原生导出 |
| 空间 3D 变换 | Scene3D / Transform3D / TransformOrigin | — | **已实现** | 支持透视、3D 旋转/平移、背面可见性与 `.fig` 原生往返 |
| 分区、画板与模板 | Sections / Frames / Constraints / Rulers / Layout Grids | Ghent 2026.4 Sections / Frames / Graphics / Templates | **已实现** | 支持 Section、Frame、Graphic、Template、约束、参考线与布局网格 |
| 老版本文件兼容 | 旧版 `fig-kiwi`（v20–v106） | 旧版 `.sketch`（v97 / app 48.2 起，含历史遗留覆盖与归档富文本） | **已实现** | 自动补齐斜体 run（schema 27）、锚点曲线模式（schema 28）等版本声明；对无外部库声明的本地孤立历史符号覆盖按休眠覆盖保留并显式告警，外部库缺失仍严格失败关闭 |
| 原型交互 | Triggers（Click/Hover/Press/Drag/Key/Timeout）与变量条件动作 | Hotspots / Prototype Links / Fixed Scrolling | **部分支持** | 基础跳转、叠加层、变量赋值、条件分支与固定滚动已实现；未覆盖的高级过渡配置保留源元数据并显式提示 |

---

## 二、快捷键一一对照表（Figma 模式 vs Sketch 模式）

说明：macOS 下 `Mod` = `⌘`；Windows / Linux 下 `Mod` = `Ctrl`。标注 `Desktop` 表示仅桌面应用绑定（浏览器端保留系统/标签页快捷键）。

### 1. 工具切换

| 操作 | Figma 官方 / 本应用 Figma 模式 | Sketch 官方 / 本应用 Sketch 模式 |
| --- | --- | --- |
| 选择工具（Move） | `V` | `Esc`（画布退出工具回到选择） |
| 缩放工具（Scale） | `K` | `K` |
| 画板 / Frame | `F` / `A` | `A` / `F` |
| 图形容器（Graphic） | — | `G` |
| 分区（Section） | `Shift+S`（工具栏） | `S` |
| 切片（Slice） | `S` | `E` |
| 矩形 / 圆角矩形 | `R` | `R`（矩形）/ `U`（圆角矩形） |
| 线条 / 箭头 | `L` / `Shift+L` | `L` / `Shift+L` |
| 椭圆 | `O` | `O` |
| 文本 | `T` | `T` |
| 钢笔 / 铅笔 | `P` / `Shift+P`（或 `Alt+P`） | `V`（钢笔）/ `P`（铅笔） |
| 形状生成器（Shape Builder） | `M`（Figma Draw 模式） | — |
| 代码块 / 画笔 | `B`（Design 为代码块；Draw 为画笔） | — |
| 橡皮擦 / 原型面板切换 | `E`（橡皮擦）；`Shift+E`（矢量编辑内为橡皮擦，外部切换 Design/Prototype） | — |
| 吸管（Eyedropper） | `I`（macOS 另支持 `Ctrl+C`） | `Ctrl+C`（macOS）/ `Shift+I`（Win/Linux） |
| 评论 / 热点 | `C`（评论） | `N`（评论）/ `W`（热点）/ `I`（创建交互连线） |
| 抓手（Hand） | `H` / 按住 `Space` | `H` / 按住 `Space` |

### 2. 视图、标尺与导航

| 操作 | Figma 模式 | Sketch 模式 |
| --- | --- | --- |
| 放大 / 缩小 | `+` / `=` / `Mod+=` 与 `-` / `Mod+-` | `+` / `=` / `Mod+=` 与 `-` / `Mod+-` |
| 缩放到 100% | `Shift+0`（Desktop 另支持 `Mod+0`） | `Shift+0`（Desktop 另支持 `Mod+0`） |
| 缩放至全部内容（Fit） | `Shift+1` | `Shift+1`（Desktop 另支持 `Mod+1`） |
| 缩放至选中图层 | `Shift+2` | `Shift+2`（Desktop 另支持 `Mod+2`） |
| 居中选中 / 缩放到顶层画板 | — | `Mod+3` / `Mod+4`（macOS Desktop） |
| 上一画板 / 下一画板 | `Shift+N` / `N` | `Home` / `End`（macOS Desktop） |
| 上一页 / 下一页 | `PageUp` / `PageDown` | `PageUp` / `PageDown`（macOS `Fn+↑/↓`） |
| 新建页面 | — | `Mod+Shift+N`（Desktop） |
| 显示/隐藏标尺（Rulers） | `Shift+R` | `Ctrl+R`（macOS） |
| 显示/隐藏布局参考线（Layout Guides） | `Shift+G` | `Ctrl+L` |
| 显示/隐藏网格（Grid） | — | `Ctrl+G`（macOS） |
| 显示/隐藏像素网格（Pixel Grid） | `Shift+'` | `Ctrl+X`（macOS） |
| 像素对齐开关（Snap to Pixel） | `Mod+Shift+'` | — |
| 轮廓线视图（Outlines） | `Shift+O` / `Mod+Shift+O` / `Mod+Y` | — |
| 切换界面侧边栏 / 隐藏 UI | `Mod+\` / `Mod+.` | `Mod+Alt+1`（左栏）/ `Mod+Alt+2`（右栏） |
| 切换 Design / Prototype 面板 | `Shift+E` | `Mod+Shift+1` / `Mod+Shift+2` |
| 快捷命令面板（Quick Actions / Command Bar） | `Mod+K` / `Mod+/`（德语 QWERTZ 为 `Mod+,`） | `Mod+K`（macOS 可自定义） |
| 快速插入组件 | `Shift+I` | `C` / `Y` |
| 查找图层（Desktop） | `Mod+F` | — |
| 快捷键参考面板 | `Ctrl+Shift+/` | — |

### 3. 选择、编组、布局与组件

| 操作 | Figma 模式 | Sketch 模式 |
| --- | --- | --- |
| 撤销 / 重做 | `Mod+Z` / `Mod+Shift+Z` | `Mod+Z` / `Mod+Shift+Z`（非 Mac 另支持 `Mod+Y`） |
| 复制 / 剪切 / 粘贴 | `Mod+C` / `Mod+X` / `Mod+V` | `Mod+C` / `Mod+X` / `Mod+V` |
| 原位粘贴 / 替换粘贴（Desktop） | `Mod+Shift+V` / `Mod+Shift+R` | `Mod+Shift+V` / `Mod+Shift+R` |
| 复制属性 / 粘贴属性 | `Mod+Alt+C` / `Mod+Alt+V` | `Mod+Alt+C` / `Mod+Alt+V`（不含圆角 `Ctrl+Alt+Mod+V`） |
| 复制副本 / 背后复制 | `Mod+D` | `Mod+D` / `Mod+Shift+D`（macOS） |
| 复制为 PNG | `Mod+Shift+C` | — |
| 全选 / 反选 / 选择同类 | `Mod+A` / `Mod+Shift+A` / `Mod+Alt+A` | `Mod+A` / `Ctrl+Mod+A`（强制）/ `Mod+Shift+A`（顶层）/ `Mod+Shift+M`（同类） |
| 进入子图层 / 返回父图层 | `Enter` / `Shift+Enter` / `\` | `Enter` / `Esc`（逐级向上）/ `Shift+Esc`（选中所属 Symbol） |
| 编组 / 取消编组 | `Mod+G` / `Mod+Shift+G`（Desktop 另支持 `Mod+Backspace`） | `Mod+G` / `Mod+Shift+G`（Desktop 另支持 `Mod+Backspace`） |
| 选中项建画板（Frame Selection） | `Mod+Alt+G` | `Mod+F`（Desktop）/ `Mod+Alt+G` |
| 选中项建分区（Section） | — | `Ctrl+S`（macOS） |
| 添加自动布局 / 堆叠（Auto Layout / Stack） | `Shift+A` | `Mod+L`（macOS/Desktop）/ `Shift+S` |
| 移除自动布局 / 堆叠 | `Alt+Shift+A` | `Mod+Alt+L`（macOS/Desktop）/ `Alt+Shift+S` |
| 自动固定引脚（Auto Pin） | — | `Shift+A`（选区）/ `Alt+Shift+A`（内容） |
| 忽略堆叠布局（Ignore Stack） | — | `Mod+Shift+I`（macOS） |
| 创建组件 / 跳转主组件 | `Mod+Alt+K` / `Mod+Ctrl+Alt+K`（Win `Mod+Alt+Shift+K`） | `Mod+Y`（macOS）/ `Mod+Alt+K` |
| 分离实例（Detach Instance） | `Mod+Alt+B` | `Mod+Shift+Y` / `Mod+Alt+Y`（全量分离 `Mod+Alt+Shift+Y`） |
| 遮罩（Use as Mask） | `Mod+Ctrl+M`（Win/Linux `Mod+Alt+M`） | `Mod+Ctrl+M`（Win/Linux `Mod+Alt+M`） |
| 锁定 / 显隐 | `Mod+Shift+L` / `Mod+Shift+H` | `Mod+Shift+L` / `Mod+Shift+H` |
| 重命名图层 | `Mod+R`（Desktop）/ `F2` | `Mod+R`（Desktop）/ `F2` |
| 画板贴合内容（Fit to Content） | — | `Mod+Shift+F`（Desktop） |
| 对齐像素边界 / 坐标取整 | — | `Ctrl+Mod+X` / `Mod+Shift+P`（macOS） |

### 4. 排列、对齐、矢量与外观

| 操作 | Figma 模式 | Sketch 模式 |
| --- | --- | --- |
| 上移一层 / 下移一层 | `Mod+]` / `Mod+[` | `Mod+]` / `Mod+[` |
| 置顶 / 置底 | `]` / `Mod+Alt+]`（Win `Mod+Shift+]`）与 `[` / `Mod+Alt+[` | `Mod+Alt+]` / `Mod+Alt+[` |
| 水平翻转 / 垂直翻转 | `Shift+H` / `Shift+V` | `Shift+H` / `Shift+V` |
| 左/右/上/下/水平居中/垂直居中对齐 | `Alt+A` / `Alt+D` / `Alt+W` / `Alt+S` / `Alt+H` / `Alt+V` | `Ctrl+Mod+←/→/↑/↓/H/V`（macOS Desktop） |
| 水平分布 / 垂直分布 / 整理（Tidy） | `Ctrl+Alt+H` / `Ctrl+Alt+V` / `Ctrl+Alt+T` | — |
| 布尔运算（Union/Subtract/Intersect/Exclude） | `Alt+Shift+U` / `Alt+Shift+S` / `Alt+Shift+I` / `Alt+Shift+E` | `Mod+Alt+U` / `Mod+Alt+S` / `Mod+Alt+I` / `Mod+Alt+X` |
| 轮廓化描边 / 拼合矢量 | `Mod+Alt+O` / `Mod+E`（macOS 另支持 `Alt+Shift+F`） | `Mod+Alt+O` / `Mod+Enter`（进入编辑） |
| 交换填充与描边 | `Shift+X` | `Shift+X` |
| 移除填充 / 移除描边 | `Alt+/`（macOS）/ `Alt+,`（Win/Linux）与 `Shift+/` | `Shift+F`（切换填充）/ `Shift+B`（切换边框） |
| 透明度快捷键 | `0`–`9` | `0`–`9` |
| 键盘微调尺寸（宽/高 ±1 / ±10） | `Mod+方向键` / `Mod+Shift+方向键`（macOS） | `Mod+方向键` / `Mod+Shift+方向键`（加 `Alt` 仅裁切容器） |

### 5. 文本排版

| 操作 | Figma 模式 | Sketch 模式 |
| --- | --- | --- |
| 粗体 / 斜体 / 下划线 / 删除线 | `Mod+B` / `Mod+I` / `Mod+U`（macOS 另 `Alt+U`）/ `Mod+Shift+X` | `Mod+B` / `Mod+I` / `Mod+U` / `Mod+Shift+X` |
| 文本左对齐 / 居中 / 右对齐 / 两端对齐 | `Mod+Alt+L` / `Mod+Alt+T` / `Mod+Alt+R` / `Mod+Alt+J` | `Mod+Shift+{` / `Mod+Shift+\|` / `Mod+Shift+}`（macOS） |
| 增大 / 减小字号 | `Mod+Shift+.` / `Mod+Shift+,` | — |
| 增大 / 减小字重 | `Mod+Alt+.` / `Mod+Alt+,` | — |
| 增大 / 减小字距 | `Mod+.` / `Mod+,` | — |
| 增大 / 减小行高 | `Shift+Alt+.` / `Shift+Alt+,` | — |
| 无序列表 / 有序列表 | `Mod+Shift+8` / `Mod+Shift+7` | — |
