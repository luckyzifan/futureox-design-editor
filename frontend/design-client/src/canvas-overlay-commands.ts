import type { Bounds, DesignDocument, Matrix, Point } from './model'
import { apply, type SceneEntry } from './geometry'
import {
  DISTANCE_PILL_BASELINE_LEAD,
  DISTANCE_PILL_EXTRA_HEIGHT,
  DISTANCE_PILL_FONT_SIZE,
  DISTANCE_PILL_GAP,
  DISTANCE_PILL_PAD_X,
  DISTANCE_PILL_TEXT,
  selectionChromeChipWidth,
  spacingDiagram,
  type Measurement,
  type SpacingPill,
} from './canvas-measurements'
import { avoidSelectionSizePillText, selectionSizeLabel, selectionSizePillLayout, selectionSizePillTextBounds } from './selection-size-label'
import { selectionOutlineMembers } from './selection-outline'
import { SELECTION_BLUE, SIZE_PILL_TEXT, SKETCH_SELECTION } from './selection-blue'
import type { CanvasLabel } from './kernel/gpu/canvas-labels'
import type { CanvasOverlay } from './kernel/gpu/canvas-overlay'
import { COMPONENT_SET_PURPLE, fitFrameTitle, frameChromeLabel, FRAME_TITLE_SIZE, MASK_OUTLINE_GREEN } from './page-frame-chrome'
import { COMPONENT_PURPLE } from './selection-blue'
import { componentChromeSelection } from './component-chrome'
import { DEFAULT_SKETCH_MEASURE_COLOR, interfacePreference, type UiMode } from './interface-preference'
import type { DevUnit } from './ruler-units'
import { dormantVariantSet } from './sketch-variants'

export type CanvasOverlayContext = {
  document: DesignDocument
  pageId: string
  epoch: number
  /** UI render dependencies, not a document/geometry revision. */
  uiIdentity: string
  /** UI identity invariant to Sketch's resting size-pill hide/show toggle so
   * move capture/commit handoff keeps stationary GPU chrome intact. */
  chromeHoldIdentity?: string
  selectionIdentity?: string
  commands: Omit<CanvasOverlay,'measurements' | 'labels'> & { measurements: Measurement[]; labels: CanvasLabel[] }
}
export type CanvasOverlayInputs = {
  document: DesignDocument; pageId: string; epoch: number
  tool: string; pixelGrid: boolean; canTransform: boolean
  activeGesture?: boolean
  gestureKind?: string
  selected: readonly SceneEntry[]; owners: string[]; frameTitles: readonly SceneEntry[]
  localSelection: Bounds | null; selectionCorners: Point[]; selectionBox: Bounds
  /** Sketch ⌥⌃ text baseline box used for redline distance only. */
  measurementSelectionBounds?: Bounds
  /** Multi-selection whose layers share one rotation. Size uses this box. */
  orientedFrame?: { box: Bounds; basis: Matrix } | null
  measurementTarget: { id: string; bounds: Bounds } | null
  /** Rotated owner space for a target measurement; maps local redlines to world. */
  measurementTransform?: Matrix
  /** Guide, anchor, or other diagrams that are not a second layer box. */
  directMeasurement?: { lines: Measurement[]; pills: SpacingPill[] } | null
  zoom?: number
  uiMode?: UiMode
  /** Sketch Settings > Canvas aids > Measurement & smart guides color. */
  measureColor?: string
  devUnit?: DevUnit
  alignmentReference?: string | null
  /** Displayed scene entries used only to keep the size chip off canvas text. */
  nearbyText?: (box: Bounds) => readonly Bounds[]
  sceneEntries?: readonly SceneEntry[]
  /** Figma Preferences: Show dimensions on objects. Defaults to true. */
  showDimensions?: boolean
}

/** One command producer for Canvas and capture-ownership tests. Geometry is
 * deliberately separate from UI identity: only a complete captured document
 * can supply old geometry, and only identical UI dependencies can borrow it.
 * A measurement target is picked in the displayed scene, not the authored
 * scene. Its identity AND displayed bounds therefore belong to this contract.
 * Never infer that two targets are equivalent from their endpoints alone. */
export { selectionChromeChipWidth } from './canvas-measurements'

/** Map local redline points, orientations, and pill offsets into world space.
 * The distance label stays in the owner's design units, matching Figma's
 * measurement inside a rotated frame while keeping endcap ticks perpendicular
 * and pills clear of the rotated line. */
function transformDiagram(
  diagram: { lines: Measurement[]; pills: SpacingPill[] },
  transform: Matrix | undefined,
) {
  if (!transform) return diagram
  const [a, b, c, d] = transform
  const axisAlignedPositive = Math.abs(b) <= 1e-6 && Math.abs(c) <= 1e-6 && a > 0 && d > 0
  const lines = diagram.lines.map(line => {
    const from = apply(transform, line.from)
    const to = apply(transform, line.to)
    if (axisAlignedPositive) return { ...line, from, to }
    let dx = to.x - from.x
    let dy = to.y - from.y
    let len = Math.hypot(dx, dy)
    if (!(len > 1e-9)) {
      dx = line.axis === 'horizontal' ? a : c
      dy = line.axis === 'horizontal' ? b : d
      len = Math.hypot(dx, dy)
    }
    const axis: Measurement['axis'] = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical'
    const normal = len > 1e-9 ? { x: (-dy / len) || 0, y: (dx / len) || 0 } : undefined
    return { ...line, from, to, axis, ...(normal ? { normal } : {}) }
  })
  if (axisAlignedPositive) {
    return {
      lines,
      pills: diagram.pills.map(pill => ({ ...pill, anchor: apply(transform, pill.anchor) })),
    }
  }
  const det = a * d - b * c
  const normalSign = det < 0 ? -1 : 1
  const baselineFromTop = DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_BASELINE_LEAD
  const boxH = DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_EXTRA_HEIGHT
  const baselineShift = baselineFromTop - boxH / 2
  const pills = diagram.pills.map(pill => {
    const anchor = apply(transform, pill.anchor)
    const localOffset = pill.offset
    const localCenterY = Math.abs(localOffset.x) > 1e-6 && Math.abs(localOffset.y - baselineShift) < 1e-3
      ? 0
      : localOffset.y
    // Transform the local perpendicular direction via the signed cofactor matrix
    // so rotated, flipped, or sheared frames keep pills perpendicular to the line.
    let vx = normalSign * (d * localOffset.x - b * localCenterY)
    let vy = normalSign * (-c * localOffset.x + a * localCenterY)
    const vLen = Math.hypot(vx, vy)
    if (!(vLen > 1e-9)) return { ...pill, anchor }
    vx /= vLen
    vy /= vLen
    const boxW = selectionChromeChipWidth(pill.text, DISTANCE_PILL_FONT_SIZE) + DISTANCE_PILL_PAD_X * 2
    const clearance = Math.abs(vx) * (boxW / 2) + Math.abs(vy) * (boxH / 2) + DISTANCE_PILL_GAP
    return {
      ...pill,
      anchor,
      offset: {
        x: (vx * clearance) || 0,
        y: (vy * clearance + baselineShift) || 0,
      },
    }
  })
  return { lines, pills }
}

export function canvasOverlayCommands(input: CanvasOverlayInputs, measuredMembers?: ReturnType<typeof selectionOutlineMembers>): CanvasOverlayContext {
  const { document, selected, owners, frameTitles, localSelection, selectionCorners, selectionBox, measurementTarget } = input
  const measurementSelectionBounds = input.measurementSelectionBounds ?? selectionBox
  const showSelection = !!selected.length && !['vector','width','pencil','brush','marker','washi-tape'].includes(input.tool)
  const selectedIds = new Set(showSelection ? selected.map(entry => entry.id) : [])
  const zoom = Number.isFinite(input.zoom) && (input.zoom ?? 0) > 0 ? input.zoom! : 1
  const labels: CanvasLabel[] = frameTitles.flatMap(entry => {
    const node = document.nodes[entry.id]
    // Variant pills are interactive DOM controls in Sketch, not texture text.
    if (input.uiMode === 'sketch' && node.component && [entry.parent, ...entry.ancestors].some(id => {
      const parent = document.nodes[id]
      return parent && (parent.componentSet || dormantVariantSet(document, parent))
    })) return []
    const chrome = frameChromeLabel(node, selectedIds.has(entry.id), input.uiMode)
    // Keep both frame and section titles constrained to their own container
    // width at overview zoom so neighbouring labels never collide (#2983, #4649).
    const scaleX = Math.hypot(entry.matrix[0], entry.matrix[1]) || 1
    const maxTitleWidth = Math.floor(node.width * scaleX * zoom) - (chrome.chip ? 16 : 4)
    const text = (chrome.kind === 'frame-title' || chrome.kind === 'section-title')
      ? fitFrameTitle(node.name, maxTitleWidth)
      : node.name
    return text ? [{anchor: apply(entry.matrix,{x:0,y:0}),
      basis:entry.matrix.slice(0,4) as [number,number,number,number], text, size:FRAME_TITLE_SIZE,
      ...chrome, owners:[...entry.ancestors,entry.id]}] : []
  })
  const titleIdentity = labels.map(label => [label.owners, label.text, label.color, label.kind, label.chip])
  const uiMode = input.uiMode ?? 'figma'
  const measureColor = uiMode === 'sketch'
    ? input.measureColor ?? interfacePreference.getSnapshot().sketchMeasureColor ?? DEFAULT_SKETCH_MEASURE_COLOR
    : undefined
  const single = showSelection && selected.length === 1 ? document.nodes[selected[0].id] : undefined
  const componentSelection = showSelection && componentChromeSelection(uiMode, selected.map(entry => document.nodes[entry.id]))
  const selectionChrome = uiMode !== 'sketch' && single?.componentSet ? 'component-set'
    : uiMode !== 'sketch' && single?.mask && !componentSelection ? 'mask' : undefined
  const graphicSelection = uiMode === 'sketch' && !!single?.graphic
  const selectionIdentity = showSelection
    ? [owners, input.canTransform, uiMode, selectionChrome ?? '', componentSelection ? 'component' : graphicSelection ? 'graphic' : 'shape',
      ...(selected.length > 1 && input.alignmentReference ? [input.alignmentReference] : [])]
    : null
  const selectionName = single?.name ?? ''
  const targetIdentity = measurementTarget ? [measurementTarget.id, measurementTarget.bounds.x, measurementTarget.bounds.y,
    measurementTarget.bounds.width, measurementTarget.bounds.height,
    ...(input.measurementTransform ?? [1, 0, 0, 1, 0, 0])] : null
  const sizeLocal = input.orientedFrame?.box ?? localSelection
  const sizeBasis = input.orientedFrame?.basis ?? selected[0]?.matrix
  const restingSketchBox = uiMode === 'sketch' && !input.activeGesture && input.tool === 'select' &&
    (single?.kind === 'rectangle' || single?.kind === 'frame' || single?.kind === 'section') && !single.instance && !single.instanceOrigin && !single.component && !single.mask
  const sketchGestureHidesSize = uiMode === 'sketch' && (input.gestureKind === 'move' || input.gestureKind === 'rotate')
  const rawSizeText = showSelection && input.showDimensions !== false ? selectionSizeLabel(sizeLocal, selectionBox, sizeBasis) : ''
  const sizeText = restingSketchBox || sketchGestureHidesSize ? '' : rawSizeText
  const sizePill = sizeText
    ? (() => {
        const base = uiMode === 'figma'
          ? selectionSizePillLayout(selectionCorners, selectionBox)
          : { anchor: { x: selectionBox.x + selectionBox.width / 2, y: selectionBox.y + selectionBox.height },
              basis: [1, 0, 0, 1] as [number, number, number, number], angle: 0, offsetY: 21 }
        // Freeze avoidance while a live gesture translates the selection: the
        // chosen edge is part of uiIdentity and must not churn beneath an
        // already-captured move/rotate/scale overlay.
        if (input.activeGesture || (!input.nearbyText && !input.sceneEntries)) return base
        const textBounds = input.nearbyText ?? selectionSizePillTextBounds(document, input.sceneEntries ?? [], selected.map(entry => entry.id))
        return avoidSelectionSizePillText(base, selectionBox, { textBounds, zoom, text: sizeText })
      })()
    : undefined
  // Tenths of a degree. A frozen overlay identity kept the W×H chip on the
  // pre-rotation box while the glyphs turned. Prefix 4 also retires labels
  // from before the warm pill frame.
  const spin = selected[0]?.matrix ? Math.round(Math.atan2(selected[0].matrix[1], selected[0].matrix[0]) * 1800) / 10 : 0
  const direct = input.directMeasurement
  const directIdentity = direct ? [
    direct.lines.map(line => [line.from.x, line.from.y, line.to.x, line.to.y, line.dash ? 1 : 0, line.role ?? '']),
    direct.pills.map(pill => [pill.text, pill.anchor.x, pill.anchor.y, pill.offset.x, pill.offset.y]),
  ] : null
  const devUnit = input.devUnit ?? 'px'
  const diagram = direct ?? (measurementTarget
    ? transformDiagram(spacingDiagram(measurementSelectionBounds, measurementTarget.bounds, zoom, devUnit), input.measurementTransform)
    : { lines: [] as Measurement[], pills: [] as SpacingPill[] })
  const measurements = diagram.lines
  // Only Option/Dev-Mode target measurements depend on zoom outside fitted frame
  // titles (which already enter titleIdentity); keep selection geometry out of
  // uiIdentity so retained move/rotate/scale captures preserve release ownership.
  const measurementZoom = measurementTarget && !direct ? Math.round(zoom * 100) / 100 : 0
  const crispMeasurements = input.uiMode === 'figma' && measurements.length > 0
  const uiIdentity = JSON.stringify([9, input.pixelGrid, selectionIdentity, selectionName, sizeText, spin, titleIdentity,
    targetIdentity, measurementZoom, devUnit, ...(directIdentity ? [directIdentity] : []), crispMeasurements, sizePill?.placement ?? 'bottom', measureColor ?? ''])
  const chromeHoldIdentity = rawSizeText === sizeText ? uiIdentity : JSON.stringify([9, input.pixelGrid, selectionIdentity, selectionName, rawSizeText, spin, titleIdentity,
    targetIdentity, measurementZoom, devUnit, ...(directIdentity ? [directIdentity] : []), crispMeasurements, sizePill?.placement ?? 'bottom', measureColor ?? ''])
  // Mac Figma does not draw a layer name above an ordinary shape. Frame and
  // section titles are the names on the canvas. The chip under the box is the size.
  if (sizeText) {
    const pill = sizePill!
    labels.push({
      anchor: pill.anchor,
      offset: { x: 0, y: pill.offsetY },
      ...(pill.angle !== 0 ? { basis: pill.basis } : {}),
      text: sizeText, size: 10, color: SIZE_PILL_TEXT, centered: true, kind: 'selection-size', frame: 'accent',
      accent: componentSelection ? COMPONENT_PURPLE : selectionChrome === 'component-set' ? COMPONENT_SET_PURPLE
        : selectionChrome === 'mask' ? MASK_OUTLINE_GREEN : uiMode === 'sketch' ? SKETCH_SELECTION : SELECTION_BLUE,
      owners,
    })
  }
  for (const pill of diagram.pills) {
    labels.push({ anchor: pill.anchor, offset: pill.offset, text: pill.text,
      size: DISTANCE_PILL_FONT_SIZE, color: DISTANCE_PILL_TEXT, centered: true, kind: 'measurement', frame: 'measure',
      ...(measureColor ? { accent: measureColor } : {}) })
  }
  const members = showSelection && selected.length > 1
    ? (measuredMembers ?? selectionOutlineMembers(document, selected)).flatMap(({ id, corners }) => {
        if (!corners?.length) return []
        const reference = uiMode === 'sketch' && input.alignmentReference === id
        return [reference ? { corners, reference: true } : { corners }]
      })
    : undefined
  return {document,pageId:input.pageId,epoch:input.epoch,uiIdentity,chromeHoldIdentity,
    selectionIdentity:selectionIdentity ? JSON.stringify(selectionIdentity) : undefined,
    commands:{pixelGrid:input.pixelGrid,labels,measurements,...(measureColor ? { measureColor } : {}),...(crispMeasurements ? { crispMeasurements } : {}),
    transforms:Object.fromEntries(owners.map(id=>[id,document.nodes[id].transform])),
    selection:showSelection?{corners:selectionCorners,handles:input.canTransform,owners,uiMode,
      ...(selectionChrome?{chrome:selectionChrome}:{}),...(componentSelection?{accent:'component' as const}:{}),...(graphicSelection?{graphic:true}:{}),...(members?.length?{members}:{})}:undefined}}
}

/** A late ACK for the same document must not hide a newer UI state. */
export function canvasGpuOverlayOwnsUi(presented: {gpuOverlay?: boolean; gpuOverlayIdentity?: string} | null | undefined,
  current: Pick<CanvasOverlayContext,'uiIdentity'>, scopeMatches: boolean): boolean {
  return scopeMatches && !!presented?.gpuOverlay && presented.gpuOverlayIdentity === current.uiIdentity
}
