import { worldMatrix, type ParentMap, type SceneEntry, type SpatialIndex } from './geometry'
import { kernelFillWorld, kernelHitWorld } from './kernel/picking'
import type { DesignDocument, Point } from './model'
import { interactivePath } from './selection-hierarchy'

export type CanvasLayerCandidate = { id: string; name: string; locked: boolean; hidden?: boolean }

export type CanvasLayerCandidateInput = {
  /** Authored document for layer names, visibility/lock paths and picker rows. */
  document: DesignDocument
  /** Authored page paired with `document` for interactive path checks. */
  page: string
  /** Shell document whose page/node child arrays define sibling order. */
  orderDocument: DesignDocument
  /** Shell page searched in `orderDocument.pages` for the root child order. */
  orderPage: string
  /** Presented document used for hit geometry and clipping. */
  shown: DesignDocument
  shownParents: ParentMap
  parents: ParentMap
  /** Presented scene index queried for painted hits. */
  displayedIndex: SpatialIndex
  point: Point
  zoom: number
  /** Outline hits at `point`; when non-empty they replace paint hits. */
  outlinesAtPoint?: readonly SceneEntry[]
}

type ChildList = {
  lastIndexOf?: (search: string) => number
  forEach?: (visit: (value: string, index: number) => void) => void
}

function lastIndexIn(children: unknown, id: string): number {
  if (!children) return -1
  const list = children as ChildList
  if (typeof list.lastIndexOf === 'function') return list.lastIndexOf(id)
  if (typeof list.forEach === 'function') {
    let found = -1
    list.forEach((value, index) => { if (value === id) found = index })
    return found
  }
  return -1
}

/**
 * Deep layer candidate pipeline for canvas right-click and the layer picker.
 * Works in O(hit candidates × hierarchy depth) instead of scanning every scene
 * entry or document node, while preserving the original candidate order,
 * names and locked/hidden flags for malformed links as well.
 */
export function canvasLayerCandidates(input: CanvasLayerCandidateInput): CanvasLayerCandidate[] {
  const { document, page, orderDocument, orderPage, shown, shownParents, parents, displayedIndex, point, zoom } = input
  const outlinesAtPoint = input.outlinesAtPoint ?? []

  // interactivePath walks the authored ancestry; the same id is queried with
  // locked layers allowed (hit test) and disallowed (final lock flag).
  const pathVerdicts = [new Map<string, boolean>(), new Map<string, boolean>()]
  const pathAllowed = (id: string, allowLocked: boolean) => {
    const cache = pathVerdicts[allowLocked ? 1 : 0]
    const cached = cache.get(id)
    if (cached !== undefined) return cached
    const allowed = interactivePath(document, page, id, allowLocked, parents).length > 0
    cache.set(id, allowed)
    return allowed
  }

  // Several clipped ancestors can be tested for one candidate; worldMatrix is
  // a pure fold over the presented parent chain and is safe to share here.
  const matrices = new Map<string, ReturnType<typeof worldMatrix>>()
  const shownMatrix = (id: string) => {
    let matrix = matrices.get(id)
    if (matrix === undefined) {
      matrix = worldMatrix(shown, id, shownParents)
      matrices.set(id, matrix)
    }
    return matrix
  }

  const rawCandidates: CanvasLayerCandidate[] = outlinesAtPoint.length
    ? outlinesAtPoint.map(entry => ({
        id: entry.id, name: orderDocument.nodes[entry.id].name, locked: entry.locked, hidden: entry.hidden,
      }))
    : displayedIndex.query({
        x: point.x - 5 / zoom, y: point.y - 5 / zoom, width: 10 / zoom, height: 10 / zoom,
      }).reverse().filter(entry => {
        if (!pathAllowed(entry.id, true)) return false
        const node = shown.nodes[entry.id]
        return kernelHitWorld(node, point, entry.matrix, zoom) && !entry.ancestors.some(id => {
          const parent = shown.nodes[id]
          return parent.clip && !kernelFillWorld(parent, point, shownMatrix(id), zoom)
        })
      }).map(entry => ({
        id: entry.id, name: document.nodes[entry.id].name,
        locked: entry.locked || !pathAllowed(entry.id, false),
      }))

  // Groups have no paint for kernelHitWorld, so the picker must add the hit
  // leaf's full authored ancestry. Rows read outermost first; equal depths
  // keep front-to-back stacking. First hit for an id wins that row.
  const layerRows = new Map<string, CanvasLayerCandidate>()
  const addLayerRow = (id: string): void => {
    if (layerRows.has(id)) return
    const ancestor = displayedIndex.entryFor(id)
    const node = document.nodes[id]
    if (!ancestor || !node) return
    layerRows.set(id, {
      id, name: node.name,
      locked: ancestor.locked || !pathAllowed(id, false),
      hidden: ancestor.hidden,
    })
  }
  for (const candidate of rawCandidates) {
    const entry = displayedIndex.entryFor(candidate.id)
    if (!entry) { layerRows.set(candidate.id, candidate); continue }
    for (const id of entry.ancestors) addLayerRow(id)
    addLayerRow(entry.id)
  }

  // Precompute each candidate's authored ancestor path once instead of
  // rebuilding it inside every comparison.
  const paths = new Map<string, readonly string[]>()
  for (const candidate of layerRows.values()) {
    const chain: string[] = []
    for (let at: string | undefined = candidate.id; at; at = parents.get(at)) chain.push(at)
    paths.set(candidate.id, chain.reverse())
  }

  // The legacy sibling table used page children followed by all document
  // nodes, so duplicate child ids kept their last occurrence's index. Resolve
  // only the path ids lazily through the known parent, and fall back to the
  // exact global scan for malformed/missing links or exotic node maps.
  const legacySiblingIndex = new Map<string, number>()
  const pageChildren = orderDocument.pages.find(item => item.id === orderPage)?.children
  const nodesPrototype = Object.getPrototypeOf(orderDocument.nodes)
  const useLegacyScan = orderDocument !== document || orderPage !== page ||
    (nodesPrototype !== Object.prototype && nodesPrototype !== null)
  if (useLegacyScan) {
    pageChildren?.forEach((id, index) => legacySiblingIndex.set(id, index))
    for (const node of Object.values(orderDocument.nodes)) node.children?.forEach((id, index) => legacySiblingIndex.set(id, index))
  }
  const scanSibling = (id: string): number => {
    let found = lastIndexIn(pageChildren, id)
    for (const node of Object.values(orderDocument.nodes)) {
      const index = lastIndexIn(node.children, id)
      if (index >= 0) found = index
    }
    return found
  }
  const siblingLookup = new Map<string, number>()
  const siblingIndexFor = (id: string): number => {
    if (useLegacyScan) return legacySiblingIndex.get(id) ?? 0
    const cached = siblingLookup.get(id)
    if (cached !== undefined) return cached
    let found = -1
    const parent = parents.get(id)
    if (parent === orderPage) {
      found = lastIndexIn(pageChildren, id)
    } else if (parent) {
      const parentNode = Object.prototype.propertyIsEnumerable.call(orderDocument.nodes, parent)
        ? orderDocument.nodes[parent] : undefined
      if (parentNode) found = lastIndexIn(parentNode.children, id)
    }
    if (found < 0) found = scanSibling(id)
    const value = found >= 0 ? found : 0
    siblingLookup.set(id, value)
    return value
  }

  const emptyPath: readonly string[] = []
  return [...layerRows.values()].sort((left, right) => {
    // Visual front-to-back preorder: a front frame's children read above
    // that frame, and the whole front sibling subtree precedes the next
    // sibling subtree. Sorting by depth first put background frames above
    // foreground children in the ⌘/Shift layer picker.
    const a = paths.get(left.id) ?? emptyPath, b = paths.get(right.id) ?? emptyPath
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      if (a[index] === b[index]) continue
      const ai = siblingIndexFor(a[index]), bi = siblingIndexFor(b[index])
      if (ai !== bi) return bi - ai
      // Unknown sibling order: keep the presented scene's front-to-back
      // rank as the tie breaker.
      const ar = displayedIndex.rankFor(a[index]) ?? 0, br = displayedIndex.rankFor(b[index]) ?? 0
      return br - ar
    }
    if (a.length === b.length) return 0
    // Parent-first preorder: containers read before their descendants,
    // while front subtrees still precede background subtrees.
    return a.length - b.length
  })
}
