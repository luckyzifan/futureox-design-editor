import { variantActionLabels } from './variant-action-labels'
import { SketchSelect } from './SketchSelect'
import { usePropertyText, propertyLayerCount, blendModeLabel, booleanOperationLabel } from './property-interface-messages'
import { lockedInHierarchy, scene, type SceneEntry } from './geometry'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { figmaPositionOffset, sketchFrameDistance } from './sketch-frame-distance'
import { FontManagementPanel } from './FontManagementPanel'
import { FigmaFontPicker, useHostLocalFonts, type ResolvedFontSelection } from './FigmaFontPicker'
import { FontFaceOptions } from './FontFaceOptions'
import { applySelectionFont } from './font-management'
import { unmatchedSourceFontRequests } from './font-matching'
import { resolveListedFace } from './font-catalog'
import { installAndApplyImportedFonts, parseImportedFontFiles } from './font-file-import'
import { ImportOwner, importStep } from './import-ownership'
import { isBundledCjkTypeface, isBundledTypeface, loadBundledCjkTypeface, loadBundledTypeface } from './bundled-import-fonts'
import { MultiStylePanel } from './MultiStylePanel'
import { SketchMultiLayerStylePicker, SketchMultiTextStylePicker } from './SketchMultiLayerStylePicker'
import { FigmaMultiSharedStylePicker } from './FigmaSharedStylePicker'
import { beginSharedStyleEdit, detachEditedSharedStyles } from './inspector-style-edit'
import { pruneInvalidIndexedBindings } from './paint-row-clipboard'
import { clearNodeBindings } from './node-binding-cleanup'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { ScaleInspector } from './ScaleInspector'
import { AppSelect } from './AppSelect'
import { smartSelection, smartSpacing, type SmartSelection } from './smart-selection'
import { AlignmentControls, FlipControls } from './AlignmentControls'
import { propertyUnitReader, styleUnitDescription, type PropertyUnitReader } from './property-units'
import { propertyExpression } from './numeric-expression'
import { ActionContextMenu } from './ActionContextMenu'
import { DesignStatusToggle } from './DesignStatusToggle'
import { MultiEditVariantsButton } from './MultiEditVariantsButton'
import { multiEditVariantsLabel, multiEditVariantsStatus } from './multi-edit-variants'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import type { CommittedEditReceipt, Editor } from './engine'
import { type DesignDocument, type DesignNode, type NodeBlend, type TextStyle, blendModes } from './model'
import { applyWholeTextStyle, setWholeTextFontSize } from './text'
import { commonValue, resizeNodeDimension, selectionMetric, setNodePosition, type SelectionMetric } from './selection-properties'
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { createPortal } from 'react-dom'
import { clampAnchoredMenu } from './anchored-menu'
import { bodyPortalScale } from './menu-placement-scale'
import { sketchAnchorPosition, sketchAnchorSize, sketchNumericAnchor } from './sketch-numeric-anchor'
import { selectionParentBounds, selectionLocalBounds, rotateNode, rotateNodeAroundWorld } from './canvas-view'
import { repinSelectionPivot, selectionPivotWorld } from './selection-pivot'
import { formatAngleDegrees } from './selection-handles'
import { nodeDegreesForPanelAngle, panelRotationDegrees, nodeFlipVertical } from './rotation-field'
import { MixedNumberField } from './MixedNumberField'
import { TextSizingControls } from './TextSizingControls'
import { hasMultiSelectionLayoutControls, MultiSelectionConstraintsControls, MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { useInterfacePreferences } from './interface-preference'
import { sketchVariantChoices, toggleVariantValues, variantAxisOrder, variantMembers } from './sketch-variants'
import { canAutoPinChild } from './layout-constraints'
import { commitPendingEdits } from './pending-edits'
import { useSketchStyleOptions } from './StylePropertyRow'
import { SketchSourceOverrideSettings } from './SketchSourceOverrideSettings'
import { isEffectivelyLocked } from './layer-lock'
import { disabledOverrideFields } from './disabled-override-fields'
import { definitionOwner, family, instanceHasChanges, resetInstance, switchVariant as switchComponentVariant } from './components'
import { sketchComponentAction, sketchComponentActionLabel } from './sketch-variants'
import { dispatchEditorCommand } from './editor-commands'
import { internalPageIds } from './fig-document'
import { sketchSelectionCommands } from './canvas-menu-model'
import { MultiSelectionCornerControls, MultiSelectionPrimitiveFields } from './MultiSelectionShapeControls'
import { ChevronDown, Component as ComponentGlyph, Contrast, Crosshair, Eye, EyeOff, LayoutTemplate, Link2, LockKeyhole, RotateCcw, RotateCw, SquaresUnite, Unlink2, UnlockKeyhole } from 'lucide-react'
import { LayerVariableModes } from './LayerVariableModes'
import { selectionFillRuleState, setSelectionFillRule, type VectorFillRule } from './vector-fill-rule'
import { editMultiEditText, isMultiFrameSelection } from './multi-edit'
import { applyMultiInstanceDetach, applyMultiInstanceResetOverrides, applyMultiInstanceSwap } from './multi-instance'
import { canReduceImageSize, canRemoveImageBackground, canTrimImageTransparency } from './sketch-image-commands'
import { applySketchFrameContentPatches } from './sketch-frame-resize'

/** Figma keeps one shared font family field and missing-font notice when every
 * selected text layer still points at the same face. Applying from the picker
 * commits once for the whole selection, so one undo restores all layers. */
function SharedTextFontControl({ editor, nodes, sketch }: { editor: Editor; nodes: DesignNode[]; sketch: boolean }) {
  const { locale, tr } = usePropertyText()
  const doc = useEditorPanelSlice(editor, panel => panel.doc, Object.is)
  const [imports] = useState(() => new ImportOwner())
  useEffect(() => { imports.activate(); return () => imports.dispose() }, [imports])
  const ids = nodes.map(node => node.id)
  const fontIds = new Set(nodes.map(node => node.textStyle?.fontId ?? 'default'))
  const fontId = fontIds.size === 1 ? [...fontIds][0] : undefined
  const weights = new Set(nodes.map(node => node.textStyle?.weight ?? 400))
  const italicSet = new Set(nodes.map(node => node.textRuns?.length
    ? node.textRuns.every(run => !!run.italic) : false))
  const requests = nodes.flatMap(node => unmatchedSourceFontRequests(doc, node))
  const localFonts = useHostLocalFonts(requests.some(request => !request.digest))
  const missing = [...new Set(requests
    .filter(request => request.digest || !resolveListedFace(request.name, localFonts))
    .map(request => request.name))]
  const apply = (selection: ResolvedFontSelection) => {
    imports.invalidate()
    const result = applySelectionFont(editor, ids, selection.fontId,
      { weight: selection.weight, italic: selection.italic, detachSharedStyle: !sketch, allowSharedOverride: sketch }, selection.resource)
    if (result.status === 'blocked' || result.status === 'rejected') editor.notify(result.message)
  }
  const selectFont = async (id: string) => {
    imports.invalidate()
    const options = { detachSharedStyle: !sketch, allowSharedOverride: sketch }
    if ((!isBundledTypeface(id) && !isBundledCjkTypeface(id)) || Object.hasOwn(editor.state.doc.fonts ?? {}, id)) {
      const result = applySelectionFont(editor, ids, id, options)
      if (result.status === 'blocked' || result.status === 'rejected') editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
      return
    }
    if (!commitPendingEdits(editor)) return
    const { page, selection } = editor.state
    const request = imports.begin(editor)
    try {
      const resource = await importStep(request, () => isBundledCjkTypeface(id)
        ? loadBundledCjkTypeface(id, request.signal) : loadBundledTypeface(id, request.signal))
      if (editor.state.page !== page || editor.state.selection !== selection) return
      const result = applySelectionFont(editor, ids, id, options, resource)
      if (result.status === 'blocked' || result.status === 'rejected') editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
    } catch (error) {
      if (request.isCurrent()) editor.notify(String(error), { key: 'operationFailedCanvasRetained', error: String(error) })
    } finally { request.finish() }
  }
  const importFiles = async (selectedFiles: FileList | File[]) => {
    const list = Array.from(selectedFiles)
    if (!list.length || !commitPendingEdits(editor)) return
    const request = imports.begin(editor)
    try {
      const faces = await parseImportedFontFiles(list, request, locale)
      if (!faces.length) return
      request.assertCurrent()
      const batch = installAndApplyImportedFonts(editor, ids, faces, {
        preferredWeight: weights.size === 1 ? [...weights][0] : 400,
      })
      if (batch.editResult && (batch.editResult.status === 'blocked' || batch.editResult.status === 'rejected')) {
        editor.notify(batch.editResult.message)
      }
    } catch (error) {
      if (request.isCurrent()) editor.notify(String(error))
    } finally { request.finish() }
  }
  return <>
    <FigmaFontPicker editor={editor} docFonts={doc.fonts} activeFontId={fontId ?? 'default'}
      mixed={fontId === undefined}
      activeWeight={weights.size === 1 ? [...weights][0] : 400}
      activeItalic={italicSet.size === 1 ? [...italicSet][0] : false}
      onSelectResolved={apply} onImportFiles={importFiles} />
    <SketchSelect aria-label={tr('文字字体')} data-layer-typeface tabIndex={-1} className="sr-only-typeface-select"
      value={fontId ?? 'default'} onChange={event => void selectFont(event.currentTarget.value)}>
      <FontFaceOptions fonts={doc.fonts} />
    </SketchSelect>
    {missing.length > 0 && <p role="status" aria-label={tr('原字体匹配状态')}>
      {tr('原字体未匹配：')}{missing.join('、')}{tr('。当前使用回退字体，可选择本机字体或导入字体替换。')}
    </p>}
  </>
}

/** Kinds that expose the shared corner-radius field. Hoisted so the selection
 * scan below does not rebuild the list once per selected layer per render. */
const ROUNDED_RADIUS_KINDS: ReadonlySet<string> = new Set(['rectangle', 'frame', 'section'])

const SKETCH_STYLE_HEADING = { en: 'Style', 'zh-CN': '样式' } as const
const SKETCH_NODE_KIND_TITLES: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  slice: ['切片', 'Slice'],
  frame: ['画框', 'Frame'],
  section: ['分区', 'Section'],
  group: ['编组', 'Group'],
  rectangle: ['矩形', 'Rectangle'],
  ellipse: ['椭圆', 'Ellipse'],
  polygon: ['多边形', 'Polygon'],
  star: ['星形', 'Star'],
  line: ['直线', 'Line'],
  vector: ['矢量', 'Vector'],
  text: ['文字', 'Text'],
  graphic: ['图形容器', 'Graphic'],
  connector: ['连接器', 'Connector'],
  componentSet: ['变体集', 'Variant Set'],
  component: ['组件', 'Component'],
  instance: ['实例', 'Instance'],
  boolean: ['形状结合', 'Combined Shape'],
}

function sketchMultiNodeTitleKey(node: DesignNode): string {
  if (node.componentSet) return 'componentSet'
  if (node.component) return 'component'
  if (node.instance) return 'instance'
  if (node.booleanOperation) return 'boolean'
  if (node.graphic) return 'graphic'
  if (node.connector) return 'connector'
  return node.kind
}

/** Fallback Sketch spacing model for unlocked, freely-positioned multi-selections
 * (for example two diagonally offset rectangles) that do not form an axis-aligned
 * row, column, or grid for `smartSelection`, keeping `[↔] [↕]` beside Tidy. */
function sketchFreeAxisSpacing(
  doc: DesignDocument,
  page: string,
  ids: readonly string[],
  publishedEntries?: readonly SceneEntry[],
): SmartSelection | null {
  if (ids.length < 2 || ids.length > 256 || isProtectedPage(doc, page)) return null
  const selected = new Set(ids)
  const entries = (publishedEntries ?? scene(doc, page)).filter(entry => selected.has(entry.id))
  const protectedScope = createProtectedNodeScope(doc)
  if (entries.length !== ids.length || entries.some(entry => {
    const node = doc.nodes[entry.id]
    const parent = doc.nodes[entry.parent]
    return !node || entry.locked || entry.ancestors.some(id => selected.has(id)) || node.instanceOrigin ||
      protectedNodeReason(doc, entry.id, protectedScope) !== null ||
      (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute)
  })) return null
  const boxes = Object.fromEntries(entries.map(entry => [entry.id, entry.bounds]))
  const buildAxis = (axis: 'x' | 'y') => {
    const cross = axis === 'x' ? 'y' : 'x'
    const length = axis === 'x' ? 'width' : 'height'
    const sorted = [...ids].sort((a, b) => boxes[a][axis] - boxes[b][axis] || boxes[a][cross] - boxes[b][cross])
    const tracks = sorted.map(id => ({ ids: [id], bounds: { ...boxes[id] } }))
    const gaps = tracks.slice(1).map((track, index) =>
      track.bounds[axis] - tracks[index].bounds[axis] - tracks[index].bounds[length])
    const even = gaps.length > 0 && gaps.every(value => Math.abs(value - gaps[0]) <= 0.02) ? gaps[0] : null
    const mean = gaps.length > 0 ? gaps.reduce((sum, value) => sum + value, 0) / gaps.length : 0
    return { tracks, gaps, gap: even ?? mean, uneven: even === null }
  }
  const xAxis = buildAxis('x')
  const yAxis = buildAxis('y')
  return {
    ids: [...ids],
    boxes,
    x: xAxis.tracks,
    y: yAxis.tracks,
    gapX: xAxis.gap,
    gapY: yAxis.gap,
    gapsX: xAxis.gaps,
    gapsY: yAxis.gaps,
    allowUnevenLine: true,
    ...(xAxis.uneven ? { unevenAxis: 'x' as const } : yAxis.uneven ? { unevenAxis: 'y' as const } : {}),
  }
}

export const MultiSelectionInspector = memo(function MultiSelectionInspector({ editor, nodes: selectedNodes }: { editor: Editor; nodes: DesignNode[] }) {
  const topSelection = new Set(editor.topSelection(true))
  const scopedNodes = selectedNodes.filter((node) => topSelection.has(node.id))
  const nodes = scopedNodes.length ? scopedNodes : selectedNodes
  const { locale, tr } = usePropertyText()
  const { uiMode, locale: uiLocale, sketchPreserveInstanceSize } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const removeStacks = useSketchStyleOptions(sketch)
  const en = locale === 'en'
  const [booleanMenu, setBooleanMenu] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const [componentMenu, setComponentMenu] = useState<{ x: number; y: number; trigger: HTMLButtonElement } | null>(null)
  const [instanceSwapQuery, setInstanceSwapQuery] = useState('')
  const multiEditReceiptRef = useRef<CommittedEditReceipt | null>(null)
  const booleanOpen = !!booleanMenu
  const booleanTriggerRef = useRef<HTMLButtonElement>(null)
  const booleanMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!booleanOpen) return
    const first = booleanMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (booleanMenuRef.current?.contains(target) || booleanTriggerRef.current?.contains(target)) return
      setBooleanMenu(null)
    }
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && booleanMenuRef.current?.contains(target)) return
      setBooleanMenu(null)
    }
    const close = () => setBooleanMenu(null)
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [booleanOpen])
  const live = useSyncExternalStore(editor.subscribeLiveRotation, () => editor.liveRotation)
  const liveGeometry = useSyncExternalStore(editor.subscribeLiveGeometry, () => {
    const geometry = editor.liveGeometry
    return geometry && editor.interactionActive && geometry.session === editor.sessionGeneration &&
      geometry.page === editor.state.page && geometry.documentId === editor.state.doc.id
      ? geometry : null
  })
  const selectionPivot = useSyncExternalStore(editor.subscribeSelectionPivot, () => editor.selectionPivot)
  const anglePivot = selectionPivot?.visible ? selectionPivotWorld(editor) : null
  const scaleTool = useEditorPanelSlice(editor, panel => panel.tool === 'scale')
  const baseDoc = editor.state.doc
  const basePage = editor.state.page
  const parents = editor.parentMap(baseDoc)
  const ids = useMemo(() => nodes.map((node) => node.id), [nodes])
  const liveNodes = liveGeometry
    ? nodes.map(node => {
      const patch = liveGeometry.patches[node.id]
      return patch ? {
        ...node,
        ...(patch.transform ? { transform: patch.transform } : {}),
        ...(patch.width !== undefined ? { width: patch.width } : {}),
        ...(patch.height !== undefined ? { height: patch.height } : {}),
      } : node
    })
    : nodes
  const geometryDocument = useMemo(() => {
    if (liveNodes === nodes || !liveGeometry) return baseDoc
    // Prototype delegation overlays only the K live-patched nodes in O(K)
    // instead of shallow-copying the full N-node dictionary on every 60fps drag frame.
    const overlayNodes = Object.create(baseDoc.nodes) as typeof baseDoc.nodes
    for (let i = 0; i < liveNodes.length; i++) {
      const liveNode = liveNodes[i]
      if (liveGeometry.patches[liveNode.id]) {
        Object.defineProperty(overlayNodes, liveNode.id, {
          value: liveNode,
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
    }
    return { ...baseDoc, nodes: overlayNodes }
  }, [baseDoc, liveGeometry, liveNodes, nodes])
  const readUnits = propertyUnitReader(geometryDocument, parents)
  const styleDescription = useMemo(
    () => styleUnitDescription(baseDoc, nodes.filter(n => n.kind === 'text' || n.strokes.length || n.effects.length).map(n => n.id), parents),
    [baseDoc, nodes, parents],
  )
  const update = (
    label: string,
    change: (node: DesignNode, units: PropertyUnitReader, draft: DesignDocument, source: DesignDocument) => void,
    targets = ids,
  ) => {
    // Read the current published snapshot when an edit commits, rather than
    // closing over the possibly older panel render or an evolving Immer draft.
    const source = editor.state.doc
    const units = propertyUnitReader(source)
    editor.updateProperties(targets, (node, draft) => {
      const styleEdit = sketch ? undefined : beginSharedStyleEdit(node)
      change(node, units, draft, source)
      if (styleEdit) detachEditedSharedStyles(node, styleEdit)
      pruneInvalidIndexedBindings(node)
    }, label)
  }
  // Use the same frame coordinates as the single-selection inspector.
  // A batch may contain layers under different translated groups.
  const positionOffset = (node: DesignNode, field: SelectionMetric, doc: typeof baseDoc, units: ReturnType<PropertyUnitReader> | undefined) => {
    if (!units || (field !== 'x' && field !== 'y')) return 0
    const map = doc === geometryDocument ? parents : editor.parentMap(doc)
    const distance = sketch ? sketchFrameDistance(doc, node.id, map) : undefined
    const offset = sketch
      ? (field === 'x' ? distance?.offsetX : distance?.offsetY) ?? 0
      : figmaPositionOffset(doc, node.id, map)[field]
    return offset * (field === 'x' ? units.parentX : units.parentY)
  }
  const resolveAnchor = (node: DesignNode, field: SelectionMetric, input: string, base: number,
    doc: typeof baseDoc, units: ReturnType<PropertyUnitReader>) => {
    if (!sketch || field === 'rotation' || field === 'opacity') return
    const suffix = sketchNumericAnchor(input, field)
    if (!suffix) return
    const map = doc === geometryDocument ? parents : editor.parentMap(doc)
    const parent = doc.nodes[map.get(node.id) ?? '']
    const flow = parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute
    const horizontal = field === 'x' || field === 'width'
    const scale = horizontal ? units.parentX : units.parentY
    const bounds = selectionParentBounds(doc, node.id)
    const variables = {
      w: selectionMetric(node, 'width', doc, units), h: selectionMetric(node, 'height', doc, units),
      x: (bounds.x + positionOffset(node, 'x', doc, units)) * units.parentX,
      y: (bounds.y + positionOffset(node, 'y', doc, units)) * units.parentY,
    }
    if (field === 'width' || field === 'height') {
      if (suffix.anchor && flow) throw Error('层叠布局控制该图层的位置')
      const parentSize = parent && (parent.kind === 'frame' || parent.kind === 'group') && !flow
        ? Math.max(parent[field], parent.kind === 'group' ? selectionLocalBounds(doc, parent.id)[field] : 0) * scale : undefined
      return { value: sketchAnchorSize(suffix.expression, base, parentSize, variables), anchor: suffix.anchor }
    }
    if (flow) throw Error('层叠布局控制该图层的位置')
    const edge = sketchFrameDistance(doc, node.id, map)
    if (!edge) throw Error('该图层没有可换算的画框坐标')
    const axis = horizontal ? 'width' : 'height'
    const value = sketchAnchorPosition(suffix.expression, suffix.anchor, base,
      doc.nodes[edge.frameId][axis] * scale, bounds[axis] * scale, variables)
    return { value, anchor: suffix.anchor }
  }
  const metric = (field: SelectionMetric, input: number | string) => {
    const beforeVersion = editor.state.version
    update('修改所选图层属性', (node, units, draft, source) => {
      const resolved = field === 'rotation' || field === 'opacity' ? undefined : units(node.id)
      const offset = positionOffset(node, field, source, resolved)
      const base = field === 'rotation'
        ? panelRotationDegrees(node.transform, uiMode, node.id)
        : selectionMetric(node, field, source, resolved) + offset
      const anchored = typeof input === 'string' && resolved ? resolveAnchor(node, field, input, base, source, resolved) : undefined
      const bounds = selectionParentBounds(source, node.id)
      const variables = resolved ? {
        w: selectionMetric(node, 'width', source, resolved), h: selectionMetric(node, 'height', source, resolved),
        x: (bounds.x + positionOffset(node, 'x', source, resolved)) * resolved.parentX,
        y: (bounds.y + positionOffset(node, 'y', source, resolved)) * resolved.parentY,
      } : undefined
      const value = anchored?.value ?? (typeof input === 'string' ? propertyExpression(input, base, field === 'opacity' ? 'percent' : field === 'rotation' ? 'angle' : 'length', variables) : input)
      if (field === 'x' || field === 'y') setNodePosition(node, field, value - offset, source, resolved)
      else if (field === 'rotation') {
        const flipV = nodeFlipVertical(node.transform, node.id)
        if (anglePivot) rotateNodeAroundWorld(source, node, nodeDegreesForPanelAngle(value, uiMode, flipV), anglePivot, editor.parentMap(source))
        else rotateNode(node, nodeDegreesForPanelAngle(value, uiMode, flipV), selectionLocalBounds(source, node.id))
      }
      else if (field === 'opacity') {
        clearNodeBindings(node, ['opacity'])
        node.opacity = Math.max(0, Math.min(1, value / 100))
      } else {
        clearNodeBindings(node, node.constrainProportions ? ['width', 'height'] : [field])
        const parent = sketch ? source.nodes[editor.parentMap(source).get(node.id) ?? ''] : undefined
        const pins = parent && canAutoPinChild(parent, node) ? node.constraints : undefined
        resizeNodeDimension(node, field, value, source, resolved, anchored?.anchor ?? pins)
        if (sketch) applySketchFrameContentPatches(source, draft, node)
      }
    })
    if (field === 'rotation' && selectionPivot?.visible && anglePivot) repinSelectionPivot(editor, anglePivot, editor.state.version !== beforeVersion)
  }
  const anyLocked = useMemo(() => nodes.some(node => isEffectivelyLocked(baseDoc, node.id, parents)), [baseDoc, nodes, parents])
  const allLocked = useMemo(() => nodes.length > 0 && nodes.every(node => isEffectivelyLocked(baseDoc, node.id, parents)), [baseDoc, nodes, parents])
  const structureDisabled = editor.state.busy || editor.interactionActive || anyLocked
  const selectedInstanceIds = useMemo(() => nodes.filter(node => !!node.instance && !node.instanceOrigin).map(node => node.id), [nodes])
  const resettableInstanceIds = useMemo(
    () => selectedInstanceIds.filter(id => !isEffectivelyLocked(baseDoc, id, parents) && instanceHasChanges(baseDoc, id)),
    [baseDoc, parents, selectedInstanceIds],
  )
  const canCombine = useMemo(() => sketchSelectionCommands(editor).canCombine, [editor, baseDoc, nodes, structureDisabled])
  useEffect(() => {
    if (!canCombine && booleanOpen) setBooleanMenu(null)
  }, [canCombine, booleanOpen])
  const showComponentOptions = nodes.length > 1 && editor.topSelection(true).length === nodes.length &&
    nodes.every(n => n.kind !== 'section' && !n.component && !n.componentSet && !n.instance && !n.instanceOrigin)
  const componentOptionsLabel = locale === 'en' ? 'Create component options' : '创建组件选项'
  const smart = useMemo(() => {
    if (anyLocked) return null
    const smartIds = editor.topSelection()
    return smartIds.length >= 2 && smartIds.length <= 256
      ? smartSelection(baseDoc, basePage, smartIds, editor.entries(), sketch)
      : null
  }, [anyLocked, baseDoc, basePage, editor, nodes, sketch])
  const sketchFallbackSpacing = useMemo(() => {
    if (!sketch || smart || anyLocked) return null
    return sketchFreeAxisSpacing(baseDoc, basePage, editor.topSelection(), editor.entries())
  }, [sketch, smart, anyLocked, baseDoc, basePage, editor, nodes])
  const spacingModel = smart ?? sketchFallbackSpacing
  const spacingBesideTidy = sketch && !!spacingModel
  const spacingFields = spacingModel && <div className="selection-spacing-fields field-grid">
    {(['x', 'y'] as const).filter(axis => spacingModel[axis].length > 1).map(axis => {
      const label = axis === 'x' ? '水平间距' : '垂直间距'
      const axisGaps = axis === 'x' ? spacingModel.gapsX : spacingModel.gapsY
      const axisBases = axisGaps?.length ? axisGaps : [axis === 'x' ? spacingModel.gapX : spacingModel.gapY]
      const axisUneven = axisGaps && axisGaps.length > 1
        ? !axisGaps.every(value => Math.abs(value - axisGaps[0]) <= 0.02)
        : spacingModel.unevenAxis === axis
      return <MixedNumberField key={axis} historyLabel={label} unit="length" diagnosticFamily={2}
        label={tr(label)} caption={axis === 'x' ? '↔' : '↕'} value={axisUneven ? undefined : axis === 'x' ? spacingModel.gapX : spacingModel.gapY}
        bases={axisBases}
        onChange={value => {
          const doc = editor.state.doc
          const map = editor.parentMap(doc)
          if (editor.state.selection.some(id => isEffectivelyLocked(doc, id, map))) return
          const topIds = editor.topSelection()
          const entries = editor.entries()
          const current = smartSelection(doc, editor.state.page, topIds, entries, sketch)
            ?? (sketch ? sketchFreeAxisSpacing(doc, editor.state.page, topIds, entries) : null)
          if (!current || current[axis].length < 2) return
          const patches = smartSpacing(doc, current, axis, value)
          editor.change('调整智能选区间距', draft => {
            for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
          })
        }} />
    })}
  </div>
  const sketchHeaderTitle = useMemo(() => {
    if (!sketch) return ''
    const commonKind = commonValue(nodes.map(sketchMultiNodeTitleKey))
    const entry = commonKind ? SKETCH_NODE_KIND_TITLES[commonKind] : undefined
    return entry ? entry[en ? 1 : 0] : propertyLayerCount(nodes.length, locale)
  }, [sketch, nodes, en, locale])
  const showSketchLayoutSection = sketch && hasMultiSelectionLayoutControls(baseDoc, nodes, parents, true)
  const blend = commonValue(nodes.map((node) => node.blend))
  const visible = commonValue(nodes.map((node) => node.visible)), locked = commonValue(nodes.map((node) => node.locked))
  const sketchLocked = sketch && nodes.some(node => lockedInHierarchy(editor.state.doc, node.id, editor.parentMap()))
  const styleLocked = sketch ? (anyLocked || sketchLocked) : allLocked
  const metricField = (field: SelectionMetric, label: string) => {
    const rotation = field === 'rotation', opacity = field === 'opacity'
    const dimension = field === 'width' || field === 'height'
    const liveOn = rotation && live && editor.interactionActive && live.session === editor.sessionGeneration &&
      live.page === editor.state.page && live.documentId === editor.state.doc.id
    const values = liveNodes.map(node => {
      const liveValue = liveOn ? live.textById[node.id] : undefined
      if (liveValue !== undefined) return Number(liveValue)
      if (rotation) return panelRotationDegrees(node.transform, uiMode, node.id)
      const units = opacity ? undefined : readUnits(node.id)
      return selectionMetric(node, field, geometryDocument, units) + positionOffset(node, field, geometryDocument, units)
    })
    const shared = rotation ? commonValue(values.map(value => Number(formatAngleDegrees(value)))) : commonValue(values)
    const shortCaption = rotation ? '∠' : opacity && !sketch ? '◐' : undefined
    const nodeVariables = !rotation && !opacity ? liveNodes.map(node => {
      const units = readUnits(node.id)
      const bounds = selectionParentBounds(geometryDocument, node.id)
      return {
        w: selectionMetric(node, 'width', geometryDocument, units),
        h: selectionMetric(node, 'height', geometryDocument, units),
        x: (bounds.x + positionOffset(node, 'x', geometryDocument, units)) * units.parentX,
        y: (bounds.y + positionOffset(node, 'y', geometryDocument, units)) * units.parentY,
      }
    }) : undefined
    return <MixedNumberField historyLabel={label} unit={opacity ? 'percent' : rotation ? 'angle' : 'length'}
      diagnosticFamily={opacity ? 10 : field === 'width' ? 3 : field === 'height' ? 4 : 2}
      label={tr(label)} caption={shortCaption} formatValue={rotation ? formatAngleDegrees : undefined} value={shared}
      min={dimension ? 0.01 : opacity ? 0 : -1e6} max={opacity ? 100 : 1e6} clampRelative={opacity}
      resolveExpression={sketch && !rotation && !opacity ? (text, base, i) =>
        resolveAnchor(liveNodes[i], field, text, base, geometryDocument, readUnits(liveNodes[i].id))?.value : undefined}
      bases={values} variables={nodeVariables} onExpression={value => metric(field, value)} onChange={value => metric(field, value)} />
  }
  const hasSection = nodes.some(node => node.kind === 'section')
  const constrain = commonValue(nodes.map(node => !!node.constrainProportions))
  const constrainMixed = constrain === undefined
  const proportion = <label className="geometry-proportion" title={tr("锁定宽高比")}>
    <input type="checkbox" ref={el => { if (el) el.indeterminate = constrainMixed }}
      aria-label={tr("锁定宽高比")} aria-checked={constrainMixed ? 'mixed' : !!constrain}
      checked={constrain === true}
      onChange={event => {
        const next = event.target.checked
        update('锁定宽高比', node => { node.constrainProportions = next })
      }} />
    {sketch ? (constrain === true ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />) : (constrain === true ? <Link2 size={14} aria-hidden /> : <Unlink2 size={14} aria-hidden />)}
  </label>
  const rotation = metricField('rotation', '旋转 °')
  const rotationControls = !hasSection && <div className="geometry-rotation">
    {rotation}
    <div className="geometry-actions">
      <button type="button" aria-label={tr("顺时针旋转 90°")} title={tr("顺时针旋转 90°")}
        disabled={structureDisabled}
        onClick={() => void dispatchEditorCommand(editor, 'rotate-90-right')}><RotateCw size={16} /></button>
      <FlipControls editor={editor} />
      <button type="button" aria-label={tr("切换自定义旋转中心")} title={tr("切换自定义旋转中心")}
        aria-pressed={!!selectionPivot?.visible}
        disabled={structureDisabled}
        onClick={() => void dispatchEditorCommand(editor, 'toggle-rotation-origin')}><Crosshair size={14} /></button>
    </div>
  </div>
  const position = <div className="geometry-position">{metricField('x', 'X')}{metricField('y', 'Y')}</div>
  const dimensions = <div className="geometry-dimensions geometry-multiple-dimensions">{metricField('width', 'W')}{metricField('height', 'H')}{proportion}</div>
  const textNodes = nodes.filter(node => node.kind === 'text'), textIds = textNodes.map(node => node.id)
  const editableTextNodes = textNodes.filter(node =>
    !isEffectivelyLocked(baseDoc, node.id, parents) &&
    !(node.instanceOrigin && disabledOverrideFields(baseDoc, node.id, parents)?.has('stringValue')))
  const editableTextIds = editableTextNodes.map(node => node.id)
  const multiEditTextDisabled = editableTextNodes.length === 0
  const frameNodes = nodes.filter(node => node.kind === 'frame')
  const multiFrame = isMultiFrameSelection(editor.state.doc, ids, parents)
  const multiEditVariants = multiEditVariantsStatus(editor)
  const sharedTextValue = textNodes.length >= 2 ? commonValue(editableTextNodes.map(n => n.text)) : undefined
  const [multiTextDraft, setMultiTextDraft] = useState(sharedTextValue ?? '')
  useEffect(() => {
    setMultiTextDraft(sharedTextValue ?? '')
  }, [sharedTextValue, textIds.join(','), editableTextIds.join(',')])
  const textSizing = textNodes.length === nodes.length && <TextSizingControls editor={editor} nodes={textNodes} sketch={sketch} />
  const roundedLayers = nodes.every(node => ROUNDED_RADIUS_KINDS.has(node.kind))
  const primitiveShapeLayers = nodes.every(node => node.kind === 'polygon' || node.kind === 'star')
  const primitiveShapeControls = primitiveShapeLayers && (
    <MultiSelectionPrimitiveFields nodes={nodes} readUnits={readUnits} tr={tr} update={update} sketch={sketch} />
  )
  const fillRuleState = selectionFillRuleState(editor.state.doc, ids, parents)
  const sketchComponent = sketch ? sketchComponentAction(baseDoc, editor.topSelection(), parents) : undefined
  const multiInstances = !sketch && nodes.length >= 2 && nodes.every(node => !!node.instance && !node.instanceOrigin)
  const instanceComponentIds = multiInstances ? nodes.map(node => (node.instance ? node.instance.componentId : '')) : []
  const sharedInstanceComponentId = multiInstances ? commonValue(instanceComponentIds) : undefined
  const multiInstanceHasOverrides = multiInstances && nodes.some(node => instanceHasChanges(baseDoc, node.id))
  const multiInstanceSwapOptions = useMemo(() => {
    if (!multiInstances) return []
    const hiddenSwapPages = new Set(internalPageIds(baseDoc))
    const auxiliary = baseDoc.designSystem?.sketchContainers?.sketchAuxiliaryPages
    if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
      for (const pageId of Object.keys(auxiliary)) hiddenSwapPages.add(pageId)
    }
    const forbiddenAncestors = new Set<string>()
    for (const selectedNode of nodes) {
      let at = parents.get(selectedNode.id)
      const seen = new Set<string>()
      while (at && baseDoc.nodes[at] && !seen.has(at)) {
        seen.add(at)
        if (baseDoc.nodes[at].component) forbiddenAncestors.add(at)
        at = parents.get(at)
      }
    }
    const reachesForbidden = (componentId: string): boolean => {
      if (forbiddenAncestors.size === 0) return false
      if (forbiddenAncestors.has(componentId)) return true
      const visitedComponents = new Set<string>([componentId])
      const queue = [componentId]
      while (queue.length) {
        const compId = queue.pop()
        if (!compId) continue
        const walk = [compId]
        const seenNodes = new Set<string>()
        while (walk.length) {
          const nid = walk.pop()
          if (!nid || seenNodes.has(nid)) continue
          seenNodes.add(nid)
          const item = baseDoc.nodes[nid]
          if (!item) continue
          if (nid !== compId && item.instance?.componentId) {
            const dep = item.instance.componentId
            if (forbiddenAncestors.has(dep)) return true
            if (!visitedComponents.has(dep) && baseDoc.nodes[dep]?.component) {
              visitedComponents.add(dep)
              queue.push(dep)
            }
          }
          for (const childId of item.children) walk.push(childId)
        }
      }
      return false
    }
    const onHiddenSwapPage = (nodeId: string): boolean => {
      if (hiddenSwapPages.size === 0) return false
      let at: string | undefined = nodeId
      const seen = new Set<string>()
      while (at && baseDoc.nodes[at] && !seen.has(at)) {
        seen.add(at)
        at = parents.get(at)
      }
      return !!at && hiddenSwapPages.has(at)
    }
    return Object.values(baseDoc.nodes)
      .filter(node => !!node.component && !onHiddenSwapPage(node.id) && !reachesForbidden(node.id))
      .map(component => {
        const ownerSet = family(baseDoc, component.id, parents)
        return { value: component.id, label: ownerSet ? `${ownerSet.name} / ${component.name}` : component.name }
      })
  }, [baseDoc, multiInstances, nodes, parents])
  useEffect(() => { multiEditReceiptRef.current = null }, [textIds.join(','), editor])
  const instanceVariants = useMemo(() => {
    if (!nodes.length || !nodes.every(node => node.instance && !node.instanceOrigin)) return null
    const firstSource = nodes[0].instance && baseDoc.nodes[nodes[0].instance.componentId]
    const set = firstSource ? family(baseDoc, firstSource.id, parents) : undefined
    if (!set?.componentSet || !firstSource?.component) return null
    if (!nodes.every(node => {
      const source = node.instance && baseDoc.nodes[node.instance.componentId]
      return !!source?.component && family(baseDoc, source.id, parents)?.id === set.id
    })) return null
    const axes = variantAxisOrder(baseDoc, set, firstSource.component.variants)
    if (!axes.length) return null
    const members = variantMembers(baseDoc, set)
    return { set, axes, members }
  }, [baseDoc, nodes, parents])
  const quickCreateComponentDisabled = structureDisabled || nodes.some(node =>
    node.kind === 'section' || !!node.component || !!node.componentSet || !!node.instanceOrigin ||
    !!definitionOwner(editor.state.doc, node.id, parents))
  const componentOptionsControl = showComponentOptions && <>
    <button type="button" aria-label={componentOptionsLabel} title={componentOptionsLabel}
      aria-haspopup="menu" aria-expanded={!!componentMenu} disabled={structureDisabled}
      onClick={event => {
        const trigger = event.currentTarget, rect = trigger.getBoundingClientRect()
        setComponentMenu({ x: rect.left, y: rect.bottom + 4, trigger })
      }}><ChevronDown size={14} aria-hidden="true" /></button>
    {componentMenu && <ActionContextMenu point={componentMenu} label={componentOptionsLabel}
      returnFocus={componentMenu.trigger} onClose={() => setComponentMenu(null)}>
      <button type="button" role="menuitem" disabled={quickCreateComponentDisabled} onClick={() => {
        setComponentMenu(null)
        void dispatchEditorCommand(editor, 'create-component')
      }}>{tr('创建组件')}</button>
      {([false, true] as const).map(asSet => <button type="button" role="menuitem" key={String(asSet)}
        disabled={structureDisabled} onClick={() => {
          setComponentMenu(null)
          if (commitPendingEdits(editor)) editor.createSelectedComponents(asSet)
        }}>{asSet ? (locale === 'en' ? 'Create component set' : '创建组件集')
          : (locale === 'en' ? 'Create multiple components' : '分别创建组件')}</button>)}
    </ActionContextMenu>}
  </>
  const booleanPopoverControl = nodes.length >= 2 && (
    <span className="multi-boolean-popover">
      <button
        ref={booleanTriggerRef}
        type="button"
        data-testid="figma-quick-boolean"
        disabled={structureDisabled || !canCombine}
        aria-label={locale === 'en' ? 'Boolean groups' : '布尔组合'}
        title={locale === 'en' ? 'Boolean groups' : '布尔组合'}
        aria-haspopup="menu"
        aria-expanded={booleanOpen}
        onClick={event => {
          if (structureDisabled || !canCombine) return
          if (booleanOpen) { setBooleanMenu(null); return }
          const box = event.currentTarget.getBoundingClientRect()
          // The body portal scales the menu visually; reserve the scaled size
          // and convert the maxHeight cap into layout pixels (#4725).
          const scale = bodyPortalScale()
          const pos = clampAnchoredMenu(box, { width: 148 * scale, height: 148 * scale }, { prefer: 'below', uiScale: scale })
          setBooleanMenu({ left: pos.left, top: pos.top, maxHeight: pos.maxHeight })
        }}
      >
        <SquaresUnite size={14} aria-hidden="true" />
      </button>
      {booleanMenu && createPortal(
        <div
          ref={booleanMenuRef}
          className="multi-boolean-menu"
          data-ui-mode={uiMode}
          role="menu"
          aria-label={locale === 'en' ? 'Boolean groups' : '布尔组合'}
          style={{ position: 'fixed', left: booleanMenu.left, top: booleanMenu.top, right: 'auto', maxHeight: booleanMenu.maxHeight, overflowY: 'auto' }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault(); event.stopPropagation()
              setBooleanMenu(null)
              booleanTriggerRef.current?.focus({ preventScroll: true })
              return
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
            const items = [...(booleanMenuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
            if (!items.length) return
            event.preventDefault(); event.stopPropagation()
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'Home' ? 0
              : event.key === 'End' ? items.length - 1
              : event.key === 'ArrowDown' ? (index + 1 + items.length) % items.length
              : (index - 1 + items.length) % items.length
            items[next]?.focus({ preventScroll: true })
          }}
        >
          {(['union', 'subtract', 'intersect', 'exclude'] as const).map(op => (
            <button
              key={op}
              type="button"
              role="menuitem"
              onClick={() => {
                setBooleanMenu(null)
                void editor.geometry(op)
              }}
            >
              {booleanOperationLabel(op, locale, uiMode)}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </span>
  )
  const visibleMixed = visible === undefined
  const lockedMixed = locked === undefined
  return <aside className="inspector" aria-label={tr("多选属性")} data-geometry-mode={uiMode} data-sketch-locked={sketch && anyLocked || undefined}>
    {sketch && <fieldset className="sketch-locked-fieldset" disabled={sketch && anyLocked}>
      <div className="sketch-inspector-alignment"><AlignmentControls editor={editor} compact />
        {spacingBesideTidy && spacingFields}</div>
    </fieldset>}
    <div className={sketch ? 'panel-tabs' : 'panel-tabs property-selection-context'}>
      {sketch ? <>
        <span>{sketchHeaderTitle}</span>
        <div className="property-context-actions">
          {componentOptionsControl}
          {booleanPopoverControl}
          {selectedInstanceIds.length > 0 && (
            <button
              type="button"
              data-testid="multi-reset-overrides"
              aria-label={en ? 'Reset all overrides' : '重置全部覆盖'}
              title={en ? 'Reset all overrides' : '重置全部覆盖'}
              disabled={structureDisabled || !resettableInstanceIds.length}
              onClick={() => {
                if (structureDisabled || !resettableInstanceIds.length) return
                editor.change('重置全部覆盖', draft => {
                  for (const id of resettableInstanceIds) resetInstance(draft, id)
                })
              }}
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </> : <>
        <div className="property-selection-title">
          <h2>{locale === 'en' ? `${nodes.length} selected` : `已选中 ${nodes.length} 个图层`}</h2>
          {multiFrame && (
            <span className="multi-edit-badge" data-testid="multi-edit-frames-badge">
              {locale === 'en' ? 'Multi-edit' : '跨画框同步编辑'}
            </span>
          )}
          {multiEditVariants.available && multiEditVariants.active && multiEditVariants.kind === 'variants' && (
            <span className="multi-edit-badge" data-testid="multi-edit-variants-badge">
              {multiEditVariantsLabel(locale)}
            </span>
          )}
        </div>
        <div className="property-context-actions">
          <DesignStatusToggle editor={editor} nodes={nodes} />
          <MultiEditVariantsButton editor={editor} locale={locale} showLabel />
          <button
            type="button"
            data-testid="figma-quick-create-component"
            disabled={quickCreateComponentDisabled}
            aria-label={tr('创建组件')}
            title={tr('创建组件')}
            onClick={() => void dispatchEditorCommand(editor, 'create-component')}
          >
            <ComponentGlyph size={14} aria-hidden="true" />
          </button>
          {componentOptionsControl}
          <button
            type="button"
            data-testid="figma-quick-mask"
            disabled={structureDisabled || hasSection}
            aria-label={tr('用作蒙版')}
            title={tr('用作蒙版')}
            onClick={() => void dispatchEditorCommand(editor, 'mask-selection')}
          >
            <Contrast size={14} aria-hidden="true" />
          </button>
          {booleanPopoverControl}
          <button
            type="button"
            data-testid="multi-visibility-toggle"
            disabled={structureDisabled}
            aria-pressed={visibleMixed ? 'mixed' : visible === false}
            aria-label={tr(visible === true ? '隐藏所选图层' : '显示所选图层')}
            title={tr(visible === true ? '隐藏所选图层' : '显示所选图层')}
            onClick={() => { if (!structureDisabled) update('切换可见性', (node) => { clearNodeBindings(node, ['visible']); node.visible = visible !== true }) }}
          >
            {visible === false ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
          </button>
          <button
            type="button"
            data-testid="multi-lock-toggle"
            disabled={editor.state.busy || editor.interactionActive}
            aria-pressed={lockedMixed ? 'mixed' : locked === true}
            aria-label={tr(locked === true ? '解锁所选图层' : '锁定所选图层')}
            title={tr(locked === true ? '解锁所选图层' : '锁定所选图层')}
            onClick={() => update('切换锁定', (node) => { node.locked = locked !== true })}
          >
            {locked === true ? <LockKeyhole size={14} aria-hidden="true" /> : <UnlockKeyhole size={14} aria-hidden="true" />}
          </button>
        </div>
      </>}
    </div>
    <div className="inspector-scroll">
      {instanceVariants && (() => {
        const { set, axes, members } = instanceVariants
        return <section data-property-section="variants" data-testid="multi-instance-variants">
          <h3>{en ? 'Variants' : '变体'}</h3>
          {axes.map(axis => {
            const live = [...new Set(members.map(id => baseDoc.nodes[id]?.component?.variants[axis])
              .filter((value): value is string => typeof value === 'string'))]
            const choices = sketch ? sketchVariantChoices(baseDoc, set, axis, live) : live
            const pair = live.length === 2 ? toggleVariantValues(choices) : undefined
            const values = nodes.map(node => {
              const source = node.instance && baseDoc.nodes[node.instance.componentId]
              return source?.component?.variants[axis] ?? ''
            })
            const current = commonValue(values)
            const apply = (next: string) => {
              if (structureDisabled || sketchLocked || !next) return
              editor.change('切换组件变体', draft => {
                for (const node of nodes) {
                  const currentSource = draft.nodes[draft.nodes[node.id]?.instance?.componentId ?? '']
                  if (!currentSource?.component || currentSource.component.variants[axis] === next) continue
                  switchComponentVariant(draft, node.id, axis, next,
                    sketch ? uiLocale : undefined, sketch ? sketchPreserveInstanceSize : undefined)
                }
              })
            }
            const label = uiLocale === 'en' ? `Variant ${axis}` : `变体 ${axis}`
            return <div className="variant-axis-control" key={axis} data-testid={`multi-variant-axis-${axis}`}>
              {pair ? <label className="sketch-variant-switch">
                {axis}<input type="checkbox" role="switch"
                  ref={el => { if (el) el.indeterminate = current === undefined }}
                  aria-label={label} aria-checked={current === undefined ? 'mixed' : current === pair.on}
                  checked={current === pair.on}
                  disabled={structureDisabled || sketchLocked}
                  onChange={event => apply(event.currentTarget.checked ? pair.on : pair.off)} />
              </label> : <label className="labeled-select">
                {axis}<AppSelect
                  ariaLabel={label}
                  value={current ?? ''}
                  disabled={structureDisabled || sketchLocked}
                  options={[
                    ...(current === undefined ? [{ value: '', label: variantActionLabels[locale].mixed, disabled: true }] : []),
                    ...choices.filter(value => live.includes(value)).map(value => ({ value, label: value })),
                  ]}
                  onChange={next => apply(next)}
                />
              </label>}
            </div>
          })}
        </section>
      })()}
      {multiInstances && (
        <section data-property-section="instance" data-testid="multi-instance-section" aria-label={tr('组件实例')}>
          <h3>{tr('组件实例')}</h3>
          <div className="component-swap-field" data-testid="multi-instance-swap-field">
            <span className="component-swap-label">{tr('替换组件')}</span>
            <AppSelect
              ariaLabel={tr('替换组件')}
              triggerTestId="multi-instance-swap-select"
              menuTestId="multi-instance-swap-menu"
              value={sharedInstanceComponentId ?? ''}
              disabled={structureDisabled}
              minMenuWidth={200}
              placeholder={sharedInstanceComponentId === undefined ? tr('混合') : undefined}
              menuHeader={<input type="search" data-testid="multi-instance-swap-search"
                aria-label={en ? 'Search components to swap' : '搜索可替换组件'}
                placeholder={en ? 'Filter components…' : '搜索组件…'}
                value={instanceSwapQuery} autoFocus
                onChange={event => setInstanceSwapQuery(event.currentTarget.value)} />}
              options={multiInstanceSwapOptions.filter(item =>
                !instanceSwapQuery.trim() || item.label.toLowerCase().includes(instanceSwapQuery.trim().toLowerCase()))}
              onChange={(next) => {
                if (!next || structureDisabled) return
                applyMultiInstanceSwap(editor, ids, next)
                setInstanceSwapQuery('')
              }}
            />
          </div>
          <div className="selection-actions component-actions">
            <button type="button" data-testid="multi-instance-reset-overrides"
              disabled={structureDisabled || !multiInstanceHasOverrides}
              onClick={() => {
                if (!structureDisabled && multiInstanceHasOverrides) applyMultiInstanceResetOverrides(editor, ids)
              }}>
              {tr('重置全部覆盖')}
            </button>
            <button type="button" data-testid="multi-instance-detach"
              disabled={structureDisabled}
              onClick={() => { if (!structureDisabled) applyMultiInstanceDetach(editor, ids) }}>
              {tr('分离实例')}
            </button>
          </div>
        </section>
      )}
      {scaleTool && !sketch && <ScaleInspector embedded key={`${editor.sessionGeneration}:${basePage}:${ids.join(',')}`} editor={editor} />}
      <fieldset className="inspector-edit-scope" disabled={sketch && anyLocked} data-testid="inspector-edit-scope">
      <fieldset className="sketch-locked-fieldset" disabled={sketchLocked}>
      {styleDescription && <p role="note" className="property-unit-notice">{tr('＊ 最大缩放系数换算。')}{tr(styleDescription)}</p>}
      <fieldset className="inspector-edit-scope" disabled={!sketch && anyLocked}>
      <section className="geometry-position-section" data-property-section="position">
        {!sketch && <><h3>{tr('位置')}</h3><AlignmentControls editor={editor} compact /></>}
        {position}
        {rotationControls}
        {sketch && <>{dimensions}{primitiveShapeControls}{textSizing}</>}
        <MultiSelectionConstraintsControls editor={editor} nodes={nodes} sketch={sketch} />
      </section>
      {!sketch && <section className="layout-panel" data-property-section="layout">
        <h3>{tr('布局')}<span className="inspector-heading-actions"><button type="button" disabled={structureDisabled || hasSection}
          aria-label={tr('添加自动布局')} title={tr('添加自动布局')}
          onClick={() => void dispatchEditorCommand(editor, 'auto-layout')}><LayoutTemplate size={16} /></button></span></h3>
        {dimensions}{primitiveShapeControls}<MultiSelectionLayoutControls editor={editor} nodes={nodes} includeConstraints={false} />{textSizing}
      </section>}
      </fieldset>
      </fieldset>
      </fieldset>
      {showSketchLayoutSection && <fieldset className="sketch-locked-fieldset" disabled={sketch && anyLocked}>
        <section data-property-section="layout" className="layout-panel">
          <h3>{tr('布局')}</h3>
          <MultiSelectionLayoutControls editor={editor} nodes={nodes} sketch includeConstraints={false} />
        </section>
      </fieldset>}
      <section data-property-section="appearance">
        <h3>{sketch ? SKETCH_STYLE_HEADING[locale] : tr('外观')}</h3>
        <fieldset className="sketch-locked-fieldset" disabled={styleLocked}>
        {!sketch && <LayerVariableModes editor={editor} ids={ids} />}
        {sketch && <SketchMultiLayerStylePicker editor={editor} nodes={nodes} />}
        {sketch ? <>
          <div className="sketch-style-mix">
            <label className="labeled-select">{tr("混合模式")}<AppSelect<NodeBlend | 'mixed'>
              ariaLabel={tr("混合模式")}
              value={blend ?? 'mixed'}
              options={[
                ...(blend === undefined ? [{ value: 'mixed' as const, label: tr("混合"), disabled: true }] : []),
                { value: 'pass-through', label: blendModeLabel('pass-through', locale) },
                ...blendModes.map((value) => ({ value, label: blendModeLabel(value, locale) })),
              ]}
              onChange={(value) => {
                if (value === 'mixed') return
                update('批量修改混合模式', (node) => { node.blend = value })
              }}
            /></label>
            <div className="sketch-appearance-opacity">{metricField('opacity', '透明度 %')}</div>
          </div>
          {roundedLayers && (
            <div className="sketch-corner-controls">
              <MultiSelectionCornerControls
                nodes={nodes}
                readUnits={readUnits}
                sketch
                tr={tr}
                update={update}
                leadingField={null}
              />
            </div>
          )}
        </> : <>
          {roundedLayers ? (
            <MultiSelectionCornerControls
              nodes={nodes}
              readUnits={readUnits}
              sketch={false}
              tr={tr}
              update={update}
              leadingField={metricField('opacity', '透明度 %')}
            />
          ) : (
            <div className="multi-appearance-row">
              {metricField('opacity', '透明度 %')}
            </div>
          )}
          <label className="labeled-select">{tr("混合模式")}<AppSelect<NodeBlend | 'mixed'>
            ariaLabel={tr("混合模式")}
            value={blend ?? 'mixed'}
            options={[
              ...(blend === undefined ? [{ value: 'mixed' as const, label: tr("混合"), disabled: true }] : []),
              { value: 'pass-through', label: blendModeLabel('pass-through', locale) },
              ...blendModes.map((value) => ({ value, label: blendModeLabel(value, locale) })),
            ]}
            onChange={(value) => {
              if (value === 'mixed') return
              update('批量修改混合模式', (node) => { node.blend = value })
            }}
          /></label>
        </>}
        {fillRuleState.eligibleIds.length > 0 && (
          <label className="labeled-select" data-testid="vector-fill-rule">
            {en ? 'Fill Rule' : '填充规则'}
            <SketchSelect
              aria-label={en ? 'Fill Rule' : '填充规则'}
              value={fillRuleState.value ?? 'mixed'}
              disabled={!fillRuleState.unlockedIds.length || editor.state.busy || editor.interactionActive}
              onChange={event => {
                const rule = event.currentTarget.value as VectorFillRule
                if (rule === 'evenodd' || rule === 'nonzero') setSelectionFillRule(editor, rule)
              }}
            >
              {fillRuleState.value === 'mixed' && <option value="mixed" disabled>{tr('混合')}</option>}
              <option value="nonzero">{en ? 'Non-Zero' : '非零'}</option>
              <option value="evenodd">{en ? 'Even-Odd' : '奇偶'}</option>
            </SketchSelect>
          </label>
        )}
        </fieldset>
        {sketch && <div className="selection-actions">
          <label className="check-row sketch-stack-switch">
            <input type="checkbox" role="switch" className="sketch-style-check"
              ref={el => { if (el) el.indeterminate = visibleMixed }}
              aria-label={en ? 'Selected layers visibility' : '所选图层可见性'}
              aria-checked={visibleMixed ? 'mixed' : visible === true}
              checked={visible === true}
              disabled={structureDisabled || sketchLocked}
              onChange={() => { if (!structureDisabled && !sketchLocked) update('切换可见性', (node) => { clearNodeBindings(node, ['visible']); node.visible = visible !== true }) }} />
            <span>{visibleMixed ? (en ? 'Visibility (Mixed)' : '可见性（混合）') : visible === true ? (en ? 'Visible' : '可见') : (en ? 'Hidden' : '隐藏')}</span>
          </label>
          <label className="check-row sketch-stack-switch">
            <input type="checkbox" role="switch" className="sketch-style-check"
              ref={el => { if (el) el.indeterminate = lockedMixed }}
              aria-label={en ? 'Selected layers lock state' : '所选图层锁定状态'}
              aria-checked={lockedMixed ? 'mixed' : locked === true}
              checked={locked === true}
              disabled={editor.state.busy || editor.interactionActive}
              onChange={() => update('切换锁定', (node) => { node.locked = locked !== true })} />
            <span>{lockedMixed ? (en ? 'Locked (Mixed)' : '锁定（混合）') : locked === true ? (en ? 'Locked' : '已锁定') : (en ? 'Unlocked' : '未锁定')}</span>
          </label>
        </div>}
      </section>
      <fieldset className="sketch-locked-fieldset" disabled={styleLocked}>
      {spacingModel && !spacingBesideTidy && <section><h3>{tr("智能选择")}</h3>{spacingFields}</section>}
      {!!textNodes.length && <FontManagementPanel editor={editor} ids={textIds} />}
      {!!textNodes.length && <section aria-label={tr("多选文字")}><h3>{tr(sketch ? '字符' : '排版')}{!sketch && <FigmaMultiSharedStylePicker editor={editor} nodes={textNodes} field="textStyle" />}</h3>
        {sketch && <SketchMultiTextStylePicker editor={editor} nodes={textNodes} />}
        <SharedTextFontControl editor={editor} nodes={textNodes} sketch={sketch} />
        {textNodes.length >= 2 && (
          <label className="multi-edit-text-field">
            <span>{locale === 'en' ? 'Multi-edit text' : '同步编辑文字'}</span>
            <textarea
              data-testid="multi-edit-text-input"
              aria-label={locale === 'en' ? 'Multi-edit text' : '同步编辑文字'}
              rows={2}
              disabled={multiEditTextDisabled}
              placeholder={sharedTextValue === undefined ? tr('混合') : ''}
              value={multiTextDraft}
              onChange={(event) => {
                if (multiEditTextDisabled) return
                const nextVal = event.currentTarget.value
                setMultiTextDraft(nextVal)
                const outcome = editMultiEditText(editor, textIds, nextVal, multiEditReceiptRef.current ?? false)
                multiEditReceiptRef.current = outcome.receipt ?? null
              }}
              onFocus={() => { multiEditReceiptRef.current = null }}
              onBlur={() => { multiEditReceiptRef.current = null }}
            />
          </label>
        )}
        {(() => {
          const sizes = textNodes.map(n => n.fontSize * readUnits(n.id).style)
          const weights = textNodes.map(n => n.textStyle?.weight ?? 400)
          return <>
            <MixedNumberField unitDescription={styleUnitDescription(editor.state.doc, textIds, editor.parentMap())} historyLabel="字号" diagnosticFamily={2} unit="length" label={tr("字号")} caption={locale === 'en' ? 'Sz' : '字号'} min={1} max={4096}
              value={commonValue(sizes)} bases={sizes}
              onExpression={expr => update('批量修改字号', (n, units) => {
                clearNodeBindings(n, ['fontSize'])
                const scale = units(n.id).style
                const value = Math.max(1, Math.min(4096, propertyExpression(expr, n.fontSize * scale, 'length')))
                setWholeTextFontSize(n, value / scale)
              }, textIds)}
              onChange={v => update('批量修改字号', (n, units) => {
                clearNodeBindings(n, ['fontSize'])
                setWholeTextFontSize(n, v / units(n.id).style)
              }, textIds)}/>
            <MixedNumberField historyLabel="字重" diagnosticFamily={2} unit="number" label={tr("字重")} min={1} max={1000} value={commonValue(weights)} bases={weights}
              onExpression={expr => update('批量修改字重', n => {
                clearNodeBindings(n, ['textStyle.weight'])
                applyWholeTextStyle(n, {
                  weight: Math.max(1, Math.min(1000, propertyExpression(expr, n.textStyle?.weight ?? 400, 'number'))),
                })
              }, textIds)}
              onChange={weight => update('批量修改字重', n => {
                clearNodeBindings(n, ['textStyle.weight'])
                applyWholeTextStyle(n, { weight })
              }, textIds)}/>
            {(() => {
              const lineHeights = textNodes.map(n => n.textStyle?.lineHeight ?? 1.35)
              const letterSpacings = textNodes.map(n => n.textStyle?.letterSpacing ?? 0)
              const modes = textNodes.map(n => n.textStyle?.lineHeightAuto ? 'auto' : n.textStyle?.lineHeightPixels !== undefined ? 'pixels' : 'percent')
              const mode = commonValue(modes)
              const pixels = textNodes.map(n => n.textStyle?.lineHeightPixels ?? Math.round(((n.textStyle?.lineHeight ?? 1.35) * n.fontSize) * 100) / 100)
              if (!sketch) {
                const percentValues = textNodes.map(n => Math.round(((n.textStyle?.lineHeight ?? 1.35) * 100) * 100) / 100)
                const isPercent = mode === 'percent'
                const fieldMin = isPercent ? 10 : 0.1
                const fieldMax = isPercent ? 1000 : 40960
                const fieldUnit = isPercent ? 'percent' : 'length'
                const fieldBases = isPercent ? percentValues : pixels
                const fieldValue = mode === 'auto'
                  ? pixels[0]
                  : mode === 'pixels'
                    ? commonValue(textNodes.map(n => n.textStyle?.lineHeightPixels))
                    : mode === 'percent'
                      ? commonValue(percentValues)
                      : undefined
                const applyFigmaLineHeight = (targetMode: 'auto' | 'percent' | 'pixels', nextValue?: number) => {
                  update('批量修改行高', n => {
                    clearNodeBindings(n, ['textStyle.lineHeight'])
                    if (targetMode === 'auto') {
                      applyWholeTextStyle(n, { lineHeightAuto: true, lineBoxBaseline: 'figma-font-metrics' })
                      return
                    }
                    if (targetMode === 'pixels') {
                      const px = nextValue ?? n.textStyle?.lineHeightPixels ?? Math.round(((n.textStyle?.lineHeight ?? 1.35) * n.fontSize) * 100) / 100
                      applyWholeTextStyle(n, {
                        lineHeightPixels: px,
                        lineHeight: Math.max(0.1, Math.min(10, px / Math.max(1, n.fontSize))),
                        lineHeightAuto: false,
                        lineBoxBaseline: 'figma-pixel-leading',
                      })
                      return
                    }
                    const ratio = nextValue !== undefined
                      ? nextValue / 100
                      : n.textStyle?.lineHeightPixels !== undefined
                        ? n.textStyle.lineHeightPixels / Math.max(1, n.fontSize)
                        : n.textStyle?.lineHeight ?? 1.35
                    applyWholeTextStyle(n, {
                      lineHeight: Math.max(0.1, Math.min(10, ratio)),
                      lineHeightPixels: undefined,
                      lineHeightAuto: false,
                      lineBoxBaseline: 'figma-pixel-leading',
                    })
                  }, textIds)
                }
                const resolveFigmaLineHeight = (raw: string, base: number): number | undefined => {
                  const trimmed = raw.trim()
                  if (/^(?:auto|自动)$/i.test(trimmed)) return base
                  const pxMatch = /^([0-9]*\.?[0-9]+)\s*px$/i.exec(trimmed)
                  if (pxMatch) {
                    const px = Number(pxMatch[1])
                    return Number.isFinite(px) && px >= 0.1 && px <= 40960 ? base : Number.NaN
                  }
                  const pctMatch = /^([0-9]*\.?[0-9]+)\s*%$/.exec(trimmed)
                  if (pctMatch) {
                    const pct = Number(pctMatch[1])
                    return Number.isFinite(pct) && pct >= 10 && pct <= 1000 ? base : Number.NaN
                  }
                  if (mode === 'auto') {
                    return propertyExpression(trimmed, base, 'length')
                  }
                  return undefined
                }
                const commitFigmaLineHeightExpression = (raw: string) => {
                  const trimmed = raw.trim()
                  if (/^(?:auto|自动)$/i.test(trimmed)) {
                    applyFigmaLineHeight('auto')
                    return
                  }
                  const pxMatch = /^([0-9]*\.?[0-9]+)\s*px$/i.exec(trimmed)
                  if (pxMatch) {
                    applyFigmaLineHeight('pixels', Number(pxMatch[1]))
                    return
                  }
                  const pctMatch = /^([0-9]*\.?[0-9]+)\s*%$/.exec(trimmed)
                  if (pctMatch) {
                    applyFigmaLineHeight('percent', Number(pctMatch[1]))
                    return
                  }
                  update('批量修改行高', n => {
                    clearNodeBindings(n, ['textStyle.lineHeight'])
                    if (isPercent) {
                      const pct = Math.max(10, Math.min(1000, propertyExpression(trimmed, (n.textStyle?.lineHeight ?? 1.35) * 100, 'percent')))
                      applyWholeTextStyle(n, {
                        lineHeight: Math.max(0.1, Math.min(10, pct / 100)),
                        lineHeightPixels: undefined,
                        lineHeightAuto: false,
                        lineBoxBaseline: 'figma-pixel-leading',
                      })
                    } else {
                      const currentPx = n.textStyle?.lineHeightPixels ?? (n.textStyle?.lineHeight ?? 1.35) * n.fontSize
                      const px = Math.max(0.1, Math.min(40960, propertyExpression(trimmed, currentPx, 'length')))
                      applyWholeTextStyle(n, {
                        lineHeightPixels: px,
                        lineHeight: Math.max(0.1, Math.min(10, px / Math.max(1, n.fontSize))),
                        lineHeightAuto: false,
                        lineBoxBaseline: 'figma-pixel-leading',
                      })
                    }
                  }, textIds)
                }
                return <div className="field-grid" data-testid="multi-line-height">
                  <label className="labeled-select">{tr('行高模式')}<AppSelect
                    ariaLabel={tr('行高模式')}
                    triggerTestId="multi-line-height-mode"
                    value={mode ?? 'mixed'}
                    options={[
                      ...(mode === undefined ? [{ value: 'mixed', label: tr('混合'), disabled: true }] : []),
                      { value: 'auto', label: tr('自动') },
                      { value: 'percent', label: '%' },
                      { value: 'pixels', label: 'px' },
                    ]}
                    onChange={next => {
                      if (next === 'auto' || next === 'percent' || next === 'pixels') applyFigmaLineHeight(next)
                    }} />
                  </label>
                  <MixedNumberField
                    key={mode ?? 'mixed'}
                    historyLabel="行高"
                    diagnosticFamily={2}
                    unit={fieldUnit}
                    label={tr('行高')}
                    min={fieldMin}
                    max={fieldMax}
                    step={isPercent ? 5 : 1}
                    value={fieldValue}
                    bases={fieldBases}
                    displayText={mode === 'auto' ? tr('自动') : undefined}
                    resolveExpression={resolveFigmaLineHeight}
                    onExpression={commitFigmaLineHeightExpression}
                    onChange={value => applyFigmaLineHeight(isPercent ? 'percent' : 'pixels', value)}
                  />
                  <MixedNumberField historyLabel="字距" diagnosticFamily={2} unit="length" label={tr('字距')} min={-200} max={200} step={0.1}
                    value={commonValue(letterSpacings)} bases={letterSpacings}
                    onChange={letterSpacing => update('批量修改字距', n => {
                      clearNodeBindings(n, ['textStyle.letterSpacing'])
                      applyWholeTextStyle(n, { letterSpacing })
                    }, textIds)} />
                </div>
              }
              return <div className="field-grid" data-testid="multi-line-height">
                <label className="labeled-select">{tr('行高模式')}<AppSelect
                  ariaLabel={tr('行高模式')}
                  triggerTestId="multi-line-height-mode"
                  value={mode ?? 'mixed'}
                  options={[
                    ...(mode === undefined ? [{ value: 'mixed', label: tr('混合'), disabled: true }] : []),
                    { value: 'auto', label: tr('自动') },
                    { value: 'percent', label: '%' },
                    { value: 'pixels', label: 'px' },
                  ]}
                  onChange={next => {
                    if (next === 'mixed') return
                    update('批量修改行高', n => {
                      clearNodeBindings(n, ['textStyle.lineHeight'])
                      if (next === 'auto') applyWholeTextStyle(n, { lineHeightAuto: true })
                      else if (next === 'pixels') {
                        const px = n.textStyle?.lineHeightPixels ?? (n.textStyle?.lineHeight ?? 1.35) * n.fontSize
                        applyWholeTextStyle(n, { lineHeightPixels: px, lineHeight: Math.max(.1, Math.min(10, px / n.fontSize)), lineHeightAuto: false })
                      } else applyWholeTextStyle(n, { lineHeight: n.textStyle?.lineHeight ?? 1.35, lineHeightAuto: false })
                    }, textIds)
                  }} />
                </label>
                {mode === 'pixels' ? <MixedNumberField historyLabel="行高" diagnosticFamily={2} unit="length" label={tr('行高（px）')} min={0.1} max={40960} step={0.1}
                  value={commonValue(pixels)} bases={pixels}
                  onChange={value => update('批量修改行高', n => {
                    clearNodeBindings(n, ['textStyle.lineHeight'])
                    applyWholeTextStyle(n, {
                      lineHeightPixels: value, lineHeight: Math.max(.1, Math.min(10, value / n.fontSize)), lineHeightAuto: false,
                    })
                  }, textIds)} />
                  : mode === 'percent' ? <MixedNumberField historyLabel="行高" diagnosticFamily={2} unit="number" label={tr('行高')} min={0.5} max={10} step={0.05}
                  value={commonValue(lineHeights)} bases={lineHeights}
                  onChange={lineHeight => update('批量修改行高', n => {
                    clearNodeBindings(n, ['textStyle.lineHeight'])
                    applyWholeTextStyle(n, { lineHeight, lineHeightAuto: false })
                  }, textIds)} /> : null}
                <MixedNumberField historyLabel="字距" diagnosticFamily={2} unit="length" label={tr('字距')} min={-200} max={200} step={0.1}
                  value={commonValue(letterSpacings)} bases={letterSpacings}
                  onChange={letterSpacing => update('批量修改字距', n => {
                    clearNodeBindings(n, ['textStyle.letterSpacing'])
                    applyWholeTextStyle(n, { letterSpacing })
                  }, textIds)} />
              </div>
            })()}
          </>
        })()}
        <label className="labeled-select">{tr("文字对齐")}<AppSelect
          ariaLabel={tr("文字对齐")}
          value={commonValue(textNodes.map(n => n.textStyle?.align ?? 'start')) ?? ''}
          triggerTestId="multi-text-align"
          menuTestId="multi-text-align-menu"
          options={[
            { value: '', label: tr("混合"), disabled: true },
            { value: 'start', label: tr("起始") },
            { value: 'center', label: tr("居中") },
            { value: 'end', label: tr("末尾") },
            { value: 'justify', label: locale === 'en' ? 'Justify' : tr("两端对齐") },
          ]}
          onChange={next => update('批量修改文字对齐', n => applyWholeTextStyle(n, { align: next as TextStyle['align'] }), textIds)}
        /></label>
        {sketch && (() => {
          const list = commonValue(textNodes.map(n => n.textStyle?.list ?? ''))
          return <label className="labeled-select">{tr('列表样式')}<AppSelect
            ariaLabel={tr('列表样式')}
            triggerTestId="data-layer-list-type"
            value={list ?? 'mixed'}
            options={[
              ...(list === undefined ? [{ value: 'mixed', label: tr('混合'), disabled: true }] : []),
              { value: '', label: tr('无') },
              { value: 'bullet', label: tr('项目符号列表') },
              { value: 'ordered', label: tr('编号列表') },
            ]}
            onChange={value => {
              if (value === 'mixed') return
              update('批量修改列表样式', n => applyWholeTextStyle(n, {
                list: (value || undefined) as TextStyle['list'],
                listLevel: value ? n.textStyle?.listLevel : undefined,
              }), textIds)
            }}
          /></label>
        })()}
      </section>}
      {sketch && nodes.length > 0 && nodes.every(node => node.fills.some(fill => fill.kind === 'image' && !!fill.image && !fill.video)) &&
        <section data-property-section="image" data-testid="sketch-multi-image-actions">
          <h3>{tr('图像')}</h3>
          <div className="field-grid">
            <button type="button" data-testid="sketch-multi-image-bg-people" disabled={!canRemoveImageBackground(editor)}
              onClick={() => void dispatchEditorCommand(editor, 'sketch-image-remove-bg-people')}>
              {tr(en ? 'Remove Background from People' : '从人物移除背景')}
            </button>
            <button type="button" data-testid="sketch-multi-image-bg-object" disabled={!canRemoveImageBackground(editor)}
              onClick={() => void dispatchEditorCommand(editor, 'sketch-image-remove-bg-object')}>
              {tr(en ? 'Remove Background from Object' : '从对象移除背景')}
            </button>
            <button type="button" disabled={!canTrimImageTransparency(editor)}
              onClick={() => void dispatchEditorCommand(editor, 'sketch-image-trim-transparency')}>
              {tr(en ? 'Trim Transparency' : '裁剪透明区域')}
            </button>
            <button type="button" disabled={!canReduceImageSize(editor)}
              onClick={() => void dispatchEditorCommand(editor, 'sketch-image-reduce-size')}>
              {tr(en ? 'Reduce Image Size…' : '减小图像大小…')}
            </button>
          </div>
        </section>}
      {(['fills', 'strokes', 'effects'] as const).map(field => <MultiStylePanel key={field} editor={editor} nodes={nodes}
        field={field} readUnits={readUnits} removeStacks={removeStacks} />)}
      {!sketch && <SelectionColorsPanel editor={editor} />}
      {!sketch && frameNodes.length > 0 && <LayoutGuidePanel
        key={`${editor.sessionGeneration}:${frameNodes.map(node => node.id).join(',')}`}
        editor={editor} frame={frameNodes[0]} frames={frameNodes} ids={frameNodes.map(node => node.id)} compact />}
      <section><h3>{tr("布局与组件")}</h3><div className="selection-actions">
        {sketch && <button type="button" disabled={structureDisabled} onClick={() => editor.autoLayout()}>{en ? 'Add Stack' : '添加层叠'}</button>}
        {nodes.some(n => n.repeat !== undefined && !n.instanceOrigin) && <button type="button" disabled={structureDisabled} onClick={() => editor.bakeSelectionRepeats()}>{tr("烘焙重复变换")}</button>}
        <button type="button" disabled={structureDisabled} onClick={() => editor.group()}>{tr("编组")}</button>
        {sketch && <button type="button" disabled={structureDisabled || !sketchComponent?.enabled}
          onClick={() => void dispatchEditorCommand(editor, 'create-component')}>
          {sketchComponent ? sketchComponentActionLabel(sketchComponent, locale) : tr("创建组件")}
        </button>}
        {nodes.every((node) => node.component) && <button type="button" disabled={structureDisabled} onClick={() => editor.combineVariants()}>{tr("组合为变体")}</button>}
      </div></section>
      {sketch && nodes.every(node => node.component) && <SketchSourceOverrideSettings editor={editor} sources={nodes} />}
      <MultiSelectionExportPanel editor={editor} nodes={nodes} sketch={sketch} removeStacks={removeStacks} />
      </fieldset>
    </div>
  </aside>
})
