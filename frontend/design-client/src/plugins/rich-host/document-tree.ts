import { allParents } from '../../geometry'
import type { DesignDocument } from '../../model'

type SnapshotTopology = {
  parents: ReturnType<typeof allParents>
  pages: Set<string>
}

function lookupParent(doc: DesignDocument, id: string, { parents, pages }: SnapshotTopology) {
  const parentId = parents.get(id)
  let page = parentId
  for (let depth = 0; page && depth < 256 && !pages.has(page); depth++) page = parents.get(page)
  return { parentId, pageId: page && pages.has(page) ? page : doc.pages[0]?.id ?? '', parents }
}

/** Fresh parent topology for pending plugin edits; never reuses a cached map. */
export function collectParents(doc: DesignDocument): Map<string, string> {
  const parents = new Map<string, string>()
  for (const page of doc.pages) for (const id of page.children) parents.set(id, page.id)
  for (const item of Object.values(doc.nodes)) for (const id of item.children) parents.set(id, item.id)
  return parents
}

export function findParentInDoc(doc: DesignDocument, id: string): { parentId?: string; pageId: string } {
  return lookupParent(doc, id, { parents: allParents(doc), pages: new Set(doc.pages.map(page => page.id)) })
}

/** Per-session topology cache for immutable authored/staged plugin snapshots.
 * Call `invalidate(doc)` whenever a mutable plugin draft mutates in place. */
export function createSnapshotParentFinder() {
  const topology = new WeakMap<DesignDocument, SnapshotTopology>()
  const find = (doc: DesignDocument, id: string) => {
    let index = topology.get(doc)
    if (!index) {
      index = { parents: allParents(doc), pages: new Set(doc.pages.map(page => page.id)) }
      topology.set(doc, index)
    }
    return lookupParent(doc, id, index)
  }
  find.invalidate = (doc?: DesignDocument) => {
    if (doc) topology.delete(doc)
  }
  return find
}
