import { canDetachSketchSymbols } from './sketch-detach'
import { applySharedStyleInDraft, detachSharedStyleFieldInDraft, supportsLayoutGridStyle } from './shared-style-apply'
import { variableVisibleForBinding } from './variable-editing'
import { requestFindColor } from './sketch-find-color'
import { resourceLimits } from './resource-budget'
import { alignSelection } from './alignment-availability'
import { canvasCommandEnglish, canvasCommandLabel, canvasPhrase, canvasText } from './canvas-interface-messages'
import { booleanOperationLabel } from './property-interface-messages'
import { canvasMenuItems, lockedSelectionIds, sketchCommandLabel, sketchSelectionCommands } from './canvas-menu-model'
import { SelectionCommandError, selectionCommandAdmission } from './commands/selection-command'
import { prepareLayoutRemove } from './commands/layout-command'
import { localizeSelectionError } from './selection-error-messages'
import { ActionSource } from './canvas-action-diagnostics'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { lastBatchRenameFormat } from './batch-rename-session'
import { isChromeCommand, runChromeCommand } from './chrome-commands'
import type { Editor, Tool } from './engine'
import { realPages } from './fig-document'
import { isProtectedPage } from './protected-node'
import { interfacePreference, type InterfaceLocale, type UiMode } from './interface-preference'
import { autoLinkLabel } from './sketch-auto-link'
import { sketchToolbarSupportsTool } from './interface-layout'
import { selectTopLevelCanvasIds } from './canvas-workflow-shortcuts'
import { canMakeSketchGrid } from './sketch-make-grid'
import { isTypographyCommand } from './sketch-typography'
import { selectedPaintSwap } from './sketch-paint-commands'
import { container, effect, paint, stroke, type DesignNode, type Effect } from './model'
import { strokeHasInk } from './stroke-ink'
import { createGlassEffect, prepareGlassFill } from './GlassEffectPanel'
import { canAddSketchEffect } from './blur-settings'
import { requestOpenPlugins, requestOpenWidgetCatalog, type PluginDevAction } from './plugins/open-plugins'
import { selectAllWidgets } from './plugins/widgets'
import { componentSourceId, containingSymbolId } from './component-navigation'
import { sendSelection } from './sketch-send'
import { pageMoveRoots } from './layer-drop'
import { navigateSelection } from './selection-hierarchy'
import { commandRecentRank, recordCommandSearchUse } from './command-recent'
import { canCloseSelectionPath, canJoinSelectionPaths, canReverseSelectionOrder, canReverseSelectionPath } from './sketch-path-commands'
import { canFlattenSelectionToBitmap, canSketchConvertToOutlines } from './sketch-flatten-bitmap'
import { canEditBitmapSelection, canResizeBitmapToOriginalSize } from './bitmap-pixel-edit'
import { canRotateCopies } from './sketch-rotate-copies'
import { canConvertToHotspot, canRemovePrototypeLinks, canSetPrototypeStart, sketchPreviewStart, sketchWireSources } from './sketch-prototype-actions'
import { canFitFrameContents, editableFrameCrop } from './selection-properties'
import { isSketchSelectivePasteCommand, sketchSelectivePasteCommandIds, sketchSelectivePasteSpecs } from './sketch-selective-paste'
import {
  canReduceFileSize,
  canReduceImageSize,
  canRemoveImageBackground,
  canReplaceImageLayer,
  canReplaceImageWithFill,
  canTrimImageTransparency,
  isSketchImageCommand,
} from './sketch-image-commands'
import { canApplyMaskImage } from './sketch-mask-actions'
import { isSketchSharedStyleCommand, sketchSharedStyleMenuState } from './sketch-text-style'
import { canEditSketchCorners, isSketchCornerCommand, sketchCornerCommandIds, sketchCornerSpecs } from './sketch-corner-commands'
import { canAutoPinChild } from './layout-constraints'
import { canSizeToFill } from './sketch-sizing-commands'
import { canSetSketchThumbnail } from './sketch-thumbnail'
import { isSketchStackCommand, sketchStackMenuState } from './sketch-stack-commands'
import { commitPendingEdits } from './pending-edits'
import { componentSources } from './components'
import { formatShortcutCombo, shortcutBindingForCommand, shortcutBindings, shortcutContextForLayout, type ShortcutContext } from './shortcut-profiles'
import { sketchAssetComponentId, sketchComponentAction, sketchComponentActionLabel, sketchComponentEntries } from './sketch-variants'
import { canEditSketchPrototype, isSketchPrototypeEdit, sketchPrototypeMenuRows } from './sketch-prototype-menu'
import { canUseSketchFade, defaultSketchFade } from './sketch-shared-fade'
import { applySketchLayerStyle } from './sketch-layer-style'
import { insertSketchSharedStyle } from './sketch-style-insert'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import { sketchAssetDisabled, sketchLibraryDisabled, sketchSymbolDisabled } from './sketch-library-external'
import { requestSketchWorkspaceAction, type SketchWorkspaceAction } from './sketch-workspace-actions'
import { canSetSelectionFillRule } from './vector-fill-rule'
import { multiEditVariantsStatus } from './multi-edit-variants'
import { localizedToolCommands, toolForCommand, unavailableReason } from './tool-registry'
import { designImageAiMenuLabel, imageAiMenuReason, runDesignImageAiMenu, type DesignImageAiMenuAction } from './design-ai/image-ai-actions'
import {
  requestOpenDesignAssistant,
  requestSelectionAi,
  selectionAiLabel,
  selectionAiNeedsOptions,
  selectionAiReason,
  type SelectionAiAction,
} from './design-ai/selection-ai-actions'
import { annotationQueueLabel, openAnnotationQueue } from './design-ai/annotation-queue'
import { openSelectionAiOptions } from './design-ai/selection-ai-options-session'
import { openFirstDraft } from './design-ai/first-draft-session'
import { openLocalComponentSearch } from './design-ai/local-component-search'
import { componentVisualSearchAliases } from './design-ai/local-visual-search'
import { pluginMatchesLayout, type DeclaredPlugin } from './plugins/catalog'
import { canReplaceSketchSelection, replaceSketchSelection, replacementSelection, type SketchReplaceKind } from './sketch-replace-selection'
import { pinyinSearchVariants } from './pinyin-search'
import { appMenuLabel, buildAppMenuBarModel } from './app-menu-bar'
import { FIGMA_PREFERENCE_ITEMS } from './figma-preferences'
import { assetDescription } from './sketch-assets'
import type { SketchComponentCategory } from './sketch-component-categories'
import { hasActiveCodePreview } from './code-preview-session'
import { slotCommandReason, type SlotCommandId } from './component-slot-commands'
import { figmaObjectCommandReason, type FigmaObjectCommandId } from './figma-object-commands'

export { OPEN_PANEL_EVENT, requestOpenPanel, commandSearchText, commandSearchCopy, type CommandPanelTarget } from './command-search-copy'
import { commandSearchText, requestOpenPanel, type CommandPanelTarget } from './command-search-copy'

export type CommandSearchAction =
  | { kind: 'find-color' }
  | { kind: 'command'; command: EditorCommand }
  | { kind: 'insert-component'; id: string; session: number; page: string }
  | { kind: 'apply-style'; styleId: string }
  | { kind: 'bind-variable'; variableId: string }
  | { kind: 'place-template'; templateId: string }
  | { kind: 'align'; axis: 'x' | 'y'; mode: 'start' | 'center' | 'end' | 'distribute' }
  | { kind: 'geometry'; operation: 'union' | 'subtract' | 'intersect' | 'exclude' | 'divide' }
  | { kind: 'run-plugin'; grant: string; name: string; command?: string }
  | { kind: 'go-to-page'; pageId: string }
  | { kind: 'open-panel'; panel: CommandPanelTarget }
  | { kind: 'combine-variants' }
  | { kind: 'reset-instance' }
  | { kind: 'effect'; effectKind: 'shadow' | 'inner-shadow' | 'blur' | 'background-blur' | 'motion-blur' | 'fade' | 'glass' | 'clear' | 'pose' | 'perspective' }
  | { kind: 'paint'; target: 'fill' | 'stroke'; op: 'add' | 'clear' }
  | { kind: 'open-plugins'; grant?: string; view?: 'widgets'; devAction?: PluginDevAction }
  | { kind: 'select-all-widgets' }
  | { kind: 'sketch-action'; action: SketchWorkspaceAction }
  | { kind: 'toggle-sketch-prototyping' }
  | { kind: 'agent-open' }
  | { kind: 'annotation-queue' }
  | { kind: 'first-draft' }
  | { kind: 'local-visual-search' }
  | { kind: 'selection-ai'; action: SelectionAiAction }
  | { kind: 'image-ai'; action: DesignImageAiMenuAction }

export type CommandSearchTab = 'all' | 'assets' | 'plugins' | 'actions'

export function commandSearchTabForEntry(entry: Pick<CommandSearchEntry, 'action' | 'group'>): Exclude<CommandSearchTab, 'all'> {
  if (entry.action.kind === 'insert-component' || entry.action.kind === 'apply-style' || entry.action.kind === 'bind-variable' || entry.action.kind === 'place-template') return 'assets'
  if (entry.action.kind === 'run-plugin' || entry.action.kind === 'open-plugins' || entry.action.kind === 'select-all-widgets' || entry.group === 'plugins') return 'plugins'
  return 'actions'
}

const groupLabels: Readonly<Record<string, readonly [string, string]>> = {
  history: ['历史', 'History'], clipboard: ['剪贴板', 'Clipboard'], order: ['顺序', 'Order'],
  structure: ['结构', 'Structure'], layout: ['布局', 'Layout'], component: ['控件', 'Components'],
  visibility: ['可见性', 'Visibility'], transform: ['变换', 'Transform'], geometry: ['形状', 'Geometry'],
  naming: ['命名', 'Naming'], selection: ['选区', 'Selection'], view: ['视图', 'View'],
  text: ['文本', 'Text'],
  tools: ['工具', 'Tools'], arrange: ['排列', 'Arrange'], path: ['路径', 'Path'], prototype: ['原型', 'Prototype'],
  effects: ['效果', 'Effects'], style: ['样式', 'Style'], plugins: ['插件', 'Plugins'],
  edit: ['编辑', 'Edit'], typography: ['文字排版', 'Typography'],
  variables: ['变量', 'Variables'], templates: ['模板', 'Templates'],
  panels: ['面板', 'Panels'], pages: ['页面', 'Pages'], libraries: ['组件库', 'Libraries'], file: ['文件', 'File'],
  ai: ['AI 助手', 'AI assistant'],
}

export function commandSearchGroupLabel(group: string, locale: InterfaceLocale): string {
  const label = groupLabels[group]
  return label ? label[locale === 'en' ? 1 : 0] : group
}

const commandMenuPathCache = new Map<string, ReadonlyMap<string, readonly string[]>>()
function commandMenuPaths(mode: UiMode, locale: InterfaceLocale): ReadonlyMap<string, readonly string[]> {
  const key = `${mode}:${locale}`
  const cached = commandMenuPathCache.get(key)
  if (cached) return cached
  const paths = new Map<string, readonly string[]>()
  for (const menu of buildAppMenuBarModel(mode)) {
    const top = appMenuLabel(menu.label, locale)
    for (const item of menu.items) {
      if (item.type !== 'command' || paths.has(item.command)) continue
      paths.set(item.command, [
        top,
        ...(item.group ? [appMenuLabel(item.group, locale)] : []),
        appMenuLabel(item.label, locale),
      ])
    }
  }
  commandMenuPathCache.set(key, paths)
  return paths
}

export type CommandSearchAssetPreview = {
  category: SketchComponentCategory
  id: string
  name: string
}

export type CommandSearchEntry = {
  id: string
  label: string
  aliases: readonly string[]
  shortcut?: string
  combo?: string
  group: string
  disabled: boolean
  reason?: string
  detail?: string
  /** Localized top-level menu path, e.g. `['Edit', 'Copy']`. */
  menuPath?: readonly string[]
  /** Document asset shown as a row thumbnail and in the Sketch preview pane. */
  asset?: CommandSearchAssetPreview
  action: CommandSearchAction
  order: number
  /** Layout-specific tie-breaker on empty query after recent usage. */
  emptyRank?: number
}

const DEFAULT_EMPTY_RANK = 100

/** Native Figma 126 empty-query ordering: prioritize high-frequency editing,
 * layout, grouping, alignment, component, and creation commands (after Recents)
 * rather than letting AI actions or clipboard commands fill the initial viewport. */
const FIGMA_EMPTY_PRIORITY = new Map<string, number>([
  'auto-layout',
  'group',
  'frame-selection',
  'create-component',
  'tidy-selection',
  'align-x-start',
  'align-x-center',
  'align-y-center',
  'duplicate',
  'rename',
  'mask-selection',
  'flatten',
  'style-add-fill',
  'style-add-stroke',
  'effect-add-drop-shadow',
  'set-tool-frame',
  'set-tool-rectangle',
  'set-tool-text',
  'set-tool-ellipse',
  'set-tool-pen',
  'zoom-selection',
  'zoom-fit',
  'panel-variables',
  'panel-export',
].map((id, idx) => [id, idx]))

/** Native Sketch 2026 empty-query ordering: prioritize insert, asset, style,
 * color variable, template, and replace-style flows (after Recents) rather than
 * filling the first screen with clipboard commands. */
const SKETCH_EMPTY_PRIORITY = new Map<string, number>([
  'sketch-show-assets',
  'create-component',
  'sketch-insert-text-style',
  'sketch-insert-layer-style',
  'panel-variables',
  'sketch-insert-frame-template',
  'sketch-insert-graphic-template',
  'sketch-replace-layer-style',
  'sketch-replace-text-style',
  'sketch-replace-with-component',
  'sketch-replace-graphic-template',
  'sketch-find-color',
  'sketch-style-create',
  'style-add-fill',
  'style-add-border',
  'style-add-shadow',
  'set-tool-frame',
  'set-tool-rectangle',
  'set-tool-text',
  'set-tool-ellipse',
  'set-tool-pen',
  'auto-layout',
  'group',
  'tidy-selection',
  'align-x-center',
  'align-y-center',
  'rename',
  'sketch-add-library',
].map((id, idx) => [id, idx < 11 ? idx : idx + 4]))

function emptyQueryRank(mode: UiMode, id: string, action: CommandSearchAction): number {
  if (mode === 'sketch') {
    const direct = SKETCH_EMPTY_PRIORITY.get(id)
    if (direct !== undefined) return direct
    if (action.kind === 'insert-component') return 11
    if (action.kind === 'apply-style') return 12
    if (action.kind === 'bind-variable') return 13
    if (action.kind === 'place-template') return 14
    return DEFAULT_EMPTY_RANK
  }
  return FIGMA_EMPTY_PRIORITY.get(id) ?? DEFAULT_EMPTY_RANK
}

type Spec = { command: EditorCommand; layout?: UiMode; zh: string; en: string; group: string; aliases?: readonly string[] }

const catalog: readonly Spec[] = [
  { command: 'undo', zh: '撤销', en: 'Undo', group: 'history' },
  { command: 'redo', zh: '重做', en: 'Redo', group: 'history' },
  { command: 'copy', zh: '复制', en: 'Copy', group: 'clipboard' },
  { command: 'cut', zh: '剪切', en: 'Cut', group: 'clipboard' },
  { command: 'paste', zh: '粘贴', en: 'Paste', group: 'clipboard' },
  { command: 'paste-here', zh: '粘贴到此处', en: 'Paste here', group: 'clipboard' },
  { command: 'paste-in-place', zh: '粘贴到原位', en: 'Paste in place', group: 'clipboard' },
  { command: 'paste-to-replace', zh: '粘贴替换', en: 'Paste to replace', group: 'clipboard', aliases: ['paste and replace', '粘贴并替换'] },
  { command: 'paste-over-selection', zh: '覆盖粘贴（保留目标）', en: 'Paste over selection', group: 'clipboard' },
  { command: 'paste-as-rich-text', layout: 'sketch', zh: '粘贴为富文本', en: 'Paste as Rich Text', group: 'clipboard', aliases: ['rich text', '富文本'] },
  { command: 'duplicate', zh: '创建副本', en: 'Duplicate', group: 'clipboard', aliases: ['duplicate', '副本'] },
  { command: 'duplicate-without-interactions', layout: 'sketch', zh: '复制但不含交互', en: 'Duplicate Without Interactions', group: 'clipboard', aliases: ['duplicate without interactions', '不含交互'] },
  { command: 'make-grid', layout: 'sketch', zh: '制作网格', en: 'Make Grid', group: 'arrange' },
  { command: 'edit-selection', layout: 'sketch', zh: '进入编辑', en: 'Edit selection', group: 'structure' },
  { command: 'close-path', zh: '闭合路径', en: 'Close Path', group: 'path' },
  { command: 'join-paths', zh: '连接路径', en: 'Join', group: 'path', aliases: ['join paths'] },
  { command: 'reverse-order', zh: '反转路径方向', en: 'Reverse Path Direction', group: 'path', aliases: ['reverse order', '倒序', 'reverse path', '反转路径'] },
  { command: 'rotate-copies', layout: 'sketch', zh: '旋转副本', en: 'Rotate Copies', group: 'path', aliases: ['rotate copies', '旋转复制'] },
  { command: 'fill-rule-evenodd', zh: '填充规则：奇偶', en: 'Fill Rule: Even-Odd', group: 'path', aliases: ['evenodd', 'even-odd', '奇偶', '填充规则', 'fill rule', 'winding rule'] },
  { command: 'fill-rule-nonzero', zh: '填充规则：非零', en: 'Fill Rule: Non-Zero', group: 'path', aliases: ['nonzero', 'non-zero', '非零', '非零环绕', '填充规则', 'fill rule', 'winding rule'] },
  { command: 'convert-groups-to-frames', layout: 'sketch', zh: '将编组转换为画框…', en: 'Convert Groups to Frames…', group: 'structure', aliases: ['convert groups to frames', '转换为画框', '批量转换画框'] },
  { command: 'style-add-tint', layout: 'sketch', zh: '添加色调', en: 'Add Tint', group: 'style', aliases: ['色调', 'tint', 'add tint'] },
  { command: 'style-add-border', layout: 'sketch', zh: '添加边框', en: 'Add Border', group: 'style', aliases: ['描边', '边框', 'border', 'add border'] },
  { command: 'style-add-shadow', layout: 'sketch', zh: '添加阴影', en: 'Add Shadow', group: 'style', aliases: ['阴影', '投影', 'shadow', 'drop shadow'] },
  { command: 'style-add-inner-shadow', layout: 'sketch', zh: '添加内阴影', en: 'Add Inner Shadow', group: 'style', aliases: ['内阴影', 'inner shadow'] },
  { command: 'toggle-sketch-fills', layout: 'sketch', zh: '切换填充', en: 'Toggle Fills', group: 'style', aliases: ['toggle fills', '⇧F'] },
  { command: 'toggle-sketch-borders', layout: 'sketch', zh: '切换描边', en: 'Toggle Borders', group: 'style', aliases: ['toggle borders', '⇧B'] },
  { command: 'style-move-fills-to-tints', layout: 'sketch', zh: '将填充移至色调', en: 'Move Fills to Tints', group: 'style', aliases: ['move fills to tints', '色调', 'tint'] },
  { command: 'style-copy-fills-to-tints', layout: 'sketch', zh: '将填充复制到色调', en: 'Copy Fills to Tints', group: 'style', aliases: ['copy fills to tints', '色调', 'tint'] },
  { command: 'style-set-default-style', layout: 'sketch', zh: '设为默认样式', en: 'Set as Default Style', group: 'style', aliases: ['default style', '默认样式'] },
  { command: 'sketch-remove-unused-styles', layout: 'sketch', zh: '移除未使用的样式', en: 'Remove Unused Styles', group: 'style', aliases: ['未使用的样式', 'unused styles', '清理样式'] },
  { command: 'sketch-clip-content', layout: 'sketch', zh: '裁剪内容', en: 'Clip Content', group: 'layout', aliases: ['clip content', '裁剪'] },
  { command: 'auto-pin-selection', layout: 'sketch', zh: '自动固定', en: 'Auto Pin', group: 'layout', aliases: ['auto pin', 'auto-pin', 'auto pin selection', 'auto-pin selection', 'autopin', '自动固定选区', '自动固定选区约束', '固定', '钉扎'] },
  { command: 'auto-pin-contents', layout: 'sketch', zh: '自动固定内容', en: 'Auto Pin Contents', group: 'layout', aliases: ['auto pin contents', 'auto-pin contents', 'auto pin', 'auto-pin', 'autopin', '自动固定子图层', '自动固定内容约束', '固定', '钉扎'] },
  { command: 'pin-left', layout: 'sketch', zh: '固定到左侧', en: 'Pin to Left', group: 'layout', aliases: ['pin left', '固定', '钉扎'] },
  { command: 'pin-right', layout: 'sketch', zh: '固定到右侧', en: 'Pin to Right', group: 'layout', aliases: ['pin right', '固定', '钉扎'] },
  { command: 'pin-top', layout: 'sketch', zh: '固定到顶部', en: 'Pin to Top', group: 'layout', aliases: ['pin top', '固定', '钉扎'] },
  { command: 'pin-bottom', layout: 'sketch', zh: '固定到底部', en: 'Pin to Bottom', group: 'layout', aliases: ['pin bottom', '固定', '钉扎'] },
  { command: 'pin-all', layout: 'sketch', zh: '固定到全部', en: 'Pin to All', group: 'layout', aliases: ['pin all', '固定', '钉扎'] },
  { command: 'pin-none', layout: 'sketch', zh: '不固定', en: 'Pin to None', group: 'layout', aliases: ['pin none', '固定', '钉扎'] },
  { command: 'toggle-mask-outlines', layout: 'figma', zh: '蒙版轮廓', en: 'Mask outlines', group: 'view', aliases: ['mask outlines', 'show mask outlines', '显示蒙版轮廓'] },
  { command: 'accessibility-settings', zh: '无障碍设置', en: 'Accessibility settings', group: 'view', aliases: ['accessibility', 'screen reader', 'enhanced contrast', 'a11y', '屏幕阅读器', '增强对比', '辅助功能', '忽略文本快捷键'] },
  { command: 'nudge-amount', zh: '微移步长…', en: 'Nudge amount…', group: 'view', aliases: ['nudge', 'nudge amount', 'small nudge', 'big nudge', 'keyboard nudge', '微移', '微移步长', '键盘微移', '微移设置', '微调', '步长'] },
  { command: 'sketch-text-on-path', layout: 'sketch', zh: '路径上的文本', en: 'Text on Path', group: 'text', aliases: ['text on path', '路径文字', '附加到路径'] },
  { command: 'detach-text-on-path', zh: '从路径移除文本', en: 'Remove Text from Path', group: 'text', aliases: ['remove text from path', 'detach text path', '解除路径文本'] },
  { command: 'reset-pins', layout: 'sketch', zh: '重置固定', en: 'Reset Pins to Default', group: 'layout', aliases: ['reset pins', '固定', '钉扎'] },
  { command: 'sketch-width-fixed', layout: 'sketch', zh: '宽度：固定', en: 'Width: Fixed', group: 'layout', aliases: ['width fixed'] },
  { command: 'sketch-width-fit', layout: 'sketch', zh: '宽度：适应', en: 'Width: Fit', group: 'layout', aliases: ['width fit'] },
  { command: 'sketch-width-fill', layout: 'sketch', zh: '宽度：填充', en: 'Width: Fill', group: 'layout', aliases: ['width fill'] },
  { command: 'sketch-width-relative', layout: 'sketch', zh: '宽度：相对', en: 'Width: Relative', group: 'layout', aliases: ['width relative'] },
  { command: 'sketch-height-fixed', layout: 'sketch', zh: '高度：固定', en: 'Height: Fixed', group: 'layout', aliases: ['height fixed'] },
  { command: 'sketch-height-fit', layout: 'sketch', zh: '高度：适应', en: 'Height: Fit', group: 'layout', aliases: ['height fit'] },
  { command: 'sketch-height-fill', layout: 'sketch', zh: '高度：填充', en: 'Height: Fill', group: 'layout', aliases: ['height fill'] },
  { command: 'sketch-height-relative', layout: 'sketch', zh: '高度：相对', en: 'Height: Relative', group: 'layout', aliases: ['height relative'] },
  { command: 'sketch-create-interaction', layout: 'sketch', zh: '创建交互', en: 'Create Interaction', group: 'prototype' },
  ...sketchPrototypeMenuRows,
  { command: 'sketch-auto-link-right', layout: 'sketch', zh: '自动链接到右侧的画框', en: 'Auto Link to Right Frame', group: 'prototype' },
  { command: 'sketch-link-back', layout: 'sketch', zh: '链接到上一个画框', en: 'Link to Previous Frame', group: 'prototype' },
  { command: 'set-prototype-start', layout: 'sketch', zh: '将画框设为起点', en: 'Use Frame as Start Point', group: 'prototype', aliases: ['start point', '原型起点'] },
  { command: 'convert-to-hotspot', layout: 'sketch', zh: '转换为热区', en: 'Convert to Hotspot Layer', group: 'prototype', aliases: ['hotspot', '热区'] },
  { command: 'remove-prototype-links', layout: 'sketch', zh: '移除所有交互', en: 'Remove All Interactions', group: 'prototype', aliases: ['remove all interactions', 'remove links', '移除所有交互', '移除原型链接'] },
  { command: 'select-containing-symbol', layout: 'sketch', zh: '选择包含的组件', en: 'Select Containing Component', group: 'selection' },
  { command: 'fit-pixel-bounds', layout: 'sketch', zh: '使边界贴合像素', en: 'Fit to pixel bounds', group: 'transform' },
  { command: 'round-to-pixel', zh: '舍入到像素', en: 'Round to pixel', group: 'transform' },
  { command: 'pack-horizontal', zh: '水平紧贴排列', en: 'Pack horizontal', group: 'layout', aliases: ['pack horizontal'] },
  { command: 'pack-vertical', zh: '垂直紧贴排列', en: 'Pack vertical', group: 'layout', aliases: ['pack vertical'] },
  { command: 'distribute-left', zh: '按左边缘分布', en: 'Distribute left', group: 'layout' },
  { command: 'distribute-horizontal-centers', zh: '按水平中心分布', en: 'Distribute horizontal centers', group: 'layout' },
  { command: 'distribute-right', zh: '按右边缘分布', en: 'Distribute right', group: 'layout' },
  { command: 'distribute-top', zh: '按顶边缘分布', en: 'Distribute top', group: 'layout' },
  { command: 'distribute-vertical-centers', zh: '按垂直中心分布', en: 'Distribute vertical centers', group: 'layout' },
  { command: 'distribute-bottom', zh: '按底边缘分布', en: 'Distribute bottom', group: 'layout' },
  { command: 'select-none', zh: '取消选择', en: 'Select none', group: 'selection' },
  { command: 'select-variant', zh: '选择同一变体', en: 'Select all with same variant', group: 'selection', aliases: ['same variant'] },
  { command: 'copy-as-text', zh: '复制为文本', en: 'Copy as text', group: 'clipboard' },
  { command: 'set-default-properties', layout: 'figma', zh: '设为默认属性', en: 'Set default properties', group: 'style' },
  { command: 'convert-frame', layout: 'figma', zh: '转换为画框', en: 'Convert to frame', group: 'structure' },
  { command: 'convert-group', layout: 'figma', zh: '转换为编组', en: 'Convert to group', group: 'structure' },
  { command: 'toggle-aspect-ratio-lock', layout: 'figma', zh: '锁定 / 解锁宽高比', en: 'Lock/unlock aspect ratio', group: 'layout' },
  { command: 'hide-other-layers', layout: 'figma', zh: '隐藏其他图层', en: 'Hide other layers', group: 'view' },
  { command: 'toggle-show-slices', zh: '显示切片', en: 'Show slices', group: 'view' },
  { command: 'toggle-frame-outlines', layout: 'figma', zh: '画框轮廓', en: 'Frame outlines', group: 'view' },
  { command: 'toggle-keep-tool-selected', layout: 'figma', zh: '使用后保持创建工具选中', en: 'Keep tool selected after use', group: 'view', aliases: ['keep tool selected', 'preferences', '偏好设置'] },
  { command: 'toggle-right-click-pan', layout: 'figma', zh: '右键拖拽平移画布', en: 'Right-click and drag to pan', group: 'view', aliases: ['right click pan', 'preferences', '偏好设置'] },
  ...FIGMA_PREFERENCE_ITEMS
    .filter(item => item.command !== 'toggle-keep-tool-selected' && item.command !== 'toggle-right-click-pan')
    .map((item): Spec => ({
      command: item.command,
      layout: 'figma',
      zh: item.label['zh-CN'],
      en: item.label.en,
      group: item.section === 'text' ? 'text' : 'view',
      aliases: [...item.aliases, 'preferences', '偏好设置'],
    })),
  { command: 'toggle-outline-hidden-layers', layout: 'figma', zh: '轮廓包含隐藏图层', en: 'Include hidden layers in outlines', group: 'view', aliases: ['outlines', 'include hidden layers', '轮廓', '隐藏图层'] },
  { command: 'toggle-outline-object-bounds', layout: 'figma', zh: '轮廓包含对象边界', en: 'Include object bounds in outlines', group: 'view', aliases: ['outlines', 'include object bounds', 'object bounds', '轮廓', '对象边界'] },
  { command: 'show-layers-panel', layout: 'figma', zh: '打开图层面板', en: 'Open Layers Panel', group: 'panels', aliases: ['layers panel', 'open layers', '图层面板'] },
  { command: 'show-assets-panel', layout: 'figma', zh: '打开资源面板', en: 'Open Assets Panel', group: 'panels', aliases: ['assets panel', 'open assets', '资源面板', '资产面板'] },
  { command: 'show-design-panel', layout: 'figma', zh: '打开设计面板', en: 'Open Design Panel', group: 'panels', aliases: ['design panel', 'open design', '设计面板'] },
  { command: 'show-prototype-panel', layout: 'figma', zh: '打开原型面板', en: 'Open Prototype Panel', group: 'panels', aliases: ['prototype panel', 'open prototype', '原型面板'] },
  { command: 'toggle-variables-panel', layout: 'figma', zh: '切换变量面板', en: 'Toggle Variables', group: 'panels', aliases: ['variables', 'toggle variables', '变量', '变量面板'] },
  { command: 'toggle-memory-usage', layout: 'figma', zh: '内存占用', en: 'Memory usage', group: 'view', aliases: ['memory', 'memory usage', '内存', '内存占用', '内存诊断'] },
  { command: 'find-next', layout: 'figma', zh: '查找下一个', en: 'Find next', group: 'edit', aliases: ['find next', 'next match', '查找下一个', '下一个'] },
  { command: 'find-previous', layout: 'figma', zh: '查找上一个', en: 'Find previous', group: 'edit', aliases: ['find previous', 'previous match', '查找上一个', '上一个'] },
  { command: 'copy-as-css-all', layout: 'figma', zh: '复制为 CSS（全部图层）', en: 'Copy as CSS (all layers)', group: 'clipboard', aliases: ['css all layers', 'copy as css all', '全部图层 CSS', '复制全部 CSS'] },
  { command: 'copy-as-animated-svg', layout: 'figma', zh: '复制为动态 SVG', en: 'Copy as Animated SVG', group: 'clipboard', aliases: ['animated svg', 'smil', 'svg animation', '动态 SVG', '动效 SVG'] },
  { command: 'increase-text-indentation', layout: 'figma', zh: '增加缩进', en: 'Increase indentation', group: 'text', aliases: ['indent', 'increase indentation', 'text indent', '缩进', '增加缩进'] },
  { command: 'decrease-text-indentation', layout: 'figma', zh: '减少缩进', en: 'Decrease indentation', group: 'text', aliases: ['outdent', 'decrease indentation', 'unindent', 'text indent', '缩进', '减少缩进'] },
  { command: 'swap-fills-and-strokes', zh: '交换填充和描边', en: 'Swap fill and stroke', group: 'style', aliases: ['Swap Fills and Borders', 'swap fills and borders', '交换填充和边框', '⇧X'] },
  { command: 'delete', zh: '删除', en: 'Delete', group: 'clipboard' },
  { command: 'copy-properties', zh: '复制属性', en: 'Copy properties', group: 'clipboard', aliases: ['copy style', '拷贝样式', '拷贝属性'] },
  { command: 'sketch-copy-layer-id', layout: 'sketch', zh: '拷贝图层 ID', en: 'Copy Layer ID', group: 'plugins', aliases: ['copy layer id', 'layer id', 'id', '图层 id', '图层id', '拷贝图层 id'] },
  { command: 'paste-properties', zh: '粘贴属性', en: 'Paste properties', group: 'clipboard', aliases: ['paste style', '粘贴样式'] },
  { command: 'paste-properties-no-corners', layout: 'sketch', zh: '粘贴样式而不保留角', en: 'Paste Style without Corners', group: 'clipboard', aliases: ['paste style without corners', '粘贴样式不含圆角', '粘贴样式不保留角'] },
  ...sketchSelectivePasteCommandIds.map((command): Spec => ({
    command,
    layout: 'sketch',
    zh: sketchSelectivePasteSpecs[command].zh,
    en: sketchSelectivePasteSpecs[command].en,
    group: 'clipboard',
  })),
  { command: 'sketch-image-replace', layout: 'sketch', zh: '替换图像…', en: 'Replace Image…', group: 'geometry', aliases: ['replace image', '替换…'] },
  { command: 'sketch-image-remove-bg-people', layout: 'sketch', zh: '从人物移除背景', en: 'Remove Background from People', group: 'geometry', aliases: ['remove background people', '抠图', '人像抠图'] },
  { command: 'sketch-image-remove-bg-object', layout: 'sketch', zh: '从对象移除背景', en: 'Remove Background from Object', group: 'geometry', aliases: ['remove background object', '抠图', '对象抠图'] },
  { command: 'sketch-image-trim-transparency', layout: 'sketch', zh: '裁剪透明区域', en: 'Trim Transparency', group: 'geometry', aliases: ['trim transparency', '裁切透明'] },
  { command: 'sketch-image-reduce-size', layout: 'sketch', zh: '减小图像大小…', en: 'Reduce Image Size…', group: 'geometry', aliases: ['reduce image size', '压缩图片'] },
  { command: 'sketch-image-replace-with-fill', layout: 'sketch', zh: '将图像替换为填充', en: 'Replace Image with Fill', group: 'geometry', aliases: ['replace image with fill', '图像填充'] },
  { command: 'sketch-reduce-file-size', layout: 'sketch', zh: '减小文件大小…', en: 'Reduce File Size…', group: 'view', aliases: ['reduce file size', '压缩文件'] },
  { command: 'sketch-style-create', layout: 'sketch', zh: '创建样式', en: 'Create Style', group: 'style', aliases: ['create shared style', 'create text style', 'create layer style'] },
  { command: 'sketch-style-rename', layout: 'sketch', zh: '重命名样式', en: 'Rename Style', group: 'style', aliases: ['rename style', 'rename shared style', '重命名共享样式'] },
  { command: 'sketch-style-detach', layout: 'sketch', zh: '取消样式链接', en: 'Detach from Style', group: 'style', aliases: ['detach style', '解除样式'] },
  { command: 'sketch-style-update', layout: 'sketch', zh: '更新样式', en: 'Update Style', group: 'style', aliases: ['update shared style'] },
  { command: 'sketch-style-reset', layout: 'sketch', zh: '重置覆盖项', en: 'Reset Overrides', group: 'style', aliases: ['reset style', '重置样式'] },
  { command: 'sketch-style-unlink', layout: 'sketch', zh: '取消库链接', en: 'Unlink from Library', group: 'style', aliases: ['unlink library'] },
  { command: 'sketch-style-unlink-update', layout: 'sketch', zh: '取消链接并更新样式', en: 'Unlink and Update Style', group: 'style' },
  { command: 'sketch-style-include-corners', layout: 'sketch', zh: '包含圆角', en: 'Include Corners', group: 'style', aliases: ['shared style corners'] },
  { command: 'sketch-style-include-color', layout: 'sketch', zh: '包括颜色', en: 'Include Color', group: 'style', aliases: ['text style color'] },
  { command: 'sketch-style-include-alignment', layout: 'sketch', zh: '包括对齐', en: 'Include Alignment', group: 'style', aliases: ['text style alignment'] },
  { command: 'sketch-style-select-layers', layout: 'sketch', zh: '选择使用此样式的图层', en: 'Select Layers Using Style', group: 'style' },
  { command: 'sketch-style-open-assets', layout: 'sketch', zh: '在资源视图中打开', en: 'Open in Assets View', group: 'style', aliases: ['open in components view'] },
  { command: 'sketch-replace-layer-style', layout: 'sketch', zh: '替换图层样式…', en: 'Replace Layer Style…', group: 'style', aliases: ['replace layer style', 'replace style', '替换图层样式', '替换样式'] },
  { command: 'sketch-replace-text-style', layout: 'sketch', zh: '替换文字样式…', en: 'Replace Text Style…', group: 'style', aliases: ['replace text style', 'replace style', '替换文字样式', '替换字符样式', '替换样式'] },
  { command: 'sketch-replace-with-component', layout: 'sketch', zh: '替换组件…', en: 'Replace Component…', group: 'component', aliases: ['replace component', 'replace symbol', '替换组件', '替换符号'] },
  ...sketchCornerCommandIds.map((command): Spec => ({
    command,
    layout: 'sketch',
    zh: `圆角：${sketchCornerSpecs[command].zh}`,
    en: `Corners: ${sketchCornerSpecs[command].en}`,
    group: 'geometry',
    aliases: ['corners', '圆角', sketchCornerSpecs[command].zh, sketchCornerSpecs[command].en],
  })),
  { command: 'size-to-fill', layout: 'sketch', zh: '调整为填充', en: 'Size to Fill', group: 'layout', aliases: ['size to fill', '填满父级'] },
  { command: 'size-to-fill-width', layout: 'sketch', zh: '宽度调整为填充', en: 'Width: Size to Fill', group: 'layout', aliases: ['width size to fill'] },
  { command: 'size-to-fill-height', layout: 'sketch', zh: '高度调整为填充', en: 'Height: Size to Fill', group: 'layout', aliases: ['height size to fill'] },
  { command: 'fit-frame-width', layout: 'sketch', zh: '宽度调整为适应内容', en: 'Width: Size to Fit', group: 'layout', aliases: ['width size to fit'] },
  { command: 'fit-frame-height', layout: 'sketch', zh: '高度调整为适应内容', en: 'Height: Size to Fit', group: 'layout', aliases: ['height size to fit'] },
  { command: 'sketch-stack-cross-stretch', layout: 'sketch', zh: '层叠交叉轴：拉伸', en: 'Stack Cross Alignment: Stretch', group: 'layout', aliases: ['stretch', '交叉轴拉伸'] },
  { command: 'sketch-stack-wrap', layout: 'sketch', zh: '层叠换行', en: 'Stack Wrap', group: 'layout', aliases: ['wrap', '自动换行'] },
  { command: 'sketch-stack-wrap-start', layout: 'sketch', zh: '层叠换行对齐：起始', en: 'Stack Wrap Alignment: Start', group: 'layout' },
  { command: 'sketch-stack-wrap-center', layout: 'sketch', zh: '层叠换行对齐：居中', en: 'Stack Wrap Alignment: Center', group: 'layout' },
  { command: 'sketch-stack-wrap-end', layout: 'sketch', zh: '层叠换行对齐：末尾', en: 'Stack Wrap Alignment: End', group: 'layout' },
  { command: 'sketch-stack-wrap-between', layout: 'sketch', zh: '层叠换行对齐：两端对齐', en: 'Stack Wrap Alignment: Space Between', group: 'layout' },
  { command: 'sketch-stack-wrap-evenly', layout: 'sketch', zh: '层叠换行对齐：均匀分布', en: 'Stack Wrap Alignment: Space Evenly', group: 'layout' },
  { command: 'sketch-stack-wrap-around', layout: 'sketch', zh: '层叠换行对齐：环绕分布', en: 'Stack Wrap Alignment: Space Around', group: 'layout' },
  { command: 'sketch-stack-include-borders', layout: 'sketch', zh: '层叠包含边框', en: 'Stack Include Borders', group: 'layout', aliases: ['include borders'] },
  { command: 'sketch-stack-layering-first', layout: 'sketch', zh: '层叠层级：首个置顶', en: 'Stack Layering: First on top', group: 'layout', aliases: ['first on top'] },
  { command: 'sketch-stack-layering-last', layout: 'sketch', zh: '层叠层级：末个置顶', en: 'Stack Layering: Last on top', group: 'layout', aliases: ['last on top'] },
  { command: 'sketch-set-thumbnail', layout: 'sketch', zh: '设为文档缩略图', en: 'Set as Thumbnail', group: 'structure', aliases: ['set as thumbnail', 'thumbnail', '缩略图'] },
  { command: 'copy-fills', layout: 'figma', zh: '复制填充', en: 'Copy fills', group: 'clipboard' },
  { command: 'copy-strokes', layout: 'figma', zh: '复制描边', en: 'Copy strokes', group: 'clipboard' },
  { command: 'copy-effects', layout: 'figma', zh: '复制效果', en: 'Copy effects', group: 'clipboard' },
  { command: 'copy-as-png', zh: '复制为 PNG', en: 'Copy as PNG', group: 'clipboard' },
  { command: 'copy-as-svg', zh: '复制为 SVG', en: 'Copy as SVG', group: 'clipboard' },
  { command: 'copy-as-css', zh: '复制为 CSS', en: 'Copy as CSS', group: 'clipboard', aliases: ['css', '复制 CSS', 'Copy CSS', '导出 CSS'] },
  { command: 'copy-as-html', zh: '复制为 HTML', en: 'Copy as HTML', group: 'clipboard', aliases: ['html', 'css', '复制 HTML', 'Copy HTML', '导出 HTML'] },
  { command: 'copy-as-tailwind', zh: '复制 Tailwind CSS', en: 'Copy Tailwind CSS', group: 'clipboard', aliases: ['tailwind', 'tailwind css', 'tailwindcss', '复制 Tailwind', 'Copy Tailwind', '导出 Tailwind', 'Copy Tailwind HTML'] },
  { command: 'copy-as-swiftui', zh: '复制 SwiftUI 代码', en: 'Copy SwiftUI Code', group: 'clipboard', aliases: ['swiftui', 'swift', 'ios', '复制 SwiftUI', 'Copy SwiftUI'] },
  { command: 'copy-as-compose', zh: '复制 Jetpack Compose 代码', en: 'Copy Jetpack Compose Code', group: 'clipboard', aliases: ['compose', 'jetpack compose', 'android', '复制 Compose', 'Copy Compose'] },
  { command: 'copy-as-design-layers', zh: '复制为设计图层', en: 'Copy as Design Layers', group: 'clipboard', aliases: ['design layers', 'copy as design layers', 'code preview', 'point and edit', '复制为设计图层', '设计图层', '代码预览', '点选即改'] },
  { command: 'bring-to-front', zh: '置于顶层', en: 'Bring to front', group: 'order' },
  { command: 'bring-forward', zh: '向上一层', en: 'Bring forward', group: 'order' },
  { command: 'send-backward', zh: '向下一层', en: 'Send backward', group: 'order' },
  { command: 'send-to-back', zh: '置于底层', en: 'Send to back', group: 'order' },
  { command: 'sketch-send-to', layout: 'sketch', zh: '发送至页面或分区…', en: 'Send to Page or Section…', group: 'order' },
  { command: 'sketch-send-new-page', layout: 'sketch', zh: '发送至新建页面…', en: 'Send to New Page…', group: 'order' },
  { command: 'sketch-send-components', layout: 'sketch', zh: '发送至“组件”页面', en: 'Send to “Components” Page', group: 'order', aliases: ['Send to Symbols Page'] },
  { command: 'sketch-move-to-frame', layout: 'sketch', zh: '移到画框', en: 'Move to Frame', group: 'order' },
  { command: 'sketch-move-up', layout: 'sketch', zh: '移至父级', en: 'Move to Parent', group: 'order', aliases: ['move up', '上移', '上移一级', 'move to parent'] },
  { command: 'sketch-move-to-top', layout: 'sketch', zh: '移至画布', en: 'Move to Canvas', group: 'order', aliases: ['move to top', '移至顶部', 'move to canvas'] },
  { command: 'group', zh: '编组', en: 'Group selection', group: 'structure', aliases: ['group'] },
  { command: 'fit-frame-content', zh: '调整尺寸以适应内容', en: 'Resize to fit', group: 'structure', aliases: ['Size to Fit', '适应内容'] },
  { command: 'section-selection', zh: '编组为分区', en: 'Group as Section', group: 'structure' },
  { command: 'sketch-container-section', layout: 'sketch', zh: '转换为分区', en: 'Change to Section', group: 'structure' },
  { command: 'frame-selection', zh: '创建选区画板', en: 'Frame selection', group: 'structure' },
  { command: 'ungroup', zh: '解除编组', en: 'Ungroup', group: 'structure' },
  { command: 'flatten', zh: '展平', en: 'Flatten', group: 'structure' },
  { command: 'flatten-to-bitmap', zh: '光栅化所选内容', en: 'Rasterize Selection', group: 'geometry', aliases: ['rasterize', 'rasterize selection', 'rasterize selection to bitmap', 'flatten selection to bitmap', 'bitmap', '光栅化', '光栅化所选内容', 'Rasterize Selection', '拼合选中图像', '栅格化', '位图'] },
  { command: 'resize-to-original-size', zh: '原始尺寸', en: 'Resize to Original Size', group: 'transform', aliases: ['original size', 'bitmap size', '恢复原始尺寸', '还原原始尺寸'] },
  { command: 'edit-bitmap', zh: '编辑位图', en: 'Edit Bitmap', group: 'geometry', aliases: ['pixel edit', 'magic wand', 'marquee', '魔棒', '像素选区', '编辑图像'] },
  { command: 'auto-layout', zh: '添加自动布局', en: 'Add auto layout', group: 'layout' },
  { command: 'remove-auto-layout', zh: '移除自动布局', en: 'Remove auto layout', group: 'layout' },
  { command: 'suggest-auto-layout', layout: 'figma', zh: '建议自动布局', en: 'Suggest auto layout', group: 'layout', aliases: ['suggest auto layout', 'auto layout', '推荐自动布局', '智能自动布局', '自动布局'] },
  { command: 'remove-all-auto-layout', layout: 'figma', zh: '移除全部自动布局', en: 'Remove all auto layout', group: 'layout', aliases: ['remove all auto layout', 'strip auto layout', 'clear auto layout', '清除全部自动布局', '自动布局'] },
  { command: 'delete-contents', layout: 'figma', zh: '删除内容', en: 'Delete contents', group: 'structure', aliases: ['delete contents', 'clear contents', 'empty frame', '清空内容', '清空容器', '删除子图层'] },
  { command: 'convert-to-slot', layout: 'figma', zh: '转换为插槽', en: 'Convert to slot', group: 'component', aliases: ['convert to slot', 'slot', 'component slot', '插槽', '组件插槽'] },
  { command: 'convert-slot-to-frame', layout: 'figma', zh: '将插槽转换为画框', en: 'Convert slot to frame', group: 'component', aliases: ['convert to frame', 'remove slot', 'slot', '转换为画框', '移除插槽', '插槽'] },
  { command: 'wrap-in-new-slot', layout: 'figma', zh: '包裹到新插槽', en: 'Wrap in new slot', group: 'component', aliases: ['wrap in new slot', 'wrap slot', 'new slot', 'slot', '包裹插槽', '新建插槽', '插槽'] },
  { command: 'reset-slot', layout: 'figma', zh: '重置插槽', en: 'Reset slot', group: 'component', aliases: ['reset slot', 'clear slot', 'restore slot', 'slot', '恢复插槽', '清空插槽', '插槽'] },
  { command: 'create-component', zh: '创建组件', en: 'Create component', group: 'component' },
  { command: 'go-to-main-component', zh: '前往主组件', en: 'Go to main component', group: 'component', aliases: ['main component', '主组件'] },
  { command: 'push-instance-changes', layout: 'figma', zh: '将更改推送到主组件', en: 'Push changes to main component', group: 'component', aliases: ['push changes', 'push to main component', 'main component', '推送更改', '推送到主组件', '主组件'] },
  { command: 'restore-main-component', layout: 'figma', zh: '恢复主组件', en: 'Restore main component', group: 'component', aliases: ['restore main component', 'restore component', 'main component', '恢复组件', '主组件'] },
  { command: 'sketch-detach-all-contents', layout:'sketch', zh: '分离全部内容', en: 'Detach All Contents', group: 'component' },
  { command: 'detach-instance', zh: '分离实例', en: 'Detach instance', group: 'component' },
  { command: 'check-designs', layout: 'figma', zh: '检查设计', en: 'Check designs', group: 'component', aliases: ['设计系统检查', 'design system lint'] },
  { command: 'toggle-multi-edit-variants', layout: 'figma', zh: '同步编辑变体', en: 'Multi-edit variants', group: 'component', aliases: ['multi-edit variants', 'multi edit variants', '多选编辑变体', '变体同步编辑', 'sync variants'] },
  { command: 'lock-selection', zh: '锁定图层', en: 'Lock layers', group: 'visibility' },
  { command: 'unlock-selection', zh: '解锁图层', en: 'Unlock layers', group: 'visibility' },
  { command: 'hide-selection', zh: '隐藏图层', en: 'Hide layers', group: 'visibility' },
  { command: 'show-selection', zh: '显示图层', en: 'Show layers', group: 'visibility' },
  { command: 'flip-horizontal', zh: '水平翻转', en: 'Flip horizontal', group: 'transform' },
  { command: 'flip-vertical', zh: '垂直翻转', en: 'Flip vertical', group: 'transform' },
  { command: 'toggle-rotation-origin', zh: '显示或隐藏旋转中心', en: 'Show or hide the rotation origin', group: 'transform', aliases: ['rotation origin', 'rotate around', '旋转中心', '旋转原点'] },
  { command: 'rotate-180', zh: '旋转 180°', en: 'Rotate 180°', group: 'transform' },
  { command: 'rotate-90-left', zh: '向左旋转 90°', en: 'Rotate 90° left', group: 'transform' },
  { command: 'rotate-90-right', zh: '向右旋转 90°', en: 'Rotate 90° right', group: 'transform' },
  { command: 'ignore-underlying-mask', layout: 'sketch', zh: '忽略底层蒙版', en: 'Ignore Underlying Mask', group: 'geometry' },
  { command: 'convert-vector', zh: '转换为矢量', en: 'Convert to vector', group: 'geometry' },
  { command: 'image-expand', zh: '按比例扩图…', en: 'Expand image…', group: 'geometry', aliases: ['expand', 'outpaint', '扩图', '扩展图片'] },
  { command: 'image-vectorize', zh: '位图转可编辑矢量…', en: 'Vectorize bitmap…', group: 'geometry', aliases: ['vectorize', 'trace', '矢量化', '描摹位图'] },
  { command: 'outline-stroke', zh: '轮廓化描边', en: 'Outline stroke', group: 'geometry' },
  { command: 'mask-selection', zh: '用作蒙版', en: 'Use as mask', group: 'geometry' },
  { command: 'mask-image', layout: 'sketch', zh: '蒙版图像', en: 'Mask Image', group: 'geometry', aliases: ['mask image', '图像蒙版', '蒙版图像'] },
  { command: 'rename', zh: '重命名', en: 'Rename', group: 'naming' },
  { command: 'sketch-refresh-data', layout: 'sketch', zh: '刷新数据', en: 'Refresh Data', group: 'edit', aliases: ['data', 'refresh data', '数据', '刷新数据'] },
  { command: 'sketch-transform', layout: 'sketch', zh: '变换', en: 'Transform', group: 'transform', aliases: ['distort', 'distortion', 'perspective', '四角', '透视', '畸变', '变换'] },
  { command: 'rename-all', layout: 'sketch', zh: '全部重命名…', en: 'Rename All…', group: 'naming', aliases: ['rename all', '全部重命名', '批量重命名…', 'Batch rename…'] },
  { command: 'rename-with-last-format', layout: 'sketch', zh: '按最后格式重命名', en: 'Rename with Last Format', group: 'naming', aliases: ['rename last format', '最后格式'] },
  // Sketch 2026 Text menu rows. The command bar shows the Sketch chord badges
  // through the same shortcut bindings as the canvas (#2203).
  { command: 'text-change-typeface', layout: 'sketch', zh: '更改字体…', en: 'Change Typeface…', group: 'text', aliases: ['typeface', 'font', '字体'] },
  { command: 'text-bold', zh: '加粗', en: 'Bold', group: 'text', aliases: ['bold', '文字加粗', '加粗'] },
  { command: 'text-italic', zh: '斜体', en: 'Italic', group: 'text', aliases: ['italic', '文字斜体', '斜体'] },
  { command: 'text-underline', zh: '下划线', en: 'Underline', group: 'text', aliases: ['underline', '文字下划线', '下划线'] },
  { command: 'text-strikethrough', zh: '文字删除线', en: 'Strikethrough', group: 'text', aliases: ['strikethrough', '删除线'] },
  { command: 'increase-font-size', zh: '增大字号', en: 'Bigger', group: 'text', aliases: ['bigger', 'font size', '字号'] },
  { command: 'decrease-font-size', zh: '减小字号', en: 'Smaller', group: 'text', aliases: ['smaller', 'font size', '字号'] },
  { command: 'text-kern-default', zh: '字距：使用默认', en: 'Kern: Use Default', group: 'text', aliases: ['kern', '字距'] },
  { command: 'decrease-letter-spacing', zh: '收紧字距', en: 'Tighten', group: 'text', aliases: ['kern', 'tracking', '字距'] },
  { command: 'increase-letter-spacing', zh: '放宽字距', en: 'Loosen', group: 'text', aliases: ['kern', 'tracking', '字距'] },
  { command: 'text-case-none', zh: '大小写转换：无', en: 'Transformation: None', group: 'text', aliases: ['case', '大小写'] },
  { command: 'text-case-upper', zh: '全部大写', en: 'Uppercase', group: 'text', aliases: ['uppercase', '大写'] },
  { command: 'text-case-lower', zh: '全部小写', en: 'Lowercase', group: 'text', aliases: ['lowercase', '小写'] },
  { command: 'text-list-none', zh: '列表类型：无', en: 'List Type: None', group: 'text', aliases: ['list', '列表'] },
  { command: 'text-numbered-list', zh: '编号列表', en: 'Numbered', group: 'text', aliases: ['numbered', 'list', '编号', '列表'] },
  { command: 'text-bullet-list', zh: '符号列表', en: 'Bullet', group: 'text', aliases: ['bullet', 'list', '项目符号', '列表'] },
  { command: 'text-align-left', zh: '左对齐', en: 'Align Left', group: 'text', aliases: ['align left', 'Text align left', '文字左对齐', '左对齐'] },
  { command: 'text-align-center', zh: '居中对齐', en: 'Align Center', group: 'text', aliases: ['align center', 'Text align center', '文字居中对齐', '居中对齐'] },
  { command: 'text-align-right', zh: '右对齐', en: 'Align Right', group: 'text', aliases: ['align right', 'Text align right', '文字右对齐', '右对齐'] },
  { command: 'text-align-justify', zh: '两端对齐', en: 'Justify', group: 'text', aliases: ['justify', 'Text align justify', '文字两端对齐', '两端对齐'] },
  { command: 'text-align-top', zh: '顶部对齐', en: 'Align Top', group: 'text', aliases: ['align top', '顶部对齐'] },
  { command: 'text-align-middle', zh: '垂直居中', en: 'Align Middle', group: 'text', aliases: ['align middle', '垂直居中'] },
  { command: 'text-align-bottom', zh: '底部对齐', en: 'Align Bottom', group: 'text', aliases: ['align bottom', '底部对齐'] },
  { command: 'toggle-text-direction', zh: '反转书写方向', en: 'Reverse Writing Direction', group: 'text', aliases: ['writing direction', '书写方向'] },
  { command: 'convert-section', layout: 'figma', zh: '转换为分区', en: 'Convert to section', group: 'naming' },
  { command: 'select-matching', zh: '选择匹配图层', en: 'Select all with…', group: 'selection' },
  { command: 'select-properties', zh: '选择相同属性', en: 'Select same properties', group: 'selection' },
  { command: 'select-fill', zh: '选择相同填充', en: 'Select same fill', group: 'selection' },
  { command: 'select-stroke', zh: '选择相同描边', en: 'Select same stroke', group: 'selection' },
  { command: 'select-effect', zh: '选择相同效果', en: 'Select same effects', group: 'selection' },
  { command: 'select-text', zh: '选择相同文字属性', en: 'Select same text properties', group: 'selection' },
  { command: 'select-font', zh: '选择相同字体', en: 'Select same font', group: 'selection' },
  { command: 'select-instance', zh: '选择同一组件实例', en: 'Select instances of the same component', group: 'selection' },
  { command: 'select-inverse', zh: '反选', en: 'Invert selection', group: 'selection' },
  { command: 'select-all', zh: '全选', en: 'Select all', group: 'selection' },
  { command: 'select-children', zh: '选择子级', en: 'Select children', group: 'selection', aliases: ['select children'] },
  { command: 'select-parent', zh: '选择父级', en: 'Select parent', group: 'selection', aliases: ['select parent'] },
  { command: 'select-all-force', layout: 'sketch', zh: '全选（含隐藏与锁定）', en: 'Select all including hidden and locked', group: 'selection' },
  { command: 'select-all-top-level', layout: 'sketch', zh: '全选顶层画框与图形', en: 'Select all top-level frames and graphics', group: 'selection' },
  { command: 'zoom-in', zh: '放大', en: 'Zoom in', group: 'view' },
  { command: 'zoom-out', zh: '缩小', en: 'Zoom out', group: 'view' },
  { command: 'zoom-50', zh: '缩放至 50%', en: 'Zoom to 50%', group: 'view', aliases: ['50%', '缩放到 50%'] },
  { command: 'zoom-100', zh: '缩放至 100%', en: 'Zoom to 100%', group: 'view', aliases: ['100%'] },
  { command: 'zoom-200', zh: '缩放至 200%', en: 'Zoom to 200%', group: 'view', aliases: ['200%', '缩放到 200%'] },
  { command: 'zoom-fit', zh: '缩放至全部内容', en: 'Zoom to all content', group: 'view' },
  { command: 'zoom-selection', zh: '缩放至选区', en: 'Zoom to selection', group: 'view' },
  { command: 'center-selection', zh: '居中选区（保留缩放）', en: 'Center selection', group: 'view' },
  { command: 'zoom-next-frame', zh: '缩放到下一画板', en: 'Zoom to next frame', group: 'view', aliases: ['Next Frame', 'Find Next Frame', '下一画框', '查找下一画框', '缩放到下一画框', 'zoom to next frame'] },
  { command: 'zoom-previous-frame', zh: '缩放到上一画板', en: 'Zoom to previous frame', group: 'view', aliases: ['Previous Frame', 'Find Previous Frame', '上一画框', '查找上一画框', '缩放到上一画框', 'zoom to previous frame'] },
  { command: 'next-page', zh: '下一页', en: 'Next page', group: 'view' },
  { command: 'previous-page', zh: '上一页', en: 'Previous page', group: 'view' },
  { command: 'new-page', zh: '新建页面', en: 'New page', group: 'view' },
  { command: 'place-image', zh: '置入图片', en: 'Place image', group: 'edit', aliases: ['image', 'place image', '置入图片', '批量置入图片'] },
  { command: 'tidy-selection', zh: '整理排列', en: 'Tidy up', group: 'arrange', aliases: ['tidy', 'tidy up', '整理'] },
  { command: 'toggle-text-underline', layout: 'sketch', zh: '下划线', en: 'Underline', group: 'typography' },
  { command: 'toggle-rulers', zh: '显示/隐藏标尺', en: 'Toggle Rulers', group: 'view', aliases: ['Show/Hide Rulers', 'rulers', '标尺', '参考线'] },
  { command: 'sketch-hide-grids', layout: 'sketch', zh: '隐藏所有网格和布局', en: 'Hide All Grids and Layouts', group: 'view' },
  { command: 'toggle-lock-guides', zh: '锁定/解锁参考线', en: 'Lock / Unlock Guides', group: 'view', aliases: ['lock guides', 'unlock guides', '锁定参考线', '参考线锁定'] },
  { command: 'reset-ruler-origin', zh: '重设标尺原点', en: 'Reset Ruler Origin', group: 'view', aliases: ['reset ruler origins', '重置标尺原点', '标尺原点'] },
  { command: 'page-setup', zh: '打印设置…', en: 'Page Setup…', group: 'view', aliases: ['page setup', 'paper size', '页面设置', '打印设置'] },
  { command: 'print-document', zh: '打印…', en: 'Print…', group: 'view', aliases: ['print', 'print to pdf', '打印', '打印文档'] },
  { command: 'toggle-layout-grids', zh: '显示/隐藏布局网格', en: 'Toggle Layout Grids', group: 'view', aliases: ['Show/Hide Layout Grids', 'layout grid', 'layout grids', '布局网格', '布局辅助线', '网格'] },
  { command: 'toggle-grid', zh: '显示/隐藏网格', en: 'Show/Hide Grid', group: 'view', aliases: ['grid', '网格'] },
  { command: 'toggle-outlines', zh: '显示轮廓', en: 'Show Outlines', group: 'view', aliases: ['Show/Hide Outlines', '显示/隐藏轮廓', 'outlines', 'wireframe', '轮廓', '线框'] },
  { command: 'toggle-pixel-grid', zh: '切换像素网格', en: 'Toggle Pixel Grid', group: 'view', aliases: ['pixel grid', '像素网格'] },
  { command: 'toggle-pixel-snapping', zh: '对齐像素网格', en: 'Snap to Pixel Grid', group: 'view', aliases: ['snap to pixel', '像素对齐', 'fit layers to pixel bounds', 'pixel fitting', '将图层对齐到像素边缘'] },
  { command: 'toggle-left-sidebar', zh: '切换左侧图层栏', en: 'Toggle Left Sidebar', group: 'view', aliases: ['显示/隐藏左侧边栏', 'Show/Hide Left Sidebar', 'left sidebar', '左侧边栏', 'layers panel', '图层面板'] },
  { command: 'toggle-right-inspector', zh: '切换右侧检查器', en: 'Toggle Right Inspector', group: 'view', aliases: ['显示/隐藏右侧检查器', 'Show/Hide Right Inspector', 'right sidebar', 'right inspector', 'inspector', '检查器', '右侧检查器'] },
  { command: 'toggle-both-sidebars', layout: 'sketch', zh: '切换左右侧栏', en: 'Toggle Both Sidebars', group: 'view', aliases: ['both sidebars', 'show/hide both sidebars', '左右侧栏', '同时切换左右侧栏'] },
  { command: 'sketch-design-tab', layout: 'sketch', zh: '切换到设计面板', en: 'Switch to Design Tab', group: 'view', aliases: ['design tab', '设计面板', '设计'] },
  { command: 'sketch-prototype-tab', layout: 'sketch', zh: '切换到原型面板', en: 'Switch to Prototype Tab', group: 'view', aliases: ['prototype tab', '原型面板', '原型'] },
  { command: 'minimize-ui', layout: 'figma', zh: '最小化界面', en: 'Minimize UI', group: 'view', aliases: ['minimize ui', '最小化界面', '最小化'] },
  { command: 'toggle-ui', layout: 'figma', zh: '显示/隐藏界面', en: 'Show/Hide UI', group: 'view', aliases: ['show ui', 'hide ui', '显示/隐藏界面', '隐藏界面'] },
  { command: 'toggle-pixel-preview', zh: '缩放时显示像素', en: 'Show Pixels on Zoom', group: 'view', aliases: ['pixel preview', '像素预览'] },
  { command: 'sketch-grid-settings', layout: 'sketch', zh: '网格设置…', en: 'Grid Settings…', group: 'view', aliases: ['grid settings', '网格设置'] },
  { command: 'sketch-layout-settings', layout: 'sketch', zh: '布局设置…', en: 'Layout Settings…', group: 'view', aliases: ['layout settings', '布局设置'] },
  { command: 'toggle-overview', zh: '显示迷你地图', en: 'Show Minimap', group: 'view', aliases: ['minimap', 'overview', '迷你地图', '小地图'] },
  { command: 'eraser-or-prototype', layout: 'figma', zh: '切换橡皮或原型', en: 'Toggle eraser or prototype', group: 'view', aliases: ['原型', 'prototype', '橡皮', 'eraser'] },
]

const catalogByCommand = new Map<string, Spec>()
for (const spec of catalog) if (!catalogByCommand.has(spec.command)) catalogByCommand.set(spec.command, spec)

const TEXT_COMMANDS: ReadonlySet<EditorCommand> = new Set([
  'text-change-typeface', 'text-bold', 'text-italic', 'text-underline', 'text-strikethrough', 'increase-font-size', 'decrease-font-size',
  'text-kern-default', 'decrease-letter-spacing', 'increase-letter-spacing', 'text-case-none', 'text-case-upper',
  'text-case-lower', 'text-list-none', 'text-numbered-list', 'text-bullet-list', 'text-align-left', 'text-align-center',
  'text-align-right', 'text-align-justify', 'text-align-top', 'text-align-middle', 'text-align-bottom', 'toggle-text-direction',
  'increase-text-indentation', 'decrease-text-indentation',
])

/** Layer kinds that never carry a 3D transform. Hoisted so the per-node scan in
 * `explain` does not rebuild the list for every selected layer. */
const NON_SPATIAL_KINDS: ReadonlySet<string> = new Set(['slice', 'section'])
const NO_SOLID_FILL_KINDS: ReadonlySet<string> = new Set(['line', 'connector', 'slice'])
const supportsSolidFill = (node: DesignNode) => !NO_SOLID_FILL_KINDS.has(node.kind) && !node.connector

function quickBindVariablePath(variable: { kind: string; scopes?: string[] }, node: DesignNode): string | undefined {
  if (node.kind === 'slice') return undefined
  if (variable.kind === 'color') {
    if (node.fills[0]?.kind === 'solid' && variableVisibleForBinding(variable, 'fills.0.color', node.kind)) {
      return 'fills.0.color'
    }
    if (node.strokes[0]?.paint.kind === 'solid' && variableVisibleForBinding(variable, 'strokes.0.paint.color', node.kind)) {
      return 'strokes.0.paint.color'
    }
    return undefined
  }
  if (variable.kind === 'number') {
    return variableVisibleForBinding(variable, 'width', node.kind) ? 'width' : undefined
  }
  if (variable.kind === 'string') {
    return node.kind === 'text' && variableVisibleForBinding(variable, 'text', node.kind) ? 'text' : undefined
  }
  if (variable.kind === 'boolean') {
    return variableVisibleForBinding(variable, 'visible', node.kind) ? 'visible' : undefined
  }
  return undefined
}

/** Tools that belong to Sketch or Figma Draw only, never Figma Design. */
const FIGMA_DRAW_ONLY_TOOL_COMMANDS: ReadonlySet<EditorCommand> = new Set([
  'set-tool-brush', 'set-tool-marker', 'set-tool-washi-tape',
  'set-tool-cut', 'set-tool-offset-path', 'set-tool-text-path',
  'set-tool-vector-lasso', 'set-tool-multiselect',
])
const FIGMA_DEV_TOOL_COMMANDS: ReadonlySet<string> = new Set([
  'set-tool-default', 'set-tool-hand', 'set-tool-zoom', 'set-tool-comments', 'set-tool-annotate',
])

/** Commands that only inspect, copy, navigate, select or change view preferences.
 * Everything else is treated as a document write while the editor is read-only
 * (Figma Dev Mode, file locks, observer tabs or large-document overviews). */
const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'copy', 'copy-properties', 'copy-fills', 'copy-strokes', 'copy-effects',
  'copy-as-text', 'copy-as-png', 'copy-as-svg', 'copy-as-css', 'copy-as-css-all', 'copy-as-animated-svg', 'copy-as-html',
  'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'sketch-copy-layer-id',
  'toggle-mask-outlines', 'accessibility-settings', 'nudge-amount',
  'toggle-show-slices', 'toggle-frame-outlines', 'toggle-keep-tool-selected', 'toggle-right-click-pan',
  ...FIGMA_PREFERENCE_ITEMS.map(item => item.command),
  'toggle-outline-hidden-layers', 'toggle-outline-object-bounds',
  'show-layers-panel', 'show-assets-panel', 'show-design-panel', 'show-prototype-panel',
  'toggle-variables-panel', 'toggle-memory-usage', 'find-next', 'find-previous',
  'edit-selection', 'select-containing-symbol', 'select-none', 'select-variant', 'select-matching',
  'select-properties', 'select-fill', 'select-stroke', 'select-effect', 'select-text', 'select-font',
  'select-instance', 'select-inverse', 'select-all', 'select-children', 'select-parent',
  'select-all-force', 'select-all-top-level',
  'go-to-main-component', 'check-designs', 'sketch-style-select-layers', 'sketch-style-open-assets',
  'toggle-rotation-origin',
  'zoom-in', 'zoom-out', 'zoom-50', 'zoom-100', 'zoom-200', 'zoom-fit', 'zoom-selection', 'center-selection',
  'zoom-next-frame', 'zoom-previous-frame', 'next-page', 'previous-page',
  'toggle-rulers', 'sketch-hide-grids', 'toggle-lock-guides', 'reset-ruler-origin', 'page-setup', 'print-document',
  'toggle-layout-grids', 'toggle-grid', 'toggle-outlines', 'toggle-pixel-grid', 'toggle-pixel-snapping',
  'toggle-left-sidebar', 'toggle-right-inspector', 'toggle-both-sidebars',
  'sketch-design-tab', 'sketch-prototype-tab',
  'minimize-ui', 'toggle-ui', 'toggle-pixel-preview',
  'sketch-grid-settings', 'sketch-layout-settings', 'toggle-overview',
])

const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'select', 'hand', 'zoom', 'comments', 'annotate', 'measure',
])

const WRITE_SKETCH_WORKSPACE_ACTIONS: ReadonlySet<SketchWorkspaceAction> = new Set([
  'replace-template',
  'insert-text-style',
  'insert-layer-style',
  'insert-frame-template',
  'insert-graphic-template',
  'add-library',
  'document-settings',
])

type ReadOnlyContext = Pick<ShortcutContext, 'uiMode' | 'figmaDev'>

function readOnlyBlock(editor: Editor, context: ReadOnlyContext | undefined, locale: InterfaceLocale): string | undefined {
  const mode = context?.uiMode ?? interfacePreference.getSnapshot().uiMode
  if (mode === 'figma' && context?.figmaDev === true) {
    return phrase(locale, '开发模式只能查看，不能修改文档', 'Dev Mode is view-only; documents cannot be modified')
  }
  if (editor.readOnly) return phrase(locale, '只读文档无法修改', 'Read-only document cannot be modified')
  if (isProtectedPage(editor.state.doc, editor.state.page)) {
    return phrase(locale, '组件库页面为只读，不能直接修改', 'Library pages are read-only and cannot be modified')
  }
  return undefined
}

function isWriteAction(action: CommandSearchAction): boolean {
  if (action.kind === 'command') {
    if (action.command.startsWith('set-tool-')) {
      const tool = toolForCommand(action.command)
      return tool !== null && !READ_ONLY_TOOLS.has(tool)
    }
    return !READ_ONLY_COMMANDS.has(action.command)
  }
  if (action.kind === 'sketch-action') {
    return WRITE_SKETCH_WORKSPACE_ACTIONS.has(action.action)
  }
  return ![
    'open-panel', 'go-to-page', 'run-plugin', 'open-plugins', 'select-all-widgets',
    'toggle-sketch-prototyping', 'agent-open', 'annotation-queue',
  ].includes(action.kind)
}

function writeActionReadOnlyReason(
  editor: Editor,
  action: CommandSearchAction,
  context: ReadOnlyContext | undefined,
  locale: InterfaceLocale,
): string | undefined {
  if (!isWriteAction(action)) return undefined
  return readOnlyBlock(editor, context, locale)
}

function supportsCatalogCommand(command: EditorCommand, mode: UiMode, profile: ShortcutContext['profile'], figmaDraw = false, figmaDev = false) {
  if (command.startsWith('set-tool-')) {
    if (mode === 'figma' && figmaDev && !FIGMA_DEV_TOOL_COMMANDS.has(command)) return false
    const tool = toolForCommand(command) as Tool | null
    // The rounded-rectangle arm is a Sketch Insert preset; Figma's rectangle
    // tool carries its corner radius in the inspector.
    if (command === 'set-tool-rounded-rectangle') return mode === 'sketch'
    // The variable-width stroke tool belongs to Figma Draw; Design and
    // Sketch keep their current catalogs and flows.
    if (tool === 'width' && !(mode === 'figma' && figmaDraw)) return false
    if (mode === 'sketch') return tool != null && sketchToolbarSupportsTool(tool)
    if (FIGMA_DRAW_ONLY_TOOL_COMMANDS.has(command)) return figmaDraw
    return tool != null && tool !== 'graphic' && tool !== 'hotspot' && tool !== 'marquee'
  }
  const spec = catalogByCommand.get(command)
  return !!spec && (!spec.layout || spec.layout === mode) &&
    (!['select-all-force', 'select-all-top-level'].includes(command) || profile === 'sketch-like')
}

export function commandTitleForShortcuts(command: string, locale: InterfaceLocale, uiMode: UiMode = 'figma') {
  const spec = catalogByCommand.get(command)
  return spec ? forms(spec, locale, uiMode, false, false).label : undefined
}

const arrangeSpec = [
  ['align-x-start', 'x', 'start', 'alignLeft'],
  ['align-x-center', 'x', 'center', 'alignCenter'],
  ['align-x-end', 'x', 'end', 'alignRight'],
  ['align-y-start', 'y', 'start', 'alignTop'],
  ['align-y-center', 'y', 'center', 'alignMiddle'],
  ['align-y-end', 'y', 'end', 'alignBottom'],
  ['distribute-x', 'x', 'distribute', 'distributeHorizontal'],
  ['distribute-y', 'y', 'distribute', 'distributeVertical'],
] as const

const geometrySpec = [
  ['geometry-union', 'union', 'union'],
  ['geometry-subtract', 'subtract', 'subtract'],
  ['geometry-intersect', 'intersect', 'intersect'],
  ['geometry-exclude', 'exclude', 'exclude'],
  ['geometry-divide', 'divide', 'divideLegacy'],
] as const

function phrase(locale: InterfaceLocale, zh: string, en: string) {
  return locale === 'en' ? en : zh
}

function fold(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function bindingForCommand(command: string, context: ShortcutContext) {
  return shortcutBindingForCommand(shortcutBindings(context), command)
}
function presentedShortcut(command: string, context: ShortcutContext) {
  const normalized = command === 'lock-selection' || command === 'unlock-selection' ? 'toggle-lock'
    : command === 'hide-selection' || command === 'show-selection' ? 'toggle-visibility'
    : command === 'text-bold' ? 'toggle-text-bold'
    : command === 'text-italic' ? 'toggle-text-italic'
    : command === 'text-underline' ? 'toggle-text-underline' : command
  const binding = bindingForCommand(normalized, context)
  return binding ? { shortcut: formatShortcutCombo(binding.combo, context.platform), combo: binding.combo } : {}
}

function forms(spec: Spec, locale: InterfaceLocale, mode: UiMode, multiple: boolean, lockedParent: boolean) {
  const zh = spec.command === 'rename' && multiple ? '批量重命名…'
    : spec.command === 'unlock-selection' && lockedParent ? '解锁图层及父级' : spec.zh
  const known = spec.command in canvasCommandEnglish || spec.command === 'rename' || spec.command === 'unlock-selection'
  const layoutLabel = mode === 'sketch' ? sketchCommandLabel(spec.command, locale) : undefined
  const label = layoutLabel ?? (known ? canvasCommandLabel(spec.command, zh, locale, multiple, lockedParent, mode) : phrase(locale, zh, spec.en))
  const aliases = new Set<string>(layoutLabel
    ? [sketchCommandLabel(spec.command, 'zh-CN')!, sketchCommandLabel(spec.command, 'en')!, ...(spec.aliases ?? [])]
    : [spec.zh, spec.en, zh, canvasCommandEnglish[spec.command] ?? spec.en, ...(spec.aliases ?? [])])
  if (spec.command === 'rename') ['重命名', '批量重命名…', 'Rename', 'Batch rename…'].forEach(item => aliases.add(item))
  if (spec.command === 'unlock-selection') ['解锁图层', '解锁图层及父级', 'Unlock layers', 'Unlock layers and ancestors'].forEach(item => aliases.add(item))
  aliases.delete(label)
  return { label, aliases: [...aliases] }
}

function busyOrInteractionBlock(editor: Editor, locale: InterfaceLocale): string | undefined {
  if (editor.state.busy) return phrase(locale, '正在处理其他操作', 'Another operation is still running')
  if (editor.interactionActive) return phrase(locale, '请先结束拖动，或按 Esc 取消', 'Finish the drag or press Esc')
  return undefined
}

/** Shared admission text for rows the current menu hides or disables. */
function explain(editor: Editor, action: CommandSearchAction, context: ShortcutContext, locale: InterfaceLocale): string | undefined {
  const block = busyOrInteractionBlock(editor, locale)
  if (block) return block
  if (action.kind === 'agent-open' || action.kind === 'annotation-queue' || action.kind === 'first-draft' || action.kind === 'local-visual-search') return undefined
  if (action.kind === 'selection-ai') return selectionAiReason(editor, action.action, locale)
  if (action.kind === 'image-ai') return imageAiMenuReason(editor, action.action, locale)
  if (action.kind === 'insert-component' || action.kind === 'find-color' || action.kind === 'open-plugins' || action.kind === 'select-all-widgets' || action.kind === 'toggle-sketch-prototyping') return undefined
  if (action.kind === 'apply-style' || action.kind === 'bind-variable' || action.kind === 'place-template') return undefined
  if (action.kind === 'command' && action.command === 'sketch-copy-layer-id') {
    return editor.state.selection.some(id => Boolean(editor.state.doc.nodes[id]))
      ? undefined : phrase(locale, '没有选中图层', 'Select at least one node')
  }
  if (action.kind === 'sketch-action') {
    if (action.action === 'preview-prototype') {
      return sketchPreviewStart(editor.state.doc, editor.state.page, editor.state.selection[0])
        ? undefined
        : phrase(locale, '当前页面没有可预览的画框', 'This page has no frames to preview')
    }
    if (action.action === 'sketch-reveal-layer') {
      return editor.state.selection.some(id => Boolean(editor.state.doc.nodes[id]))
        ? undefined
        : phrase(locale, '没有选中图层', 'Select at least one node')
    }
    if (action.action === 'show-in-assets') {
      const doc = editor.state.doc
      const sel = editor.topSelection()
      const single = sel.length === 1 ? doc.nodes[sel[0]] : undefined
      const componentId = single?.componentSet ? single.id : single?.component ? single.id : single?.instance?.componentId
      const sourceId = componentId ? sketchAssetComponentId(doc, componentId) : undefined
      return sourceId && doc.nodes[sourceId]?.component
        ? undefined
        : phrase(locale, '请选择组件源或组件实例', 'Select a component source or instance')
    }
    return undefined
  }
  const doc = editor.state.doc
  const nodes = editor.state.selection.map(id => doc.nodes[id]).filter(Boolean)
  const page = doc.pages.find(item => item.id === editor.state.page)
  const none = phrase(locale, '没有选中图层', 'Select at least one node')
  const locked = phrase(locale, '选区或父级已锁定', 'Selection or an affected ancestor/child is locked')
  const mutable = () => !nodes.length ? none : lockedSelectionIds(editor).length ? locked : undefined
  if (action.kind === 'effect') {
    const owned = mutable()
    if (owned) return owned
    if (nodes.some(node => node.kind === 'slice')) {
      return phrase(locale, '切片不支持效果', 'Slices do not support effects')
    }
    if (action.effectKind === 'clear') {
      return nodes.some(node => node.effects.length > 0 || !!node.sketchFade || !!node.spatial)
        ? undefined : phrase(locale, '所选图层没有效果', 'Selected layers have no effects')
    }
    if (action.effectKind === 'pose' || action.effectKind === 'perspective') {
      if (action.effectKind === 'perspective') {
        const frames = nodes.filter(node => node.kind === 'frame' && !node.graphic)
        if (!frames.length)
          return phrase(locale, '透视需要画框', 'Perspective requires a frame')
        if (frames.every(node => !!node.spatial?.perspective))
          return phrase(locale, '当前画框已有透视', 'Perspective is already applied')
      } else if (nodes.every(node => !!node.spatial?.pose)) {
        return phrase(locale, '当前图层已有 3D 变换', '3D transform is already applied')
      } else if (nodes.some(node => NON_SPATIAL_KINDS.has(node.kind))) {
        return phrase(locale, '此图层不支持 3D 变换', '3D transform is not available on this layer')
      }
      return undefined
    }
    if (action.effectKind === 'fade') {
      if (!nodes.some(node => canUseSketchFade(node))) {
        return phrase(locale, '所选图层不支持渐隐效果', 'Selected layers do not support Fade')
      }
      if (nodes.every(node => !canUseSketchFade(node) || !!node.sketchFade)) {
        return phrase(locale, '当前图层已存在渐隐效果', 'Fade is already applied to the selection')
      }
      return undefined
    }
    if (nodes.every(node => node.effects.length >= resourceLimits().maxEffectsPerLayer)) {
      const limit = resourceLimits().maxEffectsPerLayer
      return phrase(locale, `效果数量已达上限（${limit}）`, `Effect limit reached (${limit})`)
    }
    if ((context.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'sketch' &&
      nodes.every(node => !canAddSketchEffect(action.effectKind as Effect['kind'], node.effects, node))) {
      return phrase(locale, '当前图层已存在同类效果', 'This effect kind is already applied')
    }
    return undefined
  }
  if (action.kind === 'paint') {
    const owned = mutable()
    if (owned) return owned
    if (nodes.some(node => node.kind === 'slice')) {
      return phrase(locale, '切片不支持填充或描边', 'Slices do not support fills or strokes')
    }
    if (action.op === 'clear') {
      const hasAny = action.target === 'fill' ? nodes.some(node => node.fills.length > 0) : nodes.some(node => node.strokes.length > 0)
      return hasAny ? undefined : phrase(locale, action.target === 'fill' ? '所选图层没有填充' : '所选图层没有描边', action.target === 'fill' ? 'Selected layers have no fills' : 'Selected layers have no strokes')
    }
    if (action.target === 'fill') {
      const eligible = nodes.filter(supportsSolidFill)
      if (!eligible.length) {
        return phrase(locale, '所选图层不支持填充', 'Selected layers do not support fills')
      }
      const limit = Math.min(16, resourceLimits().maxFillsPerLayer)
      if (eligible.every(node => node.fills.length >= limit))
        return phrase(locale, `填充数量已达上限（${limit}）`, `Fill limit reached (${limit})`)
    }
    if (action.target === 'stroke') {
      const limit = Math.min(16, resourceLimits().maxStrokesPerLayer)
      if (nodes.every(node => node.strokes.length >= limit))
        return phrase(locale, `描边数量已达上限（${limit}）`, `Stroke limit reached (${limit})`)
    }
    return undefined
  }
  if (action.kind === 'align') {
    const kind = action.mode === 'distribute' ? 'distribute' : 'align'
    const result = selectionCommandAdmission(doc, editor.state.selection, kind, editor.parentMap())
    return result.ok ? undefined : localizeSelectionError(result.message, locale)
  }
  if (action.kind === 'geometry') {
    if (editor.state.selection.length < 2) return phrase(locale, '至少选择两个图层', 'Select at least two layers')
    const owned = mutable()
    if (owned) return owned
    if (action.operation === 'divide') {
      if (nodes.some(node => container(node) || node.kind === 'text')) return phrase(locale, '请选择形状或矢量图层', 'Select shape or vector layers')
      const parents = editor.parentMap(), ids = editor.topSelection(), parent = parents.get(ids[0])
      if (ids.some(id => parents.get(id) !== parent)) return phrase(locale, '几何运算需要选择同一容器内的图层', 'Boolean operations require layers in the same container')
      return undefined
    }
    const wrap = selectionCommandAdmission(doc, editor.state.selection, 'wrap', editor.parentMap())
    return wrap.ok ? undefined : localizeSelectionError(wrap.message, locale)
  }
  if (action.kind !== 'command') return undefined
  const command = action.command
  if (command === 'check-designs') return page?.children.length ? undefined
    : phrase(locale, '当前页面没有图层', 'This page has no layers')
  if (command === 'toggle-multi-edit-variants') return multiEditVariantsStatus(editor).available ? undefined
    : phrase(locale, '请选择组件集、变体或跨画框匹配图层', 'Select a component set, variant, or matching layers across frames')
  if (command === 'copy-as-design-layers') return hasActiveCodePreview(editor) ? undefined
    : phrase(locale, '请先打开交互式代码预览（Point and edit）', 'Open the interactive code preview (Point and edit) first')
  if (context.uiMode === 'sketch' && isTypographyCommand(command))
    return nodes.some(node => node.kind === 'text') ? mutable() : phrase(locale, '请选择文本图层', 'Select text layers')
  if (command === 'sketch-grid-settings' || command === 'sketch-layout-settings' || command === 'sketch-hide-grids')
    return undefined
  if (command === 'make-grid') return canMakeSketchGrid(editor) ? undefined :
    phrase(locale, '请选择同一容器内可移动且已排齐的图层', 'Select movable, aligned layers in the same container')
  if (command === 'close-path') return canCloseSelectionPath(editor) ? undefined :
    phrase(locale, '请选择一条含两个端点的开放矢量路径', 'Select one open vector path with two endpoints')
  if (command === 'join-paths') return canJoinSelectionPaths(editor) ? undefined :
    phrase(locale, '请选择同一父级下两条相邻的开放路径，端点重合且描边一致',
      'Select two adjacent open paths with a shared endpoint and matching strokes')
  if (command === 'reverse-order') {
    if ((context.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'figma')
      return canReverseSelectionPath(editor) ? undefined : phrase(locale, '请选择一条矢量路径', 'Select a vector path')
    return canReverseSelectionOrder(editor) ? undefined :
      phrase(locale, '请选择一条矢量路径，或同一父级下至少两个未锁定图层', 'Select a vector path or at least two unlocked sibling layers')
  }
  if (command === 'rotate-copies') return canRotateCopies(editor) ? undefined :
    phrase(locale, '请选择可旋转的未锁定图层', 'Select mutable layers to rotate')
  if (command === 'fill-rule-evenodd' || command === 'fill-rule-nonzero') return canSetSelectionFillRule(editor) ? undefined :
    phrase(locale, '请选择含闭合路径的未锁定矢量图层', 'Select an unlocked vector layer with a closed path')
  if (command === 'flatten-to-bitmap') return canFlattenSelectionToBitmap(editor) ? undefined :
    phrase(locale, '请选择当前页面同一容器内的可见未锁定图层', 'Select unlocked visible layers in the same container')
  if (command === 'resize-to-original-size') return canResizeBitmapToOriginalSize(editor) ? undefined :
    phrase(locale, '请选择包含图片或无布局组件的未锁定图层', 'Select an unlocked image layer or a component instance without layout')
  if (command === 'edit-bitmap') return canEditBitmapSelection(editor) ? undefined :
    phrase(locale, '请选择单个可编辑的位图图层', 'Select one editable bitmap layer')
  if (command === 'set-prototype-start') return canSetPrototypeStart(editor) ? undefined :
    phrase(locale, '请选择一个未锁定的画框', 'Select one unlocked frame')
  if (command === 'convert-to-hotspot') return canConvertToHotspot(editor) ? undefined :
    phrase(locale, '请选择未锁定的非画框图层', 'Select unlocked non-frame layers')
  if (command === 'remove-prototype-links') return canRemovePrototypeLinks(editor) ? undefined :
    phrase(locale, '所选图层及其子层没有原型交互', 'The selected layers and their children have no prototype interactions')
  if (command === 'select-containing-symbol') {
    const target = nodes.length === 1 ? containingSymbolId(doc, nodes[0].id, editor.parentMap()) : undefined
    return target ? undefined : phrase(locale, '当前图层不在控件内', 'The layer is not inside a component')
  }
  if (command === 'edit-selection') {
    if (nodes.length > 1)
      return nodes.some(node => ['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(node.kind))
        ? undefined : phrase(locale, '请选择矢量形状图层', 'Select vector shape layers')
    if (nodes.length !== 1) return phrase(locale, '请选择一个图层', 'Select one layer')
    const node = nodes[0]
    if (componentSourceId(doc, node.id, editor.parentMap()) || (!node.component && editableFrameCrop(editor)) ||
        (!container(node) && node.kind !== 'text' && node.kind !== 'slice') || node.children.length) return undefined
    return phrase(locale, '该图层没有可进入的编辑上下文', 'This layer has no editable context')
  }
  if (command.startsWith('set-tool-')) return unavailableReason(command, locale) ?? undefined
  if (command === 'undo') return editor.canUndo ? undefined : phrase(locale, '没有可撤销的操作', 'Nothing to undo')
  if (command === 'redo') return editor.canRedo ? undefined : phrase(locale, '没有可重做的操作', 'Nothing to redo')
  if (command === 'zoom-in' || command === 'zoom-out' || command === 'zoom-50' || command === 'zoom-100' || command === 'zoom-200' || command === 'paste' || command === 'paste-in-place' || command === 'paste-as-rich-text' || command === 'new-page' || command === 'eraser-or-prototype' || command === 'toggle-pixel-grid' || command === 'toggle-pixel-preview' || command === 'toggle-rulers' || command === 'toggle-lock-guides' || command === 'reset-ruler-origin' || command === 'page-setup' || command === 'print-document' || command === 'toggle-layout-grids' || command === 'toggle-outlines' || command === 'toggle-pixel-snapping' || command === 'toggle-left-sidebar' || command === 'toggle-right-inspector') return undefined
  if (command === 'select-all' || command === 'zoom-fit') return page?.children.length ? undefined : phrase(locale, '当前页面没有图层', 'This page has no layers')
  if (command === 'select-all-force') return page?.children.length ? undefined : phrase(locale, '当前页面没有图层', 'This page has no layers')
  if (command === 'select-all-top-level') return selectTopLevelCanvasIds(doc, editor.state.page).length ? undefined
    : phrase(locale, '当前页面没有可选的顶层画框或图形', 'This page has no selectable top-level frames or graphics')
  if (command === 'zoom-next-frame' || command === 'zoom-previous-frame') {
    const hasFrame = !!page?.children.some(id => {
      const node = doc.nodes[id]
      return !!node?.visible && (node.kind === 'frame' || node.kind === 'section')
    })
    return hasFrame ? undefined : phrase(locale, '当前页面没有画板', 'This page has no frames')
  }
  if (command === 'next-page' || command === 'previous-page') {
    const pages = realPages(doc)
    const index = pages.findIndex(item => item.id === editor.state.page)
    if (command === 'next-page' && (index < 0 || index >= pages.length - 1)) return phrase(locale, '已经是最后一页', 'Already on the last page')
    if (command === 'previous-page' && index <= 0) return phrase(locale, '已经是第一页', 'Already on the first page')
    return undefined
  }
  if (command === 'copy' || command === 'copy-as-png' || command === 'copy-as-svg' || command === 'copy-as-css' ||
      command === 'copy-as-css-all' || command === 'copy-as-animated-svg' ||
      command === 'copy-as-html' || command === 'copy-as-tailwind' || command === 'copy-as-swiftui' || command === 'copy-as-compose')
    return nodes.length ? undefined : none
  if (command === 'copy-properties' || command === 'copy-fills' || command === 'copy-strokes' || command === 'copy-effects')
    return nodes.length === 1 ? undefined : phrase(locale, '请选择一个来源图层', 'Select one source layer')
  if (command === 'select-children') {
    if (!nodes.length) return none
    return navigateSelection(doc, editor.state.page, editor.state.selection, 'children', editor.parentMap(), context.uiMode === 'sketch')
      ? undefined : phrase(locale, '所选图层没有可选子级', 'The selected layers have no selectable children')
  }
  if (command === 'select-parent') {
    if (!nodes.length) return none
    return navigateSelection(doc, editor.state.page, editor.state.selection, 'parent', editor.parentMap(), context.uiMode === 'sketch')
      ? undefined : phrase(locale, '所选图层没有父容器', 'The selected layers have no parent container')
  }
  if (command === 'sketch-send-components') return sendSelection(editor)?.components ? undefined :
    phrase(locale, '请选择组件源', 'Select component sources')
  if (command === 'sketch-send-to' || command === 'sketch-send-new-page') return sendSelection(editor) ? undefined :
    phrase(locale, '请选择顶层画框、图形、组件源或分区', 'Select top-level frames, graphics, component sources or sections')
  if (command === 'sketch-move-to-frame') return mutable() ??
    phrase(locale, '请选择顶层画框内可自由移动的嵌套图层', 'Select nested layers that can be freely positioned in their top-level frame')
  if (command === 'sketch-move-up' || command === 'sketch-move-to-top') {
    const owned = mutable()
    if (owned) return owned
    const parents = editor.parentMap()
    const roots = pageMoveRoots(doc, editor.state.page, editor.state.selection, parents, true)
    return roots?.some(id => parents.get(id) !== editor.state.page)
      ? undefined : phrase(locale, '所选图层已在页面顶层，无法继续上移', 'The selected layers are already at the page root')
  }
  if (command.startsWith('select-')) return nodes.length ? undefined : none
  if (command === 'zoom-selection' || command === 'center-selection') return nodes.length ? undefined : none
  if (command === 'lock-selection' || command === 'unlock-selection' || command === 'hide-selection' || command === 'show-selection') {
    if (!nodes.length) return none
    const hasLock = lockedSelectionIds(editor).length > 0
    if (command === 'lock-selection') return hasLock ? phrase(locale, '选中的图层已经锁定', 'The selection is already locked') : undefined
    if (command === 'unlock-selection') return hasLock ? undefined : phrase(locale, '选中的图层没有锁定', 'The selection is not locked')
    if (command === 'hide-selection') return nodes.every(node => node.visible) ? undefined : phrase(locale, '选中的图层已经隐藏', 'Some or all selected layers are hidden')
    return nodes.every(node => node.visible) ? phrase(locale, '选中的图层已经显示', 'The selection is already visible') : undefined
  }
  if (command === 'rename') {
    if (!nodes.length) return none
    if (nodes.length > 1 && (lockedSelectionIds(editor).length || nodes.some(node => node.instanceOrigin)))
      return phrase(locale, '当前选择不能批量重命名', 'This selection cannot be batch renamed')
    return undefined
  }
  if (command === 'rename-all') {
    if (!nodes.length) return page?.children.length ? undefined : phrase(locale, '当前页面没有图层', 'This page has no layers')
    if (lockedSelectionIds(editor).length || nodes.some(node => node.instanceOrigin))
      return phrase(locale, '当前选择不能批量重命名', 'This selection cannot be batch renamed')
    return undefined
  }
  if (command === 'rename-with-last-format') {
    if (!nodes.length) return none
    if (!lastBatchRenameFormat(editor)) return phrase(locale, '还没有可复用的重命名格式', 'No rename format has been applied yet')
    if (lockedSelectionIds(editor).length || nodes.some(node => node.instanceOrigin))
      return phrase(locale, '当前选择不能批量重命名', 'This selection cannot be batch renamed')
    return undefined
  }
  if (command === 'convert-to-slot' || command === 'convert-slot-to-frame' || command === 'wrap-in-new-slot' || command === 'reset-slot') {
    return slotCommandReason(command as SlotCommandId, editor, locale)
  }
  if (command === 'push-instance-changes' || command === 'restore-main-component' ||
      command === 'suggest-auto-layout' || command === 'remove-all-auto-layout' || command === 'delete-contents') {
    return figmaObjectCommandReason(command as FigmaObjectCommandId, editor, locale)
  }
  if (command === 'remove-auto-layout') {
    const owned = mutable()
    if (owned) return owned
    if (!(nodes.length === 1 && nodes[0].layout?.mode && nodes[0].layout.mode !== 'none'))
      return phrase(locale, '选中的图层没有自动布局', 'The selection has no auto layout')
    try { prepareLayoutRemove(doc, editor.state.selection, { fresh: true }); return undefined }
    catch (error) { if (error instanceof SelectionCommandError) return localizeSelectionError(error.message, locale); throw error }
  }
  if (command === 'fit-pixel-bounds' || command === 'round-to-pixel') return mutable()
  if (command === 'swap-fills-and-strokes') return mutable() ?? (selectedPaintSwap(editor)?.length ? undefined : phrase(locale, '选区没有可交换的填充或边框', 'No eligible fills or borders in the selection'))
  if (command === 'flatten') {
    const owned = mutable()
    if (owned) return owned
    if (nodes.some(node => (node.kind === 'text' && !node.text.trim().length) || node.kind === 'slice' || node.instance || node.component || node.componentSet))
      return phrase(locale, '切片和组件不能展平', 'Slices and components cannot be flattened')
    return undefined
  }
  if (command === 'outline-stroke') {
    if ((context.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'sketch') {
      return canSketchConvertToOutlines(editor)
        ? undefined
        : phrase(locale, '请选择未锁定的形状、矢量或文字图层', 'Select unlocked shape, vector, or text layers')
    }
    const owned = mutable()
    if (owned) return owned
    if (nodes.some(node => node.instanceOrigin || node.kind === 'slice' ||
        (node.kind === 'text' ? !node.text.trim().length : (node.component || node.instance || node.componentSet))))
      return phrase(locale, '请选择未锁定的形状、矢量或文字图层', 'Select unlocked shape, vector, or text layers')
    if (!nodes.some(node => node.kind === 'text' ? node.text.trim().length > 0 : node.strokes.some(stroke => strokeHasInk(node, stroke))))
      return phrase(locale, '所选图层没有可轮廓化的描边', 'Selected layers have no visible stroke to outline')
    return undefined
  }
  if (command === 'image-expand' || command === 'image-vectorize') {
    const owned = mutable()
    if (owned) return owned
    if (nodes.length !== 1 || nodes[0].fills.filter(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string').length !== 1)
      return phrase(locale, '请选择一个未锁定的图片图层', 'Select one unlocked image layer')
    return undefined
  }
  if (command === 'convert-vector') {
    const owned = mutable()
    if (owned) return owned
    if (!nodes.length || nodes.some(node => container(node) || node.kind === 'text' || node.kind === 'slice')) return phrase(locale, '请选择形状或矢量图层', 'Select shape or vector layers')
    if (nodes.every(node => node.kind === 'vector')) return phrase(locale, '已经是矢量', 'Already a vector')
    return undefined
  }
  if (command === 'convert-section') {
    const owned = mutable()
    if (owned) return owned
    if (!nodes.length || nodes.some(node => node.kind !== 'frame' || node.component || node.instance || node.componentSet))
      return phrase(locale, '请选择未设为组件的画板', 'Select frames that are not components')
    return undefined
  }
  if (command === 'go-to-main-component') {
    if (nodes.length !== 1) return phrase(locale, '请选择一个组件实例', 'Select one component instance')
    return componentSourceId(doc, nodes[0].id, editor.parentMap())
      ? undefined
      : phrase(locale, '请选择关联到主组件的实例', 'Select an instance linked to a main component')
  }
  if (command === 'detach-text-on-path') {
    const owned = mutable()
    if (owned) return owned
    return nodes.some(node => node.kind === 'text' && !!node.textPath && !node.locked)
      ? undefined
      : phrase(locale, '请选择已附加到路径的文本图层', 'Select a text layer attached to a path')
  }
  if (command === 'detach-instance' || command === 'sketch-detach-all-contents') {
    if ((context.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'sketch')
      return canDetachSketchSymbols(editor) ? undefined : phrase(locale, '请选择本地组件或实例', 'Select a local component or instance')
    const owned = mutable()
    if (owned) return owned
    if (nodes.length !== 1 || !nodes[0].instance) return phrase(locale, '请选择一个组件实例', 'Select one component instance')
    return undefined
  }
  if (command === 'paste-over-selection') {
    const owned = mutable()
    if (owned) return owned
    if (context.profile === 'figma-like' && editor.topSelection().length !== 1)
      return phrase(locale, '此快捷键方案的覆盖粘贴需要一个目标', 'Paste over selection needs one target in this shortcut profile')
    return undefined
  }
  if (isSketchPrototypeEdit(command)) return canEditSketchPrototype(editor, command) ? undefined :
    phrase(locale, '请选择可执行该原型操作的图层', 'Select a layer that supports this prototype action')
  if (command === 'sketch-create-interaction' || command === 'sketch-link-back' || command === 'sketch-auto-link-right')
    return !editor.state.selection.length && command === 'sketch-create-interaction' || sketchWireSources(editor).length
      ? undefined : phrase(locale, '请选择可创建链接的图层', 'Select an editable layer for navigation')
  if (command === 'fit-frame-content') {
    const owned = mutable()
    if (owned) return owned
    const topIds = editor.topSelection()
    const target = topIds.length === 1 ? doc.nodes[topIds[0]] : undefined
    if (!target || !canFitFrameContents(doc, target, (context.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'sketch'))
      return phrase(locale, '请选择单个文字图层、带布局的组件实例或包含内容的画框、分区', 'Select one text layer, a component instance with layout, or a frame or section with content')
    return undefined
  }
  if (command === 'section-selection') {
    const owned = mutable()
    if (owned) return owned
    const admitted = selectionCommandAdmission(doc, editor.state.selection, 'section-wrap', editor.parentMap())
    return admitted.ok ? undefined : phrase(locale, '请在页面或自由布局分区中选择图层', 'Select layers on the page or in a freeform section')
  }
  if (command === 'sketch-container-section') return mutable() ??
    phrase(locale, '请选择页面或分区中的画框、图形或编组', 'Select a frame, graphic or group on the page or in a section')
  if (command === 'mask-image') {
    const owned = mutable()
    if (owned) return owned
    return canApplyMaskImage(editor) ? undefined
      : phrase(locale, '请选择一个不含透明像素的未锁定图像图层', 'Select an unlocked image layer without alpha transparency')
  }
  if (command === 'mask-selection') {
    const owned = mutable()
    if (owned) return owned
    const top = editor.topSelection()
    if (top.some(id => {
      const node = doc.nodes[id]
      return !node || node.kind === 'slice' || node.kind === 'section' || !!node.componentSet
    })) return phrase(locale, '切片、分区和组件集不能用作蒙版', 'Slices, sections and component sets cannot be masks')
    const mode = context.uiMode ?? interfacePreference.getSnapshot().uiMode
    if (editor.state.selection.length > 1 && top.length < 2)
      return phrase(locale, '请在同一容器内选择两个图层', 'Select two layers in the same container')
    if (mode === 'sketch') {
      if (top.length === 1) {
        const target = doc.nodes[top[0]]
        if (!target || target.instanceOrigin || (!target.visible && !target.mask))
          return phrase(locale, '请选择可见图层', 'Select a visible layer')
      }
      return undefined
    }
    return top.length < 2 ? phrase(locale, '蒙版编组至少需要选择两个图层', 'Mask grouping requires at least two nodes') : undefined
  }
  if (command === 'ignore-underlying-mask') return mutable() ??
    phrase(locale, '请选择可忽略底层蒙版的普通图层', 'Select a non-mask layer outside instance content')
  if (command === 'ungroup') {
    const owned = mutable()
    if (owned) return owned
    const result = selectionCommandAdmission(doc, editor.state.selection, 'unwrap', editor.parentMap())
    return result.ok ? undefined : localizeSelectionError(result.message, locale)
  }
  if (TEXT_COMMANDS.has(command)) {
    if (command === 'increase-text-indentation' || command === 'decrease-text-indentation') {
      const owned = mutable()
      if (owned) return owned
    }
    if (!nodes.length) return none
    return nodes.some(node => node.kind === 'text') ? undefined
      : phrase(locale, '请选择文本图层', 'Select text layers')
  }
  if (isSketchSelectivePasteCommand(command) || command === 'paste-properties-no-corners' || command === 'duplicate-without-interactions') {
    return mutable()
  }
  if (isSketchImageCommand(command)) {
    if (command === 'sketch-reduce-file-size') {
      if (editor.readOnly) return phrase(locale, '只读文档无法修改', 'Read-only document cannot be modified')
      return canReduceFileSize(editor) ? undefined : phrase(locale, '当前文档没有可优化的嵌入图像', 'This document has no embedded images to reduce')
    }
    if (command === 'sketch-image-replace') {
      return canReplaceImageLayer(editor) ? undefined : phrase(locale, '请选择一个未锁定的图像图层', 'Select one unlocked image layer')
    }
    if (command === 'sketch-image-trim-transparency') {
      return canTrimImageTransparency(editor) ? undefined : phrase(locale, '请选择未锁定的嵌入位图图层', 'Select unlocked embedded bitmap layers')
    }
    if (command === 'sketch-image-reduce-size') {
      if (editor.readOnly) return phrase(locale, '只读文档无法修改', 'Read-only document cannot be modified')
      return canReduceImageSize(editor) ? undefined : phrase(locale, '请选择未锁定的图像图层', 'Select unlocked image layers')
    }
    if (command === 'sketch-image-replace-with-fill') {
      return canReplaceImageWithFill(editor) ? undefined : phrase(locale, '请选择未锁定的图像图层', 'Select unlocked image layers')
    }
    return canRemoveImageBackground(editor) ? undefined : phrase(locale, '请选择一个未锁定的嵌入位图图层', 'Select one unlocked embedded bitmap layer')
  }
  if (isSketchSharedStyleCommand(command)) {
    const owned = mutable()
    if (owned) return owned
    const state = sketchSharedStyleMenuState(editor)
    if (state.kind === 'none') return phrase(locale, '请选择单个图层', 'Select one layer')
    if (command === 'sketch-style-create') return undefined
    if (!state.linked) return phrase(locale, '所选图层未应用共享样式', 'The selected layer has no linked shared style')
    if (command === 'sketch-style-unlink' || command === 'sketch-style-unlink-update') {
      return state.library ? undefined : phrase(locale, '所选样式不是库样式', 'This style is not linked to a library')
    }
    if (command === 'sketch-style-rename') {
      return !state.library ? undefined : phrase(locale, '仅本地样式支持重命名', 'Only local styles can be renamed')
    }
    if (command === 'sketch-style-update') {
      return !state.library ? undefined : phrase(locale, '库样式请先取消库链接后再更新', 'Unlink from library before updating')
    }
    if (command === 'sketch-style-reset') {
      return state.overridden ? undefined : phrase(locale, '当前样式没有覆盖项', 'This style has no overrides to reset')
    }
    if (command === 'sketch-style-include-corners') {
      return state.kind === 'layer' && !state.library ? undefined : phrase(locale, '仅本地图层样式支持“包含圆角”', 'Available for local layer styles only')
    }
    if (command === 'sketch-style-include-color' || command === 'sketch-style-include-alignment') {
      return state.kind === 'text' && !state.library ? undefined : phrase(locale, '仅本地文本样式支持该选项', 'Available for local text styles only')
    }
    return undefined
  }
  if (command === 'sketch-replace-with-component' || command === 'sketch-replace-layer-style' || command === 'sketch-replace-text-style') {
    const owned = mutable()
    if (owned) return owned
    const kind = command === 'sketch-replace-with-component' ? 'component'
      : command === 'sketch-replace-layer-style' ? 'paint' : 'text'
    return canReplaceSketchSelection(editor, kind) ? undefined
      : phrase(locale,
        kind === 'text' ? '请选择可替换文字样式的文字图层' : kind === 'paint' ? '请选择可替换图层样式的图层' : '请选择可替换为组件的图层',
        kind === 'text' ? 'Select text layers whose text style can be replaced' : kind === 'paint' ? 'Select layers whose layer style can be replaced' : 'Select layers that can be replaced with a component')
  }
  if (isSketchCornerCommand(command)) {
    return canEditSketchCorners(editor) ? undefined : phrase(locale, '请选择支持圆角的形状、画框或分区', 'Select unlocked rectangles, frames, or sections')
  }
  if (command === 'auto-pin-selection' || command === 'auto-pin-contents') {
    const owned = mutable()
    if (owned) return owned
    const parents = editor.parentMap(doc)
    const top = editor.topSelection()
    const eligible = top.some(id => {
      const node = doc.nodes[id]
      if (!node) return false
      if (command === 'auto-pin-selection') {
        const parent = doc.nodes[parents.get(id) ?? '']
        return !!parent && canAutoPinChild(parent, node)
      }
      return node.children.some(childId => {
        const child = doc.nodes[childId]
        return !!child && canAutoPinChild(node, child)
      })
    })
    return eligible ? undefined : phrase(locale, '请选择画框或编组内可自动固定的图层', 'Select layers inside a frame that can be auto-pinned')
  }
  if (command === 'size-to-fill' || command === 'size-to-fill-width' || command === 'size-to-fill-height') {
    const owned = mutable()
    if (owned) return owned
    return canSizeToFill(doc, editor.topSelection(), editor.parentMap())
      ? undefined
      : phrase(locale, '请选择位于容器内的图层', 'Select layers inside a parent container')
  }
  if (command === 'fit-frame-width' || command === 'fit-frame-height') {
    const owned = mutable()
    if (owned) return owned
    const roots = editor.topSelection()
    return roots.length === 1 && canFitFrameContents(doc, doc.nodes[roots[0]], true)
      ? undefined
      : phrase(locale, '请选择单个文字图层或包含内容的画框、分区', 'Select one text layer or a frame or section with content')
  }
  if (command === 'sketch-set-thumbnail') {
    return canSetSketchThumbnail(editor) ? undefined : phrase(locale, '请选择单个未锁定的普通画框', 'Select one unlocked frame')
  }
  if (isSketchStackCommand(command)) {
    const owned = mutable()
    if (owned) return owned
    const stackState = sketchStackMenuState(editor)
    if (!stackState.active) return phrase(locale, '请选择启用了层叠布局的容器', 'Select a Stack container')
    if (command.startsWith('sketch-stack-wrap-') && !stackState.wrap) {
      return phrase(locale, '请先启用层叠换行', 'Enable Stack Wrap first')
    }
    return undefined
  }
  if (['toggle-rotation-origin', 'style-add-tint', 'style-add-fill', 'style-add-border', 'style-add-shadow', 'style-add-inner-shadow', 'sketch-remove-unused-styles', 'convert-groups-to-frames'].includes(command) && !nodes.length)
    return none
  if (command === 'style-add-shadow' || command === 'style-add-inner-shadow') {
    const owned = mutable()
    if (owned) return owned
    const kind = command === 'style-add-shadow' ? 'shadow' : 'inner-shadow'
    if ((context.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'sketch' &&
        nodes.every(node => !canAddSketchEffect(kind, node.effects, node))) {
      return phrase(locale, '当前图层已存在同类效果', 'This effect kind is already applied')
    }
    return undefined
  }
  if (command === 'style-add-tint' || command === 'style-add-fill' || command === 'style-add-border') {
    const owned = mutable()
    if (owned) return owned
    const fills = command !== 'style-add-border'
    const limit = Math.min(16, fills ? resourceLimits().maxFillsPerLayer : resourceLimits().maxStrokesPerLayer)
    if (nodes.every(node => (fills ? node.fills.length : node.strokes.length) >= limit))
      return phrase(locale, fills ? `填充数量已达上限（${limit}）` : `描边数量已达上限（${limit}）`,
        fills ? `Fill limit reached (${limit})` : `Stroke limit reached (${limit})`)
  }
  if (command === 'sketch-transform') {
    if (nodes.length !== 1) return phrase(locale, '请选择单个图层', 'Select one layer')
    if (nodes[0].kind === 'slice') return phrase(locale, '切片不支持变换', 'Slices cannot be transformed')
    return mutable()
  }
  if (command === 'copy-as-text' || command === 'hide-other-layers') return nodes.length ? undefined : none
  if (command === 'set-default-properties') return nodes.length === 1 ? undefined : phrase(locale, '请选择一个图层', 'Select one layer')
  if (command === 'pack-horizontal' || command === 'pack-vertical' || command === 'tidy-selection') {
    const owned = mutable()
    if (owned) return owned
    return editor.topSelection().length >= 2 ? undefined : phrase(locale, '至少选择两个图层', 'Select at least two layers')
  }
  if (command === 'distribute-left' || command === 'distribute-horizontal-centers' || command === 'distribute-right'
    || command === 'distribute-top' || command === 'distribute-vertical-centers' || command === 'distribute-bottom') {
    const owned = mutable()
    if (owned) return owned
    return editor.topSelection().length >= 3 ? undefined : phrase(locale, '至少选择三个图层', 'Select at least three layers')
  }
  if (command === 'bring-to-front' || command === 'bring-forward') {
    const owned = mutable()
    if (owned) return owned
    return sketchSelectionCommands(editor).canBringForward ? undefined
      : phrase(locale, '所选图层已经在最前面', 'The selected layers are already at the front')
  }
  if (command === 'send-backward' || command === 'send-to-back') {
    const owned = mutable()
    if (owned) return owned
    return sketchSelectionCommands(editor).canSendBackward ? undefined
      : phrase(locale, '所选图层已经在最后面', 'The selected layers are already at the back')
  }
  if (command === 'group' || command === 'frame-selection' || command === 'create-component' || command === 'auto-layout'
    || command === 'convert-frame' || command === 'convert-group' || command === 'toggle-aspect-ratio-lock'
    || command === 'cut' || command === 'delete' || command === 'duplicate' || command === 'paste-to-replace' || command === 'paste-properties'
    || command === 'flip-horizontal' || command === 'flip-vertical'
    || command === 'rotate-180' || command === 'rotate-90-left' || command === 'rotate-90-right'
    || command === 'sketch-clip-content' || command === 'pin-left' || command === 'pin-right' || command === 'pin-top'
    || command === 'pin-bottom' || command === 'pin-all' || command === 'pin-none' || command === 'reset-pins'
    || command === 'sketch-width-fixed' || command === 'sketch-width-fit' || command === 'sketch-width-fill' || command === 'sketch-width-relative'
    || command === 'sketch-height-fixed' || command === 'sketch-height-fit' || command === 'sketch-height-fill' || command === 'sketch-height-relative'
    || command === 'toggle-sketch-fills' || command === 'toggle-sketch-borders' || command === 'style-move-fills-to-tints'
    || command === 'style-copy-fills-to-tints' || command === 'style-set-default-style' || command === 'sketch-text-on-path'
    || command === 'sketch-refresh-data' || command === 'toggle-text-underline') {
    return mutable()
  }
  return undefined
}

function availability(editor: Editor, action: CommandSearchAction, context: ShortcutContext, locale: InterfaceLocale, menuDisabled: boolean | undefined) {
  if (action.kind === 'command' && action.command === 'paste-here')
    return { disabled: true, reason: phrase(locale, '粘贴位置无效', 'Paste here needs a point on the canvas') }
  const readOnly = writeActionReadOnlyReason(editor, action, context, locale)
  if (readOnly) return { disabled: true, reason: readOnly }
  const activeBlock = busyOrInteractionBlock(editor, locale)
  if (activeBlock) return { disabled: true, reason: activeBlock }
  if (menuDisabled === false) return { disabled: false }
  const reason = explain(editor, action, context, locale)
  if (menuDisabled === true) return { disabled: true, reason: reason ?? commandSearchText[locale].unavailable }
  return reason ? { disabled: true, reason } : { disabled: false }
}

/** Every row is an existing editor, alignment, or geometry command. Search text is not stored. */
/** Shared styles, variables and Sketch templates are first-class searchable
 * rows in the Figma quick actions and Sketch command bar. They are cached
 * document resources, so no text is embedded in the result ledger. */
function librarySearchRows(editor: Editor, locale: InterfaceLocale, context?: ReadOnlyContext): CommandSearchEntry[] {
  const { doc, selection, busy } = editor.state
  const mode = context?.uiMode ?? interfacePreference.getSnapshot().uiMode
  const nodes = selection.map(id => doc.nodes[id]).filter((node): node is DesignNode => !!node)
  const rows: CommandSearchEntry[] = []
  let order = 0
  const push = (entry: Omit<CommandSearchEntry, 'order' | 'disabled' | 'reason'> & { disabled?: boolean; reason?: string }) => {
    rows.push({ ...entry, order: order++, disabled: !!entry.disabled || busy, reason: entry.reason })
  }
  const readOnly = readOnlyBlock(editor, context, locale)
  const selectionLocked = selection.length > 0 && lockedSelectionIds(editor).length > 0
  for (const [id, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    if (sketchAssetDisabled(doc, style.kind === 'text' ? 'text' : 'layer', id)) continue
    const fields = style.kind === 'text' ? ['textStyle'] as const
      : style.kind === 'effect' ? ['effects'] as const
        : style.kind === 'grid' ? ['layoutGrids'] as const
          : [
              ...(Array.isArray(style.value) && style.value.length ? ['fills'] as const : []),
              ...(style.strokes?.length ? ['strokes'] as const : []),
            ]
    const targets = nodes.filter(node => node.kind !== 'slice' && (
      style.kind === 'text' ? node.kind === 'text'
        : style.kind === 'effect' ? true
          : style.kind === 'grid' ? supportsLayoutGridStyle(node)
            : fields.some(field => field === 'fills' || field === 'strokes')))
    const sketchInsert = !selection.length && mode === 'sketch' &&
      ['text', 'paint', 'effect', 'grid'].includes(style.kind)
    const reason = readOnly ?? (sketchInsert ? (editor.interactionActive ? phrase(locale, '请先结束拖动', 'Finish the drag first') : undefined)
      : !selection.length ? phrase(locale, '没有选中图层', 'Select at least one node')
      : selectionLocked ? phrase(locale, '选区或父级已锁定', 'Selection or an affected ancestor is locked')
        : !fields.length ? phrase(locale, '样式没有可应用的填充或描边', 'This style has no paints to apply')
          : !targets.length ? phrase(locale, '所选图层不能应用此样式', 'The selection cannot use this style')
            : editor.interactionActive ? phrase(locale, '请先结束拖动', 'Finish the drag first') : undefined)
    const styleCategory: SketchComponentCategory = style.kind === 'text' ? 'text' : 'layer'
    const styleKeywords = assetDescription(doc, styleCategory, id)
    const styleAliases = [phrase(locale, '应用共享样式', 'Apply shared style'), style.kind, ...fields]
    if (styleKeywords?.trim()) styleAliases.push(styleKeywords)
    push({
      id: `apply-style-${id}`, label: style.name,
      aliases: [...styleAliases, phrase(locale, '插入共享样式', 'Insert shared style')],
      detail: sketchInsert ? phrase(locale, '插入共享样式', 'Insert shared style') : phrase(locale, '共享样式', 'Shared style'), group: 'style',
      ...(style.kind !== 'grid' ? { asset: { category: styleCategory, id, name: style.name } } : {}),
      disabled: !!reason, reason, action: { kind: 'apply-style', styleId: id },
    })
  }
  for (const [id, variable] of Object.entries(doc.designSystem?.variables ?? {})) {
    if (sketchAssetDisabled(doc, 'color', id)) continue
    const targets = nodes.filter(node => !!quickBindVariablePath(variable, node))
    const reason = readOnly ?? (!selection.length ? phrase(locale, '没有选中图层', 'Select at least one node')
      : selectionLocked ? phrase(locale, '选区或父级已锁定', 'Selection or an affected ancestor is locked')
        : !variable.kind || (variable.kind !== 'color' && variable.kind !== 'number' && variable.kind !== 'string' && variable.kind !== 'boolean')
          ? phrase(locale, '此变量类型不能直接应用', 'This variable type cannot be applied directly')
          : !targets.length ? phrase(locale, '所选图层没有兼容的可绑定属性', 'The selection has no compatible binding')
            : editor.interactionActive ? phrase(locale, '请先结束拖动', 'Finish the drag first') : undefined)
    const variableKeywords = assetDescription(doc, 'color', id)
    const variableAliases = [phrase(locale, '应用变量', 'Apply variable'), variable.kind, variable.collection]
    if (variableKeywords?.trim()) variableAliases.push(variableKeywords)
    push({
      id: `bind-variable-${id}`, label: variable.name,
      aliases: variableAliases,
      detail: phrase(locale, '变量', 'Variable'), group: 'variables',
      ...(variable.kind === 'color' ? { asset: { category: 'color' as const, id, name: variable.name } } : {}),
      disabled: !!reason, reason, action: { kind: 'bind-variable', variableId: id },
    })
  }
  if (mode === 'sketch') {
    for (const graphic of [false, true]) for (const { node, library } of sketchTemplates(doc, graphic)) {
      if (library && sketchLibraryDisabled(library)) continue
      const reason = readOnly ?? (busy || editor.interactionActive
        ? phrase(locale, '请先结束当前操作', 'Finish the current operation first') : undefined)
      const templateCategory: SketchComponentCategory = graphic ? 'graphics' : 'frames'
      const templateKeywords = assetDescription(doc, templateCategory, node.id)
      const templateAliases = [phrase(locale, graphic ? '图形模板' : '画框模板', graphic ? 'Graphic template' : 'Frame template'), library ?? '']
      if (templateKeywords?.trim()) templateAliases.push(templateKeywords)
      push({
        id: `place-template-${node.id}`, label: node.name,
        aliases: templateAliases,
        detail: phrase(locale, graphic ? '图形模板' : '画框模板', graphic ? 'Graphic template' : 'Frame template'),
        group: 'templates', disabled: !!reason, reason,
        asset: { category: templateCategory, id: node.id, name: node.name },
        action: { kind: 'place-template', templateId: node.id },
      })
    }
  }
  return rows
}

export function commandSearchEntries(
  editor: Editor,
  context: ShortcutContext,
  locale: InterfaceLocale,
  options?: { plugins?: readonly DeclaredPlugin[] },
): CommandSearchEntry[] {
  const mode = context.uiMode ?? interfacePreference.getSnapshot().uiMode
  const layoutContext = shortcutContextForLayout({ ...context, uiMode: mode })
  const menu = new Map(canvasMenuItems(editor, layoutContext).map(item => [item.command, item]))
  const multiple = editor.state.selection.length > 1
  // One ancestor walk for the whole catalog: the selection cannot change while
  // this synchronous build runs, so the three callers below share one answer.
  const lockedIds = lockedSelectionIds(editor)
  const lockedParent = lockedIds.some(id => !editor.state.selection.includes(id))
  const menuPaths = commandMenuPaths(mode, locale)
  const entries: CommandSearchEntry[] = []
  const push = (entry: Omit<CommandSearchEntry, 'order' | 'disabled' | 'reason'> & { action: CommandSearchAction; menuDisabled?: boolean }) => {
    const state = availability(editor, entry.action, layoutContext, locale, entry.menuDisabled)
    const menuPath = entry.menuPath ?? (entry.action.kind === 'command' ? menuPaths.get(entry.action.command) : undefined)
    const emptyRank = emptyQueryRank(mode, entry.id, entry.action)
    entries.push({ ...entry, ...state, ...(menuPath ? { menuPath } : {}), emptyRank, order: entries.length })
  }
  for (const spec of catalog) {
    if (!supportsCatalogCommand(spec.command, mode, layoutContext.profile, layoutContext.figmaDraw === true, layoutContext.figmaDev === true)) continue
    const presented = forms(spec, locale, mode, multiple, lockedParent)
    if (spec.command==='sketch-auto-link-right' && mode==='sketch') {
      presented.label=autoLinkLabel(locale)
      presented.aliases=[autoLinkLabel(locale==='en'?'zh-CN':'en')]
    }
    if (spec.command === 'create-component' && mode === 'sketch') {
      const action = sketchComponentAction(editor.state.doc, editor.topSelection(), editor.parentMap())
      presented.label = sketchComponentActionLabel(action, locale)
      presented.aliases = [sketchComponentActionLabel(action, locale === 'en' ? 'zh-CN' : 'en')]
    }
    const keys = presentedShortcut(spec.command, layoutContext)
    push({
      id: spec.command, label: presented.label, aliases: presented.aliases, group: spec.group, ...keys,
      action: { kind: 'command', command: spec.command }, menuDisabled: menu.get(spec.command)?.disabled,
    })
  }
  const seen = new Set<string>()
  const tools = localizedToolCommands(locale, mode)
  const otherTools = new Map<string, (typeof tools)[number]>()
  const otherLocale: InterfaceLocale = locale === 'en' ? 'zh-CN' : 'en'
  for (const item of localizedToolCommands(otherLocale, mode)) if (!otherTools.has(item.id)) otherTools.set(item.id, item)
  for (const tool of tools) {
    if (seen.has(tool.id) || !supportsCatalogCommand(tool.id as EditorCommand, mode, layoutContext.profile, layoutContext.figmaDraw === true, layoutContext.figmaDev === true)) continue
    seen.add(tool.id)
    const other = otherTools.get(tool.id)?.label
    const aliases = other && other !== tool.label ? [other] : []
    if (tool.id === 'set-tool-cut') aliases.push('Cut path', '裁切路径')
    const keys = tool.id === 'set-tool-cut' ? {} : presentedShortcut(tool.id, layoutContext)
    push({
      id: tool.id, label: tool.label, aliases, group: 'tools', ...keys,
      action: { kind: 'command', command: tool.id as EditorCommand },
    })
  }
  const alignText = canvasText[locale], otherAlign = canvasText[locale === 'en' ? 'zh-CN' : 'en']
  for (const [id, axis, mode, key] of arrangeSpec) {
    push({
      id, label: alignText[key], aliases: otherAlign[key] === alignText[key] ? [] : [otherAlign[key]], group: 'arrange',
      action: { kind: 'align', axis, mode },
    })
  }
  for (const [id, operation, key] of geometrySpec) {
    if (operation === 'divide' && mode !== 'sketch') continue
    const phraseFor = (targetLocale: InterfaceLocale) => mode === 'figma' && operation !== 'divide'
      ? booleanOperationLabel(operation, targetLocale, 'figma')
      : canvasPhrase(key, targetLocale, mode)
    const label = phraseFor(locale)
    const other = phraseFor(locale === 'en' ? 'zh-CN' : 'en')
    push({
      id, label, aliases: other === label ? [] : [other], group: 'geometry',
      action: { kind: 'geometry', operation },
    })
  }
  if (mode==='sketch') {
    push({id:'sketch-find-color',group:'tools',
      label:phrase(locale,'查找并替换颜色…','Find and Replace Color…'),
      aliases:['replace color','替换颜色'],action:{kind:'find-color'}})
    push({
      id: 'sketch-toggle-agents',
      group: 'tools',
      label: phrase(locale, '显示或隐藏代理', 'Show or Hide Agents'),
      aliases: ['agents', 'ai', 'agent', '代理', '设计助手', '显示或隐藏代理', 'show or hide agents'],
      ...presentedShortcut('sketch-toggle-agents', layoutContext),
      action: { kind: 'sketch-action', action: 'toggle-agents' },
    })
    push({
      id: 'sketch-start-agent-session',
      group: 'tools',
      label: phrase(locale, '开始或恢复会话', 'Start or Resume Session'),
      aliases: ['agent session', 'resume session', 'start session', '会话', '开始会话', '恢复会话', '代理会话'],
      ...presentedShortcut('sketch-start-agent-session', layoutContext),
      action: { kind: 'sketch-action', action: 'start-agent-session' },
    })
    push({
      id: 'sketch-start-mcp-server',
      group: 'tools',
      label: phrase(locale, '启动 MCP 服务器', 'Start MCP Server'),
      aliases: ['mcp', 'mcp server', 'start mcp server', '启动 mcp', '启动 mcp 服务器', 'automation'],
      action: { kind: 'sketch-action', action: 'start-mcp-server' },
    })
    push({
      id: 'sketch-stop-mcp-server',
      group: 'tools',
      label: phrase(locale, '停止 MCP 服务器', 'Stop MCP Server'),
      aliases: ['mcp', 'mcp server', 'stop mcp server', '停止 mcp', '停止 mcp 服务器', 'disable automation'],
      action: { kind: 'sketch-action', action: 'stop-mcp-server' },
    })
    push({
      id: 'sketch-show-prototyping',
      group: 'view',
      label: phrase(locale, '显示原型', 'Show Prototyping'),
      aliases: ['show prototyping', 'prototyping', '显示原型', '原型连线', '显示原型连线'],
      ...presentedShortcut('sketch-show-prototyping', layoutContext),
      action: { kind: 'toggle-sketch-prototyping' },
    })
    push({
      id: 'sketch-new-from-template',
      group: 'file',
      label: phrase(locale, '从模板新建…', 'New from Template…'),
      aliases: ['new from template', 'template', 'new template', '从模板新建', '模板新建', '新建模板'],
      action: { kind: 'sketch-action', action: 'new-from-template' },
    })
    push({
      id: 'sketch-replace-graphic-template',
      group: 'component',
      label: phrase(locale, '替换图形模板…', 'Replace Graphic Template…'),
      aliases: ['replace graphic template', 'replace template', 'graphic template', '替换图形模板', '替换模板', '图形模板'],
      action: { kind: 'sketch-action', action: 'replace-template' },
    })
    push({
      id: 'sketch-insert-text-style',
      group: 'component',
      label: phrase(locale, '插入文字样式…', 'Insert Text Style…'),
      aliases: ['text style', 'insert text style', '文字样式', '插入文字样式'],
      action: { kind: 'sketch-action', action: 'insert-text-style' },
    })
    push({
      id: 'sketch-insert-layer-style',
      group: 'component',
      label: phrase(locale, '插入图层样式…', 'Insert Layer Style…'),
      aliases: ['layer style', 'insert layer style', '图层样式', '插入图层样式'],
      action: { kind: 'sketch-action', action: 'insert-layer-style' },
    })
    push({
      id: 'sketch-insert-frame-template',
      group: 'component',
      label: phrase(locale, '插入画框模板…', 'Insert Frame Template…'),
      aliases: ['frame template', 'insert frame template', '画框模板', '插入画框模板'],
      action: { kind: 'sketch-action', action: 'insert-frame-template' },
    })
    push({
      id: 'sketch-insert-graphic-template',
      group: 'component',
      label: phrase(locale, '插入图形模板…', 'Insert Graphic Template…'),
      aliases: ['graphic template', 'insert graphic template', '图形模板', '插入图形模板'],
      action: { kind: 'sketch-action', action: 'insert-graphic-template' },
    })
    push({
      id: 'sketch-show-in-assets',
      group: 'component',
      label: phrase(locale, '在资源视图中显示', 'Show in Assets View'),
      aliases: ['show in assets view', 'assets view', '在资源视图中显示', '查看组件源'],
      action: { kind: 'sketch-action', action: 'show-in-assets' },
    })
    push({
      id: 'sketch-add-library',
      group: 'libraries',
      label: phrase(locale, '添加 / 导入组件库…', 'Add / Import Library…'),
      aliases: [
        'add library', 'import library', 'library', 'libraries', 'open library',
        '添加组件库', '导入组件库', '组件库', '导入组件库文件',
      ],
      action: { kind: 'sketch-action', action: 'add-library' },
    })
    push({
      id: 'sketch-manage-libraries',
      group: 'libraries',
      label: phrase(locale, '管理组件库…', 'Manage Libraries…'),
      aliases: ['manage libraries', 'library settings', 'manage library', '管理组件库', '组件库设置', '组件库'],
      action: { kind: 'sketch-action', action: 'manage-libraries' },
    })
    push({
      id: 'preview-prototype',
      group: 'prototype',
      label: phrase(locale, '预览原型…', 'Preview Prototype…'),
      aliases: ['preview prototype', 'preview', 'prototype', '预览原型', '原型预览', '播放原型'],
      shortcut: formatShortcutCombo('Mod+P', layoutContext.platform),
      combo: 'Mod+P',
      menuPath: menuPaths.get('preview-prototype'),
      action: { kind: 'sketch-action', action: 'preview-prototype' },
    })
    push({
      id: 'sketch-document-settings',
      group: 'file',
      label: phrase(locale, '文档设置…', 'Document Settings…'),
      aliases: ['document settings', 'settings', 'fonts', 'color profile', '文档设置', '文档属性', '色彩配置'],
      shortcut: formatShortcutCombo('Mod+Shift+,', layoutContext.platform),
      combo: 'Mod+Shift+,',
      menuPath: menuPaths.get('sketch-document-settings'),
      action: { kind: 'sketch-action', action: 'document-settings' },
    })
    push({
      id: 'sketch-show-canvas',
      group: 'view',
      label: phrase(locale, '画布', 'Canvas'),
      aliases: ['canvas', 'show canvas', '画布', '显示画布', '切换到画布'],
      shortcut: formatShortcutCombo('Ctrl+1', layoutContext.platform),
      combo: 'Ctrl+1',
      menuPath: menuPaths.get('sketch-show-canvas'),
      action: { kind: 'sketch-action', action: 'show-canvas' },
    })
    push({
      id: 'sketch-show-assets',
      group: 'view',
      label: phrase(locale, '资源', 'Assets'),
      aliases: ['assets', 'assets view', 'components view', 'show assets', '资源', '资源视图', '资产', '资产视图', '显示资源'],
      shortcut: formatShortcutCombo('Ctrl+2', layoutContext.platform),
      combo: 'Ctrl+2',
      menuPath: menuPaths.get('sketch-show-assets'),
      action: { kind: 'sketch-action', action: 'show-assets' },
    })
    push({
      id: 'sketch-focus-layers',
      group: 'view',
      label: phrase(locale, '聚焦图层列表', 'Focus Layer List'),
      aliases: ['focus layer list', 'focus layers', 'layers', '聚焦图层列表', '聚焦图层'],
      ...presentedShortcut('sketch-focus-layers', layoutContext),
      menuPath: menuPaths.get('sketch-focus-layers'),
      action: { kind: 'sketch-action', action: 'sketch-focus-layers' },
    })
    push({
      id: 'sketch-collapse-layers',
      group: 'view',
      label: phrase(locale, '折叠所有编组', 'Collapse All Groups'),
      aliases: ['collapse all groups', 'collapse layers', 'collapse groups', '折叠所有编组', '折叠图层'],
      ...presentedShortcut('sketch-collapse-layers', layoutContext),
      menuPath: menuPaths.get('sketch-collapse-layers'),
      action: { kind: 'sketch-action', action: 'sketch-collapse-layers' },
    })
    push({
      id: 'sketch-reveal-layer',
      group: 'view',
      label: phrase(locale, '在图层列表中显示所选内容', 'Reveal Selection in Layer List'),
      aliases: ['reveal selection in layer list', 'reveal layer', 'locate layer', '在图层列表中显示所选内容', '定位选中图层', '显示所选图层'],
      shortcut: formatShortcutCombo('Mod+Shift+J', layoutContext.platform),
      combo: 'Mod+Shift+J',
      menuPath: menuPaths.get('sketch-reveal-layer'),
      action: { kind: 'sketch-action', action: 'sketch-reveal-layer' },
    })
    push({
      id: 'sketch-find-layer',
      group: 'selection',
      label: phrase(locale, '查找图层', 'Find Layer'),
      aliases: ['find layer', 'search layer', 'filter layers', '查找图层', '搜索图层', '筛选图层'],
      shortcut: formatShortcutCombo('Mod+Alt+F', layoutContext.platform),
      combo: 'Mod+Alt+F',
      menuPath: menuPaths.get('sketch-find-layer'),
      action: { kind: 'sketch-action', action: 'sketch-find-layer' },
    })
  }
  const selectedNodes = editor.state.selection.map(id => editor.state.doc.nodes[id]).filter(Boolean)
  const canCombine = selectedNodes.length >= 2 && selectedNodes.every(n => !!n.component) && !lockedIds.length
  push({
    id: 'combine-as-variants',
    group: 'component',
    label: phrase(locale, '组合为变体', 'Combine as variants'),
    aliases: ['variants', 'combine as variants', '变体'],
    action: { kind: 'combine-variants' },
    menuDisabled: !canCombine,
  })
  const canResetInst = selectedNodes.length === 1 && !!selectedNodes[0].instance && !lockedIds.length
  push({
    id: 'reset-instance',
    group: 'component',
    label: phrase(locale, '重置实例覆盖', 'Reset all changes'),
    aliases: ['reset instance', 'reset overrides', '重置实例'],
    action: { kind: 'reset-instance' },
    menuDisabled: !canResetInst,
  })
  for (const [panelId, zh, en, aliases] of [
    ['variables', '打开变量面板', 'Open Variables', ['variables', 'tokens', '变量']],
    ['history', '打开历史版本', 'Show Version History', ['version history', 'history', '历史版本']],
    ['export', '打开导出面板…', 'Export…', ['export', '导出']],
    ['dev-mode', '切换开发模式', 'Toggle Dev Mode', ['dev mode', 'inspect', '开发模式']],
    ['code-connect', '打开 Code Connect', 'Open Code Connect', ['code connect', 'codeconnect', 'figma code connect', '代码连接', 'code mapping', '代码映射']],
    ['toggle-ui', '显示/隐藏界面', 'Show/Hide UI', ['toggle ui', 'hide ui', '界面']],
  ] as const) {
    // Dev Mode and Code Connect are Figma-layout surfaces; Sketch has neither.
    // Figma already registers `toggle-ui` in the command catalog above.
    if ((panelId === 'dev-mode' || panelId === 'code-connect') && mode !== 'figma') continue
    if (panelId === 'toggle-ui' && mode === 'figma') continue
    push({
      id: `panel-${panelId}`,
      group: panelId === 'toggle-ui' ? 'view' : 'panels',
      label: phrase(locale, zh, en),
      aliases: [...aliases, zh, en],
      action: { kind: 'open-panel', panel: panelId },
      menuDisabled: false,
    })
  }
  for (const pageItem of realPages(editor.state.doc)) {
    push({
      id: `go-to-page-${pageItem.id}`,
      group: 'pages',
      label: phrase(locale, `前往页面：${pageItem.name}`, `Go to page: ${pageItem.name}`),
      aliases: ['go to page', 'page', '前往页面', pageItem.name],
      detail: pageItem.id === editor.state.page ? phrase(locale, '当前页面', 'Current page') : undefined,
      action: { kind: 'go-to-page', pageId: pageItem.id },
      menuDisabled: false,
    })
  }
  for (const plugin of options?.plugins ?? []) {
    if (!pluginMatchesLayout(plugin, mode)) continue
    const commands: { id: string; name: string }[] = []
    const sketchCommands = plugin.sketchCommandIndex?.commands
    if (Array.isArray(sketchCommands)) {
      for (const row of sketchCommands) {
        if (!row || typeof row !== 'object' || commands.length >= 64) continue
        const value = row as { identifier?: unknown; name?: unknown }
        const id = typeof value.identifier === 'string' ? value.identifier : ''
        const name = typeof value.name === 'string' ? value.name : id
        if (id && name && !commands.some(item => item.id === id)) commands.push({ id, name })
      }
    }
    if (!commands.length) try {
      const manifest = JSON.parse(plugin.manifestText) as {
        commands?: unknown
        menu?: unknown
      }
      const commandRows = Array.isArray(manifest.commands) ? manifest.commands : []
      for (const row of commandRows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue
        const value = row as Record<string, unknown>
        const id = typeof value.identifier === 'string' ? value.identifier
          : typeof value.command === 'string' ? value.command
            : typeof value.id === 'string' ? value.id : ''
        const name = typeof value.name === 'string' ? value.name : id
        if (id && name && !commands.some(item => item.id === id)) commands.push({ id, name })
        if (commands.length >= 64) break
      }
      if (!commands.length) {
        const visitMenu = (rows: unknown) => {
          if (!Array.isArray(rows)) return
          for (const row of rows) {
            if (!row || typeof row !== 'object' || Array.isArray(row) || commands.length >= 64) continue
            const value = row as Record<string, unknown>
            if (Array.isArray(value.menu)) { visitMenu(value.menu); continue }
            const id = typeof value.command === 'string' ? value.command : typeof value.id === 'string' ? value.id : ''
            const name = typeof value.name === 'string' ? value.name : id
            if (id && name && !commands.some(item => item.id === id)) commands.push({ id, name })
          }
        }
        visitMenu(manifest.menu)
      }
    } catch (error) { void error /* Invalid manifests were already rejected by the catalog. */ }
    if (commands.length) {
      for (const [index, command] of commands.entries()) {
        push({
          id: `plugin-${plugin.grant}-command-${index}`,
          group: 'plugins',
          label: phrase(locale, `${plugin.name}：${command.name}`, `${plugin.name}: ${command.name}`),
          aliases: ['plugin', 'run plugin', '插件', plugin.name, plugin.id, command.name, command.id],
          detail: phrase(locale, `插件命令 · ${plugin.name}`, `Plugin command · ${plugin.name}`),
          action: { kind: 'run-plugin', grant: plugin.grant, name: plugin.name, command: command.id },
          menuDisabled: false,
        })
      }
    } else {
      push({
        id: `plugin-${plugin.grant}`,
        group: 'plugins',
        label: phrase(locale, `运行插件：${plugin.name}`, `Run plugin: ${plugin.name}`),
        aliases: ['plugin', 'run plugin', '插件', plugin.name, plugin.id],
        detail: phrase(locale, '插件', 'Plugin'),
        action: { kind: 'run-plugin', grant: plugin.grant, name: plugin.name },
        menuDisabled: false,
      })
    }
  }
  const quickEffects: readonly { id: string; effectKind: 'shadow' | 'inner-shadow' | 'blur' | 'background-blur' | 'motion-blur' | 'fade' | 'glass' | 'clear' | 'pose' | 'perspective'; layout?: UiMode; zh: string; en: string; aliases: readonly string[] }[] = [
    { id: 'effect-add-drop-shadow', effectKind: 'shadow', zh: '添加投影', en: 'Add drop shadow', aliases: ['投影', '阴影', 'drop shadow', 'shadow', '效果', 'effect'] },
    { id: 'effect-add-inner-shadow', effectKind: 'inner-shadow', zh: '添加内阴影', en: 'Add inner shadow', aliases: ['内阴影', 'inner shadow', 'shadow', '效果', 'effect'] },
    { id: 'effect-add-layer-blur', effectKind: 'blur', zh: '添加图层模糊', en: 'Add layer blur', aliases: ['模糊', '图层模糊', '高斯模糊', 'blur', 'layer blur', 'gaussian blur', '效果', 'effect'] },
    { id: 'effect-add-background-blur', effectKind: 'background-blur', zh: '添加背景模糊', en: 'Add background blur', aliases: ['模糊', '背景模糊', 'background blur', 'backdrop blur', 'blur', '效果', 'effect'] },
    { id: 'effect-add-motion-blur', effectKind: 'motion-blur', layout: 'sketch', zh: '添加运动与变焦模糊', en: 'Add Motion & Zoom Blur', aliases: ['模糊', '运动模糊', '动感模糊', '变焦模糊', '缩放模糊', '添加运动和缩放模糊', 'motion blur', 'zoom blur', 'add motion blur', 'add motion & zoom blur', 'blur', '效果', 'effect'] },
    { id: 'effect-add-fade', effectKind: 'fade', layout: 'sketch', zh: '添加渐隐', en: 'Add Fade', aliases: ['淡化', '渐隐', '添加淡化', '添加淡出效果', 'fade', 'add fade', 'progressive alpha', '效果', 'effect'] },
    { id: 'effect-add-glass', effectKind: 'glass', zh: '添加玻璃效果', en: 'Add glass effect', aliases: ['玻璃', '液态玻璃', '毛玻璃', 'glass', 'liquid glass', '效果', 'effect'] },
    { id: 'effect-clear-all', effectKind: 'clear', zh: '清除全部效果', en: 'Remove all effects', aliases: ['删除效果', '移除效果', 'remove effects', 'clear effects'] },
    { id: 'effect-add-3d-transform', effectKind: 'pose', zh: '添加 3D 变换', en: 'Add 3D transform', aliases: ['3d', '3d transform', '3d 变换', '透视变换', 'rotate x', 'rotate y'] },
    { id: 'effect-add-perspective', effectKind: 'perspective', zh: '添加透视', en: 'Add perspective', aliases: ['perspective', '透视', 'camera', '相机'] },
  ]
  for (const item of quickEffects) {
    if (item.layout && item.layout !== mode) continue
    // Sketch's native Style menu already owns Add Shadow / Add Inner Shadow
    // through the catalog. Keeping the generic Figma effect rows too produced
    // two entries for the same action with conflicting disabled states.
    if (mode === 'sketch' && (item.id === 'effect-add-drop-shadow' || item.id === 'effect-add-inner-shadow')) continue
    push({ id: item.id, label: phrase(locale, item.zh, item.en), aliases: [item.zh, item.en, ...item.aliases], group: 'effects', action: { kind: 'effect', effectKind: item.effectKind } })
  }
  const quickPaints: readonly { id: string; target: 'fill' | 'stroke'; op: 'add' | 'clear'; zh: string; en: string; aliases: readonly string[] }[] = [
    { id: 'style-add-fill', target: 'fill', op: 'add', zh: '添加填充', en: 'Add fill', aliases: ['填充', 'fill', 'color', '颜色'] },
    { id: 'style-add-stroke', target: 'stroke', op: 'add', zh: '添加描边', en: 'Add stroke', aliases: ['描边', '边框', 'stroke', 'border'] },
    { id: 'style-clear-fills', target: 'fill', op: 'clear', zh: '清除填充', en: 'Remove fills', aliases: ['删除填充', 'remove fills', 'clear fills'] },
    { id: 'style-clear-strokes', target: 'stroke', op: 'clear', zh: '清除描边', en: 'Remove strokes', aliases: ['删除描边', 'remove strokes', 'clear strokes'] },
  ]
  for (const item of quickPaints) {
    // Sketch's native Style > Add Border row (style-add-border) already owns
    // this action; keeping the generic paint row duplicates Add Border / Add Stroke.
    if (mode === 'sketch' && item.id === 'style-add-stroke') continue
    push({ id: item.id, label: phrase(locale, item.zh, item.en), aliases: [item.zh, item.en, ...item.aliases], group: 'style', action: { kind: 'paint', target: item.target, op: item.op } })
  }
  push({
    id: 'open-plugins',
    label: phrase(locale, '插件管理…', 'Manage plugins…'),
    aliases: ['插件', '运行插件', 'plugin', 'plugins', 'manage plugins'],
    group: 'plugins',
    action: { kind: 'open-plugins' },
  })
  if (mode === 'figma') {
    push({
      id: 'widgets-import',
      label: phrase(locale, '从清单导入小组件…', 'Import widget from manifest…'),
      aliases: ['widget', 'widgets', '小组件', '导入小组件', 'import widget'],
      group: 'plugins',
      action: { kind: 'open-plugins', devAction: 'import-plugin' },
    })
    push({
      id: 'widgets-manage',
      label: phrase(locale, '管理小组件…', 'Manage widgets…'),
      aliases: ['widget', 'widgets', '小组件', '管理小组件', 'manage widgets'],
      group: 'plugins',
      action: { kind: 'open-plugins', view: 'widgets' },
    })
    push({
      id: 'widgets-select-all',
      label: phrase(locale, '选择所有小组件', 'Select all widgets'),
      aliases: ['widget', 'widgets', '小组件', '选择小组件', 'select all widgets'],
      group: 'plugins',
      action: { kind: 'select-all-widgets' },
    })
    push({
      id: 'plugins-import-manifest',
      label: phrase(locale, '从清单导入插件…', 'Import plugin from manifest…'),
      aliases: ['plugin', 'plugins', '插件', '导入插件', 'import plugin', 'manifest'],
      group: 'plugins',
      action: { kind: 'open-plugins', devAction: 'import-plugin' },
    })
    push({
      id: 'plugins-hot-reload',
      label: phrase(locale, '热重载插件', 'Hot reload plugin'),
      aliases: ['plugin', 'plugins', '插件', '热重载', 'hot reload', 'reload plugin'],
      group: 'plugins',
      action: { kind: 'open-plugins', devAction: 'hot-reload' },
    })
    push({
      id: 'plugins-toggle-console',
      label: phrase(locale, '显示/隐藏控制台', 'Show/Hide console'),
      aliases: ['plugin', 'plugins', '插件', '控制台', 'console', 'plugin console'],
      group: 'plugins',
      action: { kind: 'open-plugins', devAction: 'toggle-console' },
    })
  }
  // Context AI actions (Figma 126 selection parity). Prompts route through the
  // existing assistant gateway; image jobs use the host-owned Seedream bridge.
  push({
    id: 'ai-open-assistant',
    label: phrase(locale, '打开 AI 设计助手', 'Open AI design assistant'),
    aliases: ['AI', 'agent', 'assistant', 'ai assistant', '助手', '设计助手', '设计 agent', 'open agent', 'chat', '对话'],
    group: 'ai',
    action: { kind: 'agent-open' },
  })
  push({
    id: 'ai-annotation-queue',
    label: annotationQueueLabel(locale),
    aliases: ['AI', 'annotation', 'annotations', 'annotate', 'annotation queue', 'batch annotate', '标注', '标注队列', '批量标注', '画布标注', 'AI 标注'],
    detail: phrase(locale, '多图层锚点标注，一键合并发送', 'Anchor notes across layers and send them in one batch'),
    group: 'ai',
    action: { kind: 'annotation-queue' },
  })
  const selectionAiAliases: Readonly<Record<SelectionAiAction, readonly string[]>> = {
    'rename-layers': ['AI', 'agent', 'rename', 'rename layers', '智能重命名', '重命名图层', '批量重命名', '重命名'],
    'rewrite-text': ['AI', 'rewrite', 'rewrite this', '改写', '重写', '润色', '改写文本'],
    'shorten-text': ['AI', 'shorten', 'shorten this', '浓缩', '缩写', '精简', '浓缩文本'],
    'translate-text': ['AI', 'translate', 'translate this', '翻译', '翻译文本'],
    'replace-content': ['AI', 'replace content', 'replace text', 'auto layout', '替换内容', '批量替换', '自动布局'],
    'duplicate-with-new-content': ['AI', 'duplicate', 'new content', 'duplicate with new content', '复制并填充', '新内容', '自动布局'],
    'make-prototype': ['AI', 'prototype', 'make prototype', '原型', '原型连线', '自动连线', '连线'],
  }
  for (const action of ['rename-layers', 'rewrite-text', 'shorten-text', 'translate-text', 'replace-content', 'duplicate-with-new-content', 'make-prototype'] as const) {
    push({
      id: `ai-${action}`,
      label: selectionAiLabel(action, locale),
      aliases: [...selectionAiAliases[action]],
      group: 'ai',
      action: { kind: 'selection-ai', action },
    })
  }
  const imageAiAliases: Readonly<Record<DesignImageAiMenuAction, readonly string[]>> = {
    'make-image': ['AI', 'make image', 'edit image', '生成图片', '改图', '重绘', '生成图像', '图像生成'],
    'remove-background': ['AI', 'remove background', 'background', '抠图', '去背景', '去除背景', '抠图去背景'],
    'boost-resolution': ['AI', 'upscale', 'boost resolution', '超分', '提升分辨率', '放大图片'],
    'isolate-object': ['AI', 'isolate object', 'isolate', 'split subject', '分离主体', '主体分离', '对象分离'],
    'erase-object': ['AI', 'erase object', 'erase', 'inpaint', '擦除对象', '对象擦除', '局部重绘'],
  }
  for (const action of ['make-image', 'remove-background', 'boost-resolution', 'isolate-object', 'erase-object'] as const) {
    push({
      id: `ai-image-${action}`,
      label: designImageAiMenuLabel(action, locale),
      aliases: [...imageAiAliases[action]],
      group: 'ai',
      action: { kind: 'image-ai', action },
    })
  }
  push({
    id: 'ai-first-draft',
    label: phrase(locale, 'First Draft 起稿…', 'First Draft…'),
    aliases: ['AI', 'first draft', 'draft', 'firstdraft', '起稿', '初稿', '生成草稿', '主题起稿'],
    detail: phrase(locale, '本地模板与主题预设', 'Local templates and theme presets'),
    group: 'ai',
    action: { kind: 'first-draft' },
  })
  push({
    id: 'ai-local-visual-search',
    label: phrase(locale, '在本地查找相似组件…', 'Search local components visually…'),
    aliases: ['AI', 'visual search', 'similar components', 'search components', 'local components', '相似组件', '视觉检索', '本地组件', '组件检索', '查找组件'],
    detail: phrase(locale, '仅当前文档与已启用本地组件库', 'Current document and enabled local libraries only'),
    group: 'ai',
    action: { kind: 'local-visual-search' },
  })
  // Both layouts index the document's local components/symbols. Keep the
  // insertion action shared with Quick Insert so both surfaces edit through
  // the same transaction.
  for (const row of componentSearchRows(editor, locale, mode, entries.length, readOnlyBlock(editor, layoutContext, locale))) {
    entries.push({ ...row, emptyRank: emptyQueryRank(mode, row.id, row.action) })
  }
  // The Sketch menu and the shared catalog can expose the same visible row
  // (for example Underline on ⌘U). Keep the first presentation only.
  const libraryOffset = entries.length
  entries.push(...librarySearchRows(editor, locale, layoutContext).map(entry => ({
    ...entry,
    emptyRank: emptyQueryRank(mode, entry.id, entry.action),
    order: libraryOffset + entry.order,
  })))
  const seenRows = new Set<string>()
  const seenIds = new Set<string>()
  return entries.filter(entry => {
    const key = `${entry.label}\u0000${entry.combo ?? entry.shortcut ?? ''}`
    const assetRow =
      entry.action.kind === 'insert-component' ||
      entry.action.kind === 'apply-style' ||
      entry.action.kind === 'bind-variable' ||
      entry.action.kind === 'place-template'
    if (seenIds.has(entry.id) || (!assetRow && seenRows.has(key))) return false
    seenIds.add(entry.id)
    if (!assetRow) seenRows.add(key)
    return true
  })
}

function componentSearchRows(editor: Editor, locale: InterfaceLocale, mode: UiMode, orderStart = 0, readOnlyReason?: string): CommandSearchEntry[] {
  const { doc, page, busy } = editor.state
  const parents = editor.parentMap()
  const libraries = new Map<string, string>()
  for (const library of Object.values(doc.designSystem?.libraries ?? {})) {
    for (const id of [...library.componentIds, ...Object.values(library.nodeMap)]) libraries.set(id, library.name)
  }
  const sketch = mode === 'sketch'
  const hideNested = sketch && interfacePreference.getSnapshot().sketchCommandBarHideNested
  const candidates = sketch
    ? sketchComponentEntries(doc, undefined, parents)
        .filter(item => !sketchSymbolDisabled(doc, item.id))
        .filter(({ id }) => {
          if (!hideNested) return true
          let current = parents.get(id)
          for (let depth = 0; current && depth < 128; depth++) {
            const ancestor = doc.nodes[current]
            if (!ancestor || ancestor.component || ancestor.componentSet || ancestor.instance) return false
            current = parents.get(current)
          }
          return true
        })
    : componentSources(doc)
  return candidates.map(({ id, name }, index): CommandSearchEntry => {
    const node = doc.nodes[id]
    const parent = doc.nodes[parents.get(node.id) ?? '']
    const source = libraries.get(node.id) || phrase(locale, '本地组件', 'Local component')
    const variant = Object.values(node.component!.variants).join(' / ')
    const aliases = [source, parent?.componentSet ? parent.name : '', variant]
    if (sketch) {
      aliases.push('symbol', 'symbols', 'component', 'components', '符号', '组件')
      const keywords = assetDescription(doc, 'symbols', node.id, parents)
      if (keywords?.trim()) aliases.push(keywords)
    }
    aliases.push(...componentVisualSearchAliases(editor, node.id, locale))
    return {
      id: `insert-${node.id}`, label: name, aliases,
      detail: variant ? `${source} · ${variant}` : source, group: 'component', order: orderStart + index,
      asset: { category: 'symbols', id: node.id, name },
      disabled: busy || editor.interactionActive || !!readOnlyReason,
      reason: readOnlyReason,
      action: { kind: 'insert-component', id: node.id, session: editor.sessionGeneration, page },
    }
  })
}

export function quickInsertEntries(editor: Editor, locale: InterfaceLocale): CommandSearchEntry[] {
  const mode = interfacePreference.getSnapshot().uiMode
  const readOnlyContext = { uiMode: mode }
  const readOnly = readOnlyBlock(editor, readOnlyContext, locale)
  const rows = componentSearchRows(editor, locale, mode, 0, readOnly)
  // Styles, variables and templates are insertable/runnable from the same
  // dialog in current Figma and Sketch.
  const offset = rows.length
  rows.push(...librarySearchRows(editor, locale, readOnlyContext).map(entry => ({ ...entry, order: offset + entry.order })))
  return rows
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return false
  let at = 0
  for (const char of haystack) {
    if (char === needle[at]) at++
    if (at === needle.length) return true
  }
  return false
}

function initials(text: string): string {
  return text.split(/\s+/).filter(Boolean).map(word => word[0]).join('')
}

type FoldedCommandEntry = {
  source: Pick<CommandSearchEntry, 'label' | 'aliases' | 'shortcut' | 'combo'>
  label: string
  aliases: string[]
  shortcut: string
  combo: string
  compactLabel: string
  compactAliases: string[]
  fuzzy: { compact: string; initials: string }[]
  pinyin: { full: string; initials: string }[]
}
const foldedEntryCache = new WeakMap<CommandSearchEntry, FoldedCommandEntry>()
function foldedEntry(entry: CommandSearchEntry): FoldedCommandEntry {
  const cached = foldedEntryCache.get(entry)
  if (cached && cached.source.label === entry.label && cached.source.shortcut === entry.shortcut &&
      cached.source.combo === entry.combo && cached.source.aliases.length === entry.aliases.length &&
      cached.source.aliases.every((alias, i) => alias === entry.aliases[i])) return cached
  const folded: FoldedCommandEntry = {
    source: { label: entry.label, aliases: [...entry.aliases], shortcut: entry.shortcut, combo: entry.combo },
    label: fold(entry.label),
    aliases: entry.aliases.map(fold),
    shortcut: fold(entry.shortcut ?? '').replace(/ /g, ''),
    combo: fold(entry.combo ?? '').replace(/ /g, ''),
    compactLabel: '',
    compactAliases: [],
    fuzzy: [],
    pinyin: [],
  }
  folded.compactLabel = folded.label.replace(/ /g, '')
  folded.compactAliases = folded.aliases.map(alias => alias.replace(/ /g, ''))
  folded.fuzzy = [entry.label, ...entry.aliases].map(candidate => ({
    compact: fold(candidate).replace(/ /g, ''),
    initials: fold(initials(candidate)),
  }))
  folded.pinyin = [entry.label, ...entry.aliases].flatMap(candidate => pinyinSearchVariants(candidate))
  foldedEntryCache.set(entry, folded)
  return folded
}

function asciiQuery(value: string): boolean {
  return /^[a-z0-9]+$/.test(value)
}

/** Word-start / prefix matching for Latin queries. Substring-only hits inside
 * an unrelated word (`ai` in tailwind/paint/straight) are excluded. */
function foldedBoundaryHit(text: string, token: string): boolean {
  if (!token) return false
  if (!asciiQuery(token)) return text.includes(token)
  const words = text.split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some(word => word === token || word.startsWith(token))) return true
  if (token.length < 3) return false
  const compactWords = words.join('')
  let offset = 0
  for (const word of words) {
    if (compactWords.startsWith(token, offset)) return true
    offset += word.length
  }
  return false
}

/** Same boundary rule for unspaced Latin queries such as `autolayout`. */
function compactBoundaryHit(text: string, compact: string): boolean {
  if (!asciiQuery(compact)) return text.toLowerCase().replace(/\s+/g, '').includes(compact)
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const compactWords = words.join('')
  let offset = 0
  for (const word of words) {
    if (compactWords.startsWith(compact, offset)) return true
    offset += word.length
  }
  return false
}

export function filterCommandSearch(entries: readonly CommandSearchEntry[], query: string): CommandSearchEntry[] {
  const normalized = fold(query)
  if (!normalized) {
    // Recently run rows come first on an empty query; runnable rows always
    // lead disabled ones, then layout-specific high-frequency actions, and the
    // catalog order breaks remaining ties.
    return [...entries].sort((a, b) => Number(a.disabled) - Number(b.disabled) ||
      commandRecentRank(a.id) - commandRecentRank(b.id) ||
      (a.emptyRank ?? DEFAULT_EMPTY_RANK) - (b.emptyRank ?? DEFAULT_EMPTY_RANK) ||
      a.order - b.order)
  }
  const tokens = normalized.split(' ').filter(Boolean)
  const compact = normalized.replace(/ /g, '')
  const asciiCompact = asciiQuery(compact)
  const ranked: { entry: CommandSearchEntry; rank: number }[] = []
  for (const entry of entries) {
    const folded = foldedEntry(entry)
    const shortcutHit = !!compact && (compact === folded.shortcut || compact === folded.combo)
    // Unspaced queries match across word boundaries: `autolayout` finds
    // "Add auto layout" without requiring the user to type the space; Latin
    // substrings only match at a word start so `ai` ignores tailwind/paint.
    const compactHit = !!compact && (
      asciiCompact
        ? compactBoundaryHit(entry.label, compact) || entry.aliases.some(alias => compactBoundaryHit(alias, compact))
        : folded.compactLabel.includes(compact) || folded.compactAliases.some(alias => alias.includes(compact))
    )
    const tokenHit = tokens.every(token =>
      foldedBoundaryHit(folded.label, token) || folded.aliases.some(alias => foldedBoundaryHit(alias, token)))
    const fuzzyHit = !!compact && (compact.length >= 3 || !asciiCompact) && folded.fuzzy.some(candidate =>
      isSubsequence(compact, candidate.compact) || isSubsequence(compact, candidate.initials))
    // Pinyin queries (`juxing`, `duiqi`, `zujian`) match Chinese labels and
    // aliases by full syllable spelling or initials. Short Latin queries only
    // match exact syllables so `ai` does not hit Chinese words ending in "ai".
    const pinyinHit = compact.length >= 2 && folded.pinyin.some(candidate =>
      candidate.full === compact || candidate.initials === compact ||
      (compact.length >= 3 && (candidate.full.includes(compact) || candidate.initials.includes(compact))))
    if (!shortcutHit && !tokenHit && !compactHit && !fuzzyHit && !pinyinHit) continue
    const pinyinExact = compact.length >= 2 && folded.pinyin.some(candidate => candidate.full === compact)
    const pinyinPrefix = compact.length >= 3 && folded.pinyin.some(candidate => candidate.full.startsWith(compact))
    const exactHit = shortcutHit || folded.label === normalized || folded.aliases.includes(normalized)
    const labelBoundary = asciiQuery(normalized)
      ? foldedBoundaryHit(folded.label, normalized)
      : folded.label.startsWith(normalized) || folded.label.includes(normalized)
    const aliasStarts = folded.aliases.some(alias => alias.startsWith(normalized))
    const baseRank = exactHit ? -1 : folded.label.startsWith(normalized) ? 0 : labelBoundary ? 1
      : aliasStarts ? 2
        : compactHit || pinyinExact || pinyinPrefix || tokenHit ? 3 : 4
    const fuzzyOnly = fuzzyHit && !shortcutHit && !tokenHit && !compactHit && !pinyinHit && !exactHit
    // AI quick actions form a dedicated top block for the "AI" keyword.
    const aiBoost = entry.group === 'ai' && (normalized === 'ai' || tokens.includes('ai')) ? -2 : 0
    ranked.push({ entry, rank: (fuzzyOnly ? Math.max(baseRank, 5) : baseRank) + aiBoost })
  }
  ranked.sort((a, b) => Number(a.entry.disabled) - Number(b.entry.disabled) ||
    a.rank - b.rank || commandRecentRank(a.entry.id) - commandRecentRank(b.entry.id) || a.entry.order - b.entry.order)
  return ranked.map(item => item.entry)
}

/** Executes one admitted row. Disabled rows, failed pending drafts, and no-op preconditions do not record recents. */
export async function runCommandSearch(editor: Editor, entry: CommandSearchEntry, context: ShortcutContext, swapTarget?: string, sketchReplace?: SketchReplaceKind): Promise<void> {
  if (entry.disabled) return
  const record = () => recordCommandSearchUse(entry.id)
  const action = entry.action
  const { uiMode, locale } = interfacePreference.getSnapshot()
  const layout = shortcutContextForLayout({ ...context, uiMode })
  if (writeActionReadOnlyReason(editor, action, context, locale) ||
      writeActionReadOnlyReason(editor, action, layout, locale) ||
      editor.state.busy || editor.interactionActive) return
  if (action.kind==='find-color') {requestFindColor(editor);record();return}
  if (action.kind === 'run-plugin') { requestOpenPlugins(action.grant, action.command); record(); return }
  if (action.kind === 'open-plugins') {
    if (action.view === 'widgets') requestOpenWidgetCatalog()
    else requestOpenPlugins(action.grant, action.devAction)
    record(); return
  }
  if (action.kind === 'select-all-widgets') { selectAllWidgets(editor); record(); return }
  if (action.kind === 'sketch-action') { requestSketchWorkspaceAction(editor, action.action); record(); return }
  if (action.kind === 'toggle-sketch-prototyping') {
    interfacePreference.set({ sketchPrototyping: !interfacePreference.getSnapshot().sketchPrototyping })
    record()
    return
  }
  if (action.kind === 'go-to-page') {
    const pageId = action.pageId
    if (editor.state.doc.pages.some(p => p.id === pageId)) {
      editor.switchPage(pageId)
      record()
    }
    return
  }
  if (action.kind === 'open-panel') {
    requestOpenPanel(action.panel)
    record()
    return
  }
  if (action.kind === 'combine-variants') {
    if (commitPendingEdits(editor)) {
      const before = editor.state.version
      editor.combineVariants()
      if (editor.state.version !== before) record()
    }
    return
  }
  if (action.kind === 'reset-instance') {
    const targetId = editor.state.selection[0]
    if (targetId && commitPendingEdits(editor)) {
      const before = editor.state.version
      editor.resetInstance(targetId)
      if (editor.state.version !== before) record()
    }
    return
  }
  if (action.kind === 'agent-open') { requestOpenDesignAssistant(editor); record(); return }
  if (action.kind === 'annotation-queue') { openAnnotationQueue(editor); record(); return }
  if (action.kind === 'first-draft') { openFirstDraft(); record(); return }
  if (action.kind === 'local-visual-search') { openLocalComponentSearch(); record(); return }
  if (action.kind === 'selection-ai') {
    if (selectionAiNeedsOptions(action.action)) openSelectionAiOptions(action.action)
    else requestSelectionAi(editor, action.action)
    record()
    return
  }
  if (action.kind === 'image-ai') {
    try {
      const outcome = await runDesignImageAiMenu(editor, action.action)
      record()
      if (!outcome.opened) editor.notify(`已添加 ${outcome.count} 个 AI 图片图层，可继续编辑或撤销`)
    } catch (failure) {
      editor.notify(failure instanceof Error ? failure.message : '图片 AI 操作失败')
    }
    return
  }
  if (action.kind === 'effect') {
    if (!commitPendingEdits(editor)) return
    const ids = editor.state.selection.filter(id => editor.state.doc.nodes[id])
    if (!ids.length || lockedSelectionIds(editor).length || ids.some(id => editor.state.doc.nodes[id]?.kind === 'slice')) return
    const uiMode = context.uiMode ?? interfacePreference.getSnapshot().uiMode
    const kind = action.effectKind
    if (uiMode !== 'sketch' && (kind === 'motion-blur' || kind === 'fade')) return
    const before = editor.state.version
    if (kind === 'clear') {
      editor.update(ids, (node, draft) => {
        detachSharedStyleFieldInDraft(node, 'effects', draft)
        node.effects = []
        delete node.sketchFade
        delete node.spatial
        if (node.bindings) {
          for (const key of Object.keys(node.bindings)) if (key.startsWith('effects.')) delete node.bindings[key]
          if (!Object.keys(node.bindings).length) delete node.bindings
        }
        if (draft.schemaVersion < 38) draft.schemaVersion = 38
      }, '清除效果')
    } else if (kind === 'pose' || kind === 'perspective') {
      // Perspective is only valid on non-graphic frames; filter per node so a
      // mixed selection never writes an invalid field that rolls back the whole
      // transaction (matching the fade branch below).
      const targets = kind === 'perspective'
        ? ids.filter(id => {
            const node = editor.state.doc.nodes[id]
            return node?.kind === 'frame' && !node.graphic
          })
        : ids
      if (!targets.length) return
      // One change for the whole selection: N layers must undo in one step.
      editor.updateProperties(targets, (node, draft) => {
        if (node.spatial?.[kind]) return
        if (draft.schemaVersion < 24) draft.schemaVersion = 24
        const spatial = node.spatial ??= {}
        if (kind === 'pose') spatial.pose ??= {
          rotateX: 0, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true,
        }
        else spatial.perspective ??= {
          distance: Math.max(1, Math.min(1e7, Math.round(Math.max(node.width, node.height) * 1.8))), visible: true,
        }
      }, kind === 'pose' ? '添加 3D 变换' : '添加透视')
    } else if (kind === 'fade') {
      editor.updateProperties(ids, (node, draft) => {
        if (!canUseSketchFade(node) || node.sketchFade) return
        node.sketchFade = defaultSketchFade()
        if (draft.schemaVersion < 38) draft.schemaVersion = 38
      }, uiMode === 'sketch' ? '添加渐隐' : '添加淡化')
      if (ids.length === 1 && editor.state.doc.nodes[ids[0]]?.sketchFade) {
        editor.set({ sketchFadeEdit: { id: ids[0], stop: 0 } })
      }
    } else {
      editor.updateProperties(ids, (node, draft) => {
        if (node.effects.length >= resourceLimits().maxEffectsPerLayer) return
        const resolvedKind = uiMode === 'sketch' && kind === 'blur' ? 'gaussian-blur' : kind
        if (uiMode === 'sketch' && !canAddSketchEffect(resolvedKind, node.effects, node)) return
        const added = resolvedKind === 'glass' ? createGlassEffect(uiMode) : effect(resolvedKind)
        if (uiMode === 'sketch' && resolvedKind === 'background-blur') added.sketchBackdrop = true
        if (uiMode === 'sketch' && resolvedKind === 'shadow') {
          added.shadowKnockout = true
          added.sketchShadowOffset = true
        }
        if (resolvedKind === 'blur' || resolvedKind === 'gaussian-blur' || resolvedKind === 'background-blur' || resolvedKind === 'motion-blur') {
          added.radius = uiMode === 'figma' ? 4 : 10
        }
        if (resolvedKind === 'motion-blur') added.motionAngle = 0
        if (added.glass) {
          prepareGlassFill(node, uiMode)
          if (draft.schemaVersion < 5) draft.schemaVersion = 5
        }
        if ((resolvedKind === 'gaussian-blur' || resolvedKind === 'motion-blur') && draft.schemaVersion < 18) {
          draft.schemaVersion = 18
        }
        node.effects.push(added)
      }, '添加效果')
    }
    if (editor.state.version !== before) record()
    return
  }
  if (action.kind === 'paint') {
    if (!commitPendingEdits(editor)) return
    const ids = editor.state.selection.filter(id => editor.state.doc.nodes[id])
    if (!ids.length || lockedSelectionIds(editor).length || ids.some(id => editor.state.doc.nodes[id]?.kind === 'slice')) return
    const { target, op } = action
    const before = editor.state.version
    if (target === 'fill') {
      const limit = Math.min(16, resourceLimits().maxFillsPerLayer)
      const targetIds = op === 'add'
        ? ids.filter(id => {
            const node = editor.state.doc.nodes[id]
            return !!node && supportsSolidFill(node)
          })
        : ids
      if (!targetIds.length) return
      editor.update(targetIds, node => {
        if (node.kind === 'slice') return
        if (op === 'clear') {
          node.fills = []
          if (node.styleRefs?.fills) {
            delete node.styleRefs.fills
            if (!Object.keys(node.styleRefs).length) delete node.styleRefs
          }
          if (node.bindings) {
            for (const key of Object.keys(node.bindings)) if (key.startsWith('fills.')) delete node.bindings[key]
            if (!Object.keys(node.bindings).length) delete node.bindings
          }
        } else if (supportsSolidFill(node) && node.fills.length < limit) node.fills.push(paint('#d9d9d9'))
      }, op === 'clear' ? '清除填充' : '添加填充')
    } else {
      const limit = Math.min(16, resourceLimits().maxStrokesPerLayer)
      editor.update(ids, node => {
        if (node.kind === 'slice') return
        if (op === 'clear') {
          node.strokes = []
          delete node.strokeWeights
          if (node.styleRefs?.strokes) {
            delete node.styleRefs.strokes
            if (!Object.keys(node.styleRefs).length) delete node.styleRefs
          }
          if (node.bindings) {
            for (const key of Object.keys(node.bindings)) {
              if (key.startsWith('strokes.') || key.startsWith('strokeWeights.')) delete node.bindings[key]
            }
            if (!Object.keys(node.bindings).length) delete node.bindings
          }
        } else if (node.strokes.length < limit) node.strokes.push(stroke('#000000', 1))
      }, op === 'clear' ? '清除描边' : '添加描边')
    }
    if (editor.state.version !== before) record()
    return
  }
  if (entry.action.kind === 'insert-component') {
    const { id, page, session } = entry.action
    if (editor.sessionGeneration !== session || editor.state.page !== page || !editor.state.doc.nodes[id]?.component ||
        editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
    if (editor.sessionGeneration !== session || editor.state.page !== page || !editor.state.doc.nodes[id]?.component) return
    if (sketchReplace === 'component') {
      const target = replacementSelection(editor, 'component')
      if (target && target.page === page && target.generation === session) {
        replaceSketchSelection(editor, target, id)
        record()
        return
      }
    }
    const before = editor.state.version
    if (swapTarget) {
      const ui = interfacePreference.getSnapshot()
      if (ui.uiMode === 'figma' && quickInsertSwapTarget(editor) === swapTarget)
        editor.swapInstance(swapTarget, id)
      else if (ui.uiMode === 'sketch')
        editor.swapInstance(swapTarget, id, ui.sketchPreserveInstanceSize)
    } else editor.insertComponent(id)
    if (editor.state.version !== before) record()
    return
  }
  if (entry.action.kind === 'apply-style') {
    if (editor.state.busy || editor.interactionActive || lockedSelectionIds(editor).length || !commitPendingEdits(editor)) return
    const action = entry.action
    const style = editor.state.doc.designSystem?.styles[action.styleId]
    if (!style) return
    const sketchKind = sketchReplace === 'text' ? 'text' : sketchReplace === 'paint' && style.kind === 'paint' ? 'paint' : undefined
    if (sketchKind) {
      const target = replacementSelection(editor, sketchKind)
      if (target && target.generation === editor.sessionGeneration) {
        if (replaceSketchSelection(editor, target, action.styleId) === undefined) record()
        return
      }
    }
    const ids = editor.state.selection.filter(id => {
      const node = editor.state.doc.nodes[id]
      return node && node.kind !== 'slice' && (style.kind !== 'grid' || supportsLayoutGridStyle(node))
    })
    if (!ids.length) {
      if ((context.uiMode ?? uiMode) !== 'sketch') return
      const inserted = insertSketchSharedStyle(editor, action.styleId)
      if (inserted) record()
      return
    }
    const before = editor.state.version
    const effectiveMode = context.uiMode ?? uiMode
    editor.change('应用共享样式', draft => {
      for (const id of ids) {
        const target = draft.nodes[id]
        if (!target) continue
        if (style.kind === 'text') {
          if (target.kind !== 'text') continue
          applySharedStyleInDraft(draft, id, 'textStyle', action.styleId)
        } else if (style.kind === 'effect') {
          applySharedStyleInDraft(draft, id, 'effects', action.styleId)
        } else if (style.kind === 'grid') {
          if (!supportsLayoutGridStyle(target)) continue
          applySharedStyleInDraft(draft, id, 'layoutGrids', action.styleId)
        } else if (effectiveMode === 'sketch') {
          // Sketch layer styles replace the whole style stack (borders,
          // shadows, fade) under the single fills ref, like the inspector.
          applySketchLayerStyle(target, action.styleId, style, draft)
        } else {
          if (Array.isArray(style.value) && style.value.length) {
            applySharedStyleInDraft(draft, id, 'fills', action.styleId)
          }
          if (style.strokes?.length) {
            applySharedStyleInDraft(draft, id, 'strokes', action.styleId)
          }
        }
      }
    })
    if (editor.state.version !== before) record()
    return
  }
  if (entry.action.kind === 'bind-variable') {
    if (editor.state.busy || editor.interactionActive || lockedSelectionIds(editor).length || !commitPendingEdits(editor)) return
    const action = entry.action
    const variable = editor.state.doc.designSystem?.variables[action.variableId]
    if (!variable) return
    const bindings = editor.state.selection.flatMap(id => {
      const node = editor.state.doc.nodes[id]
      const path = node ? quickBindVariablePath(variable, node) : undefined
      return path ? [{ id, path }] : []
    })
    if (!bindings.length) return
    const before = editor.state.version
    editor.change('绑定变量', draft => {
      for (const { id, path } of bindings) {
        const target = draft.nodes[id]
        if (!target) continue
        target.bindings = { ...target.bindings, [path]: action.variableId }
      }
    })
    if (editor.state.version !== before) record()
    return
  }
  if (entry.action.kind === 'place-template') {
    if ((context.uiMode ?? uiMode) !== 'sketch') return
    const before = editor.state.version
    placeSketchTemplate(editor, entry.action.templateId)
    if (editor.state.version !== before) record()
    return
  }
  if (entry.action.kind === 'command') {
    const command = entry.action.command
    if (!supportsCatalogCommand(command, uiMode, layout.profile, layout.figmaDraw === true, layout.figmaDev === true)) return
    const menuItem = canvasMenuItems(editor, layout).find(item => item.command === command)
    if (availability(editor, entry.action, layout, locale, menuItem?.disabled).disabled) return
    // Shell chrome commands are owned by the mounted App, not the document.
    if (isChromeCommand(command)) { runChromeCommand(command); record(); return }
    await dispatchEditorCommand(editor, command, { shortcutProfile: layout.profile, actionSource: ActionSource.menu })
    record()
    return
  }
  if (entry.action.kind === 'align') {
    const before = editor.state.version
    alignSelection(editor, entry.action.axis, entry.action.mode)
    if (editor.state.version !== before) record()
    return
  }
  if (!commitPendingEdits(editor)) return
  if (action.kind === 'geometry') {
    if (action.operation === 'divide' && (context.uiMode ?? uiMode) !== 'sketch') return
    await editor.geometry(action.operation)
    record()
  }
}

export function quickInsertSwapTarget(editor: Editor) {
  if (editor.state.selection.length !== 1) return
  const id = editor.state.selection[0]
  const instance = editor.state.doc.nodes[id]
  if (instance?.instance && !lockedSelectionIds(editor).length) return id
}
