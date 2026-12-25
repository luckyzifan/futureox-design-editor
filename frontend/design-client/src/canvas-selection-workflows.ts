import { allParents, intersects, type ParentMap, type SceneEntry, type SpatialIndex } from './geometry'
import { hasActiveMaskChild, owningSiblingMask } from './mask-chain'
import { type Bounds, type DesignDocument, type Point } from './model'
import { kernelSpatialDocument } from './kernel/picking'
import { interactivePath, marqueeScope } from './selection-hierarchy'
import { createMatchingKeyCache, matchingLayerKey } from './selection-queries'
import {
  areaConstraint,
  entryBoundsOutline,
  entryClipConstraints,
  entryOutline,
  outlineContainedInArea,
  outlineIntersectsConstraints,
  type SelectionConstraint,
} from './selection-region'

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

function marqueeIntersects(document: DesignDocument, entry: SceneEntry, area: Bounds,
  parents: ParentMap, clipCache: Map<string, SelectionConstraint>, skipClip: boolean,
  entriesById?: ReadonlyMap<string, SceneEntry>): boolean {
  const node = document.nodes[entry.id]
  if (!skipClip && node?.kind === 'group' && hasActiveMaskChild(document, node) && entriesById) {
    // A mask group's bounds include clipped-away overflow of masked siblings.
    // Intersect only when at least one visible child intersects after masking (#4968).
    let hasVisibleChild = false
    for (const childId of node.children) {
      const childEntry = entriesById.get(childId)
      if (!childEntry) continue
      hasVisibleChild = true
      if (marqueeIntersects(document, childEntry, area, parents, clipCache, skipClip, entriesById)) return true
    }
    if (hasVisibleChild) return false
  }
  const outline = entryOutline(document, entry)
  const clips = skipClip ? [] : entryClipConstraints(document, entry, parents, clipCache)
  if (!outline && !clips.length) return intersects(entry.bounds, area)
  return outlineIntersectsConstraints(outline ?? entryBoundsOutline(entry), [areaConstraint(area), ...clips])
}

function marqueeContains(document: DesignDocument, entry: SceneEntry, area: Bounds,
  parents: ParentMap, clipCache: Map<string, SelectionConstraint>, skipClip: boolean,
  entriesById?: ReadonlyMap<string, SceneEntry>): boolean {
  const node = document.nodes[entry.id]
  if (!skipClip && node?.kind === 'group' && hasActiveMaskChild(document, node) && entriesById) {
    // Each child is clipped by its own owning sibling mask (#5834): the
    // nearest active mask below it, so several masks per container and hidden
    // shape masks behave like the rendered result. A masked child is inside
    // when its owner mask entry is; without an entry the child's own clip
    // constraints below carry the hidden mask region.
    let hasVisibleChild = false
    for (const childId of node.children) {
      const childEntry = entriesById.get(childId)
      if (!childEntry) continue
      hasVisibleChild = true
      const owner = owningSiblingMask(document, node.id, childId)
      const maskEntry = owner && !owner.self ? entriesById.get(owner.mask.id) : undefined
      if (maskEntry) {
        if (!marqueeContains(document, maskEntry, area, parents, clipCache, skipClip, entriesById)) return false
      } else if (!marqueeContains(document, childEntry, area, parents, clipCache, skipClip, entriesById)) {
        return false
      }
    }
    if (hasVisibleChild) return true
  }
  const outline = entryOutline(document, entry)
  const clips = skipClip ? [] : entryClipConstraints(document, entry, parents, clipCache)
  if (!clips.length) {
    return outline
      ? outline.loops.every(loop => loop.points.every(point => insideBounds(point, area)))
      : boundsInside(entry.bounds, area)
  }
  return outlineContainedInArea(outline ?? entryBoundsOutline(entry), area, clips)
}

/** Toggle matching layers inside the marquee. Null means the selection has no
 * nested match, so the caller keeps the ordinary scoped marquee. */
function matchingMarqueeSelection(document: DesignDocument, page: string,
  origin: readonly string[], entries: readonly SceneEntry[], area: Bounds,
  options: MarqueeSelectionOptions, parents: ParentMap,
  skipClip: (entry: SceneEntry) => boolean = () => false): string[] | null {
  const cache = createMatchingKeyCache(), clipCache = new Map<string, SelectionConstraint>()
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
  const entriesById = new Map(entries.map(entry => [entry.id, entry]))
  const sameScope = originParents.size === 1 && entries.some(entry => {
    if (!originParents.has(entry.parent) || ignored.has(entry.id) || entry.locked) return false
    if (!(options.contained ? marqueeContains(document, entry, area, parents, clipCache, skipClip(entry), entriesById)
      : marqueeIntersects(document, entry, area, parents, clipCache, skipClip(entry), entriesById))) return false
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
    if (!(options.contained ? marqueeContains(document, entry, area, parents, clipCache, skipClip(entry), entriesById)
      : marqueeIntersects(document, entry, area, parents, clipCache, skipClip(entry), entriesById))) continue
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

/** Use the existing world-space selection outlines, including the presented
 * snapshot's exact curve bounds. Clipped-away geometry outside a `clip: true`
 * ancestor does not select, while no hit halo, raster pixel or effect bound is
 * substituted for the editor's picking policy. */
export function canvasMarqueeSelection(document: DesignDocument, page: string,
  origin: readonly string[], entries: readonly SceneEntry[], area: Bounds,
  options: MarqueeSelectionOptions, parents: ParentMap = allParents(document)): string[] {
  // `entries` come from the presented scene, which resolves spatial poses.
  // Test the same projected geometry: the authored flat primitive is not the
  // visible 3D quad for a perspective tilt.
  const authored = document
  document = kernelSpatialDocument(document)
  const spatial = document !== authored
  const skipClip = (entry: SceneEntry) => spatial &&
    (!!authored.nodes[entry.id]?.spatial || entry.ancestors.some(id => !!authored.nodes[id]?.spatial))
  if (options.matching && !options.deep) {
    const matched = matchingMarqueeSelection(document, page, origin, entries, area, options, parents, skipClip)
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
  const clipCache = new Map<string, SelectionConstraint>()
  const entriesById = new Map(entries.map(entry => [entry.id, entry]))
  const candidates = entries.filter(entry => !ignored.has(entry.id) && !entry.locked && !openSections.has(entry.id) &&
    ((!options.topLevel && options.deep) || inScope(entry.id)) &&
    (options.contained ? marqueeContains(document, entry, area, parents, clipCache, skipClip(entry), entriesById)
      : marqueeIntersects(document, entry, area, parents, clipCache, skipClip(entry), entriesById)) &&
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
