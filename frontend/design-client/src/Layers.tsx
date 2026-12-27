import { dispatchEditorCommand } from './editor-commands'
import { startLayerDragOut } from './export-drag'
import { hasHiddenAncestor, hasLockedAncestor, isEffectivelyLocked } from './layer-lock'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { formatAriaKeyShortcuts, formatShortcutCombo, resolveShortcut, shortcutLabel, shortcutPlatform } from './shortcut-profiles'
import { platformModifierText } from './interface-messages'
import { allowSketchLayerRename, dormantVariantSet, sketchLayerRenameBlocked } from './sketch-variants'
import { sketchLayerFindOwnsChord } from './interface-layout'
import { flushSync } from 'react-dom'
import { getShortcutProfile, isShortcutProfileExplicit } from './shortcut-preference'
import { SketchIcon, sketchLayerGlyph } from './SketchIcon'
import { readSketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import type { SketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import { sketchOverlay } from './sketch-overlay'
import { isImageLayer, layerExpanded, LayerRowsCache, loweredLayerName, relatedLayerRows, visibleLayerBranch, type SketchLayerFilter } from './layer-tree'
import { maskCropBySibling } from './mask-crop'
import { CanvasContextMenu } from './CanvasContextMenu'
import { ActionContextMenu } from './ActionContextMenu'
import { createNewSketchFrameFromLayers, sketchContextLabel } from './sketch-context-menu-items'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import { menuOverlayOwnsEscape, modalOwnsKeyboard } from './modal-keyboard'
import { PageList, type PageLinkResolver } from './PageList'
import { usePageNameDialog } from './PageNameDialog'
import { AssetsPanel } from './AssetsPanel'
import { Fragment, memo, useCallback, useDeferredValue, useMemo, useState, useSyncExternalStore, useRef, useEffect, useId, useLayoutEffect, type ReactNode, type SVGProps } from 'react'
import { layerScrollWindow, sameLayerScrollWindow } from './layer-scroll-window'
import {
  ChevronsDownUp, List, ListFilter,
  ArrowRight as ArrowRightGlyph,
  SquareDashed as SquareDashedGlyph,
  Box as BoxGlyph,
  Component as VariantsGlyph,
  Plus as PlusGlyph,
  ChevronDown as ChevronDownGlyph,
  ChevronRight as ChevronRightGlyph,
  Eye as EyeGlyph,
  EyeOff as EyeOffGlyph,
  Lock as LockGlyph,
  Unlock as UnlockGlyph,
  Frame as FrameGlyph,
  Layers as LayersGlyph,
  Square as SquareGlyph,
  Circle as CircleGlyph,
  Slash as SlashGlyph,
  Triangle as TriangleGlyph,
  Star as StarGlyph,
  Scissors as ScissorsGlyph,
  Image as ImageGlyph,
  Columns2 as Columns2Glyph,
  Rows2 as Rows2Glyph,
  LayoutGrid as LayoutGridGlyph,
  Combine as CombineGlyph,
  SquaresUnite as SquaresUniteGlyph,
  SquaresSubtract as SquaresSubtractGlyph,
  SquaresIntersect as SquaresIntersectGlyph,
  SquaresExclude as SquaresExcludeGlyph,
  Type as TypeGlyph,
  PenTool as PenToolGlyph,
  Search as SearchGlyph,
  Folder as FolderGlyph,
  Diamond as DiamondGlyph,
} from 'lucide-react'
// Layer hover/property publications do not change most glyph props. Keep
// Lucide path construction out of those measured React hot updates.
const SquareDashed = memo(SquareDashedGlyph)
const Box = memo(BoxGlyph)
const VariantsIcon = memo(VariantsGlyph)
const Plus = memo(PlusGlyph)
const ArrowRight = memo(ArrowRightGlyph)
const ChevronDown = memo(ChevronDownGlyph)
const ChevronRight = memo(ChevronRightGlyph)
const Eye = memo(EyeGlyph)
const EyeOff = memo(EyeOffGlyph)
const Lock = memo(LockGlyph)
const Unlock = memo(UnlockGlyph)
const Frame = memo(FrameGlyph)
const LayersIcon = memo(LayersGlyph)
const Square = memo(SquareGlyph)
const Circle = memo(CircleGlyph)
const Slash = memo(SlashGlyph)
const Triangle = memo(TriangleGlyph)
const Star = memo(StarGlyph)
const Scissors = memo(ScissorsGlyph)
const ImageIcon = memo(ImageGlyph)
const Columns2 = memo(Columns2Glyph)
const Rows2 = memo(Rows2Glyph)
const LayoutGrid = memo(LayoutGridGlyph)
const Combine = memo(CombineGlyph)
const SquaresUnite = memo(SquaresUniteGlyph)
const SquaresSubtract = memo(SquaresSubtractGlyph)
const SquaresIntersect = memo(SquaresIntersectGlyph)
const SquaresExclude = memo(SquaresExcludeGlyph)
const Type = memo(TypeGlyph)
const PenTool = memo(PenToolGlyph)
const Search = memo(SearchGlyph)
const Folder = memo(FolderGlyph)
const Diamond = memo(DiamondGlyph)
const AutoLayoutWrapIcon = memo(function AutoLayoutWrapIcon({ size = 13, color, ...rest }: SVGProps<SVGSVGElement> & { size?: number; color?: string }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color ?? 'currentColor'} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
    <path d="M2.5 4h11M2.5 8h8a2 2 0 1 1 0 4H7.5M9.5 10l-2 2 2 2M2.5 12h2.5" />
  </svg>
})

import type { Editor } from './engine'
import { desktopBridge, type SketchLayerAction } from './desktop'
import { container, type DesignDocument, type DesignNode } from './model'
import { projectedNode } from './immutable-document'
import { effectiveNodeVariableModes } from './design-system'
import { explicitVariableModeLabel } from './LayerVariableModes'
import { kernelSvgPaths } from './kernel/picking'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { layerSelection } from './layer-selection'
import { selectionFamilyIds } from './selection-hierarchy'
import { layerDropPlan, layerDropPosition, orderedLayerRoots, orderedLayerRootsForTarget, pageMoveRoots, sketchUnionDropOperands, type LayerDropPosition } from './layer-drop'
import { usesFigmaLayerFlow } from './layer-order'
import type { WorkspaceSection } from './EditorChrome'
import { interfacePreference, type UiMode, useInterfacePreferences, useInterfaceText } from './interface-preference'
import { useFigmaDevMode } from './figma-dev-mode'
import { pageOfNode, readyForDevelopment } from './dev-status'
import { canRenamePageTo } from './fig-document'
import { hasControlCharacters } from './shared/text'
import { isInstanceSublayer, syncVariantPropertiesFromName } from './variant-names'
import { LayerFindPanel } from './LayerFindPanel'
import { isProtectedPage } from './protected-node'
import { closeLayerFind, layerFindRefocus, layerFindReturnTarget, layerFindSnapshot, requestLayerFind, subscribeLayerFind } from './layer-find-session'
import { rememberDocumentEditor } from './sketch-document-editor'
import { usePanelSnapshotSlice } from './deferred-panel-release'
import { isSketchStartFrame } from './sketch-prototype-actions'
import { LayerBooleanOperandBadge } from './BooleanOperandControls'

export type LayerDisclosures = {
  session: number
  document: string
  byLayout: Record<UiMode, ReadonlyMap<string, boolean>>
  /** Per-document disclosure maps so workspace tab switches restore the expanded tree (#3969). */
  documents?: Map<string, Record<UiMode, ReadonlyMap<string, boolean>>>
}
type DisclosureState = { session: number; document: string; byLayout: LayerDisclosures['byLayout'] }
type LayerDropTarget = LayerDropPosition | 'union'
function emptyDisclosures(): LayerDisclosures['byLayout'] {
  return { figma: new Map<string, boolean>(), sketch: new Map<string, boolean>() }
}
function pruneDisclosures(doc: DesignDocument, byLayout: LayerDisclosures['byLayout']): LayerDisclosures['byLayout'] {
  const prune = (layout: ReadonlyMap<string, boolean>) => {
    const next = new Map<string, boolean>()
    for (const [id, expanded] of layout) if (projectedNode(doc, id)) next.set(id, expanded)
    return next.size === layout.size ? layout : next
  }
  const figma = prune(byLayout.figma), sketch = prune(byLayout.sketch)
  return figma === byLayout.figma && sketch === byLayout.sketch ? byLayout : { figma, sketch }
}

export type { SketchLayerFilter } from './layer-tree'
const SKETCH_PRIMARY_LAYER_FILTERS: readonly [SketchLayerFilter, string, string][] = [
  ['text', '字符', 'Text'],
  ['shape', '形状', 'Shapes'],
  ['image', '图像', 'Images'],
  ['slice', '切片', 'Slices'],
  ['hotspot', '热点', 'Hotspots'],
  ['frame', '画框', 'Frames'],
  ['graphic', '图形', 'Graphics'],
  ['instance', '实例', 'Instances'],
]
const SKETCH_EXTRA_LAYER_FILTERS: readonly [SketchLayerFilter, string, string][] = [
  ['group', '编组', 'Groups'],
  ['symbol', '组件', 'Components'],
  ['prototyping', '原型', 'Prototyping'],
  ['exportable', '可导出', 'Exportable'],
  ['section', '分区', 'Sections'],
]
function sketchFilterIcon(filter: SketchLayerFilter): ReactNode {
  switch (filter) {
    case 'text': return <Type size={13} aria-hidden="true" />
    case 'shape': return <SketchIcon name="rectangle" size={13} />
    case 'image': return <ImageIcon size={13} aria-hidden="true" />
    case 'slice': return <Scissors size={13} aria-hidden="true" />
    case 'hotspot': return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" /></svg>
    case 'frame': return <SketchIcon name="frame" size={13} />
    case 'graphic': return <SketchIcon name="graphic" size={13} />
    case 'instance': return <Diamond size={13} aria-hidden="true" />
    case 'group': return <Folder size={13} aria-hidden="true" />
    case 'symbol': return <SketchIcon name="component" size={13} />
    case 'prototyping': return <ArrowRight size={13} aria-hidden="true" />
    case 'exportable': return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M5.2 5.2 8 2.5l2.8 2.7M3 10.5v2.5h10v-2.5" /></svg>
    case 'section': return <SquareDashed size={13} aria-hidden="true" />
  }
}
const FIGMA_LAYER_FILTERS: readonly [SketchLayerFilter, string, string][] = [
  ['frame', '画板', 'Frames'],
  ['text', '文字', 'Text'],
  ['image', '图像', 'Images'],
  ['symbol', '组件', 'Components'],
  ['shape', '形状', 'Shapes'],
]
const SKETCH_LAYER_INDENT_STEP = 8
const SKETCH_LAYER_INDENT_MAX_DEPTH = 6

function renderHighlightedLayerName(name: string, query: string, lower = name.toLocaleLowerCase()): ReactNode {
  const needle = query.trim()
  if (!needle) return name
  const idx = lower.indexOf(needle.toLocaleLowerCase())
  if (idx < 0) return name
  const end = idx + needle.length
  return <>
    {name.slice(0, idx)}
    <mark className="layer-search-highlight">{name.slice(idx, end)}</mark>
    {name.slice(end)}
  </>
}

const LAYER_GLYPHS = {
  variants: VariantsIcon, diamond: Diamond, combine: Combine, box: Box, folder: Folder, layers: LayersIcon,
  square: Square, dashed: SquareDashed, wrap: AutoLayoutWrapIcon, columns: Columns2, rows: Rows2, grid: LayoutGrid,
  frame: Frame, type: Type, scissors: Scissors, image: ImageIcon, circle: Circle, slash: Slash, triangle: Triangle,
  star: Star, arrow: ArrowRight, pen: PenTool,
  union: SquaresUnite, subtract: SquaresSubtract, intersect: SquaresIntersect, exclude: SquaresExclude,
} as const
type LayerGlyphKey = keyof typeof LAYER_GLYPHS
function layerGlyphForNode(n: DesignNode, uiMode: UiMode, sketchSet: boolean) {
  if (sketchSet) return { glyph: 'variants' as const, Icon: VariantsIcon, kind: 'variant-set' }
  if (n.component || n.componentSet) {
    return uiMode === 'figma'
      ? { glyph: 'variants' as const, Icon: VariantsIcon, kind: n.componentSet ? 'component-set' : 'component' }
      : { glyph: 'diamond' as const, Icon: Diamond, kind: n.componentSet ? 'component-set' : 'component' }
  }
  if (n.instance) return { glyph: 'diamond' as const, Icon: Diamond, kind: 'instance' }
  if (n.booleanOperation) {
    const operation = n.booleanOperation === 'subtract' ? 'subtract'
      : n.booleanOperation === 'intersect' ? 'intersect'
      : n.booleanOperation === 'exclude' ? 'exclude' : 'union'
    const glyph = { union: 'union', subtract: 'subtract', intersect: 'intersect', exclude: 'exclude' } as const
    const Icon = { union: SquaresUnite, subtract: SquaresSubtract, intersect: SquaresIntersect, exclude: SquaresExclude }[operation]
    return { glyph: glyph[operation], Icon, kind: 'boolean' }
  }
  if (container(n)) {
    if (n.kind === 'group') return uiMode === 'sketch'
      ? { glyph: 'folder' as const, Icon: Folder, kind: 'group' }
      : { glyph: 'layers' as const, Icon: LayersIcon, kind: 'group' }
    if (n.graphic) return uiMode === 'sketch'
      ? { glyph: 'box' as const, Icon: Box, kind: 'graphic' }
      : { glyph: 'square' as const, Icon: Square, kind: 'graphic' }
    if (n.kind === 'section') return { glyph: 'dashed' as const, Icon: SquareDashed, kind: 'section' }
    if ((n.layout?.mode === 'horizontal' || n.layout?.mode === 'vertical') && n.layout.wrap) return { glyph: 'wrap' as const, Icon: AutoLayoutWrapIcon, kind: 'auto-layout-wrap' }
    if (n.layout?.mode === 'horizontal') return { glyph: 'columns' as const, Icon: Columns2, kind: 'auto-layout-horizontal' }
    if (n.layout?.mode === 'vertical') return { glyph: 'rows' as const, Icon: Rows2, kind: 'auto-layout-vertical' }
    if (n.layout?.mode === 'grid') return { glyph: 'grid' as const, Icon: LayoutGrid, kind: 'auto-layout-grid' }
    return { glyph: 'frame' as const, Icon: Frame, kind: 'frame' }
  }
  if (n.kind === 'text') return { glyph: 'type' as const, Icon: Type, kind: 'text' }
  if (n.kind === 'slice') return { glyph: 'scissors' as const, Icon: Scissors, kind: 'slice' }
  if (isImageLayer(n)) return { glyph: 'image' as const, Icon: ImageIcon, kind: 'image' }
  if (n.kind === 'ellipse') return { glyph: 'circle' as const, Icon: Circle, kind: 'ellipse' }
  if (n.kind === 'line') return { glyph: 'slash' as const, Icon: Slash, kind: 'line' }
  if (n.kind === 'polygon') return { glyph: 'triangle' as const, Icon: Triangle, kind: 'polygon' }
  if (n.kind === 'star') return { glyph: 'star' as const, Icon: Star, kind: 'star' }
  if (n.connector) return { glyph: 'arrow' as const, Icon: ArrowRight, kind: 'connector' }
  if (n.kind === 'vector') return { glyph: 'pen' as const, Icon: PenTool, kind: 'vector' }
  return { glyph: 'square' as const, Icon: Square, kind: 'rectangle' }
}

function booleanOperationTitle(operation: DesignNode['booleanOperation'], locale: 'zh-CN' | 'en') {
  if (!operation) return undefined
  const labels = {
    union: ['布尔并集', 'Union'], subtract: ['布尔减去', 'Subtract'], intersect: ['布尔交集', 'Intersect'],
    exclude: ['布尔排除', 'Exclude'], compoundNonzero: ['复合路径（非零）', 'Compound path (Nonzero)'],
    compoundEvenodd: ['复合路径（奇偶）', 'Compound path (Evenodd）'],
  } as const
  const [zh, en] = labels[operation]
  return [zh, en][{ 'zh-CN': 0, en: 1 }[locale]]
}

const SMART_LAYOUT_GLYPHS: Record<Exclude<SketchSmartLayoutDirection, 'none'>, 'smart-ltr' | 'smart-h-center' | 'smart-rtl' | 'smart-ttb' | 'smart-v-center' | 'smart-btt'> = {
  ltr: 'smart-ltr', 'h-center': 'smart-h-center', rtl: 'smart-rtl',
  ttb: 'smart-ttb', 'v-center': 'smart-v-center', btt: 'smart-btt',
}
function sketchSmartLayoutGlyph(
  doc: import('./model').DesignDocument,
  node: import('./model').DesignNode,
): 'smart-ltr' | 'smart-h-center' | 'smart-rtl' | 'smart-ttb' | 'smart-v-center' | 'smart-btt' | undefined {
  let direction = readSketchSmartLayoutDirection(doc, node)
  if (direction === 'none' && node.instance) {
    const source = projectedNode(doc, node.instance.componentId)
    if (source) direction = readSketchSmartLayoutDirection(doc, source)
  }
  return direction === 'none' ? undefined : SMART_LAYOUT_GLYPHS[direction]
}

const DrawLayerThumbnail = memo(function DrawLayerThumbnail({ layer, glyph, iconKind, iconSize = 13, iconColor, iconFill, sketchGlyph, sketchAspect, title }: {
  layer: DesignNode; glyph: LayerGlyphKey; iconKind: string; iconSize?: number; iconColor?: string; iconFill?: 'currentColor' | 'none'
  sketchGlyph?: Parameters<typeof SketchIcon>[0]['name']; sketchAspect?: number; title?: string
}) {
  const Icon = LAYER_GLYPHS[glyph]
  const fallback = sketchGlyph
    ? <SketchIcon name={sketchGlyph} size={14} layer aspect={sketchAspect} color={iconColor} />
    : <Icon data-layer-icon-kind={iconKind} size={iconSize} color={iconColor} fill={iconFill} />
  const fill = layer.fills.find(paint => paint.visible)
  const stroke = layer.strokes.find(stroke => stroke.visible)
  if ((!fill && !stroke) || container(layer) || layer.kind === 'text' || layer.children.length || layer.vectorBrush ||
      layer.network && layer.network.vertices.length > 128 || (layer.vectorGeometry?.fill.length ?? 0) > 128 ||
      fill && fill.kind !== 'solid' || stroke && stroke.paint.kind !== 'solid' || layer.fills.some(paint => paint.visible !== false && paint.image))
    return <span className="draw-layer-thumbnail" data-layer-type-icon="" data-layer-icon-kind={iconKind} data-sketch-glyph={sketchGlyph} data-layer-boolean={layer.booleanOperation} title={title} aria-hidden="true">{fallback}</span>
  const paths = kernelSvgPaths(layer)
  return <span className="draw-layer-thumbnail" data-layer-type-icon="" data-layer-icon-kind={iconKind} data-sketch-glyph={sketchGlyph} data-layer-boolean={layer.booleanOperation} title={title} aria-hidden="true">
    {paths ? <svg viewBox={`0 0 ${Math.max(1, layer.width)} ${Math.max(1, layer.height)}`}>
      <path d={paths.fill} fill={fill?.color ?? 'none'} fillOpacity={fill?.opacity}
        fillRule={layer.vectorGeometry?.fillRule ?? layer.network?.fillRule} />
      {stroke && <path d={paths.stroke} fill="none" stroke={stroke.paint.color} strokeWidth={stroke.width} />}
    </svg> : fallback}
  </span>
})
function createOptionActiveStore() {
  let active = false
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => active,
    set: (next: boolean) => {
      if (next === active) return
      active = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
type OptionActiveStore = ReturnType<typeof createOptionActiveStore>
function LayerHoverAttribute({ editor, id, checkHighlight }: { editor: Editor; id: string; checkHighlight?: ReadonlySet<string> }) {
  const marker = useRef<HTMLSpanElement>(null)
  const hovered = usePanelSnapshotSlice(editor, panel => panel.hover === id, Object.is, [id]) || !!checkHighlight?.has(id)
  useLayoutEffect(() => {
    const row = marker.current?.closest<HTMLElement>('[data-layer-id]')
    if (row) row.dataset.hovered = hovered ? 'true' : 'false'
  }, [hovered])
  return <span ref={marker} hidden />
}
function LayerLocateButton({ editor, id, optionStore, locale, onLocate }: {
  editor: Editor; id: string; optionStore: OptionActiveStore; locale: 'zh-CN' | 'en'
  onLocate: (event: React.MouseEvent<HTMLButtonElement>, id: string) => void
}) {
  const optionActive = useSyncExternalStore(optionStore.subscribe, optionStore.getSnapshot)
  const hovered = usePanelSnapshotSlice(editor, panel => panel.hover === id && panel.hoverSource === 'layers', Object.is, [id])
  if (!optionActive || !hovered) return null
  const label = ({ en: 'Locate on Canvas', 'zh-CN': '在画布中定位' } as const)[locale]
  return <button
    type="button"
    data-layer-locate=""
    className="always"
    title={label}
    aria-label={label}
    onDoubleClick={(event) => event.stopPropagation()}
    onClick={(event) => onLocate(event, id)}
    onKeyDown={(event) => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation() }}
  >
    <ArrowRight size={12} />
  </button>
}
function subscribeWindowFocus(update: () => void) {
  window.addEventListener('focus', update)
  window.addEventListener('blur', update)
  return () => {
    window.removeEventListener('focus', update)
    window.removeEventListener('blur', update)
  }
}

export function Layers({ editor, section, onSection, showPages=true, showDocumentTitle=true, documentTitle, documents, openSketchSidebar, sketchLayersAction, rememberDisclosures, drawThumbnails = false, railNavigation = false, expandPages = railNavigation, onOpenLibraries, checkHighlight, pageLink, onCopyPageLink }: {
  editor: Editor; section?: WorkspaceSection; onSection?: (section: WorkspaceSection) => void | boolean
  showPages?: boolean; showDocumentTitle?: boolean; documentTitle?: ReactNode; documents?: ReactNode; openSketchSidebar?: () => void; sketchLayersAction?: { current: ((action: SketchLayerAction) => void) | undefined }; rememberDisclosures?: {current: LayerDisclosures | undefined}; drawThumbnails?: boolean
  railNavigation?: boolean; expandPages?: boolean; onOpenLibraries?: () => void
  checkHighlight?: ReadonlySet<string>
  pageLink?: PageLinkResolver
  onCopyPageLink?: (id: string) => void | Promise<void>
}) {
  const text = useInterfaceText()
  const { uiMode, locale } = useInterfacePreferences()
  const windowFocused = useSyncExternalStore(subscribeWindowFocus, () => (typeof document === 'undefined' || (document.hasFocus?.() ?? true)), () => true)
  const optionStore = useMemo(createOptionActiveStore, [])
  const optionActive = useSyncExternalStore(optionStore.subscribe, optionStore.getSnapshot)
  const optionActiveRef = useRef(false)
  // Only an Option gesture opts a layer row into native PDF drag-out.
  // Keep the browser's drag recognizer out of ordinary pointer reordering.
  const nativeDragRow = useRef<HTMLElement | null>(null)
  const releaseNativeDrag = useCallback(() => {
    nativeDragRow.current?.removeAttribute('draggable')
    nativeDragRow.current = null
  }, [])
  useEffect(() => {
    const update = (event: KeyboardEvent) => {
      const active = event.altKey && !event.getModifierState('AltGraph')
      optionActiveRef.current = active
      optionStore.set(active)
    }
    const clear = () => { optionActiveRef.current = false; optionStore.set(false) }
    window.addEventListener('keydown', update, true)
    window.addEventListener('keyup', update, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', update, true)
      window.removeEventListener('keyup', update, true)
      window.removeEventListener('blur', clear)
    }
  }, [optionStore])
  const devMode = useFigmaDevMode() && uiMode === 'figma'
  const s = usePanelSnapshotSlice(editor, panel => ({
    doc: panel.doc, page: panel.page, selection: panel.selection, busy: panel.busy, renamingLayer: panel.renamingLayer,
  }))
  rememberDocumentEditor(editor)
  // Both editors display a stack in visual flow order. Storage can be
  // reversed to represent first-on-top painting.
  const visualFlow = true
  const renderSession = editor.sessionGeneration
  const [localTab, setLocalTab] = useState<WorkspaceSection>('layers')
  const rawTab = section || localTab, tabId = useId()
  const tab: WorkspaceSection = uiMode === 'sketch' ? 'layers' : rawTab
  const setTab = (next: WorkspaceSection) => {
    if (next === rawTab) return true
    if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return false
    if (onSection?.(next) === false) return false
    setLocalTab(next)
    return true
  }
  const readDisclosure = (restoreDocument = true): DisclosureState => {
    const saved = rememberDisclosures?.current
    let byLayout: LayerDisclosures['byLayout'] | undefined
    if (saved && saved.document === s.doc.id && saved.session === renderSession) byLayout = saved.byLayout
    else if (restoreDocument && saved?.document !== s.doc.id) byLayout = saved?.documents?.get(s.doc.id)
    const base = byLayout ? pruneDisclosures(s.doc, byLayout) : emptyDisclosures()
    const figmaEditor = editor.layerDisclosureOverrides('figma')
    const sketchEditor = editor.layerDisclosureOverrides('sketch')
    const merged: LayerDisclosures['byLayout'] = {
      figma: figmaEditor.size ? new Map([...base.figma, ...figmaEditor]) : base.figma,
      sketch: sketchEditor.size ? new Map([...base.sketch, ...sketchEditor]) : base.sketch,
    }
    return {
      session: renderSession,
      document: s.doc.id,
      byLayout: merged,
    }
  }
  const [disclosureState, setDisclosureState] = useState<DisclosureState>(() => readDisclosure())
  const disclosure = disclosureState.byLayout
  const updateDisclosure = (update: (old: LayerDisclosures['byLayout']) => LayerDisclosures['byLayout']) => {
    setDisclosureState(current => {
      const owner = current.document === s.doc.id && current.session === renderSession
        ? current
        : readDisclosure(current.document !== s.doc.id)
      const next = update(owner.byLayout)
      return next === owner.byLayout ? owner : { ...owner, byLayout: next }
    })
  }
  useEffect(() => editor.subscribeLayerDisclosures(() => {
    const figmaOverrides = editor.layerDisclosureOverrides('figma')
    const sketchOverrides = editor.layerDisclosureOverrides('sketch')
    setDisclosureState(current => {
      const owner = current.document === s.doc.id && current.session === renderSession
        ? current
        : readDisclosure(current.document !== s.doc.id)
      const sameMap = (a: ReadonlyMap<string, boolean>, b: ReadonlyMap<string, boolean>) => {
        if (a.size !== b.size) return false
        for (const [k, v] of a) if (b.get(k) !== v) return false
        return true
      }
      if (sameMap(owner.byLayout.figma, figmaOverrides) && sameMap(owner.byLayout.sketch, sketchOverrides)) return owner
      return { ...owner, byLayout: { figma: figmaOverrides, sketch: sketchOverrides } }
    })
  }), [editor, renderSession, s.doc.id])
  const [search, setSearch] = useState(''),
    [sketchFilters, setSketchFilters] = useState<ReadonlySet<SketchLayerFilter>>(() => new Set()),
    [figmaFilters, setFigmaFilters] = useState<ReadonlySet<SketchLayerFilter>>(() => new Set()),
    [scroll, setScroll] = useState(0),
    [height, setHeight] = useState(500)
  const typeFilters = uiMode === 'sketch' ? sketchFilters : figmaFilters
  const setTypeFilters = uiMode === 'sketch' ? setSketchFilters : setFigmaFilters
  const scrollFrame = useRef<number | null>(null)
  const pendingScroll = useRef<number | null>(null)
  const scrollValue = useRef(0)
  const scrollMetrics = useRef({ height: 500, rowHeight: 25, rowCount: 0 })
  // The controlled input echoes every keystroke immediately; flattening, filtering
  // and highlight matching consume the deferred value in an interruptible render.
  const deferredSearch = useDeferredValue(search)
  // The Sketch footer owns these filters. Keep them for a return to
  // Sketch without hiding Figma rows that have no matching clear control.
  const layerQuery = uiMode === 'sketch' ? deferredSearch : ''
  const [relatedOnly, setRelatedOnly] = useState(uiMode === 'sketch')
  useEffect(() => { setRelatedOnly(uiMode === 'sketch') }, [uiMode])
  const findGeneration = useSyncExternalStore(subscribeLayerFind, layerFindSnapshot)
  const findRefocus = useSyncExternalStore(subscribeLayerFind, layerFindRefocus)
  const findOpen = findGeneration > 0
  const [findHasResults, setFindHasResults] = useState(false)
  const [findOptionsOpen, setFindOptionsOpen] = useState(false)
  useEffect(() => {
    if (!findOpen) {
      setFindHasResults(false)
      setFindOptionsOpen(false)
    }
  }, [findOpen])
  const showLayerTree = !findOpen || (uiMode === 'figma' && !findHasResults)
  useEffect(() => {
    if (findOpen && tab !== 'layers') setTab('layers')
  }, [findOpen, findRefocus, tab, setTab])
  const findWasOpen = useRef(false)
  const findDocument = useRef({ editor, session: renderSession, id: s.doc.id, uiMode })
  const searchField = useRef<HTMLInputElement>(null), searchToggle = useRef<HTMLButtonElement>(null)
  const filterDetailsRef = useRef<HTMLDetailsElement>(null)
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false)
  useEffect(() => {
    if (uiMode !== 'sketch') setFilterPopoverOpen(false)
  }, [uiMode, editor.sessionGeneration])
  useEffect(() => {
    if (!findOpen) return
    const details = filterDetailsRef.current
    if (details?.open) details.open = false
    setFilterPopoverOpen(false)
  }, [findOpen])
  useEffect(() => {
    if (!filterPopoverOpen) return
    const close = (focusSummary: boolean) => {
      const details = filterDetailsRef.current
      if (!details?.open) { setFilterPopoverOpen(false); return }
      details.open = false
      setFilterPopoverOpen(false)
      if (focusSummary) details.querySelector('summary')?.focus()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      const details = filterDetailsRef.current
      if (!details?.open) return
      // The workspace actions menu remains mounted inside closed details.
      // Only an open overlay can take Escape away from this filter.
      const overlays = document.querySelectorAll('[aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
      if ([...overlays].some(el => !el.closest('details:not([open]), [hidden], [inert], [aria-hidden="true"]'))) return
      // Let Escape inside the layer search field clear its query/type filters;
      // the field handler also closes this popover when it is open.
      if (event.target === searchField.current) return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    const onPointerDown = (event: PointerEvent) => {
      const details = filterDetailsRef.current
      if (!details?.open) return
      if (event.target instanceof Node && details.contains(event.target)) return
      close(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [filterPopoverOpen])
  const [revealSerial, setRevealSerial] = useState(0)
  const expansion = useMemo(() => ({ rootFramesOpen: uiMode === 'sketch', overrides: disclosure[uiMode] }), [disclosure, uiMode])
  const rowHeight = uiMode === 'sketch' ? 25 : 32
  const maskCrops = useMemo(() => maskCropBySibling(s.doc, s.page), [s.doc, s.page])
  const setLayerExpanded = (id: string, expanded: boolean, includeDescendants = false) => {
    const ids = includeDescendants ? visibleLayerBranch(s.doc, id) : [id]
    updateDisclosure(old => {
      const overrides = new Map(old[uiMode])
      for (const target of ids) overrides.set(target, expanded)
      return { ...old, [uiMode]: overrides }
    })
  }
  const list = useRef<HTMLDivElement>(null), innerList = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null)
  const rowsRef = useRef<{ id: string; depth: number; context: boolean }[]>([])
  const renaming = s.renamingLayer, setRenaming = (id: string | null) => editor.set({ renamingLayer: id })
  const restoreFocusAfterRename = (targetId: string) => {
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) return
      const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
      if (canvas) { canvas.focus({ preventScroll: true }); return }
      list.current?.querySelector<HTMLElement>(`[data-testid="layer-${targetId}"]`)?.focus({ preventScroll: true })
    })
  }
  const [context, setContext] = useState<{ x: number; y: number; id: string } | null>(null)
  const [emptyContext, setEmptyContext] = useState<{ x: number; y: number } | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ id: string | null; position: LayerDropTarget } | null>(null)
  const [dragRow, setDragRow] = useState<string | null>(null)
  const [dragFocusSelection, setDragFocusSelection] = useState<readonly string[] | null>(null)
  const sweep = useRef<{ pointer: number; kind: 'locked' | 'visible'; value: boolean; ids: string[]; session: number; page: string; document: string; revision: number } | null>(null)
  const [sweepView, setSweepView] = useState<typeof sweep.current>(null)
  const [layerDropPage, setLayerDropPage] = useState<string>()
  const reveal = useRef<string | null>(null)
  const selectionAnchor = useRef<string | null>(null)
  // Canvas clicks do not pass through choose(). Adopt their landing layer as
  // the range anchor so a later layer-list Shift-click starts from it.
  useEffect(() => {
    setContext(null)
    setEmptyContext(null)
  }, [s.page, editor.sessionGeneration])
  useEffect(() => {
    if (!s.selection.length) { selectionAnchor.current = null; return }
    if (!selectionAnchor.current || !s.selection.includes(selectionAnchor.current))
      selectionAnchor.current = s.selection.at(-1) ?? null
  }, [s.selection, s.doc.id, s.page])
  const dragged = useRef<{ session: number; page: string; document: string; ids: string[]; pageSelection?: string[]; focusSelection?: string[]; revision?: number } | null>(null)
  useEffect(() => {
    const clear = () => { if (editor.state.hoverSource === 'layers') editor.hoverLayer(null, 'layers') }
    window.addEventListener('blur', clear)
    return () => { window.removeEventListener('blur', clear); clear() }
  }, [editor])
  const pointerDrag = useRef<{ pointer: number; target: HTMLElement; x: number; y: number; id: string; moved: boolean;
    range?: { initial: string[]; rows: string[] };
    plan?: {parent:string;before?:string}; unionTarget?: string; targetPage?: string } | null>(null)
  const suppressClick = useRef(false), clickReset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const trailingClickCleanup = useRef<(() => void) | null>(null)
  const clearTrailingClickSuppression = () => {
    trailingClickCleanup.current?.()
    trailingClickCleanup.current = null
    if (clickReset.current) { clearTimeout(clickReset.current); clickReset.current = undefined }
    suppressClick.current = false
  }
  const armTrailingClickSuppression = (awaitPointerUp = false) => {
    clearTrailingClickSuppression()
    suppressClick.current = true
    const swallow = (clickEvent: MouseEvent) => {
      if (clickEvent.detail === 0) { clearTrailingClickSuppression(); return }
      clickEvent.preventDefault()
      clickEvent.stopImmediatePropagation()
      clearTrailingClickSuppression()
    }
    const scheduleClear = () => {
      if (clickReset.current) clearTimeout(clickReset.current)
      clickReset.current = setTimeout(clearTrailingClickSuppression, 120)
    }
    // A new press starts its own interaction, including on another control.
    window.addEventListener('pointerdown', clearTrailingClickSuppression, true)
    window.addEventListener('click', swallow, true)
    if (awaitPointerUp) {
      window.addEventListener('pointerup', scheduleClear, true)
      window.addEventListener('pointercancel', scheduleClear, true)
    }
    trailingClickCleanup.current = () => {
      window.removeEventListener('pointerdown', clearTrailingClickSuppression, true)
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('pointerup', scheduleClear, true)
      window.removeEventListener('pointercancel', scheduleClear, true)
    }
    if (!awaitPointerUp) scheduleClear()
  }
  const lastPointerPos = useRef<{ clientX: number; clientY: number } | null>(null)
  const autoScrollTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const lastHandledMoveEvent = useRef<Event | null>(null)
  const stopAutoScroll = () => {
    if (autoScrollTimer.current !== undefined) {
      clearInterval(autoScrollTimer.current)
      autoScrollTimer.current = undefined
    }
  }
  const cancelSweep = () => {
    const active = sweep.current
    sweep.current = null
    setSweepView(null)
    stopAutoScroll()
    if (active) {
      try {
        if (list.current?.hasPointerCapture?.(active.pointer)) list.current.releasePointerCapture?.(active.pointer)
      } catch {}
    }
  }
  const cancelPointerDrag = (keepRange = false) => {
    stopAutoScroll()
    const active = pointerDrag.current, payload = dragged.current
    pointerDrag.current = null; dragged.current = null; setDrop(null); setDragRow(null); setDragFocusSelection(null)
    setLayerDropPage(undefined)
    try {
      if (active?.target.hasPointerCapture?.(active.pointer)) active.target.releasePointerCapture?.(active.pointer)
    } catch {}
    if (!keepRange && active?.moved) armTrailingClickSuppression(true)
    if (!keepRange && active?.moved && active.range && payload &&
        payload.session === editor.sessionGeneration && payload.page === editor.state.page &&
        payload.document === editor.state.doc.id && payload.revision === editor.state.version)
      editor.select(active.range.initial)
  }
  const cancelPointerDragRef = useRef(cancelPointerDrag)
  cancelPointerDragRef.current = cancelPointerDrag
  const cancelSweepRef = useRef(cancelSweep)
  cancelSweepRef.current = cancelSweep
  const handleLostLayerCapture = (event: React.PointerEvent) => {
    if (sweep.current && sweep.current.pointer === event.pointerId) cancelSweep()
    const active = pointerDrag.current
    if (active?.target === event.target && active.pointer === event.pointerId &&
        !active.target.hasPointerCapture?.(active.pointer)) cancelPointerDrag()
  }
  useEffect(() => () => { stopAutoScroll(); clearTrailingClickSuppression() }, [])
  // Window pointer/blur/escape listeners are owned alongside sweep & drag handlers below.
  const rowIndexRef = useRef<Map<string, number>>(new Map())
  const rowHasVisibleChildren = (index: number | undefined, currentRows: readonly { id: string; depth: number }[]) => {
    if (index === undefined || index < 0 || index >= currentRows.length) return false
    const next = currentRows[index + 1]
    return !!next && next.depth > currentRows[index].depth
  }
  const rowExpandedNow = (target: string) => {
    if (activeTypeFilters) return false
    const node = projectedNode(editor.state.doc, target)
    if (!node) return false
    const index = rowIndexRef.current.get(target)
    const row = index === undefined ? undefined : rowsRef.current[index]
    if (layerQuery.trim()) return rowHasVisibleChildren(index, rowsRef.current)
    return layerExpanded(node, row?.depth ?? 0, expansion)
  }
  const rowDropPosition = (target: string, node: DesignNode, fraction: number, expanded: boolean, draggedIds: readonly string[]): LayerDropTarget => {
    const insideContainer = !activeTypeFilters && container(node)
    const position = layerDropPosition(insideContainer, fraction, expanded)
    const parents = editor.parentMap()
    const unionCrossParentBlocked = activeTypeFilters && draggedIds.some(id => parents.get(id) !== parents.get(target))
    if (uiMode === 'sketch' && !insideContainer && !unionCrossParentBlocked && fraction >= 0.3 && fraction <= 0.7 &&
        sketchUnionDropOperands(editor.state.doc, editor.state.page, draggedIds, target, parents)) return 'union'
    return position
  }
  const resolvePointerRowDrop = (host: HTMLDivElement, bounds: DOMRect, clientX: number, clientY: number, draggedIds: readonly string[]) => {
    const underPointer = document.elementFromPoint?.(clientX, clientY)
    const hitRow = underPointer?.closest<HTMLElement>('[data-layer-id]')
    if (hitRow && host.contains(hitRow)) {
      const target = hitRow.dataset.layerId!
      const rect = hitRow.getBoundingClientRect()
      const node = projectedNode(editor.state.doc, target)
      if (node && rect.height > 0) {
        const fraction = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
        return { target, position: rowDropPosition(target, node, fraction, rowExpandedNow(target), draggedIds) }
      }
    }
    const currentRows = rowsRef.current
    if (currentRows.length > 0 && rowHeight > 0) {
      const contentTop = innerList.current ? innerList.current.getBoundingClientRect().top : bounds.top - host.scrollTop
      const relY = clientY - contentTop
      if (relY < 0) return { target: currentRows[0].id, position: 'above' as LayerDropTarget }
      const idx = Math.floor(relY / rowHeight)
      if (idx >= 0 && idx < currentRows.length) {
        const target = currentRows[idx].id
        const node = projectedNode(editor.state.doc, target)
        const fraction = Math.max(0, Math.min(1, (relY - idx * rowHeight) / rowHeight))
        return { target, position: node ? rowDropPosition(target, node, fraction, rowExpandedNow(target), draggedIds) : ('below' as LayerDropTarget) }
      }
    }
    return { target: null as string | null, position: 'below' as LayerDropTarget }
  }
  const applySketchUnionDrop = (draggedIds: readonly string[], target: string) => {
    if (uiMode !== 'sketch' || devMode) return false
    const operands = sketchUnionDropOperands(editor.state.doc, editor.state.page, draggedIds, target, editor.parentMap())
    if (!operands) return false
    const previous = [...editor.state.selection]
    editor.select(operands)
    const result = editor.group(false, 'union')
    if (result?.status !== 'committed' && result?.status !== 'unchanged') editor.select(previous)
    return result?.status === 'committed'
  }
  const syncDragDropAtPoint = (host: HTMLDivElement, bounds: DOMRect, clientX: number, clientY: number) => {
    const active = pointerDrag.current, payload = dragged.current
    if (!active || !payload || active.range) return
    const { target, position } = resolvePointerRowDrop(host, bounds, clientX, clientY, payload.ids)
    if (position === 'union') {
      active.plan = undefined
      active.unionTarget = target ?? undefined
      setDrop(target ? { id: target, position } : null)
      return
    }
    active.unionTarget = undefined
    active.plan = dropPlan(target, position)
    setDrop(active.plan ? { id: target, position } : null)
  }
  const dragEdgeZone = 24
  const clampLayerDragPoint = (bounds: DOMRect, clientX: number, clientY: number) => {
    // Keep reorder drags alive just past the vertical list edges, clamping to
    // the edge so edge auto-scroll stays at maximum speed and the first/last
    // drop target remains valid (#6249). A bounded horizontal tolerance still
    // cancels deliberate drags away from the list.
    if (clientX < bounds.left - dragEdgeZone || clientX > bounds.right + dragEdgeZone) return undefined
    return {
      clientX: Math.max(bounds.left, Math.min(bounds.right, clientX)),
      clientY: Math.max(bounds.top, Math.min(bounds.bottom, clientY)),
    }
  }
  const computeAutoScrollDelta = (host: HTMLDivElement, bounds: DOMRect, clientX: number, clientY: number) => {
    if (host.scrollHeight <= host.clientHeight) return 0
    if (clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom) return 0
    if (clientY < bounds.top + dragEdgeZone && host.scrollTop > 0) {
      const ratio = Math.min(1, Math.max(0.25, (bounds.top + dragEdgeZone - clientY) / dragEdgeZone))
      return -Math.max(4, Math.round(18 * ratio))
    }
    if (clientY > bounds.bottom - dragEdgeZone && host.scrollTop + host.clientHeight < host.scrollHeight) {
      const ratio = Math.min(1, Math.max(0.25, (clientY - (bounds.bottom - dragEdgeZone)) / dragEdgeZone))
      return Math.max(4, Math.round(18 * ratio))
    }
    return 0
  }
  const ensureDragAutoScroll = () => {
    if (autoScrollTimer.current !== undefined) return
    autoScrollTimer.current = setInterval(() => {
      const active = pointerDrag.current, payload = dragged.current, pos = lastPointerPos.current, host = list.current
      if (!active || !payload || !active.moved || active.range || !pos || !host) {
        stopAutoScroll()
        return
      }
      if (payload.session !== editor.sessionGeneration || payload.page !== editor.state.page || payload.document !== editor.state.doc.id) {
        cancelPointerDragRef.current()
        return
      }
      const bounds = host.getBoundingClientRect()
      const point = clampLayerDragPoint(bounds, pos.clientX, pos.clientY)
      const delta = point ? computeAutoScrollDelta(host, bounds, point.clientX, point.clientY) : 0
      if (!delta) {
        stopAutoScroll()
        return
      }
      const maxScroll = Math.max(0, host.scrollHeight - host.clientHeight)
      const nextTop = Math.max(0, Math.min(maxScroll, host.scrollTop + delta))
      if (nextTop === host.scrollTop) {
        stopAutoScroll()
        return
      }
      host.scrollTop = nextTop
      setScroll(nextTop)
      if (point) syncDragDropAtPoint(host, host.getBoundingClientRect(), point.clientX, point.clientY)
    }, 16)
  }
  const updateLayerPointerAt = (
    pointerId: number,
    clientX: number,
    clientY: number,
    allowScroll: boolean,
    preventDefault?: () => void,
    rawEvent?: Event,
  ) => {
    if (rawEvent && lastHandledMoveEvent.current === rawEvent) return
    const active = pointerDrag.current, payload = dragged.current
    if (!active || !payload || pointerId !== active.pointer) return
    if (rawEvent) lastHandledMoveEvent.current = rawEvent
    lastPointerPos.current = { clientX, clientY }
    if (payload.session !== editor.sessionGeneration || payload.page !== editor.state.page || payload.document !== editor.state.doc.id) { cancelPointerDrag(); return }
    if (!active.moved && Math.hypot(clientX - active.x, clientY - active.y) < 4) return
    // Capture a drag on the persistent list so virtualization cannot end it.
    // Plain clicks must keep their original row as the event target.
    if (!active.moved && allowScroll) {
      const captureHost = list.current ?? active.target
      active.target = captureHost
      try { captureHost.setPointerCapture?.(pointerId) } catch {}
    }
    preventDefault?.()
    const underPointer = document.elementFromPoint?.(clientX, clientY)
    if (active.range) {
      if (uiMode !== 'sketch' || editor.state.version !== payload.revision) { cancelPointerDrag(); return }
      active.moved = true
      const target = underPointer?.closest<HTMLElement>('[data-layer-id]')
      const host = list.current
      let id = target && host?.contains(target) ? target.dataset.layerId : undefined
      // Pointer capture can leave the pointer over the virtual list spacer
      // while a row remounts. Resolve only an in-bounds row in this same list.
      if (!id && host && (!underPointer || host.contains(underPointer))) {
        const bounds = host.getBoundingClientRect()
        if (clientX >= bounds.left && clientX < bounds.right &&
            clientY >= bounds.top && clientY < bounds.bottom) {
          const contentTop = innerList.current ? innerList.current.getBoundingClientRect().top : bounds.top - host.scrollTop
          const index = Math.floor((clientY - contentTop) / rowHeight)
          id = rowsRef.current[index]?.id
        }
      }
      if (id && active.range.rows.includes(id)) {
        const selection = layerSelection(active.range.rows, [], id, active.id, { range: true, toggle: false, parents: editor.parentMap(editor.state.doc) })
        const current = editor.state.selection
        if (selection.length !== current.length || selection.some((node,index)=>node !== current[index]))
          editor.select(selection)
      }
      return
    }
    const wasMoved = active.moved
    if (!wasMoved) {
      setDragFocusSelection(payload.focusSelection ?? [...editor.state.selection])
      editor.select(payload.pageSelection ?? payload.ids)
    }
    active.moved = true
    // Sketch external drag-out: dragging an exportable layer (or holding ⌥ for PDF)
    // outside the window hands off to Electron's native `startDrag` instead of
    // keeping an internal layer reorder active (#3145).
    if (
      uiMode === 'sketch' &&
      !active.range &&
      desktopBridge()?.startExportDrag &&
      (clientX <= 0 || clientY <= 0 || clientX >= window.innerWidth || clientY >= window.innerHeight)
    ) {
      const pdfDrag = Boolean(optionActiveRef.current || (rawEvent && 'altKey' in rawEvent && (rawEvent as PointerEvent).altKey))
      const exportIds = payload.ids
      const hasExportable = exportIds.some(nodeId => !!projectedNode(editor.state.doc, nodeId)?.exportSettings?.length)
      if (pdfDrag || hasExportable) {
        cancelPointerDrag()
        void startLayerDragOut(editor, exportIds, { pdf: pdfDrag, figmaMode: false }).catch(error => {
          editor.notify(error instanceof Error ? error.message : String(error))
        })
        return
      }
    }
    setDragRow(active.id)
    const pageRow = underPointer?.closest<HTMLElement>('[data-layer-drop-page]')
    active.targetPage = undefined
    if (pageRow && panel.current?.contains(pageRow)) {
      stopAutoScroll()
      const target = pageRow.dataset.layerDropPage
      active.plan = undefined
      active.unionTarget = undefined
      if (target && target !== payload.page && payload.pageSelection && payload.revision === editor.state.version &&
          !editor.interactionActive && !editor.state.busy &&
          pageMoveRoots(editor.state.doc, payload.page, payload.pageSelection, editor.parentMap()))
        active.targetPage = target
      setDrop(null); setLayerDropPage(active.targetPage)
      return
    }
    setLayerDropPage(undefined)
    const host = list.current
    if (!host) { stopAutoScroll(); return }
    let bounds = host.getBoundingClientRect()
    const dragPoint = clampLayerDragPoint(bounds, clientX, clientY)
    if (!dragPoint) {
      stopAutoScroll(); active.plan = undefined; active.unionTarget = undefined; setDrop(null); return
    }
    lastPointerPos.current = dragPoint
    if (allowScroll) {
      const delta = computeAutoScrollDelta(host, bounds, dragPoint.clientX, dragPoint.clientY)
      if (delta !== 0) {
        if (wasMoved) {
          const maxScroll = Math.max(0, host.scrollHeight - host.clientHeight)
          const nextTop = Math.max(0, Math.min(maxScroll, host.scrollTop + delta))
          if (nextTop !== host.scrollTop) {
            host.scrollTop = nextTop
            setScroll(nextTop)
            bounds = host.getBoundingClientRect()
          }
        }
        ensureDragAutoScroll()
      } else {
        stopAutoScroll()
      }
    }
    syncDragDropAtPoint(host, bounds, dragPoint.clientX, dragPoint.clientY)
  }
  const moveLayerPointer = (event: React.PointerEvent<HTMLElement>) =>
    updateLayerPointerAt(event.pointerId, event.clientX, event.clientY, true, () => event.preventDefault(), event.nativeEvent)
  const endLayerPointerAt = (pointerId: number, clientX: number, clientY: number) => {
    const active = pointerDrag.current, payload = dragged.current
    if (!active || !payload || pointerId !== active.pointer) return
    stopAutoScroll()
    updateLayerPointerAt(pointerId, clientX, clientY, false)
    if (pointerDrag.current !== active) return
    const plan = active.plan
    if (active.moved) {
      suppressClick.current = true
      if (active.range) selectionAnchor.current = active.id
      else if (active.targetPage && payload.pageSelection) editor.moveLayersToPage(active.targetPage, payload.pageSelection)
      else if (!devMode && active.unionTarget && payload.session === editor.sessionGeneration && payload.page === editor.state.page && commitPendingEdits(editor)) {
        applySketchUnionDrop(payload.ids, active.unionTarget)
      }
      else if (!devMode && plan && payload.session === editor.sessionGeneration && payload.page === editor.state.page && commitPendingEdits(editor))
        editor.reparentMany(orderedLayerRootsForTarget(editor.state.doc, editor.state.page, payload.ids, plan.parent, usesFigmaLayerFlow(editor.state.doc, uiMode === 'figma')), plan.parent, plan.before)
      else if (!active.range) notifyLockedDrag(payload.ids)
      armTrailingClickSuppression()
    }
    cancelPointerDrag(true)
  }
  const endLayerPointer = (event: React.PointerEvent<HTMLElement>) => endLayerPointerAt(event.pointerId, event.clientX, event.clientY)
  useEffect(() => () => editor.hoverLayer(null, 'layers'), [editor, tab, editor.sessionGeneration, s.page])
  const lastResetContext = useRef({ editor, session: renderSession, docId: s.doc.id, page: s.page })
  useEffect(() => {
    const prev = lastResetContext.current
    const changed = prev.editor !== editor || prev.session !== renderSession || prev.docId !== s.doc.id || prev.page !== s.page
    lastResetContext.current = { editor, session: renderSession, docId: s.doc.id, page: s.page }
    if (!changed) return
    cancelSweep(); cancelPointerDrag(); setRenaming(null); selectionAnchor.current = null; setFocused(null)
    // Searches describe this page/workset. Carrying an old query into a newly
    // loaded source page can hide every layer and make a successful switch
    // look like data loss. Ordinary edits/camera changes keep the query.
    setSearch(''); setSketchFilters(new Set()); setFigmaFilters(new Set()); setScroll(0)
    if (list.current) list.current.scrollTop = 0
  }, [editor, renderSession, s.doc.id, s.page])
  useEffect(() => {
    setDisclosureState(current => current.document === s.doc.id && current.session === renderSession
      ? current : readDisclosure(current.document !== s.doc.id))
  }, [editor, renderSession, s.doc.id])
  useEffect(() => {
    if (disclosureState.document !== s.doc.id || disclosureState.session !== renderSession) return
    editor.syncLayerDisclosures(disclosureState.byLayout)
  }, [editor, disclosureState, renderSession, s.doc.id])
  useEffect(() => {
    if (!rememberDisclosures) return
    if (disclosureState.document !== s.doc.id || disclosureState.session !== renderSession) return
    const saved = rememberDisclosures.current
    const documents = new Map(saved?.documents ?? [])
    if (saved && !saved.documents) documents.set(saved.document, saved.byLayout)
    documents.delete(s.doc.id)
    documents.set(s.doc.id, disclosure)
    while (documents.size > 16) documents.delete(documents.keys().next().value!)
    rememberDisclosures.current = { session: renderSession, document: s.doc.id, byLayout: disclosure, documents }
  }, [rememberDisclosures, disclosureState, disclosure, renderSession, s.doc.id])
  useEffect(() => {
    const previous = findDocument.current
    findDocument.current = { editor, session: renderSession, id: s.doc.id, uiMode }
    if (previous.editor !== editor || previous.session !== renderSession || previous.id !== s.doc.id || previous.uiMode !== uiMode) closeLayerFind()
  }, [editor, renderSession, s.doc.id, uiMode])
  useLayoutEffect(() => {
    if (!findGeneration) {
      if (!findWasOpen.current) return
      findWasOpen.current = false
      const target = layerFindReturnTarget()
      if (target?.isConnected) target.focus()
      return
    }
    const opening = !findWasOpen.current
    findWasOpen.current = true
    if (!opening) return
    if (!interfacePreference.getSnapshot().leftOpen) interfacePreference.set({ leftOpen: true })
    if (tab !== 'layers' && !editor.interactionActive && !editor.state.busy && !hasPendingEdits(editor)) {
      setLocalTab('layers')
      onSection?.('layers')
    }
  }, [findGeneration, uiMode, tab, editor, onSection])
  useEffect(() => {
    const perform = (action: SketchLayerAction) => {
      if (editor.state.busy || editor.interactionActive ||
          (action === 'sketch-reveal-layer' && !editor.state.selection.length)) return
      if (action === 'sketch-collapse-layers') {
        collapseAllLayers()
        return
      }
      if (uiMode !== 'sketch') return
      flushSync(() => openSketchSidebar?.())
      if (action === 'sketch-focus-layers') setRelatedOnly(value => !value)
      else if (action === 'sketch-reveal-layer') {
        setSearch('')
        setTypeFilters(new Set())
        setRevealSerial(value => value + 1)
        if (layerFindSnapshot() > 0) closeLayerFind()
        if (document.activeElement === searchField.current) searchField.current?.blur()
      } else {
        if (layerFindSnapshot() > 0) requestLayerFind(document.activeElement)
        else {
          searchField.current?.focus({ preventScroll: true })
          searchField.current?.select()
        }
      }
    }
    if (sketchLayersAction) sketchLayersAction.current = perform
    if (uiMode !== 'sketch') {
      return () => {
        if (sketchLayersAction) sketchLayersAction.current = undefined
      }
    }
    const shortcut = (event: KeyboardEvent) => {
      if (document.querySelector('.editor-shell[data-sketch-assets]')) return
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          event.getModifierState('AltGraph') || editor.state.busy || editor.interactionActive) return
      const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
      const focusList = isMac && event.code === 'KeyF' && event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
      const revealSelection = event.code === 'KeyJ' && event.shiftKey && !event.altKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      if (!focusList && !revealSelection && !sketchLayerFindOwnsChord(event, getShortcutProfile(), uiMode)) return
      const findPanelTarget = layerFindSnapshot() > 0 && event.target instanceof Element &&
        !!event.target.closest('[data-layer-find="open"]')
      if (event.target !== searchField.current && shortcutTargetOwnsKeyboard(event.target) && !(revealSelection && findPanelTarget)) return
      if (revealSelection && !editor.state.selection.length) return
      event.preventDefault()
      event.stopPropagation()
      perform(focusList ? 'sketch-focus-layers' : revealSelection ? 'sketch-reveal-layer' : 'sketch-find-layer')
    }
    window.addEventListener('keydown', shortcut, true)
    return () => {
      if (sketchLayersAction) sketchLayersAction.current = undefined
      window.removeEventListener('keydown', shortcut, true)
    }
  }, [editor, uiMode, openSketchSidebar, sketchLayersAction])
  useEffect(() => {
    if (!s.selection.length) { reveal.current = null; return }
    const parents = editor.parentMap(s.doc), ancestors = new Set<string>()
    for (const selected of s.selection)
      for (let id = parents.get(selected); id && projectedNode(s.doc, id); id = parents.get(id)) ancestors.add(id)
    updateDisclosure(old => {
      if ([...ancestors].every(id => old[uiMode].get(id) === true)) return old
      const next = new Map(old[uiMode])
      for (const id of ancestors) next.set(id, true)
      return { ...old, [uiMode]: next }
    })
    if (!reveal.current || !s.selection.includes(reveal.current)) reveal.current = s.selection.at(-1) || null
  }, [s.selection, s.page, editor.sessionGeneration, uiMode, revealSerial])
  useEffect(() => {
    // Find replaces the tree, so the observed node unmounts and the panel would
    // otherwise keep a zero height forever. Rebind on every remount and ignore
    // zero reads: hidden tabs and unmounting nodes report an empty box.
    const node = showLayerTree ? list.current : null
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height > 0) setHeight(entry.contentRect.height)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [showLayerTree])
  const [requestPageName, pageNameDialog] = usePageNameDialog()
  const enLocale = locale === 'en'
  const renameIntendedPage = useCallback(async (pageId: string) => {
    if (devMode) return
    const session = editor.sessionGeneration, documentId = editor.state.doc.id, currentPage = editor.state.page
    const target = editor.state.doc.pages.find((page) => page.id === pageId)
    if (!target || session !== renderSession || documentId !== s.doc.id || editor.state.busy || editor.interactionActive) return
    const originalName = target.name
    let invalidated = false
    const check = () => {
      if (editor.sessionGeneration !== session || editor.state.doc.id !== documentId || editor.state.page !== currentPage ||
        !editor.state.doc.pages.some((page) => page.id === pageId && page.name === originalName)) invalidated = true
    }
    const unsubscribe = editor.subscribe(check)
    try {
      if (!commitPendingEdits(editor)) return
      check()
      if (invalidated) return
      const name = await requestPageName(originalName, candidate =>
        canRenamePageTo(editor.state.doc, pageId, candidate)
          ? null
          : (enLocale ? 'Keep at least one page' : '至少保留一个页面'))
      check()
      const trimmed = name?.trim()
      if (!trimmed || trimmed === originalName || invalidated || editor.state.busy ||
          editor.interactionActive || !commitPendingEdits(editor)) return
      check()
      if (invalidated) return
      // Name the explicit page through Editor.renamePage so the last real page
      // cannot collapse into a divider and active empty pages switch cleanly.
      editor.renamePage(trimmed, pageId)
    } finally { unsubscribe() }
  }, [devMode, editor, enLocale, renderSession, requestPageName, s.doc.id])
  const renameIntendedPageRef = useRef(renameIntendedPage)
  renameIntendedPageRef.current = renameIntendedPage
  const onRenamePage = useCallback((pageId: string) => renameIntendedPageRef.current(pageId), [])
  // A session owns one cache; unmount/editor replacement releases it.
  const rowCache = useMemo(() => new LayerRowsCache(), [editor, renderSession])
  const activeTypeFilters = typeFilters.size > 0
  useEffect(() => {
    if (!activeTypeFilters && !layerQuery) return rowCache.warmSearch(s.doc, s.page, visualFlow)
  }, [activeTypeFilters, layerQuery, rowCache, s.doc, s.page, visualFlow])
  // Rows can disappear through search/filter/virtualization without a
  // pointerleave; never leave the canvas painting a ghost layer hover.
  useEffect(() => {
    if (editor.state.hoverSource === 'layers') editor.hoverLayer(null, 'layers')
  }, [editor, layerQuery, typeFilters, expansion])
  const filterRelated = uiMode === 'sketch' && relatedOnly
  const filteredRows = useMemo(
    () => activeTypeFilters ? rowCache.readFiltered(s.doc, s.page, typeFilters, layerQuery, visualFlow) : [],
    [activeTypeFilters, layerQuery, rowCache, s.doc, s.page, typeFilters, visualFlow],
  )
  const unfilteredRows = useMemo(
    () => activeTypeFilters ? [] : rowCache.read(s.doc, s.page, expansion, layerQuery, visualFlow),
    [activeTypeFilters, expansion, layerQuery, rowCache, s.doc, s.page, visualFlow],
  )
  const allRows = activeTypeFilters ? filteredRows : unfilteredRows
  const rows = useMemo(() => {
    const focusSelection = dragFocusSelection ?? s.selection
    if (!filterRelated || !focusSelection.length) return allRows
    // Focus applies inside an enclosing frame (or section). Selecting the frame
    // itself keeps its siblings available in the list.
    return relatedLayerRows(s.doc, allRows, focusSelection, editor.parentMap(s.doc), activeTypeFilters)
  }, [activeTypeFilters, allRows, dragFocusSelection, editor, filterRelated, s.doc, s.selection])
  rowsRef.current = rows
  const maxLayerDepth = useMemo(() => rows.reduce((max, row) => Math.max(max, row.depth), 0), [rows])
  const sketchBreadcrumb = useMemo(() => {
    if (uiMode !== 'sketch' || s.selection.length !== 1) return []
    const selectedId = s.selection[0]
    if (!projectedNode(s.doc, selectedId)) return []
    const parents = editor.parentMap(s.doc)
    const path: { id: string; name: string }[] = []
    const seen = new Set<string>()
    let current: string | undefined = selectedId
    while (current && !seen.has(current)) {
      const node = projectedNode(s.doc, current)
      if (!node) break
      seen.add(current)
      path.unshift({ id: current, name: node.name || (enLocale ? 'Untitled' : '未命名') })
      const parent = parents.get(current)
      if (!parent || parent === s.page || !projectedNode(s.doc, parent)) break
      current = parent
    }
    return path
  }, [editor, enLocale, s.doc, s.page, s.selection, uiMode])
  const sections = useMemo(() => {
    const result: {id: string; name: string}[] = []
    const visit = (ids: string[], path: string) => {
      for (const id of ids) {
        const node = projectedNode(s.doc, id)
        if (!node || node.kind !== 'section' || node.componentSet) continue
        const name = path + node.name
        result.push({ id, name })
        visit(node.children, name + ' / ')
      }
    }
    visit(s.doc.pages.find(page => page.id === s.page)?.children ?? [], '')
    return result
  }, [s.doc, s.page])
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0
    setScroll(0)
    reveal.current = editor.state.selection.at(-1) || null
  }, [filterRelated])

  // Row ids are unique, so one index replaces the per-render linear scans that
  // look a row up by id. First-wins keeps `findIndex` semantics exactly. The
  // ordered id snapshot is shared by selection updates and drag range capture.
  const { index: rowIndex, ids: rowIds } = useMemo(() => {
    const index = new Map<string, number>(), ids = new Array<string>(rows.length)
    for (let i = 0; i < rows.length; i++) {
      const id = rows[i].id
      ids[i] = id
      if (!index.has(id)) index.set(id, i)
    }
    return { index, ids }
  }, [rows])
  rowIndexRef.current = rowIndex
  useEffect(() => {
    if (!showLayerTree) return
    const host = list.current
    if (!host) return
    const id = reveal.current
    if (id) {
      const index = rowIndex.get(id) ?? -1
      if (index >= 0) {
        const top = index * rowHeight, bottom = top + rowHeight
        if (top < host.scrollTop) host.scrollTop = top
        else if (bottom > host.scrollTop + height) host.scrollTop = bottom - height
        reveal.current = null
      }
    }
    // The list remounts after Find closes. Adopt the fresh element's scroll so
    // the virtual window and the selected row line up again.
    setScroll(host.scrollTop)
  }, [rows, rowIndex, s.selection, height, rowHeight, revealSerial, showLayerTree])
  scrollMetrics.current = { height, rowHeight, rowCount: rows.length }
  scrollValue.current = scroll
  const { start, end, first: firstVisibleIndex, last: lastVisibleIndex } =
    layerScrollWindow(scroll, rowHeight, height, rows.length)
  const selectionSet = useMemo(() => new Set(s.selection), [s.selection])
  const sweepIdSet = useMemo(() => new Set(sweepView?.ids ?? []), [sweepView])
  useEffect(() => () => {
    if (scrollFrame.current !== null && scrollFrame.current !== -1) cancelAnimationFrame(scrollFrame.current)
    scrollFrame.current = null
    pendingScroll.current = null
  }, [])
  // Coalesce native scroll events into one animation-frame update and keep the
  // previous state when the rendered virtual window and tabbable rows match.
  const scheduleScroll = (nextScroll: number) => {
    pendingScroll.current = nextScroll
    if (scrollFrame.current !== null) return
    scrollFrame.current = -1
    const frame = requestAnimationFrame(() => {
      scrollFrame.current = null
      const next = pendingScroll.current
      pendingScroll.current = null
      if (next === null) return
      const metrics = scrollMetrics.current
      const currentWindow = layerScrollWindow(scrollValue.current, metrics.rowHeight, metrics.height, metrics.rowCount)
      const nextWindow = layerScrollWindow(next, metrics.rowHeight, metrics.height, metrics.rowCount)
      if (sameLayerScrollWindow(currentWindow, nextWindow)) return
      scrollValue.current = next
      setScroll(next)
    })
    if (scrollFrame.current === -1) scrollFrame.current = frame
  }
  // Cmd+R on a collapsed or filtered layer must expand its ancestors, clear
  // any blocking filter, and scroll it into the virtual window so the rename
  // input actually mounts instead of leaving renamingLayer stuck (#5022).
  const renamingRevealPending = useRef<string | null>(null)
  useEffect(() => {
    if (!devMode) return
    if (editor.state.renamingLayer) editor.set({ renamingLayer: null })
    cancelPointerDragRef.current()
    cancelSweepRef.current()
  }, [devMode, editor])
  useEffect(() => {
    if (!renaming) {
      renamingRevealPending.current = null
      return
    }
    if (devMode) {
      renamingRevealPending.current = null
      editor.set({ renamingLayer: null })
      return
    }
    const parents = editor.parentMap(s.doc)
    if (!projectedNode(s.doc, renaming) || pageOfNode(s.doc, renaming, parents) !== s.page) {
      renamingRevealPending.current = null
      editor.set({ renamingLayer: null })
      return
    }
    const ancestors = new Set<string>()
    for (let at = parents.get(renaming); at && projectedNode(s.doc, at); at = parents.get(at)) ancestors.add(at)
    let needsMountPass = false
    if (tab !== 'layers') {
      setTab('layers')
      needsMountPass = true
    }
    if (findOpen) {
      closeLayerFind()
      needsMountPass = true
    }
    if (ancestors.size) {
      updateDisclosure(old => {
        if ([...ancestors].every(id => old[uiMode].get(id) === true)) return old
        const next = new Map(old[uiMode])
        for (const id of ancestors) next.set(id, true)
        return { ...old, [uiMode]: next }
      })
      needsMountPass = true
    }
    if (!rowIndexRef.current.has(renaming)) {
      if (search.trim()) { setSearch(''); needsMountPass = true }
      if (typeFilters.size > 0) { setTypeFilters(new Set()); needsMountPass = true }
      if (relatedOnly) { setRelatedOnly(false); needsMountPass = true }
    }
    reveal.current = renaming
    if (needsMountPass || !rowIndexRef.current.has(renaming)) {
      renamingRevealPending.current = renaming
      setRevealSerial(value => value + 1)
    }
  }, [renaming, s.doc, s.page, editor, uiMode])
  useEffect(() => {
    if (!renaming) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      if (modalOwnsKeyboard(event.target) || menuOverlayOwnsEscape()) return
      editor.set({ renamingLayer: null })
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [editor, renaming])
  useEffect(() => () => {
    if (editor.state.renamingLayer) editor.set({ renamingLayer: null })
  }, [editor])
  // If virtual scrolling or filtering removes the renaming row from the rendered
  // slice, clear renamingLayer so drag-and-drop across the tree never locks up.
  const renamingAt = renaming ? rowIndex.get(renaming) : undefined
  const renamingRendered = renamingAt !== undefined && renamingAt >= start && renamingAt < end
  const hadRenamingRendered = useRef<string | null>(null)
  useEffect(() => {
    if (!renaming) {
      hadRenamingRendered.current = null
      return
    }
    if (renamingRendered) {
      hadRenamingRendered.current = renaming
      renamingRevealPending.current = null
      return
    }
    if (hadRenamingRendered.current === renaming) {
      hadRenamingRendered.current = null
      setRenaming(null)
    } else if (renamingAt === undefined && renamingRevealPending.current !== renaming) {
      setRenaming(null)
    }
  }, [renaming, renamingRendered, renamingAt])
  // Keyboard ownership follows the visible virtual viewport. If the focused
  // row scrolled out of view, the first visible row in the viewport exposes tabindex=0.
  const focusedIndex = focused ? rowIndex.get(focused) ?? -1 : -1
  const focusedVisible = focusedIndex >= firstVisibleIndex && focusedIndex <= lastVisibleIndex
  const tabbableRowId = focusedVisible ? focused : (firstVisibleIndex >= 0 ? rows[firstVisibleIndex]?.id ?? null : null)
  function choose(id: string, range = false, toggle = false, focus = false) {
    const session = editor.sessionGeneration, documentId = editor.state.doc.id, page = editor.state.page
    if (session !== renderSession || documentId !== s.doc.id || page !== s.page) return
    if (!commitPendingEdits(editor)) return
    if (session !== editor.sessionGeneration || documentId !== editor.state.doc.id || page !== editor.state.page ||
      !projectedNode(editor.state.doc, id)) return
    reveal.current = id
    const parents = range || toggle ? editor.parentMap(editor.state.doc) : undefined
    const family = toggle ? selectionFamilyIds(editor.state.doc, id, parents) : undefined
    editor.select(layerSelection(rowIds, editor.state.selection, id, selectionAnchor.current, { range, toggle, family, parents: range ? parents : undefined, index: rowIndex }))
    // Figma pans this selection into view and keeps the current zoom.
    // Sketch keeps that zoom and viewport; Zoom to Selection frames the layer.
    // Canvas clicks do not route through here.
    if (uiMode !== 'sketch') editor.requestReveal(editor.state.selection)
    if (!range) selectionAnchor.current = id
    setFocused(id)
    if (focus) {
      const index = rowIndex.get(id) ?? -1, top = index * rowHeight, bottom = top + rowHeight
      if (list.current && top < list.current.scrollTop) list.current.scrollTop = top
      if (list.current && bottom > list.current.scrollTop + height) list.current.scrollTop = bottom - height
      if (list.current) setScroll(list.current.scrollTop)
      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)?.focus())
    } else {
      // Figma pointer selection returns editing shortcuts to the canvas. Arrow
      // navigation entered from the keyboard retains the tree's own focus.
      document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({preventScroll:true})
    }
  }
  function zoomToLayer(id: string) {
    choose(id)
    if (renderSession === editor.sessionGeneration && editor.state.doc.id === s.doc.id &&
        editor.state.page === s.page && editor.state.selection.length === 1 && editor.state.selection[0] === id)
      void dispatchEditorCommand(editor, 'zoom-selection')
  }
  function locateLayer(event: React.MouseEvent<HTMLButtonElement>, id: string) {
    event.preventDefault()
    event.stopPropagation()
    if (editor.interactionActive || editor.state.busy) return
    zoomToLayer(id)
  }
  function renameAdjacentLayer(from: string, direction: 1 | -1) {
    // Figma and Sketch chain Tab through the visible rows: commit the open
    // name, select the adjacent layer and open its rename field. The sibling
    // hover toggles never take focus.
    if (devMode || editor.interactionActive || editor.state.busy) return
    const at = rowIndex.get(from) ?? -1
    if (at < 0) return
    if (!commitPendingEdits(editor)) return
    const parents = editor.parentMap(editor.state.doc)
    let target: string | undefined
    for (let index = at + direction; index >= 0 && index < rows.length; index += direction) {
      const candidate = rows[index].id
      if (isInstanceSublayer(editor.state.doc, candidate, parents)) continue
      if (uiMode === 'sketch' && sketchLayerRenameBlocked(editor.state.doc, candidate, parents)) continue
      target = candidate
      break
    }
    if (!target) { setRenaming(null); restoreFocusAfterRename(from); return }
    reveal.current = target
    selectionAnchor.current = target
    editor.select([target])
    if (uiMode !== 'sketch') editor.requestReveal([target])
    setFocused(target)
    const index = rowIndex.get(target) ?? -1
    if (list.current && index >= 0) {
      const top = index * rowHeight, bottom = top + rowHeight
      if (top < list.current.scrollTop) list.current.scrollTop = top
      else if (bottom > list.current.scrollTop + height) list.current.scrollTop = bottom - height
      setScroll(list.current.scrollTop)
    }
    setRenaming(target)
  }
  function dropPlan(id: string | null, position: LayerDropPosition) {
    const payload = dragged.current
    if (!payload || payload.session !== editor.sessionGeneration || payload.page !== editor.state.page || payload.document !== editor.state.doc.id) return
    const parents = editor.parentMap()
    const plan = layerDropPlan(editor.state.doc, editor.state.page, payload.ids, id, position, parents, visualFlow)
    // Type-filtered views flatten layers from hidden containers to depth 0.
    // Allow same-parent reordering, but never silently reparent across
    // hidden/invisible containers (#6628).
    if (plan && activeTypeFilters && payload.ids.some(rootId => parents.get(rootId) !== plan.parent)) return
    return plan
  }
  function notifyLockedDrag(ids: readonly string[]) {
    const doc = editor.state.doc, map = editor.parentMap()
    if (ids.some(id => isEffectivelyLocked(doc, id, map))) editor.notify(locale === 'en' ? 'Locked layers cannot be reordered' : '图层已锁定，无法调整层级')
  }
  function layerReorderIds(id: string): readonly string[] {
    const { doc, selection } = editor.state
    if (!selection.includes(id)) return [id]
    if (editor.selectionSplitsLocked()) return selection
    return isEffectivelyLocked(doc, id, editor.parentMap()) ? [id] : editor.topSelection()
  }
  function hasAncestorIn(id: string, ancestors: ReadonlySet<string>, parents: ReadonlyMap<string, string>) {
    for (let parent = parents.get(id); parent; parent = parents.get(parent))
      if (ancestors.has(parent)) return true
    return false
  }
  function sweepAccepts(id: string, kind: 'locked' | 'visible', value: boolean, activeIds?: readonly string[]) {
    const doc = editor.state.doc, node = projectedNode(doc, id)
    if (!node || node[kind] === value) return false
    if (kind === 'locked' && value) {
      const parents = editor.parentMap(doc)
      if (hasLockedAncestor(doc, id, parents)) return false
      if (activeIds?.length && hasAncestorIn(id, new Set(activeIds), parents)) return false
    }
    return true
  }
  function activateLayerToggle(event: React.MouseEvent<HTMLButtonElement>, id: string, kind: 'locked' | 'visible') {
    event.stopPropagation()
    if (devMode || event.detail !== 0 || editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
    const doc = editor.state.doc
    const node = projectedNode(doc, id)
    if (!node || (kind === 'locked' && !node.locked && hasLockedAncestor(doc, id, editor.parentMap()))) return
    if (kind === 'locked') editor.update([id], { locked: !node.locked }, '切换锁定')
    else editor.update([id], { visible: !node.visible }, '切换可见性')
  }
  function keepToggleActivationOnButton(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
  }
  function resolveSweepRowAt(clientX: number, clientY: number): string | undefined {
    const host = list.current
    const hit = document.elementFromPoint?.(clientX, clientY)?.closest<HTMLElement>('[data-layer-id]')
    if (hit && (!host || host.contains(hit))) return hit.dataset.layerId
    if (!host || rowHeight <= 0 || rowsRef.current.length === 0) return undefined
    const bounds = host.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return undefined
    if (clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom) return undefined
    const contentTop = innerList.current ? innerList.current.getBoundingClientRect().top : bounds.top - host.scrollTop
    const idx = Math.floor((clientY - contentTop) / rowHeight)
    return idx >= 0 && idx < rowsRef.current.length ? rowsRef.current[idx]?.id : undefined
  }
  function beginSweep(event: React.PointerEvent<HTMLButtonElement>, id: string, kind: 'locked' | 'visible') {
    event.stopPropagation()
    event.preventDefault()
    if (devMode || event.button !== 0 || editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
    const node = projectedNode(editor.state.doc, id)
    if (!node) return
    if (kind === 'locked' && !node.locked && hasLockedAncestor(editor.state.doc, id, editor.parentMap())) return
    const value = kind === 'locked' ? !node.locked : !node.visible
    const next = { pointer: event.pointerId, kind, value, ids: [id], session: editor.sessionGeneration, page: editor.state.page, document: editor.state.doc.id, revision: editor.state.version }
    lastPointerPos.current = { clientX: event.clientX, clientY: event.clientY }
    sweep.current = next
    setSweepView(next)
    try { list.current?.setPointerCapture?.(event.pointerId) } catch {}
  }
  function moveSweepAt(pointerId: number, clientX: number, clientY: number, rawEvent?: Event) {
    if (rawEvent && lastHandledMoveEvent.current === rawEvent) return
    const active = sweep.current
    if (!active || pointerId !== active.pointer) return
    if (rawEvent) lastHandledMoveEvent.current = rawEvent
    lastPointerPos.current = { clientX, clientY }
    if (active.session !== editor.sessionGeneration || active.page !== editor.state.page || active.document !== editor.state.doc.id || active.revision !== editor.state.version) {
      cancelSweep()
      return
    }
    const id = resolveSweepRowAt(clientX, clientY)
    if (!id || active.ids.includes(id) || !sweepAccepts(id, active.kind, active.value, active.ids)) return
    let nextIds: string[]
    if (active.kind === 'locked' && active.value) {
      const parents = editor.parentMap()
      const target = new Set([id])
      nextIds = [...active.ids.filter(existing => !hasAncestorIn(existing, target, parents)), id]
    } else {
      nextIds = [...active.ids, id]
    }
    const next = { ...active, ids: nextIds }
    sweep.current = next
    setSweepView(next)
  }
  function endSweepAt(pointerId: number, clientX: number, clientY: number) {
    const active = sweep.current
    if (!active || pointerId !== active.pointer) return
    cancelSweep()
    // Releasing far outside in Sketch cancels the sweep (#2614), while Figma
    // eye/lock scrubs commit even when the pointer drifts past the right edge (#5022).
    if (uiMode === 'sketch') {
      const bounds = list.current?.getBoundingClientRect()
      if (bounds && bounds.width > 0 && bounds.height > 0 && (clientX < bounds.left || clientX > bounds.right + 24 ||
          clientY < bounds.top || clientY > bounds.bottom)) return
    }
    if (active.session !== editor.sessionGeneration || active.page !== editor.state.page || active.document !== editor.state.doc.id || active.revision !== editor.state.version || !commitPendingEdits(editor)) return
    const label = active.ids.length > 1
      ? (active.kind === 'locked' ? '批量切换锁定' : '批量切换可见性')
      : (active.kind === 'locked' ? '切换锁定' : '切换可见性')
    editor.change(label, doc => {
      for (const id of active.ids) {
        const node = doc.nodes[id]
        if (!node) continue
        if (active.kind === 'locked') node.locked = active.value
        else node.visible = active.value
      }
    })
  }
  const windowPointerMoveRef = useRef((event: PointerEvent) => {
    if (sweep.current) moveSweepAt(event.pointerId, event.clientX, event.clientY, event)
    else if (pointerDrag.current) updateLayerPointerAt(event.pointerId, event.clientX, event.clientY, true, () => event.preventDefault(), event)
  })
  windowPointerMoveRef.current = (event: PointerEvent) => {
    if (sweep.current) moveSweepAt(event.pointerId, event.clientX, event.clientY, event)
    else if (pointerDrag.current) updateLayerPointerAt(event.pointerId, event.clientX, event.clientY, true, () => event.preventDefault(), event)
  }
  const windowPointerUpRef = useRef((event: PointerEvent) => {
    if (sweep.current) endSweepAt(event.pointerId, event.clientX, event.clientY)
    else if (pointerDrag.current) endLayerPointerAt(event.pointerId, event.clientX, event.clientY)
  })
  windowPointerUpRef.current = (event: PointerEvent) => {
    if (sweep.current) endSweepAt(event.pointerId, event.clientX, event.clientY)
    else if (pointerDrag.current) endLayerPointerAt(event.pointerId, event.clientX, event.clientY)
  }
  useEffect(() => {
    const cancel = () => { releaseNativeDrag(); cancelSweepRef.current(); cancelPointerDragRef.current() }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (pointerDrag.current || sweep.current)) {
        event.preventDefault(); event.stopImmediatePropagation(); cancel()
      }
    }
    const onMove = (event: PointerEvent) => windowPointerMoveRef.current(event)
    const onUp = (event: PointerEvent) => { releaseNativeDrag(); windowPointerUpRef.current(event) }
    const onCancel = (event: PointerEvent) => {
      releaseNativeDrag()
      if (sweep.current?.pointer === event.pointerId) cancelSweepRef.current()
      if (pointerDrag.current?.pointer === event.pointerId) cancelPointerDragRef.current()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [])
  function collapseAllLayers() {
    const next = new Map<string, boolean>()
    for (const id of s.doc.pages.find(page => page.id === s.page)?.children || []) next.set(id, false)
    updateDisclosure(old => ({ ...old, [uiMode]: next }))
  }
  function expandAllLayers() {
    const next = new Map<string, boolean>()
    const stack = [...(s.doc.pages.find(page => page.id === s.page)?.children || [])]
    while (stack.length) {
      const id = stack.pop()!
      const item = projectedNode(s.doc, id)
      if (!item || !item.children.length) continue
      next.set(id, true)
      for (const childId of item.children) stack.push(childId)
    }
    updateDisclosure(old => ({ ...old, [uiMode]: next }))
  }
  function collapseOtherLayers(keepId: string) {
    const parents = editor.parentMap(s.doc)
    const keepAncestors = new Set<string>([keepId])
    for (let cur = parents.get(keepId); cur && projectedNode(s.doc, cur); cur = parents.get(cur)) keepAncestors.add(cur)
    const next = new Map<string, boolean>()
    const stack = [...(s.doc.pages.find(page => page.id === s.page)?.children || [])]
    while (stack.length) {
      const id = stack.pop()!
      const item = projectedNode(s.doc, id)
      if (!item || !item.children.length) continue
      if (keepAncestors.has(id)) {
        next.set(id, true)
        for (const childId of item.children) stack.push(childId)
      } else {
        next.set(id, false)
      }
    }
    updateDisclosure(old => ({ ...old, [uiMode]: next }))
  }
  const collapseLayers = useRef(collapseAllLayers)
  collapseLayers.current = collapseAllLayers
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Figma 126 collapses the layer tree with Option+L. Sketch resolves its
      // platform chord (Control+Command+C / Ctrl+Alt+Shift+C) from the
      // shortcut profile so Windows/Linux never require a Meta key.
      const figmaCollapse = uiMode === 'figma' && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === 'KeyL'
      const sketchCollapse = uiMode === 'sketch' && resolveShortcut(event, {
        profile: getShortcutProfile(), platform: shortcutPlatform(), desktop: !!desktopBridge(),
        uiMode: 'sketch', profileExplicit: isShortcutProfileExplicit(),
      })?.command === 'sketch-collapse-layers'
      if (!figmaCollapse && !sketchCollapse) return
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          event.getModifierState?.('AltGraph') || shortcutTargetOwnsKeyboard(event.target) ||
          editor.state.busy || editor.interactionActive) return
      event.preventDefault()
      event.stopPropagation()
      collapseLayers.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editor, uiMode])
  function layerSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const native = event.nativeEvent
    if (event.defaultPrevented || event.repeat || native.isComposing || native.keyCode === 229 || native.getModifierState('AltGraph')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (filterDetailsRef.current?.open) {
        filterDetailsRef.current.open = false
        setFilterPopoverOpen(false)
      }
      if (search) {
        setSearch('')
        setScroll(0)
        if (list.current) list.current.scrollTop = 0
        return
      }
      if (typeFilters.size > 0) {
        setTypeFilters(new Set())
        setScroll(0)
        if (list.current) list.current.scrollTop = 0
        return
      }
      const target = document.querySelector<HTMLElement>('[data-testid="canvas"]')
      target?.focus({ preventScroll: true })
      if (target && editor.state.selection.length && !editor.state.busy && !editor.interactionActive)
        void dispatchEditorCommand(editor, 'select-parent')
      return
    }
    const command = resolveShortcut(native, {
      profile: getShortcutProfile(), platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode: 'sketch',
      profileExplicit: isShortcutProfileExplicit(),
    })?.command
    if (command !== 'zoom-fit' && command !== 'zoom-selection' && command !== 'zoom-top-level-frame') return
    event.preventDefault()
    event.stopPropagation()
    if (!editor.state.busy && !editor.interactionActive) void dispatchEditorCommand(editor, command)
  }
  const collapseShortcut = uiMode === 'sketch'
    ? shortcutLabel('sketch-collapse-layers', {
        profile: getShortcutProfile(), platform: shortcutPlatform(), desktop: !!desktopBridge(),
        uiMode: 'sketch', profileExplicit: isShortcutProfileExplicit(),
      }) ?? ''
    : formatShortcutCombo('Alt+L', shortcutPlatform())
  const collapseTitle = collapseShortcut ? `${text.collapseAllLayers} (${collapseShortcut})` : text.collapseAllLayers
  const relatedLabel = locale === 'en' ? 'Show only selected and related layers' : '仅显示所选内容及相关图层'
  const relatedShortcutHint = shortcutPlatform() === 'mac' ? 'Ctrl+F' : 'Alt+Shift+F'
  const relatedShortcutAria = formatAriaKeyShortcuts(relatedShortcutHint, shortcutPlatform())
  const filterLabel = locale === 'en' ? 'Filter layers' : '筛选图层'
  const clearLabel = locale === 'en' ? 'Clear layer filters' : '清除图层筛选'
  const jumpToSection = (nodeId: string) => {
    if (!nodeId || !commitPendingEdits(editor)) return
    const active = typeof document === 'undefined' ? null : document.activeElement
    if (typeof HTMLElement !== 'undefined' && active instanceof HTMLElement && active.classList.contains('app-select-trigger')) active.blur()
    setSearch(''); setTypeFilters(new Set())
    void dispatchEditorCommand(editor, 'jump-to-node', { nodeId })
  }
  const zeroMatch = rows.length === 0 && (activeTypeFilters || !!layerQuery.trim())
  return (
    <aside ref={panel} className="layers-panel" data-window-inactive={uiMode === 'sketch' && !windowFocused || undefined}
      data-option-active={uiMode === 'sketch' && optionActive ? 'true' : undefined}
      onPointerMove={event => {
        if (uiMode !== 'sketch') return
        const active = event.altKey && !event.nativeEvent.getModifierState?.('AltGraph')
        if (active === optionActiveRef.current) return
        optionActiveRef.current = active
        optionStore.set(active)
      }}
      aria-label={tab === 'assets' ? text.componentAssetsLabel : text.pagesAndLayersLabel}>
      {documents}
      {showPages && showDocumentTitle && uiMode === 'figma' && <div className="layers-document-title" title={s.doc.name}>{documentTitle || s.doc.name}</div>}
      {pageNameDialog}
      {showPages && <PageList editor={editor} onRename={onRenamePage} layerDropPage={layerDropPage}
        hidden={uiMode === 'figma' && tab === 'assets'} defaultExpanded={expandPages} pageLink={pageLink} onCopyPageLink={onCopyPageLink} />}
      {uiMode === 'sketch' && <div className="sketch-layers-heading">
        <span>{locale === 'en' ? 'Layers' : '图层'}</span>
        <button type="button" ref={searchToggle} aria-label={text.searchLayers}
          title={text.searchLayers} aria-expanded={findOpen} onClick={() => {
            if (findOpen) closeLayerFind()
            else requestLayerFind(searchToggle.current)
          }}><Search size={14} /></button>
        <button type="button" title={collapseTitle} aria-label={text.collapseAllLayers}
          onClick={collapseAllLayers}><ChevronsDownUp size={14}/></button>
        {sections.length > 0 && <label className="sketch-section-jump" title={locale === 'en' ? 'Go to Section…' : '转到分区…'}>
          <List size={16} aria-hidden />
          <AppSelect
            ariaLabel={locale === 'en' ? 'Go to Section…' : '转到分区…'}
            value=""
            disabled={s.busy}
            placeholder={locale === 'en' ? 'Go to Section…' : '转到分区…'}
            minMenuWidth={180}
            options={[
              { value: '', label: locale === 'en' ? 'Go to Section…' : '转到分区…', disabled: true },
              ...sections.map(item => ({ value: item.id, label: item.name })),
            ]}
            onChange={jumpToSection}
          />
        </label>}
      </div>}
      {uiMode === 'figma' && <div className="layer-heading">
        {railNavigation ? <h2>{tab === 'layers' ? ({ en: 'Layers', 'zh-CN': '图层' }[locale]) : ({ en: 'Assets', 'zh-CN': '资源' }[locale])}</h2>
          : <div role="tablist" aria-label={text.sidebarContent} className="layer-tabs">
          {(['layers', 'assets'] as const).map((name, index) => <button key={name} type="button"
            id={`${tabId}-${name}-tab`} role="tab" aria-selected={tab === name} aria-pressed={tab === name}
            aria-controls={`${tabId}-${name}-panel`} tabIndex={tab === name ? 0 : -1}
            onClick={() => setTab(name)} onKeyDown={event => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
              const next = event.key === 'Home' ? 'layers' : event.key === 'End' ? 'assets' :
                event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? (index === 0 ? 'assets' : 'layers') : null
              if (!next) return
              event.preventDefault(); event.stopPropagation()
              if (setTab(next)) document.getElementById(`${tabId}-${next}-tab`)?.focus()
            }}>{name === 'layers' ? ({ en: 'File', 'zh-CN': '文件' }[locale]) : ({ en: 'Assets', 'zh-CN': '资源' }[locale])}</button>)}
        </div>}
        {tab === 'layers' && sections.length > 0 && <label className="sketch-section-jump" title={locale === 'en' ? 'Go to Section…' : '转到分区…'}>
          <List size={14} aria-hidden />
          <AppSelect
            ariaLabel={locale === 'en' ? 'Go to Section…' : '转到分区…'}
            value=""
            disabled={s.busy}
            placeholder={locale === 'en' ? 'Go to Section…' : '转到分区…'}
            minMenuWidth={180}
            options={[
              { value: '', label: locale === 'en' ? 'Go to Section…' : '转到分区…', disabled: true },
              ...sections.map(item => ({ value: item.id, label: item.name })),
            ]}
            onChange={jumpToSection}
          />
        </label>}
        {tab === 'layers' && <button type="button" ref={searchToggle} aria-label={text.searchLayers}
          title={text.searchLayers} aria-expanded={findOpen} onClick={() => {
            if (findOpen) closeLayerFind()
            else requestLayerFind(searchToggle.current)
          }}><Search size={14} /></button>}
        {tab === 'layers' && <button type="button" title={collapseTitle} aria-label={text.collapseAllLayers}
          onClick={collapseAllLayers}><ChevronsDownUp size={14} /></button>}
      </div>}
      <div id={`${tabId}-assets-panel`} role={railNavigation ? 'region' : 'tabpanel'} className="layers-tabpanel" hidden={tab !== 'assets'}
        aria-label={railNavigation ? text.componentAssetsLabel : undefined} aria-labelledby={railNavigation ? undefined : `${tabId}-assets-tab`}>
        {tab === 'assets' && <AssetsPanel editor={editor} onOpenLibraries={onOpenLibraries} />}
      </div>
      <div id={`${tabId}-layers-panel`} role={railNavigation ? 'region' : 'tabpanel'} className="layers-tabpanel" hidden={tab !== 'layers'}
        aria-label={railNavigation || uiMode === 'sketch' ? text.layerTree : undefined} aria-labelledby={railNavigation || uiMode === 'sketch' ? undefined : `${tabId}-layers-tab`}>
      {uiMode === 'figma' && (activeTypeFilters || (findOpen && findOptionsOpen)) && <div className="figma-layer-type-filters" data-testid="figma-layer-type-filters" role="group" aria-label={filterLabel}>
        {FIGMA_LAYER_FILTERS.map(([key, zh, en]) => (
          <button key={key} type="button" className="figma-layer-filter-chip"
            data-layer-filter={key} aria-pressed={typeFilters.has(key)}
            onClick={() => {
              setTypeFilters(previous => {
                const next = new Set(previous)
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
              })
              setScroll(0)
              if (list.current) list.current.scrollTop = 0
            }}>{locale === 'en' ? en : zh}</button>
        ))}
        {activeTypeFilters && <button type="button" className="figma-layer-filter-clear"
          data-testid="clear-layer-filters" aria-label={clearLabel} title={clearLabel}
          onClick={() => { setTypeFilters(new Set()); setScroll(0); if (list.current) list.current.scrollTop = 0 }}>×</button>}
      </div>}
      {devMode && <ReadyForDevelopment editor={editor} document={s.doc} page={s.page} locale={locale} />}
      {findOpen && <LayerFindPanel editor={editor} generation={findGeneration} refocus={findRefocus}
        externalTypeFilters={uiMode === 'figma' ? typeFilters : undefined}
        onActiveSearchChange={setFindHasResults} onOptionsOpenChange={setFindOptionsOpen} />}
      {showLayerTree && <div
        className="layer-list"
        role="tree" aria-label={text.layerTree} aria-multiselectable="true"
        ref={list}
        onScroll={(e) => {
          const nextScroll = e.currentTarget.scrollTop
          if (renaming) {
            const nextStart = Math.max(0, Math.floor(nextScroll / rowHeight) - 6)
            const nextEnd = Math.min(rows.length, nextStart + Math.ceil(height / rowHeight) + 12)
            const renamingIndex = rowIndex.get(renaming) ?? -1
            if (renamingIndex >= 0 && (renamingIndex < nextStart || renamingIndex >= nextEnd)) {
              // Commit any valid dirty rename draft while DraftInput is still mounted,
              // then clear renamingLayer so virtual unmount never drops drafts or blocks drag-and-drop.
              commitPendingEdits(editor)
              setRenaming(null)
            }
          }
          scheduleScroll(nextScroll)
          if (editor.state.hover && editor.state.hoverSource === 'layers') editor.hoverLayer(null, 'layers')
          if (sweep.current && lastPointerPos.current) {
            moveSweepAt(sweep.current.pointer, lastPointerPos.current.clientX, lastPointerPos.current.clientY)
          }
          if (pointerDrag.current?.moved && !pointerDrag.current.range && lastPointerPos.current && list.current) {
            const bounds = list.current.getBoundingClientRect()
            const point = clampLayerDragPoint(bounds, lastPointerPos.current.clientX, lastPointerPos.current.clientY)
            if (point) syncDragDropAtPoint(list.current, bounds, point.clientX, point.clientY)
          }
        }}
        onClick={(event) => {
          if (suppressClick.current || event.defaultPrevented) return
          const target = event.target as Element | null
          if (!target || target.closest('[role="treeitem"], button, input, select, a, [role="dialog"]')) return
          if (!commitPendingEdits(editor) || editor.interactionActive || editor.state.busy) return
          selectionAnchor.current = null
          editor.clearSelection()
        }}
        onContextMenu={(event) => {
          const target = event.target as Element | null
          if (target?.closest('[role="treeitem"], input, textarea, [contenteditable]')) return
          event.preventDefault()
          event.stopPropagation()
          if (devMode || !commitPendingEdits(editor) || editor.interactionActive || editor.state.busy) return
          setContext(null)
          setEmptyContext({ x: event.clientX, y: event.clientY })
        }}
        onPointerMove={event => { if (sweep.current) moveSweepAt(event.pointerId, event.clientX, event.clientY, event.nativeEvent); else moveLayerPointer(event) }}
        onPointerUp={event => { if (sweep.current) endSweepAt(event.pointerId, event.clientX, event.clientY); else endLayerPointer(event) }}
        onPointerCancel={() => { cancelSweep(); cancelPointerDrag() }}
        onPointerLeave={() => { if (editor.state.hoverSource === 'layers') editor.hoverLayer(null, 'layers') }}
        onLostPointerCapture={handleLostLayerCapture}
        onDragOver={(event) => {
          if ((event.target as Element).closest('[role="treeitem"]') || !dropPlan(null, 'below')) return
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDrop({ id: null, position: 'below' })
        }}
        onDrop={(event) => {
          if ((event.target as Element).closest('[role="treeitem"]')) return
          event.preventDefault()
          if (!commitPendingEdits(editor)) return
          const plan = dropPlan(null, 'below'), payload = dragged.current
          if (plan && payload) editor.reparentMany(orderedLayerRootsForTarget(editor.state.doc, editor.state.page, payload.ids, plan.parent, usesFigmaLayerFlow(editor.state.doc, uiMode === 'figma')), plan.parent, plan.before)
          dragged.current = null; setDrop(null)
        }}
      >
        <div ref={innerList} style={{
          height: rows.length * rowHeight,
          position: 'relative',
          minWidth: uiMode === 'sketch' ? 200 + Math.min(maxLayerDepth, 16) * 10 : undefined,
        }}>
          {drop?.id === null && <div className="layer-drop-bottom" style={{ top: rows.length * rowHeight - 2 }} aria-hidden="true" />}
          {(() => {
            const layerParents = editor.parentMap(s.doc)
            const sweepLockSet = sweepView?.kind === 'locked' && sweepView.value ? sweepIdSet : null
            return rows.slice(start, end).map(({ id, depth }, offset) => {
            const n = projectedNode(s.doc, id),
              ownLocked = sweepView?.kind === 'locked' && sweepIdSet.has(id) ? sweepView.value : n.locked,
              inheritedLocked = !ownLocked && (hasLockedAncestor(s.doc, id, layerParents) || (!!sweepLockSet && hasAncestorIn(id, sweepLockSet, layerParents))),
              shownLocked = ownLocked || inheritedLocked,
              ownVisible = sweepView?.kind === 'visible' && sweepIdSet.has(id) ? sweepView.value : n.visible,
              inheritedHidden = ownVisible && hasHiddenAncestor(s.doc, id, layerParents),
              shownHidden = !ownVisible || inheritedHidden,
              selected = selectionSet.has(id),
              expanded = layerExpanded(n, depth, expansion),
              visibleExpanded = !activeTypeFilters && (layerQuery.trim() ? rowHasVisibleChildren(start + offset, rows) : expanded),
              sketchSet = uiMode === 'sketch' && (n.componentSet || dormantVariantSet(s.doc,n)),
              startFrame = uiMode === 'sketch' && isSketchStartFrame(s.doc, id),
              overlayFrame = uiMode === 'sketch' && n.kind === 'frame' && !!sketchOverlay(s.doc, n),
              figmaComponent = uiMode === 'figma' && !!(n.component || n.instance || n.componentSet),
              baseGlyph = layerGlyphForNode(n, uiMode, sketchSet),
              smartGlyph = uiMode === 'sketch' ? sketchSmartLayoutGlyph(s.doc, n) : undefined,
              glyph = baseGlyph.glyph, Icon = baseGlyph.Icon, iconKind = smartGlyph ?? baseGlyph.kind,
              crop = maskCrops?.get(id),
              // Figma rows stay compact inside the 240px panel so the name keeps
              // readable width at deep levels alongside the crop cue and actions.
              padLeft = (uiMode === 'sketch'
                ? 1 + Math.min(depth, SKETCH_LAYER_INDENT_MAX_DEPTH) * SKETCH_LAYER_INDENT_STEP
                : 10 + Math.min(depth, 8) * 8) + (crop ? 18 : 0),
              firstChildDrop = drop?.id === id && drop.position === 'first-child',
              childLineIndent = padLeft + (uiMode === 'sketch' ? SKETCH_LAYER_INDENT_STEP : 8)
            return (
              <div
                key={id}
                role="treeitem"
                tabIndex={tabbableRowId === id ? 0 : -1}
                aria-label={n.name}
                aria-selected={selected}
                aria-level={depth + 1}
                aria-expanded={n.children.length && !activeTypeFilters ? visibleExpanded : undefined}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  const plainKey = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
                    !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229
                  if (uiMode === 'sketch' && plainKey && e.key === 'Enter' && n.children.length) {
                    e.preventDefault(); e.stopPropagation()
                    if (!e.repeat && !layerQuery.trim() && !activeTypeFilters) setLayerExpanded(id, !expanded)
                    return
                  }
                  if (uiMode === 'sketch' && plainKey && e.key === 'Escape') {
                    const parent = editor.parentMap(s.doc).get(id)
                    if (parent && rowIndex.has(parent)) {
                      e.preventDefault(); e.stopPropagation()
                      if (!e.repeat) choose(parent, false, false, true)
                      return
                    }
                  }
                  if (uiMode === 'sketch' && plainKey && (e.key === 'Home' || e.key === 'End')) {
                    e.preventDefault(); e.stopPropagation()
                    void dispatchEditorCommand(editor, e.key === 'End' ? 'zoom-next-frame' : 'zoom-previous-frame')
                    return
                  }
                  if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
                    e.preventDefault(); e.stopPropagation()
                    const at = rowIndex.get(id) ?? -1
                    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
                    choose(rows[next].id, e.shiftKey, e.metaKey || e.ctrlKey, true)
                  }
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault(); e.stopPropagation()
                    const expand = e.key === 'ArrowRight'
                    if (n.children.length && !layerQuery.trim() && !activeTypeFilters && expanded !== expand) setLayerExpanded(id, expand)
                    else {
                      const parent = expand ? undefined : editor.parentMap(s.doc).get(id)
                      const next = expand ? rows[(rowIndex.get(id) ?? -1) + 1] : (parent ? rows[rowIndex.get(parent) ?? -1] : undefined)
                      if (next && (!expand || next.depth > depth)) choose(next.id, false, false, true)
                    }
                  }
                  if (e.key === 'F2') {
                    if (devMode || editor.readOnly) return
                    e.preventDefault(); e.stopPropagation()
                    if (selected && s.selection.length > 1) void dispatchEditorCommand(editor, 'rename')
                    else if (isInstanceSublayer(editor.state.doc, id, editor.parentMap())) editor.notify('实例内容由主组件派生：右键“分离实例”后即可编辑子元素', { key: 'instanceDetachHint' })
                    else if (commitPendingEdits(editor) && (uiMode !== 'sketch' || allowSketchLayerRename(editor,[id]))) setRenaming(id)
                  }
                  if (uiMode === 'figma' && plainKey && e.key === 'Enter' && n.children.length && selected && s.selection.length === 1) {
                    e.preventDefault(); e.stopPropagation()
                    const childIds = n.children.filter(childId => !!projectedNode(s.doc, childId))
                    if (!e.repeat && childIds.length && commitPendingEdits(editor)) {
                      editor.select(childIds)
                      editor.requestReveal(editor.state.selection)
                      selectionAnchor.current = id
                      setFocused(childIds[0])
                      if (!expanded && !layerQuery.trim() && !activeTypeFilters) setLayerExpanded(id, true)
                      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-testid="layer-${childIds[0]}"]`)?.focus())
                    }
                    return
                  }
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    choose(id, e.shiftKey, e.key === ' ' || e.metaKey || e.ctrlKey, true)
                  }
                }}
                data-search-context={rows[start + offset]?.context || undefined}
                data-testid={`layer-${id}`}
                data-hovered={editor.state.hover === id || checkHighlight?.has(id) ? 'true' : 'false'}
                data-drop-position={drop?.id === id ? drop.position : undefined}
                data-dragging={dragRow === id ? 'true' : undefined}
                onPointerEnter={() => editor.hoverLayer(id, 'layers')}
                onPointerLeave={() => editor.hoverLayer(null, 'layers')}
                className={`layer-row ${selected ? 'selected' : ''} ${shownHidden ? 'hidden-layer' : ''} ${inheritedLocked ? 'inherited-lock' : ''}`}
                data-inherited-lock={inheritedLocked || undefined}
                data-inherited-hidden={inheritedHidden || undefined}
                style={{
                  position: 'absolute',
                  transform: `translate3d(0, ${(start + offset) * rowHeight}px, 0)`,
                  top: 0,
                  height: rowHeight,
                  left: 0,
                  right: 0,
                  paddingLeft: padLeft,
                  ['--layer-indent' as string]: `${padLeft}px`,
                  boxShadow: drop?.id === id && (drop.position === 'inside' || drop.position === 'union') ? 'inset 0 0 0 2px var(--workspace-accent)' : undefined,
                  // The gap under an expanded container draws the child-level
                  // insertion line indented one step past its header row.
                  backgroundImage: firstChildDrop ? 'linear-gradient(var(--workspace-accent), var(--workspace-accent))' : undefined,
                  backgroundRepeat: firstChildDrop ? 'no-repeat' : undefined,
                  backgroundSize: firstChildDrop ? `calc(100% - ${childLineIndent}px) 2px` : undefined,
                  backgroundPosition: firstChildDrop ? `${childLineIndent}px 100%` : undefined,
                }}
                data-sketch-container={uiMode === 'sketch' && (n.kind === 'section' || n.kind === 'frame') || undefined}
                data-sketch-variant-set={sketchSet || undefined}
                data-figma-component={figmaComponent || undefined}
                data-layer-boolean={n.booleanOperation}
                data-mask-role={n.mask ? 'mask' : undefined}
                data-mask-crop={crop ? 'up' : undefined}
                data-mask-id={crop?.maskId}
                data-slice-role={n.kind === 'slice' ? 'slice' : undefined}
                data-sketch-template={uiMode === 'sketch' && n.sketchTemplate || undefined}
                aria-description={sketchSet ? (locale==='en'?'Variant Set':'变体集') : uiMode==='sketch' && n.sketchTemplate
                  ? (n.graphic ? (locale==='en'?'Graphic Template':'图形模板') : (locale==='en'?'Frame Template':'画框模板')) : undefined}
                data-layer-id={id}
                onPointerDown={event => {
                  if (devMode || event.button !== 0 || (event.target as Element).closest('button,input,textarea,select,[data-layer-drag-export]') || renaming || !commitPendingEdits(editor) || editor.interactionActive) return
                  releaseNativeDrag()
                  if (uiMode === 'sketch' && (event.altKey || optionActiveRef.current)) {
                    nativeDragRow.current = event.currentTarget
                    event.currentTarget.draggable = true
                    return
                  }
                  const selected = editor.state.selection.includes(id)
                  dragged.current = { session: editor.sessionGeneration, page: editor.state.page, document: editor.state.doc.id,
                    ids: orderedLayerRoots(editor.state.doc, editor.state.page, layerReorderIds(id)), revision: editor.state.version,
                    pageSelection: selected ? [...editor.state.selection] : [id],
                    focusSelection: [...editor.state.selection] }
                  const fromName = uiMode === 'sketch' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey &&
                    (event.target as Element).closest('.layer-name:not(.layer-rename)')
                  const capture = list.current ?? event.currentTarget
                  lastPointerPos.current = { clientX: event.clientX, clientY: event.clientY }
                  pointerDrag.current = { pointer: event.pointerId, target: capture, x: event.clientX, y: event.clientY, id, moved: false,
                    ...(fromName ? {range:{initial:[...editor.state.selection],rows:rowIds}} : {}) }
                }}
                onDragStart={(e) => {
                  if (devMode || renaming || !commitPendingEdits(editor)) { e.preventDefault(); return }
                  if (pointerDrag.current && !(uiMode === 'sketch' && (e.altKey || optionActiveRef.current))) { e.preventDefault(); return }
                  const focusSelection = [...editor.state.selection]
                  if (!editor.state.selection.includes(id)) editor.select([id])
                  const rootIds = orderedLayerRoots(editor.state.doc, editor.state.page, layerReorderIds(id))
                  // Sketch external drag-out (#3145): ⌥ drag exports PDF; dragging an
                  // exportable layer with native desktop drag support exports presets as PNG.
                  if (uiMode === 'sketch' && (e.altKey || optionActiveRef.current)) {
                    e.preventDefault()
                    dragged.current = null
                    setDragRow(null)
                    setDragFocusSelection(null)
                    void startLayerDragOut(editor, rootIds, { pdf: true, figmaMode: false, dataTransfer: e.dataTransfer }).catch(error => {
                      editor.notify(error instanceof Error ? error.message : String(error))
                    })
                    return
                  }
                  if (uiMode === 'sketch' && !!n.exportSettings?.length && desktopBridge()?.startExportDrag && !e.shiftKey) {
                    e.preventDefault()
                    dragged.current = null
                    setDragRow(null)
                    setDragFocusSelection(null)
                    void startLayerDragOut(editor, rootIds, { pdf: false, figmaMode: false, dataTransfer: e.dataTransfer }).catch(error => {
                      editor.notify(error instanceof Error ? error.message : String(error))
                    })
                    return
                  }
                  dragged.current = { session: editor.sessionGeneration, page: editor.state.page, document: editor.state.doc.id, ids: rootIds, focusSelection }
                  setDragFocusSelection(focusSelection)
                  setDragRow(id)
                  e.dataTransfer.setData('application/x-forma-layer', id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragEnd={() => { releaseNativeDrag(); dragged.current = null; setDrop(null); setDragRow(null); setDragFocusSelection(null) }}
                onDragOver={(event) => {
                  const bounds = event.currentTarget.getBoundingClientRect()
                  const fraction = Math.max(0, Math.min(1, (event.clientY - bounds.top) / Math.max(1, bounds.height)))
                  const position = rowDropPosition(id, n, fraction, visibleExpanded, dragged.current?.ids ?? [])
                  event.preventDefault(); event.stopPropagation()
                  if (position !== 'union' && !dropPlan(id, position)) { event.dataTransfer.dropEffect = 'none'; setDrop(null); return }
                  event.dataTransfer.dropEffect = 'move'; setDrop({ id, position })
                }}
                onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null) }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (devMode || !commitPendingEdits(editor)) return
                  const source = e.dataTransfer.getData('application/x-forma-layer'), payload = dragged.current
                  const bounds = e.currentTarget.getBoundingClientRect()
                  const fraction = Math.max(0, Math.min(1, (e.clientY - bounds.top) / Math.max(1, bounds.height)))
                  const position = rowDropPosition(id, n, fraction, visibleExpanded, payload?.ids ?? [])
                  const plan = position === 'union' ? undefined : dropPlan(id, position)
                  if (source && payload && position === 'union') applySketchUnionDrop(payload.ids, id)
                  else if (source && payload && plan) editor.reparentMany(orderedLayerRootsForTarget(editor.state.doc, editor.state.page, payload.ids, plan.parent, usesFigmaLayerFlow(editor.state.doc, uiMode === 'figma')), plan.parent, plan.before)
                  else if (payload && !plan) notifyLockedDrag(payload.ids)
                  dragged.current = null; setDrop(null); setDragRow(null); setDragFocusSelection(null)
                }}
                onClick={(e) => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); return }; choose(id, e.shiftKey, e.metaKey || e.ctrlKey) }}
                onDoubleClick={event => {
                  if (suppressClick.current || editor.interactionActive || editor.state.busy) return
                  // Pointer capture retargets clicks to the row after release.
                  // Recover the actual icon or name under the pointer. Rename
                  // works in both layouts; the type icon zooms to its layer.
                  const hitArea = '[data-layer-type-icon], .layer-name:not(.layer-rename)'
                  const hit = (event.target as Element).closest(hitArea) ??
                    document.elementFromPoint?.(event.clientX, event.clientY)?.closest(hitArea)
                  if (!hit || !event.currentTarget.contains(hit)) return
                  event.stopPropagation()
                  if (!hit.hasAttribute('data-layer-type-icon')) {
                    if (devMode || editor.readOnly) return
                    if (isInstanceSublayer(editor.state.doc, id, editor.parentMap())) { editor.notify('实例内容由主组件派生：右键“分离实例”后即可编辑子元素', { key: 'instanceDetachHint' }); return }
                    if (commitPendingEdits(editor) && (uiMode !== 'sketch' || allowSketchLayerRename(editor,[id]))) setRenaming(id)
                    return
                  }
                  zoomToLayer(id)
                }}
                onContextMenu={event => {
                  // Let the shared editable text menu own right-clicks inside inline rename.
                  if ((event.target as Element | null)?.closest?.('.layer-rename input')) return
                  event.preventDefault(); event.stopPropagation()
                  if (!commitPendingEdits(editor) || editor.interactionActive) return
                  if (!editor.state.selection.includes(id)) editor.select([id])
                  setEmptyContext(null)
                  setContext({ x: event.clientX, y: event.clientY, id })
                }}
              >
                <button
                  type="button"
                  className="disclosure"
                  aria-label={`${visibleExpanded ? text.collapseLayer : text.expandLayer} ${n.name}`}
                  disabled={!n.children.length || !!layerQuery.trim() || activeTypeFilters}
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!n.children.length || !!layerQuery.trim() || activeTypeFilters) return
                    setLayerExpanded(id, !expanded, e.altKey)
                  }}
                >
                  {n.children.length && !activeTypeFilters ? (
                    !visibleExpanded ? (
                      <ChevronRight size={12} />
                    ) : (
                      <ChevronDown size={12} />
                    )
                  ) : null}
                </button>
                <LayerHoverAttribute editor={editor} id={id} checkHighlight={checkHighlight} />
                {uiMode === 'sketch' ? <DrawLayerThumbnail layer={n} glyph={glyph} iconKind={iconKind}
                  sketchGlyph={overlayFrame ? 'overlay' : startFrame ? 'start' : smartGlyph ?? sketchLayerGlyph(n) ?? undefined} sketchAspect={n.height > 0 ? n.width / n.height : 1}
                  title={overlayFrame ? (enLocale ? 'Overlay Frame' : '浮层画框') : startFrame ? (enLocale ? 'Start Point' : '起点') : booleanOperationTitle(n.booleanOperation, locale)}
                  iconSize={13}
                  iconColor={n.component || n.instance || n.componentSet || sketchSet ? 'var(--figma-component-purple, #9747ff)' : undefined}
                  iconFill={n.component ? 'currentColor' : 'none'} /> :
                drawThumbnails ? <DrawLayerThumbnail layer={n} glyph={glyph} iconKind={iconKind} iconSize={13} title={booleanOperationTitle(n.booleanOperation, locale)} /> : <span className="layer-glyph-wrap" title={booleanOperationTitle(n.booleanOperation, locale)}><Icon
                  data-layer-type-icon=""
                  data-layer-icon-kind={iconKind}
                  data-layer-boolean={n.booleanOperation}
                  size={14}
                  color={figmaComponent ? 'var(--figma-component-purple, #9747ff)' : (n.component || n.instance || n.componentSet || sketchSet ? 'var(--workspace-accent)' : undefined)}
                  fill={n.component ? 'currentColor' : 'none'}
                /></span>}
                {overlayFrame && <span className="layer-start-badge layer-overlay-badge" data-layer-overlay-badge="" data-testid="layer-overlay-badge" role="img" title={enLocale ? 'Overlay Frame' : '浮层画框'} aria-label={enLocale ? 'Overlay Frame' : '浮层画框'}>
                  <SketchIcon name="overlay" size={10} />
                </span>}
                {startFrame && <span className="layer-start-badge" data-layer-start-badge="" data-sketch-start-badge="true"
                  data-testid="layer-start-badge" role="img" title={enLocale ? 'Start Point' : '起点'}
                  aria-label={enLocale ? 'Start Point' : '起点'}>
                  <svg viewBox="0 0 8 8" width="8" height="8" aria-hidden="true"><path d="M2 1.1v5.8L6.6 4z" fill="currentColor" /></svg>
                </span>}
                {crop && <span className="mask-crop-arrow" data-testid="mask-crop-arrow" title={locale === 'en' ? 'Clipped by the mask below' : '受下方蒙版裁切'} aria-hidden="true">↑</span>}
                {!devMode && renaming === id ? <span className="layer-name layer-rename" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { setRenaming(null); restoreFocusAfterRename(id) } else if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); renameAdjacentLayer(id, event.shiftKey ? -1 : 1) } }}
                  onBlur={(event) => {
                    const finishRename = () => {
                      if (commitPendingEdits(editor)) { setRenaming(null); restoreFocusAfterRename(id) }
                    }
                    if (deferBlurForEditableContextMenu(event, finishRename)) return
                    if (!event.currentTarget.contains(event.relatedTarget as Node)) finishRename()
                  }}>
                  <DraftInput key={`${editor.sessionGeneration}:${id}`} editor={editor} aria-label={text.renameLayer} autoFocus value={n.name}
                    selectOnMount revertOnInvalid
                    normalize={(value) => value.trim()} validate={(value) => !!value && !hasControlCharacters(value)}
                    onCommit={(value) => {
                      if (devMode) { setRenaming(null); return }
                      if (!isInstanceSublayer(editor.state.doc, id, editor.parentMap())) {
                        editor.update([id], (target, draft) => { target.name = value; syncVariantPropertiesFromName(draft, id) }, '重命名图层')
                      }
                      setRenaming(null); restoreFocusAfterRename(id)
                    }} />
                </span> : <span className="layer-name" title={n.name}>
                  {n.mask ? '◐ ' : ''}
                  {renderHighlightedLayerName(n.name, layerQuery, loweredLayerName(n))}
                  {explicitVariableModeLabel(effectiveNodeVariableModes(n)) &&
                    <span className="layer-mode-badge">{explicitVariableModeLabel(effectiveNodeVariableModes(n))}</span>}
                </span>}
                {uiMode === 'sketch' && <LayerLocateButton editor={editor} id={id} optionStore={optionStore} locale={locale} onLocate={locateLayer} />}
                {uiMode === 'sketch' && !!n.exportSettings?.length && !devMode && !renaming && (
                  <span
                    role="button"
                    tabIndex={-1}
                    draggable
                    data-layer-drag-export=""
                    className="layer-drag-export-handle"
                    title={platformModifierText(locale === 'en' ? 'Drag to export (hold ⌥ for PDF)' : '拖出导出文件（按住 ⌥ 拖出 PDF）', shortcutPlatform())}
                    aria-label={locale === 'en' ? `Drag ${n.name} to export` : `拖出导出 ${n.name}`}
                    onPointerDown={event => event.stopPropagation()}
                    onClick={event => event.stopPropagation()}
                    onDragStart={event => {
                      event.stopPropagation()
                      event.preventDefault()
                      if (!commitPendingEdits(editor)) return
                      if (!editor.state.selection.includes(id)) editor.select([id])
                      const rootIds = orderedLayerRoots(editor.state.doc, editor.state.page, layerReorderIds(id))
                      void startLayerDragOut(editor, rootIds, {
                        pdf: event.altKey || optionActiveRef.current,
                        figmaMode: false,
                        dataTransfer: event.dataTransfer,
                      }).catch(error => {
                        editor.notify(error instanceof Error ? error.message : String(error))
                      })
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <path d="M8 2v8M5 5l3-3 3 3M3 11v2.5h10V11" />
                    </svg>
                  </span>
                )}
                {!devMode && renaming !== id && (
                  <LayerBooleanOperandBadge
                    editor={editor}
                    doc={s.doc}
                    nodeId={id}
                    parents={layerParents}
                    disabled={s.busy || editor.interactionActive || shownLocked}
                  />
                )}
                <span className="layer-actions">
                  <button
                    type="button"
                    data-layer-toggle="lock"
                    title={inheritedLocked ? (locale === 'en' ? 'Locked by a parent' : '父级已锁定') : ownLocked ? text.unlockLayer : text.lockLayer}
                    aria-label={inheritedLocked ? (locale === 'en' ? 'Locked by a parent' : '父级已锁定') : ownLocked ? text.unlockLayer : text.lockLayer}
                    aria-pressed={shownLocked}
                    onDoubleClick={(event) => event.stopPropagation()}
                    className={shownLocked ? 'always' : ''}
                    onClick={(event) => activateLayerToggle(event, id, 'locked')}
                    onKeyDown={keepToggleActivationOnButton}
                    onPointerDown={(event) => beginSweep(event, id, 'locked')}
                  >
                    {shownLocked ? <Lock size={12} /> : <Unlock size={12} />}
                  </button>
                  <button
                    type="button"
                    data-layer-toggle="visible"
                    title={ownVisible ? text.hideLayer : text.showLayer}
                    aria-label={ownVisible ? text.hideLayer : text.showLayer}
                    aria-pressed={!ownVisible}
                    onDoubleClick={(event) => event.stopPropagation()}
                    className={!ownVisible ? 'always' : ''}
                    onClick={(event) => activateLayerToggle(event, id, 'visible')}
                    onKeyDown={keepToggleActivationOnButton}
                    onPointerDown={(event) => beginSweep(event, id, 'visible')}
                  >
                    {ownVisible ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                </span>
              </div>
            )
          })})()}
        </div>
        {zeroMatch && <div className="layers-empty-state" data-testid="layers-empty-state" role="status">
          {text.findEmpty}
        </div>}
      </div>}
      </div>
      {uiMode === 'sketch' && sketchBreadcrumb.length > 0 && <nav
        className="sketch-layer-breadcrumb"
        data-testid="sketch-layer-breadcrumb"
        aria-label={enLocale ? 'Layer path' : '图层路径'}
        title={sketchBreadcrumb.map(item => item.name).join(' / ')}
      >
        {sketchBreadcrumb.map((item, index) => <Fragment key={item.id}>
          {index > 0 && <span className="sketch-layer-breadcrumb-sep" aria-hidden="true">/</span>}
          <button type="button" data-layer-path-id={item.id} aria-current={index === sketchBreadcrumb.length - 1 ? 'true' : undefined}
            title={enLocale ? `Select ${item.name}` : `选择 ${item.name}`}
            onClick={() => { if (index !== sketchBreadcrumb.length - 1) choose(item.id) }}>{item.name}</button>
        </Fragment>)}
      </nav>}
      {uiMode === 'sketch' && relatedOnly && s.selection.length > 0 && <div className="sketch-focus-status" data-testid="sketch-focus-status" role="status">
        <SketchIcon name="focus" size={12} />
        <span>{enLocale ? 'Focus Mode' : '聚焦模式'}{sketchBreadcrumb.length > 1 ? ` · ${sketchBreadcrumb[sketchBreadcrumb.length - 2].name}` : ''}</span>
        <button type="button" aria-label={enLocale ? 'Turn off Focus Mode' : '关闭聚焦模式'} onClick={() => setRelatedOnly(false)}>
          {enLocale ? 'Show all' : '显示全部'}
        </button>
      </div>}
      {uiMode === 'sketch' && <div className="sketch-layer-search" role="search" aria-label={text.searchLayers}
        data-find-active={findOpen || undefined} aria-disabled={findOpen || undefined}>
        <div className="layer-search">
          <details ref={filterDetailsRef} className="sketch-layer-filters" onToggle={event => {
            if (findOpen) {
              event.currentTarget.open = false
              setFilterPopoverOpen(false)
              return
            }
            setFilterPopoverOpen(event.currentTarget.open)
          }} onBlur={event => {
            // Clicking the popover's own padding blurs to the document body.
            // Keep it open while the pointer is still over the control.
            if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) {
              event.currentTarget.open = false
              setFilterPopoverOpen(false)
            }
          }} onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.open = false
            setFilterPopoverOpen(false)
            event.currentTarget.querySelector('summary')?.focus()
          }}>
            <summary aria-label={filterLabel} title={filterLabel} data-active={activeTypeFilters || undefined}
              aria-disabled={findOpen || undefined} onClick={event => { if (findOpen) event.preventDefault() }}>
              <ListFilter size={14} />
            </summary>
            <div className="sketch-layer-filter-options" role="group" aria-label={filterLabel}>
              {SKETCH_PRIMARY_LAYER_FILTERS.map(([key, zh, en]) => <button key={key} type="button" disabled={findOpen}
                className="sketch-layer-filter-pill" data-layer-filter={key} aria-pressed={typeFilters.has(key)}
                onClick={event => {
                  event.currentTarget.focus({ preventScroll: true })
                  setTypeFilters(previous => {
                    const next = new Set(previous)
                    if (next.has(key)) next.delete(key)
                    else next.add(key)
                    return next
                  })
                  setScroll(0)
                  if (list.current) list.current.scrollTop = 0
                }}>{sketchFilterIcon(key)}<span>{({ 'zh-CN': zh, en })[locale]}</span></button>)}
              <div className="sketch-layer-filter-separator" role="separator" />
              {SKETCH_EXTRA_LAYER_FILTERS.map(([key, zh, en]) => <button key={key} type="button" disabled={findOpen}
                className="sketch-layer-filter-pill" data-layer-filter={key} aria-pressed={typeFilters.has(key)}
                onClick={event => {
                  event.currentTarget.focus({ preventScroll: true })
                  setTypeFilters(previous => {
                    const next = new Set(previous)
                    if (next.has(key)) next.delete(key)
                    else next.add(key)
                    return next
                  })
                  setScroll(0)
                  if (list.current) list.current.scrollTop = 0
                }}>{sketchFilterIcon(key)}<span>{({ 'zh-CN': zh, en })[locale]}</span></button>)}
            </div>
          </details>
          <input ref={searchField} data-sketch-layer-search="" aria-label={text.searchLayers} aria-keyshortcuts={formatAriaKeyShortcuts('Mod+Alt+F', shortcutPlatform())} placeholder={locale === 'en' ? 'Search layers…' : '搜索图层…'} value={search} disabled={findOpen}
            onChange={event => {
              setSearch(event.target.value); setScroll(0)
              if (list.current) list.current.scrollTop = 0
            }}
            onKeyDown={layerSearchKeyDown} />
          {(activeTypeFilters || !!search) && <button type="button" className="sketch-layer-filter-clear"
            data-testid="clear-layer-filters" disabled={findOpen} aria-label={clearLabel} title={clearLabel} onClick={() => {
              setSearch('')
              setTypeFilters(new Set())
              setScroll(0)
              if (list.current) list.current.scrollTop = 0
              searchField.current?.focus()
            }}>×</button>}
        </div>
        <button type="button" className="sketch-focus-list" aria-label={relatedLabel} aria-pressed={relatedOnly}
          aria-keyshortcuts={relatedShortcutAria} title={relatedLabel + ` (${relatedShortcutHint})`} disabled={findOpen || s.busy}
          onClick={() => setRelatedOnly(value => !value)}><SketchIcon name="focus" size={16}/></button>
      </div>}
      {context && projectedNode(s.doc, context.id) && <CanvasContextMenu editor={editor} x={context.x} y={context.y}
        origin="layers" worldPoint={editor.selectionBounds()} onClose={() => setContext(null)}
        onCollapseLayers={collapseAllLayers}
        onExpandAllLayers={expandAllLayers}
        onCollapseOtherLayers={() => collapseOtherLayers(context.id)} />}
      {emptyContext && (() => {
        const readOnlyPage = editor.readOnly || isProtectedPage(s.doc, s.page)
        return <ActionContextMenu className="layers-empty-menu" point={emptyContext}
          label={locale === 'en' ? 'Layers panel' : '图层面板'} onClose={() => setEmptyContext(null)}>
          {uiMode === 'sketch' && <>
            <button type="button" role="menuitem" data-menu-command="new-frame"
              disabled={s.busy || editor.interactionActive || readOnlyPage}
              onClick={() => { if (readOnlyPage) return; setEmptyContext(null); createNewSketchFrameFromLayers(editor, locale) }}>
              {sketchContextLabel('new-frame', locale)}
            </button>
            <div role="separator" />
          </>}
          <button type="button" role="menuitem" data-menu-command="paste" disabled={s.busy || editor.interactionActive || readOnlyPage}
            onClick={() => { if (readOnlyPage) return; setEmptyContext(null); void dispatchEditorCommand(editor, 'paste') }}>
            {locale === 'en' ? 'Paste' : '粘贴'}
          </button>
          <button type="button" role="menuitem" data-menu-command="select-all"
            disabled={s.busy || editor.interactionActive || !(s.doc.pages.find(p => p.id === s.page)?.children.length)}
            onClick={() => { setEmptyContext(null); void dispatchEditorCommand(editor, 'select-all') }}>
            {locale === 'en' ? 'Select all' : '全选'}
          </button>
          <div role="separator" />
          <button type="button" role="menuitem" data-menu-command="expand-all-layers"
            onClick={() => { setEmptyContext(null); expandAllLayers() }}>
            {locale === 'en' ? 'Expand all' : '展开全部'}
          </button>
          <button type="button" role="menuitem" data-menu-command="collapse-all-layers"
            onClick={() => { setEmptyContext(null); collapseAllLayers() }}>
            {locale === 'en' ? 'Collapse all' : '折叠全部'}
          </button>
        </ActionContextMenu>
      })()}
    </aside>
  )
}
export const MemoizedLayers = memo(Layers)

function ReadyForDevelopment({ editor, document, page, locale }: {
  editor: Editor; document: DesignDocument; page: string; locale: string
}) {
  const en = locale === 'en'
  const items = useMemo(() => {
    const marked = readyForDevelopment(document)
    if (!marked.length) return []
    const parents = editor.parentMap(document)
    return marked.map(node => {
      const ownerId = pageOfNode(document, node.id, parents)
      return { node, owner: document.pages.find(entry => entry.id === ownerId) }
    })
  }, [document, editor])
  const open = (id: string) => {
    if (editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) return
    const owner = pageOfNode(editor.state.doc, id, editor.parentMap())
    if (!owner || !projectedNode(editor.state.doc, id)) return
    if (owner !== editor.state.page && !editor.switchPage(owner)) return
    if (projectedNode(editor.state.doc, id)) {
      editor.select([id])
      editor.requestReveal([id])
    }
  }
  return <section className="ready-for-development" aria-label={en ? 'Ready for development' : '待开发'} data-testid="ready-for-development">
    <h2>{en ? 'Ready for development' : '待开发'}</h2>
    {items.length ? <ul>
      {items.map(({ node: item, owner }) => {
        const elsewhere = owner?.id !== page ? owner?.name : undefined
        const status = item.devStatus === 'completed' ? (en ? 'Completed' : '已完成') : (en ? 'Ready for dev' : '待开发')
        return <li key={item.id}>
          <button type="button" aria-current={editor.state.selection.length === 1 && editor.state.selection[0] === item.id ? 'true' : undefined}
            onClick={() => open(item.id)}>
            <span>{elsewhere ? `${item.name} · ${elsewhere}` : item.name}</span>
            <span>{status}</span>
          </button>
        </li>
      })}
    </ul> : <p>{en ? 'No layers are marked ready for development.' : '没有标为待开发的图层。'}</p>}
  </section>
}
