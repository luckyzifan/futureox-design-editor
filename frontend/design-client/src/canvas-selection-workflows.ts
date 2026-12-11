import { allParents, intersects, type ParentMap, type SceneEntry, type SpatialIndex } from './geometry'
import type { Bounds, DesignDocument } from './model'
import { interactivePath, marqueeScope } from './selection-hierarchy'
import { createMatchingKeyCache, matchingLayerKey } from './selection-queries'

export type MarqueeSelectionOptions = {
  deep: boolean
  contained: boolean
  additive: boolean
  toggle: boolean
  ignoreId?: string | null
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
  const ignored = new Set(options.ignoreId ? interactivePath(document, page, options.ignoreId, false, parents) : [])
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (seen.has(entry.id) || ignored.has(entry.id) || entry.locked) continue
    if (!(options.contained ? boundsInside(entry.bounds, area) : intersects(entry.bounds, area))) continue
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
  if (options.matching && !options.deep) {
    const matched = matchingMarqueeSelection(document, page, origin, entries, area, options, parents)
    if (matched !== null) return matched
  }
  const scope = options.topLevel ? page : marqueeScope(document, page, origin, parents)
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
    (options.contained
      ? entry.bounds.x >= area.x && entry.bounds.y >= area.y &&
        entry.bounds.x + entry.bounds.width <= area.x + area.width &&
        entry.bounds.y + entry.bounds.height <= area.y + area.height
      : intersects(entry.bounds, area)) &&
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
}): { apply: false } | { apply: true; deep: boolean; contained: boolean; additive: boolean; toggle: boolean } {
  if (!input.passedThreshold) return { apply: false }
  const additive = input.sketch
    ? input.shift || input.multiselect
    : input.shift || input.startedAdditive || input.multiselect
  return {
    apply: true,
    deep: input.deep,
    contained: input.sketch && input.alt,
    additive,
    toggle: input.sketch && additive,
  }
}
