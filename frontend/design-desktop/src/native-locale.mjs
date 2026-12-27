/** Presentation only. Never translate authored names, paths, command IDs or diagnostic codes. */
import { randomUUID } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { renameWithRetry } from './atomic-replace.mjs'

function normalizeFallbackLocale(fallback) {
  return fallback === 'en' || fallback === 'zh-CN' ? fallback : 'zh-CN'
}

export function resolveSystemLocale(rawLocale, fallback = 'zh-CN') {
  const safeFallback = normalizeFallbackLocale(fallback)
  if (typeof rawLocale !== 'string') return safeFallback
  const trimmed = rawLocale.trim()
  if (!trimmed) return safeFallback
  return /^zh(?:$|[-_])/i.test(trimmed) ? 'zh-CN' : 'en'
}

export function detectSystemLocale(electronApp, fallback = 'zh-CN') {
  const safeFallback = normalizeFallbackLocale(fallback)
  const candidates = []
  try {
    const primary = electronApp?.getLocale?.()
    if (typeof primary === 'string' && primary.trim()) candidates.push(primary.trim())
  } catch {}
  try {
    const preferred = electronApp?.getPreferredSystemLanguages?.()
    if (Array.isArray(preferred)) {
      for (const entry of preferred) {
        if (typeof entry === 'string' && entry.trim()) candidates.push(entry.trim())
      }
    }
  } catch {}
  if (!candidates.length) return safeFallback
  for (const candidate of candidates) {
    if (/^zh(?:$|[-_])/i.test(candidate)) return 'zh-CN'
    if (/^en(?:$|[-_])/i.test(candidate)) return 'en'
  }
  return resolveSystemLocale(candidates[0], safeFallback)
}

export async function readInterfaceLocale(filename) {
  let file
  try {
    file = await open(filename, 'r')
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 256) return null
    const buffer = Buffer.alloc(257)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 256) return null
    const value = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
    if (value?.version !== 1 || (value.locale !== 'en' && value.locale !== 'zh-CN')) return null
    return value.locale
  } catch {
    return null
  } finally {
    await file?.close()
  }
}

export async function writeInterfaceLocale(filename, locale) {
  if (locale !== 'en' && locale !== 'zh-CN') throw new TypeError('Unsupported interface locale')
  const temporary = `${filename}.${randomUUID()}.tmp`
  let file, created = false
  try {
    file = await open(temporary, 'wx', 0o600)
    created = true
    await file.writeFile(JSON.stringify({ version: 1, locale }))
    await file.sync()
    await file.close()
    file = undefined
    await renameWithRetry(temporary, filename)
  } finally {
    await file?.close()
    if (created) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

const menuLabels = {
  'Edits are saved automatically': '编辑会自动保存', 'Export design copy (.fd)…': '导出设计副本 (.fd)…', 'Export…': '导出图像 / 资产…', 'Export Frames to PDF…': '将画框导出为 PDF…', 'Export PNG @2x': '导出 PNG @2x', 'Page Setup…': '打印设置…', 'Print…': '打印…', 'Save': '保存', 'Duplicate document': '复制文档', 'Revert to Saved': '恢复到上次保存', 'Place Image…': '置入图片…', 'Export Figma (.fig)': '导出 Figma（原生 .fig）', 'Export Sketch (.sketch)': '导出 Sketch（兼容格式）', 'Export Comments to CSV…': '导出评论为 CSV…', 'Image…': '图片…',
  'File': '文件', 'New': '新建', 'New from Template…': '从模板新建…', 'New Page': '新建页面', 'Open…': '打开…',
  'Reopen Closed Tab': '重新打开已关闭的标签页',
  'Appearance': '外观', 'System Default': '系统默认', 'Light': '浅色', 'Dark': '深色',
  'Interface Scale': '界面缩放', 'Make Bigger': '放大界面', 'Make Smaller': '缩小界面', 'interface-scale-reset': '重置界面缩放',
  'Move Tab to New Window': '将标签页移至新窗口', 'Merge All Windows': '合并所有窗口',
  'Open Pending Finder File': '打开等待中的访达文件',
  'Open Pending Explorer File': '打开等待中的文件资源管理器文件',
  'Open Pending File Manager File': '打开等待中的文件管理器文件',
  'Open Pending External File': '打开等待中的外部文件',
  'Open Recent': '最近打开', 'No Recent Documents': '无最近打开的文档', 'Clear Recent Documents': '清除最近记录',
  'Select All Including Locked and Hidden': '选择包括锁定和隐藏的全部项目',
  'Select All Frames and Graphics': '选择所有画框和图形', 'Select Next': '选择下一项', 'Select Previous': '选择上一项',
  'Select Matching Layers': '选择匹配的图层', 'Select Containing Component': '选择包含的组件', 'Deselect': '取消选择',
  'Data': '数据', 'Clip Content': '裁剪内容', 'Rasterize & Convert': '栅格化与转换',
  'Collapse All Groups': '折叠所有编组', 'Layer Selection': '显示图层选框', 'Layer Highlight': '显示图层高亮',
  'All Guides': '显示所有参考线', 'Lock Guides': '锁定参考线', 'Reset Ruler Origin': '重设标尺原点', 'Canvas': '画布', 'Canvas Display': '画布显示', 'Assets': '资源',
  'Show Rulers': '显示标尺', 'Show Grid': '显示网格', 'Grid Settings…': '网格设置…',
  'Show Layout': '显示布局', 'Layout Settings…': '布局设置…', 'Hide All Grids and Layouts': '隐藏所有网格和布局',
  'Show Minimap': '显示迷你地图',
  'Sidebar': '侧栏', 'Show/Hide Sidebar': '显示/隐藏侧栏', 'Show/Hide Inspector': '显示/隐藏检查器',
  'Find Layer': '查找图层', 'Focus Layer List': '聚焦图层列表', 'Reveal Selection in Layer List': '在图层列表中显示选中项',
  'Comments': '评论', 'Show Comments': '显示评论', 'Show Annotations': '显示标注', 'Include Resolved': '包括已解决项目',
  'Close Document': '关闭文档', 'Close Tab': '关闭标签页', 'Open Workspace Document…': '打开工作区文档…', 'Document Settings…': '文档设置…',
  'Add as Library…': '添加为组件库…', 'Enable Library…': '启用组件库…',
  'Find and Replace Color…': '查找并替换颜色…',
  'Replace Library…': '替换组件库…',
  'Replace Library for Selected Items…': '替换所选项目的组件库…',
  'Copy CSS Attributes': '拷贝 CSS 代码',
  'Copy as CSS': '复制为 CSS',
  'Close Window': '关闭窗口',
  'Clear Recent': '清除最近记录', 'Save As…': '另存为…', 'Recover unsaved design…': '恢复未保存的设计…', 'Command Bar': '命令栏',
  'Show or Hide Agents': '显示或隐藏代理', 'Start or Resume Session': '开始或恢复会话',
  'Browse Assets': '浏览资源', 'Components': '组件', 'Text Styles': '文本样式', 'Layer Styles': '图层样式', 'Colors': '颜色', 'Frame Templates': '画框模板', 'Graphic Templates': '图形模板',
  'Show as Grid': '显示为网格', 'Show as List': '显示为列表', 'Show Prototyping': '显示原型',
  'Frame Template…': '画框模板…', 'Graphic Template…': '图形模板…',
  'Show in Assets View': '在资源视图中显示', 'Reset Overrides': '重设覆盖', 'Unlink from Library': '与组件库取消关联', 'View External Components…': '查看外部组件…',
  'Style': '样式', 'Add Glass': '添加玻璃效果', 'Add Fade': '添加渐隐', 'Add Layer Blur': '添加图层模糊', 'Add Background Blur': '添加背景模糊', 'Add Motion & Zoom Blur': '添加运动与变焦模糊',
  'Add Tint': '添加色调', 'Add Fill': '添加填充', 'Add Border': '添加边框', 'Add Shadow': '添加阴影', 'Add Inner Shadow': '添加内阴影',
  'Toggle Fills': '切换填充', 'Toggle Borders': '切换边框', 'Swap Fills and Borders': '交换填充和边框', 'Pick Color': '拾取颜色', 'Remove Unused Styles': '移除未使用的样式',
  'Edit Parent Component': '编辑父组件', 'Round to Pixel': '舍入到像素', 'Pin': '固定', 'Auto Pin': '自动固定', 'Auto Pin Contents': '自动固定内容',
  'Offset…': '偏移…', 'Convert Groups to Frames…': '将编组转换为画框…',
  'Fill Rule': '填充规则', 'Even-Odd': '奇偶', 'Non-Zero': '非零',
  'Edit': '编辑', 'Settings… / 设置': '设置…', 'Undo': '撤销', 'Redo': '重做', 'Cut': '剪切', 'Copy': '复制',
  'Copy as PNG': '复制为 PNG', 'Copy as HTML': '复制为 HTML', 'Copy Tailwind CSS': '复制 Tailwind CSS',
  'Copy SwiftUI Code': '复制 SwiftUI 代码', 'Copy Compose Code': '复制 Compose 代码',
  'Copy Properties': '复制属性', 'Paste Properties': '粘贴属性', 'Copy Style': '拷贝样式', 'Paste Style': '粘贴样式', 'Copy as SVG': '复制为 SVG',
  'Paste': '粘贴', 'Paste to Replace': '粘贴并替换', 'Paste Over Selection': '粘贴到所选图层上方', 'Paste in Place': '原位粘贴',
  'Duplicate': '创建副本', 'Select Matching': '选择相似图层', 'Select Inverse': '反向选择', 'Select All': '全选',
  'Select All with': '选择全部相同', 'Same Properties': '相同属性', 'Same Fill': '相同填充', 'Same Stroke': '相同描边',
  'Same Effect': '相同效果', 'Same Text Properties': '相同文本属性', 'Same Font': '相同字体', 'Same Instance': '相同实例',
  'Select': '选择', 'Select Children': '选择子级', 'Select Parent': '选择父级',
  'Object': '对象', 'Group': '编组', 'Ungroup': '取消编组', 'Group as Frame': '编组画框', 'Plugins': '插件', 'Widgets': '小组件', 'Import widget from manifest…': '从清单导入小组件…', 'Manage widgets…': '管理小组件…', 'Select all widgets': '选择所有小组件', 'Development': '开发', 'Import plugin from manifest…': '从清单导入插件…', 'Hot reload plugin': '热重载插件', 'Show/Hide console': '显示/隐藏控制台', 'Open plugin host…': '打开插件宿主…', 'Manage Plugins…': '管理插件…', 'Run Script…': '运行脚本…', 'Run Last Plugin': '运行上一个插件', 'Show Plugins Folder': '显示插件文件夹', 'Start MCP Server': '启动 MCP 服务器', 'Copy Layer ID': '拷贝图层 ID', 'Developer': '开发者',
  'Duplicate Behind': '在后面复制', 'Transform': '变换', 'Rotate': '旋转', 'Scale…': '缩放…', 'Combine': '结合', 'Convert to Outlines': '轮廓化',
  'Prototype': '原型', 'Preview Prototype…': '预览原型…', 'Use Frame as Start Point': '将画框设为起点',
  'Convert to Hotspot Layer': '转换为热区', 'Remove All Interactions': '移除所有交互',
  'Hide Layer': '隐藏图层', 'Lock Layer': '锁定图层',
  'Ignore Underlying Mask': '忽略底层蒙版', 'Mask Mode': '蒙版模式', 'Outline Mask': '轮廓蒙版', 'Alpha Mask': '透明度蒙版',
  'Refresh Data': '刷新数据', 'Data Source…': '数据源…', 'Disconnect from Data Source': '断开数据源',
  'Insert': '插入', 'Layer': '图层', 'Arrange': '排列', 'Text': '文本', 'Vector': '矢量', 'Path': '路径', 'Help': '帮助',
  'Component': '组件', 'Detach': '分离', 'Detach All Contents': '分离全部内容',
  'Edit in Library': '在组件库中编辑',
  'Frame Selection': '编组为画框', 'Create Component': '创建组件', 'Detach Instance': '分离实例', 'Use as Mask': '用作蒙版',
  'Show/Hide Selection': '显示/隐藏所选图层', 'Lock/Unlock Selection': '锁定/解锁所选图层',
  'Boolean Groups': '布尔组合', 'Union Selection': '联集所选图层', 'Subtract Selection': '减去顶层所选图层',
  'Intersect Selection': '交集所选图层', 'Exclude Selection': '差集所选图层',
  'Bold': '加粗', 'Italic': '斜体', 'Underline': '下划线', 'Strikethrough': '删除线',
  'Change Typeface…': '更改字体…', 'Bigger': '增大字号', 'Smaller': '减小字号', 'Text on Path': '路径文本',
  'Kern': '字距', 'Use Default': '使用默认', 'Use None': '不使用', 'Use All': '使用全部', 'Tighten': '收紧字距', 'Loosen': '放宽字距',
  'Ligature': '连字', 'Transformation': '大小写转换', 'Uppercase': '全部大写', 'Lowercase': '全部小写',
  'List Type': '列表类型', 'Numbered': '编号列表', 'Bullet': '符号列表', 'List Options…': '列表选项…',
  'Align': '对齐', 'Align Center': '居中对齐', 'Justify': '两端对齐', 'Align Middle': '垂直居中',
  'OpenType Features': 'OpenType 字体特性', 'Standard Ligatures': '常用连字', 'Discretionary Ligatures': '罕见连字',
  'Tabular Numbers': '等宽数字', 'Reverse Writing Direction': '反转书写方向',
  'Text Align Left': '文本左对齐', 'Text Align Center': '文本居中对齐', 'Text Align Right': '文本右对齐',
  'Align Horizontal Centers': '水平居中对齐', 'Align Vertical Centers': '垂直居中对齐',
  'Distribute Horizontal Spacing': '水平等距分布', 'Distribute Vertical Spacing': '垂直等距分布', 'Tidy Up': '整理对齐',
  'Join Selection': '连接所选路径',
  'Pixel Grid': '像素网格', 'Layout Grids': '布局网格', 'Rulers': '标尺', 'Outlines': '轮廓模式', 'Mask Outlines': '蒙版轮廓', 'Accessibility Settings…': '无障碍设置…', 'Show/Hide UI': '显示/隐藏界面',
  'Zoom to Fit': '缩放以适应画布',
  'Artboard': '画板', 'Graphic': '图形', 'Rectangle': '矩形', 'Rounded Rectangle': '圆角矩形', 'Ellipse': '椭圆', 'Triangle': '三角形', 'Polygon': '多边形', 'Star': '星形', 'Line': '直线', 'Arrow': '箭头', 'Pen': '钢笔', 'Pencil': '铅笔',
  'Hotspot': '热区', 'Slice': '切片', 'Create Symbol': '创建组件', 'Detach Symbol': '分离组件',
  'Delete': '删除', 'Flip Horizontal': '水平翻转', 'Flip Vertical': '垂直翻转',
  'Mask': '用作蒙版', 'Flatten': '合并', 'Flatten Selection to Bitmap': '拼合选中图像', 'Resize to Original Size': '原始尺寸', 'Edit Bitmap': '编辑位图', 'Select Containing Symbol': '选择包含的组件',
  'Enter Component Source': '进入组件源', 'Rename': '重命名',
  'Bring to Front': '移到最前面', 'Bring Forward': '前置一层', 'Send Backward': '后置一层', 'Send to Back': '移到最后面',
  'Move Forward': '前移一层', 'Move to Front': '移到最前', 'Move Backward': '后移一层', 'Move to Back': '移到最后',
  'Add Stack Layout': '添加层叠布局', 'Remove Stack Layout': '移除层叠布局', 'Make Grid…': '制作网格…',
  'Close Path': '闭合路径', 'Open Path': '打开路径', 'Join': '连接路径', 'Scissors': '剪刀', 'Reverse Order': '倒序', 'Rotate Copies…': '旋转副本…', 'Outline Stroke': '轮廓化描边', 'Convert to Vector': '转换为矢量',
  'Smooth Join Selection': '平滑连接', 'Delete and Heal Selection': '删除并修复', 'Split Vector': '拆分矢量', 'Simplify Vector': '简化矢量', 'Offset Vector': '偏移矢量',
  'Combine Shapes': '结合形状', 'Add': '添加', 'Union': '联集', 'Subtract': '减去顶层', 'Intersect': '交集', 'Exclude': '差集',
  'Marquee': '选框工具', 'Replace Component…': '替换组件…', 'Replace Graphic Template…': '替换图形模板…',
  'Baseline': '基线', 'Superscript': '上标', 'Subscript': '下标', 'Raise': '提高', 'Lower': '降低',
  'Insert Text': '插入文本', 'Run Command…': '运行命令…', 'Keyboard Shortcuts': '键盘快捷键',
  'About Futureox Design': '关于 Futureox Design', 'Services': '服务',
  'Hide Futureox Design': '隐藏 Futureox Design', 'Hide Others': '隐藏其他', 'Show All': '全部显示',
  'Quit Futureox Design': '退出 Futureox Design', 'Quit': '退出', 'Minimize': '最小化', 'Zoom': '缩放', 'Bring All to Front': '前置全部窗口',
  'Align Left': '左对齐', 'Align Horizontal Center': '水平居中', 'Align Right': '右对齐',
  'Align Top': '顶部对齐', 'Align Vertical Center': '垂直居中', 'Align Bottom': '底部对齐',
  'Distribute Horizontally': '水平分布', 'Distribute Vertically': '垂直分布',
  'Direction': '方向', 'Horizontal': '水平', 'Vertical': '垂直', 'Align Main-Axis': '主轴对齐', 'Align Cross-Axis': '交叉轴对齐',
  'Start': '开始', 'Center': '居中对齐', 'End': '末尾', 'Space Between': '两端对齐', 'Space Evenly': '均匀对齐', 'Space Around': '分散对齐', 'Ignore Stack': '忽略层叠',
  'Smart Layout (Legacy)': '智能布局（旧版）', 'No Layout': '无布局', 'Top to Bottom': '从上往下', 'Middle': '居中',
  'Bottom to Top': '从下往上', 'Left to Right': '从左往右', 'Right to Left': '从右往左', 'Pause Smart Layout': '暂停智能布局',
  'Container': '容器', 'Frame': '画框', 'Set as Template': '设置为模板',
  'Send To': '发送至', 'Page or Section…': '页面或分区…', 'New Page…': '新建页面…', 'Send to “Components” Page': '发送至“组件”页面',
  'Move Up': '上移', 'Move to Frame': '移到画框', 'Move to Top': '移至顶部',
  'Section': '分区', 'Group as Section': '编组为分区', 'Size to Fit': '调整尺寸以适应',
  'Interaction': '交互',
  'Auto Link to Right Frame': '自动链接到右侧的画框',
  'Auto Link to Left Frame': '自动链接到左侧的画框',
  'Create Interaction': '创建交互', 'Link to Previous Frame': '链接到上一个画框',
  'Stack': '层叠', 'Align in Frame': '与画框对齐', 'Distribute': '分布', 'Tidy': '整理',
  'Left': '左', 'Horizontally': '水平', 'Right': '右', 'Top': '顶部', 'Vertically': '垂直', 'Bottom': '底部',
  'Left in Frame': '与画框左对齐', 'Horizontally in Frame': '与画框水平', 'Right in Frame': '与画框右对齐',
  'Top in Frame': '与画框顶端对齐', 'Vertically in Frame': '垂直于画框', 'Bottom in Frame': '与画框底端对齐',
  'Group as Graphic': '编组图形', 'Hide/Show Layers': '隐藏/显示图层', 'Lock/Unlock Layers': '锁定/解锁图层',
  'View': '视图', 'Capture GUI test screenshot': '截取 GUI 测试截图', 'Additional labels': '属性标签',
  'Center Selection': '居中显示所选图层', 'Actual Size': '实际大小', 'Zoom In': '放大', 'Zoom Out': '缩小',
  'Fit Canvas': '适应画布', 'Zoom to Selection': '缩放至所选内容', 'Show Pixels on Zoom': '缩放时显示像素', 'Toggle Pixel Grid': '切换像素网格',
  'Previous Page': '上一页', 'Next Page': '下一页', 'Previous Frame': '上一画框', 'Next Frame': '下一画框',
  'Automation': '自动化', 'MCP connection and permissions…': 'MCP 连接与权限…', 'Enable local automation (read-only)…': '启用本机自动化（只读）…',
  'Enable local automation (read and edit)…': '启用本机自动化（读写）…', 'Disable local automation': '停用本机自动化',
  // Sketch 2026 Text, Edit > Rename, Selective Paste, Image, Shared Style, Corners, Sizing & Stack additions (#2203–#2207, #2241–#2244).
  'None': '无', 'Rename All…': '全部重命名…', 'Rename with Last Format': '按最后格式重命名',
  'Reduce File Size…': '减小文件大小…',
  'Copy CSS Code': '拷贝 CSS 代码', 'Copy SVG Code': '拷贝 SVG 代码',
  'Paste and Replace': '粘贴并替换', 'Paste as Rich Text': '粘贴为富文本',
  'Paste Style without Corners': '粘贴样式而不保留角',
  'Paste Fills': '粘贴填充', 'Paste and Replace Fills': '粘贴并替换填充', 'Paste Image as Fill': '将图像粘贴为填充',
  'Paste Borders': '粘贴边框', 'Paste and Replace Borders': '粘贴并替换边框',
  'Paste Shadows': '粘贴阴影', 'Paste and Replace Shadows': '粘贴并替换阴影',
  'Paste Inner Shadows': '粘贴内阴影', 'Paste and Replace Inner Shadows': '粘贴并替换内阴影',
  'Paste Effects': '粘贴效果', 'Paste Position': '粘贴位置', 'Paste Size': '粘贴尺寸', 'Paste Layout': '粘贴布局', 'Paste Interactions': '粘贴交互',
  'Duplicate Without Interactions': '复制但不含交互',
  'Size to Fill': '调整为填充', 'Width': '宽度', 'Height': '高度',
  'Fixed': '固定', 'Fit': '适应', 'Fill': '填充', 'Relative': '相对',
  'Move Fills to Tints': '将填充移到色调', 'Copy Fills to Tints': '将填充复制到色调', 'Set as Default Style': '设为默认样式',
  'Pin to Left': '固定到左侧', 'Pin to Right': '固定到右侧', 'Pin to Top': '固定到顶部', 'Pin to Bottom': '固定到底部',
  'Pin to All': '固定到全部', 'Pin to None': '不固定', 'Reset Pins to Default': '将固定恢复为默认值',
  'Shared Style': '共享样式', 'Create Style': '创建样式', 'Rename Style': '重命名样式', 'Detach from Style': '取消样式链接',
  'Update Style': '更新样式', 'Unlink and Update Style': '取消链接并更新样式',
  'Include Corners': '包含圆角', 'Include Color': '包括颜色', 'Include Alignment': '包括对齐',
  'Select Layers Using Style': '选择使用此样式的图层', 'Open in Assets View': '在资源视图中打开', 'Open in Library': '在组件库中打开', 'Text Style…': '文字样式…', 'Layer Style…': '图层样式…',
  'Corners': '圆角', 'Auto': '自动', 'Max': '最大', 'Rounded': '圆角', 'Smooth': '平滑',
  'Angled': '斜角', 'Inside Square': '内方角', 'Inside Arc': '内弧角', 'Reset to Default': '恢复为默认值',
  'Image': '图像', 'Replace…': '替换…', 'Remove Background from People': '从人物移除背景',
  'Remove Background from Object': '从对象移除背景', 'Trim Transparency': '裁剪透明区域',
  'Reduce Image Size…': '减小图像大小…', 'Replace Image with Fill': '将图像替换为填充',
  'Move to Parent': '移至父级', 'Move to Canvas': '移至画布',
  'Stretch': '拉伸', 'Wrap': '换行', 'Wrap Alignment': '换行对齐', 'Include Borders': '包含边框',
  // Figma native menu additions (#4644, #4647)
  'Show Version History': '显示版本历史记录', 'Save to Version History': '保存到版本历史记录', 'Create Version': '创建版本', 'Auto Save is off': '自动保存已关闭',
  'Copy as Text': '复制为文本', 'Set Default Properties': '设为默认属性',
  'Find…': '查找…', 'Find and Replace…': '查找并替换…',
  'Select None': '取消选择', 'Same Variant': '相同变体',
  'Wrap in New Section': '包裹到新分区', 'Convert to Section': '转换为分区', 'Convert to Frame': '转换为画框',
  'Add Auto Layout': '添加自动布局', 'Remove Auto Layout': '移除自动布局',
  'More Layout Options': '更多布局选项', 'Resize to Fit': '调整尺寸以适应',
  'Set Width to Hug': '宽度设为内容自适应', 'Set Width to Fill': '宽度设为填满容器',
  'Set Height to Hug': '高度设为内容自适应', 'Set Height to Fill': '高度设为填满容器',
  'Lock/Unlock Aspect Ratio': '锁定/解锁宽高比',
  'Hide Other Layers': '隐藏其他图层', 'Collapse Layers': '折叠图层',
  'Rotate 180°': '旋转 180°', 'Rotate 90° Left': '向左旋转 90°', 'Rotate 90° Right': '向右旋转 90°',
  'Remove Fill': '移除填充', 'Remove Stroke': '移除描边', 'Swap Fill and Stroke': '交换填充和描边',
  'Remove Interactions': '移除交互',
  'Pack Horizontal': '水平紧贴排列', 'Pack Vertical': '垂直紧贴排列',
  'Distribute Left': '按左边缘分布', 'Distribute Horizontal Centers': '按水平中心分布', 'Distribute Right': '按右边缘分布',
  'Distribute Top': '按顶边缘分布', 'Distribute Vertical Centers': '按垂直中心分布', 'Distribute Bottom': '按底边缘分布',
  'Create Component Set': '创建组件集', 'Multi-edit variants': '同步编辑变体', 'Check designs': '检查设计', 'Main Component': '主组件', 'Go to Main Component': '转到主组件', 'Push Changes to Main Component': '将更改推送到主组件', 'Restore Main Component': '恢复主组件', 'Reset All Changes': '重置所有更改', 'Rasterize Selection': '光栅化所选内容',
  'Slots': '插槽', 'Convert to Slot': '转换为插槽', 'Wrap in New Slot': '包裹到新插槽', 'Reset Slot': '重置插槽',
  'Suggest Auto Layout': '建议自动布局', 'Remove All Auto Layout': '移除全部自动布局', 'Delete Contents': '删除内容',
  'Kern: Use Default': '字距：使用默认', 'List Type: None': '列表类型：无',
  'Create Link': '创建链接', 'Bulleted List': '项目符号列表', 'Numbered List': '编号列表',
  'Text Align Justified': '文本两端对齐', 'Text Align Top': '文本顶部对齐', 'Text Align Middle': '文本垂直居中', 'Text Align Bottom': '文本底部对齐',
  'Case': '大小写', 'Original': '原始大小写',
  'Adjust': '微调排版', 'Increase Font Size': '增大字号', 'Decrease Font Size': '减小字号',
  'Increase Font Weight': '增加字重', 'Decrease Font Weight': '减小字重',
  'Increase Line Height': '增加行高', 'Decrease Line Height': '减小行高',
  'Increase Letter Spacing': '增加字距', 'Decrease Letter Spacing': '减小字距',
  'Text Direction': '文本方向',
  'Frame Outlines': '画框轮廓', 'Show Slices': '显示切片', 'Minimize UI': '最小化界面', 'Switch to Dev Mode': '切换开发模式',
  // Figma Preferences (#5821) & extended menu parity (#5820)
  'Preferences': '偏好设置',
  'Keep Tool Selected After Use': '使用后保持创建工具选中',
  'Right-Click and Drag to Pan': '右键拖拽平移画布',
  'Invert Zoom Direction': '反转缩放方向',
  'Keyboard Zooms into Selection': '键盘缩放聚焦到选区',
  'Rename Duplicated Layers': '复制图层时自动重命名',
  'Snap to Geometry': '吸附到几何顶点',
  'Snap to Objects': '吸附到对象',
  'Flip Objects While Resizing': '调整大小时允许翻转对象',
  'Highlight Layers on Hover': '悬停高亮图层',
  'Show Dimensions on Objects': '在对象上显示尺寸',
  'Hide Canvas UI During Changes': '更改期间隐藏画布界面',
  'Use Smart Quotes / Symbols': '使用智能引号与符号',
  'Use Number Keys for Opacity': '使用数字键调节不透明度',
  'Use Old Shortcuts for Outlines': '使用旧版轮廓视图快捷键',
  'Use ⌘⌥↑/↓ to Rotate Layers': '使用 ⌘⌥↑/↓ 旋转图层',
  'Show Outlines': '显示轮廓', 'Include Hidden Layers': '包含隐藏图层', 'Include Object Bounds': '包含对象边界',
  'Panels': '面板', 'Open Layers Panel': '打开图层面板', 'Open Assets Panel': '打开资源面板',
  'Open Design Panel': '打开设计面板', 'Open Prototype Panel': '打开原型面板', 'Toggle Variables': '切换变量面板',
  'Minimize Left Navigation Bar': '最小化左侧导航栏',
  'Find Previous Frame': '查找上一画框', 'Find Next Frame': '查找下一画框', 'Memory Usage': '内存占用',
  'Copy As': '复制为', 'CSS (all Layers)': 'CSS（全部图层）', 'Copy as Animated SVG': '复制为动态 SVG',
  'Find Next': '查找下一个', 'Find Previous': '查找上一个',
  'Increase Indentation': '增加缩进', 'Decrease Indentation': '减少缩进', 'Spell Check': '拼写检查',
  'Layering': '层级顺序', 'First on top': '首个置顶', 'Last on top': '末个置顶',
  'Set as Thumbnail': '设为文档缩略图', 'Fit Layers to Pixel Bounds': '将图层对齐到像素边缘',
  'Window': '窗口', 'Settings…': '设置…', 'Code Connect…': '代码连接…', 'Mask Image': '蒙版图像',
  'Animation': '动画', 'Slide': '滑动', 'Easing': '缓动', 'Scrolling': '滚动', 'Scroll Viewport': '滚动视口', 'Visibility': '可见性',
  'Names': '姓名', 'Roles': '职位', 'Cities': '城市', 'Local Avatars': '本地头像', 'Tile Patterns': '平铺图案', 'Team Member Cards (JSON)': '团队成员卡片 (JSON)',
}
/** Sketch 2026.4.2 Chinese terminology for shared native rows (#4742). */
const sketchMenuLabels = {
  'Copy': '拷贝', 'Copy Properties': '拷贝属性', 'Copy as PNG': '拷贝为 PNG', 'Duplicate': '复制',
  'Copy as HTML': '拷贝为 HTML', 'Copy Tailwind CSS': '拷贝 Tailwind CSS',
  'Copy SwiftUI Code': '拷贝 SwiftUI 代码', 'Copy Compose Code': '拷贝 Compose 代码',
}
const roles = {
  recentDocuments: ['最近打开', 'Open Recent'], close: ['关闭窗口', 'Close Window'],
  togglefullscreen: ['切换全屏', 'Toggle Full Screen'], windowMenu: ['窗口', 'Window'],
}
export function localizeNativeMenu(template, locale, uiMode = 'sketch') {
  if (locale !== 'zh-CN' && locale !== 'en') throw new TypeError('Unsupported interface locale')
  if (!Array.isArray(template)) return []
  return template.filter(item => item && typeof item === 'object').map(item => {
    const copy = { ...item }
    const preserveLabel = copy.preserveLabel === true
    delete copy.preserveLabel
    const inlineAccelerator = copy.inlineAccelerator
    delete copy.inlineAccelerator
    const shortcutGap = copy.shortcutGap === true
    delete copy.shortcutGap
    const labelKey = Object.hasOwn(menuLabels, item.id) ? item.id : item.label
    const sketchLabel = uiMode === 'sketch' && typeof labelKey === 'string' && Object.hasOwn(sketchMenuLabels, labelKey)
      ? sketchMenuLabels[labelKey] : undefined
    if (!preserveLabel && typeof item.label === 'string' && sketchLabel !== undefined && locale === 'zh-CN')
      copy.label = sketchLabel
    else if (!preserveLabel && typeof item.label === 'string' && Object.hasOwn(menuLabels, labelKey))
      copy.label = locale === 'zh-CN' ? menuLabels[labelKey] : item.label === 'Settings… / 设置' ? 'Settings…' : item.label
    else if (!item.label && Object.hasOwn(roles, item.role)) copy.label = roles[item.role][locale === 'zh-CN' ? 0 : 1]
    if (locale === 'zh-CN' && typeof inlineAccelerator === 'string' && inlineAccelerator && typeof copy.label === 'string') {
      // Chromium turns these punctuation key names into English words on Linux;
      // keep the literal accelerator in the Chinese label instead (#3324).
      copy.label = `${copy.label}  ${inlineAccelerator}`
      delete copy.accelerator
    } else if (locale === 'zh-CN' && shortcutGap && typeof copy.label === 'string') {
      // Separate the widest label from its right-aligned accelerator (#3333).
      copy.label = `${copy.label}\u00a0\u00a0`
    }
    if (Array.isArray(item.submenu)) copy.submenu = localizeNativeMenu(item.submenu, locale, uiMode)
    return copy
  })
}
const en = {
  designFileFilter: 'Futureox Design file', allDesignFilesFilter: 'Design files', importFilesFilter: 'Sketch / Figma / SVG / PDF', imageFilesFilter: 'Images', allFilesFilter: 'All Files', sketchFileFilter: 'Sketch native document', exportFileFilter: 'Design export',
  fontFilesFilter: 'Font files', insertImagesTitle: 'Insert Images', insertImagesAction: 'Place', importFontsTitle: 'Import Fonts', importFontsAction: 'Import',
  chooseFileTitle: 'Choose File', chooseFilesTitle: 'Choose Files', chooseFolderTitle: 'Choose Folder', chooseFileAction: 'Open', chooseFilesAction: 'Open', chooseFolderAction: 'Select Folder', dialogOk: 'OK', dialogClose: 'Close',
  openDesign: 'Open Futureox Design file', saveDesign: 'Save Futureox Design file',
  chooseProjectFolder: 'Choose a local Futureox Design project folder', inspectSketch: 'Inspect native Sketch document (editing unavailable)',
  replaceTitle: 'Replace existing Futureox Design file?', replaceMessage: name => `Replace “${name}”?`,
  replaceDetail: path => `The .fd extension was added. The existing file at ${path} will be replaced.`, cancel: 'Cancel', replace: 'Replace',
  recoverTitle: 'Recover unsaved design?', recoverMessage: name => `Recover “${name}” as an unsaved copy?`,
  recoverDetail: 'The recovered design is an independent working copy and will be saved automatically. The original file stays unchanged.',
  recoverCopy: 'Recover copy', nextSnapshot: 'Next snapshot',
  discardSnapshot: 'Discard snapshot',
  discardSnapshotTitle: 'Discard recovery snapshot?',
  discardSnapshotMessage: name => `Permanently discard the recovery snapshot “${name}”?`,
  discardSnapshotDetail: 'The snapshot will be removed from disk. This cannot be undone.',
  recoverSnapshotLabel: (index, total) => `Snapshot ${index} of ${total}`,
  recoverSavedAt: 'Saved at',
  recoverSourcePath: 'Source path',
  recoverNoSource: 'No bound source file',
  recoveredDisplayName: name => `${name} (Recovered)`,
  localWindowName: suffix => `Local window ${suffix}`,
  tooManyLocalWindows: 'Close unused local windows before opening another.',
  mergeUnavailable: 'Only the main window can merge local windows.',
  mergeBusy: 'Another window operation is in progress. Try again shortly.',
  mergeFailed: 'Could not merge all windows; the open windows were left unchanged.',
  mergeTimeout: 'Merging windows timed out; the open windows were left unchanged.',
  workspaceRevealUnavailable: 'The local design library cannot be shown.',
  pickSourceUnavailable: 'The selected library file is no longer available.',
  recoveryUnreadable: 'Recovery files were found but could not be read. They have been preserved.',
  recoveryWarning: count => `${count} recovery file(s) could not be read and have been preserved. Other snapshots are still available.\n\n`,
  workspaceNotChanged: 'Workspace was not changed', keepWorkspace: 'Keep current workspace',
  unresponsiveTitle: 'Editor is not responding', closeUnsavedMessage: 'Close without saving the current canvas?',
  closeUnsavedDetail: 'The last recovery snapshot is kept, but changes after that snapshot may be lost.',
  keepOpen: 'Keep open', closeWithoutSaving: 'Close without saving', exportDesign: 'Export design',
  backendUnavailableTitle: 'Local backend unavailable',
  backendUnavailableMessage: 'The local Rust backend could not start. File operations and recovery are unavailable.',
  backendUnavailableDetail: 'Build or reinstall the desktop bundle before editing important work.',
  rejectedDownload(extension) {
    const ext = typeof extension === 'string' ? extension : ''
    if (ext === '.fd') return 'Direct .fd downloads are not supported here. Use the Export panel or Save As to write .fd documents.'
    if (ext === '.zip') return 'This .zip download is not supported here. An HTML / asset ZIP can only be written by the design export.'
    const shown = /^\.[a-z0-9]+$/.test(ext) ? ext : '(no extension)'
    return `This export format ${shown} is not supported here.`
  },
  choosePdfExportFolder: 'Choose where to save the frame PDFs',
  chooseAssetExportFolder: 'Choose where to save the exported assets',
  productExportBusy: 'Another export is in progress.',
  productExportRejected(kind) {
    if (kind === 'pdf') return 'The PDF export failed validation and was not written.'
    if (kind === 'fd') return 'The .fd export failed validation and was not written.'
    if (kind === 'assets-zip') return 'The preset asset ZIP failed validation and was not written.'
    if (kind === 'html-zip') return 'The HTML / asset ZIP is not the fixed design export and was not written.'
    if (kind === 'tailwind-zip') return 'The Tailwind ZIP is not the fixed Tailwind handoff bundle and was not written.'
    if (kind === 'motion-png-zip') return 'The motion PNG sequence ZIP failed validation and was not written.'
    if (kind === 'motion-gif') return 'The GIF animation failed validation and was not written.'
    if (kind === 'motion-apng') return 'The APNG animation failed validation and was not written.'
    if (kind === 'motion-svg') return 'The SVG SMIL animation failed validation and was not written.'
    if (kind === 'motion-mp4' || kind === 'motion-webm') return 'The motion video export failed validation and was not written.'
    if (kind === 'motion-css' || kind === 'motion-lottie') return 'The motion export failed validation and was not written.'
    return 'This export type is not supported.'
  },
  productExportExtension: (actual, expected) => actual
    ? `The selected file is ${actual}; this export only writes ${expected}.`
    : `This export only writes ${expected}; the selected location is not a usable file path.`,
  exportReplaceTitle: 'Replace existing file?',
  exportReplaceMessage: name => `Replace “${name}”?`,
  exportReplaceDetail: extension => `The ${extension} extension was added. The existing file will be replaced.`,
  exportHostErrorLogTitle: 'Export host error log',
  jsonDocumentFilter: 'JSON document',
  exportAppendedExists: extension => `Adding ${extension} would replace an existing file. Choose that file in the save dialog to confirm replacement.`,
  exportUnknownSize: 'The export has an unknown or invalid size and was not written.',
  exportInterrupted: 'The export was interrupted and was not completed. Please export again.',
  exportTooLarge: 'The export exceeds the 64 MiB desktop limit.',
  exportTooLargeForLimit: mib => `The export exceeds the ${mib} MiB desktop limit.`,
  tooManyPendingFiles: 'At most 16 design files can wait to open. Process the current files before opening more.',
  chooseExportFolder: 'Choose a folder to export assets',
  rendererOutOfMemoryTitle: 'Canvas ran out of memory',
  rendererOutOfMemoryMessage: 'The render process reached its memory limit.',
  rendererOutOfMemoryDetail: 'Reload to reopen this window. Saved work stays intact.',
  rendererCrashedTitle: 'Canvas stopped unexpectedly',
  rendererCrashedMessage: 'The render process exited unexpectedly.',
  rendererCrashedDetail: 'Reload to reopen this window. Saved work stays intact.',
  reload: 'Reload',
  closeWindow: 'Close Window',
  openPlugin: 'Open a plugin folder',
  openPluginFolderFigma: 'Open Figma / native plugin folder',
  openPluginFolderSketch: 'Open Sketch / native plugin folder',
  openPluginArchiveFigma: 'Load Figma / native plugin archive',
  openPluginArchiveSketch: 'Load Sketch / native plugin archive',
  savePluginDownload: 'Save plugin export',
  pluginArchiveFilter: 'Plugins',
  done: 'Done', quit: 'Quit',
  sketchSessionOpenTitle: 'Open native Sketch session (save as a new file only)',
  sketchSessionSaveAsTitle: 'Save Sketch as a new file (existing files are never overwritten)',
  sketchDiscardTitle: 'Discard native Sketch changes?',
  sketchDiscardMessage: 'This session has unsaved changes or a save result whose durability is unconfirmed.',
  sketchDiscardDetail: 'Keep open to save or verify a copy. Discarding closes this independent session; it does not write a file or change the Futureox Design canvas.',
  sketchDiscardButton: 'Discard Sketch changes',
  automationWorkspaceTitle: 'Local workspace automation',
  automationAllowAction: 'Allow this action',
  automationDesignTitle: 'Local design automation',
  automationAllowAccess: (scope, name) => `Allow ${scope === 'write' ? 'read and edit' : 'read-only'} access to “${name}”?`,
  automationAllowDetail: (workspaceSummary) => `${workspaceSummary}Only local clients with the temporary connection details can connect. Access ends when disabled, the design changes, or this window closes. Edit access can change the open document through undoable design commands. No arbitrary file-system, shell, or network commands are exposed.`,
  automationWorkspaceGrantsDetail: (displayName, grantSummary) => `Additional explicitly selected access for workspace “${displayName}”: ${grantSummary}. Workspace access is bound to the current root; workspace changes and history restoration require separate confirmations. `,
  automationCurrentWorkspace: 'current workspace',
  automationEnableButton: 'Enable for this design',
  automationEnabledTitle: 'Local automation enabled',
  automationEnabledMessage: scope => `${scope === 'write' ? 'Read and edit' : 'Read-only'} access is enabled for this design.`,
  automationEnabledDetail: json => `Keep these temporary connection details private. The stdio adapter uses endpoint, sessionId and token. figmaMcp.url and sketchMcp.url are the loopback HTTP servers; send the same token as Authorization: Bearer. Configure either client with this JSON:\n\n${json}`,
  automationCopyDetails: 'Copy connection details',
  automationCopyStdioConfig: 'Copy stdio MCP client config',
  automationEnableFailed: 'Could not enable local automation',
  workspaceDefaultName: 'Original default workspace',
  workspaceErrorPeers: 'Close other local windows before switching the workspace.',
  workspaceErrorStale: 'The selected folder changed. Please choose it again. The current workspace was not changed.',
  workspaceErrorRestart: 'Could not restart the app. The current workspace is preserved; please try again later.',
  workspaceErrorInvalid: 'Could not open the selected local workspace. Check folder permissions and databases; the original workspace and designs are preserved.',
  workspaceErrorTimeout: 'The workspace check timed out. Try again. The original workspace and designs were kept.',
  workspaceErrorCancelled: 'The workspace check was canceled. The original workspace and designs were kept.',
  workspaceErrorPermissions: 'The workspace could not be read or written. Check folder permissions. The original workspace and designs were kept.',
  workspaceErrorDatabase: 'The workspace database failed its open or version check. The original workspace and designs were kept.',
  workspaceChooseDirTitle: 'Choose local workspace folder (no Git repository required)',
  workspaceUseThis: 'Use this workspace',
  workspaceUnreadableWarning: 'The previous workspace record could not be read. Please choose again. Original files will not be moved or deleted.',
  workspaceResumePrevious: 'Continue previous workspace',
  workspaceChooseLocalDir: 'Choose local folder…',
  workspaceOpenDefault: 'Open original default workspace',
  workspaceStartupTitle: 'Choose local workspace',
  workspaceStartupMessage: 'Which local folder would you like to start from?',
  workspaceStartupPreviousDetail: (rootPath, dir) => `Previous folder: ${rootPath}\nCanvas files, versions, and the local index are stored in ${dir} inside the chosen folder.`,
  workspaceStartupFreshDetail: dir => `A workspace is a local folder and does not require Git. Canvas files, versions, and the local index are stored in ${dir} inside the folder. Existing designs can be opened from the original default workspace.`,
  workspaceNotOpenedTitle: 'Workspace was not opened',
  workspaceChooseAgain: 'Choose again',
  workspaceOpeningTitle: 'Opening local workspace',
  workspaceSlowMessage: 'Checking the workspace has taken 15 seconds. Large databases can take longer.',
  workspaceSlowDetail: 'Checking the local database and folder. Startup waits up to 150 seconds; canceling keeps the current workspace.',
  workspaceContinueButton: 'Continue',
  workspaceCancelCheck: 'Cancel check',
  workspaceTimeoutTitle: 'Workspace check timed out',
  workspaceRetry: 'Retry',
  workspaceBackToChoose: 'Back to chooser',
  largeDocOpenTitle: 'Open large JSON / Sketch (on-demand editing)',
  largeDocExportSelectionTitle: 'Export selection as Sketch',
  largeDocExportFullTitle: 'Export full file',
  printSavePdfTitle: 'Save print output as PDF',
  printPdfFilter: 'PDF document',
  printFailed: 'Printing did not complete. Check the selected printer or save as PDF.',
  printTimeout: 'Printing did not finish in time. The print window was closed without writing a file.',
  exportFolderTitle: 'Choose Export Folder',
  exportSaveRejected: 'The export failed desktop safety validation and was not written.',
  exportFolderReplaceTitle: 'Replace existing files?',
  exportFolderReplaceMessage: count => `${count} file${count === 1 ? '' : 's'} already exist in the selected folder.`,
  exportFolderReplaceDetail: names => `Existing files will be overwritten: ${names}`,
  exportFolderPartial: (names, failed) =>
    `Saved ${names.length} file(s) (${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}) before “${failed}” failed. Later files were not saved.`,
  unknownExportToken: 'This exported file can no longer be revealed from this session.',
}
const zhCN = {
  designFileFilter: 'Futureox Design 设计文件', allDesignFilesFilter: '设计文件', importFilesFilter: 'Sketch / Figma / SVG / PDF', imageFilesFilter: '图片文件', allFilesFilter: '全部文件', sketchFileFilter: 'Sketch 原生文档', exportFileFilter: '设计导出文件',
  fontFilesFilter: '字体文件', insertImagesTitle: '插入图片', insertImagesAction: '置入', importFontsTitle: '导入字体', importFontsAction: '导入',
  chooseFileTitle: '选择文件', chooseFilesTitle: '选择文件', chooseFolderTitle: '选择文件夹', chooseFileAction: '打开', chooseFilesAction: '打开', chooseFolderAction: '选择文件夹', dialogOk: '确定', dialogClose: '关闭',
  openDesign: '打开 Futureox Design 文件', saveDesign: '保存 Futureox Design 文件',
  chooseProjectFolder: '选择本机 Futureox Design 项目文件夹', inspectSketch: '查看原生 Sketch 文档（暂不支持编辑）',
  replaceTitle: '替换现有的 Futureox Design 文件？', replaceMessage: name => `替换“${name}”？`,
  replaceDetail: path => `已补充 .fd 扩展名。现有文件 ${path} 将被替换。`, cancel: '取消', replace: '替换',
  recoverTitle: '恢复未保存的设计？', recoverMessage: name => `将“${name}”恢复为未保存的副本？`,
  recoverDetail: '恢复的设计是独立工作副本，编辑会自动保存，原文件保持不变。',
  recoverCopy: '恢复副本', nextSnapshot: '下一个快照',
  discardSnapshot: '丢弃快照',
  discardSnapshotTitle: '丢弃恢复快照？',
  discardSnapshotMessage: name => `永久丢弃恢复快照“${name}”？`,
  discardSnapshotDetail: '该快照将从磁盘移除，此操作无法撤销。',
  recoverSnapshotLabel: (index, total) => `第 ${index}/${total} 份快照`,
  recoverSavedAt: '保存时间',
  recoverSourcePath: '来源路径',
  recoverNoSource: '未绑定源文件',
  recoveredDisplayName: name => `${name}（已恢复）`,
  localWindowName: suffix => `本机窗口 ${suffix}`,
  tooManyLocalWindows: '请先关闭不再使用的本机窗口',
  mergeUnavailable: '只有主窗口可以合并本机窗口',
  mergeBusy: '另一个窗口操作正在进行中，请稍后重试',
  mergeFailed: '无法合并所有窗口；当前已打开的窗口保持不变',
  mergeTimeout: '合并窗口超时；当前已打开的窗口保持不变',
  workspaceRevealUnavailable: '本机文档库不可显示',
  pickSourceUnavailable: '所选组件库文件已移动或不可用。',
  recoveryUnreadable: '找到了恢复文件，但无法读取。文件已保留。',
  recoveryWarning: count => `${count} 个恢复文件无法读取，已保留。仍可使用其他快照。\n\n`,
  workspaceNotChanged: '工作区未切换', keepWorkspace: '保留当前工作区',
  unresponsiveTitle: '编辑器未响应', closeUnsavedMessage: '不保存当前画布并关闭？',
  closeUnsavedDetail: '将保留最近的恢复快照，但此快照之后的修改可能丢失。',
  keepOpen: '保持打开', closeWithoutSaving: '不保存并关闭', exportDesign: '导出设计',
  backendUnavailableTitle: '本机后端不可用',
  backendUnavailableMessage: '本机 Rust 后端无法启动。文件操作和恢复功能不可用。',
  backendUnavailableDetail: '编辑重要文件前，请先构建或重新安装桌面应用包。',
  rejectedDownload(extension) {
    const ext = typeof extension === 'string' ? extension : ''
    if (ext === '.fd') return '此处不支持直接下载 .fd。请使用导出面板或“另存为”写入 .fd 文档。'
    if (ext === '.zip') return '此处不支持导出 .zip。HTML / 素材 ZIP 只能通过设计导出写入。'
    const shown = /^\.[a-z0-9]+$/.test(ext) ? ext : '（无扩展名）'
    return `此处不支持导出格式 ${shown}。`
  },
  choosePdfExportFolder: '选择画框 PDF 的保存位置',
  chooseAssetExportFolder: '选择素材导出的保存位置',
  productExportBusy: '另一个导出仍在进行中。',
  productExportRejected(kind) {
    if (kind === 'pdf') return 'PDF 未通过校验，未写入文件。'
    if (kind === 'fd') return '无法写入 .fd：内容未通过设计文件校验。'
    if (kind === 'assets-zip') return '无法写入预设资产 ZIP：压缩包未通过校验。'
    if (kind === 'html-zip') return '无法写入 HTML / 素材 ZIP：压缩包不是固定的设计导出内容。'
    if (kind === 'tailwind-zip') return '无法写入 Tailwind ZIP：压缩包不是固定的 Tailwind 交付内容。'
    if (kind === 'motion-png-zip') return '无法写入动效 PNG 序列 ZIP：压缩包未通过校验。'
    if (kind === 'motion-gif') return 'GIF 动效未通过校验，未写入文件。'
    if (kind === 'motion-apng') return 'APNG 动效未通过校验，未写入文件。'
    if (kind === 'motion-svg') return 'SVG SMIL 动效未通过校验，未写入文件。'
    if (kind === 'motion-mp4' || kind === 'motion-webm') return '视频动效未通过校验，未写入文件。'
    if (kind === 'motion-css' || kind === 'motion-lottie') return '动效导出文件未通过校验，未写入文件。'
    return '不支持该导出类型。'
  },
  productExportExtension: (actual, expected) => actual
    ? `所选文件是 ${actual}，此导出只能写入 ${expected}。`
    : `此导出只能写入 ${expected}，所选位置不是可用的文件路径。`,
  exportReplaceTitle: '替换已有文件？',
  exportReplaceMessage: name => `替换“${name}”？`,
  exportReplaceDetail: extension => `已补充 ${extension} 扩展名，现有文件将被替换。`,
  exportHostErrorLogTitle: '导出主机错误日志',
  jsonDocumentFilter: 'JSON 文档',
  exportAppendedExists: extension => `补充 ${extension} 后会替换已有文件。请在保存对话框中直接选择该文件以确认替换。`,
  exportUnknownSize: '导出大小未知或无效，未写入文件。',
  exportInterrupted: '导出中断，尚未完成。请重新导出。',
  exportTooLarge: '导出超过桌面端 64 MiB 的限制。',
  exportTooLargeForLimit: mib => `导出超过桌面端 ${mib} MiB 的限制。`,
  tooManyPendingFiles: '最多同时等待打开 16 个设计文件，请先处理当前文件后再打开。',
  chooseExportFolder: '选择导出资产的目标文件夹',
  rendererOutOfMemoryTitle: '画布内存不足',
  rendererOutOfMemoryMessage: '渲染进程已达到内存上限。',
  rendererOutOfMemoryDetail: '重新载入可打开新窗口，已保存的工作不受影响。',
  rendererCrashedTitle: '画布意外停止',
  rendererCrashedMessage: '渲染进程意外退出。',
  rendererCrashedDetail: '重新载入可打开新窗口，已保存的工作不受影响。',
  reload: '重新载入',
  closeWindow: '关闭窗口',
  openPlugin: '打开插件文件夹',
  openPluginFolderFigma: '打开 Figma / 原生插件文件夹',
  openPluginFolderSketch: '打开 Sketch / 原生插件文件夹',
  openPluginArchiveFigma: '加载 Figma / 原生插件压缩包',
  openPluginArchiveSketch: '加载 Sketch / 原生插件压缩包',
  savePluginDownload: '保存插件导出文件',
  pluginArchiveFilter: '插件文件',
  done: '完成', quit: '退出',
  sketchSessionOpenTitle: '打开原生 Sketch 会话（仅支持另存为新文件）',
  sketchSessionSaveAsTitle: '另存 Sketch 为新文件（不会覆盖已有文件）',
  sketchDiscardTitle: '放弃原生 Sketch 修改？',
  sketchDiscardMessage: '此会话包含未保存的修改，或保存结果的持久化尚未确认。',
  sketchDiscardDetail: '保持打开以保存或确认新副本。放弃修改将关闭此独立会话，不会写入文件，也不会改变 Futureox Design 画布。',
  sketchDiscardButton: '放弃 Sketch 修改',
  automationWorkspaceTitle: '本机工作区自动化',
  automationAllowAction: '允许此操作',
  automationDesignTitle: '本机设计自动化',
  automationAllowAccess: (scope, name) => `允许对“${name}”进行${scope === 'write' ? '读写' : '只读'}访问？`,
  automationAllowDetail: (workspaceSummary) => `${workspaceSummary}仅持有临时连接信息的本机客户端可连接。停用、切换设计或关闭此窗口后访问将立即终止。编辑权限仅通过可撤销的设计命令修改当前文档，不开放任意文件系统、Shell 或网络命令。`,
  automationWorkspaceGrantsDetail: (displayName, grantSummary) => `已额外授权工作区“${displayName}”访问权限：${grantSummary}。工作区权限绑定于当前根目录；切换工作区与恢复历史版本均需单独确认。`,
  automationCurrentWorkspace: '当前工作区',
  automationEnableButton: '为此设计启用',
  automationEnabledTitle: '已启用本机自动化',
  automationEnabledMessage: scope => `已为此设计启用${scope === 'write' ? '读写' : '只读'}访问。`,
  automationEnabledDetail: json => `请妥善保管以下临时连接信息。stdio 适配器使用 endpoint、sessionId 和 token；figmaMcp.url 与 sketchMcp.url 为本机回环 HTTP 服务，请使用相同的 token 作为 Authorization: Bearer。可使用以下 JSON 配置客户端：\n\n${json}`,
  automationCopyDetails: '复制连接详情',
  automationCopyStdioConfig: '复制 stdio MCP 客户端配置',
  automationEnableFailed: '无法启用本机自动化',
  workspaceDefaultName: '原默认工作区',
  workspaceErrorPeers: '请先关闭其他本机窗口，再切换工作区。',
  workspaceErrorStale: '所选目录已变化，请重新选择。当前工作区未切换。',
  workspaceErrorRestart: '无法重新启动。当前工作区已保留，请稍后重试。',
  workspaceErrorInvalid: '无法打开所选本地工作区。请检查目录权限和数据库，原工作区与设计已保留。',
  workspaceErrorTimeout: '工作区检查超时。大型工作区在系统繁忙时可能需要更久，可重试。原工作区与设计已保留。',
  workspaceErrorCancelled: '已取消工作区检查，原工作区与设计已保留。',
  workspaceErrorPermissions: '无法读写工作区，请检查目录权限。原工作区与设计已保留。',
  workspaceErrorDatabase: '工作区数据库未通过打开或版本检查。原工作区与设计已保留。',
  workspaceChooseDirTitle: '选择本地工作区目录（无需 Git 仓库）',
  workspaceUseThis: '使用此工作区',
  workspaceUnreadableWarning: '上次工作区记录无法读取，请重新选择。原文件不会移动或删除。',
  workspaceResumePrevious: '继续上次工作区',
  workspaceChooseLocalDir: '选择本地目录…',
  workspaceOpenDefault: '打开原默认工作区',
  workspaceStartupTitle: '选择本地工作区',
  workspaceStartupMessage: '从哪个本地目录开始？',
  workspaceStartupPreviousDetail: (rootPath, dir) => `上次目录：${rootPath}\n画布文件、版本和本地索引存储在所选目录的 ${dir} 中。`,
  workspaceStartupFreshDetail: dir => `工作区是本地目录，无需 Git。画布文件、版本和本地索引存储在目录的 ${dir} 中。已有设计可从原默认工作区打开。`,
  workspaceNotOpenedTitle: '工作区未打开',
  workspaceChooseAgain: '重新选择',
  workspaceOpeningTitle: '正在打开本地工作区',
  workspaceSlowMessage: '工作区检查已用时 15 秒。大型数据库可能需要更久。',
  workspaceSlowDetail: '正在检查本地数据库和目录。首次启动响应最多等待 150 秒，取消不会切换工作区。',
  workspaceContinueButton: '继续',
  workspaceCancelCheck: '取消检查',
  workspaceTimeoutTitle: '工作区检查超时',
  workspaceRetry: '重试',
  workspaceBackToChoose: '返回选择',
  largeDocOpenTitle: '打开大型 JSON / Sketch（按需编辑）',
  largeDocExportSelectionTitle: '导出选区为 Sketch',
  largeDocExportFullTitle: '导出完整文件',
  printSavePdfTitle: '将打印输出保存为 PDF',
  printPdfFilter: 'PDF 文档',
  printFailed: '打印未能完成。请检查所选打印机，或改为存储为 PDF。',
  printTimeout: '打印未在限定时间内完成，打印窗口已关闭，没有写入文件。',
  exportFolderTitle: '选择导出目标文件夹',
  exportSaveRejected: '导出文件未通过桌面安全校验，未写入磁盘。',
  exportFolderReplaceTitle: '替换已有文件？',
  exportFolderReplaceMessage: count => `所选文件夹中已有 ${count} 个同名文件。`,
  exportFolderReplaceDetail: names => `继续导出将覆盖以下文件：${names}`,
  exportFolderPartial: (names, failed) =>
    `已保存 ${names.length} 个文件（${names.slice(0, 5).join('、')}${names.length > 5 ? '、…' : ''}）；“${failed}”保存失败，后续文件未写入。`,
  unknownExportToken: '当前会话中无法定位该导出文件。',
}
export const desktopText = Object.freeze({ en: Object.freeze(en), 'zh-CN': Object.freeze(zhCN) })
