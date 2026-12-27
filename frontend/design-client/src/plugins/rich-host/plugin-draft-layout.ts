import { allParents } from '../../geometry'
import type { DesignDocument } from '../../model'
import { hasSketchSmartLayout } from '../../scene-dependencies'
import { operationsMayNeedLayout } from './session-compiler'
import { SKETCH_STYLE_PATCH_EXTENSION } from './sketch-style-bridge'
import { SKETCH_FONT_FAMILY_EXTENSION } from './sketch-style-value'

type DraftOperation = { method: string; params?: Record<string, unknown> }
type DraftResult = { method: string; result: unknown }

/** Tracks which staged plugin edits invalidate derived layout, so unrelated
 * reads on a large document never re-run a full layout solve per property write. */
export function createPluginLayoutTracker() {
  let needsLayout = false
  let dirtyAll = false
  const dirtyIds = new Set<string>()
  let dirtyParents: Map<string, string> | null = null
  let afterParents: Map<string, string> | null = null

  function nodeLayoutSensitive(doc: DesignDocument, id: string | undefined): boolean {
    if (!id) return false
    const node = doc.nodes[id]
    if (!node) return false
    if (node.layout && node.layout.mode !== 'none') return true
    if (node.sizing && (node.sizing.width === 'hug' || node.sizing.width === 'fill' ||
        node.sizing.height === 'hug' || node.sizing.height === 'fill')) return true
    return hasSketchSmartLayout(doc, node)
  }

  function needsKernelResolution(doc: DesignDocument, id: string | undefined): boolean {
    if (!id) return false
    const node = doc.nodes[id]
    if (!node) return false
    return !!node.component || !!node.componentSet || !!node.instance || !!node.instanceOrigin ||
      !!node.connector || !!node.booleanOperation ||
      Object.keys(node.bindings || {}).length > 0 || Object.keys(node.styleRefs || {}).length > 0 ||
      Object.keys(node.variableModes || {}).length > 0
  }

  function layoutAffected(doc: DesignDocument, id: string): boolean {
    if (nodeLayoutSensitive(doc, id) || needsKernelResolution(doc, id)) return true
    afterParents ??= allParents(doc)
    let parent = afterParents.get(id)
    for (let depth = 0; parent && doc.nodes[parent] && depth < 256; depth++) {
      if (nodeLayoutSensitive(doc, parent) || needsKernelResolution(doc, parent)) return true
      parent = afterParents.get(parent)
    }
    return false
  }

  function reset() {
    needsLayout = false
    dirtyAll = false
    dirtyIds.clear()
    dirtyParents = null
    afterParents = null
  }

  function markDirty(id: string) {
    dirtyIds.add(id)
    needsLayout = true
  }

  function markOperations(
    operations: readonly DraftOperation[],
    results: readonly DraftResult[],
    beforeDoc: DesignDocument,
    afterDoc: DesignDocument,
  ) {
    dirtyParents = null
    afterParents = null
    if (!operationsMayNeedLayout(operations)) return
    try {
    for (let index = 0; index < operations.length; index++) {
      const operation = operations[index]
      // Metadata-only font family writes must not poison dirtyAll in a mixed batch.
      if (operation.method === SKETCH_FONT_FAMILY_EXTENSION) continue
      const params = operation.params ?? {}
      const result = results[index]?.result as { id?: unknown } | null | undefined
      // A Sketch typography patch belongs to a single text node. Related
      // layout ancestors still invalidate via affectsNode. Unrelated reads
      // must not force a second layout of the whole draft before commit.
      if (operation.method === SKETCH_STYLE_PATCH_EXTENSION && params.action === 'textStyle' &&
          typeof params.id === 'string' && afterDoc.nodes[params.id]?.kind === 'text' &&
          !needsKernelResolution(afterDoc, params.id)) {
        markDirty(params.id)
        continue
      }
      if (operation.method === 'node.update') {
        if (Array.isArray(params.ids)) {
          const patch = params.patch && typeof params.patch === 'object' && !Array.isArray(params.patch)
            ? params.patch as Record<string, unknown> : null
          const materialized = !!patch && ('fills' in patch || 'strokes' in patch || 'bindings' in patch ||
            'styleRefs' in patch || 'variableModes' in patch)
          for (const id of params.ids) {
            if (typeof id !== 'string') continue
            if (materialized || layoutAffected(afterDoc, id)) markDirty(id)
          }
          continue
        }
        needsLayout = true
        dirtyAll = true
        continue
      }
      if (operation.method === 'node.create') {
        const created = typeof result?.id === 'string' ? result.id : typeof params.id === 'string' ? params.id : null
        if (created) {
          if (layoutAffected(afterDoc, created)) markDirty(created)
          if (typeof params.parentId === 'string' && layoutAffected(afterDoc, params.parentId))
            markDirty(params.parentId)
        } else {
          needsLayout = true
          dirtyAll = true
        }
        continue
      }
      if (operation.method === 'node.move') {
        const moved = Array.isArray(params.ids) ? params.ids.filter((id): id is string => typeof id === 'string') : []
        let layoutMoved = false
        for (const id of moved) {
          if (beforeDoc.nodes[id]) {
            dirtyParents ??= allParents(beforeDoc)
            const oldParent = dirtyParents.get(id)
            if (oldParent && (nodeLayoutSensitive(beforeDoc, oldParent) || needsKernelResolution(beforeDoc, oldParent))) {
              markDirty(oldParent)
              layoutMoved = true
            }
          }
          if (layoutAffected(afterDoc, id)) {
            markDirty(id)
            layoutMoved = true
          }
        }
        if (typeof params.parentId === 'string' && layoutAffected(afterDoc, params.parentId)) {
          markDirty(params.parentId)
          layoutMoved = true
        }
        if (layoutMoved) {
          for (const id of moved) markDirty(id)
        }
        continue
      }
      if (operation.method === 'variable.bind' || operation.method === 'variable.unbind' ||
          operation.method === 'style.apply' || operation.method === 'style.unapply') {
        if (typeof params.nodeId === 'string') {
          markDirty(params.nodeId)
          continue
        }
        needsLayout = true
        dirtyAll = true
        continue
      }
      // Deletions, style updates, layout/component/boolean mutations and other
      // host extensions may reflow arbitrary nodes; resolve fail-closed.
      needsLayout = true
      dirtyAll = true
    }
    } finally {
      dirtyParents = null
      afterParents = null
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
