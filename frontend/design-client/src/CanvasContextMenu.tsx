import { useInterfacePreferences } from './interface-preference'
import { canvasText } from './canvas-interface-messages'
import { OpenSelectionMotion } from './motion-menu'
import { figmaObjectCommandReason } from './figma-object-commands'
import { canFitFrameContents } from './selection-properties'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, Lock } from 'lucide-react'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { isEffectivelyLocked } from './layer-lock'
import type { CurveMode, Point } from './model'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { editablePointNetwork } from './editable-network'
import { changeCurveModes, deleteAndHealVertex, explicitCurveMode } from './pen-geometry'
import { canCloseSelectionPath, canOpenSelectionPath } from './sketch-path-commands'
import { splitEdge } from './vector'
import { pointNetworkPatch } from './vector-point-corners'
import { sendSelection, sendTargets } from './sketch-send'
import { componentsPage } from './sketch-symbol'
import { canEditMenuSelection, canvasContextItems, clampContextMenu, lockedSelectionIds, moveToPageIndex, pluginsMenuIndex, wholeRowsHeight, type ContextMenuOrigin } from './canvas-menu-model'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { figmaDevMode } from './figma-dev-mode'
import { formatShortcutCombo, shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { desktopBridge } from './desktop'
import { isProtectedPage, realPages } from './fig-document'
import { pluginMatchesLayout } from './plugins/catalog'
import { pluginLaunchGrant, requestOpenPlugins, requestOpenWidgetCatalog } from './plugins/open-plugins'
import { requestCommandSearch } from './command-search-session'
import { designImageAiMenuLabel, imageAiMenuReason, runDesignImageAiMenu, type DesignImageAiMenuAction } from './design-ai/image-ai-actions'
import { annotationQueueActionLabel, openAnnotationQueue } from './design-ai/annotation-queue'
import { autoLayoutContentContext, requestOpenDesignAssistant, requestSelectionAi, selectionAiLabel, selectionAiNeedsOptions, selectionAiReason, type SelectionAiAction } from './design-ai/selection-ai-actions'
import { SelectionAiOptionsDialog } from './design-ai/SelectionAiOptionsDialog'
import { selectedDesignAiImage } from './design-ai/import-layers'
import { sketchSelectivePasteCommandIds } from './sketch-selective-paste'
import { bodyPortalScale } from './menu-placement-scale'
import { useBodyOverlayPresence } from './workspace-body-state'
import type { CanvasLayerCandidate } from './canvas-layer-candidates'
import { applySketchDataMenu, canPopulateSketchDataSelection, listSketchDatasets, sketchDataTargets } from './sketch-data'
import {
  SKETCH_MASK_MODE_COMMANDS,
  SKETCH_TEXT_SUBMENU_COMMANDS,
  sketchContextLabel,
} from './sketch-context-menu-items'
import {
  contextMenuCopy,
  renderSketchBranchIcon,
  renderSketchCommandIcon,
} from './sketch-context-menu-icons'

export type { CanvasLayerCandidate } from './canvas-layer-candidates'
export type VectorContextTarget = { nodeId: string; vertexId?: string; edgeId?: string }
export type CanvasContextMenuProps = {
  editor: Editor
  /** Browser client coordinates; the menu is portaled outside the canvas clip. */
  x: number
  y: number
  worldPoint: Point
  origin?: ContextMenuOrigin
  candidates?: CanvasLayerCandidate[]
  layerPickerOnly?: boolean
  vectorTarget?: VectorContextTarget
  onLayerPreview?: (id: string | null) => void
  onClose: () => void
  onEditText?: (id: string) => void
  onToggleUi?: () => void
  interfaceVisible?: boolean
  /** Layer rows. Collapses/expands the tree; does not edit the document. */
  onCollapseLayers?: () => void
  onExpandAllLayers?: () => void
  onCollapseOtherLayers?: () => void
}

/** Directional safe-triangle test for submenu hover hysteresis. Returns true
 * when `point` lies inside the triangle formed by the pointer `apex` and the
 * near vertical edge of `rect`, so diagonal travel toward an open submenu
 * never prematurely closes it. */
export function isPointInSafeTriangle(
  point: Point,
  apex: Point,
  rect: { left: number; right: number; top: number; bottom: number },
  padY = 10,
): boolean {
  const rightSide = rect.left >= apex.x
  const edgeX = rightSide ? rect.left : rect.right
  if (rightSide ? point.x < apex.x || point.x > edgeX : point.x > apex.x || point.x < edgeX) return false
  const a = apex
  const b = { x: edgeX, y: rect.top - padY }
  const c = { x: edgeX, y: rect.bottom + padY }
  const sign = (p1: Point, p2: Point, p3: Point) => (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
  const d1 = sign(point, a, b)
  const d2 = sign(point, b, c)
  const d3 = sign(point, c, a)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

const sketchBranches = {
  layers: ['select-all', 'select-all-force', 'select-all-top-level', 'select-matching', 'select-inverse', 'select-children', 'select-parent', 'select-containing-symbol'],
  copy: ['copy-properties', 'sketch-copy-css', 'sketch-copy-layer-id', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'copy-as-design-layers', 'copy-as-svg', 'copy-as-png'],
  paste: [
    'paste-over-selection', 'paste-as-rich-text', 'paste-in-place',
    'paste-properties', 'paste-properties-no-corners',
    ...sketchSelectivePasteCommandIds,
  ],
  group: ['group', 'frame-selection', 'graphic-selection', 'section-selection', 'sketch-container-section', 'ungroup'],
  boolean: ['boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude'],
  move: ['bring-forward', 'send-backward', 'bring-to-front', 'send-to-back', 'sketch-move-up', 'sketch-move-to-frame', 'sketch-move-to-top'],
  align: ['align-left', 'align-horizontal-center', 'align-right', 'align-top', 'align-vertical-center', 'align-bottom',
    'distribute-horizontal','distribute-vertical'],
  transform: [
    'set-tool-scale', 'rotate-90-left', 'rotate-90-right', 'rotate-180',
    'flip-horizontal', 'flip-vertical', 'resize-to-original-size',
    'fit-frame-content', 'size-to-fill', 'fit-pixel-bounds', 'round-to-pixel', 'make-grid',
  ],
  path: ['set-tool-cut', 'close-path', 'join-paths', 'reverse-order', 'outline-stroke', 'flatten', 'flatten-to-bitmap', 'edit-bitmap', 'convert-vector', 'rotate-copies'],
  image: [
    'sketch-image-replace', 'sketch-image-remove-bg-people', 'sketch-image-remove-bg-object',
    'sketch-image-trim-transparency', 'sketch-image-reduce-size', 'sketch-image-replace-with-fill',
  ],
  text: [...SKETCH_TEXT_SUBMENU_COMMANDS],
  data: [],
} satisfies Record<string, EditorCommand[]>
type SketchBranch = keyof typeof sketchBranches
const windowsClipboard: EditorCommand[] = ['copy', 'paste-here', 'paste-to-replace']
const windowsStack: EditorCommand[] = ['bring-to-front', 'send-to-back']
const figmaStructureBeforeRename: EditorCommand[] = ['group', 'frame-selection', 'section-selection', 'ungroup', 'convert-section']
const figmaStructureAfterRename: EditorCommand[] = ['flatten', 'outline-stroke', 'mask-selection']
const windowsStructure: EditorCommand[] = [...figmaStructureBeforeRename, 'rename', ...figmaStructureAfterRename]
const windowsLayout: EditorCommand[] = ['auto-layout', 'remove-auto-layout']
const windowsComponents: EditorCommand[] = ['create-component', 'detach-instance', 'go-to-main-component', 'reset-instance']
const windowsVisibility: EditorCommand[] = ['show-selection', 'hide-selection', 'lock-selection', 'unlock-selection']
const windowsFlip: EditorCommand[] = ['flip-horizontal', 'flip-vertical']
const windowsPrimary = new Set<EditorCommand>([...windowsClipboard, ...windowsStack, ...windowsStructure, ...windowsLayout, ...windowsComponents, 'suggest-auto-layout',
  ...windowsVisibility, ...windowsFlip, 'figma-show-comments'])
const propertyKeys = new Set<EditorCommand>(['copy-properties', 'paste-properties', 'copy-fills', 'copy-strokes', 'copy-effects'])

type MenuBranch = SketchBranch | 'layout-options' | 'more' | 'pages' | 'plugins' | 'widgets' | 'copy-as' | 'selection' | 'order' | 'transform' | 'geometry' | 'view'
const sketchDirect: EditorCommand[] = [
  'sketch-replace-layer-style',
  'cut', 'copy', 'paste', 'duplicate', 'delete',
  'auto-layout', 'remove-auto-layout',
  'rename', 'lock-selection', 'unlock-selection', 'hide-selection', 'show-selection', 'sketch-ignore-stack', 'sketch-set-thumbnail', 'sketch-toggle-template',
  'create-component', 'go-to-main-component', 'reset-instance', 'detach-instance',
  'mask-selection', ...SKETCH_MASK_MODE_COMMANDS, 'swap-fills-and-strokes',
  'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links',
  'export-selected',
]
const grouped = new Set<string>(['move-to-page', ...Object.values(sketchBranches).flat(), ...sketchDirect])

// Reverse hit order gives frontmost siblings first. Sketch lists their common
// ancestors once, before those siblings, without changing right-click targeting.
export function sketchPickerRows(hits: readonly CanvasLayerCandidate[], parents: ReadonlyMap<string, string>) {
  const byId = new Map(hits.map(hit => [hit.id, hit]))
  const depths = new Map<string, number>()
  const rows: (CanvasLayerCandidate & { depth: number })[] = []
  function visit(hit: CanvasLayerCandidate): number {
    const saved = depths.get(hit.id)
    if (saved !== undefined) return saved
    let parent = parents.get(hit.id)
    while (parent && !byId.has(parent)) parent = parents.get(parent)
    const depth = parent ? visit(byId.get(parent)!) + 1 : 0
    depths.set(hit.id, depth)
    rows.push({ ...hit, depth })
    return depth
  }
  hits.forEach(visit)
  return rows
}
type OpenBranch = { name: MenuBranch; anchor: HTMLButtonElement; focus: boolean }

function menuButtons(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')]
}

/**
 * A menu taller than the window scrolls inside the room below `top`. Its box then
 * ends on a row's bottom edge, so the last visible row is whole (#2969). Rows are
 * measured after layout; without a layout engine the room is used as it is.
 */
function useRowBoundMaxHeight(menu: RefObject<HTMLElement | null>, top: number | null) {
  // The body portal scales the menu visually around its top-left corner: `top`
  // stays a viewport coordinate, but the CSS `maxHeight` caps layout pixels, so
  // the room below it is converted once into the menu's own space (#4725).
  const room = top === null ? undefined : Math.max(160, (window.innerHeight - top - 8) / bodyPortalScale())
  const [bound, setBound] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = menu.current
    if (!element || room === undefined) return
    let next: number | null = null
    if (element.scrollHeight > room) {
      const style = window.getComputedStyle(element)
      const frame = (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
      const rows = Array.from(element.children, row => row instanceof HTMLElement ? { top: row.offsetTop, height: row.offsetHeight } : { top: 0, height: 0 })
      if (rows.some(row => row.height > 0)) next = wholeRowsHeight(rows, room - frame) + frame
    }
    setBound(old => old === next ? old : next)
  })
  return bound ?? room
}

export function CanvasContextMenu({ editor, x, y, worldPoint, origin = editor.state.selection.length ? 'canvas' : 'empty-canvas',
  candidates = [], layerPickerOnly = false, vectorTarget, onLayerPreview, onClose, onEditText, onToggleUi, interfaceVisible = true,
  onCollapseLayers, onExpandAllLayers, onCollapseOtherLayers }: CanvasContextMenuProps) {
  const { locale, uiMode, figmaKeyboardLayout } = useInterfacePreferences(), text = canvasText[locale]
  useBodyOverlayPresence('canvasContextMenuOpen')
  const previousUiMode = useRef(uiMode)
  useEffect(() => {
    if (previousUiMode.current === uiMode) return
    previousUiMode.current = uiMode
    onClose()
  }, [onClose, uiMode])
  const state = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const root = useRef<HTMLDivElement>(null), submenu = useRef<HTMLDivElement>(null), close = useRef(onClose)
  const previousFocus = useRef(document.activeElement), restoreFocus = useRef(false)
  const hoverClose = useRef<number | undefined>(undefined)
  const safeApex = useRef<Point | null>(null)
  const lastPointer = useRef<Point | null>(null)
  close.current = onClose
  const [position, setPosition] = useState({ x, y })
  const [childPosition, setChildPosition] = useState<Point | null>(null)
  const [scrollHints, setScrollHints] = useState({ top: false, bottom: false })
  const updateScrollHints = () => {
    const menu = root.current
    if (!menu) return
    const top = menu.scrollTop > 1
    const bottom = menu.scrollTop + menu.clientHeight < menu.scrollHeight - 1
    setScrollHints(previous => previous.top === top && previous.bottom === bottom ? previous : { top, bottom })
  }
  const [branch, setBranch] = useState<OpenBranch | null>(null)
  const [pluginRows, setPluginRows] = useState<{ grant: string; name: string }[]>([])
  const [aiOptions, setAiOptions] = useState<SelectionAiAction | null>(null)
  const maxHeight = useRowBoundMaxHeight(root, position.y)
  const childMaxHeight = useRowBoundMaxHeight(submenu, childPosition?.y ?? null)
  const submenuId = useId()
  const context = useRef({ x, y, session: editor.sessionGeneration, page: state.page, version: state.version, selection: state.selection.join('\n') })
  if (context.current.x !== x || context.current.y !== y)
    context.current = { x, y, session: editor.sessionGeneration, page: state.page, version: state.version, selection: state.selection.join('\n') }
  const profile = useShortcutProfile()
  const profileMode = useShortcutProfileMode()
  const figma = uiMode === 'figma', empty = origin === 'empty-canvas', figmaDevReadOnly = figma && figmaDevMode()
  const readOnly = useEditorReadOnly(editor)
  const pageProtected = isProtectedPage(state.doc, state.page)
  const enLocale = locale === 'en'
  const busyOrActive = state.busy || editor.interactionActive
  const writeBlocked = readOnly || editor.readOnly || pageProtected || busyOrActive
  const openMotion = useContext(OpenSelectionMotion)
  const figmaDesktopDesign = figma && !layerPickerOnly && !vectorTarget && !figmaDevReadOnly
  const isWin32 = desktopBridge()?.platform === 'win32'
  const winCanvas = figmaDesktopDesign && profile === 'figma-like' && isWin32 && (empty || origin === 'canvas')
  const figmaSelectionMenu = figmaDesktopDesign && !empty && (origin === 'canvas' || origin === 'layers')
  const figmaCompactMenu = figmaSelectionMenu || (figmaDesktopDesign && profile === 'figma-like' && isWin32 && empty)
  const shortcutContext = { profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode,
    profileExplicit: profileMode !== 'follow-layout', ...(figmaCompactMenu ? { keyboardLayout: figmaKeyboardLayout } : {}) }
  const toggleUiShortcut = shortcutLabel('toggle-ui', shortcutContext) ?? formatShortcutCombo(figma ? 'Mod+\\' : 'Mod+.', shortcutPlatform())
  const commandSearchShortcut = shortcutLabel('open-command-search', shortcutContext) ?? formatShortcutCombo('Mod+K', shortcutPlatform())
  const menuCopy = contextMenuCopy(locale)
  const primaryBranch = layerPickerOnly ? 'layers' : null
  const flyout = !layerPickerOnly ? branch : null
  const plugins = branch?.name === 'plugins'
  const send = !figma && !empty && !layerPickerOnly ? sendSelection(editor) : undefined
  const labels: Record<MenuBranch, string> = {
    'layout-options': enLocale ? 'More layout options' : '更多布局选项',
    copy: menuCopy.sketchCopyBranch, paste: menuCopy.sketchPasteBranch,
    group: locale === 'en' ? 'Group' : '编组',
    boolean: figma ? (locale === 'en' ? 'Boolean groups' : '布尔运算') : (locale === 'en' ? 'Combine' : '布尔运算'),
    move: locale === 'en' ? 'Move' : '移动',
    align: locale === 'en' ? 'Align' : '对齐', transform: locale === 'en' ? 'Transform' : '变换',
    path: locale === 'en' ? 'Path' : '路径',
    image: locale === 'en' ? 'Image' : '图像',
    text: sketchContextLabel('text-branch', locale),
    data: enLocale ? 'Data' : '数据',
    more: locale === 'en' ? 'More' : '更多',
    order: locale === 'en' ? 'Arrange' : '排列',
    geometry: locale === 'en' ? 'Geometry' : '几何',
    view: text.viewMenu,
    widgets: text.widgets,
    layers: figma || layerPickerOnly ? text.selectLayer : locale === 'en' ? 'Select' : '选择', pages: send ? (locale === 'en' ? 'Send To' : '发送至') : text.moveToPage, plugins: text.plugins, 'copy-as': figmaCompactMenu ? (enLocale ? 'Copy/Paste as' : '复制/粘贴为') : text.copyAs, selection: text.selectSame,
  }
  const items = layerPickerOnly ? [] : canvasContextItems(editor, shortcutContext, uiMode, origin)
  const parents = editor.parentMap(state.doc), locked = !layerPickerOnly && !!lockedSelectionIds(editor).length
  const visible = useMemo(() => candidates.filter((candidate) => {
    let id: string | undefined = candidate.id
    if (!state.doc.nodes[id]) return false
    if (candidate.hidden && figma && state.outlines && state.outlineHiddenLayers !== false) return true
    while (id && state.doc.nodes[id]) { if (!state.doc.nodes[id].visible) return false; id = parents.get(id) }
    return true
  }), [candidates, figma, parents, state.doc, state.outlineHiddenLayers, state.outlines])
  const pickerRows = useMemo(() => sketchPickerRows(visible, parents), [visible, parents])
  const selected = state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : undefined

  useLayoutEffect(() => {
    const menu = root.current
    if (!menu) return
    // scrollWidth/Height are layout pixels while the portal renders them
    // scaled; convert so the clamp reserves the menu's visual size (#4725).
    const scale = bodyPortalScale()
    const rect = menu.getBoundingClientRect()
    // Include borders and round up fractional Windows row heights to avoid
    // showing a scrollbar when the entire menu fits.
    const height = menu.scrollHeight + (winCanvas ? menu.offsetHeight - menu.clientHeight + 1 : 0)
    const size = { width: Math.max(rect.width, menu.scrollWidth * scale), height: Math.max(rect.height, height * scale) }
    const next = clampContextMenu({ x, y }, size, { width: window.innerWidth, height: window.innerHeight })
    setPosition((old) => old.x === next.x && old.y === next.y ? old : next)
  }, [x, y, primaryBranch, winCanvas, figmaCompactMenu, plugins ? pluginRows.length : 0, locale])
  useLayoutEffect(() => {
    const menu = root.current
    if (menu) (menuButtons(menu)[0] ?? menu).focus({ preventScroll: true })
  }, [x, y, primaryBranch])
  useLayoutEffect(() => {
    updateScrollHints()
  }, [position, maxHeight, origin, locale, branch, plugins, items.length])
  useLayoutEffect(() => {
    const menu = submenu.current, owner = root.current
    if (!flyout || !menu || !owner) return
    const item = flyout.anchor.getBoundingClientRect(), rect = owner.getBoundingClientRect(), size = menu.getBoundingClientRect()
    const room = { width: window.innerWidth, height: window.innerHeight }
    // Butt the submenu against the parent by sharing the 1px border; a 4px
    // gap let the pointer fall through and close the branch mid-travel.
    const left = rect.right - 1 + size.width <= room.width - 8 ? rect.right - 1 : rect.left - size.width + 1
    setChildPosition(clampContextMenu({ x: left, y: item.top - 5 }, size, room))
  }, [flyout, position, locale, plugins ? pluginRows.length : 0])
  useLayoutEffect(() => {
    if (flyout?.focus && submenu.current)
      (menuButtons(submenu.current)[0] ?? submenu.current).focus({ preventScroll: true })
  }, [flyout])
  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && !root.current?.contains(target) && !submenu.current?.contains(target)) close.current()
    }
    const dismiss = () => close.current()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('wheel', outside, { capture: true, passive: true })
    window.addEventListener('blur', dismiss); window.addEventListener('resize', dismiss)
    return () => {
      window.clearTimeout(hoverClose.current)
      document.removeEventListener('pointerdown', outside, true); document.removeEventListener('wheel', outside, true)
      window.removeEventListener('blur', dismiss); window.removeEventListener('resize', dismiss)
      const previous = previousFocus.current
      if (restoreFocus.current && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => {
    if (!plugins) { setPluginRows([]); return }
    let cancel = false
    const list = desktopBridge()?.plugins?.list
    if (!list) { setPluginRows([]); return }
    setPluginRows([])
    void list().then(result => {
      if (cancel || result.status !== 'ok') return
      setPluginRows(result.plugins.flatMap(plugin => {
        if (plugin.disabled === true || !pluginMatchesLayout(plugin, uiMode)) return []
        const grant = pluginLaunchGrant(plugin.grant)
        const name = plugin.displayName.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80)
        return grant && name ? [{ grant, name }] : []
      }).slice(0, 32))
    }).catch(() => { if (!cancel) setPluginRows([]) })
    return () => { cancel = true }
  }, [plugins, uiMode])
  useEffect(() => {
    const opening = context.current
    if (opening.session !== editor.sessionGeneration || opening.page !== state.page || opening.version !== state.version || opening.selection !== state.selection.join('\n')) close.current()
  }, [editor, state.page, state.version, state.selection])

  function openPlugins(grant?: string) {
    restoreFocus.current = true
    close.current()
    const accepted = pluginLaunchGrant(grant)
    queueMicrotask(() => requestOpenPlugins(accepted))
  }
  function action(command: EditorCommand | 'add-motion', pageId?: string) {
    const token = { session: editor.sessionGeneration, version: editor.state.version, page: editor.state.page, selection: editor.state.selection.join('\n') }
    close.current()
    queueMicrotask(() => {
      if (token.session !== editor.sessionGeneration || token.version !== editor.state.version || token.page !== editor.state.page || token.selection !== editor.state.selection.join('\n')) return
      document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
      if (command === 'add-motion') return openMotion?.(locale)
      void dispatchEditorCommand(editor, command, { worldPoint: { ...worldPoint }, pageId })
    })
  }
  function openBranch(name: MenuBranch, anchor: HTMLButtonElement, focus: boolean, pointer?: Point) {
    window.clearTimeout(hoverClose.current)
    if (pointer) safeApex.current = pointer
    // Hover may reuse an open branch, but each explicit keyboard/click entry
    // must refocus its first enabled child even when the branch was already open.
    setBranch(current => current?.anchor === anchor && !focus ? current : { name, anchor, focus })
  }
  function closeBranch(focus: boolean) {
    window.clearTimeout(hoverClose.current)
    safeApex.current = null
    if (focus) branch?.anchor.focus({ preventScroll: true })
    setBranch(null)
  }
  function scheduleHoverTransition(current: Point, perform: () => void) {
    const submenuEl = submenu.current
    const apex = safeApex.current ?? lastPointer.current
    if (flyout && submenuEl && apex) {
      const rect = submenuEl.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0 && isPointInSafeTriangle(current, apex, rect)) {
        window.clearTimeout(hoverClose.current)
        hoverClose.current = window.setTimeout(perform, 280)
        return
      }
    }
    window.clearTimeout(hoverClose.current)
    hoverClose.current = window.setTimeout(perform, 120)
  }
  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>, child = false) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const key = event.key
    if (event.repeat && ['Enter', ' ', 'Escape', 'Tab'].includes(key)) { event.preventDefault(); return }
    if ((key === 'ArrowLeft' || key === 'Escape') && (child || (!layerPickerOnly && branch))) {
      event.preventDefault()
      closeBranch(true)
      return
    }
    if (key === 'Escape' || key === 'Tab') {
      event.preventDefault()
      if (key === 'Escape' && !child) {
        const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
        if (canvas?.isConnected) previousFocus.current = canvas
      }
      restoreFocus.current = true
      close.current()
      return
    }
    const active = document.activeElement as HTMLButtonElement | null
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
      event.preventDefault()
      const buttons = menuButtons(event.currentTarget), at = active ? buttons.indexOf(active) : -1
      const next = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 :
        at < 0 ? (key === 'ArrowDown' ? 0 : buttons.length - 1) : (at + (key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[next]?.focus({ preventScroll: true }); buttons[next]?.scrollIntoView({ block: 'nearest' })
    } else if (key === 'Enter' || key === ' ' || key === 'ArrowRight' && active?.dataset.menuGroup) {
      event.preventDefault()
      active?.click()
    }
  }

  function syncPointerFocus(event: React.PointerEvent) {
    event.stopPropagation()
    if (event.pointerType !== 'mouse') return
    lastPointer.current = { x: event.clientX, y: event.clientY }
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('button[role^="menuitem"]')
    if (!button || button.disabled || document.activeElement === button) return
    button.focus({ preventScroll: true })
  }
  function branchButton(name: MenuBranch, disabled = false) {
    const expanded = branch?.name === name
    return <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? submenuId : undefined} data-menu-group={name} disabled={disabled}
      data-layer-picker={name === 'layers' || undefined} data-page-picker={name === 'pages' || undefined}
      data-plugin-picker={name === 'plugins' || undefined}
      onPointerEnter={event => {
        if (disabled || event.pointerType !== 'mouse') return
        const pt = { x: event.clientX, y: event.clientY }
        const anchorEl = event.currentTarget
        if (flyout && flyout.name !== name) {
          scheduleHoverTransition(pt, () => openBranch(name, anchorEl, false, pt))
        } else {
          openBranch(name, anchorEl, false, pt)
        }
      }}
      onClick={event => openBranch(name, event.currentTarget, true)}>
      {!figma && renderSketchBranchIcon(name)}
      <span className="context-label">{labels[name]}</span><ChevronRight size={14} aria-hidden="true" className="context-menu-chevron" />
    </button>
  }
  const layerPicker = origin === 'canvas' && visible.length > 0 && <>
    <div role="separator" />
    {branchButton('layers', busyOrActive)}
  </>
  const pluginPicker = branchButton('plugins', busyOrActive)
  const pagePicker = (disabled: boolean) => branchButton('pages', busyOrActive || (!send && disabled))
  function menuCommand(item: (typeof items)[number]) {
    const role = typeof item.checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem'
    const trailingCheck = item.command === 'sketch-set-thumbnail'
    const leadingIcon = !figma ? renderSketchCommandIcon(item.command) : null
    return <button type="button" role={role} key={item.command} data-menu-command={item.command} aria-label={item.label}
      aria-checked={item.checked} disabled={item.disabled}
      className={item.danger ? 'context-danger' : undefined}
      onPointerEnter={event => {
        if (!flyout || !root.current?.contains(event.currentTarget)) return
        scheduleHoverTransition({ x: event.clientX, y: event.clientY }, () => closeBranch(false))
      }}
      onPointerMove={event => {
        if (!item.disabled) event.currentTarget.focus({ preventScroll: true })
      }}
      onClick={() => action(item.command)}>
      {leadingIcon}
      <span className="context-label">{typeof item.checked === 'boolean' && !trailingCheck && <Check size={13} aria-hidden="true" style={{ visibility: item.checked ? 'visible' : 'hidden', flex: 'none' }} />}{item.label}</span>
      {trailingCheck && item.checked && <Check size={13} aria-hidden="true" className="context-trailing-check" style={{ flex: 'none' }} />}
      {item.shortcut && <kbd>{item.shortcut}</kbd>}
    </button>
  }
  const byCommand = new Map(items.map(item => [item.command, item]))
  const commandRows = (commands: readonly EditorCommand[]) => commands.flatMap(command => {
    const item = byCommand.get(command)
    return item ? [menuCommand(item)] : []
  })
  function renderBranch(name: MenuBranch) {
    if (figmaCompactMenu && name === 'layout-options') {
      const disabled = !canEditMenuSelection(editor)
      return <>
        {menuCommand({ command: 'suggest-auto-layout', group: 'layout',
          label: enLocale ? 'Suggest auto layout' : '建议自动布局',
          shortcut: shortcutLabel('suggest-auto-layout', shortcutContext),
          disabled: disabled || !!figmaObjectCommandReason('suggest-auto-layout', editor, locale) })}
        {menuCommand({ command: 'remove-all-auto-layout', group: 'layout',
          label: enLocale ? 'Remove all auto layout' : '移除全部自动布局',
          disabled: disabled || !!figmaObjectCommandReason('remove-all-auto-layout', editor, locale) })}
        <div role="separator" />
        {menuCommand({ command: 'fit-frame-content', group: 'layout', label: enLocale ? 'Resize to fit' : '调整尺寸以适应内容',
          shortcut: shortcutLabel('fit-frame-content', shortcutContext),
          disabled: disabled || !selected || !canFitFrameContents(state.doc, selected, false) })}
      </>
    }
    if (figmaCompactMenu && name === 'more') return <>
      {figmaExtras.map(menuCommand)}
      {figmaExtras.length > 0 && moreAiSection && <div role="separator" />}
      {moreAiSection}
    </>
    if (figmaCompactMenu && name === 'copy-as') {
      const link = byCommand.get('copy-link')
      const properties = items.filter(row => row.group === 'copy-as' && propertyKeys.has(row.command))
      return <>
        {link && menuCommand({ ...link, label: enLocale ? 'Copy link to selection' : '复制选区链接' })}
        {items.filter(row => row.group === 'copy-as' && row !== link && !propertyKeys.has(row.command)).map(menuCommand)}
        {properties.length > 0 && <><div role="separator" />{properties.map(menuCommand)}</>}
      </>
    }
    if (name === 'view') return <>
      {commandRows(['toggle-rulers', 'toggle-grid', 'toggle-layout-guides', 'toggle-layout-grids'])}
      {onToggleUi && <button type="button" role="menuitemcheckbox" aria-label={text.showInterface}
        aria-checked={interfaceVisible} disabled={state.busy || editor.interactionActive}
        onClick={() => { restoreFocus.current = true; close.current(); onToggleUi() }}>
        <span className="context-label">
          <Check size={13} aria-hidden="true" style={{ visibility: interfaceVisible ? 'visible' : 'hidden', flex: 'none' }} />
          {text.showInterface}
        </span>
        <kbd>{toggleUiShortcut}</kbd>
      </button>}
    </>
    if (name === 'data') {
      const datasets = listSketchDatasets(state.doc, locale)
      const canPopulate = !writeBlocked && (empty || state.selection.length === 0 || canPopulateSketchDataSelection(editor))
      const canRefresh = !writeBlocked && sketchDataTargets(editor, state.selection.length ? state.selection : undefined).length > 0
      const canDetach = !writeBlocked && sketchDataTargets(editor, state.selection).length > 0
      const applyDataset = (datasetId: string) => {
        if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) return
        restoreFocus.current = true
        close.current()
        try {
          const result = applySketchDataMenu(editor, datasetId, {
            locale,
            ...(empty ? { insertOnly: true, point: { ...worldPoint } } : {}),
          })
          editor.notify(
            result.mode === 'inserted'
              ? (enLocale ? `Inserted data layer from ${result.dataset.name}.` : `已从「${result.dataset.name}」插入数据图层`)
              : (enLocale ? `Populated ${result.populated} layer(s) from ${result.dataset.name}.` : `已向 ${result.populated} 个图层填充「${result.dataset.name}」`),
            { key: 'sketchDataApplied', inserted: result.mode === 'inserted' ? 1 : 0, populated: result.mode === 'populated' ? result.populated : 0 },
          )
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          editor.notify(message, { key: 'sketchDataFailed', error: message })
        }
      }
      return <>
        {datasets.map(dataset => <button key={dataset.id} type="button" role="menuitem"
          data-menu-command={`sketch-data:${dataset.id}`}
          disabled={!canPopulate}
          onClick={() => applyDataset(dataset.id)}>
          <span className="context-label">{dataset.name}</span>
        </button>)}
        <div role="separator" />
        <button type="button" role="menuitem" data-menu-command="sketch-refresh-data"
          disabled={!canRefresh}
          onClick={() => action('sketch-refresh-data')}><span className="context-label">{enLocale ? 'Refresh Data' : '刷新数据'}</span></button>
        <button type="button" role="menuitem" data-menu-command="sketch-detach-data"
          disabled={!canDetach} onClick={() => action('sketch-detach-data')}>
          <span className="context-label">{enLocale ? 'Disconnect from Data Source' : '断开数据源'}</span></button>
      </>
    }
    return <>
      {name === 'layers' ? pickerRows.map(candidate => <button type="button" role="menuitem" key={candidate.id}
        data-layer-candidate={candidate.id} style={{ paddingLeft: 6 + 14 * Math.min(candidate.depth, 8) }}
        aria-label={`${text.selectLayer} ${candidate.name}${candidate.locked ? text.lockedSuffix : ''}`}
        onPointerEnter={() => onLayerPreview?.(candidate.id)} onFocus={() => onLayerPreview?.(candidate.id)} onBlur={() => onLayerPreview?.(null)}
        onClick={() => { restoreFocus.current = true; editor.select([candidate.id]); close.current() }}>
        <Check aria-hidden size={13} style={{ visibility: state.selection.includes(candidate.id) ? 'visible' : 'hidden' }}/>
        <span className="context-label">{candidate.name}</span>{candidate.locked && <Lock size={12} aria-hidden="true" />}
      </button>) : name === 'pages' && send ? <>
        {sendTargets(editor, send).map(t => <button type="button" role="menuitem" key={t.id}
          data-send-target={t.id} disabled={writeBlocked || locked || t.current} style={{ paddingLeft: 8 + Math.min(8, t.depth) * 14 }}
          onClick={() => { if (!writeBlocked && !locked) action('sketch-send-to', t.id) }}><span className="context-label">{t.name}</span></button>)}
        <div role="separator" />
        {send.components && !componentsPage(state.doc) &&
          <button role="menuitem" type="button" disabled={writeBlocked || locked} onClick={() => { if (!writeBlocked && !locked) action('sketch-send-components') }}>
            {locale === 'en' ? 'New “Components” Page' : '新建“组件”页面'}</button>}
        <button type="button" role="menuitem" disabled={writeBlocked || locked} onClick={() => { if (!writeBlocked && !locked) action('sketch-send-new-page') }}>
          {locale === 'en' ? 'New Page…' : '新建页面…'}</button>
      </> : name === 'pages' ? realPages(state.doc).map(page =>
        <button type="button" role="menuitem" key={page.id}
          disabled={writeBlocked || locked || figmaDevReadOnly || page.id === state.page}
          onClick={() => { if (!writeBlocked && !locked && !figmaDevReadOnly) action('move-to-page', page.id) }}>{page.name}</button>) :
        name === 'plugins' ? <>
          <button type="button" role="menuitem" onClick={() => openPlugins()}>{text.openPlugins}</button>
          {pluginRows.length > 0 && <div role="separator" />}
          {pluginRows.map(plugin => <button type="button" role="menuitem" key={plugin.grant} onClick={() => openPlugins(plugin.grant)}>
            <span className="context-label">{plugin.name}</span>
          </button>)}
        </> : name === 'widgets' ? <>
          <button type="button" role="menuitem" onClick={() => {
            restoreFocus.current = true
            close.current()
            queueMicrotask(requestOpenWidgetCatalog)
          }}>{text.manageWidgets}</button>
        </> : name === 'copy' && !figma ? <>
          {commandRows(['copy'])}
          {byCommand.has('copy') && <div role="separator" />}
          {commandRows(sketchBranches.copy)}
        </> : name === 'paste' && !figma ? <>
          {commandRows(['paste'])}
          {byCommand.has('paste') && <div role="separator" />}
          {commandRows(sketchBranches.paste)}
        </> : name === 'more' ? (() => {
          const baseMore = items.filter(item => !grouped.has(item.command))
          const layerFolded = !figma && origin === 'layers'
            ? commandRows(['swap-fills-and-strokes', 'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links'])
            : []
          const treeFolded = !figma && origin === 'layers' && (onExpandAllLayers || onCollapseOtherLayers) ? <>
            {onExpandAllLayers && <button type="button" role="menuitem" data-menu-command="expand-all-layers" disabled={busyOrActive}
              onClick={() => { onExpandAllLayers(); restoreFocus.current = true; close.current() }}>
              {renderSketchCommandIcon('expand-all-layers')}
              <span className="context-label">{menuCopy.expandAllLayers}</span>
            </button>}
            {onCollapseOtherLayers && <button type="button" role="menuitem" data-menu-command="collapse-other-layers" disabled={busyOrActive}
              onClick={() => { onCollapseOtherLayers(); restoreFocus.current = true; close.current() }}>
              {renderSketchCommandIcon('collapse-other-layers')}
              <span className="context-label">{menuCopy.collapseOtherLayers}</span>
            </button>}
          </> : null
          const hasBeforeAi = baseMore.length > 0 || layerFolded.length > 0 || !!treeFolded
          return <>
            {baseMore.map(menuCommand)}
            {layerFolded.length > 0 && <>{baseMore.length > 0 && <div role="separator" />}{layerFolded}</>}
            {treeFolded && <>{(baseMore.length > 0 || layerFolded.length > 0) && <div role="separator" />}{treeFolded}</>}
            {!figma && aiSection && <>{hasBeforeAi && <div role="separator" />}{aiSection}</>}
          </>
        })()
          : name in sketchBranches ? commandRows(sketchBranches[name as SketchBranch])
          : items.filter(item => item.group === name).map(menuCommand)}
      {!figma && name === 'layers' && !layerPickerOnly && <>
        {visible.length > 0 && <div role="separator"/>}
        {commandRows(sketchBranches.layers)}
      </>}
    </>
  }

  // Layer rows fold stacking, geometry, and transforms so Cut/Duplicate/Delete
  // fit without the menu running to the bottom of the window.
  const foldedGroups = origin === 'layers' && figma
    ? ['copy-as', 'selection', 'order', 'transform', 'geometry', 'boolean']
    : ['copy-as', 'selection', 'boolean']
  const visibleItems = items.filter((item, index) =>
    !foldedGroups.includes(item.group) || !state.selection.length || items.findIndex(other => other.group === item.group) === index)
  const hasTransformGroup = state.selection.length > 0 && visibleItems.some(item => foldedGroups.includes(item.group) && item.group === 'transform')
  const commands = visibleItems.map(item => item.command)
  const menuLabel = origin === 'layers' ? text.layerMenu : origin === 'inspector' ? text.layerActions : text.menu
  // Context AI rows (Figma 126 selection parity): rename, rewrite/shorten/
  // translate text, make prototype, image remove-background and upscale.
  const closeForAi = (run: () => void) => {
    restoreFocus.current = true
    close.current()
    queueMicrotask(run)
  }
  const selectionNodes = state.selection.map(id => state.doc.nodes[id]).filter(Boolean)
  const aiSelectionActions: SelectionAiAction[] = ['rename-layers']
  if (selectionNodes.some(node => node.kind === 'text' && node.text.trim()))
    aiSelectionActions.push('rewrite-text', 'shorten-text', 'translate-text')
  if (autoLayoutContentContext(editor).textCount > 0) aiSelectionActions.push('replace-content', 'duplicate-with-new-content')
  if (selectionNodes.some(node => node.kind === 'frame' || node.kind === 'section')) aiSelectionActions.push('make-prototype')
  const aiImageActions: DesignImageAiMenuAction[] = selectedDesignAiImage(editor)
    ? ['make-image', 'remove-background', 'boost-resolution', 'isolate-object', 'erase-object'] : []
  const renderAiSelectionButton = (action: SelectionAiAction) => {
    const reason = selectionAiReason(editor, action, locale)
    return <button key={action} type="button" role="menuitem" data-menu-command={`ai-${action}`}
      disabled={busyOrActive || !!reason} title={reason}
      onClick={() => {
        if (selectionAiNeedsOptions(action)) setAiOptions(action)
        else closeForAi(() => { requestSelectionAi(editor, action) })
      }}>
      <span className="context-label">{selectionAiLabel(action, locale)}</span>
    </button>
  }
  const hasSelectionAi = !empty && !layerPickerOnly && !figmaDevReadOnly && state.selection.length > 0
  const aiRenameRow = hasSelectionAi && renderAiSelectionButton('rename-layers')
  const renderAiImageButtons = () => aiImageActions.map(action => {
    const reason = imageAiMenuReason(editor, action, locale)
    return <button key={action} type="button" role="menuitem" data-menu-command={`ai-image-${action}`}
      disabled={busyOrActive || !!reason} title={reason}
      onClick={() => closeForAi(() => {
        void runDesignImageAiMenu(editor, action)
          .then(result => { if (!result.opened) editor.notify(`已添加 ${result.count} 个 AI 图片图层，可继续编辑或撤销`) })
          .catch(failure => editor.notify(failure instanceof Error ? failure.message : '图片 AI 操作失败'))
      })}>
      <span className="context-label">{designImageAiMenuLabel(action, locale)}</span>
    </button>
  })
  const aiSection = hasSelectionAi && <>
    <button type="button" role="menuitem" data-menu-command="ai-open-assistant"
      disabled={busyOrActive}
      onClick={() => closeForAi(() => { requestOpenDesignAssistant(editor) })}>
      <span className="context-label">{enLocale ? 'AI assistant…' : 'AI 设计助手…'}</span>
    </button>
    <button type="button" role="menuitem" data-menu-command="ai-annotation-queue"
      disabled={busyOrActive}
      onClick={() => closeForAi(() => { openAnnotationQueue(editor) })}>
      <span className="context-label">{annotationQueueActionLabel(locale)}</span>
    </button>
    {aiSelectionActions.map(renderAiSelectionButton)}
    {renderAiImageButtons()}
  </>
  const moreAiSection = hasSelectionAi && <>
    <button type="button" role="menuitem" data-menu-command="ai-open-assistant"
      disabled={busyOrActive}
      onClick={() => closeForAi(() => { requestOpenDesignAssistant(editor) })}>
      <span className="context-label">{enLocale ? 'AI assistant…' : 'AI 设计助手…'}</span>
    </button>
    <button type="button" role="menuitem" data-menu-command="ai-annotation-queue"
      disabled={busyOrActive}
      onClick={() => closeForAi(() => { openAnnotationQueue(editor) })}>
      <span className="context-label">{annotationQueueActionLabel(locale)}</span>
    </button>
    {aiSelectionActions.filter(action => action !== 'rename-layers').map(renderAiSelectionButton)}
    {renderAiImageButtons()}
  </>
  const aiMenu = figma && !figmaCompactMenu && aiSection && <>
    {aiSection}
    <div role="separator" />
  </>
  // Figma 126 desktop menu order across macOS, Windows, and Linux for both
  // canvas and layer-tree selections, keeping secondary & AI items under More.
  const figmaExtras = figmaCompactMenu ? items.filter(item =>
    item.command !== 'move-to-page' && item.group !== 'copy-as' && (item.group !== 'boolean' || !byCommand.has('boolean-union')) && !windowsPrimary.has(item.command)) : []
  const addMotion = figmaSelectionMenu && openMotion && <button type="button" role="menuitem" data-menu-command="add-motion"
    disabled={!canEditMenuSelection(editor)}
    onClick={() => action('add-motion')}><span className="context-label">{enLocale ? 'Add motion' : '添加动效'}</span></button>
  const figmaMenu = () => <>
    {empty ? <>
      {commandRows(['paste-here'])}
      <div role="separator" />
      {onToggleUi && <button type="button" role="menuitem" data-menu-command="toggle-ui" disabled={busyOrActive}
        onClick={() => { close.current(); onToggleUi() }}>
        <span className="context-label">{text.toggleUi}</span><kbd>{toggleUiShortcut}</kbd>
      </button>}
      {commandRows(['figma-show-comments'])}
      <div role="separator" />
      <button type="button" role="menuitem" data-menu-command="open-command-search" disabled={busyOrActive}
        onClick={() => { close.current(); requestCommandSearch(previousFocus.current) }}>
        <span className="context-label">{enLocale ? 'Actions…' : '快速操作…'}</span>
        <kbd>{shortcutLabel('open-command-search', shortcutContext)}</kbd>
      </button>
    </> : <>
      {commandRows(windowsClipboard)}
      {items.some(item => item.group === 'copy-as') && branchButton('copy-as', busyOrActive)}
      <div role="separator" />
      {addMotion}
      {origin === 'canvas' && visible.length > 0 && branchButton('layers', busyOrActive)}
      {pagePicker(writeBlocked || locked || figmaDevReadOnly || realPages(state.doc).length < 2)}
      <div role="separator" />
      {commandRows(windowsStack)}
      <div role="separator" />
      {onEditText && selected?.kind === 'text' && !locked && <button type="button" role="menuitem"
        disabled={writeBlocked} onClick={() => { if (writeBlocked) return; close.current(); onEditText(selected.id) }}>{text.editText}</button>}
      {commandRows(figmaStructureBeforeRename)}
      {commandRows(['rename'])}
      {aiRenameRow}
      {commandRows(figmaStructureAfterRename)}
      {byCommand.has('boolean-union') && branchButton('boolean', busyOrActive)}
      <div role="separator" />
      {commandRows(windowsLayout)}
      {branchButton('layout-options', busyOrActive)}
      <div role="separator" />
      {commandRows(windowsComponents)}
    </>}
    {pluginPicker}
    {branchButton('widgets', !desktopBridge()?.plugins?.list || busyOrActive)}
    {(figmaExtras.length > 0 || moreAiSection) && branchButton('more', busyOrActive)}
    {!empty && origin === 'layers' && layerTreeButtons && <>
      <div role="separator" />
      {layerTreeButtons}
    </>}
    {!empty && <>
      <div role="separator" />
      {commandRows(windowsVisibility)}
      <div role="separator" />
      {commandRows(windowsFlip)}
    </>}
  </>
  const vectorNodeTarget = vectorTarget ? state.doc.nodes[vectorTarget.nodeId] : undefined
  const renderVectorMenu = () => {
    if (!vectorTarget || !vectorNodeTarget) return null
    let net: ReturnType<typeof editablePointNetwork> | null = null
    try { net = vectorNodeTarget.network ?? editablePointNetwork(vectorNodeTarget, !figma) } catch { net = null }
    const activeVertices = vectorTarget.vertexId
      ? (state.editingVertices?.includes(vectorTarget.vertexId) ? state.editingVertices : [vectorTarget.vertexId])
      : (state.editingVertices?.length ? state.editingVertices : state.editingVertex ? [state.editingVertex] : [])
    const activeMode = net && activeVertices.length === 1 ? explicitCurveMode(net, activeVertices[0]) : undefined
    const vectorLocked = locked || isEffectivelyLocked(state.doc, vectorNodeTarget.id, parents)
    const vectorWriteBlocked = () =>
      editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) ||
      state.busy || editor.state.busy || editor.interactionActive || vectorLocked || figmaDevReadOnly
    const applyMode = (mode: CurveMode) => {
      if (!activeVertices.length || vectorWriteBlocked()) return
      close.current()
      editor.update([vectorTarget.nodeId], target => {
        const network = target.network ?? editablePointNetwork(target, !figma)
        changeCurveModes(network, activeVertices, mode)
        if (!target.network) Object.assign(target, pointNetworkPatch(target, network))
      }, '修改锚点曲线模式')
    }
    const splitRightClickedEdge = () => {
      const edgeId = vectorTarget.edgeId
      if (!edgeId || vectorWriteBlocked()) return
      close.current()
      editor.update([vectorTarget.nodeId], target => {
        const network = target.network ?? editablePointNetwork(target, !figma)
        splitEdge(network, edgeId)
        if (!target.network) Object.assign(target, pointNetworkPatch(target, network))
      }, '分割路径段')
    }
    const deleteHeal = () => {
      if (!activeVertices.length || !net || vectorWriteBlocked()) return
      close.current()
      // Clone the plain graph before entering the Immer draft: an update draft
      // Proxy cannot be structured-cloned, and the pure heal helper returns a
      // new graph rather than mutating its input.
      let network = structuredClone(net)
      const ids = activeVertices.filter(vid => network.vertices.some(vertex => vertex.id === vid))
      if (!ids.length) return
      for (const vid of ids) network = deleteAndHealVertex(network, vid)
      if (!network.vertices.length) {
        editor.removeNodes([vectorTarget.nodeId], '删除并修复路径')
      } else {
        editor.update([vectorTarget.nodeId], target => {
          if (!target.network) Object.assign(target, pointNetworkPatch(target, network))
          else target.network = network
        }, '删除并修复路径')
      }
      editor.set({ editingVertex: null, editingVertices: [] })
    }
    const canOpen = canOpenSelectionPath(editor)
    const canClose = canCloseSelectionPath(editor)
    const curveRows: readonly [CurveMode, string, string][] = [
      ['straight', '尖角', 'Straight'],
      ['mirrored', '镜像对称', 'Mirrored'],
      ['independent', figma ? '断开手柄' : '独立手柄', figma ? 'Disconnected' : 'Independent'],
      ['asymmetric', '非对称', 'Asymmetric'],
    ]
    const disabled = writeBlocked || vectorLocked || figmaDevReadOnly
    return <>
      {activeVertices.length > 0 && <>
        {curveRows.map(([mode, zh, en]) => (
          <button key={mode} type="button" role="menuitemradio" aria-checked={activeMode === mode}
            data-menu-command={`vector-mode-${mode}`} disabled={disabled} onClick={() => applyMode(mode)}>
            <span className="context-label">
              <Check size={13} aria-hidden="true" style={{ visibility: activeMode === mode ? 'visible' : 'hidden', flex: 'none' }} />
              {locale === 'en' ? en : zh}
            </span>
          </button>
        ))}
        <div role="separator" />
      </>}
      {vectorTarget.edgeId && <>
        <button type="button" role="menuitem" data-menu-command="vector-split-edge" disabled={disabled}
          onClick={splitRightClickedEdge}>
          <span className="context-label">{enLocale ? (figma ? 'Add point' : 'Add Point') : '添加锚点'}</span>
        </button>
        <div role="separator" />
      </>}
      {figma && <button type="button" role="menuitem" data-menu-command="delete-and-heal"
        disabled={disabled || !activeVertices.length} onClick={deleteHeal}>
        <span className="context-label">{enLocale ? 'Delete and heal' : '删除并修复路径'}</span>
      </button>}
      <button type="button" role="menuitem" data-menu-command={canOpen ? 'open-path' : 'close-path'}
        disabled={disabled || (!canOpen && !canClose)} onClick={() => action(canOpen ? 'open-path' : 'close-path')}>
        <span className="context-label">{canOpen ? (enLocale ? (figma ? 'Open path' : 'Open Path') : '开放路径') : (enLocale ? (figma ? 'Close path' : 'Close Path') : '闭合路径')}</span>
      </button>
      <button type="button" role="menuitem" data-menu-command="flatten" disabled={disabled}
        onClick={() => action('flatten')}>
        <span className="context-label">{enLocale ? 'Flatten' : (figma ? '展平' : '合并')}</span>
      </button>
      <div role="separator" />
      <button type="button" role="menuitem" data-menu-command="vector-edit-done" disabled={busyOrActive}
        onClick={() => { restoreFocus.current = true; close.current(); editor.set({ tool: 'select', editingVertex: null, editingVertices: [] }) }}>
        <span className="context-label">{enLocale ? (figma ? 'Done editing' : 'Done Editing') : '完成编辑'}</span>
      </button>
    </>
  }
  const layerTreeButtons = origin === 'layers' && (onCollapseLayers || onExpandAllLayers || onCollapseOtherLayers) && <>
    {onExpandAllLayers && <button type="button" role="menuitem" data-menu-command="expand-all-layers" disabled={busyOrActive}
      onClick={() => { onExpandAllLayers(); restoreFocus.current = true; close.current() }}>
      {!figma && renderSketchCommandIcon('expand-all-layers')}
      <span className="context-label">{menuCopy.expandAllLayers}</span>
    </button>}
    {onCollapseOtherLayers && <button type="button" role="menuitem" data-menu-command="collapse-other-layers" disabled={busyOrActive}
      onClick={() => { onCollapseOtherLayers(); restoreFocus.current = true; close.current() }}>
      {!figma && renderSketchCommandIcon('collapse-other-layers')}
      <span className="context-label">{menuCopy.collapseOtherLayers}</span>
    </button>}
    {onCollapseLayers && <button type="button" role="menuitem" data-menu-command="collapse-layers" disabled={busyOrActive}
      onClick={() => { onCollapseLayers(); restoreFocus.current = true; close.current() }}>
      {!figma && renderSketchCommandIcon('collapse-layers')}
      <span className="context-label">{menuCopy.collapseLayers}</span>
      {uiMode === 'sketch'
        ? <kbd>{formatShortcutCombo(shortcutPlatform() === 'mac' ? 'Ctrl+Mod+C' : 'Mod+Alt+Shift+C', shortcutPlatform())}</kbd>
        : <kbd>{formatShortcutCombo('Alt+L', shortcutPlatform())}</kbd>}
    </button>}
  </>
  const sketchCollapseLayerButton = !figma && origin === 'layers' && onCollapseLayers && (
    <button type="button" role="menuitem" data-menu-command="collapse-layers" disabled={busyOrActive}
      onClick={() => { onCollapseLayers(); restoreFocus.current = true; close.current() }}>
      {renderSketchCommandIcon('collapse-layers')}
      <span className="context-label">{menuCopy.collapseLayers}</span>
      <kbd>{formatShortcutCombo(shortcutPlatform() === 'mac' ? 'Ctrl+Mod+C' : 'Mod+Alt+Shift+C', shortcutPlatform())}</kbd>
    </button>
  )
  const renderEmptyCanvasMenu = () => {
    if (figma) return <>
      {commandRows(['paste-here'])}
      {onToggleUi && <>
        <div role="separator" />
        <button type="button" role="menuitem" data-menu-command="toggle-ui" aria-label={text.toggleUi}
          disabled={busyOrActive} onClick={() => { close.current(); onToggleUi() }}>
          <span className="context-label">{text.toggleUi}</span>
          <kbd>{toggleUiShortcut}</kbd>
        </button>
      </>}
      <div role="separator" />
      <button type="button" role="menuitem" data-menu-command="open-command-search" aria-label={menuCopy.figmaActions}
        disabled={busyOrActive} onClick={() => { close.current(); requestCommandSearch(previousFocus.current) }}>
        <span className="context-label">{menuCopy.figmaActions}</span>
        <kbd>{commandSearchShortcut}</kbd>
      </button>
      {pluginPicker}
    </>
    return <>
      {commandRows(['paste-here', 'select-all'])}
      <div role="separator" />
      <div role="presentation" className="context-menu-section-heading" data-menu-section="zoom">{menuCopy.zoomSection}</div>
      {commandRows(['zoom-100', 'zoom-fit'])}
      <div role="separator" />
      {branchButton('view', busyOrActive || !!byCommand.get('toggle-rulers')?.disabled)}
    </>
  }
  let previousGroup = ''
  const moreItems = items.filter(item => !grouped.has(item.command))
  const sketchLayerMenu = !figma && !empty && state.selection.length > 0 && origin === 'layers'
  const hasSketchMore = moreItems.length > 0 || !!aiSection ||
    (sketchLayerMenu && (!!onExpandAllLayers || !!onCollapseOtherLayers ||
      byCommand.has('swap-fills-and-strokes') || byCommand.has('set-prototype-start') ||
      byCommand.has('convert-to-hotspot') || byCommand.has('remove-prototype-links')))
  const portalScale = bodyPortalScale()
  const scrollHintWidth = root.current?.offsetWidth || (figma ? 252 : 226)
  const menuLayoutHeight = Math.min(maxHeight ?? Infinity, root.current?.clientHeight || maxHeight || 0)
  return createPortal(<>
    <div ref={root} role="menu" aria-label={primaryBranch ? labels[primaryBranch] : menuLabel} className="canvas-context-menu"
      data-ui-mode={uiMode} data-windows-canvas={winCanvas || undefined} data-figma-desktop-menu={figmaCompactMenu || undefined} data-menu-origin={origin} data-vector-context-menu={vectorTarget && vectorNodeTarget ? 'true' : undefined}
      style={{ left: position.x, top: position.y, maxHeight: maxHeight }} tabIndex={-1}
      onPointerDown={event => event.stopPropagation()} onPointerMove={syncPointerFocus} onPointerUp={event => event.stopPropagation()}
      onPointerLeave={() => onLayerPreview?.(null)} onScroll={() => { updateScrollHints(); if (flyout) closeBranch(false) }}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }} onKeyDown={event => onMenuKeyDown(event)}>
      {vectorTarget && vectorNodeTarget ? renderVectorMenu() : primaryBranch ? renderBranch(primaryBranch) : empty ? renderEmptyCanvasMenu() : figmaCompactMenu ? figmaMenu() : <>
        {!empty && onEditText && selected?.kind === 'text' && !locked && !figmaDevReadOnly && <>
          <button type="button" role="menuitem" disabled={writeBlocked} onClick={() => { if (writeBlocked) return; close.current(); onEditText(selected.id) }}>
            {!figma && renderSketchCommandIcon('edit-text')}
            <span className="context-label">{text.editText}</span>
          </button>
          <div role="separator" />
        </>}
        {!figma && !empty && state.selection.length > 0 ? <>
          {commandRows(['sketch-replace-layer-style'])}
          {byCommand.has('sketch-replace-layer-style') && <div role="separator" />}
          {commandRows(['cut'])}
          {branchButton('copy', busyOrActive)}
          {branchButton('paste', busyOrActive)}
          {commandRows(['duplicate'])}
          <div role="separator" />
          {branchButton('group', busyOrActive)}
          {byCommand.has('boolean-union') && branchButton('boolean', busyOrActive)}
          {branchButton('move', busyOrActive)}
          {branchButton('align', busyOrActive)}
          {branchButton('transform', busyOrActive)}
          {!sketchLayerMenu && branchButton('path', busyOrActive)}
          {byCommand.has('text-align-left') && branchButton('text', busyOrActive)}
          {byCommand.has('sketch-image-replace') && branchButton('image', busyOrActive)}
          {!sketchLayerMenu && branchButton('data', busyOrActive)}
          {commandRows(['auto-layout', 'remove-auto-layout'])}
          <div role="separator" />
          {commandRows(['rename', 'lock-selection', 'unlock-selection', 'hide-selection', 'show-selection', 'sketch-ignore-stack', 'sketch-set-thumbnail', 'sketch-toggle-template'])}
          <div role="separator" />
          {commandRows(sketchLayerMenu
            ? ['create-component', 'go-to-main-component', 'reset-instance', 'detach-instance', 'mask-selection', ...SKETCH_MASK_MODE_COMMANDS]
            : ['create-component', 'go-to-main-component', 'reset-instance', 'detach-instance', 'mask-selection', ...SKETCH_MASK_MODE_COMMANDS, 'swap-fills-and-strokes'])}
          {!sketchLayerMenu && (byCommand.has('set-prototype-start') || byCommand.has('convert-to-hotspot') || byCommand.has('remove-prototype-links')) && <>
            <div role="separator" />
            {commandRows(['set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links'])}
          </>}
          <div role="separator" />
          {sketchCollapseLayerButton}
          {!sketchLayerMenu && branchButton('layers', busyOrActive)}
          {pagePicker(!byCommand.get('move-to-page') || !!byCommand.get('move-to-page')?.disabled)}
          {pluginPicker}
          {hasSketchMore && branchButton('more', busyOrActive)}
          {commandRows(['delete', 'export-selected'])}
        </> : <>{aiMenu}{visibleItems.map((item, index) => {
          if (empty && !figma && (item.command === 'toggle-grid' || item.command === 'toggle-layout-grids' || item.command === 'toggle-layout-guides')) return null
          const separator = previousGroup && previousGroup !== item.group
          previousGroup = item.group
          if (empty && !figma && item.command === 'toggle-rulers') return <div key={item.command} role="none">
            {separator && <div role="separator" />}
            {branchButton('view', busyOrActive || item.disabled)}
          </div>
          if (state.selection.length && foldedGroups.includes(item.group)) {
            const name = item.group as MenuBranch
            return <div key={item.group} role="none">
              {separator && <div role="separator" />}
              {origin === 'layers' && item.group === 'transform' && layerTreeButtons}
              {branchButton(name, busyOrActive)}
            </div>
          }
          const pageSlot = figma && !empty && index === moveToPageIndex(commands)
          const pluginSlot = figma && !empty && index === pluginsMenuIndex(commands)
          return <div key={item.command} role="none">
            {pageSlot && <>{layerPicker || <div role="separator" />}{pagePicker(writeBlocked || locked || figmaDevReadOnly || realPages(state.doc).length < 2)}</>}
            {pluginSlot && <><div role="separator" />{pluginPicker}</>}
            {separator && <div role="separator" />}
            {item.command === 'move-to-page' ? pagePicker(!!item.disabled) : menuCommand(item)}
          </div>
        })}{figma && origin === 'layers' && !hasTransformGroup && layerTreeButtons && <><div role="separator" />{layerTreeButtons}</>}</>}
        {figma && !empty && moveToPageIndex(commands) >= commands.length && pluginsMenuIndex(commands) >= commands.length && <>
          <div role="separator" />
          {pluginPicker}
          {origin === 'canvas' && visible.length > 0 && branchButton('layers', busyOrActive)}
          {pagePicker(writeBlocked || locked || figmaDevReadOnly || realPages(state.doc).length < 2)}
        </>}
      </>}
    </div>
    <div className="context-menu-scroll-hint" data-direction="top" data-testid="context-menu-scroll-top"
      data-visible={scrollHints.top || undefined} aria-hidden="true"
      style={{ left: position.x, top: position.y, width: scrollHintWidth }} />
    <div className="context-menu-scroll-hint" data-direction="bottom" data-testid="context-menu-scroll-bottom"
      data-visible={scrollHints.bottom || undefined} aria-hidden="true"
      style={{ left: position.x, top: position.y + Math.max(0, menuLayoutHeight - 14) * portalScale, width: scrollHintWidth }} />
    {flyout && <div ref={submenu} id={submenuId} role="menu" tabIndex={-1} aria-label={labels[flyout.name]}
      className="canvas-context-menu canvas-context-submenu" data-ui-mode={uiMode} data-windows-canvas={winCanvas || undefined}
      style={{ left: childPosition?.x ?? -1000, top: childPosition?.y ?? -1000, maxHeight: childMaxHeight }}
      onPointerEnter={() => window.clearTimeout(hoverClose.current)} onPointerLeave={() => onLayerPreview?.(null)}
      onPointerDown={event => event.stopPropagation()} onPointerMove={syncPointerFocus} onPointerUp={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }} onKeyDown={event => onMenuKeyDown(event, true)}>
      {renderBranch(flyout.name)}
    </div>}
    {aiOptions && <SelectionAiOptionsDialog editor={editor} action={aiOptions} locale={locale}
      onClose={() => { setAiOptions(null); restoreFocus.current = true; close.current() }} />}
  </>, document.body)
}

export default CanvasContextMenu
