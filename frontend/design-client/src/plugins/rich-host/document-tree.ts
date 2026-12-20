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

export function findParentInDoc(doc: DesignDocument, id: string): { parentId?: string; pageId: string } {
  return lookupParent(doc, id, { parents: allParents(doc), pages: new Set(doc.pages.map(page => page.id)) })
}

/** Per-session topology cache for immutable authored/staged plugin snapshots. */
export function createSnapshotParentFinder() {
  const topology = new WeakMap<DesignDocument, SnapshotTopology>()
  return (doc: DesignDocument, id: string) => {
    let index = topology.get(doc)
    if (!index) {
      index = { parents: allParents(doc), pages: new Set(doc.pages.map(page => page.id)) }
      topology.set(doc, index)
    }
    return lookupParent(doc, id, index)
  }
}
