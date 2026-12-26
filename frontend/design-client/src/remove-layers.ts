import { reconcileBooleanContainerOperands } from './boolean-subpath-ops'
import { pruneEmptyGroups } from './empty-group-cleanup'
import { allParents } from './geometry'
import { immutableDocument } from './immutable-document'
import { snapshotParents } from './page-edit-scope'
import { cleanupDeletedNodeMetadata } from './pattern-source-cleanup'
import type { DesignDocument } from './model'

export function removeLayers(d: DesignDocument, ids: readonly string[], pruneEmpty: boolean, source?: DesignDocument) {
  // A page root has no lockable ancestors. Avoid materializing an entire
  // Immer node table for a single root. Nested and multi-selection edits
  // still need the complete parent map for lock checks and pruning.
  const root = ids.length === 1 ? d.pages.find(p => p.children.at(-1) === ids[0]) : undefined
  const parents = root && !d.nodes[root.id] ? new Map([[ids[0], root.id]])
    : source && immutableDocument(source) ? snapshotParents(source) : allParents(d)
  const removed = new Set<string>()
  const del = (id: string) => {
    d.nodes[id]?.children.forEach(del)
    delete d.nodes[id]
    removed.add(id)
  }
  const byParent = new Map<string, { list: string[]; drop: Set<string> }>()
  for (const id of ids) {
    let blocked = !d.nodes[id] || d.nodes[id].locked
    let current = parents.get(id)
    // Page ids appear as parents of root layers; they are not lockable nodes.
    while (!blocked && current && d.nodes[current]) {
      blocked = d.nodes[current].locked
      current = parents.get(current)
    }
    if (blocked) continue
    const p = parents.get(id)
    const list = d.nodes[p || '']?.children || d.pages.find((v) => v.id === p)?.children
    if (list && p) {
      const group = byParent.get(p)
      if (group) group.drop.add(id)
      else byParent.set(p, { list, drop: new Set([id]) })
    }
    del(id)
  }
  for (const [p, { list, drop }] of byParent) { list.splice(0, list.length, ...list.filter((id) => !drop.has(id))); reconcileBooleanContainerOperands(d, p) }
  cleanupDeletedNodeMetadata(d, removed)
  if (pruneEmpty) pruneEmptyGroups(d, parents, byParent.keys())
}
