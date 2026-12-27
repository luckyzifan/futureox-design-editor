import * as designKernel from './generated/design-kernel/design_kernel'
import { smart_guides_snap, SmartGuidesIndex } from './generated/design-kernel/design_kernel'
import { kernelModuleReady } from './kernel/module'
import { apply, movingSubtreeIds, worldMatrix, type SceneEntry } from './geometry'
import { clippedEntryBounds } from './canvas-measurement-space'
import {
  layoutColumns,
  sketchGridDefaults,
  sketchGridFor,
  sketchGridMap,
  type SketchLayoutGrid,
} from './sketch-canvas-grids'
import type { Bounds, DesignDocument, Matrix } from './model'
import { layoutGridGuideLines } from './grid-overlay'

export type SmartGuideSegment = {
  axis: 'x' | 'y'
  /** World coordinate of the guide line. */
  position: number
  /** Extent of the drawn segment along the other axis. */
  start: number
  end: number
}
export type SnapGapLine = { start: number; end: number; cross: number }
export type SnapDistanceLine = { axis: 'horizontal' | 'vertical'; start: number; end: number; cross: number }
type SnapGapPair = [SnapGapLine, SnapGapLine]
export type SmartSnapResult = {
  dx: number
  dy: number
  guides: [SmartGuideSegment | null, SmartGuideSegment | null]
  targetSpans?: [readonly [number, number] | null, readonly [number, number] | null]
  gaps?: [SnapGapPair | null, SnapGapPair | null]
}

/** Preserve fractional world coordinates through the kernel snap query. */
export function flatRects(rects: readonly Bounds[]): Float64Array {
  const values = new Float64Array(rects.length * 4)
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i], o = i * 4
    values[o] = r.x
    values[o + 1] = r.y
    values[o + 2] = r.width
    values[o + 3] = r.height
  }
  return values
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Parse the kernel JSON back into finite numbers, failing closed so a
 * malformed payload can never displace a drag. */
export function parseSmartSnap(json: string): SmartSnapResult {
  const raw: unknown = JSON.parse(json)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return noSnap()
  const parsed = raw as { dx?: unknown; dy?: unknown; guides?: unknown; targetSpans?: unknown; gaps?: unknown }
  const guide = (value: unknown): SmartGuideSegment | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const g = value as Record<string, unknown>
    if (g.axis !== 'x' && g.axis !== 'y') return null
    const position = finiteNumber(g.position),
      start = finiteNumber(g.start),
      end = finiteNumber(g.end)
    return position !== null && start !== null && end !== null
      ? { axis: g.axis, position, start, end }
      : null
  }
  const dx = finiteNumber(parsed.dx) ?? 0,
    dy = finiteNumber(parsed.dy) ?? 0,
    list = Array.isArray(parsed.guides) ? parsed.guides : []
  const span = (value: unknown): readonly [number, number] | null => Array.isArray(value) && value.length === 2 &&
    value.every(v => typeof v === 'number' && Number.isFinite(v)) && value[0] <= value[1] ? [value[0],value[1]] : null
  const gapLine = (value: unknown): SnapGapLine | null => {
    if (!value || typeof value !== 'object') return null
    const { start, end, cross } = value as Record<string, unknown>
    if (typeof start !== 'number' || typeof end !== 'number' || typeof cross !== 'number' ||
        !Number.isFinite(end - start) || !(end > start) || !Number.isFinite(cross)) return null
    return { start, end, cross }
  }
  const gapPair = (value: unknown): SnapGapPair | null => {
    if (!Array.isArray(value) || value.length !== 2) return null
    const first = gapLine(value[0]), second = gapLine(value[1])
    return first && second ? [first, second] : null
  }
  const gaps = Array.isArray(parsed.gaps) ? [gapPair(parsed.gaps[0]), gapPair(parsed.gaps[1])] as const : null
  return {
    dx,
    dy,
    guides: [guide(list[0]), guide(list[1])],
    ...(gaps && (gaps[0] || gaps[1]) ? { gaps: [gaps[0], gaps[1]] as SmartSnapResult['gaps'] } : {}),
    ...(Array.isArray(parsed.targetSpans) ? { targetSpans:[span(parsed.targetSpans[0]),span(parsed.targetSpans[1])] as SmartSnapResult['targetSpans'] } : {}),
  }
}

/** Decode the zero-JSON 30-`f64` binary snap packet emitted by
 * `smart_guides_snap_f64` / `SmartGuidesIndex.snap_f64`, failing closed on
 * short or non-finite words identically to `parseSmartSnap`. */
export function decodeSmartSnapPacket(packet: ArrayLike<number>): SmartSnapResult {
  if (!packet || packet.length < 30) return noSnap()
  const dx = finiteNumber(packet[0]) ?? 0
  const dy = finiteNumber(packet[1]) ?? 0
  const guideAt = (base: number): SmartGuideSegment | null => {
    const tag = packet[base]
    if (tag !== 1 && tag !== 2) return null
    const position = finiteNumber(packet[base + 1]),
      start = finiteNumber(packet[base + 2]),
      end = finiteNumber(packet[base + 3])
    return position !== null && start !== null && end !== null
      ? { axis: tag === 1 ? 'x' : 'y', position, start, end }
      : null
  }
  const spanAt = (base: number): readonly [number, number] | null => {
    if (packet[base] !== 1) return null
    const lo = finiteNumber(packet[base + 1]),
      hi = finiteNumber(packet[base + 2])
    return lo !== null && hi !== null && lo <= hi ? [lo, hi] : null
  }
  const gapLineAt = (base: number): SnapGapLine | null => {
    const start = finiteNumber(packet[base]),
      end = finiteNumber(packet[base + 1]),
      cross = finiteNumber(packet[base + 2])
    return start !== null && end !== null && cross !== null && Number.isFinite(end - start) && end > start
      ? { start, end, cross }
      : null
  }
  const gapPairAt = (base: number): SnapGapPair | null => {
    if (packet[base] !== 1) return null
    const first = gapLineAt(base + 1),
      second = gapLineAt(base + 4)
    return first && second ? [first, second] : null
  }
  const g0 = gapPairAt(16),
    g1 = gapPairAt(23)
  return {
    dx,
    dy,
    guides: [guideAt(2), guideAt(6)],
    ...(g0 || g1 ? { gaps: [g0, g1] as SmartSnapResult['gaps'] } : {}),
    targetSpans: [spanAt(10), spanAt(13)],
  }
}

/** Draw the solver's chosen targets against the final constrained rectangle.
 * This changes chrome extents only; Rust remains the alignment authority. */
export function placedSmartGuides(
  result: SmartSnapResult | undefined,
  moving: Bounds,
  axes: { x: boolean; y: boolean },
  includeTargetGaps = false,
) {
  const project = (slot: 0 | 1): SmartGuideSegment | undefined => {
    const guide = result?.guides[slot]
    if (!guide || !(slot === 0 ? axes.x : axes.y)) return
    const span = result?.targetSpans?.[slot]
    const start = slot === 0 ? moving.y : moving.x, end = start + (slot === 0 ? moving.height : moving.width)
    return { ...guide, start:Math.min(span?.[0] ?? guide.start,start), end:Math.max(span?.[1] ?? guide.end,end) }
  }
  const x = project(0), y = project(1)
  const xGap = axes.x ? result?.gaps?.[0] ?? null : null
  const yGap = axes.y ? result?.gaps?.[1] ?? null : null
  const distances: SnapDistanceLine[] = []
  if (includeTargetGaps) {
    // Sketch shows the gap along an active alignment guide to its matched
    // disjoint target (horizontal distance along a Y guide, vertical along X).
    if (y && !xGap) {
      const span = result?.targetSpans?.[1]
      if (span && span[1] > span[0]) {
        if (span[1] < moving.x - 1e-6) distances.push({ axis: 'horizontal', start: span[1], end: moving.x, cross: y.position })
        else if (moving.x + moving.width < span[0] - 1e-6) distances.push({ axis: 'horizontal', start: moving.x + moving.width, end: span[0], cross: y.position })
      }
    }
    if (x && !yGap) {
      const span = result?.targetSpans?.[0]
      if (span && span[1] > span[0]) {
        if (span[1] < moving.y - 1e-6) distances.push({ axis: 'vertical', start: span[1], end: moving.y, cross: x.position })
        else if (moving.y + moving.height < span[0] - 1e-6) distances.push({ axis: 'vertical', start: moving.y + moving.height, end: span[0], cross: x.position })
      }
    }
  }
  return {
    x, y,
    ...(xGap || yGap ? { gaps: [xGap, yGap] as SmartSnapResult['gaps'] } : {}),
    ...(distances.length ? { distances } : {}),
  }
}

export type InfiniteGuideLines = {
  readonly x?: readonly number[]
  readonly y?: readonly number[]
}

const noSnap = (): SmartSnapResult => ({ dx: 0, dy: 0, guides: [null, null] })

function visibleTargetBounds(
  doc: DesignDocument | undefined,
  entry: Pick<SceneEntry, 'id' | 'bounds'> & { ancestors?: readonly string[]; matrix?: Matrix },
  byId: ReadonlyMap<string, Pick<SceneEntry, 'id' | 'bounds'> & { matrix?: Matrix }> | null,
): Bounds | null {
  if (!doc || !entry.ancestors?.length || !byId) return entry.bounds
  return clippedEntryBounds(
    doc,
    { id: entry.id, bounds: entry.bounds, ancestors: entry.ancestors, matrix: entry.matrix },
    id => byId.get(id),
  )
}

/** Collect alignment and equal-spacing targets in the scene's paint order.
 * The immediate parent is already on every row, including the page for a
 * root. Reading the lazy ancestor arrays here would materialize whole paths
 * for stationary layers just to ask whether two layers are siblings.
 * When `peerOnly` is true (Sketch), external layers snap to same-parent peers
 * and their immediate container, not descendants inside sibling groups.
 * When `doc` is provided, descendants clipped completely outside a `clip: true`
 * ancestor are excluded and partially clipped targets use their visible box. */
export function smartGuideTargets(
  entries: readonly (Pick<SceneEntry, 'id' | 'parent' | 'depth' | 'bounds'> & { ancestors?: readonly string[]; matrix?: Matrix })[],
  ids: readonly string[],
  originalIds: readonly string[] | undefined,
  spacing: boolean,
  peerOnly = false,
  doc?: DesignDocument,
) {
  const moving = new Set(ids)
  const excluded = movingSubtreeIds(entries, moving)
  const sourceIds = originalIds?.length ? originalIds : ids
  const sourceSet = new Set(sourceIds)
  let first: Pick<SceneEntry, 'id' | 'parent' | 'depth' | 'bounds'> | undefined
  const selectedParents = new Set<string>()
  for (const entry of entries) {
    if (!sourceSet.has(entry.id)) continue
    if (!first) first = entry
    selectedParents.add(entry.parent)
  }
  const sharedSourceParent = selectedParents.size <= 1
  const parentId = first?.depth && sharedSourceParent ? first.parent : undefined
  const sources = spacing && first ? sourceSet : undefined
  const spacingTargets: Bounds[] | undefined = sources ? [] : undefined
  const filterPeers = peerOnly && selectedParents.size > 0
  const byId = doc ? new Map(entries.map(entry => [entry.id, entry])) : null
  const siblings: Bounds[] = []
  let parent: Bounds | undefined
  let matched = 0
  for (const entry of entries) {
    if (entry.id === parentId) parent = visibleTargetBounds(doc, entry, byId) ?? undefined
    const sameParent = entry.parent === first?.parent
    if (sameParent && sources?.has(entry.id)) matched++
    if (moving.has(entry.id)) excluded.add(entry.id)
    if (excluded.has(entry.id)) continue
    const targetBounds = visibleTargetBounds(doc, entry, byId)
    if (!targetBounds) continue
    if (!filterPeers || selectedParents.has(entry.parent)) siblings.push(targetBounds)
    if (sameParent) spacingTargets?.push(targetBounds)
  }
  return { parent, siblings, spacingTargets: matched === sources?.size ? spacingTargets : undefined, excluded }
}

function isSketchLayoutActive(layout: SketchLayoutGrid | undefined): layout is SketchLayoutGrid {
  return !!layout && (layout.columnsEnabled || layout.rowsEnabled)
}

/** True when any visible frame on `pageId` already has an active Sketch
 * layout grid, matching `SketchCanvasGuides` hiding the default 12-column page
 * grid whenever frame-scoped layout grids take over. */
export function pageHasVisibleSketchLayoutFrame(doc: DesignDocument, pageId: string): boolean {
  const sketchGrids = sketchGridMap(doc)
  if (!sketchGrids) return false
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return false
  const visited = new Set<string>()
  const stack = [...page.children]
  while (stack.length) {
    const id = stack.pop()
    if (id === undefined || visited.has(id)) continue
    visited.add(id)
    const node = doc.nodes[id]
    if (!node || !node.visible) continue
    if (node.kind === 'frame' && isSketchLayoutActive(sketchGridFor(sketchGrids, id).layout)) return true
    for (const child of node.children ?? []) stack.push(child)
  }
  return false
}

function sketchLayoutGuideLines(
  layout: SketchLayoutGrid,
  ownerId: string,
  doc: DesignDocument,
): Bounds[] {
  const page = doc.pages.find(item => item.id === ownerId)
  const vertical: Bounds[] = [], horizontal: Bounds[] = []
  if (page) {
    if (layout.columnsEnabled) for (const column of layoutColumns(layout)) {
      vertical.push({ x: column.x, y: 0, width: 0, height: Infinity })
      vertical.push({ x: column.x + column.width, y: 0, width: 0, height: Infinity })
    }
    if (layout.rowsEnabled) {
      const period = layout.rowHeight + layout.gutterHeight
      if (Number.isFinite(period) && period > 0) for (let index = 0; index < 512; index++) {
        const top = index * period
        horizontal.push({ x: 0, y: top, width: Infinity, height: 0 })
        horizontal.push({ x: 0, y: top + layout.rowHeight, width: Infinity, height: 0 })
      }
    }
    return [...vertical, ...horizontal]
  }
  const frame = doc.nodes[ownerId]
  if (!frame || frame.kind !== 'frame' || !frame.visible) return []
  const matrix = worldMatrix(doc, ownerId)
  const [a, b, c, d] = matrix
  const det = a * d - b * c
  if (!matrix.every(Number.isFinite) || Math.abs(det) <= 1e-12) return []
  const upright = Math.abs(b) <= 1e-9 && Math.abs(c) <= 1e-9
  const quarterTurn = Math.abs(a) <= 1e-9 && Math.abs(d) <= 1e-9
  if (!upright && !quarterTurn) return []
  const emitLocalSegment = (x0: number, y0: number, x1: number, y1: number) => {
    const p0 = apply(matrix, { x: x0, y: y0 })
    const p1 = apply(matrix, { x: x1, y: y1 })
    if (Math.abs(p0.x - p1.x) <= 1e-9) {
      vertical.push({ x: p0.x, y: Math.min(p0.y, p1.y), width: 0, height: Math.abs(p1.y - p0.y) })
    } else if (Math.abs(p0.y - p1.y) <= 1e-9) {
      horizontal.push({ x: Math.min(p0.x, p1.x), y: p0.y, width: Math.abs(p1.x - p0.x), height: 0 })
    }
  }
  if (layout.columnsEnabled) for (const column of layoutColumns(layout)) {
    emitLocalSegment(column.x, 0, column.x, frame.height)
    emitLocalSegment(column.x + column.width, 0, column.x + column.width, frame.height)
  }
  if (layout.rowsEnabled) {
    const period = layout.rowHeight + layout.gutterHeight
    if (Number.isFinite(period) && period > 0) for (let index = 0; index < 512; index++) {
      const top = index * period
      if (top > frame.height + 1e-9) break
      emitLocalSegment(0, top, frame.width, top)
      const bottom = top + layout.rowHeight
      if (bottom <= frame.height + 1e-9) {
        emitLocalSegment(0, bottom, frame.width, bottom)
      }
    }
  }
  return [...vertical, ...horizontal]
}

/** Column/row boundaries of visible authored frame or page layout grids as
 * zero-width or zero-height world rectangles, matching ruler-guide snap
 * targets. Active Sketch canvas layouts take precedence over legacy frame
 * grids, which their overlays hide; disabled Sketch layout records fall
 * through to visible Figma layout grids. The frame grid of a moving frame
 * travels with it and is excluded. */
export function layoutGridSnapTargets(
  doc: DesignDocument,
  frameIds: Iterable<string>,
  excluded?: ReadonlySet<string>,
): Bounds[] {
  const targets: Bounds[] = []
  const sketchGrids = sketchGridMap(doc)
  for (const id of frameIds) {
    if (excluded?.has(id)) continue
    const pageTarget = doc.pages.some(page => page.id === id)
    const authoredLayout = sketchGridFor(sketchGrids, id).layout
    const layout = isSketchLayoutActive(authoredLayout)
      ? authoredLayout
      : (pageTarget && !authoredLayout && !pageHasVisibleSketchLayoutFrame(doc, id)
          ? sketchGridDefaults().layout
          : undefined)
    if (isSketchLayoutActive(layout)) {
      targets.push(...sketchLayoutGuideLines(layout, id, doc))
      continue
    }
    const frame = doc.nodes[id]
    if (!frame || frame.kind !== 'frame' || !frame.visible) continue
    const grids = frame.layoutGrids ?? (frame.layoutGrid ? [frame.layoutGrid] : [])
    for (const grid of grids) {
      if (!grid.visible) continue
      for (const line of layoutGridGuideLines(grid, id, doc)) targets.push(line)
    }
  }
  return targets
}

function partitionInfiniteTargets(
  siblings: readonly Bounds[],
  extra?: InfiniteGuideLines,
): { finite: Bounds[]; infinite: InfiniteGuideLines | undefined } {
  let finite: Bounds[] | undefined
  let infiniteX: number[] | undefined = extra?.x?.length ? [...extra.x] : undefined
  let infiniteY: number[] | undefined = extra?.y?.length ? [...extra.y] : undefined
  for (let i = 0; i < siblings.length; i++) {
    const target = siblings[i]
    const infX = target.width === 0 && !Number.isFinite(target.height)
    const infY = target.height === 0 && !Number.isFinite(target.width)
    if (infX || infY) {
      if (!finite) finite = siblings.slice(0, i)
      if (infX && Number.isFinite(target.x)) (infiniteX ??= []).push(target.x)
      else if (infY && Number.isFinite(target.y)) (infiniteY ??= []).push(target.y)
    } else if (finite) {
      finite.push(target)
    }
  }
  const infinite = infiniteX?.length || infiniteY?.length
    ? { ...(infiniteX?.length ? { x: infiniteX } : {}), ...(infiniteY?.length ? { y: infiniteY } : {}) }
    : undefined
  return { finite: finite ?? (siblings as Bounds[]), infinite }
}

/** The kernel admits `|delta| <= threshold`; canvas snapping is strictly
 * exclusive, so boundary deltas clear guides, targetSpans, and gaps together. */
function rejectBoundarySnaps(result: SmartSnapResult, threshold: number): SmartSnapResult {
  const clearSlot = (slot: 0 | 1) => {
    result.guides[slot] = null
    if (slot === 0) result.dx = 0
    else result.dy = 0
    if (result.targetSpans) result.targetSpans[slot] = null
    if (result.gaps) result.gaps[slot] = null
  }
  if (Math.abs(result.dx) >= threshold) clearSlot(0)
  if (Math.abs(result.dy) >= threshold) clearSlot(1)
  if (result.gaps && !result.gaps[0] && !result.gaps[1]) delete result.gaps
  return result
}

/** Kernel smart-guide snapping over world rects: `moving` is the dragged
 * rect, `parent` its immediate container, `siblings` every other snap target
 * on the page (ruler guides and infinite page layout lines join as zero-width/
 * zero-height rects). */
export function smartGuidesSnapWorld(
  moving: Bounds,
  parent: Bounds | undefined,
  siblings: Bounds[],
  threshold: number,
): SmartSnapResult {
  if (!kernelModuleReady() || !Number.isFinite(threshold) || threshold <= 0) return noSnap()
  const { finite, infinite } = partitionInfiniteTargets(siblings)
  const movingFlat = flatRects([moving])
  const parentFlat = parent ? flatRects([parent]) : null
  const siblingsFlat = flatRects(finite)
  const binarySnap = (designKernel as {
    smart_guides_snap_f64?: (
      moving: Float64Array,
      parent: Float64Array | undefined | null,
      siblings: Float64Array,
      threshold: number,
    ) => Float64Array
  }).smart_guides_snap_f64
  const result = typeof binarySnap === 'function'
    ? decodeSmartSnapPacket(binarySnap(movingFlat, parentFlat, siblingsFlat, threshold))
    : parseSmartSnap(smart_guides_snap(movingFlat, parentFlat, siblingsFlat, threshold))
  rejectBoundarySnaps(result, threshold)
  return mergeInfiniteGuides(result, moving, threshold, infinite)
}

function mergeInfiniteGuides(
  result: SmartSnapResult,
  moving: Bounds,
  threshold: number,
  infiniteGuides: InfiniteGuideLines | undefined,
): SmartSnapResult {
  if (!infiniteGuides || !Number.isFinite(threshold) || threshold <= 0) return result
  const mergeAxis = (slot: 0 | 1, positions: readonly number[] | undefined) => {
    if (!positions?.length) return
    const isX = slot === 0
    const anchors = isX
      ? [moving.x, moving.x + moving.width / 2, moving.x + moving.width]
      : [moving.y, moving.y + moving.height / 2, moving.y + moving.height]
    let bestDelta = Infinity
    let bestPos = Number.NaN
    for (const pos of positions) {
      if (!Number.isFinite(pos)) continue
      for (const anchor of anchors) {
        const delta = pos - anchor
        const distance = Math.abs(delta)
        if (distance < threshold && distance < Math.abs(bestDelta) - 1e-9) {
          bestDelta = delta
          bestPos = pos
        }
      }
    }
    if (!Number.isFinite(bestPos)) return
    const existing = result.guides[slot]
    const existingDistance = existing ? Math.abs(isX ? result.dx : result.dy) : Infinity
    if (existing && Math.abs(bestDelta) >= existingDistance - 1e-9) return
    const start = isX ? moving.y : moving.x
    const end = start + (isX ? moving.height : moving.width)
    if (isX) result.dx = bestDelta
    else result.dy = bestDelta
    result.guides[slot] = { axis: isX ? 'x' : 'y', position: bestPos, start, end }
    if (result.targetSpans) result.targetSpans[slot] = null
    if (result.gaps) result.gaps[slot] = null
  }
  mergeAxis(0, infiniteGuides.x)
  mergeAxis(1, infiniteGuides.y)
  return result
}

/** One owned native index per immutable gesture target set. */
export function createSmartGuidesIndex(
  parent: Bounds | undefined,
  siblings: Bounds[],
  spacingTargets?: Bounds[],
  infiniteGuides?: InfiniteGuideLines,
) {
  if (!kernelModuleReady()) return
  const { finite, infinite } = partitionInfiniteTargets(siblings, infiniteGuides)
  const index = new SmartGuidesIndex(parent ? flatRects([parent]) : null, flatRects(finite), spacingTargets ? flatRects(spacingTargets) : null)
  const indexWithBinary = index as SmartGuidesIndex & { snap_f64?: (moving: Float64Array, threshold: number) => Float64Array }
  return {
    free: () => index.free(),
    snap: (moving: Bounds, threshold: number): SmartSnapResult => {
      if (!Number.isFinite(threshold) || threshold <= 0) return noSnap()
      const movingFlat = flatRects([moving])
      const result = typeof indexWithBinary.snap_f64 === 'function'
        ? decodeSmartSnapPacket(indexWithBinary.snap_f64(movingFlat, threshold))
        : parseSmartSnap(index.snap(movingFlat, threshold))
      rejectBoundarySnaps(result, threshold)
      return mergeInfiniteGuides(result, moving, threshold, infinite)
    },
  }
}
