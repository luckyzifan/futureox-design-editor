import type { Editor } from './engine'
import { interfacePreference, type InterfaceLocale, type InterfacePreferences } from './interface-preference'

export type FigmaBooleanPreferenceKey =
  | 'figmaKeepToolSelected'
  | 'figmaRightClickDragToPan'
  | 'figmaInvertZoomDirection'
  | 'figmaKeyboardZoomsIntoSelection'
  | 'figmaRenameDuplicatedLayers'
  | 'figmaSnapToGeometry'
  | 'figmaSnapToObjects'
  | 'figmaFlipObjectsWhileResizing'
  | 'figmaHighlightLayersOnHover'
  | 'figmaShowDimensionsOnObjects'
  | 'figmaHideCanvasUiDuringChanges'
  | 'figmaSmartQuotes'
  | 'figmaUseNumberKeysForOpacity'
  | 'figmaOldShortcutsForOutlines'
  | 'figmaRotateLayersWithArrowKeys'
  | 'figmaMinimizeLeftNav'
  | 'figmaSpellCheck'

export const FIGMA_PREFERENCE_TOGGLE_COMMANDS = [
  'toggle-figma-invert-zoom',
  'toggle-figma-keyboard-zoom-selection',
  'toggle-figma-rename-duplicates',
  'toggle-figma-snap-geometry',
  'toggle-figma-snap-objects',
  'toggle-figma-flip-resizing',
  'toggle-figma-highlight-hover',
  'toggle-figma-show-dimensions',
  'toggle-figma-hide-ui-changes',
  'toggle-figma-smart-quotes',
  'toggle-figma-number-opacity',
  'toggle-figma-old-outlines-shortcut',
  'toggle-figma-arrow-rotate',
  'toggle-minimize-left-nav',
  'toggle-spell-check',
] as const

export type FigmaPreferenceToggleCommand = typeof FIGMA_PREFERENCE_TOGGLE_COMMANDS[number]

export type FigmaPreferenceMeta = Readonly<{
  command: FigmaPreferenceToggleCommand | 'toggle-keep-tool-selected' | 'toggle-right-click-pan'
  key: FigmaBooleanPreferenceKey
  section: 'navigation' | 'canvas' | 'editing' | 'view' | 'text'
  testId: string
  inPreferencesMenu: boolean
  label: Readonly<Record<InterfaceLocale, string>>
  help: Readonly<Record<InterfaceLocale, string>>
  aliases: readonly string[]
}>

export const FIGMA_PREFERENCE_ITEMS: readonly FigmaPreferenceMeta[] = Object.freeze([
  {
    command: 'toggle-keep-tool-selected',
    key: 'figmaKeepToolSelected',
    section: 'navigation',
    testId: 'figma-keep-tool-selected',
    inPreferencesMenu: true,
    label: { en: 'Keep tool selected after use', 'zh-CN': '使用后保持创建工具选中' },
    help: {
      en: 'When off, drawing a shape, frame, or section automatically switches back to the Move tool.',
      'zh-CN': '关闭时，绘制矩形、画框或分区后将自动切回移动工具（V）。',
    },
    aliases: ['keep tool selected', '保持创建工具'],
  },
  {
    command: 'toggle-right-click-pan',
    key: 'figmaRightClickDragToPan',
    section: 'navigation',
    testId: 'figma-right-click-pan',
    inPreferencesMenu: true,
    label: { en: 'Right-click and drag to pan', 'zh-CN': '右键拖拽平移画布' },
    help: {
      en: 'Hold right-click and drag on the canvas to pan; a plain right-click still opens the context menu.',
      'zh-CN': '在画布上按住右键拖拽即可平移视图；单击右键仍正常打开右键菜单。',
    },
    aliases: ['right click pan', '右键平移'],
  },
  {
    command: 'toggle-figma-invert-zoom',
    key: 'figmaInvertZoomDirection',
    section: 'navigation',
    testId: 'figma-invert-zoom-direction',
    inPreferencesMenu: true,
    label: { en: 'Invert zoom direction', 'zh-CN': '反转缩放方向' },
    help: {
      en: 'Reverse scroll-wheel and pinch zoom direction on the Figma canvas.',
      'zh-CN': '反转滚轮与缩放手势在画布上的放大/缩小方向。',
    },
    aliases: ['invert zoom', 'reverse zoom', '反转缩放'],
  },
  {
    command: 'toggle-figma-keyboard-zoom-selection',
    key: 'figmaKeyboardZoomsIntoSelection',
    section: 'navigation',
    testId: 'figma-keyboard-zoom-selection',
    inPreferencesMenu: true,
    label: { en: 'Keyboard zooms into selection', 'zh-CN': '键盘缩放聚焦到选区' },
    help: {
      en: 'Center keyboard zoom (+ / -) on the current selection when visible in the viewport.',
      'zh-CN': '使用键盘快捷键放大或缩小时，优先围绕当前选区聚焦缩放。',
    },
    aliases: ['keyboard zooms into selection', 'zoom selection', '键盘缩放选区'],
  },
  {
    command: 'toggle-figma-snap-geometry',
    key: 'figmaSnapToGeometry',
    section: 'canvas',
    testId: 'figma-snap-to-geometry',
    inPreferencesMenu: true,
    label: { en: 'Snap to geometry', 'zh-CN': '吸附到几何顶点' },
    help: {
      en: 'Snap vector points and anchors to nearby vertices, corners, and shape centers.',
      'zh-CN': '编辑矢量点时自动吸附到附近图形的顶点、角点与中心点。',
    },
    aliases: ['snap to geometry', 'geometry snap', '吸附几何', '几何吸附'],
  },
  {
    command: 'toggle-figma-snap-objects',
    key: 'figmaSnapToObjects',
    section: 'canvas',
    testId: 'figma-snap-to-objects',
    inPreferencesMenu: true,
    label: { en: 'Snap to objects', 'zh-CN': '吸附到对象' },
    help: {
      en: 'Snap dragged or resized layers to sibling edges, centers, and spacing smart guides.',
      'zh-CN': '拖拽移动或缩放图层时自动吸附到其他对象的边缘、中心与等距参考线。',
    },
    aliases: ['snap to objects', 'object snap', 'smart guides', '吸附对象', '对象吸附'],
  },
  {
    command: 'toggle-figma-highlight-hover',
    key: 'figmaHighlightLayersOnHover',
    section: 'canvas',
    testId: 'figma-highlight-layers-hover',
    inPreferencesMenu: true,
    label: { en: 'Highlight layers on hover', 'zh-CN': '悬停高亮图层' },
    help: {
      en: 'Show a subtle outline around layers under the pointer on the canvas.',
      'zh-CN': '指针悬停在画布图层上时显示图层高亮轮廓。',
    },
    aliases: ['highlight layers on hover', 'hover highlight', '悬停高亮'],
  },
  {
    command: 'toggle-figma-show-dimensions',
    key: 'figmaShowDimensionsOnObjects',
    section: 'canvas',
    testId: 'figma-show-dimensions-objects',
    inPreferencesMenu: true,
    label: { en: 'Show dimensions on objects', 'zh-CN': '在对象上显示尺寸' },
    help: {
      en: 'Show the blue width × height pill below selected objects on the canvas.',
      'zh-CN': '在画布选中对象底部显示蓝色宽高尺寸胶囊。',
    },
    aliases: ['show dimensions on objects', 'size pill', 'dimension badge', '显示尺寸', '尺寸胶囊'],
  },
  {
    command: 'toggle-figma-hide-ui-changes',
    key: 'figmaHideCanvasUiDuringChanges',
    section: 'canvas',
    testId: 'figma-hide-canvas-ui-changes',
    inPreferencesMenu: true,
    label: { en: 'Hide canvas UI during changes', 'zh-CN': '更改期间隐藏画布界面' },
    help: {
      en: 'Temporarily hide selection outlines and transform handles while dragging or scrubbing values.',
      'zh-CN': '拖拽图层或实时调节属性值期间自动隐藏选框与变换手柄。',
    },
    aliases: ['hide canvas ui during changes', 'hide handles', '隐藏画布界面', '隐藏选框'],
  },
  {
    command: 'toggle-figma-rename-duplicates',
    key: 'figmaRenameDuplicatedLayers',
    section: 'editing',
    testId: 'figma-rename-duplicated-layers',
    inPreferencesMenu: true,
    label: { en: 'Rename duplicated layers', 'zh-CN': '复制图层时自动重命名' },
    help: {
      en: 'Increment or append a copy suffix when duplicating layers.',
      'zh-CN': '再制图层时自动递增编号或添加副本后缀。',
    },
    aliases: ['rename duplicated layers', 'duplicate rename', '复制重命名'],
  },
  {
    command: 'toggle-figma-flip-resizing',
    key: 'figmaFlipObjectsWhileResizing',
    section: 'editing',
    testId: 'figma-flip-objects-resizing',
    inPreferencesMenu: true,
    label: { en: 'Flip objects while resizing', 'zh-CN': '调整大小时允许翻转对象' },
    help: {
      en: 'Mirror a layer automatically when dragging a resize handle past the opposite edge.',
      'zh-CN': '拖拽缩放手柄越过对侧边缘时自动翻转镜像该对象。',
    },
    aliases: ['flip objects while resizing', 'resize flip', '调整大小翻转', '缩放翻转'],
  },
  {
    command: 'toggle-figma-smart-quotes',
    key: 'figmaSmartQuotes',
    section: 'editing',
    testId: 'figma-smart-quotes',
    inPreferencesMenu: true,
    label: { en: 'Use smart quotes / symbols', 'zh-CN': '使用智能引号与符号' },
    help: {
      en: 'Convert straight quotes, double hyphens (--), and triple dots (...) to typographic symbols while typing.',
      'zh-CN': '编辑文本时自动将直引号、双连字符（--）与三连点（...）替换为排版符号。',
    },
    aliases: ['smart quotes', 'smart symbols', 'typographic quotes', '智能引号', '智能符号'],
  },
  {
    command: 'toggle-figma-number-opacity',
    key: 'figmaUseNumberKeysForOpacity',
    section: 'editing',
    testId: 'figma-number-keys-opacity',
    inPreferencesMenu: true,
    label: { en: 'Use number keys for opacity', 'zh-CN': '使用数字键调节不透明度' },
    help: {
      en: 'Press 0–9 on the canvas to set selected layer opacity directly.',
      'zh-CN': '在画布上按数字键 0–9 直接调整所选图层的不透明度。',
    },
    aliases: ['number keys for opacity', 'opacity digits', '数字键不透明度'],
  },
  {
    command: 'toggle-figma-old-outlines-shortcut',
    key: 'figmaOldShortcutsForOutlines',
    section: 'editing',
    testId: 'figma-old-shortcuts-outlines',
    inPreferencesMenu: true,
    label: { en: 'Use old shortcuts for Outlines', 'zh-CN': '使用旧版轮廓视图快捷键' },
    help: {
      en: 'Disable Shift+O for Outlines and use legacy Cmd/Ctrl+Y and Ctrl+Shift+3 shortcuts instead.',
      'zh-CN': '停用 ⇧O 轮廓快捷键，改用旧版 ⌘Y / ⌃⇧3 切换轮廓视图。',
    },
    aliases: ['old shortcuts for outlines', 'outlines shortcut', '旧版轮廓快捷键'],
  },
  {
    command: 'toggle-figma-arrow-rotate',
    key: 'figmaRotateLayersWithArrowKeys',
    section: 'editing',
    testId: 'figma-rotate-layers-arrows',
    inPreferencesMenu: true,
    label: { en: 'Use ⌘⌥↑/↓ to rotate layers', 'zh-CN': '使用 ⌘⌥↑/↓ 旋转图层' },
    help: {
      en: 'Rotate selected layers by 1° with Cmd/Ctrl+Alt+Up/Down (hold Shift for 15° steps).',
      'zh-CN': '开启后可通过 ⌘⌥↑/↓（按住 Shift 为 15°）旋转所选图层。',
    },
    aliases: ['rotate layers with arrow keys', 'arrow rotate', '旋转图层快捷键', '方向键旋转'],
  },
  {
    command: 'toggle-minimize-left-nav',
    key: 'figmaMinimizeLeftNav',
    section: 'view',
    testId: 'figma-minimize-left-nav',
    inPreferencesMenu: false,
    label: { en: 'Minimize left navigation bar', 'zh-CN': '最小化左侧导航栏' },
    help: {
      en: 'Collapse the left Layers/Assets rail into a compact navigation bar.',
      'zh-CN': '将左侧图层与资源导航栏折叠为精简模式。',
    },
    aliases: ['minimize left navigation bar', 'minimize sidebar', '最小化左侧导航栏', '精简左侧栏'],
  },
  {
    command: 'toggle-spell-check',
    key: 'figmaSpellCheck',
    section: 'text',
    testId: 'figma-spell-check',
    inPreferencesMenu: false,
    label: { en: 'Spell check', 'zh-CN': '拼写检查' },
    help: {
      en: 'Enable local system spell checking while editing text layers.',
      'zh-CN': '在编辑文本图层时启用系统本地离线拼写检查。',
    },
    aliases: ['spell check', 'spellcheck', 'spelling', '拼写检查', '拼写'],
  },
])

const META_BY_COMMAND = new Map<string, FigmaPreferenceMeta>(
  FIGMA_PREFERENCE_ITEMS.map(item => [item.command, item]),
)

const TOGGLE_NOTICE_COPY: Record<InterfaceLocale, { enabled: (label: string) => string; disabled: (label: string) => string }> = {
  en: {
    enabled: label => `${label} enabled`,
    disabled: label => `${label} disabled`,
  },
  'zh-CN': {
    enabled: label => `已开启“${label}”`,
    disabled: label => `已关闭“${label}”`,
  },
}

export function isFigmaPreferenceToggleCommand(command: string): command is FigmaPreferenceToggleCommand {
  return (FIGMA_PREFERENCE_TOGGLE_COMMANDS as readonly string[]).includes(command)
}

export function figmaPreferenceMeta(command: string): FigmaPreferenceMeta | undefined {
  return META_BY_COMMAND.get(command)
}

export function dispatchFigmaPreferenceCommand(editor: Editor, command: FigmaPreferenceToggleCommand): boolean {
  const meta = META_BY_COMMAND.get(command)
  if (!meta) return false
  const prefs = interfacePreference.getSnapshot()
  if (prefs.uiMode !== 'figma') return false
  if (editor.interactionActive || editor.state.busy) return true
  const next = !prefs[meta.key]
  interfacePreference.set({ [meta.key]: next } as Partial<InterfacePreferences>)
  const notice = TOGGLE_NOTICE_COPY[prefs.locale][next ? 'enabled' : 'disabled'](meta.label[prefs.locale])
  editor.notify(notice, { key: 'figmaPreferenceToggled', preference: meta.key, labelEn: meta.label.en, enabled: next })
  return true
}

export function isZoomInverted(prefs: Pick<InterfacePreferences, 'uiMode' | 'sketchInvertScroll' | 'figmaInvertZoomDirection'>): boolean {
  return prefs.uiMode === 'sketch' ? prefs.sketchInvertScroll : prefs.figmaInvertZoomDirection
}

export function isKeyboardZoomIntoSelection(prefs: Pick<InterfacePreferences, 'uiMode' | 'sketchZoomSelection' | 'figmaKeyboardZoomsIntoSelection'>, command: 'zoom-in' | 'zoom-out' | 'zoom-100'): boolean {
  if (prefs.uiMode === 'sketch') return prefs.sketchZoomSelection && command === 'zoom-in'
  return prefs.figmaKeyboardZoomsIntoSelection
}

export function shouldRenameDuplicatedLayers(prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaRenameDuplicatedLayers'>, sketchRenameDuplicates: boolean): boolean {
  return prefs.uiMode === 'sketch' ? sketchRenameDuplicates : prefs.figmaRenameDuplicatedLayers
}

export function isGeometrySnapEnabled(snap: boolean, prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaSnapToGeometry'>): boolean {
  return snap && (prefs.uiMode !== 'figma' || prefs.figmaSnapToGeometry)
}

export function isObjectSnapEnabled(snap: boolean, prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaSnapToObjects'>): boolean {
  return snap && (prefs.uiMode !== 'figma' || prefs.figmaSnapToObjects)
}

export function allowResizeFlip(prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaFlipObjectsWhileResizing'>): boolean {
  return prefs.uiMode !== 'figma' || prefs.figmaFlipObjectsWhileResizing
}

export function isHoverHighlightSuppressed(prefs: Pick<InterfacePreferences, 'uiMode' | 'sketchHighlights' | 'figmaHighlightLayersOnHover'>): boolean {
  return prefs.uiMode === 'sketch' ? !prefs.sketchHighlights : !prefs.figmaHighlightLayersOnHover
}

export function shouldShowObjectDimensions(prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaShowDimensionsOnObjects'>): boolean {
  return prefs.uiMode !== 'figma' || prefs.figmaShowDimensionsOnObjects
}

export function shouldHideCanvasUiDuringChanges(
  prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaHideCanvasUiDuringChanges'>,
  liveTransformKind: string | undefined,
  propertyPreviewActive: boolean,
): boolean {
  return prefs.uiMode === 'figma' && prefs.figmaHideCanvasUiDuringChanges && (Boolean(liveTransformKind) || propertyPreviewActive)
}

export function useNumberKeysForOpacity(prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaUseNumberKeysForOpacity'>): boolean {
  return prefs.uiMode !== 'figma' || prefs.figmaUseNumberKeysForOpacity
}

export function usesOldOutlineShortcuts(prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaOldShortcutsForOutlines'>): boolean {
  return prefs.uiMode === 'figma' && prefs.figmaOldShortcutsForOutlines
}

export function usesArrowKeysToRotate(prefs: Pick<InterfacePreferences, 'uiMode' | 'figmaRotateLayersWithArrowKeys'>): boolean {
  return prefs.uiMode === 'figma' && prefs.figmaRotateLayersWithArrowKeys
}
