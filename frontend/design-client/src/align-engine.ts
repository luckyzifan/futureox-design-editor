import { prepareSelectionArrangement, SelectionCommandError } from './commands/selection-command'
import { planArrangement } from './commands/arrangement-plan'
import { CORE_SELECTION_PROFILE } from './commands/profiles'
import type { Bounds, DesignDocument, Matrix, Point } from './model'
import { identity } from './model'
import { allParents, multiply, scene, translate, tryInverse, unionBounds, worldMatrix, type SceneEntry } from './geometry'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { smartGuidesSnapWorld, type SmartGuideSegment, type SmartSnapResult } from './canvas-smart-guides'
import { isMultiFrameSelection, multiFrameAlignPatches } from './multi-edit'
import { expandRepeats, hasRepeats, repeatSourceId } from './repeat-transforms'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

export type AlignCommand =
  | 'align-left'
  | 'align-hcenter'
  | 'align-right'
  | 'align-top'
  | 'align-vcenter'
  | 'align-bottom'
export type DistributeCommand =
  | 'distribute-horizontal'
  | 'distribute-vertical'
  | 'distribute-left'
  | 'distribute-horizontal-centers'
  | 'distribute-right'
  | 'distribute-top'
  | 'distribute-vertical-centers'
  | 'distribute-bottom'
export type PackCommand = 'pack-horizontal' | 'pack-vertical'
export type ArrangeCommand = AlignCommand | DistributeCommand | PackCommand | 'tidy'

const ALIGN_TARGETS: Record<AlignCommand, { axis: 'x' | 'y'; mode: 'start' | 'center' | 'end' }> = {
  'align-left': { axis: 'x', mode: 'start' },
  'align-hcenter': { axis: 'x', mode: 'center' },
  'align-right': { axis: 'x', mode: 'end' },
  'align-top': { axis: 'y', mode: 'start' },
  'align-vcenter': { axis: 'y', mode: 'center' },
  'align-bottom': { axis: 'y', mode: 'end' },
}

const EPS = 1e-9

function isValidBounds(r: Bounds): boolean {
  return Number.isFinite(r.x) && Number.isFinite(r.y) &&
    Number.isFinite(r.width) && Number.isFinite(r.height) &&
    r.width >= 0 && r.height >= 0 &&
    Number.isFinite(r.x + r.width) && Number.isFinite(r.y + r.height)
}

function allFiniteDeltas(deltas: readonly Point[]): boolean {
  return deltas.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y))
}

/** Per-rect world deltas for one align command. Two or more rects align to
 * their union bounds; a single rect aligns to `container` (the parent bounds).
 * The untouched axis always gets a zero delta. */
export function alignOffsets(rects: Bounds[], command: AlignCommand, container?: Bounds): Point[] | null {
  if (!rects.every(isValidBounds) || (container !== undefined && !isValidBounds(container))) return null
  const { axis, mode } = ALIGN_TARGETS[command]
  const offsets = planArrangement(CORE_SELECTION_PROFILE, rects, axis, mode, container)?.offsets ?? null
  return offsets && allFiniteDeltas(offsets) ? offsets : null
}

/** Equal edge-gap distribution along one axis. The first and last rectangles
 * in geometric order stay fixed, and the common gap can be negative.
 * Deltas follow the input order. */
export function distributeOffsets(rects: Bounds[], axis: 'x' | 'y'): Point[] | null {
  if (!rects.every(isValidBounds)) return null
  const offsets = planArrangement(CORE_SELECTION_PROFILE, rects, axis, 'distribute')?.offsets ?? null
  return offsets && allFiniteDeltas(offsets) ? offsets : null
}

/** Grid tidy: rows clustered by vertical overlap fill the original selection.
 * Multi-item rows equalize horizontal edge gaps; multiple rows equalize their
 * vertical gaps after centering each row. A single row centers every item in
 * its row band, while a single column centers horizontally and distributes vertically. */
export function tidyOffsets(rects: Bounds[]): Point[] | null {
  if (rects.length < 2 || !rects.every(isValidBounds)) return null
  const items = rects.map((r, index) => ({ r, index }))
  const rows: { items: typeof items; top: number; bottom: number }[] = []
  const sameRow = (item: typeof items[number], row: (typeof rows)[number]) => {
    const rowHeight = row.bottom - row.top, itemHeight = item.r.height
    // Hairlines have no vertical thickness to overlap; keep one inside a row
    // without accepting boundary touches, and group equal-y hairlines together.
    if (itemHeight <= 0.01 && rowHeight <= 0.01) return Math.abs(item.r.y - row.top) <= 0.01
    if (itemHeight <= 0.01) return item.r.y > row.top + 1e-9 && item.r.y < row.bottom - 1e-9
    if (rowHeight <= 0.01) return row.top > item.r.y + 1e-9 && row.top < item.r.y + itemHeight - 1e-9
    // Rotated neighbours often share a few AABB pixels without being on the
    // same visual row. Require a substantial overlap, not any touch.
    const overlap = Math.min(item.r.y + itemHeight, row.bottom) - Math.max(item.r.y, row.top)
    return overlap > Math.min(itemHeight, rowHeight) * 0.5 - 0.01
  }
  for (const item of [...items].sort((a, b) => a.r.y - b.r.y || a.index - b.index)) {
    const row = rows.at(-1)
    if (row && sameRow(item, row)) {
      row.items.push(item)
      row.top = Math.min(row.top, item.r.y)
      row.bottom = Math.max(row.bottom, item.r.y + item.r.height)
    } else rows.push({ items: [item], top: item.r.y, bottom: item.r.y + item.r.height })
  }
  rows.forEach((row) => row.items.sort((a, b) => a.r.x - b.r.x))
  const bounds = unionBounds(rects)
  if (!isValidBounds(bounds)) return null
  const deltas: Point[] = rects.map(() => ({ x: 0, y: 0 }))
  if (rows.every((row) => row.items.length === 1)) {
    const rawGapY = (bounds.height - rects.reduce((sum, r) => sum + r.height, 0)) / (rects.length - 1)
    const gapY = Math.max(0, rawGapY)
    let cursor = bounds.y
    rows.forEach((row, at) => {
      const { r, index } = row.items[0]
      const top = at === 0 ? bounds.y : (at === rows.length - 1 && rawGapY >= 0) ? bounds.y + bounds.height - r.height : cursor
      deltas[index] = { x: bounds.x + (bounds.width - r.width) / 2 - r.x, y: top - r.y }
      cursor += r.height + gapY
    })
    return allFiniteDeltas(deltas) ? deltas : null
  }
  const rowHeights = rows.map((row) => Math.max(...row.items.map(({ r }) => r.height)))
  const rawGapY = rows.length > 1
    ? (bounds.height - rowHeights.reduce((a, b) => a + b, 0)) / (rows.length - 1)
    : 0
  const gapY = Math.max(0, rawGapY)
  // Columns share one width and one gap across every row. Per-row gaps made
  // asymmetrical grids impossible to turn back into a Smart Selection.
  const columnCount = Math.max(...rows.map(row => row.items.length))
  const columnWidths = Array.from({ length: columnCount }, (_, column) =>
    Math.max(0, ...rows.map(row => row.items[column]?.r.width ?? 0)))
  const rawGapX = columnCount > 1
    ? (bounds.width - columnWidths.reduce((sum, width) => sum + width, 0)) / (columnCount - 1)
    : 0
  // When staggered rows put wide items in different columns, shared column
  // widths exceed bounds.width and make gapX deeply negative (crushing rows
  // into each other, #4947). Preserve non-overlapping per-row distribution then.
  const staggeredPerRow = rawGapX < 0 && rows.length > 1 && rows.every(row =>
    row.items.reduce((sum, { r }) => sum + r.width, 0) <= bounds.width + EPS)
  const gapX = Math.max(0, rawGapX)
  let rowTop = bounds.y
  rows.forEach((row, rowIndex) => {
    const bandTop = rowIndex === 0 ? bounds.y : (rowIndex === rows.length - 1 && rawGapY >= 0)
      ? bounds.y + bounds.height - rowHeights[rowIndex]
      : rowTop
    let left = bounds.x
    const rowGapX = staggeredPerRow && row.items.length > 1
      ? Math.max(0, (bounds.width - row.items.reduce((sum, { r }) => sum + r.width, 0)) / (row.items.length - 1))
      : gapX
    row.items.forEach(({ r, index }, column) => {
      // A lone trailing item joins the first column instead of retaining an
      // authored offset that no other row shares.
      const top = bandTop + (rowHeights[rowIndex] - r.height) / 2
      deltas[index] = { x: left - r.x, y: top - r.y }
      left += (staggeredPerRow ? r.width : columnWidths[column]) + rowGapX
    })
    rowTop += rowHeights[rowIndex] + gapY
  })
  return allFiniteDeltas(deltas) ? deltas : null
}

/** Pack layers flush side-by-side (gap 0) along one axis, preserving the
 * earliest edge in geometric order. Requires at least two layers. */
export function packOffsets(rects: Bounds[], axis: 'x' | 'y'): Point[] | null {
  if (rects.length < 2 || !rects.every(isValidBounds)) return null
  const items = rects.map((r, index) => ({ r, index }))
  const startOf = (r: Bounds) => (axis === 'x' ? r.x : r.y)
  const sizeOf = (r: Bounds) => (axis === 'x' ? r.width : r.height)
  items.sort((a, b) => startOf(a.r) - startOf(b.r) || a.index - b.index)
  const deltas: Point[] = rects.map(() => ({ x: 0, y: 0 }))
  let cursor = startOf(items[0].r)
  for (const { r, index } of items) {
    const delta = cursor - startOf(r)
    deltas[index] = axis === 'x' ? { x: delta, y: 0 } : { x: 0, y: delta }
    cursor += sizeOf(r)
  }
  return allFiniteDeltas(deltas) ? deltas : null
}

/** Equal anchor distribution for left/right/top/bottom edges or centers.
 * The first and last layers in geometric anchor order stay fixed. */
export function distributeEdgeOffsets(
  rects: Bounds[],
  command: Exclude<DistributeCommand, 'distribute-horizontal' | 'distribute-vertical'>,
): Point[] | null {
  if (rects.length < 3 || !rects.every(isValidBounds)) return null
  const horizontal = command === 'distribute-left' || command === 'distribute-right' || command === 'distribute-horizontal-centers'
  const anchorOf = (r: Bounds) => {
    switch (command) {
      case 'distribute-left': return r.x
      case 'distribute-right': return r.x + r.width
      case 'distribute-horizontal-centers': return r.x + r.width / 2
      case 'distribute-top': return r.y
      case 'distribute-bottom': return r.y + r.height
      case 'distribute-vertical-centers': return r.y + r.height / 2
    }
  }
  const items = rects.map((r, index) => ({ r, index, anchor: anchorOf(r) }))
  items.sort((a, b) => a.anchor - b.anchor || a.index - b.index)
  const first = items[0].anchor
  const last = items[items.length - 1].anchor
  const step = (last - first) / (items.length - 1)
  const deltas: Point[] = rects.map(() => ({ x: 0, y: 0 }))
  items.forEach(({ anchor, index }, pos) => {
    const target = first + step * pos
    const delta = target - anchor
    deltas[index] = horizontal ? { x: delta, y: 0 } : { x: 0, y: delta }
  })
  return allFiniteDeltas(deltas) ? deltas : null
}

export function arrangeOffsets(rects: Bounds[], command: ArrangeCommand, container?: Bounds): Point[] | null {
  if (command === 'tidy') return tidyOffsets(rects)
  if (command === 'pack-horizontal') return packOffsets(rects, 'x')
  if (command === 'pack-vertical') return packOffsets(rects, 'y')
  if (command === 'distribute-horizontal') return distributeOffsets(rects, 'x')
  if (command === 'distribute-vertical') return distributeOffsets(rects, 'y')
  if (command === 'distribute-left' || command === 'distribute-right' || command === 'distribute-horizontal-centers' ||
      command === 'distribute-top' || command === 'distribute-bottom' || command === 'distribute-vertical-centers') {
    return distributeEdgeOffsets(rects, command)
  }
  return alignOffsets(rects, command, container)
}

type AxisInterval = { start: number; end: number; crossStart: number; crossEnd: number }

function axisInterval(b: Bounds, axis: 'x' | 'y'): AxisInterval {
  return axis === 'x'
    ? { start: b.x, end: b.x + b.width, crossStart: b.y, crossEnd: b.y + b.height }
    : { start: b.y, end: b.y + b.height, crossStart: b.x, crossEnd: b.x + b.width }
}

function spacingSnapAxis(
  moving: Bounds,
  siblings: Bounds[],
  axis: 'x' | 'y',
  threshold: number,
): { delta: number; guide: SmartGuideSegment } | null {
  const m = axisInterval(moving, axis),
    size = m.end - m.start
  const near = (a: AxisInterval, b: AxisInterval) =>
    a.crossStart <= b.crossEnd + threshold && b.crossStart <= a.crossEnd + threshold
  const list = siblings
    .map((s) => axisInterval(s, axis))
    .filter((s) => near(s, m))
    .sort((a, b) => a.start - b.start || a.end - b.end)
  // Spacing values come from nearest non-overlapping same-band sibling pairs.
  // Binary-search past main-axis overlaps so cross-row/cross-column siblings
  // never mask a real same-row gap, while keeping the pointer-move hot path fast.
  const rawGaps: number[] = []
  const firstGapOrder = new Map<number, number>()
  const lowerBoundStart = (target: number, startLo: number) => {
    let lo = startLo, hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (list[mid].start < target) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  for (let i = 0; i < list.length; i++) {
    const current = list[i]
    for (let j = lowerBoundStart(current.end, i + 1); j < list.length; j++) {
      if (!near(current, list[j])) continue
      const g = list[j].start - current.end
      if (g > EPS) {
        if (!firstGapOrder.has(g)) firstGapOrder.set(g, rawGaps.length)
        rawGaps.push(g)
      }
      break
    }
  }
  const gaps = [...firstGapOrder.keys()].sort((a, b) => a - b).filter((g, index, sorted) =>
    index === 0 || g - sorted[index - 1] >= 1e-6)
  const lowerBound = (values: readonly number[], target: number) => {
    let lo = 0, hi = values.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (values[mid] < target) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const nearbyGaps = (target: number) => {
    if (!gaps.length) return [] as number[]
    const pos = lowerBound(gaps, target)
    const chosen = new Map<number, number>()
    for (let offset = -2; offset <= 2; offset++) {
      const index = pos + offset
      if (index < 0 || index >= gaps.length) continue
      const value = gaps[index]
      chosen.set(firstGapOrder.get(value) ?? index, value)
    }
    return [...chosen.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1])
  }
  // The holder keeps callback assignments visible to TypeScript's control-flow
  // analysis; a captured nullable local is otherwise narrowed to `never` here.
  const candidate: { best?: { delta: number; position: number; start: number; end: number } } = {}
  const consider = (delta: number, position: number, others: AxisInterval[]) => {
    if (!Number.isFinite(delta) || !Number.isFinite(position) || Math.abs(delta) >= threshold) return
    const normalized = Math.abs(delta) < EPS ? 0 : delta
    if (candidate.best && Math.abs(normalized) >= Math.abs(candidate.best.delta)) return
    const start = Math.min(m.crossStart, ...others.map((o) => o.crossStart))
    const end = Math.max(m.crossEnd, ...others.map((o) => o.crossEnd))
    if (!Number.isFinite(start) || !Number.isFinite(end)) return
    candidate.best = { delta: normalized, position, start, end }
  }
  for (const s of list) {
    for (const g of nearbyGaps(m.start - s.end)) {
      consider(s.end + g - m.start, s.end, [s])
    }
    for (const g of nearbyGaps(s.start - size - m.start)) {
      consider(s.start - g - size - m.start, s.start, [s])
    }
  }
  // Bracketed pair: equalize the gap on both sides of the moving rect. Allow
  // slight overlap within `threshold` so tight slots (whose equal gap is
  // smaller than `threshold`) still snap smoothly from either side; require
  // cross-axis alignment between the two anchors and no obstructing sibling
  // in the slot between them (#8053).
  const prefixMaxEnd = new Array<number>(list.length)
  for (let i = 0; i < list.length; i++) {
    prefixMaxEnd[i] = i === 0 ? list[i].end : Math.max(prefixMaxEnd[i - 1], list[i].end)
  }
  const crossOverlap = (u: AxisInterval, v: AxisInterval) =>
    u.crossStart < v.crossEnd - EPS && v.crossStart < u.crossEnd - EPS
  const hasBracketBlocker = (a: AxisInterval, b: AxisInterval) => {
    const hi = lowerBoundStart(b.start - EPS, 0)
    for (let k = hi - 1; k >= 0; k--) {
      if (prefixMaxEnd[k] <= a.end + EPS) break
      const c = list[k]
      if (c === a || c === b || c.end <= a.end + EPS) continue
      if (crossOverlap(c, m) || (crossOverlap(c, a) && crossOverlap(c, b))) return true
    }
    return false
  }
  const left = list.filter((a) => a.end <= m.start + threshold)
  const right = list.filter((b) => b.start >= m.end - threshold)
  const rightStarts = right.map((b) => b.start)
  for (const a of left) {
    const minStart = Math.max(m.end - threshold, a.end + size + EPS)
    const minIndex = lowerBound(rightStarts, minStart)
    if (minIndex >= right.length) continue
    const target = 2 * m.start + size - a.end
    const lo = Math.max(minIndex, lowerBound(rightStarts, target - 2 * threshold))
    const hiBound = target + 2 * threshold
    for (let index = lo; index < right.length && rightStarts[index] < hiBound; index++) {
      const b = right[index]
      if (!near(a, b)) continue
      const span = b.start - a.end
      if (span <= size + EPS || m.start < a.end - threshold || m.end > b.start + threshold) continue
      const delta = a.end + (span - size) / 2 - m.start
      if (!Number.isFinite(delta) || Math.abs(delta) >= threshold) continue
      const normalized = Math.abs(delta) < EPS ? 0 : delta
      if (candidate.best && Math.abs(normalized) >= Math.abs(candidate.best.delta)) continue
      if (hasBracketBlocker(a, b)) continue
      consider(delta, a.end, [a, b])
    }
  }
  const best = candidate.best
  return best ? { delta: best.delta, guide: { axis, position: best.position, start: best.start, end: best.end } } : null
}

const NO_SNAP: SmartSnapResult = { dx: 0, dy: 0, guides: [null, null] }

/** Spacing snap: drag toward a position whose edge gap to a sibling repeats an
 * existing sibling gap, or sits centered with equal gaps inside a sibling pair.
 * The returned guide line marks the stationary sibling edge and spans every
 * participating rect on the cross axis. Zero-area rects (ruler guides) never
 * contribute spacing values. */
export function spacingSnap(moving: Bounds, siblings: Bounds[], threshold: number): SmartSnapResult {
  if (!Number.isFinite(threshold) || threshold <= 0 || !isValidBounds(moving)) return NO_SNAP
  const solid = siblings.filter((s) => isValidBounds(s) && s.width > 0 && s.height > 0)
  const x = spacingSnapAxis(moving, solid, 'x', threshold),
    y = spacingSnapAxis(moving, solid, 'y', threshold)
  return { dx: x?.delta ?? 0, dy: y?.delta ?? 0, guides: [x?.guide ?? null, y?.guide ?? null] }
}

/** Full drag snap: kernel edge/center snapping plus spacing snapping, picking
 * the smallest correction per axis. `edgeSnap` is injectable so the geometry
 * stays testable without the WASM kernel. */
export function dragSnap(
  moving: Bounds,
  parent: Bounds | undefined,
  siblings: Bounds[],
  threshold: number,
  edgeSnap: typeof smartGuidesSnapWorld = smartGuidesSnapWorld,
): SmartSnapResult {
  const edge = edgeSnap(moving, parent, siblings, threshold),
    spaced = spacingSnap(moving, siblings, threshold)
  const pick = (
    edgeDelta: number,
    edgeGuide: SmartGuideSegment | null,
    spaceDelta: number,
    spaceGuide: SmartGuideSegment | null,
  ): [number, SmartGuideSegment | null] => {
    if (edgeGuide && spaceGuide)
      return Math.abs(spaceDelta) < Math.abs(edgeDelta)
        ? [spaceDelta, spaceGuide]
        : [edgeDelta, edgeGuide]
    if (spaceGuide) return [spaceDelta, spaceGuide]
    return [edgeGuide ? edgeDelta : 0, edgeGuide]
  }
  const [dx, gx] = pick(edge.dx, edge.guides[0], spaced.dx, spaced.guides[0]),
    [dy, gy] = pick(edge.dy, edge.guides[1], spaced.dy, spaced.guides[1])
  return { dx, dy, guides: [gx, gy] }
}

/** One-off edge and spacing snap. Interactive Canvas moves use a gesture-owned
 * SmartGuidesIndex. */
export function alignSnapWorld(
  moving: Bounds,
  parent: Bounds | undefined,
  siblings: Bounds[],
  threshold: number,
): SmartSnapResult {
  return dragSnap(moving, parent, siblings, threshold)
}

function expandedEntryBounds(doc: DesignDocument, page: string, movable: readonly SceneEntry[]): Bounds[] {
  if (!hasRepeats(doc)) return movable.map((e) => e.bounds)
  const movableSet = new Set(movable.map((e) => e.id))
  const needsExpand = movable.some((e) => {
    const stack = [e.id]
    while (stack.length) {
      const id = stack.pop()
      if (!id) continue
      const n = doc.nodes[id]
      if (!n) continue
      if (n.repeat && n.repeat.count > 1) return true
      for (const cid of n.children) stack.push(cid)
    }
    return false
  })
  if (!needsExpand) return movable.map((e) => e.bounds)
  const expanded = expandRepeats(doc)
  const bySource = new Map<string, Bounds[]>()
  for (const entry of scene(expanded, page)) {
    const src = repeatSourceId(expanded, entry.id)
    if (!movableSet.has(src)) continue
    let list = bySource.get(src)
    if (!list) { list = []; bySource.set(src, list) }
    list.push(entry.bounds)
  }
  return movable.map((e) => {
    const parts = bySource.get(e.id)
    return parts?.length ? unionBounds(parts) : e.bounds
  })
}

/** World-space transform patches for one arrange command over live selection
 * ids. Returns null when the command does not apply (too few layers, no
 * parent container for a single-layer align, nothing movable). */
export function arrangePatches(
  doc: DesignDocument,
  page: string,
  ids: string[],
  command: ArrangeCommand,
): Record<string, { transform: Matrix }> | null {
  if (isProtectedPage(doc, page)) return null
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (ids.some(id => Object.hasOwn(doc.nodes, id) && (
    protectedNodeReason(doc, id, protectedScope) !== null || isEffectivelyHidden(doc, id, parents)
  ))) return null
  const coreManaged = command === 'align-left' || command === 'align-hcenter' || command === 'align-right' ||
    command === 'align-top' || command === 'align-vcenter' || command === 'align-bottom' ||
    command === 'distribute-horizontal' || command === 'distribute-vertical'
  if (coreManaged) {
    if (command !== 'distribute-horizontal' && command !== 'distribute-vertical' && isMultiFrameSelection(doc, ids)) {
      return multiFrameAlignPatches(doc, page, ids, command)
    }
    try {
      const target = command === 'distribute-horizontal' ? { axis: 'x' as const, mode: 'distribute' as const } :
        command === 'distribute-vertical' ? { axis: 'y' as const, mode: 'distribute' as const } : ALIGN_TARGETS[command]
      const plan = prepareSelectionArrangement(doc, ids, target.axis, target.mode, { fresh: true })
      if (plan.ids.some(id => { let at: string | undefined = id; while (at && doc.nodes[at]) at = parents.get(at); return at !== page })) return null
      return plan.patches.length ? Object.fromEntries(plan.patches.map(patch => [patch.id, { transform: patch.transform }])) : null
    } catch (error) { if (error instanceof SelectionCommandError) return null; throw error }
  }
  const uniqueIds = [...new Set(ids)]
  if (!uniqueIds.length) return null
  const selected = new Set(uniqueIds)
  // Validate every explicit target atomically against doc.nodes and parents
  // (including locked or hidden layers omitted by scene()) before mutating anything.
  const topIds = new Set<string>()
  for (const id of uniqueIds) {
    if (!Object.hasOwn(doc.nodes, id)) return null
    if (isEffectivelyLocked(doc, id, parents) || isEffectivelyHidden(doc, id, parents)) return null
    let covered = false
    let at: string | undefined = parents.get(id)
    const seen = new Set<string>([id])
    while (at && doc.nodes[at]) {
      if (seen.has(at)) return null
      seen.add(at)
      if (selected.has(at)) covered = true
      at = parents.get(at)
    }
    if (at !== page) return null
    if (!covered) topIds.add(id)
  }
  for (const id of topIds) {
    const n = doc.nodes[id]
    const parentId = parents.get(id)
    const parent = parentId ? doc.nodes[parentId] : undefined
    // Fail closed atomically on instance-internal layers and auto-layout flow
    // children rather than silently rewriting the remaining free siblings.
    if (n.instanceOrigin) return null
    if (parent?.layout && parent.layout.mode !== 'none' && !n.sizing?.absolute && n.kind !== 'slice') {
      return null
    }
  }
  const entries = scene(doc, page)
  const movable = entries.filter((e) => topIds.has(e.id))
  if (!movable.length || movable.length !== topIds.size) return null
  let container: Bounds | undefined
  if (movable.length === 1) {
    const parentId = parents.get(movable[0].id)
    if (!parentId || !doc.nodes[parentId]) return null
    container = entries.find((e) => e.id === parentId)?.bounds
    if (!container) return null
  }
  const offsets = arrangeOffsets(expandedEntryBounds(doc, page, movable), command, container)
  if (!offsets) return null
  const patches: Record<string, { transform: Matrix }> = {}
  for (let i = 0; i < movable.length; i++) {
    const e = movable[i]
    const delta = offsets[i]
    const parent = parents.get(e.id),
      basis = parent && doc.nodes[parent] ? worldMatrix(doc, parent, parents) : identity()
    const invBasis = tryInverse(basis)
    if (!invBasis) return null
    if (Math.abs(delta.x) < EPS && Math.abs(delta.y) < EPS) continue
    const nextTransform = multiply(invBasis, multiply(translate(delta.x, delta.y), e.matrix))
    if (!nextTransform.every(Number.isFinite)) return null
    patches[e.id] = { transform: nextTransform }
  }
  return Object.keys(patches).length ? patches : null
}
