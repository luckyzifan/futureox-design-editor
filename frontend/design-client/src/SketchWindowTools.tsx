import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import { useEditorPanelSlice } from './editor-selectors'
import { Crop, Frame, PenTool, Play, Plus, Gem, Shapes, PencilRuler, Paintbrush, TextCursor, Type, RotateCw, Scissors, Sparkles, ZoomIn, Database, MoreHorizontal } from 'lucide-react'
import { ActionContextMenu } from './ActionContextMenu'
import { clampAnchoredMenu } from './anchored-menu'
import { getAgentDock, subscribeAgentDock } from './design-ai/design-agent-dock'
import { SketchIcon } from './SketchIcon'
import { canReplaceSketchSelection } from './sketch-replace-selection'
import { canRotateCopies } from './sketch-rotate-copies'
import { definitionOwner } from './components'
import { selectionCommandAdmission } from './commands/selection-command'
import { DesignToolbar, ToolPopover, type WorkspaceSection } from './EditorChrome'
import type { Editor, Tool } from './engine'
import { armSketchShapeTool, dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { canvasMenuItems, lockedSelectionIds, sketchSelectionCommands } from './canvas-menu-model'
import { activateTool } from './tool-activation'
import { canvasPhrase, canvasText } from './canvas-interface-messages'
import { sketchComponentAction, sketchComponentActionLabel } from './sketch-variants'
import { shortcutLabel, shortcutPlatform, toolAriaShortcut, toolShortcutLabel } from './shortcut-profiles'
import { commandSearchText } from './command-search-copy'
import { requestCommandSearch } from './command-search-session'
import { desktopBridge } from './desktop'
import { useInterfacePreferences } from './interface-preference'
import { canApplyMaskImage } from './sketch-mask-actions'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { localizedToolLabel } from './tool-registry'
import { RASTER_FILE_ACCEPT, rasterMimeFromName } from './image-import'
import { pickedFilesToFiles } from './host-picked-files'
import { finishImageCropEdit, requestPlaceImagePicker } from './image-editing'
import { canEditBitmapSelection } from './bitmap-pixel-edit'
import { canEnterOutlineEdit } from './figma-basic-ops'
import { editableInstancePath } from './sketch-instance-path'
import { commitPendingEdits } from './pending-edits'
import { editableFrameCrop } from './selection-properties'
import { sketchTemplateTargetGate } from './sketch-templates'
import { sketchInsertTools, sketchToolMenu } from './interface-layout'
import { rememberDocumentEditor } from './sketch-document-editor'
import { SketchLibraryUpdateNotice } from './SketchLibraryUpdateNotice'
import { applySketchDataMenu, listSketchDatasets } from './sketch-data'

type Menu = 'insert' | 'shapes' | 'group' | 'tools' | 'combine' | 'view' | 'overflow'
export type SketchToolbarGroupKey = 'create' | 'edit' | 'tools' | 'combine' | 'preview'
type SketchToolbarGroups = Record<SketchToolbarGroupKey, boolean>
const SKETCH_TOOLBAR_GROUPS_STORAGE_KEY = 'futureox.sketch.toolbar.groups.v1'
const DEFAULT_SKETCH_TOOLBAR_GROUPS: SketchToolbarGroups = {
  create: true,
  edit: true,
  tools: true,
  combine: true,
  preview: true,
}
function loadSketchToolbarGroups(): SketchToolbarGroups {
  try {
    const raw = globalThis.localStorage?.getItem(SKETCH_TOOLBAR_GROUPS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SKETCH_TOOLBAR_GROUPS }
    const parsed = JSON.parse(raw) as Partial<SketchToolbarGroups>
    return {
      create: parsed.create !== false,
      edit: parsed.edit !== false,
      tools: parsed.tools !== false,
      combine: parsed.combine !== false,
      preview: parsed.preview !== false,
    }
  } catch {
    return { ...DEFAULT_SKETCH_TOOLBAR_GROUPS }
  }
}
function saveSketchToolbarGroups(groups: SketchToolbarGroups) {
  try {
    globalThis.localStorage?.setItem(SKETCH_TOOLBAR_GROUPS_STORAGE_KEY, JSON.stringify(groups))
  } catch {
    // Ignore storage quota / sandbox restrictions.
  }
}
export const SKETCH_TOOLBAR_ITEMS = [
  ['command-search', '命令栏', 'Command Bar'],
  ['insert', '置入', 'Insert'],
  ['frame', '画框', 'Frame'],
  ['graphic', '图形', 'Graphic'],
  ['text', '字符', 'Text'],
  ['shapes', '形状', 'Shapes'],
  ['vector', '矢量', 'Vector'],
  ['cut', '剪刀', 'Scissors'],
  ['edit', '编辑', 'Edit'],
  ['bring-forward', '向前移动', 'Move Forward'],
  ['send-backward', '向后移动', 'Move Backward'],
  ['group', '编组', 'Group'],
  ['auto-layout', '层叠', 'Stack'],
  ['ungroup', '取消编组', 'Ungroup'],
  ['mask-selection', '蒙版', 'Mask'],
  ['rotate-copies', '旋转副本', 'Rotate Copies'],
  ['create-component', '组件', 'Component'],
  ['data', '数据', 'Data'],
  ['view', '视图', 'View'],
  ['tools', '工具', 'Tools'],
  ['agents', '代理', 'Agents'],
  ['combine', '结合', 'Combine'],
  ['preview', '预览', 'Preview'],
] as const
const SKETCH_TOOLBAR_PREFS_KEY = 'futureox.sketch.toolbar.preferences.v1'
type SketchToolbarPrefs = { hidden: string[]; labels: boolean }
const DEFAULT_SKETCH_TOOLBAR_PREFS: SketchToolbarPrefs = Object.freeze({ hidden: [], labels: false })
function loadSketchToolbarPrefs(): SketchToolbarPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(SKETCH_TOOLBAR_PREFS_KEY)
    if (!raw) return { ...DEFAULT_SKETCH_TOOLBAR_PREFS, hidden: [] }
    const parsed = JSON.parse(raw) as { hidden?: unknown; labels?: unknown }
    const valid = new Set(SKETCH_TOOLBAR_ITEMS.map(item => item[0]))
    const hidden = Array.isArray(parsed.hidden)
      ? [...new Set(parsed.hidden.filter((id): id is string => typeof id === 'string' && valid.has(id as typeof SKETCH_TOOLBAR_ITEMS[number][0])))]
      : []
    return { hidden, labels: parsed.labels === true }
  } catch (error) {
    void error
    return { ...DEFAULT_SKETCH_TOOLBAR_PREFS, hidden: [] }
  }
}
function saveSketchToolbarPrefs(prefs: SketchToolbarPrefs) {
  try {
    globalThis.localStorage?.setItem(SKETCH_TOOLBAR_PREFS_KEY, JSON.stringify(prefs))
  } catch (error) {
    void error
  }
}

export function SketchWindowTools({ editor, disabled, onPresets, onInsertTextStyle, onInsertLayerStyle, onInsertSymbol, onInsertFrameTemplate, onInsertGraphicTemplate, onReplaceTemplate, onImages, onSystems, onVariables, onShapeBuilder, onSection, onEditText, onPreview, previewDisabled = false, onDataPopulate, onDataRefresh, onToggleAgents, onStartAgentSession }: {
  editor: Editor
  disabled: boolean
  onPresets: () => void
  onInsertTextStyle?: () => void
  onInsertLayerStyle?: () => void
  onInsertSymbol?: () => void
  onInsertFrameTemplate?: () => void
  onInsertGraphicTemplate?: () => void
  onReplaceTemplate?: () => void
  onImages: (files: File[]) => void
  onSystems: () => void
  onVariables?: () => void
  onShapeBuilder: () => void
  onSection: (section: WorkspaceSection) => void
  onEditText: (id: string) => void
  onPreview?: () => void
  previewDisabled?: boolean
  onDataPopulate?: () => void
  onDataRefresh?: () => void
  onToggleAgents?: () => void
  onStartAgentSession?: () => void
}) {
  const { locale } = useInterfacePreferences(), text = canvasText[locale]
  const shortcutProfile = useShortcutProfile()
  const shortcutProfileMode = useShortcutProfileMode()
  const menuShortcutContext = {
    profile: shortcutProfile,
    platform: shortcutPlatform(),
    desktop: !!desktopBridge(),
    uiMode: 'sketch' as const,
    profileExplicit: shortcutProfileMode !== 'follow-layout',
  }
  const agentDockOpen = useSyncExternalStore(subscribeAgentDock, () => getAgentDock().open, () => getAgentDock().open)
  const [open, setOpen] = useState<Menu | null>(null)
  const [toolbarMenu, setToolbarMenu] = useState<{ x: number; y: number } | null>(null)
  const [customizeAnchor, setCustomizeAnchor] = useState<{ x: number; y: number } | null>(null)
  const [visibleGroups, setVisibleGroups] = useState<SketchToolbarGroups>(loadSketchToolbarGroups)
  const [toolbarPrefs, setToolbarPrefs] = useState<SketchToolbarPrefs>(loadSketchToolbarPrefs)
  const customizePopoverRef = useRef<HTMLDivElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const pickingImages = useRef(false)
  const updateVisibleGroups = useCallback((next: SketchToolbarGroups) => {
    setVisibleGroups(next)
    saveSketchToolbarGroups(next)
  }, [])
  const updateToolbarPrefs = useCallback((next: SketchToolbarPrefs) => {
    setToolbarPrefs(next)
    saveSketchToolbarPrefs(next)
  }, [])
  const itemVisible = (id: string) => !toolbarPrefs.hidden.includes(id)
  const toggleToolbarItem = (id: string, visible: boolean) => {
    const set = new Set(toolbarPrefs.hidden)
    if (visible) set.delete(id)
    else set.add(id)
    updateToolbarPrefs({ ...toolbarPrefs, hidden: [...set] })
  }
  const resetToolbar = () => {
    updateVisibleGroups({ ...DEFAULT_SKETCH_TOOLBAR_GROUPS })
    updateToolbarPrefs({ ...DEFAULT_SKETCH_TOOLBAR_PREFS, hidden: [] })
  }
  useEffect(() => {
    const toolbarEl = imageInput.current?.closest<HTMLElement>('.sketch-window-tools')
    if (!toolbarEl) return
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      setOpen(null)
      setCustomizeAnchor(null)
      setToolbarMenu({ x: event.clientX, y: event.clientY })
    }
    toolbarEl.addEventListener('contextmenu', onContextMenu)
    return () => toolbarEl.removeEventListener('contextmenu', onContextMenu)
  }, [])
  useEffect(() => {
    if (!customizeAnchor) return
    const onPointerDown = (event: PointerEvent) => {
      if (customizePopoverRef.current?.contains(event.target as Node)) return
      setCustomizeAnchor(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setCustomizeAnchor(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [customizeAnchor])
  const s = useEditorPanelSlice(
    editor,
    panel => ({
      doc: panel.doc,
      page: panel.page,
      selection: panel.selection,
      tool: panel.tool,
      busy: panel.busy,
      frameCrop: panel.frameCrop,
      editingVertex: panel.editingVertex,
      sketchWire: panel.sketchWire,
    }),
  )
  rememberDocumentEditor(editor)
  // Sketch Insert > Image… (#3412): use the host's localized picker on Linux
  // instead of Chromium's native Open Files dialog; the hidden input remains
  // as the browser/test fallback.
  const pickImageFiles = async () => {
    const pick = desktopBridge()?.pickImageFiles
    if (!pick) { imageInput.current?.click(); return }
    if (pickingImages.current) return
    pickingImages.current = true
    const pickSession = editor.sessionGeneration
    const pickPage = editor.state.page
    try {
      const picked = await pick()
      if (editor.sessionGeneration !== pickSession || editor.state.page !== pickPage) return
      if (picked.status === 'cancelled') return
      if (picked.status !== 'ok') { editor.notify(picked.message); return }
      if (!picked.files.length) return
      onImages(pickedFilesToFiles(picked.files, rasterMimeFromName))
    } catch (error) {
      editor.notify(error instanceof Error ? error.message : String(error))
    } finally { pickingImages.current = false }
  }
  const selected = editor.topSelection(), node = selected.length === 1 ? s.doc.nodes[selected[0]] : undefined
  const parents = editor.parentMap(s.doc)
  const componentAction = sketchComponentAction(s.doc, selected, parents)
  const componentLabel = sketchComponentActionLabel(componentAction, locale)
  const menuOpen = open !== null
  const commands = useMemo(() => {
    if (!menuOpen) return undefined
    const enabled = new Set<EditorCommand>()
    for (const command of canvasMenuItems(editor)) {
      if (!command.disabled) enabled.add(command.command)
    }
    return enabled
  }, [menuOpen, editor, s.doc, s.page, s.selection, s.tool, s.busy, s.frameCrop])
  const { canBringForward, canSendBackward, canGroup, canUngroup, canCombine } = sketchSelectionCommands(editor)
  const lockedIds = lockedSelectionIds(editor)
  const selectedNodes = s.selection.map(id => s.doc.nodes[id]).filter(Boolean)
  const sketchContext = s.tool === 'vector' || s.tool === 'pen' || s.tool === 'cut' || s.tool === 'paint-bucket' || !!s.editingVertex
      ? 'vector' as const
    : s.tool === 'hotspot' || s.sketchWire
      ? 'prototype' as const
    : selectedNodes.length > 0 && selectedNodes.every(item => item.kind === 'text')
      ? 'text' as const
    : selectedNodes.length > 0 && selectedNodes.every(item =>
        item.fills.some(fill => fill.kind === 'image' || fill.kind === 'pattern' || fill.kind === 'mesh' || !!fill.image || !!fill.video))
      ? 'bitmap' as const
    : selectedNodes.some(item => !!(item.component || item.componentSet || item.instance))
      ? 'component' as const
    : selectedNodes.length === 1 && (selectedNodes[0].booleanOperation || selectedNodes[0].mask)
      ? 'boolean' as const
    : selectedNodes.length > 1 ? 'multi' as const
    : selectedNodes.length === 1 ? 'layer' as const : 'idle' as const
  const mutable = selectedNodes.length > 0 && !s.busy && !editor.interactionActive && !lockedIds.length
  const allActiveLayouts = selectedNodes.length > 0 &&
    selectedNodes.every(item => !!item.layout?.mode && item.layout.mode !== 'none')
  const closedAvailable: Partial<Record<EditorCommand, boolean>> = {
    'auto-layout': mutable && !allActiveLayouts,
    'mask-selection': mutable && selectedNodes.every(item =>
      item.kind !== 'slice' && item.kind !== 'section' && !item.componentSet) &&
      (selected.length >= 2 ||
        (selectedNodes.length === 1 && !selectedNodes[0].instanceOrigin && (selectedNodes[0].visible || selectedNodes[0].mask))),
    'mask-image': mutable && canApplyMaskImage(editor),
    'rotate-copies': canRotateCopies(editor),
    'create-component': mutable && componentAction.enabled && !selectedNodes.some(item =>
      item.kind === 'section' || !!item.instanceOrigin || !!definitionOwner(s.doc, item.id, parents)),
    'section-selection': mutable && selectedNodes.length > 0 &&
      selectionCommandAdmission(s.doc, s.selection, 'section-wrap', parents).ok,
  }
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const isEnglish = locale === 'en'
  const insertDataset = (datasetId: string, name: string) => {
    setOpen(null)
    try {
      applySketchDataMenu(editor, datasetId, { insertOnly: true, locale: isEnglish ? 'en' : 'zh-CN' })
      editor.notify(isEnglish ? `Inserted data layer from ${name}.` : `已从「${name}」插入数据图层`,
        { key: 'sketchDataApplied', inserted: 1, populated: 0 })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      editor.notify(message, { key: 'sketchDataFailed', error: message })
    }
  }
  // canvasMenuItems only lists zoom-fit without a selection and never lists
  // zoom-100, so it cannot decide whether these global view commands are
  // available. Their shortcut commands work with or without a selection;
  // only Zoom to Selection depends on a valid selection.
  const pageHasLayers = !!s.doc.pages.find(page => page.id === s.page)?.children.length
  const zoomAvailability: Partial<Record<EditorCommand, boolean>> = {
    'zoom-fit': pageHasLayers, 'zoom-100': true, 'zoom-selection': selected.length > 0,
  }
  const available: Partial<Record<EditorCommand, boolean>> = {
    'bring-forward': canBringForward, 'send-backward': canSendBackward,
    group: canGroup, 'frame-selection': canGroup, 'graphic-selection': canGroup, ungroup: canUngroup,
    'boolean-add': canCombine, 'boolean-union': canCombine, 'boolean-subtract': canCombine,
    'boolean-intersect': canCombine, 'boolean-exclude': canCombine,
  }
  const allowed = (id: EditorCommand) =>
    available[id] ?? zoomAvailability[id] ?? (commands ? commands.has(id) : closedAvailable[id] ?? false)
  const focusCanvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
  const invoke = (id: EditorCommand) => { setOpen(null); focusCanvas(); void dispatchEditorCommand(editor, id) }
  const tool = (id: Tool) => { setOpen(null); void activateTool(editor, id); focusCanvas() }
  // Native Sketch arms a shape tool from the Insert/Shape menus; the layer is
  // then drawn where the user drags. Placing a default 100x100 layer here broke
  // that parity and left no creation preview to aim with.
  const armSketchShape = useCallback((kind: 'rounded-rectangle' | 'triangle') => {
    setOpen(null)
    if (disabled || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
    focusCanvas()
    void armSketchShapeTool(editor, kind)
  }, [disabled, editor])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (disabled || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.getModifierState('AltGraph')) return
      if (event.code !== 'KeyU' && event.key.toLowerCase() !== 'u') return
      if (shortcutTargetOwnsKeyboard(event.target)) return
      if (document.querySelector('.canvas[data-testid="canvas"]')) return
      event.preventDefault()
      event.stopPropagation()
      armSketchShape('rounded-rectangle')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [disabled, armSketchShape])
  const editLabel = label('编辑', 'Edit')
  const replaceLabel = node?.graphic ? label('替换图形模板…', 'Replace Graphic Template…') : label('替换画框模板…', 'Replace Frame Template…')
  const cropFrame = editableFrameCrop(editor)
  const canEditBitmap = canEditBitmapSelection(editor)
  const canEdit = !!node && !s.busy && !editor.interactionActive && !lockedIds.length &&
    (!!cropFrame || (node.kind === 'text' ? node.visible : canEnterOutlineEdit(node, s.doc) || editableInstancePath(s.doc,node)))
  const edit = () => {
    setOpen(null)
    if (!node || !canEdit || !commitPendingEdits(editor) || editor.state.selection[0] !== node.id) return
    if (cropFrame === node.id) invoke('edit-frame-bounds')
    else if (node.kind === 'text') onEditText(node.id)
    else if (s.tool === 'vector') tool('select')
    else { editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] }); focusCanvas() }
  }
  const editBitmap = () => {
    setOpen(null)
    if (!node || !commitPendingEdits(editor) || editor.state.selection[0] !== node.id) return
    if (cropFrame === node.id) invoke('edit-frame-bounds')
    else if (canEditBitmap) invoke('edit-bitmap')
  }
  // Secondary commands carry a collapse tier. The toolbar hides tier 3 first
  // and tier 4 last as its own width shrinks; see sketch-workspace.css. Every
  // tiered command also lives in the Insert, Group, Tools or zoom menu.
  const action = (id: EditorCommand, name: string, icon: ReactNode, tier?: 1 | 2 | 3) =>
    itemVisible(id) ? <button type="button" aria-label={name} data-tooltip={name} disabled={!allowed(id)}
      className={tier ? `sketch-secondary-tool sketch-tier-${tier}` : undefined} onClick={() => invoke(id)}>{icon}{toolbarPrefs.labels && <span className="sketch-toolbar-label">{name}</span>}</button> : null
  const menuAction = (id: EditorCommand, name: string) =>
    <button type="button" role="menuitem" tabIndex={-1} disabled={!allowed(id)} onClick={() => invoke(id)}>{name}</button>
  const menuTool = (id: Tool) => {
    const name = id === 'frame' ? label('画框', 'Frame') : localizedToolLabel(id, locale)
    const key = toolShortcutLabel(id, menuShortcutContext)
    return <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-checked={s.tool === id}
      aria-label={name} aria-keyshortcuts={toolAriaShortcut(id, menuShortcutContext) || undefined}
      onClick={() => tool(id)}><span>{name}</span>{key ? <kbd>{key}</kbd> : null}</button>
  }
  const roundedRectKey = shortcutLabel('set-tool-rounded-rectangle', menuShortcutContext)
  const roundedRectItem = <button key="rounded-rectangle" type="button" role="menuitem" tabIndex={-1}
    aria-label={label('圆角矩形', 'Rounded Rectangle')} aria-keyshortcuts="U"
    onClick={() => armSketchShape('rounded-rectangle')}>
    <span>{label('圆角矩形', 'Rounded Rectangle')}</span>{roundedRectKey ? <kbd>{roundedRectKey}</kbd> : null}
  </button>
  const triangleItem = <button key="triangle" type="button" role="menuitem" tabIndex={-1}
    aria-label={label('三角形', 'Triangle')} onClick={() => armSketchShape('triangle')}>
    <span>{label('三角形', 'Triangle')}</span>
  </button>
  const placeImageKey = shortcutLabel('place-image', menuShortcutContext)
  const commandSearchKey = shortcutLabel('open-command-search', menuShortcutContext)
  const replaceTemplateKey = shortcutLabel('sketch-replace-with-component', menuShortcutContext)
  const agentsKey = shortcutLabel('sketch-toggle-agents', menuShortcutContext)
  const insertMenuItems = sketchInsertTools
    .flatMap(id => id === 'rectangle' ? [menuTool(id), roundedRectItem]
      : id === 'ellipse' ? [menuTool(id), triangleItem]
      : [menuTool(id)])
  const shapeMenuItems = (['rectangle', 'ellipse', 'line', 'arrow', 'polygon', 'star'] as const).flatMap(id =>
    id === 'rectangle' ? [menuTool(id), roundedRectItem]
      : id === 'ellipse' ? [menuTool(id), triangleItem]
      : [menuTool(id)])
  const insertTool = (id: Tool, name: string, icon: ReactNode, tier?: 1 | 4) => {
    const itemId = id === 'pen' ? 'vector' : id
    return itemVisible(itemId) ? <button type="button" className={tier ? `sketch-main-tool sketch-tier-${tier}` : 'sketch-main-tool'} data-sketch-create={id} aria-label={name} data-tooltip={name} aria-pressed={s.tool === id} onClick={() => tool(id)}>{icon}{toolbarPrefs.labels && <span className="sketch-toolbar-label">{name}</span>}</button> : null
  }
  const menu = (id: Menu, name: string, icon: ReactNode, children: ReactNode, enabled = true, className?: string, itemId: string = id) =>
    itemVisible(itemId) ? <ToolPopover label={name} icon={icon} className={className} disabled={!enabled} open={enabled && open === id} showLabel={toolbarPrefs.labels}
      onOpenChange={next => setOpen(next ? id : null)}>{children}</ToolPopover> : null
  const contextAction = (action: string, name: string, icon: ReactNode, onClick: () => void, active = false, unavailable = false) =>
    <button type="button" aria-label={name} title={name} data-tooltip={name} data-sketch-context-action={action}
      aria-pressed={active || undefined} disabled={disabled || unavailable} onClick={() => { setOpen(null); onClick() }}>{icon}{toolbarPrefs.labels && <span className="sketch-toolbar-label">{name}</span>}</button>
  const contextualTools = sketchContext === 'vector'
    ? contextAction('finish-vector', label('完成编辑', 'Done Editing'), <SketchIcon name="edit" />, () => {
        void activateTool(editor, 'select').then(() => {
          if (editor.state.tool === 'select') editor.set({ editingVertex: null, editingVertices: [] })
          focusCanvas()
        })
      }, true)
    : sketchContext === 'prototype'
      ? <>{onPreview && contextAction('preview-prototype', label('预览原型', 'Preview Prototype'), <Play size={16} />,
          () => onPreview(), false, previewDisabled)}
        {s.tool === 'hotspot' && contextAction('finish-prototype', label('完成热点', 'Done Hotspot'), <SketchIcon name="edit" />,
          () => { void activateTool(editor, 'select'); focusCanvas() }, true)}</>
    : sketchContext === 'text' && node
      ? contextAction('edit-text', label('编辑文本', 'Edit Text'), <Type size={18} />, () => onEditText(node.id))
    : sketchContext === 'bitmap'
      ? contextAction('edit-bitmap', cropFrame ? editLabel : label('编辑位图', 'Edit Bitmap'), cropFrame ? <Crop size={17} /> : <SketchIcon name="edit" />, editBitmap, false, !cropFrame && !canEditBitmap)
    : sketchContext === 'layer'
      ? contextAction('edit-layer', editLabel, cropFrame ? <Crop size={17} /> : <SketchIcon name="edit" />, edit)
    : sketchContext === 'component'
      ? contextAction('component-action', node?.instance ? label('分离实例', 'Detach Instance') : componentLabel,
          <SketchIcon name="component" />,
          () => invoke(node?.instance ? 'detach-instance' : 'create-component'))
    : sketchContext === 'boolean'
      ? <>{contextAction('boolean-union', canvasPhrase('union', locale, 'sketch'), <SketchIcon name="union" />, () => invoke('boolean-union'), false)}
        {contextAction('boolean-subtract', canvasPhrase('subtract', locale, 'sketch'), <SketchIcon name="subtract" />, () => invoke('boolean-subtract'))}
        {contextAction('mask-selection', label('蒙版', 'Mask'), <SketchIcon name="ellipse" />, () => invoke('mask-selection'), false, !allowed('mask-selection'))}</>
    : sketchContext === 'multi'
      ? <>{contextAction('boolean-union', canvasPhrase('union', locale, 'sketch'), <SketchIcon name="union" />,
          () => invoke('boolean-union'), false)}
        {contextAction('boolean-subtract', canvasPhrase('subtract', locale, 'sketch'), <SketchIcon name="subtract" />,
          () => invoke('boolean-subtract'), false, !allowed('boolean-subtract'))}
        {contextAction('mask-selection', label('蒙版', 'Mask'), <SketchIcon name="ellipse" />,
          () => invoke('mask-selection'), false, !allowed('mask-selection'))}</>
    : null
  const contextGroups = {
    create: sketchContext === 'idle',
    edit: sketchContext !== 'idle',
    tools: true,
    combine: sketchContext === 'multi' || sketchContext === 'boolean',
    preview: true,
  }
  return <DesignToolbar className="sketch-window-tools" disabled={disabled} context={sketchContext} dataToolbarLabels={toolbarPrefs.labels}>
    <div className="tool-group">
      {itemVisible('command-search') && <button type="button" className="sketch-secondary-tool sketch-tier-1 command-search-trigger" aria-label={commandSearchText[locale].label}
        data-tooltip={`${commandSearchText[locale].label}${commandSearchKey ? ` (${commandSearchKey})` : ''}`} onClick={() => requestCommandSearch()}><Gem size={20} strokeWidth={1.7} fill="#ffc32d" color="#ae6500" />{toolbarPrefs.labels && <span className="sketch-toolbar-label">{commandSearchText[locale].label}</span>}</button>}
      {menu('insert', label('置入', 'Insert'), <Plus size={18} />, <>
        {insertMenuItems}
        {onInsertTextStyle && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onInsertTextStyle() }}>{label('文字样式…', 'Text Style…')}</button>}
        {onInsertLayerStyle && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onInsertLayerStyle() }}>{label('图层样式…', 'Layer Style…')}</button>}
        {onInsertSymbol && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onInsertSymbol() }}>{label('组件…', 'Component…')}</button>}
        {onInsertFrameTemplate && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onInsertFrameTemplate() }}>{label('画框模板…', 'Frame Template…')}</button>}
        {onInsertGraphicTemplate && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onInsertGraphicTemplate() }}>{label('图形模板…', 'Graphic Template…')}</button>}
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); void pickImageFiles() }}>{label('图片…', 'Image…')}</button>
        <button type="button" role="menuitem" tabIndex={-1} aria-label={label('批量置入图片…', 'Place images…')}
          onClick={() => { setOpen(null); finishImageCropEdit(editor); requestPlaceImagePicker() }}>
          <span>{label('批量置入图片…', 'Place images…')}</span>{placeImageKey ? <kbd>{placeImageKey}</kbd> : null}
        </button>
        {onDataPopulate && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onDataPopulate() }}>{label('数据填充…', 'Data…')}</button>}
        {listSketchDatasets(s.doc, locale).map(dataset => <button key={dataset.id} type="button" role="menuitem" tabIndex={-1}
          data-menu-command={`sketch-insert-data:${dataset.id}`}
          onClick={() => insertDataset(dataset.id, dataset.name)}>
          {label('数据', 'Data')} · {dataset.name}
        </button>)}
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onPresets() }}>{text.devicePresets}</button>
      </>, true, 'sketch-insert-tool')}
      <HostFileInput ref={imageInput} accept={RASTER_FILE_ACCEPT} multiple hidden onFiles={files => {
        if (files.length) onImages(files)
      }} />
    </div>
    {contextualTools && <div className="tool-group sketch-context-tools" data-sketch-tools="context">{contextualTools}</div>}
    {visibleGroups.create && <div className="tool-group" data-sketch-tools="create" hidden={!contextGroups.create}>
      {insertTool('frame', label('画框','Frame'), <SketchIcon name="frame"/>, 4)}
      {insertTool('graphic', label('图形','Graphic'), <SketchIcon name="graphic"/>, 4)}
      {insertTool('text', label('字符','Text'), locale === 'zh-CN' ? <SketchIcon name="textZh"/> : <Type size={20}/>, 4)}
      {menu('shapes', label('形状','Shapes'), <Shapes size={17}/>, shapeMenuItems, true, 'sketch-main-tool sketch-tier-4')}
      {insertTool('pen', label('矢量','Vector'), <PenTool size={20}/>, 4)}
      {insertTool('cut', label('剪刀','Scissors'), <Scissors size={17}/>, 1)}
    </div>}
    {visibleGroups.edit && <div className="tool-group sketch-object-edit" data-sketch-tools="edit" hidden={!contextGroups.edit}>
      {itemVisible('edit') && <button type="button" className="sketch-secondary-tool sketch-tier-4 sketch-edit-tool" aria-pressed={!!s.frameCrop || s.tool === 'vector' && node?.kind !== 'text'}
        aria-label={editLabel} data-tooltip={editLabel} disabled={!canEdit} onClick={edit}>
        {cropFrame ? <Crop size={17} /> : node?.kind === 'text' ? <TextCursor size={17} /> : <SketchIcon name="edit" />}
        {toolbarPrefs.labels && <span className="sketch-toolbar-label">{editLabel}</span>}
      </button>}
      {action('bring-forward', label('向前移动', 'Move Forward'), <SketchIcon name="forward" />, 2)}
      {action('send-backward', label('向后移动', 'Move Backward'), <SketchIcon name="backward" />, 2)}
      {menu('group', text.group, <SketchIcon name="group" />, <>
        {menuAction('frame-selection', label('画框', 'Frame'))}
        {menuAction('graphic-selection', label('图形', 'Graphic'))}
        {menuAction('section-selection', label('分区', 'Section'))}
        {menuAction('group', text.group)}
        {menuAction('auto-layout', label('层叠', 'Stack'))}
        {menuAction('ungroup', label('取消编组', 'Ungroup'))}
      </>, canGroup || canUngroup || allowed('section-selection'))}
      {action('auto-layout', label('层叠', 'Stack'), <SketchIcon name="horizontal" />, 3)}
      {action('ungroup', label('取消编组', 'Ungroup'), <SketchIcon name="ungroup" />, 2)}
      {action('mask-selection', label('蒙版', 'Mask'), <SketchIcon name="ellipse" />, 2)}
      {action('rotate-copies', label('旋转副本', 'Rotate Copies'), <RotateCw size={17} />, 3)}
      {action('create-component', componentLabel, <SketchIcon name="component" />, 3)}
      {onDataPopulate && itemVisible('data') && <button type="button" className="sketch-secondary-tool sketch-tier-3" aria-label={label('数据', 'Data')}
        data-tooltip={label('数据填充…', 'Data Populate…')} disabled={disabled} onClick={() => { setOpen(null); onDataPopulate() }}><Database size={17} />{toolbarPrefs.labels && <span className="sketch-toolbar-label">{label('数据', 'Data')}</span>}</button>}
      {menu('view', label('视图', 'View'), <ZoomIn size={17} />, <>
        {menuAction('zoom-fit', label('缩放至全部内容', 'Zoom to Fit'))}
        {menuAction('zoom-selection', label('缩放至选区', 'Zoom to Selection'))}
        {menuAction('zoom-100', label('实际大小', 'Actual Size'))}
      </>, true, 'sketch-tier-3')}
      {onReplaceTemplate && node?.kind === 'frame' && <button type="button"
        aria-label={replaceLabel} aria-haspopup="dialog" data-tooltip={`${replaceLabel}${replaceTemplateKey ? ` (${replaceTemplateKey})` : ''}`}
        disabled={s.busy || sketchTemplateTargetGate(s.doc, s.page, s.selection, editor.parentMap()) !== 'ready'}
        onClick={onReplaceTemplate}><Frame size={17} /></button>}
      {node && node.kind !== 'frame' && (() => {
        const isText = node.kind === 'text'
        const replaceTitle = isText ? label('替换文字样式…', 'Replace Text Style…') : label('替换图层样式…', 'Replace Layer Style…')
        return <button type="button" aria-haspopup="dialog"
          disabled={!canReplaceSketchSelection(editor, isText ? 'text' : 'paint')}
          data-tooltip={replaceTitle} aria-label={replaceTitle}
          onClick={() => invoke(isText ? 'sketch-replace-text-style' : 'sketch-replace-layer-style')}>
          {isText ? <Type size={18}/> : <Paintbrush size={18}/>}
        </button>
      })()}
    </div>}
    {visibleGroups.tools && <div className="tool-group" data-sketch-tools="tools" hidden={!contextGroups.tools}>
      {menu('tools', label('工具', 'Tools'), <PencilRuler size={17} />, <>
        {sketchToolMenu.map(menuTool)}
        <button type="button" role="menuitem" tabIndex={-1} disabled={!canEdit} onClick={edit}>{editLabel}</button>
        {menuAction('bring-forward', label('向前移动', 'Move Forward'))}
        {menuAction('send-backward', label('向后移动', 'Move Backward'))}
        {menuAction('create-component', componentLabel)}
        {menuAction('rotate-copies', label('旋转副本', 'Rotate Copies'))}
        {menuAction('group', text.group)}{menuAction('ungroup', label('取消编组', 'Ungroup'))}
        {menuAction('auto-layout', label('层叠', 'Stack'))}
        {menuAction('undo', text.undo)}{menuAction('redo', text.redo)}
        {menuAction('mask-selection', text.maskGroup)}
        <button type="button" role="menuitem" tabIndex={-1} disabled={!selected.length || s.busy}
          onClick={() => { setOpen(null); onShapeBuilder() }}>{text.shapeBuilder}</button>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onSection('layers') }}>{label('显示画布', 'Show canvas')}</button>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onSection('assets') }}>{label('显示资源', 'Show assets')}</button>
        {onToggleAgents && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onToggleAgents() }}>{label('显示或隐藏代理', 'Show or Hide Agents')}</button>}
        {onStartAgentSession && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onStartAgentSession() }}>{label('开始或恢复会话', 'Start or Resume Session')}</button>}
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); requestCommandSearch() }}>{commandSearchText[locale].label}</button>
        {onVariables && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onVariables() }}>{label('本地变量', 'Local Variables')}</button>}
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onSystems() }}>{label('变量 · 组件库', 'Variables · Libraries')}</button>
        {onDataPopulate && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onDataPopulate() }}>{label('数据填充…', 'Data Populate…')}</button>}
        {onDataRefresh && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onDataRefresh() }}>{label('刷新填充数据', 'Refresh Populated Data')}</button>}
      </>)}
      {onToggleAgents && itemVisible('agents') && (
        <button
          type="button"
          className="sketch-secondary-tool sketch-tier-3 sketch-agents-tool"
          data-testid="sketch-agents-toggle"
          aria-label={label('显示或隐藏代理', 'Show or Hide Agents')}
          aria-pressed={agentDockOpen}
          data-tooltip={`${label('显示或隐藏代理', 'Show or Hide Agents')}${agentsKey ? ` (${agentsKey})` : ''}`}
          disabled={disabled}
          onClick={() => { setOpen(null); onToggleAgents() }}
        >
          <Sparkles size={17} />
          {toolbarPrefs.labels && <span className="sketch-toolbar-label">{label('代理', 'Agents')}</span>}
        </button>
      )}
    </div>}
    {visibleGroups.combine && <div className="tool-group" data-sketch-tools="combine" hidden={!contextGroups.combine}>
      {menu('combine', label('结合', 'Combine'), <Shapes size={17} />, <>
        {([['boolean-add', label('添加形状', 'Add Shapes')], ['boolean-union', canvasPhrase('union', locale, 'sketch')], ['boolean-subtract', canvasPhrase('subtract', locale, 'sketch')],
          ['boolean-intersect', canvasPhrase('intersect', locale, 'sketch')], ['boolean-exclude', canvasPhrase('exclude', locale, 'sketch')]] as const)
          .map(([command, name]) => <button type="button" role="menuitem" tabIndex={-1} key={command}
            onClick={() => invoke(command)}>{name}</button>)}
        <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); void editor.geometry('divide') }}>{text.divideLegacy}</button>
      </>, canCombine)}
    </div>}
    {onPreview && visibleGroups.preview && itemVisible('preview') && (
    <div className="tool-group" data-sketch-tools="preview" hidden={!contextGroups.preview}>
      <button type="button" className="sketch-preview-tool" aria-label={label('预览', 'Preview')}
        data-tooltip={label('预览', 'Preview')} disabled={previewDisabled || !onPreview}
        onClick={() => { setOpen(null); onPreview?.() }}><Play size={17} />{toolbarPrefs.labels && <span className="sketch-toolbar-label">{label('预览', 'Preview')}</span>}</button>
    </div>
    )}
    <div className="tool-group sketch-library-update-group"><SketchLibraryUpdateNotice editor={editor} enabled={!disabled} /></div>
    <div className="tool-group" data-sketch-tools="overflow">
      {menu('overflow', label('更多工具', 'More Tools'), <MoreHorizontal size={18}/>, <>
        {insertMenuItems}
        {menuTool('cut')}
        <button type="button" role="menuitem" tabIndex={-1} disabled={!canEdit} onClick={edit}>{editLabel}</button>
        {menuAction('bring-forward', label('向前移动', 'Move Forward'))}
        {menuAction('send-backward', label('向后移动', 'Move Backward'))}
        {menuAction('group', text.group)}{menuAction('ungroup', label('取消编组', 'Ungroup'))}
        {menuAction('auto-layout', label('层叠', 'Stack'))}
        {menuAction('mask-selection', text.maskGroup)}
        {menuAction('rotate-copies', label('旋转副本', 'Rotate Copies'))}
        {menuAction('create-component', componentLabel)}
        {menuAction('boolean-add', label('添加形状', 'Add Shapes'))}
        {menuAction('boolean-union', canvasPhrase('union', locale, 'sketch'))}
        {menuAction('boolean-subtract', canvasPhrase('subtract', locale, 'sketch'))}
        {menuAction('boolean-intersect', canvasPhrase('intersect', locale, 'sketch'))}
        {menuAction('boolean-exclude', canvasPhrase('exclude', locale, 'sketch'))}
        {menuAction('zoom-fit', label('缩放至全部内容', 'Zoom to Fit'))}
        {menuAction('zoom-selection', label('缩放至选区', 'Zoom to Selection'))}
        {menuAction('zoom-100', label('实际大小', 'Actual Size'))}
        {onPreview && !visibleGroups.preview && <button type="button" role="menuitem" tabIndex={-1} disabled={previewDisabled}
          onClick={() => { setOpen(null); onPreview() }}>{label('预览', 'Preview')}</button>}
        {onDataPopulate && <button type="button" role="menuitem" tabIndex={-1}
          onClick={() => { setOpen(null); onDataPopulate() }}>{label('数据填充…', 'Data Populate…')}</button>}
      </>, true, 'sketch-toolbar-overflow')}
    </div>
    {toolbarMenu && (
      <ActionContextMenu
        className="sketch-toolbar-context-menu"
        point={toolbarMenu}
        label={label('工具栏选项', 'Toolbar options')}
        onClose={() => setToolbarMenu(null)}
      >
        <button type="button" role="menuitem" data-menu-command="customize-toolbar" onClick={() => {
          const anchor = toolbarMenu
          setToolbarMenu(null)
          setCustomizeAnchor(anchor)
        }}>
          {label('自定义工具栏…', 'Customize Toolbar…')}
        </button>
        <button type="button" role="menuitem" data-menu-command="reset-toolbar" onClick={() => {
          setToolbarMenu(null)
          resetToolbar()
        }}>
          {label('恢复默认工具栏', 'Reset Default Toolbar')}
        </button>
      </ActionContextMenu>
    )}
    {customizeAnchor && typeof document !== 'undefined' && createPortal(
      (() => {
        const clamped = clampAnchoredMenu(
          { left: customizeAnchor.x, top: customizeAnchor.y, right: customizeAnchor.x + 1, bottom: customizeAnchor.y + 1 },
          { width: 260, height: 420 },
          { viewport: { width: window.innerWidth || 1280, height: window.innerHeight || 800 } },
        )
        const groupOptions: readonly [SketchToolbarGroupKey, string, string][] = [
          ['create', '创建工具（画框 / 图形 / 文本 / 形状 / 矢量）', 'Create (Frame, Text, Shapes, Vector)'],
          ['edit', '编辑与排列（编组 / 层叠 / 蒙版 / 视图）', 'Edit & Arrange (Group, Stack, Mask, View)'],
          ['tools', '工具与代理', 'Tools & Agents'],
          ['combine', '布尔运算（结合）', 'Boolean Operations'],
          ...(onPreview ? [['preview', '预览', 'Preview'] as [SketchToolbarGroupKey, string, string]] : []),
        ]
        return (
          <div
            ref={customizePopoverRef}
            className="sketch-customize-toolbar-popover"
            data-testid="sketch-customize-toolbar-popover"
            role="dialog"
            aria-label={label('自定义工具栏', 'Customize Toolbar')}
            style={{ position: 'fixed', left: clamped.left, top: clamped.top, zIndex: 1200 }}
          >
            <div className="sketch-customize-toolbar-header">
              <strong>{label('自定义工具栏', 'Customize Toolbar')}</strong>
              <button type="button" className="sketch-customize-toolbar-reset"
                onClick={resetToolbar}>
                {label('恢复默认', 'Reset')}
              </button>
            </div>
            <label className="sketch-customize-toolbar-item sketch-customize-toolbar-mode">
              <input
                type="checkbox"
                data-testid="sketch-toolbar-labels-toggle"
                checked={toolbarPrefs.labels}
                onChange={event => updateToolbarPrefs({ ...toolbarPrefs, labels: event.currentTarget.checked })}
              />
              <span>{label('图标与文字', 'Icon and Text')}</span>
            </label>
            <div className="sketch-customize-toolbar-list">
              {groupOptions.map(([key, zh, en]) => (
                <label key={key} className="sketch-customize-toolbar-item">
                  <input
                    type="checkbox"
                    data-toolbar-group-toggle={key}
                    checked={visibleGroups[key]}
                    onChange={event => updateVisibleGroups({ ...visibleGroups, [key]: event.currentTarget.checked })}
                  />
                  <span>{label(zh, en)}</span>
                </label>
              ))}
            </div>
            <div className="sketch-customize-toolbar-list sketch-customize-toolbar-tools" data-testid="sketch-toolbar-tools-list">
              {SKETCH_TOOLBAR_ITEMS.map(([id, zh, en]) => (
                <label key={id} className="sketch-customize-toolbar-item">
                  <input
                    type="checkbox"
                    data-toolbar-item-toggle={id}
                    checked={itemVisible(id)}
                    onChange={event => toggleToolbarItem(id, event.currentTarget.checked)}
                  />
                  <span>{label(zh, en)}</span>
                </label>
              ))}
            </div>
          </div>
        )
      })(),
      document.body,
    )}
  </DesignToolbar>
}
