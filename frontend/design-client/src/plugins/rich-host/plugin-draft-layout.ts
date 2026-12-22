import { allParents } from '../../geometry'
import type { DesignDocument } from '../../model'
import { hasSketchSmartLayout } from '../../scene-dependencies'
import { operationsMayNeedLayout } from './session-compiler'

type DraftOperation = { method: string; params?: Record<string, unknown> }
type DraftResult = { method: string; result: unknown }

/** Tracks which staged plugin edits invalidate derived layout, so unrelated
 * reads on a large document never re-run a full layout solve per property write. */
export function createPluginLayoutTracker() {
  let needsLayout = false
  let dirtyAll = false
  const dirtyIds = new Set<string>()
  let dirtyParents: Map<string, string> | null = null

  function nodeLayoutSensitive(doc: DesignDocument, id: string | undefined): boolean {
    if (!id) return false
    const node = doc.nodes[id]
    if (!node) return false
    if (node.layout && node.layout.mode !== 'none') return true
    if (node.sizing && (node.sizing.width === 'hug' || node.sizing.width === 'fill' ||
        node.sizing.height === 'hug' || node.sizing.height === 'fill')) return true
    return hasSketchSmartLayout(doc, node)
  }

  function reset() {
    needsLayout = false
    dirtyAll = false
    dirtyIds.clear()
    dirtyParents = null
  }

  function markOperations(
    operations: readonly DraftOperation[],
    results: readonly DraftResult[],
    beforeDoc: DesignDocument,
    afterDoc: DesignDocument,
  ) {
    if (!operationsMayNeedLayout(operations)) return
    needsLayout = true
    for (let index = 0; index < operations.length; index++) {
      const operation = operations[index]
      const params = operation.params ?? {}
      const result = results[index]?.result as { id?: unknown } | null | undefined
      if (operation.method === 'node.update') {
        if (Array.isArray(params.ids)) {
          for (const id of params.ids) if (typeof id === 'string') dirtyIds.add(id)
          continue
        }
        dirtyAll = true
        continue
      }
      if (operation.method === 'node.create') {
        const created = typeof result?.id === 'string' ? result.id : typeof params.id === 'string' ? params.id : null
        if (created) {
          dirtyIds.add(created)
          if (typeof params.parentId === 'string' && nodeLayoutSensitive(afterDoc, params.parentId))
            dirtyIds.add(params.parentId)
        } else dirtyAll = true
        continue
      }
      if (operation.method === 'node.move') {
        const moved = Array.isArray(params.ids) ? params.ids.filter((id): id is string => typeof id === 'string') : []
        for (const id of moved) {
          dirtyIds.add(id)
          if (beforeDoc.nodes[id]) {
            dirtyParents ??= allParents(beforeDoc)
            const oldParent = dirtyParents.get(id)
            if (oldParent && nodeLayoutSensitive(beforeDoc, oldParent)) dirtyIds.add(oldParent)
          }
        }
        if (typeof params.parentId === 'string' && nodeLayoutSensitive(afterDoc, params.parentId))
          dirtyIds.add(params.parentId)
        continue
      }
      if (operation.method === 'variable.bind' || operation.method === 'variable.unbind' ||
          operation.method === 'style.apply' || operation.method === 'style.unapply') {
        if (typeof params.nodeId === 'string') { dirtyIds.add(params.nodeId); continue }
        dirtyAll = true
        continue
      }
      // Deletions, style updates, layout/component/boolean mutations and other
      // host extensions may reflow arbitrary nodes; resolve fail-closed.
      dirtyAll = true
    }
  }

  function affectsNode(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): boolean {
    if (!needsLayout) return false
    if (dirtyAll) return true
    if (!dirtyIds.size) return true
    if (dirtyIds.has(id)) return true
    const chain = new Set<string>()
    let at: string | undefined = id
    for (let depth = 0; at && depth < 256; depth++) {
      chain.add(at)
      at = parents.get(at)
    }
    for (const dirty of dirtyIds) {
      if (chain.has(dirty)) return true
      if (!doc.nodes[dirty] && !doc.pages.some(page => page.id === dirty)) continue
      let up = parents.get(dirty)
      for (let depth = 0; up && depth < 256; depth++) {
        if (chain.has(up)) {
          if (nodeLayoutSensitive(doc, up)) return true
          break
        }
        up = parents.get(up)
      }
    }
    return false
  }

  function needsInstanceLayout(doc: DesignDocument, ids: readonly string[]): boolean {
    if (!needsLayout) return false
    for (const id of ids) {
      const node = doc.nodes[id]
      if (node && (node.instance || node.instanceOrigin)) return true
    }
    return false
  }

  return {
    get needsLayout() { return needsLayout },
    reset,
    markOperations,
    affectsNode,
    needsInstanceLayout,
  }
}
