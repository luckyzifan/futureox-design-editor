import { Fragment, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import { useEditorPanelSlice } from './editor-selectors'
import { ChevronRight, Crop, Frame, PenTool, Play, Plus, Gem, Shapes, PencilRuler, Paintbrush, TextCursor, Type, RotateCw, Scissors, Sparkles, ZoomIn, Database, MoreHorizontal } from 'lucide-react'
import { ActionContextMenu } from './ActionContextMenu'
import { clampAnchoredMenu } from './anchored-menu'
import { getAgentDock, subscribeAgentDock } from './design-ai/design-agent-dock'
import { SketchIcon } from './SketchIcon'
import { canDetachSketchSymbols } from './sketch-detach'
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
import { isCompositionKey } from './modal-keyboard'
import { editableFrameCrop } from './selection-properties'
import { sketchTemplateTargetGate } from './sketch-templates'
import { sketchInsertShapeTools, sketchInsertTools, sketchToolMenu } from './interface-layout'
import { rememberDocumentEditor } from './sketch-document-editor'
import { SketchLibraryUpdateNotice } from './SketchLibraryUpdateNotice'
import { applySketchDataMenu, listSketchDatasets } from './sketch-data'
import {
  SKETCH_TOOLBAR_ITEMS,
  addToolbarSpacer,
  defaultSketchToolbarPrefs,
  isDefaultToolbarOrder,
  isToolbarSpacer,
  loadSketchToolbarPrefs,
  moveToolbarEntry,
  removeToolbarSpacer,
  reorderToolbarEntries,
  saveSketchToolbarPrefs,
  toolbarSpacerKind,
  type SketchToolbarDisplayMode,
  type SketchToolbarPrefs,
} from './sketch-toolbar-prefs'

export { SKETCH_TOOLBAR_ITEMS }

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
  } catch (error) {
    void error
  }
}

const TOOLBAR_ITEM_LABELS = new Map<string, readonly [string, string]>(
  SKETCH_TOOLBAR_ITEMS.map(([id, zh, en]) => [id, [zh, en]] as const),
)

const TOOLBAR_ITEM_GROUP: Readonly<Record<string, SketchToolbarGroupKey>> = {
  frame: 'create',
  graphic: 'create',
  text: 'create',
  shapes: 'create',
  vector: 'create',
  cut: 'create',
  edit: 'edit',
  'bring-forward': 'edit',
  'send-backward': 'edit',
  group: 'edit',
  'auto-layout': 'edit',
  ungroup: 'edit',
  'mask-selection': 'edit',
  'rotate-copies': 'edit',
  'create-component': 'edit',
  data: 'edit',
  view: 'edit',
  tools: 'tools',
  agents: 'tools',
  combine: 'combine',
  preview: 'preview',
}

const TOOLBAR_DRAG_TYPE = 'application/x-futureox-sketch-toolbar-item'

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
  const [insertSubmenu, setInsertSubmenu] = useState<{ kind: 'shapes' | 'libraries'; anchor: HTMLButtonElement; focus: boolean } | null>(null)
  const [insertSubmenuPos, setInsertSubmenuPos] = useState<{ left: number; top: number } | null>(null)
  const insertSubmenuRef = useRef<HTMLDivElement>(null)
  const insertSubmenuId = useId()
  const [toolbarMenu, setToolbarMenu] = useState<{ x: number; y: number } | null>(null)
  const [customizeAnchor, setCustomizeAnchor] = useState<{ x: number; y: number } | null>(null)
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800,
  }))
  const [visibleGroups, setVisibleGroups] = useState<SketchToolbarGroups>(loadSketchToolbarGroups)
  const [toolbarPrefs, setToolbarPrefs] = useState<SketchToolbarPrefs>(loadSketchToolbarPrefs)
  const [draggedToolbarId, setDraggedToolbarId] = useState<string | null>(null)
  const customizePopoverRef = useRef<HTMLDivElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const pickingImages = useRef(false)
  const updateVisibleGroups = useCallback((next: SketchToolbarGroups) => {
    setVisibleGroups(next)
    saveSketchToolbarGroups(next)
  }, [])
  const updateToolbarPrefs = useCallback((next: SketchToolbarPrefs) => {
    const normalized: SketchToolbarPrefs = {
      ...next,
      labels: next.displayMode !== 'icon-only',
    }
    setToolbarPrefs(normalized)
    saveSketchToolbarPrefs(normalized)
  }, [])
  const setDisplayMode = (displayMode: SketchToolbarDisplayMode) => {
    updateToolbarPrefs({ ...toolbarPrefs, displayMode, labels: displayMode !== 'icon-only' })
  }
  const showIcons = toolbarPrefs.displayMode !== 'text-only'
  const showLabels = toolbarPrefs.displayMode !== 'icon-only'
  const itemVisible = (id: string) => !toolbarPrefs.hidden.includes(id)
  const toggleToolbarItem = (id: string, visible: boolean) => {
    const set = new Set(toolbarPrefs.hidden)
    if (visible) set.delete(id)
    else set.add(id)
    updateToolbarPrefs({ ...toolbarPrefs, hidden: [...set] })
  }
  const resetToolbar = () => {
    updateVisibleGroups({ ...DEFAULT_SKETCH_TOOLBAR_GROUPS })
    updateToolbarPrefs(defaultSketchToolbarPrefs())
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
    if (open !== 'insert') {
      setInsertSubmenu(null)
      setInsertSubmenuPos(null)
    }
  }, [open])
  useLayoutEffect(() => {
    if (open !== 'insert' || !insertSubmenu) {
      setInsertSubmenuPos(null)
      return
    }
    const place = () => {
      const panel = insertSubmenuRef.current
      const anchorRect = insertSubmenu.anchor.getBoundingClientRect()
      const parentMenu = insertSubmenu.anchor.closest<HTMLElement>('.tool-popover-content')
      const parentRect = parentMenu?.getBoundingClientRect() ?? anchorRect
      const width = panel?.offsetWidth || 224
      const height = panel?.offsetHeight || 280
      const margin = 8
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      const rightLeft = parentRect.right - 1
      const left = rightLeft + width <= vw - margin
        ? rightLeft
        : Math.max(margin, parentRect.left - width + 1)
      const top = Math.max(margin, Math.min(anchorRect.top - 6, vh - height - margin))
      setInsertSubmenuPos(prev => prev && prev.left === left && prev.top === top ? prev : { left, top })
    }
    place()
    if (insertSubmenu.focus && insertSubmenuRef.current) {
      insertSubmenuRef.current.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled),[role="menuitemradio"]:not(:disabled)')?.focus({ preventScroll: true })
    }
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, insertSubmenu])
  useEffect(() => {
    if (!customizeAnchor) return
    const syncViewport = () => {
      const width = window.innerWidth || 1280
      const height = window.innerHeight || 800
      setViewport(prev => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    syncViewport()
    const onPointerDown = (event: PointerEvent) => {
      if (customizePopoverRef.current?.contains(event.target as Node)) return
      setCustomizeAnchor(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      setCustomizeAnchor(null)
    }
    const onWindowBlur = () => setCustomizeAnchor(null)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', syncViewport)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', syncViewport)
      window.removeEventListener('blur', onWindowBlur)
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
    'detach-instance': mutable && canDetachSketchSymbols(editor),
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
  const focusCanvas = () => {
    const active = document.activeElement as HTMLElement | null
    if (active?.closest?.('[role="menu"]')) active.blur()
    document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
  }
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
  const action = (id: EditorCommand, name: string, icon: ReactNode, tier?: 1 | 2 | 3, contextActionId?: string) =>
    itemVisible(id) ? <button type="button" aria-label={name} data-tooltip={name} data-toolbar-item-id={id}
      data-sketch-context-action={contextActionId} disabled={disabled || !allowed(id)}
      className={tier ? `sketch-secondary-tool sketch-tier-${tier}` : undefined} onClick={() => invoke(id)}>{showIcons && icon}{showLabels && <span className="sketch-toolbar-label">{name}</span>}</button> : null
  const menuAction = (id: EditorCommand, name: string) =>
    <button type="button" role="menuitem" tabIndex={-1} disabled={!allowed(id)} onClick={() => invoke(id)}>{name}</button>
  const closeInsertSubmenuOnHover = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse' && insertSubmenu) setInsertSubmenu(null)
  }
  const menuTool = (id: Tool, dismissSubmenu = false) => {
    const name = localizedToolLabel(id, locale, undefined, 'sketch')
    const key = toolShortcutLabel(id, menuShortcutContext)
    return <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-checked={s.tool === id}
      aria-label={name} aria-keyshortcuts={toolAriaShortcut(id, menuShortcutContext) || undefined}
      onPointerEnter={dismissSubmenu ? closeInsertSubmenuOnHover : undefined}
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
  const componentKey = shortcutLabel('open-sketch-components', menuShortcutContext)
  const interactionKey = shortcutLabel('sketch-create-interaction', menuShortcutContext)
  const insertMenuItems = sketchInsertTools
    .flatMap(id => id === 'rectangle' ? [menuTool(id), roundedRectItem]
      : id === 'ellipse' ? [menuTool(id), triangleItem]
      : [menuTool(id)])
  const shapeMenuItems = sketchInsertShapeTools.flatMap(id =>
    id === 'rectangle' ? [menuTool(id), roundedRectItem]
      : id === 'ellipse' ? [menuTool(id), triangleItem]
      : [menuTool(id)])
  const insertTool = (id: Tool, name: string, icon: ReactNode, tier?: 1 | 4) => {
    const itemId = id === 'pen' ? 'vector' : id
    return itemVisible(itemId) ? <button type="button" className={tier ? `sketch-main-tool sketch-tier-${tier}` : 'sketch-main-tool'} data-sketch-create={id} data-toolbar-item-id={itemId} aria-label={name} data-tooltip={name} aria-pressed={s.tool === id} onClick={() => tool(id)}>{showIcons && icon}{showLabels && <span className="sketch-toolbar-label">{name}</span>}</button> : null
  }
  const menu = (id: Menu, name: string, icon: ReactNode, children: ReactNode, enabled = true, className?: string, itemId: string = id) =>
    itemVisible(itemId) ? <ToolPopover label={name} icon={icon} className={className} disabled={!enabled} open={enabled && open === id} showLabel={showLabels} hideIcon={!showIcons}
      onOpenChange={next => setOpen(next ? id : null)}>{children}</ToolPopover> : null
  const contextAction = (action: string, name: string, icon: ReactNode, onClick: () => void, active = false, unavailable = false) =>
    <button type="button" aria-label={name} title={name} data-tooltip={name} data-sketch-context-action={action}
      aria-pressed={active || undefined} disabled={disabled || unavailable} onClick={() => { setOpen(null); onClick() }}>{showIcons && icon}{showLabels && <span className="sketch-toolbar-label">{name}</span>}</button>
  const hasPreviewButton = Boolean(onPreview && visibleGroups.preview && itemVisible('preview'))
  const showCombineContext = visibleGroups.combine && itemVisible('combine')
  // Only emit unique contextual actions that are not already represented by
  // toolbarItemNodes (Edit, Mask, Component) so adjacent groups never duplicate
  // buttons and every item enforces strict disabled guards (#8087).
  const contextualTools = sketchContext === 'vector'
    ? contextAction('finish-vector', label('完成编辑', 'Done Editing'), <SketchIcon name="edit" />, () => {
        void activateTool(editor, 'select').then(() => {
          if (editor.state.tool === 'select') editor.set({ editingVertex: null, editingVertices: [] })
          focusCanvas()
        })
      }, true)
    : sketchContext === 'prototype'
      ? ((!hasPreviewButton && onPreview) || s.tool === 'hotspot'
        ? <>{!hasPreviewButton && onPreview && contextAction('preview-prototype', label('预览原型', 'Preview Prototype'), <Play size={16} />,
            () => onPreview(), false, previewDisabled)}
          {s.tool === 'hotspot' && contextAction('finish-prototype', label('完成热点', 'Done Hotspot'), <SketchIcon name="edit" />,
            () => { void activateTool(editor, 'select'); focusCanvas() }, true)}</>
        : null)
    : (sketchContext === 'boolean' || sketchContext === 'multi') && showCombineContext
      ? <>{contextAction('boolean-union', canvasPhrase('union', locale, 'sketch'), <SketchIcon name="union" />,
          () => invoke('boolean-union'), false, !allowed('boolean-union'))}
        {contextAction('boolean-subtract', canvasPhrase('subtract', locale, 'sketch'), <SketchIcon name="subtract" />,
          () => invoke('boolean-subtract'), false, !allowed('boolean-subtract'))}</>
    : null
  const contextGroups = {
    create: sketchContext === 'idle',
    edit: sketchContext !== 'idle',
    tools: true,
    combine: sketchContext === 'multi' || sketchContext === 'boolean',
    preview: true,
  }
  const commandSearchButton = itemVisible('command-search') ? (
    <button type="button" className="sketch-secondary-tool sketch-tier-1 command-search-trigger" data-toolbar-item-id="command-search" aria-label={commandSearchText[locale].label}
      data-tooltip={`${commandSearchText[locale].label}${commandSearchKey ? ` (${commandSearchKey})` : ''}`} onClick={() => requestCommandSearch()}>
      {showIcons && <Gem size={20} strokeWidth={1.7} fill="#ffc32d" color="#ae6500" />}
      {showLabels && <span className="sketch-toolbar-label">{commandSearchText[locale].label}</span>}
    </button>
  ) : null
  const openInsertSubmenu = (kind: 'shapes' | 'libraries', anchor: HTMLButtonElement, focus: boolean) => {
    setInsertSubmenu(current => current?.kind === kind && !focus ? current : { kind, anchor, focus })
  }
  const hasLibraryStylesOrTemplates = Boolean(onInsertTextStyle || onInsertLayerStyle || onInsertFrameTemplate || onInsertGraphicTemplate)
  const insertSubmenuContent = insertSubmenu?.kind === 'shapes'
    ? shapeMenuItems
    : insertSubmenu?.kind === 'libraries'
      ? <>
          {onInsertTextStyle && <button type="button" role="menuitem" tabIndex={-1}
            onClick={() => { setOpen(null); onInsertTextStyle() }}>{label('文字样式…', 'Text Style…')}</button>}
          {onInsertLayerStyle && <button type="button" role="menuitem" tabIndex={-1}
            onClick={() => { setOpen(null); onInsertLayerStyle() }}>{label('图层样式…', 'Layer Style…')}</button>}
          {onInsertFrameTemplate && <button type="button" role="menuitem" tabIndex={-1}
            onClick={() => { setOpen(null); onInsertFrameTemplate() }}>{label('画框模板…', 'Frame Template…')}</button>}
          {onInsertGraphicTemplate && <button type="button" role="menuitem" tabIndex={-1}
            onClick={() => { setOpen(null); onInsertGraphicTemplate() }}>{label('图形模板…', 'Graphic Template…')}</button>}
          {hasLibraryStylesOrTemplates && <div role="separator" />}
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
          <div role="separator" />
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(null); onPresets() }}>{text.devicePresets}</button>
        </>
      : null
  // Native macOS Sketch 2026.4.2 compact 5-group, 12-item Insert menu (#8097).
  const insertPopover = menu('insert', label('置入', 'Insert'), <Plus size={18} />, <>
        {menuTool('frame', true)}
        {menuTool('graphic', true)}
        <div role="separator" />
        {menuTool('section', true)}
        <div role="separator" />
        {menuTool('text', true)}
        <button type="button" role="menuitem" tabIndex={-1} onPointerEnter={closeInsertSubmenuOnHover}
          onClick={() => { setOpen(null); void pickImageFiles() }}>
          <span>{label('图像…', 'Image…')}</span>
        </button>
        <button type="button" role="menuitem" tabIndex={-1} onPointerEnter={closeInsertSubmenuOnHover}
          aria-label={label('组件…', 'Component…')}
          onClick={() => { setOpen(null); if (onInsertSymbol) onInsertSymbol(); else onSection('assets') }}>
          <span>{label('组件…', 'Component…')}</span>{componentKey ? <kbd>{componentKey}</kbd> : null}
        </button>
        <button type="button" role="menuitem" tabIndex={-1}
          data-insert-submenu="libraries"
          aria-haspopup="menu"
          aria-expanded={insertSubmenu?.kind === 'libraries'}
          aria-controls={insertSubmenu?.kind === 'libraries' ? insertSubmenuId : undefined}
          onPointerEnter={event => { if (event.pointerType === 'mouse') openInsertSubmenu('libraries', event.currentTarget, false) }}
          onClick={event => {
            event.preventDefault()
            openInsertSubmenu('libraries', event.currentTarget, true)
          }}>
          <span>{label('素材库', 'Libraries')}</span><ChevronRight size={14} aria-hidden="true" />
        </button>
        <div role="separator" />
        <button type="button" role="menuitem" tabIndex={-1}
          data-insert-submenu="shapes"
          aria-haspopup="menu"
          aria-expanded={insertSubmenu?.kind === 'shapes'}
          aria-controls={insertSubmenu?.kind === 'shapes' ? insertSubmenuId : undefined}
          onPointerEnter={event => { if (event.pointerType === 'mouse') openInsertSubmenu('shapes', event.currentTarget, false) }}
          onClick={event => {
            event.preventDefault()
            openInsertSubmenu('shapes', event.currentTarget, true)
          }}>
          <span>{label('形状', 'Shapes')}</span><ChevronRight size={14} aria-hidden="true" />
        </button>
        {menuTool('pen', true)}
        {menuTool('pencil', true)}
        <div role="separator" />
        <button type="button" role="menuitem" tabIndex={-1}
          data-menu-command="sketch-create-interaction"
          aria-label={label('交互', 'Interaction')}
          onPointerEnter={closeInsertSubmenuOnHover}
          onClick={() => invoke('sketch-create-interaction')}>
          <span>{label('交互', 'Interaction')}</span>{interactionKey ? <kbd>{interactionKey}</kbd> : null}
        </button>
        {menuTool('slice', true)}
      </>, true, 'sketch-insert-tool')
  const singleSelectedNode = selectedNodes.length === 1 ? selectedNodes[0] : undefined
  const activeNode = node ?? singleSelectedNode
  const isTextContext = sketchContext === 'text' && !!activeNode
  const isBitmapContext = sketchContext === 'bitmap'
  const editContextAction = isTextContext ? 'edit-text'
    : isBitmapContext ? 'edit-bitmap'
    : sketchContext === 'layer' ? 'edit-layer'
    : undefined
  const effectiveEditLabel = isTextContext ? label('编辑文本', 'Edit Text')
    : isBitmapContext ? (cropFrame ? editLabel : label('编辑位图', 'Edit Bitmap'))
    : editLabel
  const editButtonDisabled = disabled || (isBitmapContext
    ? (s.busy || editor.interactionActive || lockedIds.length > 0 || (!cropFrame && !canEditBitmap))
    : !canEdit)
  const editButton = sketchContext !== 'vector' && itemVisible('edit') ? (
    <button type="button" className="sketch-secondary-tool sketch-tier-4 sketch-edit-tool" data-toolbar-item-id="edit"
      data-sketch-context-action={editContextAction}
      aria-pressed={!!s.frameCrop || (s.tool === 'vector' && node?.kind !== 'text')}
      aria-label={effectiveEditLabel} data-tooltip={effectiveEditLabel} disabled={editButtonDisabled}
      onClick={() => {
        if (isBitmapContext) editBitmap()
        else if (isTextContext && node && canEdit) { setOpen(null); onEditText(node.id) }
        else edit()
      }}>
      {showIcons && (cropFrame ? <Crop size={17} /> : isTextContext ? <Type size={18} /> : activeNode?.kind === 'text' ? <TextCursor size={17} /> : <SketchIcon name="edit" />)}
      {showLabels && <span className="sketch-toolbar-label">{effectiveEditLabel}</span>}
    </button>
  ) : null
  const groupPopover = menu('group', text.group, <SketchIcon name="group" />, <>
    {menuAction('frame-selection', label('画框', 'Frame'))}
    {menuAction('graphic-selection', label('图形', 'Graphic'))}
    {menuAction('section-selection', label('分区', 'Section'))}
    {menuAction('group', text.group)}
    {menuAction('auto-layout', label('层叠', 'Stack'))}
    {menuAction('ungroup', label('取消编组', 'Ungroup'))}
  </>, canGroup || canUngroup || allowed('section-selection'))
  const dataButton = onDataPopulate && itemVisible('data') ? (
    <button type="button" className="sketch-secondary-tool sketch-tier-3" data-toolbar-item-id="data" aria-label={label('数据', 'Data')}
      data-tooltip={label('数据填充…', 'Data Populate…')} disabled={disabled} onClick={() => { setOpen(null); onDataPopulate() }}>
      {showIcons && <Database size={17} />}
      {showLabels && <span className="sketch-toolbar-label">{label('数据', 'Data')}</span>}
    </button>
  ) : null
  const viewPopover = menu('view', label('视图', 'View'), <ZoomIn size={17} />, <>
    {menuAction('zoom-fit', label('缩放至全部内容', 'Zoom to Fit'))}
    {menuAction('zoom-selection', label('缩放至选区', 'Zoom to Selection'))}
    {menuAction('zoom-100', label('实际大小', 'Actual Size'))}
  </>, true, 'sketch-tier-3')
  const toolsPopover = menu('tools', label('工具', 'Tools'), <PencilRuler size={17} />, <>
    {sketchToolMenu.map(id => menuTool(id))}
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
  </>)
  const agentsButton = onToggleAgents && itemVisible('agents') ? (
    <button
      type="button"
      className="sketch-secondary-tool sketch-tier-3 sketch-agents-tool"
      data-testid="sketch-agents-toggle"
      data-toolbar-item-id="agents"
      aria-label={label('显示或隐藏代理', 'Show or Hide Agents')}
      aria-pressed={agentDockOpen}
      data-tooltip={`${label('显示或隐藏代理', 'Show or Hide Agents')}${agentsKey ? ` (${agentsKey})` : ''}`}
      disabled={disabled}
      onClick={() => { setOpen(null); onToggleAgents() }}
    >
      {showIcons && <Sparkles size={17} />}
      {showLabels && <span className="sketch-toolbar-label">{label('代理', 'Agents')}</span>}
    </button>
  ) : null
  const combinePopover = menu('combine', label('结合', 'Combine'), <Shapes size={17} />, <>
    {([['boolean-add', label('添加形状', 'Add Shapes')], ['boolean-union', canvasPhrase('union', locale, 'sketch')], ['boolean-subtract', canvasPhrase('subtract', locale, 'sketch')],
      ['boolean-intersect', canvasPhrase('intersect', locale, 'sketch')], ['boolean-exclude', canvasPhrase('exclude', locale, 'sketch')]] as const)
      .map(([command, name]) => <button type="button" role="menuitem" tabIndex={-1} key={command}
        onClick={() => invoke(command)}>{name}</button>)}
    <button type="button" role="menuitem" tabIndex={-1}
      onClick={() => { setOpen(null); void editor.geometry('divide') }}>{text.divideLegacy}</button>
  </>, canCombine)
  const previewButton = onPreview && visibleGroups.preview && itemVisible('preview') ? (
    <button type="button" className="sketch-preview-tool" data-toolbar-item-id="preview" aria-label={label('预览', 'Preview')}
      data-tooltip={label('预览', 'Preview')} disabled={previewDisabled || !onPreview}
      onClick={() => { setOpen(null); onPreview?.() }}>
      {showIcons && <Play size={17} />}
      {showLabels && <span className="sketch-toolbar-label">{label('预览', 'Preview')}</span>}
    </button>
  ) : null
  const componentToolbarCommand: EditorCommand = sketchContext === 'component' && activeNode?.instance ? 'detach-instance' : 'create-component'
  const componentToolbarLabel = sketchContext === 'component' && activeNode?.instance ? label('分离实例', 'Detach Instance') : componentLabel
  const componentToolbarButton = itemVisible('create-component') ? (
    <button
      type="button"
      aria-label={componentToolbarLabel}
      data-tooltip={componentToolbarLabel}
      data-toolbar-item-id="create-component"
      data-sketch-context-action={sketchContext === 'component' ? 'component-action' : undefined}
      disabled={disabled || !allowed(componentToolbarCommand)}
      className="sketch-secondary-tool sketch-tier-3"
      onClick={() => invoke(componentToolbarCommand)}
    >
      {showIcons && <SketchIcon name="component" />}
      {showLabels && <span className="sketch-toolbar-label">{componentToolbarLabel}</span>}
    </button>
  ) : null
  const toolbarItemNodes: Readonly<Record<string, ReactNode>> = {
    'command-search': commandSearchButton,
    insert: insertPopover,
    frame: insertTool('frame', label('画框', 'Frame'), <SketchIcon name="frame" />, 4),
    graphic: insertTool('graphic', label('图形', 'Graphic'), <SketchIcon name="graphic" />, 4),
    text: insertTool('text', label('字符', 'Text'), locale === 'zh-CN' ? <SketchIcon name="textZh" /> : <Type size={20} />, 4),
    shapes: menu('shapes', label('形状', 'Shapes'), <Shapes size={17} />, shapeMenuItems, true, 'sketch-main-tool sketch-tier-4'),
    vector: insertTool('pen', label('矢量', 'Vector'), <PenTool size={20} />, 4),
    cut: insertTool('cut', label('剪刀', 'Scissors'), <Scissors size={17} />, 1),
    edit: editButton,
    'bring-forward': action('bring-forward', label('向前移动', 'Move Forward'), <SketchIcon name="forward" />, 2),
    'send-backward': action('send-backward', label('向后移动', 'Move Backward'), <SketchIcon name="backward" />, 2),
    group: groupPopover,
    'auto-layout': action('auto-layout', label('层叠', 'Stack'), <SketchIcon name="horizontal" />, 3),
    ungroup: action('ungroup', label('取消编组', 'Ungroup'), <SketchIcon name="ungroup" />, 2),
    'mask-selection': action('mask-selection', label('蒙版', 'Mask'), <SketchIcon name="ellipse" />, 2, sketchContext === 'boolean' || sketchContext === 'multi' ? 'mask-selection' : undefined),
    'rotate-copies': action('rotate-copies', label('旋转副本', 'Rotate Copies'), <RotateCw size={17} />, 3),
    'create-component': componentToolbarButton,
    data: dataButton,
    view: viewPopover,
    tools: toolsPopover,
    agents: agentsButton,
    combine: combinePopover,
    preview: previewButton,
  }
  const replaceTemplateButton = onReplaceTemplate && node?.kind === 'frame' ? (
    <button
      type="button"
      data-toolbar-item-id="replace-template"
      aria-label={replaceLabel}
      aria-haspopup="dialog"
      data-tooltip={`${replaceLabel}${replaceTemplateKey ? ` (${replaceTemplateKey})` : ''}`}
      disabled={s.busy || sketchTemplateTargetGate(s.doc, s.page, s.selection, editor.parentMap()) !== 'ready'}
      onClick={onReplaceTemplate}
    >
      {showIcons && <Frame size={17} />}
      {showLabels && <span className="sketch-toolbar-label">{replaceLabel}</span>}
    </button>
  ) : null
  const replaceStyleButton = node && node.kind !== 'frame' ? (() => {
    const isText = node.kind === 'text'
    const replaceTitle = isText ? label('替换文字样式…', 'Replace Text Style…') : label('替换图层样式…', 'Replace Layer Style…')
    return (
      <button
        type="button"
        data-toolbar-item-id="replace-style"
        aria-haspopup="dialog"
        disabled={!canReplaceSketchSelection(editor, isText ? 'text' : 'paint')}
        data-tooltip={replaceTitle}
        aria-label={replaceTitle}
        onClick={() => invoke(isText ? 'sketch-replace-text-style' : 'sketch-replace-layer-style')}
      >
        {showIcons && (isText ? <Type size={18} /> : <Paintbrush size={18} />)}
        {showLabels && <span className="sketch-toolbar-label">{replaceTitle}</span>}
      </button>
    )
  })() : null
  const contextualReplaceButton = replaceTemplateButton ?? replaceStyleButton
  const hasCustomOrder = !isDefaultToolbarOrder(toolbarPrefs.order)
  const hasFlexibleSpace = toolbarPrefs.order.some(entryId => toolbarSpacerKind(entryId) === 'flexible-space')
  const lastEditOrderIndex = (() => {
    for (let i = toolbarPrefs.order.length - 1; i >= 0; i--) {
      if (TOOLBAR_ITEM_GROUP[toolbarPrefs.order[i]] === 'edit') return i
    }
    return -1
  })()
  return <DesignToolbar className="sketch-window-tools" disabled={disabled} context={sketchContext} dataToolbarLabels={showLabels} dataToolbarDisplayMode={toolbarPrefs.displayMode}>
    <HostFileInput ref={imageInput} accept={RASTER_FILE_ACCEPT} multiple hidden onFiles={files => {
      if (files.length) onImages(files)
    }} />
    {hasCustomOrder ? (
      <>
        {contextualTools && <div className="tool-group sketch-context-tools" data-sketch-tools="context">{contextualTools}</div>}
        <div
          className="tool-group sketch-custom-toolbar-strip"
          data-sketch-toolbar-custom-order="true"
          data-has-flexible-space={hasFlexibleSpace ? 'true' : 'false'}
          style={hasFlexibleSpace ? undefined : { flex: '0 1 auto' }}
        >
          {toolbarPrefs.order.map((entryId, index) => {
            const spacer = toolbarSpacerKind(entryId)
            const replaceSlot = index === lastEditOrderIndex && visibleGroups.edit && contextualReplaceButton ? (
              <span
                className="sketch-custom-toolbar-slot sketch-custom-toolbar-replace-slot"
                data-sketch-toolbar-contextual-replace="true"
                hidden={!contextGroups.edit}
              >
                {contextualReplaceButton}
              </span>
            ) : null
            if (spacer) {
              return (
                <Fragment key={entryId}>
                  <div
                    className={spacer === 'flexible-space' ? 'sketch-toolbar-spacer sketch-toolbar-flexible-space' : 'sketch-toolbar-spacer sketch-toolbar-space'}
                    data-toolbar-spacer={spacer}
                    data-toolbar-entry-id={entryId}
                    aria-hidden="true"
                  />
                  {replaceSlot}
                </Fragment>
              )
            }
            const group = TOOLBAR_ITEM_GROUP[entryId]
            const rendered = group && !visibleGroups[group] ? null : toolbarItemNodes[entryId]
            if (!rendered && !replaceSlot) return null
            return (
              <Fragment key={entryId}>
                {rendered && (
                  <span
                    className="sketch-custom-toolbar-slot"
                    data-toolbar-entry-id={entryId}
                    hidden={group ? !contextGroups[group] : false}
                  >
                    {rendered}
                  </span>
                )}
                {replaceSlot}
              </Fragment>
            )
          })}
          {lastEditOrderIndex < 0 && visibleGroups.edit && contextualReplaceButton && (
            <span
              className="sketch-custom-toolbar-slot sketch-custom-toolbar-replace-slot"
              data-sketch-toolbar-contextual-replace="true"
              hidden={!contextGroups.edit}
            >
              {contextualReplaceButton}
            </span>
          )}
        </div>
      </>
    ) : (
    <>
    <div className="tool-group">
      {commandSearchButton}
      {insertPopover}
    </div>
    {contextualTools && <div className="tool-group sketch-context-tools" data-sketch-tools="context">{contextualTools}</div>}
    {visibleGroups.create && <div className="tool-group" data-sketch-tools="create" hidden={!contextGroups.create}>
      {toolbarItemNodes.frame}
      {toolbarItemNodes.graphic}
      {toolbarItemNodes.text}
      {toolbarItemNodes.shapes}
      {toolbarItemNodes.vector}
      {toolbarItemNodes.cut}
    </div>}
    {visibleGroups.edit && <div className="tool-group sketch-object-edit" data-sketch-tools="edit" hidden={!contextGroups.edit}>
      {editButton}
      {toolbarItemNodes['bring-forward']}
      {toolbarItemNodes['send-backward']}
      {groupPopover}
      {toolbarItemNodes['auto-layout']}
      {toolbarItemNodes.ungroup}
      {toolbarItemNodes['mask-selection']}
      {toolbarItemNodes['rotate-copies']}
      {toolbarItemNodes['create-component']}
      {dataButton}
      {viewPopover}
      {replaceTemplateButton}
      {replaceStyleButton}
    </div>}
    {visibleGroups.tools && <div className="tool-group" data-sketch-tools="tools" hidden={!contextGroups.tools}>
      {toolsPopover}
      {agentsButton}
    </div>}
    {visibleGroups.combine && <div className="tool-group" data-sketch-tools="combine" hidden={!contextGroups.combine}>
      {combinePopover}
    </div>}
    {previewButton && (
    <div className="tool-group" data-sketch-tools="preview" hidden={!contextGroups.preview}>
      {previewButton}
    </div>
    )}
    </>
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
    {open === 'insert' && insertSubmenu && insertSubmenuContent && typeof document !== 'undefined' && createPortal(
      <div
        ref={insertSubmenuRef}
        id={insertSubmenuId}
        className="tool-popover-content tool-popover-submenu"
        data-ui-mode="sketch"
        data-insert-submenu-panel={insertSubmenu.kind}
        role="menu"
        aria-label={insertSubmenu.kind === 'shapes' ? label('形状', 'Shapes') : label('素材库', 'Libraries')}
        tabIndex={-1}
        style={{
          left: insertSubmenuPos?.left ?? -1000,
          top: insertSubmenuPos?.top ?? -1000,
          visibility: insertSubmenuPos ? 'visible' : 'hidden',
        }}
        onPointerDown={event => event.stopPropagation()}
        onPointerMove={event => {
          event.stopPropagation()
          const button = (event.target as Element).closest<HTMLButtonElement>('[role="menuitem"],[role="menuitemradio"]')
          if (button && !button.disabled) button.focus({ preventScroll: true })
        }}
        onPointerUp={event => event.stopPropagation()}
        onWheel={event => event.stopPropagation()}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'ArrowLeft' || event.key === 'Escape') {
            event.preventDefault()
            const anchor = insertSubmenu.anchor
            setInsertSubmenu(null)
            anchor.focus({ preventScroll: true })
            return
          }
          if (event.key === 'Tab') {
            event.preventDefault()
            setInsertSubmenu(null)
            setOpen(null)
            return
          }
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled),[role="menuitemradio"]:not(:disabled)')]
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault()
            const at = items.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
              (Math.max(at, 0) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            items[next]?.focus({ preventScroll: true })
            items[next]?.scrollIntoView?.({ block: 'nearest' })
          } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            const active = document.activeElement as HTMLButtonElement
            if (items.includes(active)) active.click()
          }
        }}
      >
        {insertSubmenuContent}
      </div>,
      document.body,
    )}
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
          { viewport },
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
                checked={showLabels}
                onChange={event => setDisplayMode(event.currentTarget.checked ? 'icon-and-text' : 'icon-only')}
              />
              <span>{label('图标与文字', 'Icon and Text')}</span>
            </label>
            <div className="sketch-customize-toolbar-display-modes" role="radiogroup" aria-label={label('显示模式', 'Display Mode')} data-testid="sketch-toolbar-display-mode">
              {(() => {
                const displayModes = [
                  ['icon-only', '仅图标', 'Icon Only'],
                  ['icon-and-text', '图标与文字', 'Icon & Text'],
                  ['text-only', '仅文字', 'Text Only'],
                ] as const
                return displayModes.map(([mode, zh, en], idx) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={toolbarPrefs.displayMode === mode}
                    tabIndex={toolbarPrefs.displayMode === mode ? 0 : -1}
                    data-toolbar-display-mode-option={mode}
                    onClick={() => setDisplayMode(mode)}
                    onKeyDown={event => {
                      if (event.defaultPrevented || isCompositionKey(event.nativeEvent) ||
                          event.metaKey || event.ctrlKey || event.altKey) return
                      let nextIndex = -1
                      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (idx + 1) % displayModes.length
                      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (idx - 1 + displayModes.length) % displayModes.length
                      else if (event.key === 'Home') nextIndex = 0
                      else if (event.key === 'End') nextIndex = displayModes.length - 1
                      if (nextIndex < 0) return
                      event.preventDefault()
                      event.stopPropagation()
                      const nextMode = displayModes[nextIndex][0]
                      setDisplayMode(nextMode)
                      event.currentTarget.parentElement
                        ?.querySelector<HTMLButtonElement>(`[data-toolbar-display-mode-option="${nextMode}"]`)
                        ?.focus()
                    }}
                  >
                    {label(zh, en)}
                  </button>
                ))
              })()}
            </div>
            <div className="sketch-customize-toolbar-spacers">
              <button
                type="button"
                data-testid="sketch-toolbar-add-space"
                onClick={() => updateToolbarPrefs({ ...toolbarPrefs, order: addToolbarSpacer(toolbarPrefs.order, 'space') })}
              >
                {label('＋ 间距', '+ Space')}
              </button>
              <button
                type="button"
                data-testid="sketch-toolbar-add-flexible-space"
                onClick={() => updateToolbarPrefs({ ...toolbarPrefs, order: addToolbarSpacer(toolbarPrefs.order, 'flexible-space') })}
              >
                {label('＋ 弹性间距', '+ Flexible Space')}
              </button>
            </div>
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
              {toolbarPrefs.order.map((id, index) => {
                const spacer = toolbarSpacerKind(id)
                const pair = TOOLBAR_ITEM_LABELS.get(id)
                const title = spacer === 'flexible-space'
                  ? label('弹性间距', 'Flexible Space')
                  : spacer === 'space'
                    ? label('间距', 'Space')
                    : pair ? label(pair[0], pair[1]) : id
                return (
                  <div
                    key={id}
                    draggable
                    className={`sketch-customize-toolbar-item sketch-customize-toolbar-order-row${draggedToolbarId === id ? ' is-dragging' : ''}`}
                    data-toolbar-order-item={id}
                    onDragStart={event => {
                      setDraggedToolbarId(id)
                      event.dataTransfer?.setData(TOOLBAR_DRAG_TYPE, id)
                      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragOver={event => {
                      if (!draggedToolbarId && !event.dataTransfer?.types?.includes(TOOLBAR_DRAG_TYPE)) return
                      event.preventDefault()
                      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
                    }}
                    onDrop={event => {
                      event.preventDefault()
                      const source = draggedToolbarId || event.dataTransfer?.getData(TOOLBAR_DRAG_TYPE)
                      setDraggedToolbarId(null)
                      if (source && source !== id) {
                        updateToolbarPrefs({ ...toolbarPrefs, order: reorderToolbarEntries(toolbarPrefs.order, source, id) })
                      }
                    }}
                    onDragEnd={() => setDraggedToolbarId(null)}
                  >
                    <span className="sketch-customize-toolbar-grip" aria-hidden="true">⠿</span>
                    {spacer ? (
                      <span className="sketch-customize-toolbar-spacer-label">{title}</span>
                    ) : (
                      <label className="sketch-customize-toolbar-check">
                        <input
                          type="checkbox"
                          data-toolbar-item-toggle={id}
                          checked={itemVisible(id)}
                          onChange={event => toggleToolbarItem(id, event.currentTarget.checked)}
                        />
                        <span>{title}</span>
                      </label>
                    )}
                    <span className="sketch-customize-toolbar-row-actions">
                      <button
                        type="button"
                        aria-label={label(`上移 ${title}`, `Move ${title} up`)}
                        data-toolbar-move-up={id}
                        disabled={index === 0}
                        onClick={() => updateToolbarPrefs({ ...toolbarPrefs, order: moveToolbarEntry(toolbarPrefs.order, id, -1) })}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={label(`下移 ${title}`, `Move ${title} down`)}
                        data-toolbar-move-down={id}
                        disabled={index === toolbarPrefs.order.length - 1}
                        onClick={() => updateToolbarPrefs({ ...toolbarPrefs, order: moveToolbarEntry(toolbarPrefs.order, id, 1) })}
                      >
                        ↓
                      </button>
                      {isToolbarSpacer(id) && (
                        <button
                          type="button"
                          aria-label={label(`移除 ${title}`, `Remove ${title}`)}
                          data-toolbar-remove-spacer={id}
                          onClick={() => updateToolbarPrefs({ ...toolbarPrefs, order: removeToolbarSpacer(toolbarPrefs.order, id) })}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })(),
      document.body,
    )}
  </DesignToolbar>
}
