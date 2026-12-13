import { smart_guides_snap, SmartGuidesIndex } from './generated/design-kernel/design_kernel'
import { kernelModuleReady } from './kernel/module'
import { movingSubtreeIds, type SceneEntry } from './geometry'
import type { Bounds } from './model'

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

/** Parse the kernel JSON back into finite numbers, failing closed so a
 * malformed payload can never displace a drag. */
export function parseSmartSnap(json: string): SmartSnapResult {
  const parsed = JSON.parse(json) as { dx?: unknown; dy?: unknown; guides?: unknown; targetSpans?: unknown; gaps?: unknown }
  const guide = (value: unknown): SmartGuideSegment | null => {
    if (!value || typeof value !== 'object') return null
    const g = value as Record<string, unknown>
    const position = Number(g.position),
      start = Number(g.start),
      end = Number(g.end)
    if (g.axis !== 'x' && g.axis !== 'y') return null
    return [position, start, end].every(Number.isFinite)
      ? { axis: g.axis, position, start, end }
      : null
  }
  const dx = Number(parsed.dx),
    dy = Number(parsed.dy),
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
    dx: Number.isFinite(dx) ? dx : 0,
    dy: Number.isFinite(dy) ? dy : 0,
    guides: [guide(list[0]), guide(list[1])],
    ...(gaps && (gaps[0] || gaps[1]) ? { gaps: [gaps[0], gaps[1]] as SmartSnapResult['gaps'] } : {}),
    ...(Array.isArray(parsed.targetSpans) ? { targetSpans:[span(parsed.targetSpans[0]),span(parsed.targetSpans[1])] as SmartSnapResult['targetSpans'] } : {}),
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

const NO_SNAP: SmartSnapResult = { dx: 0, dy: 0, guides: [null, null] }

/** Collect alignment and equal-spacing targets in the scene's paint order.
 * The immediate parent is already on every row, including the page for a
 * root. Reading the lazy ancestor arrays here would materialize whole paths
 * for stationary layers just to ask whether two layers are siblings.
 * When `peerOnly` is true (Sketch), external layers snap to same-parent peers
 * and their immediate container, not descendants inside sibling groups. */
export function smartGuideTargets(
  entries: readonly Pick<SceneEntry, 'id' | 'parent' | 'depth' | 'bounds'>[],
  ids: readonly string[],
  originalIds: readonly string[] | undefined,
  spacing: boolean,
  peerOnly = false,
) {
  const moving = new Set(ids)
  const excluded = movingSubtreeIds(entries, moving)
  const sourceIds = originalIds?.length ? originalIds : ids
  const sourceSet = new Set(sourceIds)
  let first: Pick<SceneEntry, 'id' | 'parent' | 'depth' | 'bounds'> | undefined
  let sharedSourceParent = true
  for (const entry of entries) {
    if (!sourceSet.has(entry.id)) continue
    if (!first) first = entry
    else if (entry.parent !== first.parent) sharedSourceParent = false
  }
  const parentId = ids.length === 1 && first?.depth ? first.parent : undefined
  const sources = spacing && first ? sourceSet : undefined
  const spacingTargets: Bounds[] | undefined = sources ? [] : undefined
  const filterPeers = peerOnly && !!first && sharedSourceParent
  const siblings: Bounds[] = []
  let parent: Bounds | undefined
  let matched = 0
  for (const entry of entries) {
    if (entry.id === parentId) parent = entry.bounds
    const sameParent = entry.parent === first?.parent
    if (sameParent && sources?.has(entry.id)) matched++
    if (moving.has(entry.id)) excluded.add(entry.id)
    if (excluded.has(entry.id)) continue
    if (!filterPeers || sameParent) siblings.push(entry.bounds)
    if (sameParent) spacingTargets?.push(entry.bounds)
  }
  return { parent, siblings, spacingTargets: matched === sources?.size ? spacingTargets : undefined, excluded }
}

/** Kernel smart-guide snapping over world rects: `moving` is the dragged
 * rect, `parent` its immediate container, `siblings` every other snap target
 * on the page (ruler guides join as zero-width/zero-height rects). */
export function smartGuidesSnapWorld(
  moving: Bounds,
  parent: Bounds | undefined,
  siblings: Bounds[],
  threshold: number,
): SmartSnapResult {
  if (!kernelModuleReady() || !Number.isFinite(threshold) || threshold <= 0) return NO_SNAP
  const result = parseSmartSnap(
    smart_guides_snap(
      flatRects([moving]),
      parent ? flatRects([parent]) : null,
      flatRects(siblings),
      threshold,
    ),
  )
  // The kernel admits |delta| <= threshold; the historical canvas behavior is
  // strictly exclusive, so boundary deltas snap to nothing.
  if (result.guides[0] && Math.abs(result.dx) >= threshold) {
    result.guides[0] = null
    result.dx = 0
  }
  if (result.guides[1] && Math.abs(result.dy) >= threshold) {
    result.guides[1] = null
    result.dy = 0
  }
  return result
}

/** One owned native index per immutable gesture target set. */
export function createSmartGuidesIndex(parent: Bounds | undefined, siblings: Bounds[], spacingTargets?: Bounds[]) {
  if (!kernelModuleReady()) return
  const index = new SmartGuidesIndex(parent ? flatRects([parent]) : null, flatRects(siblings), spacingTargets ? flatRects(spacingTargets) : null)
  return {
    free: () => index.free(),
    snap: (moving: Bounds, threshold: number): SmartSnapResult => {
      const result = parseSmartSnap(index.snap(flatRects([moving]), threshold))
      if (result.guides[0] && Math.abs(result.dx) >= threshold) { result.guides[0] = null; result.dx = 0 }
      if (result.guides[1] && Math.abs(result.dy) >= threshold) { result.guides[1] = null; result.dy = 0 }
      return result
    },
  }
}
