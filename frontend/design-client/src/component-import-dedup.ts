import type { DesignDocument, DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

/** Cross-document provenance recorded on imported local master components so
 * repeated pastes from the same source document reuse the existing imported
 * master while independent same-name or colliding-ID sources stay isolated (#7476). */
export const IMPORTED_COMPONENT_ORIGIN_KEY = 'importedComponentOrigin'

export function encodeImportedComponentOrigin(
  sourceDocId: string,
  sourceComponentId: string,
): string | undefined {
  if (!sourceDocId || !sourceComponentId) return undefined
  return JSON.stringify([sourceDocId, sourceComponentId])
}

function externalLibraryNodeIds(doc: DesignDocument): Set<string> {
  const ids = new Set<string>()
  for (const library of Object.values(doc.designSystem?.libraries ?? {})) {
    for (const localId of Object.values(library.nodeMap)) ids.add(localId)
  }
  return ids
}

/** Look up an already-imported local master in `target` whose recorded
 * provenance matches `(source.id, sourceComponentId)`. Native components in
 * `target` (even with the same ID or name) and components from other source
 * documents carry no matching provenance and are never falsely merged. */
export function findExistingImportedMaster(
  target: DesignDocument,
  source: DesignDocument,
  sourceComponentId: string,
): string | undefined {
  if (target.id === source.id) return undefined
  const expected = encodeImportedComponentOrigin(source.id, sourceComponentId)
  if (!expected) return undefined
  const libraryIds = externalLibraryNodeIds(target)
  const direct = target.nodes[sourceComponentId]
  if (
    direct?.component &&
    !libraryIds.has(sourceComponentId) &&
    readSketchNodeBinding(target, direct, IMPORTED_COMPONENT_ORIGIN_KEY) === expected
  ) {
    return sourceComponentId
  }
  const metadata = target.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  if (!metadata || typeof metadata !== 'object') return undefined
  for (const [localId, entry] of Object.entries(metadata)) {
    if (libraryIds.has(localId)) continue
    if (entry?.bindings?.[IMPORTED_COMPONENT_ORIGIN_KEY] !== expected) continue
    if (target.nodes[localId]?.component) return localId
  }
  return undefined
}

/** Stamp cross-document provenance on a newly imported local master component. */
export function recordImportedComponentOrigin(
  target: DesignDocument,
  node: DesignNode,
  sourceDocId: string,
  sourceComponentId: string,
): void {
  if (!node.component || target.id === sourceDocId) return
  const origin = encodeImportedComponentOrigin(sourceDocId, sourceComponentId)
  if (!origin) return
  setSketchNodeBinding(target, node, IMPORTED_COMPONENT_ORIGIN_KEY, origin)
}
