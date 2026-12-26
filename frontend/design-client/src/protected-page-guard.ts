import { isProtectedPage } from './fig-document'
import type { DesignDocument } from './model'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'

const SLICE_ALIAS_BINDING_KEYS = [
  'sketchObjectId',
  'sketchLayerFromLibraryObjectID',
  'sketchInstalledWireID',
] as const

/** Return the owning page ID for `nodeId` by walking `parents`, or undefined if detached. */
export function owningPageId(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): string | undefined {
  const seen = new Set<string>()
  let current: string | undefined = nodeId
  while (current && !seen.has(current)) {
    seen.add(current)
    const parent = parents.get(current)
    if (!parent) {
      return doc.pages.some(page => page.id === current) ? current : undefined
    }
    if (!doc.nodes[parent]) {
      return doc.pages.some(page => page.id === parent) ? parent : undefined
    }
    current = parent
  }
  return undefined
}

/** True when `nodeId` lives on a protected page (external library, Figma internal, or Sketch auxiliary). */
export function isNodeOnProtectedPage(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const pageId = owningPageId(doc, nodeId, parents)
  return !!pageId && isProtectedPage(doc, pageId)
}

/** True when `rootId` or any descendant has `locked: true`. */
export function subtreeHasLockedNode(doc: DesignDocument, rootId: string): boolean {
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const layer = doc.nodes[id]
    if (!layer) continue
    if (layer.locked) return true
    for (const childId of layer.children) stack.push(childId)
  }
  return false
}

/** Remove deleted node IDs from every slice's `sketchExportIncludedLayerIds`,
 * optionally remapping replaced root IDs (`oldId -> newId`). Call before
 * deleting nodes from `doc.nodes` (or pass `sourceDoc`) so Sketch `do_objectID`
 * aliases on removed layers are resolved too. */
export function pruneSliceIncludedLayerIds(
  doc: DesignDocument,
  removed: ReadonlySet<string>,
  remap?: ReadonlyMap<string, string>,
  sourceDoc: DesignDocument = doc,
): void {
  if (!removed.size && !remap?.size) return
  const removedUpper = new Set<string>()
  const remapUpper = new Map<string, string>()

  const registerAliases = (id: string, target?: string) => {
    const upper = id.toUpperCase()
    if (target) remapUpper.set(upper, target)
    else removedUpper.add(upper)
    const src = sourceDoc.nodes[id] ?? doc.nodes[id]
    if (!src || src.kind === 'slice') return
    for (const key of SLICE_ALIAS_BINDING_KEYS) {
      const bound = readSketchNodeBinding(sourceDoc, src, key)
      if (!bound) continue
      const boundUpper = bound.toUpperCase()
      if (target) remapUpper.set(boundUpper, target)
      else removedUpper.add(boundUpper)
    }
  }

  for (const id of removed) {
    if (!remap?.has(id)) registerAliases(id)
  }
  if (remap) {
    for (const [oldId, newId] of remap) registerAliases(oldId, newId)
  }

  for (const slice of Object.values(doc.nodes)) {
    if (slice.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, slice)
    if (!included.length) continue
    let changed = false
    const next: string[] = []
    for (const rawId of included) {
      const upper = rawId.toUpperCase()
      const mapped = remap?.get(rawId) ?? remapUpper.get(upper)
      if (mapped) {
        changed = true
        if (mapped !== slice.id) next.push(mapped)
        continue
      }
      if (removed.has(rawId) || removedUpper.has(upper)) {
        changed = true
        continue
      }
      next.push(rawId)
    }
    if (changed) setSliceIncludedLayerIds(doc, slice, next)
  }
}
