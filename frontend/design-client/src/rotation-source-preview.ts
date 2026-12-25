import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'
import type { ColorSpace } from './color'
import { isIdentityImageAdjust } from './model'
import { apply, bounds, boxPoints, multiply } from './commands/affine'
import { intersects, unionBounds, type SceneEntry } from './geometry'
import { color_fully_opaque, rotation_source_preview_allowed } from './generated/design-kernel/design_kernel'
import { concealCanvasFeedback, restoreCanvasFeedbackVisibility } from './canvas-move-feedback'
import { selectionChromeChipWidth } from './canvas-measurements'
import { clampRotationHintPosition, elementMatrix, followCamera, formatRotationHint, gestureHoleColor, screenWarp, type FollowCamera, type GestureFollowLayer } from './gesture-follow'
import { uniformCropColor } from './group-drag-preview'
import { retainedCaptureGeometry } from './retained-board-capture'
import { SELECTION_BLUE, SELECTION_MEMBER_STROKE_PX, SELECTION_UNION_STROKE_PX, SIZE_PILL_TEXT } from './selection-blue'
import { selectionMemberCorners } from './selection-outline'
import { selectionSizePillLayout } from './selection-size-label'
import { sourceBitmap } from './source-bitmap'
import { flatRects } from './canvas-smart-guides'

/** Redraw one node's own paint. There is no crop: a viewport slice cannot
 * supply pixels that rotate in from outside the screen, and a framebuffer
 * crop of encoded alpha already contains the background. */
export type RotationBackdropPatch = { box: Bounds; color: string }

export type RotationSourcePlan = {
  box: Bounds
  /** Partition of the visible original footprint. Each patch is a color that
   * is actually behind that rectangle. This is not the immediate parent fill
   * stretched across the whole child. */
  holes: readonly RotationBackdropPatch[]
  /** Axis-aligned ancestor clip in world space. Paint stays the full source
   * rectangle; the clip only hides pixels the ancestors themselves hide. */
  clip?: Bounds
  paint: { kind: 'solid'; color: string } | { kind: 'image'; src: string; fit: 'cover' | 'contain' | 'fill' }
}

export type RotationAncestor = { node: DesignNode; matrix: Matrix }

export type RotationSourceInput = {
  node: DesignNode
  world: Matrix
  others: readonly Bounds[] | Float64Array
  center: Point
  degrees: number
  pageBackground: string
  documentSpace: ColorSpace
  parent: DesignNode | null
  /** Outermost first. Required when `parent` is set. */
  ancestors?: readonly RotationAncestor[]
  /** Document nodes, so a mask under an ancestor can be rejected. */
  nodes?: Readonly<Record<string, DesignNode>>
  grid: boolean
  checkerboard: boolean
  pixelPreview: boolean
}

const AREA_EPS = 1e-6

/** The browser paints this URL once. `?samples=1` is the desktop texel
 * protocol, not a second image; GET of the same path is the PNG. */
export function rotationImageAddress(uri: string): string | null {
  if (/^(?:data:|blob:|https?:|\/)/.test(uri)) return uri
  if (!sourceBitmap(uri)) return null
  const query = uri.indexOf('?')
  return query < 0 ? uri : uri.slice(0, query)
}

function axisAlignedBox(node: DesignNode, world: Matrix): Bounds | null {
  const [a, b, c, d, e, f] = world
  if (![a, b, c, d, e, f, node.width, node.height].every(Number.isFinite)) return null
  if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6 || a <= 1e-6 || d <= 1e-6) return null
  const width = node.width * a
  const height = node.height * d
  if (!(width > AREA_EPS) || !(height > AREA_EPS)) return null
  return { x: e, y: f, width, height }
}

function intersectArea(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right - x <= AREA_EPS || bottom - y <= AREA_EPS) return null
  return { x, y, width: right - x, height: bottom - y }
}

/** `subject` minus `cover`, as up to four rectangles. A cover that contains
 * `subject` leaves nothing. */
function subtractArea(subject: Bounds, cover: Bounds): Bounds[] {
  const inside = intersectArea(subject, cover)
  if (!inside) return [subject]
  const subjectRight = subject.x + subject.width
  const subjectBottom = subject.y + subject.height
  const insideRight = inside.x + inside.width
  const insideBottom = inside.y + inside.height
  if (inside.x - subject.x <= AREA_EPS && inside.y - subject.y <= AREA_EPS &&
      subjectRight - insideRight <= AREA_EPS && subjectBottom - insideBottom <= AREA_EPS) return []
  const pieces: Bounds[] = []
  if (inside.x - subject.x > AREA_EPS) pieces.push({ x: subject.x, y: subject.y, width: inside.x - subject.x, height: subject.height })
  if (subjectRight - insideRight > AREA_EPS) pieces.push({ x: insideRight, y: subject.y, width: subjectRight - insideRight, height: subject.height })
  if (inside.y - subject.y > AREA_EPS) pieces.push({ x: inside.x, y: subject.y, width: inside.width, height: inside.y - subject.y })
  if (subjectBottom - insideBottom > AREA_EPS) pieces.push({ x: inside.x, y: insideBottom, width: inside.width, height: subjectBottom - insideBottom })
  return pieces
}

function opaquePageColor(pageBackground: string): string | null {
  if (!color_fully_opaque(pageBackground, 1)) return null
  return pageBackground.slice(0, 7).toLowerCase()
}

/** Page color behind a top-level object. An ancestor fill is not this color:
 * it covers only that ancestor's own rectangle, and only where outer clips
 * still show it. */
export function rotationBackdropColor(pageBackground: string, parent: DesignNode | null): string | null {
  if (parent) return null
  return opaquePageColor(pageBackground)
}

function rectangularShape(node: DesignNode): boolean {
  return (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section' || node.kind === 'group')
    && !node.network && !node.vectorGeometry && !node.booleanOperation && !node.arc && !node.textPath && node.pathOffset == null
}

function ancestorAllowsBackdrop(node: DesignNode, matrix: Matrix, nodes: RotationSourceInput['nodes']): boolean {
  if (!node.visible || !(node.opacity >= 1 - 1e-9)) return false
  if (node.blend !== 'normal' && node.blend !== 'pass-through') return false
  if (node.mask || node.repeat || node.booleanOperation) return false
  // A Stack/auto-layout ancestor reflows siblings while a child rotates; a
  // boolean operand changes its parent's CSG. Neither can use a static sprite
  // or own-paint preview that skips the live document preview.
  if (node.layout && node.layout.mode !== 'none') return false
  if (!rectangularShape(node)) return false
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return false
  if (node.effects.some(effect => effect.visible)) return false
  if (node.strokes.some(stroke => stroke.visible && stroke.width > 0)) return false
  if (!axisAlignedBox(node, matrix)) return false
  if (node.children.some(id => !nodes?.[id])) return false
  return !node.children.some(id => {
    const child = nodes?.[id]
    return !!child?.visible && !!child.mask
  })
}

type Coverage = { kind: 'clear' } | { kind: 'paint'; box: Bounds; color: string } | { kind: 'unknown'; box: Bounds }

function ancestorCoverage(node: DesignNode, matrix: Matrix, outerClip: Bounds | null): Coverage | null {
  const box = axisAlignedBox(node, matrix)
  if (!box) return null
  const shape = outerClip ? intersectArea(box, outerClip) : box
  if (!shape) return { kind: 'clear' }
  const fills = node.fills.filter(paint => paint.visible && paint.opacity > 0)
  if (!fills.length) return { kind: 'clear' }
  const front = fills[fills.length - 1]
  if (front.kind === 'solid' && front.blend === 'normal' && color_fully_opaque(front.color, front.opacity)) {
    return { kind: 'paint', box: shape, color: front.color.slice(0, 7).toLowerCase() }
  }
  return { kind: 'unknown', box: shape }
}

function overlapsAny(box: Bounds, rects: readonly Bounds[]): boolean {
  return rects.some(rect => intersectArea(box, rect) !== null)
}

/** Visible footprint of `child`, clipped by every ancestor that clips, then
 * split into the front-most opaque color that actually covers each piece.
 * A parent fill that only crosses part of the footprint does not become the
 * color of the rest. */
function proveRotationBackdrop(
  input: RotationSourceInput,
  child: Bounds,
  chain: readonly RotationAncestor[],
): { holes: RotationBackdropPatch[]; clip?: Bounds } | null {
  for (const ancestor of chain) {
    if (!ancestorAllowsBackdrop(ancestor.node, ancestor.matrix, input.nodes)) return null
  }
  let clip: Bounds | undefined
  const outerClips: (Bounds | null)[] = []
  for (const ancestor of chain) {
    // Coverage for this ancestor is restricted by clips above it.
    // Intersect in the original outermost-first order once per prefix.
    outerClips.push(clip ?? null)
    if (!ancestor.node.clip) continue
    const box = axisAlignedBox(ancestor.node, ancestor.matrix)
    if (!box) return null
    const next = clip ? intersectArea(clip, box) : box
    if (!next) return null
    clip = next
  }
  const visible = clip ? intersectArea(child, clip) : child
  if (!visible) return null
  let uncovered = [visible]
  const holes: RotationBackdropPatch[] = []
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const coverage = ancestorCoverage(chain[index].node, chain[index].matrix, outerClips[index])
    if (!coverage) return null
    if (coverage.kind === 'clear') continue
    if (coverage.kind === 'unknown') {
      if (overlapsAny(coverage.box, uncovered)) return null
      continue
    }
    const next: Bounds[] = []
    for (const rect of uncovered) {
      const hit = intersectArea(rect, coverage.box)
      if (!hit) {
        next.push(rect)
        continue
      }
      holes.push({ box: hit, color: coverage.color })
      next.push(...subtractArea(rect, coverage.box))
      if (holes.length > 16 || next.length > 16) return null
    }
    uncovered = next
  }
  if (uncovered.length) {
    const page = opaquePageColor(input.pageBackground)
    if (!page) return null
    for (const rect of uncovered) holes.push({ box: rect, color: page })
  }
  if (!holes.length || holes.length > 16) return null
  return clip ? { holes, clip } : { holes }
}

/** Fast static check before scanning sibling bounds on 40k-node pages. */
export function rotationSourceCandidateBox(
  node: DesignNode | undefined,
  world: Matrix | undefined,
  documentSpace: ColorSpace,
  grid: boolean,
  checkerboard: boolean,
  pixelPreview: boolean,
): Bounds | null {
  if (!node || !world || documentSpace !== 'srgb' || grid || checkerboard || pixelPreview) return null
  if (!node.visible || !(node.opacity >= 1 - 1e-9) || (node.blend !== 'normal' && node.blend !== 'pass-through')) return null
  if (node.kind !== 'rectangle' && node.kind !== 'frame') return null
  if (node.children.length || node.mask || node.repeat || node.network || node.vectorGeometry || node.booleanOperation || node.arc || node.textPath || node.pathOffset != null) return null
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return null
  const fills = node.fills.filter(paint => paint.visible && paint.opacity > 0)
  if (fills.length !== 1 || fills[0].blend !== 'normal') return null
  if (fills[0].kind !== 'solid' && !(fills[0].kind === 'image' && fills[0].image)) return null
  return axisAlignedBox(node, world)
}

export type RotationGestureObstacles = {
  ancestors: RotationAncestor[]
  others: Float64Array
}

/** Capture ancestor transforms and nearby non-moving obstacle bounds once per
 * rotation gesture. Returns null when the candidate or an ancestor is missing
 * from the source scene snapshot. */
export function collectRotationGestureObstacles(
  nodes: Readonly<Record<string, DesignNode>>,
  listed: readonly SceneEntry[],
  ids: readonly string[],
  candidateBox: Bounds,
  center: Point,
  entryById?: ReadonlyMap<string, SceneEntry>,
): RotationGestureObstacles | null {
  const id = ids[0]
  const self = entryById?.get(id) ?? listed.find(entry => entry.id === id)
  if (!self) return null
  const ancestors: RotationAncestor[] = []
  for (const ancestorId of self.ancestors) {
    const item = entryById?.get(ancestorId) ?? listed.find(entry => entry.id === ancestorId)
    const ancestor = nodes[ancestorId]
    if (!item || !ancestor) return null
    ancestors.push({ node: ancestor, matrix: item.matrix })
  }
  const moving = new Set(ids)
  const ancestorIds = new Set(ancestors.map(ancestor => ancestor.node.id))
  const maxCornerRadius = Math.max(
    Math.hypot(candidateBox.x - center.x, candidateBox.y - center.y),
    Math.hypot(candidateBox.x + candidateBox.width - center.x, candidateBox.y - center.y),
    Math.hypot(candidateBox.x - center.x, candidateBox.y + candidateBox.height - center.y),
    Math.hypot(candidateBox.x + candidateBox.width - center.x, candidateBox.y + candidateBox.height - center.y),
  ) + 2
  const minX = center.x - maxCornerRadius, maxX = center.x + maxCornerRadius
  const minY = center.y - maxCornerRadius, maxY = center.y + maxCornerRadius
  const nearby: Bounds[] = []
  for (let i = 0; i < listed.length; i++) {
    const entry = listed[i]
    if (entry.id === id || ancestorIds.has(entry.id) || entry.ancestors.some(ancestor => moving.has(ancestor))) continue
    const b = entry.bounds
    if (b.x + b.width < minX || b.x > maxX || b.y + b.height < minY || b.y > maxY) continue
    nearby.push(b)
  }
  return { ancestors, others: flatRects(nearby) }
}

/** Static proof result shared across pointer samples for one rotation source.
 * Degrees and the kernel's `rotation_source_preview_allowed` verdict are
 * deliberately not part of it. */
export type PreparedRotationSource = {
  readonly box: Bounds
  readonly holes: readonly RotationBackdropPatch[]
  readonly clip?: Bounds
  readonly paint: RotationSourcePlan['paint']
  readonly fillColor: string
  readonly fillOpacity: number
  readonly image: boolean
  readonly backdrop: boolean
  readonly effects: boolean
  readonly strokes: boolean
}

const IMAGE_ADJUST_KEYS = [
  'exposure', 'contrast', 'temperature', 'tint', 'highlights', 'shadows', 'color',
  'detail', 'vignette', 'brightness', 'highlightShadowThreshold',
] as const

type StaticFillSnapshot = {
  visible: boolean
  opacity: number
  kind: string
  blend: string
  color: string
  image: string | null
  fit: string
  transform: boolean
  adjust: (number | undefined)[] | null
  tile: boolean
}

type StaticEffectSnapshot = { visible: boolean; kind: string }
type StaticStrokeSnapshot = { visible: boolean; width: number }

type StaticNodeSnapshot = {
  node: DesignNode
  kind: string
  visible: boolean
  opacity: number
  blend: string
  width: number
  height: number
  children: string[]
  mask: boolean
  repeat: boolean
  network: boolean
  vectorGeometry: boolean
  booleanOperation: boolean
  arc: boolean
  textPath: boolean
  pathOffsetNull: boolean
  cornerRadius: number | undefined
  radii: number[]
  smoothing: number
  clip: boolean
  layoutReject: boolean
  fills: StaticFillSnapshot[]
  effects: StaticEffectSnapshot[]
  strokes: StaticStrokeSnapshot[]
}

type StaticAncestorSnapshot = { node: StaticNodeSnapshot; matrix: number[] }
type StaticNodeLookup = { id: string; node: DesignNode | null; visible: boolean; mask: boolean }
type StaticNodesSnapshot = { ref: RotationSourceInput['nodes']; lookups: StaticNodeLookup[] }

type StaticOthersSnapshot = {
  view: boolean
  ref: unknown
  values: number[]
}

type StaticSourceSnapshot = {
  node: StaticNodeSnapshot
  world: number[]
  center: number[]
  pageBackground: string
  documentSpace: ColorSpace
  parent: DesignNode | null
  ancestors: StaticAncestorSnapshot[]
  nodes: StaticNodesSnapshot
  others: StaticOthersSnapshot
  grid: boolean
  checkerboard: boolean
  pixelPreview: boolean
}

type RotationSourceCacheEntry = {
  snapshot: StaticSourceSnapshot
  prepared: PreparedRotationSource | null
}

const MAX_ROTATION_SOURCE_CACHE = 8
const rotationSourceCache: RotationSourceCacheEntry[] = []
const preparedRotationSnapshots = new WeakMap<PreparedRotationSource, StaticSourceSnapshot>()

function captureMatrix(matrix: Matrix): number[] {
  return [matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]]
}

function sameMatrix(matrix: Matrix, snapshot: readonly number[]): boolean {
  return Object.is(matrix[0], snapshot[0]) && Object.is(matrix[1], snapshot[1]) &&
    Object.is(matrix[2], snapshot[2]) && Object.is(matrix[3], snapshot[3]) &&
    Object.is(matrix[4], snapshot[4]) && Object.is(matrix[5], snapshot[5])
}

function captureStaticFill(fill: DesignNode['fills'][number]): StaticFillSnapshot {
  const adjust = fill.adjust
  return {
    visible: Boolean(fill.visible),
    opacity: fill.opacity,
    kind: fill.kind,
    blend: fill.blend,
    color: fill.color,
    image: fill.image ?? null,
    fit: fill.fit,
    transform: Boolean(fill.transform),
    adjust: adjust ? IMAGE_ADJUST_KEYS.map(key => adjust[key]) : null,
    tile: Boolean(fill.tile && fill.tile.mode !== 'none'),
  }
}

function sameStaticAdjust(adjust: DesignNode['fills'][number]['adjust'], snapshot: readonly (number | undefined)[] | null): boolean {
  if (!adjust) return snapshot === null
  if (!snapshot) return false
  for (let index = 0; index < IMAGE_ADJUST_KEYS.length; index += 1) {
    if (!Object.is(adjust[IMAGE_ADJUST_KEYS[index]], snapshot[index])) return false
  }
  return true
}

function sameStaticFill(fill: DesignNode['fills'][number], snapshot: StaticFillSnapshot): boolean {
  return Boolean(fill.visible) === snapshot.visible &&
    Object.is(fill.opacity, snapshot.opacity) &&
    fill.kind === snapshot.kind && fill.blend === snapshot.blend && fill.color === snapshot.color &&
    (fill.image ?? null) === snapshot.image && fill.fit === snapshot.fit &&
    Boolean(fill.transform) === snapshot.transform &&
    sameStaticAdjust(fill.adjust, snapshot.adjust) &&
    Boolean(fill.tile && fill.tile.mode !== 'none') === snapshot.tile
}

function captureStaticNode(node: DesignNode): StaticNodeSnapshot {
  return {
    node,
    kind: node.kind,
    visible: Boolean(node.visible),
    opacity: node.opacity,
    blend: node.blend,
    width: node.width,
    height: node.height,
    children: node.children.slice(),
    mask: Boolean(node.mask),
    repeat: Boolean(node.repeat),
    network: Boolean(node.network),
    vectorGeometry: Boolean(node.vectorGeometry),
    booleanOperation: Boolean(node.booleanOperation),
    arc: Boolean(node.arc),
    textPath: Boolean(node.textPath),
    pathOffsetNull: node.pathOffset == null,
    cornerRadius: node.cornerRadius,
    radii: node.radii.slice(),
    smoothing: node.smoothing,
    clip: Boolean(node.clip),
    layoutReject: Boolean(node.layout && node.layout.mode !== 'none'),
    fills: node.fills.map(captureStaticFill),
    effects: node.effects.map(effect => ({ visible: Boolean(effect.visible), kind: effect.kind })),
    strokes: node.strokes.map(stroke => ({ visible: Boolean(stroke.visible), width: stroke.width })),
  }
}

function sameStaticNode(snapshot: StaticNodeSnapshot, node: DesignNode): boolean {
  if (node !== snapshot.node || node.kind !== snapshot.kind ||
      Boolean(node.visible) !== snapshot.visible || !Object.is(node.opacity, snapshot.opacity) ||
      node.blend !== snapshot.blend || !Object.is(node.width, snapshot.width) ||
      !Object.is(node.height, snapshot.height) || Boolean(node.mask) !== snapshot.mask ||
      Boolean(node.repeat) !== snapshot.repeat || Boolean(node.network) !== snapshot.network ||
      Boolean(node.vectorGeometry) !== snapshot.vectorGeometry ||
      Boolean(node.booleanOperation) !== snapshot.booleanOperation || Boolean(node.arc) !== snapshot.arc ||
      Boolean(node.textPath) !== snapshot.textPath || (node.pathOffset == null) !== snapshot.pathOffsetNull ||
      !Object.is(node.cornerRadius, snapshot.cornerRadius) ||
      !Object.is(node.smoothing, snapshot.smoothing) || Boolean(node.clip) !== snapshot.clip ||
      Boolean(node.layout && node.layout.mode !== 'none') !== snapshot.layoutReject) return false
  if (node.children.length !== snapshot.children.length) return false
  for (let index = 0; index < snapshot.children.length; index += 1) {
    if (node.children[index] !== snapshot.children[index]) return false
  }
  if (node.radii.length !== snapshot.radii.length) return false
  for (let index = 0; index < snapshot.radii.length; index += 1) {
    if (!Object.is(node.radii[index], snapshot.radii[index])) return false
  }
  if (node.fills.length !== snapshot.fills.length) return false
  for (let index = 0; index < snapshot.fills.length; index += 1) {
    const fill = node.fills[index]
    if (!fill || !sameStaticFill(fill, snapshot.fills[index])) return false
  }
  if (node.effects.length !== snapshot.effects.length) return false
  for (let index = 0; index < snapshot.effects.length; index += 1) {
    const effect = node.effects[index]
    if (!effect || Boolean(effect.visible) !== snapshot.effects[index].visible ||
        effect.kind !== snapshot.effects[index].kind) return false
  }
  if (node.strokes.length !== snapshot.strokes.length) return false
  for (let index = 0; index < snapshot.strokes.length; index += 1) {
    const stroke = node.strokes[index]
    if (!stroke || Boolean(stroke.visible) !== snapshot.strokes[index].visible ||
        !Object.is(stroke.width, snapshot.strokes[index].width)) return false
  }
  return true
}

function captureStaticNodes(input: RotationSourceInput, chain: readonly RotationAncestor[]): StaticNodesSnapshot {
  const lookups: StaticNodeLookup[] = []
  for (const ancestor of chain) {
    for (const id of ancestor.node.children) {
      const child = input.nodes?.[id]
      lookups.push({
        id,
        node: child ?? null,
        visible: Boolean(child?.visible),
        mask: Boolean(child?.mask),
      })
    }
  }
  return { ref: input.nodes, lookups }
}

function sameStaticNodes(snapshot: StaticNodesSnapshot, input: RotationSourceInput): boolean {
  if (input.nodes !== snapshot.ref) return false
  for (const lookup of snapshot.lookups) {
    const child = input.nodes?.[lookup.id]
    if ((child ?? null) !== lookup.node) return false
    if (Boolean(child?.visible) !== lookup.visible || Boolean(child?.mask) !== lookup.mask) return false
  }
  return true
}

function captureStaticOthers(others: RotationSourceInput['others']): StaticOthersSnapshot {
  if (ArrayBuffer.isView(others)) {
    const source = others as unknown as ArrayLike<number>
    const length = typeof source.length === 'number' ? source.length : 0
    const values = new Array<number>(length)
    for (let index = 0; index < length; index += 1) values[index] = source[index]
    return { view: true, ref: others, values }
  }
  const values = new Array<number>(others.length * 4)
  for (let index = 0; index < others.length; index += 1) {
    const rect = others[index]
    const offset = index * 4
    values[offset] = rect.x
    values[offset + 1] = rect.y
    values[offset + 2] = rect.width
    values[offset + 3] = rect.height
  }
  return { view: false, ref: others, values }
}

function sameStaticOthers(snapshot: StaticOthersSnapshot, others: RotationSourceInput['others']): boolean {
  if (snapshot.ref !== others) return false
  if (ArrayBuffer.isView(others)) {
    if (!snapshot.view) return false
    const source = others as unknown as ArrayLike<number>
    const length = typeof source.length === 'number' ? source.length : 0
    if (length !== snapshot.values.length) return false
    for (let index = 0; index < length; index += 1) {
      if (!Object.is(source[index], snapshot.values[index])) return false
    }
    return true
  }
  if (snapshot.view || others.length * 4 !== snapshot.values.length) return false
  for (let index = 0; index < others.length; index += 1) {
    const rect = others[index]
    const offset = index * 4
    if (!Object.is(rect.x, snapshot.values[offset]) || !Object.is(rect.y, snapshot.values[offset + 1]) ||
        !Object.is(rect.width, snapshot.values[offset + 2]) || !Object.is(rect.height, snapshot.values[offset + 3])) return false
  }
  return true
}

function captureStaticSnapshot(input: RotationSourceInput): StaticSourceSnapshot {
  const chain = input.ancestors ?? []
  return {
    node: captureStaticNode(input.node),
    world: captureMatrix(input.world),
    center: [input.center.x, input.center.y],
    pageBackground: input.pageBackground,
    documentSpace: input.documentSpace,
    parent: input.parent,
    ancestors: chain.map(ancestor => ({ node: captureStaticNode(ancestor.node), matrix: captureMatrix(ancestor.matrix) })),
    nodes: captureStaticNodes(input, chain),
    others: captureStaticOthers(input.others),
    grid: input.grid,
    checkerboard: input.checkerboard,
    pixelPreview: input.pixelPreview,
  }
}

function sameStaticSnapshot(snapshot: StaticSourceSnapshot, input: RotationSourceInput): boolean {
  if (!sameStaticNode(snapshot.node, input.node)) return false
  if (!sameMatrix(input.world, snapshot.world)) return false
  if (!Object.is(input.center.x, snapshot.center[0]) || !Object.is(input.center.y, snapshot.center[1])) return false
  if (input.pageBackground !== snapshot.pageBackground || input.documentSpace !== snapshot.documentSpace ||
      input.parent !== snapshot.parent || input.grid !== snapshot.grid ||
      input.checkerboard !== snapshot.checkerboard || input.pixelPreview !== snapshot.pixelPreview) return false
  const chain = input.ancestors ?? []
  if (chain.length !== snapshot.ancestors.length) return false
  for (let index = 0; index < chain.length; index += 1) {
    const ancestor = chain[index]
    const saved = snapshot.ancestors[index]
    if (!sameStaticNode(saved.node, ancestor.node) || !sameMatrix(ancestor.matrix, saved.matrix)) return false
  }
  return sameStaticNodes(snapshot.nodes, input) && sameStaticOthers(snapshot.others, input.others)
}

function buildPreparedRotationSource(input: RotationSourceInput): PreparedRotationSource | null {
  const { node } = input
  // CSS paint has sRGB semantics. A parent is allowed only when the backdrop
  // under the visible footprint is a proven partition of opaque rectangles.
  if (input.documentSpace !== 'srgb') return null
  if (input.grid || input.checkerboard || input.pixelPreview) return null
  const chain = input.ancestors ?? []
  if (input.parent) {
    if (!chain.length || chain[chain.length - 1].node !== input.parent) return null
  } else if (chain.length) return null
  if (!node.visible || !(node.opacity >= 1 - 1e-9) || (node.blend !== 'normal' && node.blend !== 'pass-through')) return null
  if (node.kind !== 'rectangle' && node.kind !== 'frame') return null
  if (node.children.length || node.mask || node.repeat || node.network || node.vectorGeometry || node.booleanOperation || node.arc || node.textPath || node.pathOffset != null) return null
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return null
  const box = axisAlignedBox(node, input.world)
  if (!box || !Number.isFinite(input.center.x) || !Number.isFinite(input.center.y)) return null
  const proven = proveRotationBackdrop(input, box, chain)
  if (!proven) return null
  const fills = node.fills.filter(paint => paint.visible && paint.opacity > 0)
  if (fills.length !== 1) return null
  const fill = fills[0]
  if (fill.blend !== 'normal') return null
  const backdrop = node.effects.some(effect => effect.visible && (effect.kind === 'background-blur' || effect.kind === 'glass'))
  const effects = node.effects.some(effect => effect.visible)
  const strokes = node.strokes.some(stroke => stroke.visible)
  let image = false
  let paint: RotationSourcePlan['paint']
  if (fill.kind === 'solid') {
    paint = { kind: 'solid', color: fill.color.slice(0, 7) }
  } else if (fill.kind === 'image' && fill.image) {
    const src = rotationImageAddress(fill.image)
    if (!src) return null
    if (fill.transform || (fill.adjust && !isIdentityImageAdjust(fill.adjust)) || (fill.tile && fill.tile.mode !== 'none')) return null
    image = true
    paint = { kind: 'image', src, fit: fill.fit === 'stretch' ? 'fill' : fill.fit }
  } else {
    return null
  }
  return {
    box,
    holes: proven.holes,
    ...(proven.clip ? { clip: proven.clip } : {}),
    paint,
    fillColor: fill.color,
    fillOpacity: fill.opacity,
    image,
    backdrop,
    effects,
    strokes,
  }
}

function cachedRotationSource(input: RotationSourceInput): PreparedRotationSource | null {
  for (let index = rotationSourceCache.length - 1; index >= 0; index -= 1) {
    const entry = rotationSourceCache[index]
    if (!sameStaticSnapshot(entry.snapshot, input)) continue
    if (index !== rotationSourceCache.length - 1) {
      rotationSourceCache.splice(index, 1)
      rotationSourceCache.push(entry)
    }
    return entry.prepared
  }
  const snapshot = captureStaticSnapshot(input)
  const prepared = buildPreparedRotationSource(input)
  if (prepared) preparedRotationSnapshots.set(prepared, snapshot)
  rotationSourceCache.push({ snapshot, prepared })
  if (rotationSourceCache.length > MAX_ROTATION_SOURCE_CACHE) rotationSourceCache.shift()
  return prepared
}

/** Build and memoize the static part of a rotation-source plan. Callers that
 * sample degrees repeatedly can prepare once and pass it to rotationSourcePlan;
 * the plan still validates the static snapshot and re-runs the kernel check. */
export function prepareRotationSource(input: RotationSourceInput): PreparedRotationSource | null {
  return cachedRotationSource(input)
}

export function rotationSourcePlan(input: RotationSourceInput, prepared?: PreparedRotationSource | null): RotationSourcePlan | null {
  let data: PreparedRotationSource | null
  if (prepared) {
    const snapshot = preparedRotationSnapshots.get(prepared)
    data = snapshot && sameStaticSnapshot(snapshot, input) ? prepared : cachedRotationSource(input)
  } else {
    data = cachedRotationSource(input)
  }
  if (!data) return null
  if (!Number.isFinite(input.degrees) || !Number.isFinite(input.center.x) || !Number.isFinite(input.center.y)) return null
  const others = ArrayBuffer.isView(input.others) ? input.others : flatRects(input.others)
  if (!rotation_source_preview_allowed(
    data.fillColor, data.fillOpacity, data.image, data.backdrop, data.effects, data.strokes,
    data.box.x, data.box.y, data.box.width, data.box.height,
    input.center.x, input.center.y, input.degrees, others,
  )) return null
  return data.clip
    ? { box: data.box, holes: data.holes, clip: data.clip, paint: data.paint }
    : { box: data.box, holes: data.holes, paint: data.paint }
}

export type RotationGesturePlan = {
  /** Evaluate one angle against the captured private gesture snapshot. */
  plan(degrees: number): RotationSourcePlan | null
}

/** Capture a gesture-private rotation source once. Callers own immutable
 * source nodes, matrices and packed obstacles for the drag lifetime, so angle
 * samples only re-run the exact collision admission. Use rotationSourcePlan
 * for mutable or externally supplied inputs. */
export function prepareRotationGesturePlan(input: RotationSourceInput): RotationGesturePlan | null {
  const prepared = prepareRotationSource(input)
  if (!prepared) return null
  const others = ArrayBuffer.isView(input.others) ? input.others as Float64Array : flatRects(input.others)
  const center = input.center
  const plan = prepared.clip
    ? { box: prepared.box, holes: prepared.holes, clip: prepared.clip, paint: prepared.paint }
    : { box: prepared.box, holes: prepared.holes, paint: prepared.paint }
  return {
    plan(degrees) {
      if (!Number.isFinite(degrees) || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return null
      if (!rotation_source_preview_allowed(
        prepared.fillColor, prepared.fillOpacity, prepared.image, prepared.backdrop, prepared.effects, prepared.strokes,
        prepared.box.x, prepared.box.y, prepared.box.width, prepared.box.height,
        center.x, center.y, degrees, others,
      )) return null
      return plan
    },
  }
}

function pointInConvex(point: Point, corners: readonly Point[]): boolean {
  let sign = 0
  for (let index = 0; index < corners.length; index++) {
    const a = corners[index]
    const b = corners[(index + 1) % corners.length]
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
    if (Math.abs(cross) <= 1e-6) continue
    const next = Math.sign(cross)
    if (sign && next !== sign) return false
    sign = next
  }
  return sign !== 0
}

/** Screen point covered by the full source rectangle after `delta`. */
export function rotationSourceCoversScreen(box: Bounds, view: FollowCamera, delta: Matrix, screen: Point): boolean {
  const camera = followCamera(view)
  return pointInConvex(screen, boxPoints(box).map(corner => apply(camera, apply(delta, corner))))
}

function screenRect(box: Bounds, view: FollowCamera) {
  return {
    x: view.x + box.x * view.zoom,
    y: view.y + box.y * view.zoom,
    width: box.width * view.zoom,
    height: box.height * view.zoom,
  }
}

/** Place the node's own paint on top of the stationary page. Each hole is a
 * proven backdrop rectangle. Incoming pixels come from the full source
 * rectangle, not from a captured viewport slice. */
export function mountRotationSource(host: HTMLElement, options: {
  plan: RotationSourcePlan
  view: FollowCamera
  viewport: { width: number; height: number }
  corners: readonly Point[]
  drawSelection: boolean
  selectionColor?: string
  sizeLabel?: string
  sizePillFill?: string
  ids: readonly string[]
  onRotationHint?: (screen: Point, degrees: number) => void
  onDestroy?: () => void
  onPaintError?: () => void
}): GestureFollowLayer | null {
  const { plan, view } = options
  if (!(view.zoom > 0) || !(options.viewport.width > 0) || !(options.viewport.height > 0)) return null
  const warp0 = screenWarp(view, [1, 0, 0, 1, 0, 0])
  if (!warp0) return null
  const rect = screenRect(plan.box, view)
  const root = document.createElement('div')
  root.dataset.testid = 'rotation-source-preview'
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none', overflow: 'hidden',
  })
  const worldView = {
    x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: options.viewport.width / view.zoom, height: options.viewport.height / view.zoom,
  }
  const patches: HTMLElement[] = []
  for (const hole of plan.holes) {
    const visible = intersectArea(hole.box, worldView)
    if (!visible) continue
    const holeScreen = screenRect(visible, view)
    const patch = document.createElement('div')
    patch.dataset.testid = 'rotation-source-hole'
    patch.dataset.holeColor = hole.color
    Object.assign(patch.style, {
      position: 'absolute', left: `${holeScreen.x}px`, top: `${holeScreen.y}px`,
      width: `${holeScreen.width}px`, height: `${holeScreen.height}px`, background: hole.color,
    })
    root.append(patch)
    patches.push(patch)
  }
  const clipScreen = plan.clip ? screenRect(plan.clip, view) : null
  const paintHost = document.createElement('div')
  if (clipScreen) {
    paintHost.dataset.testid = 'rotation-source-clip'
    Object.assign(paintHost.style, {
      position: 'absolute', overflow: 'hidden',
      left: `${clipScreen.x}px`, top: `${clipScreen.y}px`,
      width: `${clipScreen.width}px`, height: `${clipScreen.height}px`,
    })
  } else Object.assign(paintHost.style, { position: 'absolute', inset: '0', overflow: 'visible' })
  const source = document.createElement('div')
  source.dataset.testid = 'rotation-source-paint'
  source.dataset.sourceBox = `${plan.box.x},${plan.box.y},${plan.box.width},${plan.box.height}`
  Object.assign(source.style, {
    position: 'absolute', left: `${rect.x - (clipScreen?.x ?? 0)}px`, top: `${rect.y - (clipScreen?.y ?? 0)}px`,
    width: `${rect.width}px`, height: `${rect.height}px`,
    transformOrigin: '0 0', willChange: 'transform',
  })
  let paintFailed = false
  let destroyed = false
  let destroyPaint: (() => void) | undefined
  let cleanupImageListeners: (() => void) | undefined
  if (plan.paint.kind === 'solid') source.style.background = plan.paint.color
  else {
    source.style.visibility = 'hidden'
    for (const patch of patches) patch.style.visibility = 'hidden'
    const image = document.createElement('img')
    image.alt = ''
    image.draggable = false
    const reveal = () => {
      if (destroyed) return
      source.style.visibility = ''
      for (const patch of patches) patch.style.visibility = ''
    }
    const onError = () => {
      if (destroyed) return
      paintFailed = true
      options.onPaintError?.()
      destroyPaint?.()
    }
    cleanupImageListeners = () => {
      image.removeEventListener('load', reveal)
      image.removeEventListener('error', onError)
      image.src = ''
    }
    image.addEventListener('load', reveal)
    image.addEventListener('error', onError)
    image.src = plan.paint.src
    if (image.complete && image.naturalWidth > 0) reveal()
    Object.assign(image.style, { width: '100%', height: '100%', objectFit: plan.paint.fit, display: 'block' })
    source.append(image)
  }
  paintHost.append(source)
  root.append(paintHost)
  const hidden = new Map<SVGElement, string>()
  concealCanvasFeedback(host, options.ids, hidden)
  let polygon: SVGPolygonElement | undefined
  let pillGroup: SVGGElement | undefined
  let pillRect: SVGRectElement | undefined
  let pillText: SVGTextElement | undefined
  if (options.drawSelection && options.corners.length >= 3) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', String(options.viewport.width))
    svg.setAttribute('height', String(options.viewport.height))
    Object.assign(svg.style, { position: 'absolute', inset: '0', overflow: 'visible' })
    polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    polygon.setAttribute('fill', 'none')
    polygon.setAttribute('stroke', options.selectionColor ?? SELECTION_BLUE)
    polygon.setAttribute('stroke-width', String(SELECTION_UNION_STROKE_PX))
    svg.append(polygon)
    if (options.sizeLabel) {
      pillGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      pillGroup.dataset.testid = 'rotation-source-size'
      pillRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      pillRect.setAttribute('class', 'selection-chrome-frame selection-size-pill')
      pillRect.setAttribute('rx', '4')
      pillRect.setAttribute('fill', options.sizePillFill ?? options.selectionColor ?? SELECTION_BLUE)
      pillText = document.createElementNS('http://www.w3.org/2000/svg', 'text')
      pillText.setAttribute('text-anchor', 'middle')
      pillText.setAttribute('font-size', '10')
      pillText.setAttribute('fill', SIZE_PILL_TEXT)
      pillText.textContent = options.sizeLabel
      pillGroup.append(pillRect, pillText)
      svg.append(pillGroup)
    }
    root.append(svg)
  }
  let ownedHint: HTMLDivElement | undefined
  if (!options.onRotationHint) {
    ownedHint = document.createElement('div')
    ownedHint.className = 'canvas-rotation-hint'
    ownedHint.dataset.testid = 'rotation-feedback'
    ownedHint.setAttribute('role', 'status')
    ownedHint.style.left = '0'
    ownedHint.style.top = '0'
    ownedHint.style.display = 'none'
    root.append(ownedHint)
  }
  host.append(root)
  let holding = false
  let waiting: import('./model').DesignDocument | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let baseDelta: Matrix | undefined
  let lastDelta: Matrix | undefined
  const layer: GestureFollowLayer = {
    ids: options.ids, rotatable: true, rotationSource: true,
    get holding() { return holding },
    get waiting() { return waiting },
    reconceal(next) { if (!destroyed) concealCanvasFeedback(next, options.ids, hidden) },
    place(worldDelta, screen, degrees) {
      if (destroyed) return
      const effective = baseDelta ? multiply(worldDelta, baseDelta) : worldDelta
      const warp = screenWarp(view, effective)
      if (!warp) return
      lastDelta = effective
      source.style.transform = `matrix(${elementMatrix(warp, rect).join(',')})`
      if (polygon) {
        const camera = followCamera(view)
        const rotatedWorld = options.corners.map(corner => apply(effective, corner))
        polygon.setAttribute('points', rotatedWorld.map(corner => {
          const at = apply(camera, corner)
          return `${at.x},${at.y}`
        }).join(' '))
        if (pillGroup && pillRect && pillText && options.sizeLabel) {
          const layout = selectionSizePillLayout(rotatedWorld, bounds(rotatedWorld))
          const screenAnchor = apply(camera, layout.anchor)
          const boxW = selectionChromeChipWidth(options.sizeLabel, 10) + 12
          const boxH = 18
          const textY = screenAnchor.y + layout.offsetY
          pillRect.setAttribute('x', String(screenAnchor.x - boxW / 2))
          pillRect.setAttribute('y', String(textY - 13))
          pillRect.setAttribute('width', String(boxW))
          pillRect.setAttribute('height', String(boxH))
          pillText.setAttribute('x', String(screenAnchor.x))
          pillText.setAttribute('y', String(textY))
          const roundedAngle = Math.abs(layout.angle) >= 1e-4 ? Math.round(layout.angle * 100) / 100 : 0
          if (roundedAngle !== 0) {
            pillGroup.setAttribute('transform', `rotate(${layout.angle} ${screenAnchor.x} ${screenAnchor.y})`)
            pillGroup.dataset.pillAngle = String(roundedAngle)
          } else {
            pillGroup.removeAttribute('transform')
            delete pillGroup.dataset.pillAngle
          }
        }
      }
      if (degrees !== undefined) {
        if (options.onRotationHint) options.onRotationHint(screen, degrees)
        else if (ownedHint) {
          const clamped = clampRotationHintPosition(screen, options.viewport)
          ownedHint.style.display = 'block'
          ownedHint.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
          ownedHint.textContent = formatRotationHint(degrees)
        }
      } else if (ownedHint) {
        ownedHint.style.display = 'none'
      }
    },
    holdForCommit() {
      holding = true
      baseDelta = lastDelta
      if (ownedHint) ownedHint.style.display = 'none'
    },
    reclaim() {
      clearTimeout(timer)
      timer = undefined
      waiting = undefined
      holding = false
    },
    waitFor(next) {
      holding = true
      waiting = next
      clearTimeout(timer)
      timer = setTimeout(() => layer.destroy(), 1500)
    },
    releaseIfPresented(frame) {
      if (frame && waiting && frame.document === waiting && !frame.preview) layer.destroy()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      holding = false
      waiting = undefined
      clearTimeout(timer)
      cleanupImageListeners?.()
      cleanupImageListeners = undefined
      restoreCanvasFeedbackVisibility(hidden)
      root.remove()
      options.onDestroy?.()
    },
  }
  destroyPaint = () => layer.destroy()
  if (paintFailed) queueMicrotask(() => { if (!destroyed) layer.destroy() })
  return layer
}

/** Scene entry metadata used to plan live captured-layer composited rotation
 * for general single layers (ellipse, text, vector, group, rounded rect,
 * strokes, effects, opacity < 1, wide-gamut) and multi-selection. */
export type RotationCompositeEntry = {
  id: string
  parent: string
  bounds: Bounds
  hitBounds?: Bounds
  ancestors: readonly string[]
  matrix: Matrix
}

export type RotationCompositeSprite = {
  /** World-space padded capture footprint for one selected root or merged cluster. */
  box: Bounds
  /** Optional stationary axis-aligned ancestor clip in world space. */
  clip?: Bounds
  /** Exact proven opaque ancestor/page backdrop rectangles when available. */
  holes?: readonly RotationBackdropPatch[]
  /** Fallback solid fill color if border sampling is unavailable. */
  fallbackHoleColor: string
}

export type RotationCompositePlan = {
  sprites: readonly RotationCompositeSprite[]
  ids: readonly string[]
}

// The plan's public pixel geometry stays unchanged; retain a bounded,
 // non-owning collision certificate only for plans built from a real scene.
const rotationCompositeCollision = new WeakMap<RotationCompositePlan, {
  envelope: Bounds; stationary: Bounds[]; overflow: boolean
}>()

export function rotationCompositeFits(plan: RotationCompositePlan, matrix: Matrix): boolean {
  const proof = rotationCompositeCollision.get(plan)
  if (!proof) return true
  if (proof.overflow || !matrix.every(Number.isFinite)) return false
  return plan.sprites.every(({box}) => {
    const target = bounds(boxPoints(box).map(point => apply(matrix, point)))
    const envelope = proof.envelope
    return target.x >= envelope.x - AREA_EPS && target.y >= envelope.y - AREA_EPS &&
      target.x + target.width <= envelope.x + envelope.width + AREA_EPS &&
      target.y + target.height <= envelope.y + envelope.height + AREA_EPS &&
      !proof.stationary.some(stationary => intersects(target, stationary))
  })
}

export type RotationCompositeLayer = GestureFollowLayer & {
  readonly composite: true
  readonly spriteCount: number
  canPlace(matrix: Matrix): boolean
}

export function rotationCompositeMemberCorners(
  source: DesignDocument, ids: readonly string[], listed: readonly SceneEntry[],
  useListed: boolean, currentById: ReadonlyMap<string, SceneEntry>,
): Point[][] | undefined {
  if (ids.length < 2) return undefined
  const byId = useListed ? new Map(listed.map(entry => [entry.id, entry])) : currentById
  return ids.flatMap(id => {
    const entry = byId.get(id)
    const corners = entry ? selectionMemberCorners(source, id, entry.matrix) : null
    return corners ? [corners] : []
  })
}

export function isRotationCompositeLayer(layer: GestureFollowLayer | null | undefined): layer is RotationCompositeLayer {
  return !!layer && (layer as RotationCompositeLayer).composite === true
}

const MAX_COMPOSITE_ROOTS = 64

function finiteCompositeBox(box: Bounds): boolean {
  return [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > AREA_EPS && box.height > AREA_EPS
}

function zoomBlurPad(node: DesignNode, effect: DesignNode['effects'][number]): number {
  const amount = effect.zoomBlur?.amount ?? effect.radius
  if (!(amount > 0)) return 0
  const near = Math.max(1e-6, Math.min(Math.pow(0.98, amount), Math.exp(-amount / 50)))
  const factor = Math.min(16, 1 / near - 1)
  const cx = (effect.zoomBlur?.center?.[0] ?? 0.5) * node.width
  const cy = (effect.zoomBlur?.center?.[1] ?? 0.5) * node.height
  const maxDist = Math.max(
    Math.hypot(0 - cx, 0 - cy),
    Math.hypot(node.width - cx, 0 - cy),
    Math.hypot(0 - cx, node.height - cy),
    Math.hypot(node.width - cx, node.height - cy),
  )
  return Math.max(Math.min(2048, maxDist * factor), 3 * amount) + 2
}

function rotationPaintPad(node: DesignNode, matrix: Matrix): number {
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  if (!(scale > 0) || !Number.isFinite(scale)) return Number.NaN
  let pad = 0
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    const width = stroke.sideWeights ? Math.max(...stroke.sideWeights) : stroke.width
    const extra = width * 2
    if (extra > pad) pad = extra
  }
  for (const effect of node.effects) {
    if (!effect.visible) continue
    let extent = Math.abs(effect.radius) * 3 + Math.abs(effect.spread || 0) + Math.abs(effect.x || 0) + Math.abs(effect.y || 0)
    if (effect.kind === 'zoom-blur') extent = Math.max(extent, zoomBlurPad(node, effect))
    if (extent > pad) pad = extent
  }
  const scaled = pad * scale
  return Number.isFinite(scaled) && scaled <= 4096 ? scaled : Number.NaN
}

function paddedCompositeBounds(entry: RotationCompositeEntry, node: DesignNode | undefined): Bounds | null {
  const base = entry.hitBounds ?? entry.bounds
  if (![base.x, base.y, base.width, base.height].every(Number.isFinite) || base.width < 0 || base.height < 0) return null
  const extra = node ? rotationPaintPad(node, entry.matrix) : 0
  if (!Number.isFinite(extra)) return null
  const padded = extra > 0
    ? { x: base.x - extra, y: base.y - extra, width: base.width + extra * 2, height: base.height + extra * 2 }
    : base
  if (padded.width <= AREA_EPS && padded.height <= AREA_EPS) return null
  // Lines and zero-thickness strokes still need a small non-degenerate capture box.
  const minSpan = 2
  const x = padded.width < minSpan ? padded.x - (minSpan - padded.width) / 2 : padded.x
  const y = padded.height < minSpan ? padded.y - (minSpan - padded.height) / 2 : padded.y
  const width = Math.max(minSpan, padded.width)
  const height = Math.max(minSpan, padded.height)
  return finiteCompositeBox({ x, y, width, height }) ? { x, y, width, height } : null
}

function subtreeHasBackdropEffect(document: DesignDocument, rootId: string): boolean {
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const item = document.nodes[id]
    if (!item || !item.visible) continue
    if (item.effects.some(effect => effect.visible && (effect.kind === 'background-blur' || effect.kind === 'glass'))) {
      return true
    }
    for (const child of item.children) stack.push(child)
  }
  return false
}

function sameOptionalBounds(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return Math.abs(a.x - b.x) <= AREA_EPS && Math.abs(a.y - b.y) <= AREA_EPS &&
    Math.abs(a.width - b.width) <= AREA_EPS && Math.abs(a.height - b.height) <= AREA_EPS
}

/** Plan live captured-bitmap rotation for any general single layer (ellipse,
 * text, vector, group, frame with children, rounded rect, strokes, drop/inner
 * shadow, layer blur, opacity < 1, wide-gamut, Figma/Sketch) or multi-selection.
 * Rejects optical backdrop-sampling effects (background-blur/glass) and cases
 * where a stationary sibling already overlaps the initial capture footprint. */
export function rotationCompositePlan(input: {
  document: DesignDocument
  pageId: string
  ids: readonly string[]
  entries: readonly RotationCompositeEntry[]
}): RotationCompositePlan | null {
  const { document, pageId, ids, entries } = input
  const page = document.pages.find(item => item.id === pageId)
  if (!page || ids.length < 1 || ids.length > MAX_COMPOSITE_ROOTS || new Set(ids).size !== ids.length) return null
  const selected = new Set(ids)
  const byId = new Map<string, RotationCompositeEntry>()
  for (const entry of entries) {
    if (selected.has(entry.id)) byId.set(entry.id, entry)
  }
  if (ids.some(id => !byId.has(id) || !document.nodes[id]?.visible)) return null
  const wanted = new Set<string>(ids)
  for (const id of ids) {
    const entry = byId.get(id)
    if (entry) for (const ancestor of entry.ancestors) wanted.add(ancestor)
  }
  for (const entry of entries) {
    if (wanted.has(entry.id)) byId.set(entry.id, entry)
  }
  const roots = ids.filter(id => !byId.get(id)?.ancestors.some(ancestor => selected.has(ancestor)))
  if (!roots.length) return null
  for (const rootId of roots) {
    if (subtreeHasBackdropEffect(document, rootId)) return null
    const entry = byId.get(rootId)
    if (!entry) return null
    for (const ancestorId of entry.ancestors) {
      const ancestor = document.nodes[ancestorId]
      if (ancestor?.booleanOperation || (ancestor?.layout && ancestor.layout.mode !== 'none')) return null
    }
  }

  const rootSet = new Set(roots)
  const subtreeBounds = new Map<string, Bounds>()
  const addBounds = (id: string, box: Bounds) => {
    const previous = subtreeBounds.get(id)
    subtreeBounds.set(id, previous ? unionBounds([previous, box]) : box)
  }
  for (const entry of entries) {
    if (!rootSet.has(entry.id) && !entry.ancestors.some(ancestor => rootSet.has(ancestor))) continue
    const node = document.nodes[entry.id]
    if (!node?.visible) continue
    const box = paddedCompositeBounds(entry, node)
    if (!box) continue
    if (rootSet.has(entry.id)) addBounds(entry.id, box)
    for (const ancestor of entry.ancestors) {
      if (rootSet.has(ancestor)) addBounds(ancestor, box)
    }
  }

  const ancestorIds = new Set<string>()
  for (const rootId of roots) {
    const entry = byId.get(rootId)
    if (!entry) return null
    for (const ancestorId of entry.ancestors) ancestorIds.add(ancestorId)
  }

  const rawSprites: RotationCompositeSprite[] = []
  for (const rootId of roots) {
    const node = document.nodes[rootId]
    const entry = byId.get(rootId)!
    let box = subtreeBounds.get(rootId)
    if (!box || !finiteCompositeBox(box)) return null
    const ownBox = paddedCompositeBounds(entry, node)
    if (!ownBox || !finiteCompositeBox(ownBox)) return null

    let clip: Bounds | undefined
    const ancestors: RotationAncestor[] = []
    for (const ancestorId of entry.ancestors) {
      const ancestorNode = document.nodes[ancestorId]
      const ancestorEntry = byId.get(ancestorId)
      if (!ancestorNode || !ancestorEntry) return null
      ancestors.push({ node: ancestorNode, matrix: ancestorEntry.matrix })
      if (ancestorNode.clip) {
        const ancestorBox = axisAlignedBox(ancestorNode, ancestorEntry.matrix)
        if (!ancestorBox) return null
        const next = clip ? intersectArea(clip, ancestorBox) : ancestorBox
        if (!next) return null
        clip = next
      }
    }
    if (node.clip) {
      // The node's own clip clips its descendants, not its own paint, shadow,
      // blur or stroke outside the box. Preserve those effect margins while
      // clipping children to the authored frame.
      const ownClip = axisAlignedBox(node, entry.matrix)
      if (ownClip) {
        const content = intersectArea(box, ownClip)
        box = content ? unionBounds([ownBox, content]) : ownBox
      } else box = unionBounds([box, ownBox])
    } else {
      box = unionBounds([box, ownBox])
    }
    if (clip) {
      const clipped = intersectArea(box, clip)
      if (!clipped) return null
      box = clipped
    }

    const parentId = entry.ancestors.at(-1)
    const parentNode = parentId ? document.nodes[parentId] : undefined
    const proven = proveRotationBackdrop({
      node, world: entry.matrix, others: [], center: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      degrees: 0, pageBackground: page.background,
      documentSpace: document.colorManagement?.documentSpace ?? 'srgb',
      parent: parentNode ?? null, ancestors, nodes: document.nodes,
      grid: false, checkerboard: false, pixelPreview: false,
    }, box, ancestors)
    // Lifting a rectangular crop rotates every background pixel inside it.
    // Accept the capture only when the proven backdrop behind the entire
    // padded box is one opaque color; otherwise an artboard/page boundary or
    // gradient would be baked into the sprite and swept across the document.
    if (!proven?.holes.length) return null
    const holeColor = proven.holes[0].color
    if (proven.holes.some(hole => hole.color !== holeColor)) return null
    rawSprites.push({
      box,
      ...(clip ? { clip } : {}),
      holes: proven.holes,
      fallbackHoleColor: gestureHoleColor(document, pageId, parentNode),
    })
  }

  // Merge selected sprites whose initial boxes overlap and share the same clip
  // so two selected overlapping siblings are captured once without erasing each other.
  const merged: RotationCompositeSprite[] = []
  for (const candidate of rawSprites) {
    let current = candidate
    let didMerge = true
    while (didMerge) {
      didMerge = false
      for (let index = merged.length - 1; index >= 0; index -= 1) {
        const existing = merged[index]
        if (!intersects(existing.box, current.box)) continue
        if (!sameOptionalBounds(existing.clip, current.clip)) return null
        const existingColor = existing.holes?.[0]?.color
        const currentColor = current.holes?.[0]?.color
        if (!existing.holes || !current.holes || existingColor !== currentColor) return null
        current = {
          box: unionBounds([existing.box, current.box]),
          ...(existing.clip ? { clip: existing.clip } : {}),
          holes: [...existing.holes, ...current.holes],
          fallbackHoleColor: existing.fallbackHoleColor,
        }
        merged.splice(index, 1)
        didMerge = true
      }
    }
    merged.push(current)
  }

  // Never capture pixels belonging to a stationary unselected sibling sitting
  // inside any sprite's initial bounding box.
  const STATIONARY_REACH = 4098
  // A normal rotation around the selection center stays in this envelope.
  // Unusually distant custom pivots fall back instead of re-scanning a full
  // scene on every pointer event. The bounded certificate avoids O(N) work
  // per frame and does not change the existing zero-angle admission result.
  const selection = unionBounds(merged.map(sprite => sprite.box))
  const radius = Math.hypot(selection.width / 2, selection.height / 2)
  const envelope = {
    x: selection.x + selection.width / 2 - radius,
    y: selection.y + selection.height / 2 - radius,
    width: 2 * radius, height: 2 * radius,
  }
  const stationaryBounds: Bounds[] = []
  let overflow = false
  for (const entry of entries) {
    if (rootSet.has(entry.id) || ancestorIds.has(entry.id)) continue
    if (entry.ancestors.some(ancestor => rootSet.has(ancestor))) continue
    const stationary = document.nodes[entry.id]
    if (!stationary?.visible) continue
    const base = entry.hitBounds ?? entry.bounds
    if (![base.x, base.y, base.width, base.height].every(Number.isFinite) ||
        base.width < 0 || base.height < 0) continue
    // rotationPaintPad is bounded to 4096 world px, and the minimum-span
    // expansion can add at most 1 px on each side. A stationary entry whose
    // base cannot reach any sprite within this margin cannot overlap after
    // padding; otherwise keep the exact padded intersection decision.
    const reach = {
      x: base.x - STATIONARY_REACH, y: base.y - STATIONARY_REACH,
      width: base.width + STATIONARY_REACH * 2, height: base.height + STATIONARY_REACH * 2,
    }
    if (!intersects(envelope, reach)) continue
    const bounds = paddedCompositeBounds(entry, stationary)
    if (!bounds) continue
    if (merged.some(sprite => intersects(sprite.box, bounds))) return null
    if (intersects(envelope, bounds)) {
      if (stationaryBounds.length < 1024) stationaryBounds.push(bounds)
      else overflow = true
    }
  }

  const plan = { sprites: merged, ids: [...roots] }
  rotationCompositeCollision.set(plan, { envelope, stationary: stationaryBounds, overflow })
  return plan
}

export type CapturedPresentationSnapshot = {
  canvas: HTMLCanvasElement
  width: number
  height: number
  pixelRatio: number
  /** Device-pixel offset of this canvas region inside the full viewport.
   * Omitted custom snapshots start at the viewport origin. */
  origin?: { x: number; y: number }
  /** Full viewport device-pixel dimensions. Custom snapshots default to the
   * canvas dimensions when omitted. */
  fullWidth?: number
  fullHeight?: number
}

type RetainedCaptureGeometry = NonNullable<ReturnType<typeof retainedCaptureGeometry>>

type RotationPresentationCapture = {
  snapshot: CapturedPresentationSnapshot
  geometries: RetainedCaptureGeometry[]
}

function snapshotRotationPresentation(
  host: HTMLElement,
  view: FollowCamera,
  sprites: readonly RotationCompositeSprite[],
): RotationPresentationCapture | null {
  const presentation = host.querySelector('.kernel-presentation[data-presentation-ready="true"]')
  if (!presentation) return null
  const hostBox = host.getBoundingClientRect()
  const pixelRatio = window.devicePixelRatio || 1
  if (!(pixelRatio > 0) || !(hostBox.width > 0) || !(hostBox.height > 0)) return null
  const pixelWidth = Math.ceil(hostBox.width * pixelRatio)
  const pixelHeight = Math.ceil(hostBox.height * pixelRatio)
  if (pixelWidth * pixelHeight > 8_388_608) return null
  const width = pixelWidth / pixelRatio
  const height = pixelHeight / pixelRatio
  const geometries: RetainedCaptureGeometry[] = []
  for (const sprite of sprites) {
    const geometry = retainedCaptureGeometry(width, height, sprite.box, view, pixelRatio)
    if (!geometry) return null
    geometries.push(geometry)
  }
  const computed = (host.ownerDocument.defaultView ?? window).getComputedStyle
  const styles = new Map<HTMLCanvasElement, CSSStyleDeclaration>()
  const styleFor = (source: HTMLCanvasElement) => {
    let style = styles.get(source)
    if (!style) {
      style = computed(source)
      styles.set(source, style)
    }
    return style
  }
  const sources = Array.from(presentation.querySelectorAll('canvas')).filter(source => {
    const style = styleFor(source)
    return source.width > 0 && source.height > 0 && style.visibility !== 'hidden' &&
      style.display !== 'none' && source.getAttribute('aria-hidden') !== 'true'
  }).sort((a, b) => (Number(styleFor(a).zIndex) || 0) - (Number(styleFor(b).zIndex) || 0))
  if (!sources.length) return null
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const geometry of geometries) {
    const crop = geometry.pixelCrop
    if (crop.x < left) left = crop.x
    if (crop.y < top) top = crop.y
    if (crop.x + crop.width > right) right = crop.x + crop.width
    if (crop.y + crop.height > bottom) bottom = crop.y + crop.height
  }
  const originX = Math.max(0, left - 1)
  const originY = Math.max(0, top - 1)
  const regionWidth = Math.min(pixelWidth, right + 1) - originX
  const regionHeight = Math.min(pixelHeight, bottom + 1) - originY
  if (!(regionWidth > 0) || !(regionHeight > 0)) return null
  const canvas = document.createElement('canvas')
  canvas.width = regionWidth
  canvas.height = regionHeight
  const context = canvas.getContext('2d')
  if (!context) return null
  context.setTransform(pixelRatio, 0, 0, pixelRatio, -originX, -originY)
  for (const source of sources) {
    const rect = source.getBoundingClientRect()
    context.drawImage(source, rect.x - hostBox.x, rect.y - hostBox.y, rect.width, rect.height)
  }
  return {
    snapshot: {
      canvas, width, height, pixelRatio,
      origin: { x: originX, y: originY },
      fullWidth: pixelWidth,
      fullHeight: pixelHeight,
    },
    geometries,
  }
}

/** Lift the rendered pixels of single or multi-selected layers and rotate them
 * smoothly around the exact world rotation pivot at display refresh rate.
 * On release, exact kernel/WebGPU rendering replaces this transient layer. */
export function mountRotationComposite(host: HTMLElement, options: {
  plan: RotationCompositePlan
  view: FollowCamera
  viewport: { width: number; height: number }
  corners: readonly Point[]
  memberCorners?: readonly (readonly Point[])[]
  drawSelection: boolean
  selectionColor?: string
  sizeLabel?: string
  sizePillFill?: string
  ids: readonly string[]
  capturePresentation?: (host: HTMLElement) => CapturedPresentationSnapshot | null
  onRotationHint?: (screen: Point, degrees: number) => void
  onDestroy?: () => void
}): RotationCompositeLayer | null {
  const { plan, view } = options
  if (!(view.zoom > 0) || !(options.viewport.width > 0) || !(options.viewport.height > 0) || !plan.sprites.length) return null
  const warp0 = screenWarp(view, [1, 0, 0, 1, 0, 0])
  if (!warp0) return null
  let shot: CapturedPresentationSnapshot | null = null
  let geometries: RetainedCaptureGeometry[] | undefined
  if (options.capturePresentation) {
    try { shot = options.capturePresentation(host) }
    catch { return null }
    if (!shot) return null
  } else {
    let captured: RotationPresentationCapture | null = null
    try { captured = snapshotRotationPresentation(host, view, plan.sprites) }
    catch { return null }
    if (!captured) return null
    shot = captured.snapshot
    geometries = captured.geometries
  }
  if (!shot) return null
  if (!geometries) {
    geometries = []
    for (const sprite of plan.sprites) {
      const geometry = retainedCaptureGeometry(shot.width, shot.height, sprite.box, view, shot.pixelRatio)
      if (!geometry) return null
      geometries.push(geometry)
    }
  }
  const { canvas: background, width, height, pixelRatio } = shot
  const backgroundContext = background.getContext('2d')
  if (!backgroundContext) return null
  const originX = shot.origin?.x ?? 0
  const originY = shot.origin?.y ?? 0
  const fullWidth = shot.fullWidth ?? (shot.origin
    ? Math.round(shot.width * shot.pixelRatio)
    : background.width)
  const fullHeight = shot.fullHeight ?? (shot.origin
    ? Math.round(shot.height * shot.pixelRatio)
    : background.height)

  const worldView = {
    x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: options.viewport.width / view.zoom, height: options.viewport.height / view.zoom,
  }
  const erases: HTMLElement[] = []
  const layers: HTMLElement[] = []
  const placed: Array<{ element: HTMLElement; origin: Point }> = []

  for (let spriteIndex = 0; spriteIndex < plan.sprites.length; spriteIndex += 1) {
    const sprite = plan.sprites[spriteIndex]
    const geometry = geometries[spriteIndex]
    if (!geometry) return null
    const foreground = document.createElement('canvas')
    foreground.width = geometry.pixelCrop.width
    foreground.height = geometry.pixelCrop.height
    const foregroundContext = foreground.getContext('2d')
    if (!foregroundContext) return null
    foregroundContext.drawImage(
      background,
      geometry.pixelCrop.x - originX, geometry.pixelCrop.y - originY,
      geometry.pixelCrop.width, geometry.pixelCrop.height,
      0, 0, geometry.pixelCrop.width, geometry.pixelCrop.height,
    )
    foreground.dataset.testid = 'rotation-composite-sprite'
    foreground.dataset.sourceBox = `${sprite.box.x},${sprite.box.y},${sprite.box.width},${sprite.box.height}`

    if (sprite.holes?.length) {
      for (const hole of sprite.holes) {
        const visible = intersectArea(hole.box, worldView)
        if (!visible) continue
        const holeScreen = screenRect(visible, view)
        const patch = document.createElement('div')
        patch.dataset.testid = 'rotation-composite-hole'
        patch.dataset.holeColor = hole.color
        Object.assign(patch.style, {
          position: 'absolute', left: `${holeScreen.x}px`, top: `${holeScreen.y}px`,
          width: `${holeScreen.width}px`, height: `${holeScreen.height}px`, background: hole.color,
        })
        erases.push(patch)
      }
    } else {
      let eraseColor = sprite.fallbackHoleColor
      if (geometry.pixelCrop.x >= 1 && geometry.pixelCrop.y >= 1 &&
          geometry.pixelCrop.x + geometry.pixelCrop.width < fullWidth &&
          geometry.pixelCrop.y + geometry.pixelCrop.height < fullHeight) {
        try {
          const sampled = uniformCropColor(backgroundContext, {
            x: geometry.pixelCrop.x - originX, y: geometry.pixelCrop.y - originY,
            width: geometry.pixelCrop.width, height: geometry.pixelCrop.height,
          })
          if (sampled) eraseColor = `rgb(${sampled[0]}, ${sampled[1]}, ${sampled[2]})`
        } catch { /* Fall back to documented page/parent fill color. */ }
      }
      const patch = document.createElement('div')
      patch.dataset.testid = 'rotation-composite-hole'
      patch.dataset.holeColor = eraseColor
      Object.assign(patch.style, {
        position: 'absolute', left: `${geometry.crop.x}px`, top: `${geometry.crop.y}px`,
        width: `${geometry.crop.width}px`, height: `${geometry.crop.height}px`, background: eraseColor,
      })
      erases.push(patch)
    }

    const clipScreen = sprite.clip ? screenRect(sprite.clip, view) : null
    Object.assign(foreground.style, {
      position: 'absolute',
      left: `${geometry.crop.x - (clipScreen?.x ?? 0)}px`,
      top: `${geometry.crop.y - (clipScreen?.y ?? 0)}px`,
      width: `${geometry.crop.width}px`,
      height: `${geometry.crop.height}px`,
      transformOrigin: '0 0',
      willChange: 'transform',
    })
    if (clipScreen) {
      const clipHost = document.createElement('div')
      clipHost.dataset.testid = 'rotation-composite-clip'
      Object.assign(clipHost.style, {
        position: 'absolute', overflow: 'hidden', pointerEvents: 'none',
        left: `${clipScreen.x}px`, top: `${clipScreen.y}px`,
        width: `${clipScreen.width}px`, height: `${clipScreen.height}px`,
      })
      clipHost.append(foreground)
      layers.push(clipHost)
    } else {
      layers.push(foreground)
    }
    placed.push({ element: foreground, origin: { x: geometry.crop.x, y: geometry.crop.y } })
  }

  const root = document.createElement('div')
  root.dataset.testid = 'rotation-composite-preview'
  root.dataset.spriteCount = String(placed.length)
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none', overflow: 'hidden',
  })
  root.append(...erases, ...layers)

  const hidden = new Map<SVGElement, string>()
  concealCanvasFeedback(host, options.ids, hidden)

  let polygon: SVGPolygonElement | undefined
  let pillGroup: SVGGElement | undefined
  let pillRect: SVGRectElement | undefined
  let pillText: SVGTextElement | undefined
  const memberPolygons: Array<{ element: SVGPolygonElement; corners: readonly Point[] }> = []
  if (options.drawSelection && options.corners.length >= 3) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', String(options.viewport.width))
    svg.setAttribute('height', String(options.viewport.height))
    Object.assign(svg.style, { position: 'absolute', inset: '0', overflow: 'visible' })
    const strokeColor = options.selectionColor ?? SELECTION_BLUE
    if (options.memberCorners && options.memberCorners.length > 1) {
      for (const corners of options.memberCorners) {
        if (corners.length < 3) continue
        const member = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
        member.dataset.testid = 'rotation-composite-member'
        member.setAttribute('fill', 'none')
        member.setAttribute('stroke', strokeColor)
        member.setAttribute('stroke-width', String(SELECTION_MEMBER_STROKE_PX))
        svg.append(member)
        memberPolygons.push({ element: member, corners })
      }
    }
    polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    polygon.dataset.testid = 'rotation-composite-outline'
    polygon.setAttribute('fill', 'none')
    polygon.setAttribute('stroke', strokeColor)
    polygon.setAttribute('stroke-width', String(SELECTION_UNION_STROKE_PX))
    svg.append(polygon)
    if (options.sizeLabel) {
      pillGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      pillGroup.dataset.testid = 'rotation-source-size'
      pillRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      pillRect.setAttribute('class', 'selection-chrome-frame selection-size-pill')
      pillRect.setAttribute('rx', '4')
      pillRect.setAttribute('fill', options.sizePillFill ?? strokeColor)
      pillText = document.createElementNS('http://www.w3.org/2000/svg', 'text')
      pillText.setAttribute('text-anchor', 'middle')
      pillText.setAttribute('font-size', '10')
      pillText.setAttribute('fill', SIZE_PILL_TEXT)
      pillText.textContent = options.sizeLabel
      pillGroup.append(pillRect, pillText)
      svg.append(pillGroup)
    }
    root.append(svg)
  }

  let ownedHint: HTMLDivElement | undefined
  if (!options.onRotationHint) {
    ownedHint = document.createElement('div')
    ownedHint.className = 'canvas-rotation-hint'
    ownedHint.dataset.testid = 'rotation-feedback'
    ownedHint.setAttribute('role', 'status')
    ownedHint.style.left = '0'
    ownedHint.style.top = '0'
    ownedHint.style.display = 'none'
    root.append(ownedHint)
  }
  host.append(root)
  let destroyed = false
  let holding = false
  let waiting: DesignDocument | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let baseDelta: Matrix | undefined
  let lastDelta: Matrix | undefined
  const layer: RotationCompositeLayer = {
    composite: true,
    spriteCount: placed.length,
    ids: options.ids, rotatable: true,
    canPlace(worldDelta) {
      return !destroyed && rotationCompositeFits(plan, baseDelta ? multiply(worldDelta, baseDelta) : worldDelta)
    },
    get holding() { return holding },
    get waiting() { return waiting },
    reconceal(next) { if (!destroyed) concealCanvasFeedback(next, options.ids, hidden) },
    place(worldDelta, screen, degrees) {
      if (destroyed) return
      const effective = baseDelta ? multiply(worldDelta, baseDelta) : worldDelta
      if (!rotationCompositeFits(plan, effective)) { layer.destroy(); return }
      const warp = screenWarp(view, effective)
      if (!warp) return
      lastDelta = effective
      for (const sprite of placed) {
        sprite.element.style.transform = `matrix(${elementMatrix(warp, sprite.origin).join(',')})`
      }
      const camera = followCamera(view)
      if (polygon) {
        const rotatedWorld = options.corners.map(corner => apply(effective, corner))
        polygon.setAttribute('points', rotatedWorld.map(corner => {
          const at = apply(camera, corner)
          return `${at.x},${at.y}`
        }).join(' '))
        if (pillGroup && pillRect && pillText && options.sizeLabel) {
          const layout = selectionSizePillLayout(rotatedWorld, bounds(rotatedWorld))
          const screenAnchor = apply(camera, layout.anchor)
          const boxW = selectionChromeChipWidth(options.sizeLabel, 10) + 12
          const boxH = 18
          const textY = screenAnchor.y + layout.offsetY
          pillRect.setAttribute('x', String(screenAnchor.x - boxW / 2))
          pillRect.setAttribute('y', String(textY - 13))
          pillRect.setAttribute('width', String(boxW))
          pillRect.setAttribute('height', String(boxH))
          pillText.setAttribute('x', String(screenAnchor.x))
          pillText.setAttribute('y', String(textY))
          const roundedAngle = Math.abs(layout.angle) >= 1e-4 ? Math.round(layout.angle * 100) / 100 : 0
          if (roundedAngle !== 0) {
            pillGroup.setAttribute('transform', `rotate(${layout.angle} ${screenAnchor.x} ${screenAnchor.y})`)
            pillGroup.dataset.pillAngle = String(roundedAngle)
          } else {
            pillGroup.removeAttribute('transform')
            delete pillGroup.dataset.pillAngle
          }
        }
      }
      for (const member of memberPolygons) {
        member.element.setAttribute('points', member.corners.map(corner => {
          const at = apply(camera, apply(effective, corner))
          return `${at.x},${at.y}`
        }).join(' '))
      }
      if (degrees !== undefined) {
        if (options.onRotationHint) options.onRotationHint(screen, degrees)
        else if (ownedHint) {
          const clamped = clampRotationHintPosition(screen, options.viewport)
          ownedHint.style.display = 'block'
          ownedHint.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
          ownedHint.textContent = formatRotationHint(degrees)
        }
      } else if (ownedHint) {
        ownedHint.style.display = 'none'
      }
    },
    holdForCommit() {
      holding = true
      baseDelta = lastDelta
      if (ownedHint) ownedHint.style.display = 'none'
    },
    reclaim() {
      clearTimeout(timer)
      timer = undefined
      waiting = undefined
      holding = false
    },
    waitFor(next) {
      holding = true
      waiting = next
      clearTimeout(timer)
      timer = setTimeout(() => layer.destroy(), 1500)
    },
    releaseIfPresented(frame) {
      if (frame && waiting && frame.document === waiting && !frame.preview) layer.destroy()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      holding = false
      waiting = undefined
      clearTimeout(timer)
      restoreCanvasFeedbackVisibility(hidden)
      root.remove()
      options.onDestroy?.()
    },
  }
  return layer
}
