import { documentTransitionNodeIds, sameTopologyTransition } from '../document-patch'
import { protectedPageIds } from '../fig-document'
import { allParents, apply, bounds, boxPoints, worldMatrix } from '../geometry'
import { immutableDocument } from '../immutable-document'
import type { Bounds, DesignDocument } from '../model'
import { SpatialIndex } from '../spatial-index'

type Row = { id: string; bounds: Bounds }
type Snapshot = {
  parents: Map<string, string>
  protectedPages: ReadonlySet<string>
  ranks: Map<string, number>
  index: SpatialIndex<Row>
}

function sameProtectedPages(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}

function ownerPageId(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): string | undefined {
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at !== undefined && Object.hasOwn(doc.nodes, at)) {
    if (seen.has(at)) return undefined
    seen.add(at)
    at = parents.get(at)
  }
  return at
}

// Retain at most one immutable projection. Neither a revision number nor a
// matching document ID is evidence that a cached root or subtree is current.
let owner: WeakRef<DesignDocument> | undefined
const snapshots = new WeakMap<DesignDocument, Snapshot>()

export function authoredWorldBounds(doc: DesignDocument, id: string, parents: Map<string, string>): Bounds {
  const n = doc.nodes[id], matrix = worldMatrix(doc, id, parents)
  return bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(p => apply(matrix, p)))
}

function update(before: DesignDocument, doc: DesignDocument, prior: Snapshot, hiddenPages: ReadonlySet<string>): Snapshot | undefined {
  if (!sameProtectedPages(prior.protectedPages, hiddenPages)) return
  if (!sameTopologyTransition(before, doc)) return
  const ids = documentTransitionNodeIds(before, doc)
  if (!ids) return
  // A parent's local matrix controls the world bounds of all descendants.
  // Width/height edits affect only that row. Resolved child layout changes
  // enter the same producer diff independently.
  const dirty = new Set<string>(), pending: string[] = []
  for (const id of ids) {
    const a = Object.hasOwn(before.nodes, id) ? before.nodes[id] : undefined
    const b = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
    if (!a || !b) return
    if (!prior.ranks.has(id)) {
      if (hiddenPages.size) {
        const pageId = ownerPageId(doc, id, prior.parents)
        if (pageId !== undefined && hiddenPages.has(pageId)) continue
      }
      return
    }
    if (a.transform !== b.transform && a.transform.some((v, i) => !Object.is(v, b.transform[i])))
      pending.push(id)
    if (!Object.is(a.width, b.width) || !Object.is(a.height, b.height)) dirty.add(id)
  }
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()
    if (id === undefined || visited.has(id)) continue
    visited.add(id)
    const current = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
    if (!current) continue
    dirty.add(id)
    if (Array.isArray(current.children)) {
      for (const child of current.children) pending.push(child)
    }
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
  return { parents: prior.parents, protectedPages: hiddenPages, ranks: prior.ranks,
    index: new SpatialIndex(entries, prior.index, { removed, added }) }
}

function projection(doc: DesignDocument, hiddenPages: ReadonlySet<string>): Snapshot {
  const before = owner?.deref()
  const previous = before && snapshots.get(before)
  if (previous && before === doc && sameProtectedPages(previous.protectedPages, hiddenPages)) return previous
  const immutable = immutableDocument(doc)
  let next = immutable && before && previous ? update(before, doc, previous, hiddenPages) : undefined
  if (!next) {
    const parents = allParents(doc), ranks = new Map<string, number>()
    const rows: Row[] = []
    for (const id of Object.keys(doc.nodes)) {
      if (hiddenPages.size) {
        const pageId = ownerPageId(doc, id, parents)
        if (pageId !== undefined && hiddenPages.has(pageId)) continue
      }
      ranks.set(id, rows.length)
      rows.push({ id, bounds: authoredWorldBounds(doc, id, parents) })
    }
    next = { parents, protectedPages: hiddenPages, ranks, index: new SpatialIndex(rows, undefined, undefined, ranks) }
  }
  if (immutable) {
    if (before) snapshots.delete(before)
    snapshots.set(doc, next)
    owner = new WeakRef(doc)
  }
  return next
}

/** The same authored boxes returned by node.get. Hidden and locked nodes
 * remain queryable; visibility, page and subtree filters still apply.
 * Protected pages (external libraries, internal hidden pages, Sketch auxiliary
 * pages) are always excluded from spatial candidates. */
export function regionCandidates(doc: DesignDocument, boxes: readonly Bounds[], ancestor?: string) {
  const hiddenPages = protectedPageIds(doc)
  const { index, parents } = projection(doc, hiddenPages)
  if (ancestor !== undefined && hiddenPages.size) {
    if (hiddenPages.has(ancestor)) return { nodes: [], parents }
    if (Object.hasOwn(doc.nodes, ancestor)) {
      const ancestorPage = ownerPageId(doc, ancestor, parents)
      if (ancestorPage !== undefined && hiddenPages.has(ancestorPage)) return { nodes: [], parents }
    }
  }
  const ids = new Set<string>()
  for (const box of boxes) {
    for (const { id } of index.query(box)) {
      if (ids.has(id)) continue
      if (hiddenPages.size) {
        const pageId = ownerPageId(doc, id, parents)
        if (pageId !== undefined && hiddenPages.has(pageId)) continue
      }
      if (ancestor !== undefined) {
        let at: string | undefined = id
        const seen = new Set<string>()
        while (at !== undefined && at !== ancestor) {
          if (seen.has(at)) {
            at = undefined
            break
          }
          seen.add(at)
          at = parents.get(at)
        }
        if (at !== ancestor) continue
      }
      ids.add(id)
    }
  }
  return { nodes: Array.from(ids, id => doc.nodes[id]), parents }
}
