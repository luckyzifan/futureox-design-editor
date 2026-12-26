import { CpuStage, measureCpuStage } from '../cpu-stage-diagnostics'
import type { DocumentPatch } from '../document-patch'
import { hasProjectedNode, projectedNode } from '../immutable-document'
import type { DesignDocument } from '../model'
import type { EditScope } from './graph'
import type { EditingGraph } from './graph-history-state'
import { PAGES_ROOT_ID } from './op-sync'

type Parent = { id: string; children: readonly string[] }

/** Changing anything besides deletion of one child needs the ordinary
 * compiler. Compare property presence too, including optional metadata. */
function deletedIndex(a: Parent, b: Parent) {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length || keys.some(k => !Object.hasOwn(b, k) ||
      k !== 'children' && !Object.is(Reflect.get(a, k), Reflect.get(b, k))) ||
      a.children.length !== b.children.length + 1) return -1
  const at = a.children.findIndex((v, i) => v !== b.children[i])
  return at >= 0 && b.children.every((v, i) => v === a.children[i < at ? i : i + 1]) ? at : -1
}

function sameExcept(a: object, b: object, changed: readonly string[]) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k =>
    Object.hasOwn(b, k) && (changed.includes(k) || Object.is(Reflect.get(a, k), Reflect.get(b, k))))
}

// Rust drops exactly the entries owned by the removed rows. Reject any other
// change to imported metadata, even if its parent container has the same id.
function cleanMetadata(before: DesignDocument, after: DesignDocument, removed: ReadonlySet<string>) {
  const a = before.designSystem, b = after.designSystem
  if (!a || !b) return a === b
  if (a !== b && !sameExcept(a, b, ['sketchContainers'])) return false
  const old = a.sketchContainers, next = b.sketchContainers
  if (!old || !next) return old === next
  const tables = ['nodeMetadata', 'textSourceLayouts'] as const
  if (old !== next && !sameExcept(old, next, tables)) return false
  for (const key of tables) {
    const x = old[key], y = next[key]
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object' || Array.isArray(x) || Array.isArray(y)) {
      if (x !== y) return false
      continue
    }
    if (x === y) {
      for (const id of removed) if (Object.hasOwn(x, id)) return false
      continue
    }
    let survivors = 0
    for (const id of Object.keys(x)) {
      if (removed.has(id)) {
        if (Object.hasOwn(y, id)) return false
      } else {
        if (!Object.hasOwn(y, id) || !Object.is(Reflect.get(x, id), Reflect.get(y, id))) return false
        survivors++
      }
    }
    if (Object.keys(y).length !== survivors) return false
  }
  return true
}

/** Prove the complete publication diff describes just one closed subtree. */
export function closedRemoval(before: DesignDocument, after: DesignDocument, patch: DocumentPatch) {
  if (before.pages.length !== after.pages.length || hasProjectedNode(before, PAGES_ROOT_ID)) return
  const fields = Object.keys(patch.fields).filter(key => key !== 'designSystem')
  if (fields.length > 1 || (fields.length && patch.fields.pages !== after.pages)) return
  const ids = Object.keys(patch.nodes)
  if (ids.length < 2 || ids.length > 4097) return
  const removed = new Set<string>()
  let parent: Parent | undefined, index = -1
  for (const id of ids) {
    const old = projectedNode(before, id)
    if (!old || old.id !== id || id === PAGES_ROOT_ID) return
    const next = patch.nodes[id]
    if (next === null) {
      if (hasProjectedNode(after, id)) return
      removed.add(id)
    } else {
      if (parent || fields.length || next !== projectedNode(after, id)) return
      parent = old
      index = deletedIndex(old, next)
    }
  }
  for (let i = 0; i < before.pages.length; i++) {
    const a = before.pages[i], b = after.pages[i]
    if (removed.has(a.id) || hasProjectedNode(before, a.id)) return
    if (a === b) continue
    if (parent || fields.length !== 1) return
    parent = a
    index = deletedIndex(a, b)
  }
  if (!parent || index < 0 || removed.size === 0 || removed.size > 4096) return
  if (!cleanMetadata(before, after, removed)) return
  const pending = [parent.children[index]]
  const checked: string[] = []
  while (pending.length) {
    const id = pending.pop()
    if (!id || !removed.delete(id)) return
    checked.push(id)
    const children = projectedNode(before, id).children
    if (pending.length + children.length > removed.size) return
    for (const child of children) pending.push(child)
  }
  if (removed.size) return
  return { parent, index, checked }
}

export function commitRemovedSubtree(graph: EditingGraph, before: DesignDocument, after: DesignDocument,
  patch: DocumentPatch, scope: EditScope): boolean {
  const remove = graph.removeSubtree
  if (!remove) return false
  const deletion = closedRemoval(before, after, patch)
  if (!deletion) return false
  const { parent, index, checked } = deletion
  const wire = measureCpuStage(CpuStage.serialize, () => JSON.stringify(checked))
  if (wire.length * 3 > 512 * 1024) return false
  const owner = parent.id
  measureCpuStage(CpuStage.historyApply, () => remove.call(graph, owner, index, wire, scope))
  return true
}
