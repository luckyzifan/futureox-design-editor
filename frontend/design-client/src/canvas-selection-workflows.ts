import { allParents, apply, contours, intersects, pointInContours, strokeWalks, vertexIndex, walkPoints, type ParentMap, type SceneEntry, type SpatialIndex } from './geometry'
import type { Bounds, DesignDocument, Point } from './model'
import { kernelSpatialDocument } from './kernel/picking'
import { interactivePath, marqueeScope } from './selection-hierarchy'
import { createMatchingKeyCache, matchingLayerKey } from './selection-queries'

export type MarqueeSelectionOptions = {
  deep: boolean
  contained: boolean
  additive: boolean
  toggle: boolean
  ignoreId?: string | null
  /** An unselected top-level frame starts an internal marquee even though its
   * empty fill is the picked layer. The dragged children stay in that frame. */
  scope?: string
  sketch?: boolean
  topLevel?: boolean
  /** Figma Shift: add or remove only layers matching the nested selection. */
  matching?: boolean
}

/** Shift at the start or the release, and not a deep or Sketch marquee. */
export function marqueeUsesMatchingSelection(input: {
  sketch: boolean
  deep: boolean
  shift: boolean
  startedWithShift: boolean
}): boolean {
  return !input.sketch && !input.deep && (input.shift || input.startedWithShift)
}

function boundsInside(bounds: Bounds, area: Bounds) {
  return bounds.x >= area.x && bounds.y >= area.y &&
    bounds.x + bounds.width <= area.x + area.width &&
    bounds.y + bounds.height <= area.y + area.height
}

const insideBounds = (point: Point, bounds: Bounds) =>
  point.x >= bounds.x && point.y >= bounds.y &&
  point.x <= bounds.x + bounds.width && point.y <= bounds.y + bounds.height

function segmentCrosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const orientation = (p: Point, q: Point, r: Point) => {
    const value = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y)
    return Math.abs(value) < 1e-9 ? 0 : value > 0 ? 1 : -1
  }
  const onSegment = (p: Point, q: Point, r: Point) =>
    Math.min(p.x, r.x) - 1e-9 <= q.x && q.x <= Math.max(p.x, r.x) + 1e-9 &&
    Math.min(p.y, r.y) - 1e-9 <= q.y && q.y <= Math.max(p.y, r.y) + 1e-9
  const o1 = orientation(a, b, c), o2 = orientation(a, b, d),
    o3 = orientation(c, d, a), o4 = orientation(c, d, b)
  if (o1 !== o2 && o3 !== o4) return true
  return o1 === 0 && onSegment(a, c, b) || o2 === 0 && onSegment(a, d, b) ||
    o3 === 0 && onSegment(c, a, d) || o4 === 0 && onSegment(c, b, d)
}

/** A marquee outline is a list of independent subpaths. Open paths must not be
 * treated as a closed filled contour, and separate subpaths must not be bridged
 * into one polygon. Containers contribute their transformed oriented box so a
 * rotated frame is hit by its actual rectangle, not its larger AABB. */
type MarqueeOutline = { loops: { points: Point[]; closed: boolean }[]; filled: boolean }

function marqueeOutline(document: DesignDocument, entry: SceneEntry): MarqueeOutline | null {
  const node = document.nodes[entry.id]
  if (!node) return null
  const container = node.kind === 'group' || node.kind === 'frame' || node.kind === 'section' ||
    node.booleanOperation || node.component || node.instance || node.componentSet
  if (container) {
    // Unrotated containers keep the cheaper axis-aligned bounds path.
    if (entry.matrix[1] === 0 && entry.matrix[2] === 0) return null
    const corners = [
      { x: 0, y: 0 }, { x: node.width, y: 0 },
      { x: node.width, y: node.height }, { x: 0, y: node.height },
    ].map(point => apply(entry.matrix, point))
    return { loops: [{ points: corners, closed: true }], filled: true }
  }
  if (node.kind === 'line' && !node.network)
    return {
      loops: [{ points: [{ x: 0, y: 0 }, { x: node.width, y: node.height }].map(point => apply(entry.matrix, point)), closed: false }],
      filled: false,
    }
  if (node.network) {
    const vertices = vertexIndex(node.network)
    const loops = strokeWalks(node.network).map(walk => ({
      points: walkPoints(node.network!, walk, vertices).map(point => apply(entry.matrix, point)),
      closed: walk.closed,
    })).filter(loop => loop.points.length >= 2)
    if (loops.length) {
      return {
        loops,
        filled: node.fills.some(paint => paint.visible !== false && (paint.opacity ?? 1) > 0),
      }
    }
  }
  const loops = contours(node).map(points => ({ points: points.map(point => apply(entry.matrix, point)), closed: true }))
  if (!loops.length) return null
  return { loops, filled: node.fills.some(paint => paint.visible !== false && (paint.opacity ?? 1) > 0) }
}

function outlineIntersectsArea(outline: MarqueeOutline, area: Bounds): boolean {
  const corners = [
    { x: area.x, y: area.y }, { x: area.x + area.width, y: area.y },
    { x: area.x + area.width, y: area.y + area.height }, { x: area.x, y: area.y + area.height },
  ]
  for (const loop of outline.loops) {
    const points = loop.points
    if (points.some(point => insideBounds(point, area))) return true
    if (outline.filled && loop.closed && points.length >= 3 &&
        corners.some(corner => pointInContours(corner, [points]))) return true
    // A marquee wholly inside a hollow stroke-only shape must not select it:
    // only actual path segments count for unfilled contours.
    const edges = points.length === 2 ? 1 : loop.closed ? points.length : points.length - 1
    for (let index = 0; index < edges; index++) {
      const a = points[index], b = points[(index + 1) % points.length]
      for (let edge = 0; edge < corners.length; edge++)
        if (segmentCrosses(a, b, corners[edge], corners[(edge + 1) % corners.length])) return true
    }
  }
  return false
}

function marqueeIntersects(document: DesignDocument, entry: SceneEntry, area: Bounds): boolean {
  const outline = marqueeOutline(document, entry)
  return outline ? outlineIntersectsArea(outline, area) : intersects(entry.bounds, area)
}

function marqueeContains(document: DesignDocument, entry: SceneEntry, area: Bounds): boolean {
  const outline = marqueeOutline(document, entry)
  return outline
    ? outline.loops.every(loop => loop.points.every(point => insideBounds(point, area)))
    : boundsInside(entry.bounds, area)
}

/** Toggle matching layers inside the marquee. Null means the selection has no
 * nested match, so the caller keeps the ordinary scoped marquee. */
function matchingMarqueeSelection(document: DesignDocument, page: string,
  origin: readonly string[], entries: readonly SceneEntry[], area: Bounds,
  options: MarqueeSelectionOptions, parents: ParentMap): string[] | null {
  const cache = createMatchingKeyCache()
  const keys = new Set<string>()
  for (const id of origin) {
    const key = matchingLayerKey(document, id, parents, cache)
    if (key) keys.add(key)
  }
  if (!keys.size) return null
  // A layer in the current container is an ordinary sibling add/remove, not a
  // cross-frame match. Let the scoped marquee below handle that gesture.
  const originParents = new Set(origin.map(id => parents.get(id)).filter((id): id is string => !!id))
  const ignored = new Set(options.ignoreId ? interactivePath(document, page, options.ignoreId, false, parents) : [])
  const sameScope = originParents.size === 1 && entries.some(entry => {
    if (!originParents.has(entry.parent) || ignored.has(entry.id) || entry.locked) return false
    if (!(options.contained ? marqueeContains(document, entry, area) : marqueeIntersects(document, entry, area))) return false
    if (!interactivePath(document, page, entry.id, false, parents).length) return false
    // Same-name siblings still participate in the cross-frame matching rule.
    // A differently named sibling is an ordinary add/remove in this container.
    const key = matchingLayerKey(document, entry.id, parents, cache)
    return !key || !keys.has(key)
  })
  if (sameScope) return null
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (seen.has(entry.id) || ignored.has(entry.id) || entry.locked) continue
    if (!(options.contained ? marqueeContains(document, entry, area) : marqueeIntersects(document, entry, area))) continue
    if (!interactivePath(document, page, entry.id, false, parents).length) continue
    const key = matchingLayerKey(document, entry.id, parents, cache)
    if (!key || !keys.has(key)) continue
    seen.add(entry.id)
    ids.push(entry.id)
  }
  const selected = new Set(origin)
  const matches = new Set(ids)
  return [...origin.filter(id => !matches.has(id)), ...ids.filter(id => !selected.has(id))]
}

/** Use the existing world-space selection AABBs, including the presented
 * snapshot's exact curve bounds. This does not substitute hit halos, raster
 * pixels, clipping, or effect bounds for the editor's picking policy. */
export function canvasMarqueeSelection(document: DesignDocument, page: string,
  origin: readonly string[], entries: readonly SceneEntry[], area: Bounds,
  options: MarqueeSelectionOptions, parents: ParentMap = allParents(document)): string[] {
  // `entries` come from the presented scene, which resolves spatial poses.
  // Test the same projected geometry: the authored flat primitive is not the
  // visible 3D quad for a perspective tilt.
  document = kernelSpatialDocument(document)
  if (options.matching && !options.deep) {
    const matched = matchingMarqueeSelection(document, page, origin, entries, area, options, parents)
    if (matched !== null) return matched
  }
  const scopedFrame = !options.deep && options.scope && document.nodes[options.scope] ? options.scope : null
  // A new non-incremental marquee starts at the page roots even when the
  // pointerdown cleared a selection that lived inside a frame. Additive/toggle
  // marquees keep their origin scope.
  const fresh = !options.deep && !options.additive && !options.toggle && !scopedFrame
  const scope = options.topLevel ? page : fresh ? page : scopedFrame ?? marqueeScope(document, page, origin, parents)
  // Forced X starts inside an occupied hierarchy. Removing only its leaf
  // would accidentally promote its container when no other child intersects.
  const ignored = new Set(options.ignoreId ? interactivePath(document, page, options.ignoreId, false, parents) : [])
  // A partial section intersection exposes its children. A marquee
  // enclosing the whole section selects that container once.
  const openSections = new Set<string>()
  if (options.sketch && !options.topLevel) {
    for (const entry of entries) {
      if (document.nodes[entry.id]?.kind === 'section' && !boundsInside(entry.bounds, area)) openSections.add(entry.id)
    }
  }
  const inScope = (id: string) => {
    let parent = parents.get(id)
    while (parent && parent !== scope && openSections.has(parent)) parent = parents.get(parent)
    return parent === scope
  }
  const candidates = entries.filter(entry => !ignored.has(entry.id) && !entry.locked && !openSections.has(entry.id) &&
    ((!options.topLevel && options.deep) || inScope(entry.id)) &&
    (options.contained ? marqueeContains(document, entry, area) : marqueeIntersects(document, entry, area)) &&
    interactivePath(document, page, entry.id, false, parents).length > 0)
  const ancestors = new Set(options.deep && !options.topLevel ? candidates.flatMap(entry => entry.ancestors) : [])
  const ids = candidates.filter(entry => !ancestors.has(entry.id)).map(entry => entry.id)
  return mergeMarqueeHits(origin, ids, options)
}

function mergeMarqueeHits(origin: readonly string[], ids: string[], options: Pick<MarqueeSelectionOptions, 'toggle' | 'additive'>) {
  if (options.toggle) {
    const selected = new Set(origin), matches = new Set(ids)
    return [...origin.filter(id => !matches.has(id)), ...ids.filter(id => !selected.has(id))]
  }
  return options.additive ? [...new Set([...origin, ...ids])] : ids
}

/** A click on a frame selects it and other page frames overlapping its own
 * footprint. The query uses presented bounds and never grows transitively. */
export function sketchMarqueeClick(document: DesignDocument, page: string, origin: readonly string[],
  hit: string | null, index: SpatialIndex, toggle: boolean, parents: ParentMap): string[] {
  const root = hit && interactivePath(document, page, hit, false, parents)[0]
  let ids = root ? [root] : []
  if (root && document.nodes[root].kind === 'frame') {
    const bounds = index.entries.find(entry => entry.id === root)?.bounds
    if (bounds) {
      ids = index.query(bounds).filter(entry => {
        const layer = document.nodes[entry.id]
        return parents.get(entry.id) === page && layer?.kind === 'frame' && layer.visible && !layer.locked &&
          entry.bounds.x < bounds.x + bounds.width && bounds.x < entry.bounds.x + entry.bounds.width &&
          entry.bounds.y < bounds.y + bounds.height && bounds.y < entry.bounds.y + entry.bounds.height
      }).map(entry => entry.id)
    }
  }
  return mergeMarqueeHits(origin, ids, { toggle, additive: false })
}

/** Figma marquee is a drag, not a shaky click. Shift held at the start or at
 * release adds. Sketch keeps release-time Shift for XOR and Option for
 * full containment. Deep is the caller's Cmd/Ctrl or forced-X decision. */
export function marqueeReleasePlan(input: {
  sketch: boolean
  shift: boolean
  alt: boolean
  deep: boolean
  multiselect: boolean
  startedAdditive: boolean
  passedThreshold: boolean
  containByDefault?: boolean
}): { apply: false } | { apply: true; deep: boolean; contained: boolean; additive: boolean; toggle: boolean } {
  if (!input.passedThreshold) return { apply: false }
  const additive = input.sketch
    ? input.shift || input.multiselect
    : input.shift || input.startedAdditive || input.multiselect
  const contained = input.containByDefault
    ? !input.alt
    : (input.sketch && input.alt)
  return {
    apply: true,
    deep: input.deep,
    contained,
    additive,
    // Figma Shift is XOR against the starting selection. Deep (⌘) and the
    // multiselect tool stay additive.
    toggle: input.sketch ? additive : !input.deep && !input.multiselect &&
      (input.shift || input.startedAdditive),
  }
}
