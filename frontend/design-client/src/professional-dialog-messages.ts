import { presentChrome, presentChromePhrase } from './english-chrome'
import { interfacePreference, useInterfacePreferences, type InterfaceLocale, type UiMode } from './interface-preference'
import { getDateTimeFormat } from './intl-text'
import { translateRuntimeError } from './runtime-error-i18n'
import { surfaceEnglish } from './surface-dialog-catalog'
import { translateAgentRuntimeText } from './design-ai/agent-runtime-i18n'
import { variableModeLimit } from './variable-limits'
/** Display-only allowlist. Never translate authored names, history labels or core identifiers. */
const english: Readonly<Record<string, string>> = Object.freeze({
  "溢出滚动": "Overflow",
  "应用于模板中的 $n / $N。": "Used for $n / $N in the template.",
  "无法更新组件库，请检查引用或先完成当前操作": "Could not update library. Check references or finish the current operation.",
  "更新组件…": "Update Components…",
  "测量线": "Measurement",
  "不滚动": "No scrolling",
  "水平滚动": "Horizontal",
  "垂直滚动": "Vertical",
  "双向滚动": "Both directions",
  "形状构建器": "Shape builder",
  "只读文档无法使用形状构建器": "Shape builder is unavailable in a read-only document.",
  "只读外部库页、内部隐藏页或辅助页上的图层无法执行形状构建": "Shape builder is unavailable on read-only library, internal or auxiliary pages.",
  "形状生成器": "Shape builder",
  "界面渲染出现异常": "Interface rendering error",
  "当前视图未能完成渲染，未保存的更改仍可尝试恢复。请点击重试或重新加载界面。": "The current view could not finish rendering. Unsaved changes may still be recoverable. Retry or reload the interface.",
  "动画面板": "Animation panel",
  "大文档工作区": "Large document workspace",
  "设计助手": "Design assistant",
  "标注队列": "Annotations",
  "打开 AI 标注队列": "Open AI annotation queue",
  "原型预览": "Prototype preview",
  "文档历史": "Document history",
  "检查设计": "Check designs",
  "连接路径": "Join Paths",
  "连接所选路径": "Join Selection",
  "平滑连接": "Smooth Join",
  "删除并修复": "Delete and Heal",
  "拆分矢量": "Split Vector",
  "简化矢量": "Simplify Vector",
  "偏移矢量": "Offset Vector",
  "裁切路径": "Cut Path",
  "闭合路径": "Close Path",
  "打开路径": "Open Path",
  "反转路径方向": "Reverse Path Direction",
  "组件目录": "Component catalog",
  "插件面板": "Plugin panel",
  "GPU 内存面板": "GPU memory panel",
  "渲染性能面板": "Rendering performance panel",
  "帧节奏": "Frame pacing",
  "关闭形状构建器": "Close shape builder",
  "拖过要合并的区域，或按住 Alt / Option 拖选要删除的区域。应用时可一次撤销。": "Drag across regions to merge, or hold Alt / Option to select regions to delete. Applying creates one undo step.",
  "可选择的形状区域": "Selectable shape regions",
  "清除选择": "Clear selection",
  "操作": "Operation",
  "合并所选区域": "Merge selected regions",
  "删除所选区域": "Delete selected regions",
  "无": "None",
  "取消": "Cancel",
  "恢复到上次保存？": "Revert to Saved?",
  "恢复": "Revert",
  "已是当前版本": "Already the current version",
  "保存当前设计的修改？": "Save changes to this design?",
  "不保存": "Don’t Save",
  "保存": "Save",
  "另存为": "Save As",
  "从磁盘重新载入": "Reload from disk",
  "重新加载": "Reload",
  "重新打开": "Reopen",
  "接管编辑": "Take over editing",
  "此文件为只读或已锁定，不能修改。可另存为副本。": "This file is read-only or locked and cannot be modified. Save a copy instead.",
  "磁盘上的文件已变更。重新加载会放弃当前未保存的修改，或另存为副本。": "The file on disk changed. Reloading discards unsaved edits, or save a copy instead.",
  "文件已从磁盘删除或移动。可另存为副本。": "This file was deleted or moved on disk. Save a copy instead.",
  "另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。": "Another window is editing this design. Read-only here; reload or take over editing.",
  "源文件已在磁盘上变更。请重新打开，或另存为副本。": "The source file changed on disk. Reopen it or save a copy instead.",
  "应用": "Apply",
  "完成": "Done",
  "请先结束当前编辑再应用形状构建": "Finish the current edit before applying shape builder.",
  "文档已变化，请关闭后重新打开": "The document changed. Close and reopen this dialog.",
  "请先结束当前编辑": "Finish the current edit first.",
  "请选择 1–16 个不重复的闭合形状": "Select 1–16 distinct closed shapes.",
  "请选择 1–64 个不重复的形状": "Select 1–64 distinct shapes.",
  "形状构建需要同一容器中的图层": "Shape builder requires layers in the same container.",
  "请先将蒙版内容转换为独立矢量": "Convert masked content to independent vectors first.",
  "仅支持未蒙版的闭合形状；请先烘焙布尔或画笔路径": "Only unmasked closed shapes are supported. Bake boolean or brush paths first.",
  "连接线、白板对象和热点图层不支持形状构建": "Connectors, board objects, and hotspot layers are not supported in shape builder.",
  "仅支持未蒙版的基础形状、直线或矢量路径；请先烘焙布尔或画笔路径": "Only unmasked shapes, lines, or vector paths are supported. Bake boolean or brush paths first.",
  "所选形状需要可见填充、可见描边或开放分割路径": "Selected layers need a visible fill, visible stroke, or open divider path.",
  "可见描边已展开为闭合区域轮廓": "Visible strokes are expanded into closed region outlines.",
  "开放路径已作为无宽度分割线切分闭合区域，其描边宽度不会保留在结果中": "Open paths act as zero-width region dividers; their stroke width is not kept in the result.",
  "未贯穿闭合形状的悬空开放路径未产生区域切分": "Open paths ending inside a shape do not split regions.",
  "路径偏移已烘焙为闭合区域轮廓": "Path offsets are baked into closed region outlines.",
  "模糊或阴影等图层效果无法在分割区域间无损保留，应用后将省略效果": "Blur, shadow, and other layer effects cannot be preserved losslessly across split regions and will be omitted.",
  "图案平铺填充将按生成区域的局部边界重新对齐": "Pattern tile fills realign to each generated region's local bounds.",
  "请先将可见描边转换为轮廓": "Outline visible strokes first.",
  "请先烘焙路径偏移或效果": "Bake path offsets or effects first.",
  "当前形状构建支持纯色填充": "Shape builder currently supports solid fills.",
  "锁定、隐藏、裁切或实例内容无法直接构建": "Locked, hidden, clipped or instance content cannot be built directly.",
  "锁定、隐藏、蒙版或实例内容无法直接构建": "Locked, hidden, masked or instance content cannot be built directly.",
  "形状构建预览已过期，请重新打开": "The shape builder preview is stale. Reopen it.",
  "未知形状构建操作": "Unknown shape builder operation.",
  "请选择有效区域": "Select valid regions.",
  "设备与尺寸画板": "Device and size frames",
  "关闭": "Close",
  "逻辑设计尺寸，不模拟设备硬件。新画板放在当前页面最右侧，不嵌入选中图层。": "Logical design sizes, not device hardware simulations. New frames are placed at the far right of the current page, outside the selected layer.",
  "搜索画板预设": "Search frame presets",
  "搜索名称或尺寸": "Search names or sizes",
  "预设分类": "Preset category",
  "全部分类": "All categories",
  "交换宽高（横竖方向）": "Swap width and height (orientation)",
  "画板尺寸预设": "Frame size presets",
  "没有匹配的预设": "No matching presets",
  "名称": "Name",
  "自定义画板名称": "Custom frame name",
  "宽": "Width",
  "自定义画板宽": "Custom frame width",
  "高": "Height",
  "自定义画板高": "Custom frame height",
  "创建自定义画板": "Create custom frame",
  "手机": "Phone",
  "平板": "Tablet",
  "桌面": "Desktop",
  "演示文稿": "Presentation",
  "手表": "Watch",
  "纸张": "Paper",
  "社交媒体": "Social media",
  "插件": "Plugin",
  "Figma 社区": "Figma Community",
  "归档": "Archive",
  "页面已变化，请关闭后重新打开": "The page changed. Close and reopen this dialog.",
  "画板未创建": "The frame was not created.",
  "宽高必须为 1–100000 的整数": "Width and height must be integers from 1 to 100000.",
  "请先结束当前输入或操作": "Finish the current input or operation first.",
  "当前页面不可用": "The current page is unavailable.",
  "页面层级无效，无法安全放置画板": "The page hierarchy is invalid. The frame cannot be placed safely.",
  "当前画布位置不可用": "The current canvas position is unavailable.",
  "画板未创建，请结束当前编辑后重试": "The frame was not created. Finish the current edit and try again.",
  "画框尺寸预设": "Frame dimension presets",
  "选择模板": "Choose template",
  "将所选画板改为该逻辑尺寸。名称、位置和裁剪不变；直接子图层按已有约束调整，自动布局按现有规则重排。不会新建画板，也不模拟设备硬件。": "Applies this logical size to the selected frame. Its name, position and clipping stay unchanged; direct children follow their existing constraints, and auto layout uses its current rules. This does not create a frame or simulate device hardware.",
  "请先选中一个画板": "Select a frame first.",
  "画板已锁定": "The frame is locked.",
  "图形容器不使用画板尺寸预设": "Graphic containers do not use frame size presets.",
  "组件实例不能直接套用画板尺寸预设": "A component instance cannot take a frame size preset directly.",
  "所选画板已变化，请关闭后重新打开": "The selected frame changed. Close and reopen this dialog.",
  "预设尺寸超出该画板的最小或最大尺寸": "The preset is outside this frame's minimum or maximum size.",
  "父级自动布局会改写该画板尺寸，预设未应用": "The parent auto layout would overwrite this frame size. The preset was not applied.",
  "预设尺寸未能按原样应用到当前画板": "The preset size was not applied to the current frame as requested.",
  "画板尺寸未应用": "The frame size was not applied.",
  "设备与尺寸画框": "Device and size frames",
  "搜索画框预设": "Search frame presets",
  "自定义画框": "Custom frame",
  "自定义": "Custom",
  "调整滚动视口宽度": "Resize scroll viewport width",
  "调整滚动视口高度": "Resize scroll viewport height",
  "调整滚动视口尺寸": "Resize scroll viewport size",
  "自定义画框名称": "Custom frame name",
  "自定义画框宽": "Custom frame width",
  "自定义画框高": "Custom frame height",
  "创建自定义画框": "Create custom frame",
  "自定义画板": "Custom frame",
  "画框未创建": "The frame was not created.",
  "页面层级无效，无法安全放置画框": "The page hierarchy is invalid. The frame cannot be placed safely.",
  "画框未创建，请结束当前编辑后重试": "The frame was not created. Finish the current edit and try again.",
  "将所选画框改为该逻辑尺寸。名称、位置和裁剪不变；直接子图层按已有约束调整，层叠布局按现有规则重排。不会新建画框，也不模拟设备硬件。": "Applies this logical size to the selected frame. Its name, position and clipping stay unchanged; direct children follow their existing constraints, and stack layout uses its current rules. This does not create a frame or simulate device hardware.",
  "逻辑设计尺寸，不模拟设备硬件。新画框放在当前页面最右侧，不嵌入选中图层。": "Logical design sizes, not device hardware simulations. New frames are placed at the far right of the current page, outside the selected layer.",
  "请先选中一个画框": "Select a frame first.",
  "画框已锁定": "The frame is locked.",
  "组件实例不能直接套用画框尺寸预设": "A component instance cannot take a frame size preset directly.",
  "图形容器不使用画框尺寸预设": "Graphic containers do not use frame size presets.",
  "所选画框已变化，请关闭后重新打开": "The selected frame changed. Close and reopen this dialog.",
  "预设尺寸超出该画框的最小或最大尺寸": "The preset is outside this frame's minimum or maximum size.",
  "父级层叠布局会改写该画框尺寸，预设未应用": "The parent stack layout would overwrite this frame size. The preset was not applied.",
  "预设尺寸未能按原样应用到当前画框": "The preset size was not applied to the current frame as requested.",
  "画框尺寸未应用": "The frame size was not applied.",
  "移除全部横向参考线": "Remove all horizontal guides",
  "移除全部纵向参考线": "Remove all vertical guides",
  "移除全部参考线": "Remove all guides",
  "添加横向参考线": "Add horizontal guide",
  "添加纵向参考线": "Add vertical guide",
  "锁定参考线": "Lock guides",
  "解锁参考线": "Unlock guides",
  "重置标尺原点": "Reset Ruler Origins",
  "重设标尺原点": "Reset Ruler Origin",
  "拖动设置标尺原点，双击重设": "Drag to set ruler origin, double-click to reset",
  "参考线位置": "Guide position",
  "横向标尺操作": "Horizontal ruler actions",
  "纵向标尺操作": "Vertical ruler actions",
  "隐私与保留说明": "Privacy and retention",
  "会话与限制说明": "Session and limits",
  "坐标与更新说明": "Coordinate and update notes",
  "容器尺寸说明": "Container resize notes",
  "文本覆盖说明": "Text override notes",
  "色彩与格式说明": "Color and format details",
  "预设尺寸说明": "Preset sizing notes",
  "色彩与 HDR 说明": "Color and HDR notes",
  "文档色彩空间": "Document color space",
  "点击": "On click",
  "拖动": "On drag",
  "关闭标注": "Close annotations",
  "点击画布放置标注，或选择已有标注。": "Click the canvas to place an annotation, or select an existing one.",
  "标注内容": "Annotation content",
  "删除标注": "Delete annotation",
  "标注分类": "Annotation category",
  "无分类": "No category",
  "钉选属性": "Pinned properties",
  "标注正文": "Annotation text",
  "添加标注…": "Add annotation…",
  "当前为渐变填充，此处编辑首个色标颜色。": "Gradient fill: editing the first stop color here.",
  "当前首个填充不支持扩展颜色编辑。": "The first fill does not support extended color editing.",
  "解除绑定": "Unbind",
  "无效的外部原型链接或目标": "Invalid external prototype URL or target",
  "无法打开外部链接": "Could not open the external link.",
  "开发模式只能查看，不能修改文档": "Dev Mode is view-only; documents cannot be modified.",
  "当前文档为只读，无法修改文档设置。": "This document is read-only. Document settings cannot be modified.",
  "当前文档为只读，无法执行批量重命名。": "This document is read-only. Batch rename is unavailable.",
  "无法启用广色域 / HDR": "Could not enable wide color / HDR.",
  "当前文档为只读，无法修改字体设置。": "This document is read-only. Font settings cannot be modified.",
  "当前文档为只读，无法修改组件库设置。": "This document is read-only. Library settings cannot be modified.",
  "不支持的文件格式；支持 .fd、.sketch、.fig、.svg、.svgz、.pdf、.json 以及 PNG、JPEG、WebP、GIF、TIFF 图片": "Unsupported file format. Supported formats: .fd, .sketch, .fig, .svg, .svgz, .pdf, .json, and PNG, JPEG, WebP, GIF, TIFF images.",
  "四舍五入到像素": "Round to Pixel",
  "贴合像素边界": "Fit Selection to Pixel Bounds",
  "层叠布局控制所选图层的位置，无法单独对齐到像素": "Stack layout controls the position of selected layers and cannot be individually aligned to pixels.",
  "当前页面为受保护的只读组件库页面，当前页图层不可修改。": "This page is a protected read-only library page. Layers on this page cannot be modified.",
  "此历史快照不包含可预览的页面。": "This snapshot has no previewable pages.",
  "缓入缓出": "Ease In-Out",
  "缓出": "Ease Out",
  "缓入": "Ease In",
  "利落": "Snappy",
  "过冲": "Overshoot",
  "柔和": "Gentle",
  "弹性": "Bouncy",
  "无法切换本地工作区，请重试。": "Could not switch the local workspace. Try again.",
  "无法渲染透明覆盖层，请重试。": "Could not render the transparent overlay. Try again."
})
const chineseError: Readonly<Record<string, string>> = Object.freeze({
  'Invalid external prototype URL or target': '无效的外部原型链接或目标',
})
// One lookup for both catalogs, preserving the existing english-over-surface priority.
const catalogLookup = new Map<string, string>([
  ...Object.entries(surfaceEnglish),
  ...Object.entries(english),
])
function catalogValue(source: string): string | undefined {
  return catalogLookup.get(source)
}
const dynamicPatterns: ReadonlyArray<{ pattern: RegExp; format: (groups: string[]) => string }> = [
  { pattern: /^(顺时针|逆时针|向左|向右)旋转 90°$/, format: ([direction]) => `Rotate 90° ${direction === '顺时针' || direction === '向右' ? 'Right' : 'Left'}` },
  { pattern: /^历史版本 r(\d+) 已不存在，请刷新列表$/, format: ([revision]) => `Version r${revision} no longer exists. Refresh the list.` },
  { pattern: /^(重命名模板|前缀|后缀|查找文字|替换文字|图层名称|编号分隔符)无效，最多 200 个字符且不能含控制字符$/, format: ([label]) => `${catalogValue(label) ?? label} is invalid. Use at most 200 characters and no control characters.` },
  { pattern: /^仍有 (\d+) 处引用；请先移除或改用其他资源：([\s\S]*)$/, format: ([count, list]) => `Still referenced in ${count} places. Remove those references or switch to another resource first: ${list}` },
  { pattern: /^不可预览：([\s\S]*)$/, format: ([detail]) => `Cannot preview: ${translateProfessional(detail, 'en')}` },
  { pattern: /^面板载入失败：([\s\S]*)$/, format: ([detail]) => `The panel failed to load: ${translateProfessional(detail, 'en')}` },
  { pattern: /^当前文件暂时无法预览：([\s\S]*)$/, format: ([detail]) => `This file cannot be previewed right now: ${translateProfessional(detail, 'en')}` },
  { pattern: /^此层不可编辑位置\/尺寸：([\s\S]*)$/, format: ([detail]) => `This layer’s position and size cannot be edited: ${translateProfessional(detail, 'en')}` },
  { pattern: /^正在生成 revision (\d+) 的原生页面快照…$/, format: ([revision]) => `Creating the native page snapshot for revision ${revision}…` },
  { pattern: /^正在生成修订 (\d+) 的原生页面快照…$/, format: ([revision]) => `Creating the native page snapshot for revision ${revision}…` },
  { pattern: /^正在准备 ([\s\S]+)…$/, format: ([name]) => `Preparing ${name}…` },
  { pattern: /^([\s\S]+)：正在按当前内存分段准备页面…$/, format: ([name]) => `${name}: preparing the page in chunks for the current memory budget…` },
  { pattern: /^([\s\S]+)：已载入第 (\d+)–(\d+) 个画板 \/ 对象，共 (\d+) 个。可切换上一部分 \/ 下一部分；完整导出包含全部内容。$/, format: ([name, from, to, total]) => `${name}: loaded artboards / objects ${from}–${to} of ${total}. Switch to the previous or next section; full export includes everything.` },
  { pattern: /^(完整页面|当前画板 \/ 对象)已载入：([\d,]+) 个场景节点。$/, format: ([kind, nodes]) => `${kind === '完整页面' ? 'Full page' : 'Current artboard / object'} loaded: ${nodes} scene nodes.` },
  { pattern: /^共 (\d+) 个画板。可切换页面、缩放查看细节，或双击画板进入编辑。$/, format: ([count]) => `${count} artboards total. Switch pages, zoom in to inspect, or double-click an artboard to edit.` },
  { pattern: /^(\d+) 页，素材预览 (\d+)\/(\d+)。可切页、平移和缩放，原始图层正在后台准备。$/, format: ([pages, done, total]) => `${pages} ${pages === '1' ? 'page' : 'pages'}, asset previews ${done}/${total}. You can switch pages, pan, and zoom while original layers prepare in the background.` },
  { pattern: /^画布已就绪：(\d+) 个画板。双击画板进入编辑。$/, format: ([count]) => `Canvas ready: ${count} ${count === '1' ? 'artboard' : 'artboards'}. Double-click an artboard to edit.` },
  { pattern: /^正在绘制画布 (\d+) \/ (\d+)…$/, format: ([done, total]) => `Rendering canvas ${done} / ${total}…` },
  { pattern: /^完整文件已导出：([\s\S]+)$/, format: ([name]) => `Full file exported: ${name}` },
  { pattern: /^选区已导出：([\s\S]+)$/, format: ([name]) => `Selection exported: ${name}` },
  { pattern: /^内容 (\d+)–(\d+) \/ (\d+)$/, format: ([from, to, total]) => `Items ${from}–${to} / ${total}` },
  { pattern: /^(\d+) 个图层已选择$/, format: ([count]) => `${count} ${count === '1' ? 'layer' : 'layers'} selected` },
  { pattern: /^已打开本机设计 · 版本 (\d+)$/, format: ([revision]) => `Opened local design · Version ${revision}` },
  { pattern: /^自动保存失败，当前修改已保留：([\s\S]*)$/, format: ([detail]) => `Autosave failed; current changes were kept: ${translateProfessional(detail, 'en')}` },
  { pattern: /^桌面关闭保护同步失败：([\s\S]*)$/, format: ([detail]) => `Failed to sync desktop close protection: ${translateProfessional(detail, 'en')}` },
  { pattern: /^设计已写入，但持久化确认有警告：([\s\S]*)$/, format: ([detail]) => `Design written, but persistence confirmation reported a warning: ${translateProfessional(detail, 'en')}` },
  { pattern: /^工作副本已写入，但持久化确认有警告：([\s\S]*)$/, format: ([detail]) => `Working copy written, but persistence confirmation reported a warning: ${translateProfessional(detail, 'en')}` },
  { pattern: /^已保存「([\s\S]+)」的先前版本；当前还有未保存的修改$/, format: ([name]) => `Saved an earlier version of “${name}”; newer unsaved changes remain` },
  { pattern: /^已保存「([\s\S]+)」的先前版本到磁盘文件；当前还有未写入磁盘的修改$/, format: ([name]) => `Saved an earlier version of “${name}” to the disk file; newer changes are not written to disk` },
  { pattern: /^设计已写入磁盘文件，但持久化确认有警告：([\s\S]*)$/, format: ([detail]) => `Design written to the disk file, but persistence confirmation reported a warning: ${translateProfessional(detail, 'en')}` },
  { pattern: /^源文件：([\s\S]*)$/, format: ([name]) => `Source file: ${name}` },
  { pattern: /^文件已被外部修改。当前画布已保留，请另存为，或重新打开磁盘文件：([\s\S]*)$/, format: ([detail]) => `The file was modified outside the app. The current canvas was kept. Save as a new file or reopen from disk: ${translateProfessional(detail, 'en')}` },
  { pattern: /^操作失败，当前画布已保留：([\s\S]*)$/, format: ([detail]) => `Operation failed; the current canvas was kept: ${translateProfessional(detail, 'en')}` },
  { pattern: /^图片加载失败:\s*([\s\S]*)$/, format: ([detail]) => `Failed to load image: ${translateProfessional(detail, 'en')}` },
  { pattern: /^已加载 (\d+) 张图片，单击或拖拽画布依次置入$/, format: ([count]) => `Loaded ${count} images. Click or drag on the canvas to place them in order.` },
  { pattern: /^已导入 (\d+) 个图层；已跳过 (\d+) 个不支持的文件$/, format: ([imported, skipped]) => `Imported ${imported} ${imported === '1' ? 'layer' : 'layers'}; skipped ${skipped} unsupported ${skipped === '1' ? 'file' : 'files'}.` },
  { pattern: /^当前填充已绑定颜色变量「([\s\S]+)」，请先解除绑定后再编辑扩展颜色。$/, format: ([name]) => `This fill is bound to color variable “${name}”. Unbind it before editing the extended color.` },
  { pattern: /^已忽略其余 (\d+) 个未同时导入的文件（一次只能打开一个设计文件）$/, format: ([skipped]) => `Skipped ${skipped} additional ${skipped === '1' ? 'file' : 'files'} that could not be opened together with the design file.` },
]
function translateKnownSegments(source: string): string | null {
  if (!source.includes('；')) return null
  const parts = source.split('；')
  if (parts.length < 2) return null
  const translated = parts.map(part => {
    const known = catalogValue(part)
    if (known !== undefined) return known
    for (const { pattern, format } of dynamicPatterns) {
      const match = pattern.exec(part)
      if (match) return format(match.slice(1))
    }
    return null
  })
  return translated.every((part): part is string => part !== null) ? translated.join('; ') : null
}
function hasHan(source: string): boolean {
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) return true
  }
  return false
}

/** Display translation. Unknown diagnostics, authored names and unmatched history summaries stay verbatim. */
export function translateProfessional(source: string, locale: InterfaceLocale = 'zh-CN', uiMode?: UiMode): string {
  if (typeof source !== 'string' || source.length === 0) return source
  if (locale !== 'en') {
    if (Object.hasOwn(chineseError, source)) return chineseError[source]
    const runtimeZh = translateRuntimeError(source, locale)
    if (runtimeZh !== source) return runtimeZh
    if (source.startsWith('Error: ')) {
      const inner = source.slice(7)
      if (Object.hasOwn(chineseError, inner)) return `Error: ${chineseError[inner]}`
      const innerZh = translateRuntimeError(inner, locale)
      if (innerZh !== inner) return `Error: ${innerZh}`
    }
    return source
  }
  if (source.startsWith('撤销：') || source.startsWith('重做：')) {
    const prefix = source.startsWith('撤销：') ? 'Undo' : 'Redo'
    const inner = source.slice(3)
    const localized = localizeEditHistoryLabel(inner, locale, uiMode)
    if (localized !== undefined && !/[\u3400-\u9fff]/.test(localized)) return `${prefix}: ${localized}`
  }
  const direct = catalogValue(source)
  if (direct !== undefined) return direct
  const runtimeError = translateRuntimeError(source, locale)
  if (runtimeError !== source) return runtimeError
  if (source.startsWith('Error: ')) return `Error: ${translateProfessional(source.slice(7), locale, uiMode)}`
  // 44% of dialog labels live only in english-chrome phrases; check that exact catalog
  // before paying for all dynamic regex patterns.
  const phrase = presentChromePhrase(source)
  if (phrase !== undefined) return phrase
  const runtime = translateAgentRuntimeText(source, locale)
  if (runtime !== source) return runtime
  if (!hasHan(source)) return source
  for (const { pattern, format } of dynamicPatterns) {
    const match = pattern.exec(source)
    if (match) return format(match.slice(1))
  }
  return translateKnownSegments(source) ?? presentChrome(source, locale)
}
const dialogTranslators = new Map<InterfaceLocale, (source: string) => string>()
export function useProfessionalDialogText() {
  const { locale } = useInterfacePreferences()
  let tr = dialogTranslators.get(locale)
  if (!tr) {
    tr = (source: string) => translateProfessional(source, locale)
    dialogTranslators.set(locale, tr)
  }
  return { locale, tr }
}
const diffFieldLabels = ['名称', '文本内容', '位置 / 变换', '宽度', '高度', '填充', '描边', '效果', '不透明度', '字号', '文字样式', '子图层顺序', '所属容器 / 顺序', '图层', '页面', '页面顺序', '字体资源', '设计系统', '变量', '样式', '集合', '组件库', '启用模式', '值', '模式', '默认模式', '类型', '说明', '别名', '绑定', '样式引用', '覆盖', '继承集合', '图层映射', '组件', '代码语法', '作用域', '顺序', '旋转', '缩放']
export function translateChangeKind(label: string, locale: InterfaceLocale) {
  if (locale !== 'en') return label
  if (label === '删除') return 'Deleted'
  return translateProfessional(label, locale)
}
export function translateDiffField(field: string, locale: InterfaceLocale) {
  if (locale !== 'en') return field
  const direct = catalogValue(field)
  if (direct !== undefined) return direct
  for (const label of diffFieldLabels) {
    if (field.startsWith(`${label}.`)) return `${translateProfessional(label, locale)}${field.slice(label.length)}`
  }
  if (!field.includes('.')) return field
  return field.split('.').map(part => catalogValue(part) ?? part).join('.')
}
export function translateGeneratedDiffValue(field: string, value: string | undefined, locale: InterfaceLocale) {
  if (locale !== 'en' || value === undefined || field === '名称' || field.startsWith('文本')) return value
  if (value === '未设置' || value === '已设置' || value === '[资源内容已省略]' || value === '[资源内容]') return translateProfessional(value, locale)
  const items = /^(\d+) 项$/.exec(value)
  if (items && (field === '字体资源' || field === '子图层顺序')) return `${items[1]} items`
  return value
}
export function historyStorageIntro(name: string, desktop: boolean, locale: InterfaceLocale) {
  const where = desktop ? (locale === 'en' ? 'the local design library' : '本机文档库') : (locale === 'en' ? 'this browser' : '本机浏览器')
  return locale === 'en'
    ? `Versions of “${name}” are kept in ${where} and can be viewed offline. Restoring creates a new version and does not overwrite existing history.`
    : `「${name}」的历史版本保存在${where}，断网也可查看；恢复会创建新版本，不会覆盖现有历史。`
}
export function historyVersionLine(revision: number, summary: string | undefined, when: string, locale: InterfaceLocale) {
  const label = summary ?? translateProfessional('自动保存', locale)
  return locale === 'en' ? `Version ${revision} · ${label} · ${when}` : `版本 ${revision} · ${label} · ${when}`
}
export function revisionActionLabel(action: '预览版本' | '比较版本' | '恢复版本', revision: number, locale: InterfaceLocale) {
  if (locale !== 'en') return `${action} ${revision}`
  const verb = action === '预览版本' ? 'Preview version' : action === '比较版本' ? 'Compare version' : 'Restore version'
  return `${verb} ${revision}`
}
export function diffHeading(from: number, to: number, count: number, locale: InterfaceLocale) {
  return locale === 'en' ? `Version ${from} → ${to} · ${count} ${count === 1 ? 'change' : 'changes'}` : `版本 ${from} → ${to} · ${count} 项变化`
}
export function confirmRestoreBody(revision: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `There are unsaved changes. Restoring version r${revision} discards them. Saved history is not affected.`
    : `当前有未保存的修改；恢复版本 r${revision} 会丢弃这些修改（已保存的历史不受影响）。`
}
export function readOnlyPreviewTitle(revision: number, name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Read-only preview · Version ${revision} · ${name}` : `只读预览 · 版本 ${revision} · ${name}`
}
export function previewPageLabel(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Preview page ${name}` : `预览页面 ${name}`
}
export function libraryVersionLine(revision: number, when: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Version ${revision} · ${when}` : `版本 ${revision} · ${when}`
}
const LOCAL_TIMESTAMP_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
})
/** Locale-aware local timestamp for library, history and home rows. Stored values stay epoch milliseconds. */
export function formatLocalTimestamp(value: number | string | Date, locale: InterfaceLocale): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  try {
    return getDateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', LOCAL_TIMESTAMP_OPTIONS).format(date)
  } catch {
    return date.toISOString()
  }
}
export function libraryHistoryTitle(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `${name} · Version history` : `${name} · 历史版本`
}
export function batchRenameHelp(count: number, locale: InterfaceLocale, pageScope = false) {
  const en = locale === 'en'
  if (pageScope) return en
    ? `${count} layers on this page · Use Filter to include only matching current names. Filtered layers keep their current names.`
    : `${count} 个当前页面图层 · 可用过滤仅包含现有名称匹配的图层，未包含的图层保持原名。`
  return en
    ? `${count} selected layers · Numbered from top to bottom in the layer panel. Unselected children are not included.`
    : `${count} 个所选图层 · 按图层面板从上到下编号，不包含未选中的子图层。`
}
export function batchRenameOverflow(total: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `Showing the first 200. Apply renames all ${total} selected layers.`
    : `显示前 200 项；应用时将重命名全部 ${total} 个所选图层。`
}
export function batchRenameStatus(changed: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `${changed} ${changed === 1 ? 'name' : 'names'} will change in one undo step. Locked layers can be renamed; layers inherited inside instances stay tied to their main component.`
    : `${changed} 个名称将改变，可一次撤销。锁定图层可以重命名；实例内部继承图层跟随主组件，无法单独批量重命名。`
}
export function fillHeading(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `${name} · Fill 1` : `${name} · 填充 1`
}
export function saveStyleButton(kind: string, locale: InterfaceLocale) {
  if (locale === 'en') return `Save ${kind} style`
  const labels: Record<string, string> = { paint: '填充', text: '文字', effect: '效果', grid: '网格' }
  const label = labels[kind] ?? kind
  return `保存${label}样式`
}
export function interactionsHeading(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Interactions for ${name}` : `${name} 的交互`
}
export function logicActionLegend(index: number, locale: InterfaceLocale) {
  return locale === 'en' ? `Action ${index}` : `动作 ${index}`
}
export function prototypeTitle(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Prototype · ${name}` : `原型 · ${name}`
}
export function downloadAsset(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Download ${name}` : `下载 ${name}`
}
export function sketchLayerOption(depth: number, name: string, id: string, locale: InterfaceLocale) {
  const prefix = depth === 0 ? translateProfessional('页：', locale) : translateProfessional('层：', locale)
  const label = name || translateProfessional('(未命名)', locale)
  return `${prefix}${'·'.repeat(Math.min(depth, 8))}${label} [${id}]`
}
export function sketchPageOption(name: string, id: string, locale: InterfaceLocale) {
  return `${name || translateProfessional('(未命名页)', locale)} [${id}]`
}
export function sketchPageSummary(pages: number, layers: number, locale: InterfaceLocale) {
  return locale === 'en' ? `${pages} ${pages === 1 ? 'page' : 'pages'} · ${layers} layers (including pages)` : `${pages} 页 · ${layers} 个图层（含页面）`
}
export function sketchViewportDescription(firstPage: boolean, pageName: string, pageId: string, pageCount: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `Only ${firstPage ? 'the first page' : 'the selected page'} “${pageName}” (${pageId}), ${pageCount} pages total. Viewport origin (0, 0), 512 × 384, document coordinates 1:1. Content outside the viewport is hidden and the page is not scaled to fit.`
    : `仅${firstPage ? '首页' : '选中页'}「${pageName}」（${pageId}），共 ${pageCount} 页。视口原点 (0, 0)，512 × 384，文档坐标 1:1；视口外内容不显示，未缩放适配整页。`
}
export function sketchSessionLine(name: string, revision: number, state: string, undo: number, redo: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `${name} · revision ${revision} · ${translateProfessional(state, locale)} · undo ${undo} / redo ${redo}`
    : `${name} · 修订 ${revision} · ${state} · 撤销 ${undo} / 重做 ${redo}`
}
export function fontReplacementSummary(count: number, locale: InterfaceLocale) {
  return locale === 'en' ? `Font substitutions (${count})` : `字体替换记录（${count}）`
}
export function utf16Count(count: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `${count} / 100000 UTF-16 code units (most emoji count as 2). Spaces and line breaks are kept as entered.`
    : `${count} / 100000 UTF-16 单元（多数 emoji 计 2 单元）。原样保留空格与换行。`
}
export function explicitOverrideLine(label: '本实例显式覆盖' | '主组件源文本', value: string | null, locale: InterfaceLocale) {
  const empty = value === null ? (label === '本实例显式覆盖' ? '未设置' : '未提供') : value === '' ? '空字符串' : null
  const shown = empty === null ? value! : translateProfessional(empty, locale)
  if (locale !== 'en') return `${label}：${empty === null ? value : empty}`
  const title = label === '本实例显式覆盖' ? 'Explicit override on this instance' : 'Main component source text'
  return `${title}: ${shown}`
}
export function variableQualifiedLabel(name: string, mode: string, suffix: '' | '值类型' | '搜索别名' | '别名', locale: InterfaceLocale) {
  if (locale !== 'en') return suffix ? `${name} ${mode} ${suffix}` : `${name} ${mode}`
  const detail = suffix === '值类型' ? 'value type' : suffix === '搜索别名' ? 'alias search' : suffix === '别名' ? 'alias' : ''
  return detail ? `${name} ${mode} ${detail}` : `${name} ${mode}`
}
export function renameModeLabel(mode: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Rename mode ${mode}` : `重命名模式 ${mode}`
}
export function deleteModeLabel(mode: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Delete mode ${mode}` : `删除模式 ${mode}`
}
export function exportModeLabel(mode: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Export mode ${mode}` : `导出模式 ${mode}`
}
export function variableDetailsLabel(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Variable details ${name}` : `变量详情 ${name}`
}
export function deleteVariableLabel(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Delete variable ${name}` : `删除变量 ${name}`
}
export function collectionModeLabel(name: string, which: '当前模式' | '默认模式', locale: InterfaceLocale) {
  return locale === 'en' ? `${name} ${which === '当前模式' ? 'current mode' : 'default mode'}` : `${name} ${which}`
}
export function copyModeOption(mode: string, locale: InterfaceLocale) {
  return locale === 'en' ? `Copy ${mode}` : `复制 ${mode}`
}
export function layerModeLabel(name: string, locale: InterfaceLocale) {
  return locale === 'en' ? `${name} layer mode` : `${name} 图层局部模式`
}
export function variableCountStatus(filtered: number, total: number, locale: InterfaceLocale) {
  return locale === 'en' ? `${filtered} / ${total} variables` : `${filtered} / ${total} 个变量`
}
export function modePageStatus(start: number, end: number, total: number, locale: InterfaceLocale) {
  return locale === 'en' ? `Modes ${start}–${end} / ${total}` : `模式 ${start}–${end} / ${total}`
}
export function modeCapacity(count: number, locale: InterfaceLocale, limit = variableModeLimit()) {
  return locale === 'en' ? `${count}/${limit} modes` : `${count}/${limit} 模式`
}
export function variablePageStatus(shown: string, total: number, locale: InterfaceLocale) {
  return locale === 'en' ? `${shown} / ${total} variables` : `${shown} / ${total} 个变量`
}
export function removalTitle(blocked: boolean, name: string, locale: InterfaceLocale) {
  const verb = blocked ? translateProfessional('暂不能删除', locale) : translateProfessional('确认删除', locale)
  return locale === 'en' ? `${verb} “${name}”` : `${verb}「${name}」`
}
export function removalReferences(count: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `Still referenced in ${count} ${count === 1 ? 'place' : 'places'}. Change those references and try again. Bindings are not removed automatically.`
    : `仍有 ${count} 处引用。请先修改以下引用，再重试；不会自动解除绑定或删除依赖。`
}
export function removalMore(count: number, locale: InterfaceLocale) {
  return locale === 'en' ? `${count} more ${count === 1 ? 'reference' : 'references'}.` : `另有 ${count} 处引用。`
}
export function bindingHeading(count: number, name: string, locale: InterfaceLocale) {
  const who = count > 1 ? (locale === 'en' ? `${count} layers` : `${count} 个图层`) : name
  return locale === 'en' ? `${who} · Local modes and bindings` : `${who} · 局部模式与绑定`
}
export function leaveBody(name: string, reason: string, locale: InterfaceLocale) {
  if (reason === 'revert') {
    return locale === 'en'
      ? `Your unsaved changes to “${name}” will be discarded and the last saved version on disk will be restored.`
      : `将放弃对「${name}」尚未保存的修改，并恢复到磁盘上上次保存的版本。`
  }
  return locale === 'en'
    ? `“${name}” has changes that are not saved to a file. You can save before ${reason === 'close' ? 'closing the window' : reason === 'tab' ? 'closing this document' : 'leaving this design'}.`
    : `「${name}」有未保存到文件的修改。${reason === 'close' ? '关闭窗口' : reason === 'tab' ? '关闭此文档' : '离开当前设计'}前可以先保存。`
}
/** Dedicated confirmation for restoring a history revision over a dirty canvas. */
export function historyRestoreDialogText(name: string, revision: number | undefined, locale: InterfaceLocale) {
  if (locale === 'en') {
    const target = revision === undefined ? 'the selected history version' : `history version r${revision}`
    return {
      title: revision === undefined ? 'Restore history version?' : `Restore version r${revision}?`,
      body: `“${name}” has unsaved changes. Restoring ${target} will discard them. You can save the current version first.`,
      cancel: 'Cancel',
      restore: 'Restore',
      saveFirst: 'Save current version then restore',
    }
  }
  const target = revision === undefined ? '所选历史版本' : `历史版本 r${revision}`
  return {
    title: revision === undefined ? '恢复历史版本？' : `恢复历史版本 r${revision}？`,
    body: `「${name}」有尚未保存的修改。恢复${target}会丢弃这些修改；可以先保存当前版本再恢复。`,
    cancel: '取消',
    restore: '恢复',
    saveFirst: '保存当前版本后再恢复',
  }
}
export function localWindowTitle(count: number, locale: InterfaceLocale) {
  return locale === 'en' ? `Local windows: ${count}` : `本机窗口：${count}`
}
export function stripInternalErrorPrefix(message: string): string {
  let clean = message.trim()
  while (/^(?:Error:\s*|本机联动[：:]\s*|Local windows[：:]\s*)/i.test(clean)) {
    clean = clean.replace(/^(?:Error:\s*|本机联动[：:]\s*|Local windows[：:]\s*)/i, '').trim()
  }
  return clean
}
export function localLinkStatus(message: string, locale: InterfaceLocale) {
  const clean = stripInternalErrorPrefix(message)
  return translateProfessional(clean, locale)
}
export function shapeRegionLabel(id: string, locale: InterfaceLocale) { return locale === 'en' ? `Region ${id}` : `区域 ${id}` }
export function shapeSelectionSummary(selected: number, total: number, locale: InterfaceLocale) {
  return locale === 'en'
    ? `${selected} / ${total} regions selected. Other regions are kept; new vectors use the solid fill of each region's topmost source.`
    : `${selected} / ${total} 个区域已选。保留其余区域；新矢量使用各区域最上层来源的纯色填充。`
}

const HISTORY_LABEL_EN: Record<string, string> = {
  '创建矩形': 'Create Rectangle',
  '创建椭圆': 'Create Ellipse',
  '创建画框': 'Create Frame',
  '创建画板': 'Create Artboard',
  '创建文字': 'Create Text',
  '创建线条': 'Create Line',
  '创建直线': 'Create Line',
  '创建多边形': 'Create Polygon',
  '创建星形': 'Create Star',
  '创建切片': 'Create Slice',
  '创建分区': 'Create Section',
  '创建编组': 'Create Group',
  '创建图形': 'Create Graphic',
  '创建热区': 'Create Hotspot',
  '创建热点': 'Create Hotspot',
  '创建矢量': 'Create Vector',
  '创建蒙版': 'Create Mask',
  '创建主组件': 'Create Component',
  '创建组件': 'Create Component',
  '创建组件集': 'Create Component Set',
  '创建自动布局': 'Add Auto Layout',
  '创建副本': 'Duplicate',
  '创建便签': 'Create Sticky',
  '创建连接器': 'Create Connector',
  '创建表格': 'Create Table',
  '创建代码块': 'Create Code Block',
  '创建选区画板': 'Create Section',
  '创建路径文本': 'Create Text on Path',
  '创建动画': 'Create Animation',
  '创建并应用共享样式': 'Create and Apply Shared Style',
  '创建资源副本': 'Duplicate Asset',
  '创建颜色变量副本': 'Duplicate Color Variable',
  '设置自动布局': 'Set Auto Layout',
  '设置层叠布局': 'Set Stack Layout',
  '修改自动布局': 'Edit Auto Layout',
  '移除自动布局': 'Remove Auto Layout',
  '移除层叠布局': 'Remove Stack Layout',
  '创建层叠布局': 'Create Stack',
  '调整自动布局间距': 'Adjust Auto Layout Spacing',
  '调整内边距': 'Adjust Padding',
  '调整层叠顺序': 'Adjust Stack Order',
  '修改重叠顺序': 'Edit Overlap Order',
  '应用建议布局': 'Apply Suggested Layout',
  '隐藏时留白': 'Preserve Space When Hidden',
  '隐藏时保留空间': 'Preserve Space When Hidden',
  '吸附到网格单元格': 'Snap to Grid Cell',
  '调整网格轨道': 'Resize Grid Track',
  '重置网格轨道比例': 'Reset Grid Track Ratio',
  '制作网格': 'Make Grid',
  '转换容器类型': 'Convert Container Type',
  '转换为画框': 'Convert to Frame',
  '转换为分区': 'Convert to Section',
  '转换为编组': 'Convert to Group',
  '将编组转换为画框': 'Convert Group to Frame',
  '水平紧贴排列': 'Pack Horizontal',
  '垂直紧贴排列': 'Pack Vertical',
  '分布图层': 'Distribute Layers',
  '调整尺寸以适应内容': 'Size to Fit',
  '调整为填充': 'Size to Fill',
  '移动图层': 'Move Layer',
  '移动图层层级': 'Reorder Layer',
  '移动画框边界': 'Move Frame Bounds',
  '移动矢量节点': 'Move Vector Point',
  '移动 3D 原点': 'Move 3D Origin',
  '移动透视灭点': 'Move Perspective Vanishing Point',
  '移动参考线': 'Move Guide',
  '微调参考线': 'Nudge Guide',
  '设置参考线位置': 'Set Guide Position',
  '移动关键帧': 'Move Keyframe',
  '移动属性关键帧': 'Move Property Keyframe',
  '移动原型流程起点': 'Move Flow Starting Point',
  '移动覆盖层位置': 'Move Overlay Position',
  '重置覆盖层位置': 'Reset Overlay Position',
  '移动评论图钉': 'Move Comment Pin',
  '移到画框': 'Move to Frame',
  '在层级结构中上移': 'Move Up in Hierarchy',
  '发送图层': 'Send Layers',
  '调整大小': 'Resize',
  '恢复原始尺寸': 'Restore Original Size',
  '缩放图层': 'Scale Layer',
  '等比缩放图层': 'Scale Layer',
  '四角变换': 'Quad Transform',
  '旋转': 'Rotate',
  '旋转画板': 'Rotate Frame',
  '旋转图层': 'Rotate Layer',
  '旋转 180°': 'Rotate 180°',
  '顺时针旋转 90°': 'Rotate 90° Right',
  '逆时针旋转 90°': 'Rotate 90° Left',
  '向右旋转 90°': 'Rotate 90° Right',
  '向左旋转 90°': 'Rotate 90° Left',
  '旋转 3D 图层': 'Rotate 3D Layer',
  '旋转副本': 'Rotate Copies',
  '重复变换': 'Repeat Transform',
  '烘焙重复变换': 'Bake Repeat Transform',
  '删除图层': 'Delete Layer',
  '删除页面': 'Delete Page',
  '删除参考线': 'Delete Guide',
  '移除参考线': 'Remove Guide',
  '添加参考线': 'Add Guide',
  '参考线': 'Edit Guide',
  '删除原型连线': 'Delete Prototype Link',
  '删除矢量节点': 'Delete Vector Point',
  '删除并愈合节点': 'Delete and Heal Point',
  '删除并修复': 'Delete and Heal',
  '删除并修复路径': 'Delete and Heal Path',
  '删除空白文字': 'Delete Empty Text',
  '删除本地评论': 'Delete Comment',
  '删除评论回复': 'Delete Comment Reply',
  '删除标注': 'Delete Annotation',
  '删除动画': 'Delete Animation',
  '删除动画轨道': 'Delete Animation Track',
  '删除关键帧': 'Delete Keyframe',
  '删除属性关键帧': 'Delete Property Keyframe',
  '删除交互': 'Delete Interaction',
  '删除共享样式': 'Delete Shared Style',
  '删除组件': 'Delete Component',
  '删除资源': 'Delete Asset',
  '删除颜色变量': 'Delete Color Variable',
  '修改属性': 'Edit Properties',
  '修改约束': 'Edit Constraints',
  '修改钉扎': 'Edit Constraints',
  '修改固定': 'Edit Constraints',
  '重置固定': 'Reset Pins to Default',
  '允许组件覆盖': 'Allow Overrides',
  '禁用组件覆盖': 'Disable Overrides',
  '设置可覆盖项': 'Set Overridable Properties',
  '修改尺寸模式': 'Edit Sizing Mode',
  '修改填充': 'Edit Fill',
  '修改描边': 'Edit Stroke',
  '修改效果': 'Edit Effects',
  '修改填充颜色和不透明度': 'Edit Fill',
  '修改描边颜色和不透明度': 'Edit Stroke',
  '修改选区颜色不透明度': 'Edit Selection Opacity',
  '将选区颜色转为本地覆盖': 'Convert Selection Color to Local',
  '覆盖实例颜色': 'Override Instance Color',
  '修改选区颜色': 'Edit Selection Color',
  '重置颜色覆盖': 'Reset Color Overrides',
  '调整选区颜色相对不透明度': 'Adjust Selection Opacity',
  '交换填充和描边': 'Swap Fills and Borders',
  '四舍五入到像素': 'Round to Pixel',
  '贴合像素边界': 'Fit Selection to Pixel Bounds',
  '修改宽度模式': 'Edit Width Resizing',
  '修改高度模式': 'Edit Height Resizing',
  '修改文字样式': 'Edit Text Style',
  '修改文字排版': 'Edit Typography',
  '修改文字对齐': 'Edit Text Alignment',
  '修改文字垂直对齐': 'Edit Vertical Alignment',
  '修改文字大小写': 'Edit Text Case',
  '修改矢量锚点类型': 'Edit Corner Type',
  '修改锚点曲线模式': 'Edit Point Mode',
  '修改组件属性': 'Edit Component Property',
  '修改变体值': 'Edit Variant Value',
  '修改蒙版模式': 'Edit Mask Mode',
  '修改交互': 'Edit Interaction',
  '修改关键帧缓动': 'Edit Keyframe Easing',
  '修改当前关键帧缓动': 'Edit Current Keyframe Easing',
  '修改色彩管理': 'Edit Color Management',
  '启用色彩管理': 'Enable Color Management',
  '修改表格行列': 'Edit Table Rows and Columns',
  '修改覆盖层选项': 'Edit Overlay Options',
  '修改连接器标签': 'Edit Connector Label',
  '修改切片组内容导出': 'Edit Slice Group Export',
  '修改切片背景色': 'Edit Slice Background Color',
  '编辑文字': 'Edit Text',
  '批量编辑文字': 'Batch Edit Text',
  '编辑共享样式': 'Edit Shared Style',
  '编辑变体属性': 'Edit Variant Property',
  '编辑本地评论': 'Edit Comment',
  '编辑规格文档': 'Edit Specification',
  '编辑资源关键词': 'Edit Asset Keywords',
  '编辑颜色变量': 'Edit Color Variable',
  '重命名图层': 'Rename Layer',
  '重命名文档': 'Rename Document',
  '更改文档类型': 'Change Document Type',
  '添加为组件库': 'Add as Library',
  '启用文档组件库': 'Enable Document Library',
  '停用文档组件库': 'Disable Document Library',
  '重命名页面': 'Rename Page',
  '重命名组件': 'Rename Component',
  '重命名共享样式': 'Rename Shared Style',
  '重命名原型流程': 'Rename Prototype Flow',
  '重命名变体属性': 'Rename Variant Property',
  '重命名资源': 'Rename Asset',
  '重命名连接器': 'Rename Connector',
  '重命名颜色变量': 'Rename Color Variable',
  '批量重命名': 'Batch Rename',
  '留空保留原名（例如 %* %nn）': 'Leave empty to keep current name (e.g. %* %nn)',
  '留空保留原名（例如 $& $nn）': 'Leave empty to keep current name (e.g. $& $nn)',
  '应用于模板中的 $n / $N。': 'Applied to $n / $N in the template.',
  '重命名模板、前缀、后缀与替换栏支持 Sketch 占位符（%* 当前名称、%*u% 大写、%*l% 小写、%n 升序、%N 降序、%A/%Z 字母序列、%w/%h 尺寸、%p 父级）。查找和替换可区分大小写或使用正则表达式（$1 引用捕获组）。': 'Rename, prefix, suffix and replace fields support Sketch tokens (%* current name, %*u% uppercase, %*l% lowercase, %n ascending, %N descending, %A/%Z alphabetical, %w/%h size, %p parent). Find and replace can match case exactly or use a regular expression with $1 capture groups.',
  '重命名模板、前缀、后缀与替换栏支持 Figma 占位符（$& 当前名称、$n 升序、$N 降序、$W 宽度、$H 高度）。查找和替换可区分大小写或使用正则表达式（$1 引用捕获组）。': 'Rename, prefix, suffix and replace fields support Figma tokens ($& current name, $n ascending, $N descending, $W width, $H height). Find and replace can match case exactly or use a regular expression with $1 capture groups.',
  '切换锁定': 'Toggle Lock',
  '切换可见性': 'Toggle Visibility',
  '隐藏图层': 'Hide Layer',
  '展平': 'Flatten',
  '拼合选中图像': 'Flatten Selection to Bitmap',
  '轮廓化描边': 'Outline Stroke',
  '转换为轮廓': 'Convert to Outlines',
  '矢量几何运算': 'Vector Operation',
  '切换布尔运算': 'Change Boolean Operation',
  '倒序排列图层': 'Reverse Layer Order',
  '剪除路径段': 'Scissors Cut Path',
  '分割路径段': 'Split Path Segment',
  '连接路径': 'Join Paths',
  '连接所选路径': 'Join Selection',
  '平滑连接': 'Smooth Join',
  '拆分矢量': 'Split Vector',
  '简化矢量': 'Simplify Vector',
  '偏移矢量': 'Offset Vector',
  '裁切路径': 'Cut Path',
  '闭合路径': 'Close Path',
  '打开路径': 'Open Path',
  '反转路径方向': 'Reverse Path Direction',
  '路径偏移距离': 'Offset Path',
  '粘贴属性': 'Paste Properties',
  '粘贴样式': 'Paste Style',
  '粘贴样式而不保留角': 'Paste Style without Corners',
  '粘贴样式及圆角': 'Paste Style and Corners',
  '粘贴图层': 'Paste Layers',
  '放置粘贴图层': 'Paste Layers',
  '覆盖粘贴': 'Paste Over Selection',
  '粘贴组件实例': 'Paste Instance',
  '完成图层放置': 'Place Layer',
  '插入组件实例': 'Insert Instance',
  '插入规格文档': 'Insert Specification',
  '替换组件实例': 'Swap Instance',
  '分离实例': 'Detach Instance',
  '将更改推送到主组件': 'Push Changes to Main Component',
  '推送覆盖至主组件': 'Push Changes to Main Component',
  '重置实例覆盖': 'Reset Instance Overrides',
  '重置全部更改': 'Reset All Changes',
  '声明内容插槽': 'Declare Content Slot',
  '转换为插槽': 'Convert to Slot',
  '将插槽转换为画框': 'Convert Slot to Frame',
  '包裹到新插槽': 'Wrap in New Slot',
  '重置插槽': 'Reset Slot',
  '恢复主组件': 'Restore Main Component',
  '移除全部自动布局': 'Remove All Auto Layout',
  '删除内容': 'Delete Contents',
  '设置插槽内容': 'Set Slot Content',
  '移除内容插槽': 'Remove Content Slot',
  '定义组件属性': 'Define Component Property',
  '添加变体属性': 'Add Variant Property',
  '添加组件变体': 'Add Component Variant',
  '添加组件集属性': 'Add Component Set Property',
  '切换组件变体': 'Switch Variant',
  '显示嵌套组件': 'Show Nested Components',
  '隐藏嵌套组件': 'Hide Nested Components',
  '编组': 'Group',
  '解除编组': 'Ungroup',
  '用作蒙版': 'Use as Mask',
  '移除蒙版': 'Remove Mask',
  '裁切画框': 'Crop Frame',
  '裁剪内容': 'Clip Content',
  '裁剪超出内容': 'Clip Content',
  '裁剪图片': 'Crop Image',
  '修剪透明区域': 'Trim Transparency',
  '替换图像': 'Replace Image',
  '将图像替换为填充样式': 'Replace Image with Fill',
  '置入图片': 'Place Image',
  '置入图片到图层': 'Place Image in Layer',
  '置入视频': 'Place Video',
  '置入文字样式': 'Insert Text Style',
  '置入画框模板': 'Insert Frame Template',
  '导入图层': 'Import Layers',
  '导入图片': 'Import Image',
  '追加导入文件': 'Append Imported File',
  '绘制形状': 'Draw Shape',
  '绘制铅笔路径': 'Draw Pencil Path',
  '橡皮擦除': 'Erase',
  '添加模糊': 'Add Blur',
  '移除模糊': 'Remove Blur',
  '添加淡化': 'Add Fade',
  '调整淡化': 'Adjust Fade',
  '添加淡化色标': 'Add Fade Stop',
  '添加渐隐': 'Add Fade',
  '移除渐隐': 'Remove Fade',
  '修改渐隐': 'Edit Fade',
  '调整渐隐': 'Adjust Fade',
  '添加渐隐色标': 'Add Fade Stop',
  '添加玻璃效果': 'Add Glass Effect',
  '移除全部效果': 'Remove All Effects',
  '移除矢量笔刷': 'Remove Vector Brush',
  '应用共享样式': 'Apply Shared Style',
  '更新共享样式': 'Update Shared Style',
  '保存共享样式': 'Save Shared Style',
  '解除共享样式': 'Detach Shared Style',
  '解除图层样式': 'Detach Layer Style',
  '保存字符样式': 'Save Text Style',
  '更新字符样式': 'Update Text Style',
  '解除字符样式': 'Detach Text Style',
  '还原字符样式': 'Reset Text Style',
  '新建本地颜色样式': 'Create Local Color Style',
  '更新颜色变量值': 'Update Color Variable',
  '绑定变量': 'Bind Variable',
  '绑定样式变量': 'Bind Style Variable',
  '绑定颜色变量': 'Bind Color Variable',
  '解除变量绑定': 'Unbind Variable',
  '解绑颜色变量': 'Unbind Color Variable',
  '解绑并修改颜色': 'Unbind and Edit Color',
  '设置图层局部模式': 'Set Layer Variable Mode',
  '设置页面变量模式': 'Set Page Variable Mode',
  '查找并替换颜色': 'Find and Replace Color',
  '画布取色': 'Pick Color from Canvas',
  '调整渐变': 'Edit Gradient',
  '复制页面': 'Duplicate Page',
  '调整页面顺序': 'Reorder Pages',
  '调整图层顺序': 'Reorder Layers',
  '整理图层': 'Tidy Layers',
  '页面背景': 'Page Background',
  '设为文档缩略图': 'Set as Thumbnail',
  '取消文档缩略图': 'Remove Thumbnail',
  '最大圆角': 'Max Corner Radius',
  '调整圆角': 'Adjust Corner Radius',
  '调整描边宽度': 'Adjust Stroke Width',
  '调整智能选区间距': 'Adjust Smart Selection Spacing',
  '应用画板尺寸预设': 'Apply Frame Size Preset',
  '连接原型画框': 'Connect Prototype',
  '链接到上一个画框': 'Link to Previous Frame',
  '添加交互': 'Add Interaction',
  '添加原型交互': 'Add Prototype Interaction',
  '添加流程起点': 'Add Flow Starting Point',
  '移除原型流程': 'Remove Prototype Flow',
  '将画框设为起点': 'Use Frame as Start Point',
  '设置原型起点': 'Set Prototype Start Point',
  '转换为热区': 'Convert to Hotspot Layer',
  '移除链接': 'Remove Links',
  '移除所有交互': 'Remove All Interactions',
  '设置原型溢出滚动': 'Set Prototype Overflow',
  '设置原型滚动方向': 'Set Prototype Scroll Direction',
  '设置滚动视口': 'Set Scroll Viewport',
  '设置演示设备外框': 'Set Preview Device Frame',
  '附加路径文本': 'Attach Text to Path',
  '解除路径文本': 'Detach Text from Path',
  '设置代码语言': 'Set Code Language',
  '复制关键帧': 'Duplicate Keyframe',
  '记录动画关键帧': 'Record Animation Keyframe',
  '记录属性关键帧': 'Record Property Keyframe',
  '添加标注': 'Add Annotation',
  '回复标注': 'Reply to Annotation',
  '更新标注分类': 'Update Annotation Category',
  '更新锚定属性': 'Update Pinning Property',
  '安装组件库': 'Install Library',
  '卸载组件库': 'Uninstall Library',
  '更新组件库': 'Update Library',
  '定位组件库': 'Locate Library',
  '与组件库取消关联': 'Unlink from Library',
  '匹配文档原字体': 'Match Document Font',
  '应用所选文字字体': 'Apply Font to Selection',
  '批量导入字体资源': 'Import Font Assets',
  '批量替换文字字体': 'Replace Fonts',
  '替换缺失字体': 'Replace Missing Font',
  '清理未使用的嵌入字体': 'Clean Unused Embedded Fonts',
  '移除嵌入字体': 'Remove Embedded Font',
  '原生插件更新文档': 'Plugin Document Update',
  '标准渲染质量': 'Standard Render Quality',
  '精细渲染质量': 'Fine Render Quality',
  'Figma 软件光栅渲染': 'Figma Software Raster Render',
  '导入多页 TIFF': 'Import Multi-Page TIFF',
}

const HISTORY_LABEL_SKETCH_EN: Record<string, string> = {
  '设置自动布局': 'Add Stack Layout',
  '设置层叠布局': 'Set Stack Layout',
  '创建自动布局': 'Add Stack Layout',
  '创建层叠布局': 'Create Stack',
  '修改自动布局': 'Edit Stack Layout',
  '移除自动布局': 'Remove Stack Layout',
  '移除层叠布局': 'Remove Stack Layout',
  '调整自动布局间距': 'Adjust Stack Spacing',
}

const CREATED_NODE_KIND_EN: Record<string, string> = {
  '矩形': 'Rectangle',
  '椭圆': 'Ellipse',
  '画框': 'Frame',
  '画板': 'Artboard',
  '文字': 'Text',
  '线条': 'Line',
  '直线': 'Line',
  '多边形': 'Polygon',
  '星形': 'Star',
  '切片': 'Slice',
  '分区': 'Section',
  '编组': 'Group',
  '图形': 'Graphic',
  '热区': 'Hotspot',
  '热点': 'Hotspot',
  '矢量': 'Vector',
  '便签': 'Sticky',
  '连接器': 'Connector',
  '表格': 'Table',
  '代码块': 'Code Block',
  '自由绘制': 'Freehand',
}

const DYNAMIC_HISTORY_PATTERNS: ReadonlyArray<{ pattern: RegExp; format: (groups: string[], uiMode?: UiMode) => string | undefined }> = [
  {
    pattern: /^创建(矩形|椭圆|画框|画板|文字|线条|直线|多边形|星形|切片|分区|编组|图形|热区|热点|矢量|便签|连接器|表格|代码块|自由绘制)(?:\s+(\d+))?$/,
    format: ([kind, num]) => {
      const en = CREATED_NODE_KIND_EN[kind]
      return en ? `Create ${en}${num ? ` ${num}` : ''}` : undefined
    },
  },
  {
    pattern: /^调整 (.+)$/,
    format: ([inner], uiMode) => {
      const translated = translateHistoryFragment(inner, uiMode)
      return translated ? `Adjust ${translated}` : undefined
    },
  },
  {
    pattern: /^批量修改 (.+)$/,
    format: ([inner], uiMode) => {
      const translated = translateHistoryFragment(inner, uiMode)
      return translated ? `Batch Edit ${translated}` : undefined
    },
  },
  {
    pattern: /^(.+)（相关实例已分离）$/,
    format: ([inner], uiMode) => {
      const translated = localizeEditHistoryLabel(inner, 'en', uiMode)
      return translated ? `${translated} (Related Instances Detached)` : undefined
    },
  },
  {
    pattern: /^撤销本轮 AI 修改（(\d+) 项）$/,
    format: ([count]) => `Revert AI Changes (${count} ${count === '1' ? 'item' : 'items'})`,
  },
  { pattern: /^撤销图层修改：(.+)$/, format: ([name]) => `Revert Layer Changes: ${name}` },
  { pattern: /^撤销新增图层：(.+)$/, format: ([name]) => `Revert Added Layer: ${name}` },
  { pattern: /^恢复被删图层：(.+)$/, format: ([name]) => `Restore Deleted Layer: ${name}` },
  { pattern: /^扩图（(.+)）$/, format: ([aspect]) => `Expand Image (${aspect})` },
]

const HISTORY_FRAGMENT_EN: Record<string, string> = {
  '旋转 °': 'Rotation °',
  '旋转': 'Rotation',
  '不透明度 %': 'Opacity %',
  '不透明度': 'Opacity',
  '圆角': 'Corner Radius',
  '间距': 'Gap',
  '内边距': 'Padding',
  '填充': 'Fill',
  '描边': 'Stroke',
  '效果': 'Effects',
  '阴影': 'Shadow',
  '内阴影': 'Inner Shadow',
  '模糊': 'Blur',
  '字号': 'Font Size',
  '行高': 'Line Height',
  '字距': 'Letter Spacing',
  '段距': 'Paragraph Spacing',
  '粗细': 'Weight',
  '描边粗细': 'Stroke Weight',
  '距画框右边': 'Distance to Right',
  '距画框下边': 'Distance to Bottom',
  '缩放': 'Scale',
  '宽度': 'Width',
  '高度': 'Height',
  '位置': 'Position',
  '颜色': 'Color',
  '色相 °': 'Hue °',
  '饱和度': 'Saturation',
  '亮度': 'Brightness',
  '对比度': 'Contrast',
  '点半径': 'Corner Radius',
  '平滑度': 'Corner Smoothing',
  '顶点数': 'Points',
  '内半径': 'Inner Radius',
}

function translateHistoryFragment(fragment: string, uiMode?: UiMode): string | undefined {
  const sketchExact = uiMode === 'sketch' ? HISTORY_LABEL_SKETCH_EN[fragment] : undefined
  if (sketchExact) return sketchExact
  const exact = HISTORY_LABEL_EN[fragment] ?? HISTORY_FRAGMENT_EN[fragment]
  if (exact) return exact
  const translated = translateProfessional(fragment, 'en', uiMode)
  if (translated !== fragment && !/[\u3400-\u9fff]/.test(translated)) return translated
  return /[\u3400-\u9fff]/.test(fragment) ? undefined : fragment
}

export function localizeEditHistoryLabel(label: string | undefined, locale: InterfaceLocale, uiMode?: UiMode): string | undefined {
  if (!label) return label
  if (locale !== 'en') return label
  const effectiveMode = uiMode ?? interfacePreference.getSnapshot().uiMode
  if (effectiveMode === 'sketch') {
    const sketchExact = HISTORY_LABEL_SKETCH_EN[label]
    if (sketchExact) return sketchExact
  }
  const exact = HISTORY_LABEL_EN[label]
  if (exact) return exact
  for (const { pattern, format } of DYNAMIC_HISTORY_PATTERNS) {
    const match = pattern.exec(label)
    if (match) {
      const formatted = format(match.slice(1), effectiveMode)
      if (formatted && !/[\u3400-\u9fff]/.test(formatted)) return formatted
    }
  }
  const translated = translateProfessional(label, locale, effectiveMode)
  if (translated !== label && !/[\u3400-\u9fff]/.test(translated)) return translated
  return /[\u3400-\u9fff]/.test(label) ? undefined : label
}
