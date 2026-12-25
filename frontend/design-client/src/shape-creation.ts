import { MAX_SHAPE_POINTS, defaultLayerExportSetting, defaultSizing, defaultTextStyle, localizedGeneratedName, node, uid, stroke, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point } from './model'
import { regularShapePoints, worldMatrix } from './geometry'
import { kernelSnapPoint } from './kernel/picking'
import { interfacePreference } from './interface-preference'
import { readLastColorVariableRecord } from './last-color-variable'
import { sketchLayerPreference } from './sketch-layer-preference'
import { applyFigmaDefaultStyle, applySketchDefaultStyle } from './sketch-default-style'
import { SKETCH_PENCIL_COLOR } from './freehand'
import type { UiMode } from './interface-preference'

export type ShapeCreationKind = 'slice' | 'rectangle' | 'ellipse' | 'polygon' | 'star' | 'line' | 'arrow' | 'frame' | 'section' | 'text'
export type ShapeCreationSeed = DesignNode & { kind: ShapeCreationKind }
export type ShapeCreationOptions = {
  anchor: Point
  pointer: Point
  /** Maximum travelled screen distance, in CSS pixels, supplied by the gesture owner. */
  screenDistance: number
  shift?: boolean
  alt?: boolean
  snap?: boolean
  clickSize?: Readonly<{ width: number; height: number }>
  /** Center only a click-sized preset; ordinary dragging still uses Alt. */
  centerClick?: boolean
}
export type ShapeCreationResult = {
  node: ShapeCreationSeed
  bounds: Bounds
  /** Actual world-space endpoints, including centre/angle constraints. */
  start: Point
  end: Point
  click: boolean
}
export const SHAPE_CLICK_DISTANCE = 3
export const CLICK_DEFAULT_SIZE = 100

/** Freehand drawing and whiteboard stamp tools stay armed after a drag.
 * Single-use geometric/container tools (Rectangle, Frame, Ellipse, Line, etc.)
 * return to the Move tool after drawing in both Sketch and default Figma
 * (matching official Figma 126.13.5 where "Keep Tool Selected After Use" is
 * disabled by default). Enabling `figmaKeepToolSelected` keeps them armed in
 * Figma mode only. */
const armedCreationTools = new Set([
  'rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'frame', 'section', 'text', 'slice', 'pen',
  'pencil', 'marker', 'brush', 'washi-tape', 'sticky', 'sites-responsive-set',
  'shape-whiteboard-square', 'shape-whiteboard-ellipse', 'shape-whiteboard-rounded-rectangle',
  'shape-whiteboard-triangle-up', 'shape-whiteboard-triangle-down', 'shape-whiteboard-diamond',
  'connector-straight', 'connector-elbowed',
])
const singleUseShapeTools = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'frame', 'section', 'text', 'slice', 'pen'])
export function creationToolStaysArmed(
  tool: string,
  mode: 'figma' | 'sketch' = 'figma',
  keepToolSelected = mode === 'figma' ? interfacePreference.getSnapshot().figmaKeepToolSelected : false,
) {
  if (!armedCreationTools.has(tool)) return false
  if (singleUseShapeTools.has(tool)) return mode === 'figma' && Boolean(keepToolSelected)
  return true
}

export function creationPointCount(current: number, delta: number) {
  if (!Number.isFinite(current) || !Number.isFinite(delta)) throw new Error('Invalid polygon point count')
  return Math.max(3, Math.min(MAX_SHAPE_POINTS, Math.round(current) + Math.trunc(delta)))
}

/** Space during a draw moves both corners by the same world delta. `anchor`
 * and `origin` are the anchor and pointer captured when Space went down. */
export function translateCreationAnchor(anchor: Point, origin: Point, pointer: Point): Point {
  return { x: anchor.x + pointer.x - origin.x, y: anchor.y + pointer.y - origin.y }
}

/** Allocate once on pointerdown. All subsequent previews and the commit keep
 * this node's identity, paints, strokes and line vertex/edge identities. */
export function createShapeSeed(kind: ShapeCreationKind | 'graphic', id: string = uid(), points?: number): ShapeCreationSeed {
  const seed = node(kind === 'arrow' ? 'line' : kind === 'graphic' ? 'frame' : kind, 0, 0, CLICK_DEFAULT_SIZE, ['line', 'arrow'].includes(kind) ? 1 : CLICK_DEFAULT_SIZE) as ShapeCreationSeed
  seed.id = id
  if (kind === 'slice') seed.exportSettings = [defaultLayerExportSetting()]
  // Fresh geometric tools use the neutral fill observed in the reference UI.
  // Existing documents and explicitly styled board/pencil tools retain their paints.
  if (kind === 'rectangle' || kind === 'ellipse' || kind === 'polygon' || kind === 'star') seed.fills[0].color = '#d9d9d9'
  if (kind === 'arrow') { seed.name = localizedGeneratedName(interfacePreference.getSnapshot().locale, '箭头', 'Arrow'); seed.strokes[0].endMarker = 'arrow' }
  if (kind === 'graphic') {
    seed.name = '图形'
    seed.graphic = true
    seed.clip = true
    seed.fills = []
  }
  // Sketch's independent Triangle tool passes 3 explicitly. Its Polygon tool
  // uses the native five-sided default; Figma's Polygon remains a triangle.
  const defaultPoints = kind === 'polygon' ? (interfacePreference.getSnapshot().uiMode === 'sketch' ? 5 : 3) : 5
  if (kind === 'polygon' || kind === 'star') seed.points = creationPointCount(points ?? defaultPoints, 0)
  // Set as Default Style applies to new shapes and text, never to frames,
  // sections, or slices.
  const activeMode = interfacePreference.getSnapshot().uiMode
  if (['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'text'].includes(kind)) {
    if (activeMode === 'sketch') {
      applySketchDefaultStyle(seed)
      // New Sketch borders start with centerDashes enabled.
      for (const item of seed.strokes) if (item.centerDashes === undefined) item.centerDashes = true
      // New Sketch text inherits the last used local Color Variable. The
      // commit path validates and drops stale references against its document.
      if (seed.kind === 'text') {
        const stored = readLastColorVariableRecord()
        if (stored?.id && !stored.id.includes('/') && seed.fills[0]?.kind === 'solid') {
          if (stored.color) seed.fills[0].color = stored.color
          seed.bindings = { ...(seed.bindings ?? {}), 'fills.0.color': stored.id }
        }
      }
    } else applyFigmaDefaultStyle(seed)
  }
  return seed
}

/** New pen paths are the only call site; imported/continued paths retain their style. */
export function applyNewPenStyle(seed: DesignNode, closed: boolean, mode: UiMode): void {
  if (mode === 'sketch' && !closed) {
    seed.strokes = [{ ...stroke(SKETCH_PENCIL_COLOR, 1), centerDashes: true }]
    applySketchDefaultStyle(seed)
  }
}

/** Resolve the authored geometry once for both preview and commit. Snapping
 * applies once to each raw endpoint, then constraints operate on those points:
 * square/45-degree constraints therefore cannot become unequal through rounding. */
export function resolveShapeCreation(seed: ShapeCreationSeed, options: ShapeCreationOptions): ShapeCreationResult {
  const { anchor, pointer, screenDistance, shift = false, alt = false, snap = false } = options
  if (![anchor.x, anchor.y, pointer.x, pointer.y, screenDistance].every(Number.isFinite) || screenDistance < 0)
    throw new Error('Invalid shape creation gesture')
  const click = screenDistance < SHAPE_CLICK_DISTANCE
  const centered = alt || (click && options.centerClick === true)
  const lockProportions = interfacePreference.getSnapshot().uiMode !== 'sketch' ||
    sketchLayerPreference.getSnapshot().lockProportionsWithShift
  const constrainShift = shift && lockProportions
  const a = snap ? kernelSnapPoint(anchor) : { ...anchor }
  let delta: Point
  if (click) {
    const width = options.clickSize?.width ?? CLICK_DEFAULT_SIZE
    const height = seed.kind === 'line' ? 0 : options.clickSize?.height ?? CLICK_DEFAULT_SIZE
    delta = { x: width / (centered ? 2 : 1), y: height / (centered ? 2 : 1) }
  } else {
    const b = snap ? kernelSnapPoint(pointer) : pointer
    delta = { x: b.x - a.x, y: b.y - a.y }
    if (constrainShift && seed.kind === 'line') {
      const sector = ((Math.round(Math.atan2(delta.y, delta.x) / (Math.PI / 4)) % 8) + 8) % 8
      const directions: Point[] = [
        { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: -1, y: 1 },
        { x: -1, y: 0 }, { x: -1, y: -1 }, { x: 0, y: -1 }, { x: 1, y: -1 },
      ]
      const direction = directions[sector]
      const extent = direction.x && direction.y ? Math.max(Math.abs(delta.x), Math.abs(delta.y))
        : direction.x ? Math.abs(delta.x) : Math.abs(delta.y)
      delta = { x: direction.x * extent, y: direction.y * extent }
    } else if (constrainShift) {
      const extent = Math.max(Math.abs(delta.x), Math.abs(delta.y))
      delta = { x: Math.sign(delta.x || 1) * extent, y: Math.sign(delta.y || 1) * extent }
    }
  }
  const start = centered ? { x: a.x - delta.x, y: a.y - delta.y } : a
  const end = { x: a.x + delta.x, y: a.y + delta.y }
  const rawWidth = Math.abs(end.x - start.x), rawHeight = Math.abs(end.y - start.y)
  const width = Math.max(seed.kind === 'line' && rawWidth === 0 ? 1 : 0.01, rawWidth)
  const height = Math.max(seed.kind === 'line' && rawHeight === 0 ? 1 : 0.01, rawHeight)
  const bounds: Bounds = {
    x: alt && seed.kind !== 'line' ? a.x - width / 2 : Math.min(start.x, end.x),
    y: alt && seed.kind !== 'line' ? a.y - height / 2 : Math.min(start.y, end.y),
    width, height,
  }
  const result = structuredClone(seed)
  result.transform = [1, 0, 0, 1, bounds.x, bounds.y]
  result.width = width
  result.height = height
  if (seed.kind === 'line') {
    result.network = {
      vertices: [
        { id: `${seed.id}:start`, x: start.x - bounds.x, y: start.y - bounds.y },
        { id: `${seed.id}:end`, x: end.x - bounds.x, y: end.y - bounds.y },
      ],
      edges: [{ id: `${seed.id}:edge`, from: `${seed.id}:start`, to: `${seed.id}:end` }],
      fillRule: 'evenodd',
    }
  }
  // Figma 126 and Sketch 2026: a click is auto-width point text. A drag is a
  // fixed box. Layout then hugs the click to the glyphs; the gesture box is
  // only the pre-layout seed.
  if (seed.kind === 'text') {
    const style = { ...defaultTextStyle(), ...result.textStyle }
    if (click) {
      style.wrap = false
      result.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    } else {
      style.wrap = true
      result.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    }
    result.textStyle = style
  }
  return { node: result, bounds, start, end, click }
}

/** Solid fill shown while a shape is being drawn. Lines use their stroke.
 * The same color is already on the seed, so preview and commit cannot disagree. */
export function creationVisiblePaint(node: { kind: string; fills: ShapeCreationSeed['fills']; strokes: ShapeCreationSeed['strokes'] }): string {
  // Text fill is the glyph color. Painting it across the box hides the type.
  if (node.kind === 'text') return 'none'
  if (node.kind === 'line') {
    const stroke = node.strokes.find(entry => entry.visible && entry.paint.visible && entry.paint.kind === 'solid' && entry.paint.color)
    return stroke?.paint.color || '#303344'
  }
  const fill = node.fills.find(entry => entry.visible && entry.kind === 'solid' && entry.color)
  return fill?.color || 'none'
}

/** Draw the ghost with the same local vertices as the authored shape. */
export function creationPreviewPoints(node: { kind: string; width: number; height: number; points: number; innerRadius: number }): string | null {
  if (node.kind !== 'polygon' && node.kind !== 'star') return null
  const count = creationPointCount(node.points || (node.kind === 'star' ? 5 : 3), 0)
  const inner = node.kind === 'star' ? Math.max(0, Math.min(1, node.innerRadius)) : undefined
  return regularShapePoints(node.width, node.height, count, inner)
    .map(point => `${point.x},${point.y}`).join(' ')
}

/* The committed fill replaces the ghost only after the renderer presents it. */
export function creationGhostNode<T extends { id: string }>(
  preview: T | null,
  held: T | null,
  committedAndPresented: (id: string) => boolean,
): T | null {
  if (preview) return preview
  if (!held || committedAndPresented(held.id)) return null
  return held
}

/** In-progress creation is already in page space. A committed node stores a
 * parent-local transform, so the same camera group must use its world matrix.
 * Otherwise a shape drawn inside a frame is replayed over a different sibling. */
export function creationGhostWorldTransform(
  document: DesignDocument,
  ghost: { id: string; transform: Matrix },
  livePreview: boolean,
): Matrix {
  if (livePreview || !document.nodes[ghost.id]) return ghost.transform
  return worldMatrix(document, ghost.id)
}

/** Keep the ghost only until the committed document is presented once.
 * A later drag replaces that document object and must not resurrect it. */
export function retainHeldCreation(nodeStillExists: boolean, committedDocumentPresented: boolean): boolean {
  return nodeStillExists && !committedDocumentPresented
}

/** True when `siblingIds` (before `stopAtId`, if present) leaves a sibling
 * mask chain open (`sketch_masks::starts`), which would clip newly appended
 * top-level layers on the free page canvas. */
export function hasOpenSiblingMaskChain(
  document: Pick<DesignDocument, 'nodes'>,
  siblingIds: readonly string[],
  stopAtId?: string,
): boolean {
  let open = false
  for (const id of siblingIds) {
    if (id === stopAtId) break
    const sibling = document.nodes[id]
    if (!sibling) continue
    if (sibling.mask && (sibling.maskType === 'shape' || sibling.visible || !!sibling.sketchFade?.enabled)) open = true
    else if (sibling.maskChain === 'break') open = false
  }
  return open
}

/** Newly drawn top-level layers on the unbounded page root must not be
 * swallowed by an earlier unclosed sibling mask chain elsewhere on the page. */
export function breakOpenPageMaskChain(
  document: DesignDocument,
  pageChildren: readonly string[],
  created: DesignNode,
  siblings: Pick<DesignDocument, 'nodes'> = document,
) {
  if (!hasOpenSiblingMaskChain(siblings, pageChildren, created.id)) return
  created.maskChain = 'break'
  if (document.schemaVersion < 4) document.schemaVersion = 4
}
