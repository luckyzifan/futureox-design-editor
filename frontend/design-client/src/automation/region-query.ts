import { documentTransitionNodeIds, sameTopologyTransition } from '../document-patch'
import { allParents, apply, bounds, boxPoints, worldMatrix } from '../geometry'
import { immutableDocument } from '../immutable-document'
import type { Bounds, DesignDocument } from '../model'
import { SpatialIndex } from '../spatial-index'

type Row = { id: string; bounds: Bounds }
type Snapshot = {
  parents: Map<string, string>
  ranks: Map<string, number>
  index: SpatialIndex<Row>
}

// Retain at most one immutable projection. Neither a revision number nor a
// matching document ID is evidence that a cached root or subtree is current.
let owner: WeakRef<DesignDocument> | undefined
const snapshots = new WeakMap<DesignDocument, Snapshot>()

export function authoredWorldBounds(doc: DesignDocument, id: string, parents: Map<string, string>): Bounds {
  const n = doc.nodes[id], matrix = worldMatrix(doc, id, parents)
  return bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(p => apply(matrix, p)))
}

function update(before: DesignDocument, doc: DesignDocument, prior: Snapshot): Snapshot | undefined {
  if (!sameTopologyTransition(before, doc)) return
  const ids = documentTransitionNodeIds(before, doc)
  if (!ids) return
  // A parent's local matrix controls the world bounds of all descendants.
  // Width/height edits affect only that row. Resolved child layout changes
  // enter the same producer diff independently.
  const dirty = new Set<string>(), pending: string[] = []
  for (const id of ids) {
    const a = before.nodes[id], b = doc.nodes[id]
    if (!a || !b || !prior.ranks.has(id)) return
    if (a.transform !== b.transform && a.transform.some((v, i) => !Object.is(v, b.transform[i])))
      pending.push(id)
    if (!Object.is(a.width, b.width) || !Object.is(a.height, b.height)) dirty.add(id)
  }
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()
    if (id === undefined || visited.has(id)) continue
    visited.add(id)
    dirty.add(id)
    for (const child of doc.nodes[id].children) pending.push(child)
  }
  if (!dirty.size) return prior
  const entries = prior.index.entries.slice(), removed: Row[] = [], added: Row[] = []
  for (const id of dirty) {
    const rank = prior.ranks.get(id)
    if (rank === undefined) return
    removed.push(entries[rank])
    const next = { id, bounds: authoredWorldBounds(doc, id, prior.parents) }
    entries[rank] = next
    added.push(next)
  }
  return { parents: prior.parents, ranks: prior.ranks,
    index: new SpatialIndex(entries, prior.index, { removed, added }) }
}

function projection(doc: DesignDocument): Snapshot {
  const before = owner?.deref()
  const previous = before && snapshots.get(before)
  if (previous && before === doc) return previous
  const immutable = immutableDocument(doc)
  let next = immutable && before && previous ? update(before, doc, previous) : undefined
  if (!next) {
    const parents = allParents(doc), ranks = new Map<string, number>()
    const rows = Object.keys(doc.nodes).map((id, rank) => {
      ranks.set(id, rank)
      return { id, bounds: authoredWorldBounds(doc, id, parents) }
    })
    next = { parents, ranks, index: new SpatialIndex(rows, undefined, undefined, ranks) }
  }
  if (immutable) {
    if (before) snapshots.delete(before)
    snapshots.set(doc, next)
    owner = new WeakRef(doc)
  }
  return next
}

/** The same authored boxes returned by node.get. Hidden and locked nodes
 * remain queryable; visibility, page and subtree filters still apply. */
export function regionCandidates(doc: DesignDocument, boxes: readonly Bounds[], ancestor?: string) {
  const { index, parents } = projection(doc)
  const ids = new Set<string>()
  for (const box of boxes) {
    for (const { id } of index.query(box)) {
      if (ids.has(id)) continue
      if (ancestor !== undefined) {
        let at: string | undefined = id
        while (at !== undefined && at !== ancestor) at = parents.get(at)
        if (!at) continue
      }
      ids.add(id)
    }
  }
  return { nodes: Array.from(ids, id => doc.nodes[id]), parents }
}
