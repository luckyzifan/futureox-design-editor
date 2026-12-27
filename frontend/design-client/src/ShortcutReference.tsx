import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { commandTitleForShortcuts } from './command-search'
import { desktopBridge } from './desktop'
import { FIGMA_KEYBOARD_LAYOUTS, interfacePreference, isFigmaKeyboardLayout, shortcutOverridesForProfile, useInterfacePreferences, type DocumentedFigmaKeyboardLayout, type InterfaceLocale, type UiMode } from './interface-preference'
import { isCompositionKey, isPlainKey, menuOverlayOwnsEscape } from './modal-keyboard'
import { AppSelect } from './AppSelect'
import { formatShortcutCombo, shortcutBindings, shortcutPlatform, type ShortcutAction, type ShortcutBinding, type ShortcutPlatform } from './shortcut-profiles'
import { shortcutPreference, useShortcutProfile, useShortcutProfileMode, type ShortcutProfileMode } from './shortcut-preference'
import { clearShortcutReferenceRequestedTab, closeShortcutReference, shortcutReferenceOpen, shortcutReferenceRequestedTab, shortcutUseKey, subscribeShortcutReference, subscribeUsedShortcuts, usedShortcutSnapshot } from './shortcut-reference-session'
import { localizedToolCommands } from './tool-registry'
import { useFigmaDrawMode } from './figma-toolbelt'
import { useFigmaDevMode } from './figma-dev-mode'

const allTabs = ['tools', 'edit', 'view', 'file', 'layout'] as const
type StandardTab = typeof allTabs[number]
const designTabs = ['essential', 'tools', 'view', 'zoom', 'text', 'shape', 'selection', 'cursor', 'edit',
  'transform', 'arrange', 'components', 'file', 'layout'] as const
type Tab = typeof designTabs[number]
const designTabNames: Record<Tab, readonly [string, string]> = {
  essential: ['常用', 'Essential'], tools: ['工具', 'Tools'], view: ['视图', 'View'], zoom: ['缩放', 'Zoom'],
  text: ['文本', 'Text'], shape: ['形状', 'Shape'], selection: ['选择', 'Selection'], cursor: ['指针', 'Cursor'],
  edit: ['编辑', 'Edit'], transform: ['变换', 'Transform'], arrange: ['排列', 'Arrange'],
  components: ['组件', 'Components'], file: ['文件', 'File'], layout: ['布局', 'Layout'],
}
const copy = {
  'zh-CN': { title: '键盘快捷键', close: '关闭快捷键一览', tools: '工具', edit: '编辑与选区', view: '视图', file: '文件与窗口', layout: '布局', keyboard: '键盘布局', profile: '快捷键方案', follow: '跟随布局', figmaProfile: 'Figma 风格', sketchProfile: 'Sketch 风格', used: '已使用', unsupported: '暂不支持', search: '搜索快捷键', searchPlaceholder: '搜索名称或按键…', empty: '没有匹配的快捷键', layoutNote: '选择与系统键盘一致的布局后，快捷键映射会立即更新；所有 15 种 Figma 文档布局均已映射。' },
  en: { title: 'Keyboard shortcuts', close: 'Close keyboard shortcuts', tools: 'Tools', edit: 'Edit and selection', view: 'View', file: 'File and window', layout: 'Layout', keyboard: 'Keyboard layout', profile: 'Shortcut profile', follow: 'Follow Layout', figmaProfile: 'Figma-like', sketchProfile: 'Sketch-like', used: 'Used', unsupported: 'not supported', search: 'Search shortcuts', searchPlaceholder: 'Search names or keys…', empty: 'No matching shortcuts', layoutNote: 'Choose the layout matching your system keyboard to update shortcut mappings immediately. All 15 documented Figma layouts are mapped.' },
} as const

type ExtraRow = { command: string; zh: string; en: string; combos: readonly string[] }
type ExtraRows = Partial<Record<Exclude<Tab, 'layout'>, readonly ExtraRow[]>>
const figmaExtraRows: ExtraRows = {
  file: [
    { command: 'new', zh: '新建', en: 'New', combos: ['Mod+N'] },
    { command: 'open', zh: '打开…', en: 'Open…', combos: ['Mod+O'] },
    { command: 'save', zh: '保存', en: 'Save', combos: ['Mod+S'] },
    { command: 'close-tab', zh: '关闭标签页', en: 'Close tab', combos: ['Mod+W'] },
    { command: 'print-document', zh: '打印…', en: 'Print…', combos: ['Mod+P'] },
    { command: 'reopen-closed-tab', zh: '重新打开关闭的标签页', en: 'Reopen closed tab', combos: ['Mod+Shift+T'] },
    { command: 'settings', zh: '设置…', en: 'Settings…', combos: ['Mod+,'] },
  ],
  edit: [
    { command: 'nudge-small', zh: '微调（小步长）', en: 'Nudge (small step)', combos: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] },
    { command: 'nudge-large', zh: '微调（大步长）', en: 'Nudge (large step)', combos: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'] },
    { command: 'collapse-layers', zh: '折叠所有图层', en: 'Collapse layers', combos: ['Alt+L'] },
  ],
}
// Only gestures and commands outside shortcutBindings belong here. Keep the
// actual key bindings live so custom keys and keyboard layouts stay in sync.
const windowsDesignRows: ExtraRows = {
  ...figmaExtraRows,
  file: [
    ...(figmaExtraRows.file ?? []),
    { command: 'new-tab', zh: '新建标签页', en: 'New tab', combos: ['Mod+T'] },
    { command: 'next-tab', zh: '下一个标签页', en: 'Next tab', combos: ['Ctrl+Tab'] },
    { command: 'previous-tab', zh: '上一个标签页', en: 'Previous tab', combos: ['Ctrl+Shift+Tab'] },
    { command: 'export-all-assets', zh: '导出资源', en: 'Export assets', combos: ['Mod+Shift+E'] },
  ],
  selection: [
    { command: 'deselect', zh: '取消选择', en: 'Select none', combos: ['Esc'] },
    { command: 'enter-selection', zh: '选择子图层或编辑', en: 'Select children or edit', combos: ['Enter'] },
    { command: 'next-sibling', zh: '选择下一个同级图层', en: 'Select next sibling', combos: ['Tab'] },
    { command: 'previous-sibling', zh: '选择上一个同级图层', en: 'Select previous sibling', combos: ['Shift+Tab'] },
  ],
  cursor: [
    { command: 'measure-distance', zh: '悬停查看间距', en: 'Measure while hovering', combos: ['Alt'] },
    { command: 'deep-select', zh: '单击选择嵌套图层', en: 'Deep select on click', combos: ['Mod'] },
    { command: 'deep-marquee', zh: '框选嵌套图层', en: 'Deep select within rectangle', combos: ['Mod'] },
    { command: 'drag-copy', zh: '拖动复制', en: 'Duplicate while dragging', combos: ['Alt'] },
    { command: 'resize-center', zh: '从中心调整大小', en: 'Resize from center', combos: ['Alt'] },
    { command: 'resize-proportional', zh: '等比调整大小', en: 'Resize proportionally', combos: ['Shift'] },
    { command: 'pan-canvas', zh: '拖动平移画布', en: 'Pan while dragging', combos: ['Space'] },
  ],
}

// FigJam and cloud-collab tools do not belong in the default Figma Design Tools reference (#8154).
const FIGMA_DESIGN_EXCLUDED_TOOLS = new Set<ShortcutAction>([
  'set-tool-sticky',
  'set-tool-code-block',
  'set-tool-comments',
])

function designGroup(command: ShortcutAction): Exclude<Tab, 'layout'> {
  if (command.startsWith('zoom-') || command === 'previous-page' || command === 'next-page') return 'zoom'
  if (/^(text-|toggle-text-|increase-|decrease-)/.test(command)) return 'text'
  if (/^(align-|distribute-|bring-|send-)/.test(command) || command.endsWith('auto-layout') || command === 'tidy-selection') return 'arrange'
  if (/^(flip-|resize-|mask-selection|place-image|opacity-digit)/.test(command)) return 'transform'
  if (/^(select-|toggle-lock$|toggle-visibility$|group$|ungroup$|frame-selection|keyboard-box-select)/.test(command)) return 'selection'
  if (/^(boolean-|remove-fill|remove-stroke|outline-stroke|swap-fills|flatten|join-paths|smooth-join)/.test(command)) return 'shape'
  if (/component|instance|slot|variants/.test(command)) return 'components'
  if (command === 'open-layer-find' || command === 'open-layer-find-replace') return 'edit'
  return shortcutReferenceGroup(command)
}
const essentials = new Set<ShortcutAction>(['toggle-ui', 'set-tool-eyedropper', 'open-command-search'])

/** Sketch 2026.4.2 differs from Figma: Preview owns ⌘P, Open is ⇧⌘O, and
 * collapse/panel chords are macOS Control combos or the Control+1/2 workspace. */
const sketchExtraRows = (platform: ShortcutPlatform): ExtraRows => ({
  file: [
    { command: 'new', zh: '新建', en: 'New', combos: ['Mod+N'] },
    { command: 'open', zh: '打开…', en: 'Open…', combos: ['Mod+Shift+O'] },
    { command: 'save', zh: '保存', en: 'Save', combos: ['Mod+S'] },
    { command: 'close-tab', zh: '关闭标签页', en: 'Close tab', combos: ['Mod+W'] },
    { command: 'preview-prototype', zh: '预览原型', en: 'Preview prototype', combos: ['Mod+P'] },
    { command: 'print-document', zh: '打印…', en: 'Print…', combos: [] },
    { command: 'reopen-closed-tab', zh: '重新打开关闭的标签页', en: 'Reopen closed tab', combos: ['Mod+Shift+T'] },
    { command: 'settings', zh: '设置…', en: 'Settings…', combos: ['Mod+,'] },
  ],
  edit: [
    { command: 'nudge-small', zh: '微调（小步长）', en: 'Nudge (small step)', combos: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] },
    { command: 'nudge-large', zh: '微调（大步长）', en: 'Nudge (large step)', combos: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'] },
    { command: 'collapse-layers', zh: '折叠所有编组', en: 'Collapse all groups', combos: platform === 'mac' ? ['Ctrl+Mod+C'] : ['Mod+Alt+Shift+C'] },
  ],
  view: [
    { command: 'toggle-ui', zh: '演示模式（显示/隐藏界面）', en: 'Presentation mode (Show/Hide UI)', combos: ['Mod+.'] },
    { command: 'sketch-show-canvas', zh: '画布（资源视图）', en: 'Canvas (resource view)', combos: ['Ctrl+1'] },
    { command: 'sketch-show-assets', zh: '资源视图', en: 'Assets view', combos: ['Ctrl+2'] },
  ],
})
const extraCommandTitles: Readonly<Record<string, readonly [string, string]>> = {
  'open': ['打开…', 'Open…'],
  'print-document': ['打印…', 'Print…'],
  'preview-prototype': ['预览原型', 'Preview prototype'],
  'collapse-layers': ['折叠所有编组', 'Collapse all groups'],
  'sketch-show-canvas': ['画布（资源视图）', 'Canvas (resource view)'],
  'sketch-show-assets': ['资源视图', 'Assets view'],
}
const titles: Partial<Record<ShortcutAction, readonly [string, string]>> = {
  'open-shortcut-reference': ['键盘快捷键', 'Keyboard shortcuts'],
  'open-command-search': ['快速操作', 'Quick actions'],
  'save-version-history': ['创建版本', 'Create version'],
  'copy-link': ['复制链接', 'Copy link'],
  'open-quick-insert': ['快速插入组件', 'Quick insert'],
  'open-sketch-components': ['组件视图', 'Components view'],
  'open-layer-find': ['搜索图层', 'Find layers'],
  'open-layer-find-replace': ['查找并替换', 'Find and replace'],
  'open-agent-entry': ['打开智能助手', 'Open assistant'],
  'figma-run-last-plugin': ['运行上一个插件', 'Run last plugin'],
  'sketch-run-script': ['运行脚本…', 'Run Script…'],
  'sketch-run-last-plugin': ['运行上一个插件', 'Run Last Plugin'],
  'sketch-deselect': ['取消选择', 'Deselect'],
  'toggle-layout-guides': ['布局参考线', 'Layout guides'],
  'toggle-pixel-grid': ['像素网格', 'Pixel grid'],
  'toggle-pixel-preview': ['像素预览', 'Pixel preview'],
  'toggle-pixel-snapping': ['吸附到像素网格', 'Snap to pixel grid'],
  'toggle-outlines': ['显示轮廓', 'Show outlines'],
  'toggle-dev-mode': ['切换开发模式', 'Toggle Dev Mode'],
  'toggle-figma-draw': ['切换 Figma Draw 模式', 'Toggle Figma Draw mode'],
  'toggle-rulers': ['显示或隐藏标尺', 'Toggle rulers'],
  'toggle-grid': ['显示或隐藏网格', 'Toggle grid'],
  'toggle-overview': ['显示或隐藏小地图', 'Toggle minimap'],
  'toggle-left-sidebar': ['显示或隐藏左侧图层栏', 'Toggle left sidebar'],
  'toggle-right-inspector': ['显示或隐藏右侧检查器', 'Toggle right inspector'],
  'toggle-both-sidebars': ['显示或隐藏左右侧栏', 'Toggle left and right sidebars'],
  'show-layers-panel': ['打开图层面板', 'Open Layers panel'],
  'show-assets-panel': ['打开资源面板', 'Open Assets panel'],
  'show-libraries-panel': ['打开资源库面板', 'Open Libraries panel'],
  'show-design-panel': ['打开设计面板', 'Open Design panel'],
  'show-prototype-panel': ['打开原型面板', 'Open Prototype panel'],
  'show-inspect-panel': ['打开检查面板', 'Open Inspect panel'],
  'interface-scale-in': ['放大界面', 'Make interface larger'],
  'interface-scale-out': ['缩小界面', 'Make interface smaller'],
  'interface-scale-reset': ['重置界面缩放', 'Reset interface scale'],
  'toggle-rotation-origin': ['切换旋转原点', 'Toggle rotation origin'],
  'minimize-ui': ['最小化界面', 'Minimize UI'],
  'toggle-ui': ['显示/隐藏界面', 'Show/Hide UI'],
  'preview-actual-size': ['按住预览实际大小 (100%)', 'Hold to preview at 100%'],
  'toggle-lock': ['锁定或解锁选区', 'Lock or unlock selection'],
  'toggle-visibility': ['显示或隐藏选区', 'Show or hide selection'],
  'toggle-sketch-borders': ['切换边框可见性', 'Toggle borders'],
  'toggle-sketch-fills': ['切换填充可见性', 'Toggle fills'],
  'toggle-text-bold': ['加粗文本', 'Toggle bold'],
  'toggle-text-italic': ['斜体文本', 'Toggle italic'],
  'toggle-text-underline': ['下划线文本', 'Toggle underline'],
  'toggle-text-strikethrough': ['删除线文本', 'Toggle strikethrough'],
  'opacity-digit': ['用数字键设置不透明度', 'Set opacity with number keys'],
  'text-create-link': ['创建链接', 'Create link'],
  'select-parent': ['选择父图层', 'Select parent'],
  'edit-parent-component': ['编辑父组件', 'Edit parent component'],
  'select-all-force': ['强制全选', 'Select all (including locked)'],
  'select-all-top-level': ['选择全部顶层图层', 'Select all top-level layers'],
  'select-containing-symbol': ['选择所属组件', 'Select containing symbol'],
  'keyboard-box-select': ['键盘框选', 'Keyboard box selection'],
  'remove-fill': ['去掉填充', 'Remove fill'],
  'remove-stroke': ['去掉描边', 'Remove stroke'],
  'align-left': ['左对齐', 'Align left'],
  'align-right': ['右对齐', 'Align right'],
  'align-top': ['顶部对齐', 'Align top'],
  'align-bottom': ['底部对齐', 'Align bottom'],
  'align-horizontal-center': ['水平居中对齐', 'Align horizontal centers'],
  'align-vertical-center': ['垂直居中对齐', 'Align vertical centers'],
  'distribute-horizontal': ['水平均匀分布', 'Distribute horizontal spacing'],
  'distribute-vertical': ['垂直均匀分布', 'Distribute vertical spacing'],
  'tidy-selection': ['自动整理选区', 'Tidy up selection'],
  'boolean-union': ['布尔并集', 'Boolean union'],
  'boolean-add': ['布尔合并', 'Boolean add'],
  'boolean-subtract': ['布尔减去', 'Boolean subtract'],
  'boolean-intersect': ['布尔交集', 'Boolean intersect'],
  'boolean-exclude': ['布尔差集', 'Boolean exclude'],
  'delete-and-heal': ['删除并修复路径', 'Delete and heal'],
  'smooth-join': ['平滑连接锚点', 'Smooth join'],
  'duplicate-behind': ['在后方复制', 'Duplicate behind'],
  'paste-properties-no-corners': ['粘贴样式而不保留角', 'Paste Style without Corners'],
  'go-to-main-component': ['跳转到主组件', 'Go to main component'],
  'toggle-multi-edit-variants': ['同步编辑变体', 'Multi-edit variants'],
  'auto-pin-selection': ['自动固定选区约束', 'Auto-pin selection'],
  'auto-pin-contents': ['自动固定内容约束', 'Auto-pin contents'],
  'decrease-font-size': ['减小字号', 'Decrease font size'],
  'increase-font-size': ['增大字号', 'Increase font size'],
  'decrease-font-weight': ['减小字重', 'Decrease font weight'],
  'increase-font-weight': ['增大字重', 'Increase font weight'],
  'decrease-letter-spacing': ['收紧字距', 'Decrease letter spacing'],
  'increase-letter-spacing': ['放宽字距', 'Increase letter spacing'],
  'decrease-line-height': ['减小行高', 'Decrease line height'],
  'increase-line-height': ['增大行高', 'Increase line height'],
  'text-align-left': ['文本左对齐', 'Align text left'],
  'text-align-center': ['文本居中对齐', 'Align text center'],
  'text-align-right': ['文本右对齐', 'Align text right'],
  'text-align-justify': ['文本两端对齐', 'Justify text'],
  'text-bullet-list': ['项目符号列表', 'Bulleted list'],
  'text-numbered-list': ['编号列表', 'Numbered list'],
  'text-change-typeface': ['切换字体', 'Change typeface'],
  'sketch-replace-with-component': ['替换组件…', 'Replace Component…'],
  'zoom-50': ['缩放至 50%', 'Zoom to 50%'],
  'zoom-200': ['缩放至 200%', 'Zoom to 200%'],
  'zoom-top-level-frame': ['缩放至顶层画板', 'Zoom to top-level frame'],
  'center-selection': ['居中显示选区', 'Center selection'],
  'figma-show-comments': ['显示或隐藏评论', 'Show or hide comments'],
  'sketch-design-tab': ['切换到设计面板', 'Switch to Design tab'],
  'sketch-prototype-tab': ['切换到原型面板', 'Switch to Prototype tab'],
  'sketch-ignore-stack': ['忽略堆栈布局', 'Ignore stack layout'],
  'sketch-show-prototyping': ['显示或隐藏原型连线', 'Show or hide prototyping'],
  'sketch-grid-settings': ['网格设置', 'Grid settings'],
  'sketch-layout-settings': ['布局设置', 'Layout settings'],
  'sketch-detach-all-contents': ['分离所有组件内容', 'Detach all contents from symbol'],
  'sketch-create-interaction': ['创建原型交互', 'Add prototype link'],
  'sketch-toggle-agents': ['显示或隐藏智能助手', 'Toggle Agents panel'],
  'sketch-start-agent-session': ['开始智能助手会话', 'Start Agent session'],
  'edit-selection': ['编辑所选图层', 'Edit selection'],
  'fit-frame-content': ['调整画板以适应内容', 'Resize frame to fit'],
  'fit-pixel-bounds': ['对齐到像素边界', 'Fit to pixel bounds'],
  'round-to-pixel': ['取整到像素', 'Round to pixel'],
  'swap-fills-and-strokes': ['交换填充与描边', 'Swap fill and stroke'],
  'section-selection': ['用分区包裹选区', 'Wrap in section'],
  'new-page': ['新建页面', 'New page'],
  'next-page': ['下一页', 'Next page'],
  'previous-page': ['上一页', 'Previous page'],
  'eraser-or-prototype': ['切换原型或橡皮擦', 'Toggle Prototype / Eraser'],
  'auto-layout': ['添加自动布局', 'Add auto layout'],
  'remove-auto-layout': ['移除自动布局', 'Remove auto layout'],
  'export-selected': ['导出所选内容…', 'Export Selected…'],
}

/** Sketch 2026.4.2 names and commands that differ from the shared Figma catalog (#4742, #4752). */
const sketchTitles: Partial<Record<ShortcutAction, readonly [string, string]>> = {
  'open-sketch-components': ['置入组件', 'Insert Component'],
  'paste-properties': ['粘贴样式', 'Paste Style'],
  'paste-properties-no-corners': ['粘贴样式而不保留角', 'Paste Style without Corners'],
  'sketch-replace-with-component': ['替换组件…', 'Replace Component…'],
  'sketch-focus-layers': ['聚焦图层列表', 'Focus layer list'],
  'sketch-collapse-layers': ['折叠所有编组', 'Collapse all groups'],
  'sketch-show-comments': ['显示或隐藏评论', 'Show or hide comments'],
  'sketch-include-resolved': ['包括已解决项目', 'Include resolved'],
  'sketch-ignore-stack': ['忽略层叠', 'Ignore Stack'],
  'swap-fills-and-strokes': ['交换填充和边框', 'Swap Fills and Borders'],
  'auto-layout': ['添加层叠布局', 'Add Stack Layout'],
  'remove-auto-layout': ['移除层叠布局', 'Remove Stack Layout'],
  'toggle-sketch-borders': ['切换边框', 'Toggle Borders'],
  'frame-selection': ['编组画框', 'Group as Frame'],
  'fit-frame-content': ['调整尺寸以适应内容', 'Size to Fit'],
  'zoom-top-level-frame': ['缩放至顶层画框', 'Zoom to top-level frame'],
  'zoom-next-frame': ['缩放到下一画框', 'Zoom to next frame'],
  'zoom-previous-frame': ['缩放到上一画框', 'Zoom to previous frame'],
  'boolean-add': ['添加', 'Add'],
  'boolean-union': ['联集', 'Union'],
  'boolean-subtract': ['减去顶层', 'Subtract'],
  'boolean-intersect': ['交集', 'Intersect'],
  'boolean-exclude': ['差集', 'Exclude'],
  'auto-pin-selection': ['自动固定选区', 'Auto-pin selection'],
  'auto-pin-contents': ['自动固定内容', 'Auto-pin contents'],
}

const VIEW_COMMANDS = new Set<string>([
  'toggle-rulers',
  'toggle-grid',
  'toggle-overview',
  'toggle-pixel-grid',
  'toggle-pixel-preview',
  'toggle-pixel-snapping',
  'toggle-left-sidebar',
  'toggle-right-inspector',
  'toggle-both-sidebars',
  'preview-prototype',
  'sketch-show-canvas',
  'sketch-show-assets',
  'show-layers-panel',
  'show-assets-panel',
  'show-libraries-panel',
  'show-design-panel',
  'show-prototype-panel',
  'show-inspect-panel',
  'interface-scale-in',
  'interface-scale-out',
  'interface-scale-reset',
  'toggle-layout-guides',
  'toggle-outlines',
  'figma-show-comments',
  'figma-run-last-plugin',
  'sketch-run-script',
  'sketch-run-last-plugin',
  'sketch-deselect',
  'sketch-show-prototyping',
  'sketch-show-comments',
  'sketch-include-resolved',
  'sketch-focus-layers',
  'sketch-collapse-layers',
  'sketch-grid-settings',
  'sketch-layout-settings',
  'sketch-design-tab',
  'sketch-prototype-tab',
  'center-selection',
  'next-page',
  'previous-page',
  'eraser-or-prototype',
  'minimize-ui',
  'toggle-ui',
])

export function shortcutReferenceGroup(command: string): Exclude<Tab, 'layout'> {
  if (command.startsWith('set-tool-')) return 'tools'
  if (command.startsWith('zoom-') || command.startsWith('open-') || command.startsWith('toggle-pixel-') ||
      VIEW_COMMANDS.has(command)) return 'view'
  return 'edit'
}

export function shortcutReferenceTitle(command: ShortcutAction, locale: InterfaceLocale, tools: ReadonlyMap<string, string>, uiMode: UiMode = 'figma') {
  const english = locale === 'en' ? 1 : 0
  const sketch = sketchTitles[command]
  if (uiMode === 'sketch' && sketch) return sketch[english]
  if (titles[command]) return titles[command]![english]
  // Sketch-only commands (sketch-focus-layers and friends) exist in no other
  // catalog, so the generic lookup must fall back to their Sketch names or
  // zh/en surfaces leak the raw command slug (#5817).
  if (sketch) return sketch[english]
  if (extraCommandTitles[command]) return extraCommandTitles[command][english]
  if (command.startsWith('resize-')) {
    const [, axis, direction, large] = command.split('-')
    const zhAxis = axis === 'width' ? '宽度' : '高度'
    if (locale === 'en') return `${direction === 'increase' ? 'Increase' : 'Decrease'} ${axis}${large ? ' (large step)' : ''}`
    return `${direction === 'increase' ? '增加' : '减小'}${zhAxis}${large ? '（大步长）' : ''}`
  }
  return tools.get(command) ?? commandTitleForShortcuts(command, locale, uiMode) ?? command.replaceAll('-', ' ')
}

export function ShortcutReference() {
  const open = useSyncExternalStore(subscribeShortcutReference, shortcutReferenceOpen, () => false)
  return open ? <ShortcutDock /> : null
}

function ShortcutDock() {
  const { locale, uiMode, figmaKeyboardLayout, shortcutOverrides } = useInterfacePreferences()
  const en = locale === 'en'
  const profileMode = useShortcutProfileMode()
  const profile = useShortcutProfile()
  const figmaDraw = useFigmaDrawMode()
  const figmaDev = useFigmaDevMode()
  const used = useSyncExternalStore(subscribeUsedShortcuts, usedShortcutSnapshot)
  const requestedTab = useSyncExternalStore(subscribeShortcutReference, shortcutReferenceRequestedTab, () => null)
  const figmaDesign = uiMode === 'figma' && profile === 'figma-like' && !figmaDraw && !figmaDev
  const visibleTabs: readonly Tab[] = figmaDesign ? designTabs : profile === 'sketch-like' ? ['tools', 'edit', 'view', 'file'] : allTabs
  const initialTab = requestedTab && visibleTabs.includes(requestedTab as Tab) ? (requestedTab as Tab) : visibleTabs[0]
  const [tab, setTab] = useState<Tab>(initialTab)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (!requestedTab) return
    if (visibleTabs.includes(requestedTab as Tab)) {
      setTab(requestedTab as Tab)
      setQuery('')
    }
    clearShortcutReferenceRequestedTab()
  }, [requestedTab, visibleTabs])
  const activeTab: Tab = visibleTabs.includes(tab) ? tab : visibleTabs[0]
  const dock = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const panel = dock.current
    if (uiMode !== 'figma' || !panel) return
    const toolbar = document.querySelector<HTMLElement>('.editor-shell[data-ui-mode="figma"] .figma-workspace-tools')
    if (!toolbar) return
    const clearToolbar = () => {
      const box = toolbar.getBoundingClientRect()
      if (box.height <= 0 || box.top <= 0) return
      panel.style.bottom = `${Math.max(12, Math.ceil(window.innerHeight - box.top + 12))}px`
    }
    clearToolbar()
    window.addEventListener('resize', clearToolbar)
    return () => {
      window.removeEventListener('resize', clearToolbar)
      panel.style.removeProperty('bottom')
    }
  }, [uiMode])
  const contentRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Pin each fresh tab list to its first row; the CSS opts the scroll box
    // out of Chromium scroll anchoring as well (#3221).
    if (contentRef.current) contentRef.current.scrollTop = 0
  }, [activeTab])
  const id = useId(), text = copy[locale], platform = shortcutPlatform()
  const tools = useMemo(() => {
    const map = new Map<string, string>()
    for (const tool of localizedToolCommands(locale, uiMode)) if (!map.has(tool.id)) map.set(tool.id, tool.label)
    return map
  }, [locale, uiMode])
  const bindings = shortcutBindings({ profile, uiMode, platform,
    desktop: !!desktopBridge(),
    ...(uiMode === 'figma' ? { keyboardLayout: figmaKeyboardLayout } : {}),
    figmaDraw: uiMode === 'figma' && figmaDraw,
    figmaDev: uiMode === 'figma' && figmaDev, profileExplicit: profileMode !== 'follow-layout' })
  const extraRows = useMemo(() => figmaDesign ? windowsDesignRows :
    profile === 'sketch-like' ? sketchExtraRows(platform) : figmaExtraRows, [figmaDesign, profile, platform])
  const extraTitle = new Map(visibleTabs.flatMap(value =>
    value === 'layout' ? [] : (extraRows[value] ?? []).map(row => [row.command, en ? row.en : row.zh] as const)))
  const customSliceOverride = Boolean(shortcutOverridesForProfile(shortcutOverrides, profile)['set-tool-slice'])
  const needle = query.trim().toLocaleLowerCase(locale)
  const rows = useMemo(() => {
    const tabs = needle ? visibleTabs.filter(value => value !== 'layout') : [activeTab]
    const result = new Map<string, { label: string; bindings: ShortcutBinding[] }[]>()
    for (const binding of bindings) {
      if (figmaDesign && FIGMA_DESIGN_EXCLUDED_TOOLS.has(binding.command)) continue
      const group = figmaDesign ? designGroup(binding.command) : shortcutReferenceGroup(binding.command)
      if (!tabs.includes(group) && !(tabs.includes('essential') && essentials.has(binding.command))) continue
      const keys = result.get(binding.command) ?? []
      const displayCombo = figmaDesign && binding.command === 'set-tool-slice' && !customSliceOverride
        ? 'S'
        : binding.combo
      const formatted = formatShortcutCombo(displayCombo, platform)
      const existing = keys.find(item => item.label === formatted)
      if (existing) existing.bindings.push(binding)
      else keys.push({ label: formatted, bindings: [binding] })
      result.set(binding.command, keys)
    }
    for (const tab of tabs) {
      if (tab === 'layout') continue
      for (const row of extraRows[tab] ?? []) {
        // Metadata must not overwrite resolved shortcuts, custom chords or their usage keys.
        if (result.has(row.command)) continue
        const keys = row.combos.map(combo => ({ label: formatShortcutCombo(combo, platform), bindings: [] as ShortcutBinding[] }))
        result.set(row.command, keys)
      }
    }
    if (!needle) return [...result]
    return [...result].filter(([command, keys]) => {
      const title = extraTitle.get(command) ?? shortcutReferenceTitle(command as ShortcutAction, locale, tools, uiMode)
      return title.toLocaleLowerCase(locale).includes(needle) ||
        keys.some(item => item.label.toLocaleLowerCase(locale).includes(needle))
    })
  }, [bindings, activeTab, platform, extraRows, extraTitle, needle, locale, tools, uiMode, visibleTabs, figmaDesign, customSliceOverride])
  const layoutName = uiMode === 'sketch' ? 'Sketch' : 'Figma'

  return <section ref={dock} role="dialog" className="shortcut-reference" data-figma-design={figmaDesign || undefined} data-windows-design={figmaDesign || undefined} data-ui-mode={uiMode} data-shortcut-profile={profile} aria-label={text.title} onKeyDown={event => {
    event.stopPropagation()
    if (event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
    if (event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey &&
        (event.code === 'Slash' || event.key === '/' || event.key === '?')) {
      event.preventDefault()
      if (!event.repeat) closeShortcutReference()
      return
    }
    if (!isPlainKey(event) || event.key !== 'Escape' || menuOverlayOwnsEscape()) return
    event.preventDefault()
    if (!event.repeat) {
      if (query) setQuery('')
      else closeShortcutReference()
    }
  }}>
    <header>
      <strong>{text.title}</strong>
      <input autoFocus type="search" className="shortcut-reference-search" aria-label={text.search}
        placeholder={text.searchPlaceholder} value={query} onChange={event => setQuery(event.currentTarget.value)} />
      <label className="shortcut-reference-profile">
        <span className="sr-only">{text.profile}</span>
        <AppSelect<ShortcutProfileMode>
          value={profileMode}
          ariaLabel={text.profile}
          triggerTestId="shortcut-reference-profile"
          menuTestId="shortcut-reference-profile-menu"
          minMenuWidth={160}
          options={[
            { value: 'follow-layout', label: `${text.follow} (${layoutName})` },
            { value: 'figma-like', label: text.figmaProfile },
            { value: 'sketch-like', label: text.sketchProfile },
          ]}
          onChange={mode => shortcutPreference.setMode(mode)}
        />
      </label>
      <button type="button" aria-label={text.close} onClick={() => closeShortcutReference()}>
      <X size={16} />
    </button></header>
    <div role="tablist" aria-label={text.title} onKeyDown={event => {
      if (!isPlainKey(event) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? visibleTabs[0] : event.key === 'End' ? visibleTabs.at(-1)! :
        visibleTabs[(visibleTabs.indexOf(activeTab) + (event.key === 'ArrowRight' ? 1 : visibleTabs.length - 1)) % visibleTabs.length]
      setTab(next)
      document.getElementById(`${id}-${next}`)?.focus()
    }}>
      {visibleTabs.map(value => <button key={value} type="button" role="tab" id={`${id}-${value}`} tabIndex={activeTab === value ? 0 : -1}
        aria-controls={`${id}-panel`} aria-selected={activeTab === value} onClick={() => setTab(value)}>
          {figmaDesign ? designTabNames[value][en ? 1 : 0] : text[value as StandardTab]}
        </button>)}
    </div>
    {/* Keyed per tab: the list is one scroll container, so without a remount a
        tab opened after scrolling another tab starts half a row down (#2910). */}
    <div ref={contentRef} key={activeTab} className="shortcut-reference-content" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${activeTab}`}>
      {activeTab === 'layout' && !needle ? <>
        <label>{text.keyboard}<AppSelect<DocumentedFigmaKeyboardLayout>
          value={figmaKeyboardLayout}
          ariaLabel={text.keyboard}
          triggerTestId="shortcut-reference-keyboard-layout"
          menuTestId="shortcut-reference-keyboard-layout-menu"
          minMenuWidth={220}
          options={FIGMA_KEYBOARD_LAYOUTS.map(({ id, label }) => ({ value: id, label }))}
          onChange={layout => {
            if (isFigmaKeyboardLayout(layout)) interfacePreference.set({ figmaKeyboardLayout: layout })
          }}
        /></label>
        <small className="shortcut-reference-layout-note" role="note">{text.layoutNote}</small>
      </> : rows.length ? <dl>
        {rows.map(([command, keys]) => <div key={command} data-shortcut-command={command}>
          <dt>{extraTitle.get(command) ?? shortcutReferenceTitle(command as ShortcutAction, locale, tools, uiMode)}</dt>
          <dd>{keys.length === 0 ? text.unsupported : keys.map(({ label, bindings: groupBindings }) => {
            const seen = groupBindings.some(binding => used.has(shortcutUseKey(binding)))
            return <kbd key={label} data-used={seen} aria-label={seen ? `${label}, ${text.used}` : label}>{label}</kbd>
          })}</dd>
        </div>)}
      </dl> : <p className="shortcut-reference-empty" role="status">{text.empty}</p>}
    </div>
  </section>
}
