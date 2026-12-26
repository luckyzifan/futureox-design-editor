import type { DesignDocument } from './model'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'

const SLICE_ALIAS_BINDINGS = [
  'sketchObjectId',
  'sketchLayerFromLibraryObjectID',
  'sketchInstalledWireID',
] as const

function buildAliasSet(ids: Iterable<string>, sourceDoc: DesignDocument): Set<string> {
  const aliases = new Set<string>()
  for (const id of ids) {
    aliases.add(id.toUpperCase())
    const node = sourceDoc.nodes[id]
    if (!node || node.kind === 'slice') continue
    for (const key of SLICE_ALIAS_BINDINGS) {
      const bound = readSketchNodeBinding(sourceDoc, node, key)
      if (bound) aliases.add(bound.toUpperCase())
    }
  }
  return aliases
}

/** Remove deleted node IDs (and any imported Sketch object-ID aliases) from
 * every slice's `sketchExportIncludedLayerIds` list. */
export function pruneDeletedSliceIncludedLayerIds(
  doc: DesignDocument,
  removed: ReadonlySet<string>,
  sourceDoc: DesignDocument = doc,
): void {
  if (!removed.size) return
  let aliases: Set<string> | undefined
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, candidate)
    if (!included.length) continue
    const next = included.filter(layerId => {
      if (removed.has(layerId)) return false
      if (!aliases) aliases = buildAliasSet(removed, sourceDoc)
      return !aliases.has(layerId.toUpperCase())
    })
    if (next.length !== included.length) {
      setSliceIncludedLayerIds(doc, candidate, next)
    }
  }
}

/** Remap references to `oldId` (including case-insensitive UUIDs and imported
 * Sketch object-ID aliases) to `newId` in every slice's
 * `sketchExportIncludedLayerIds` list. */
export function remapSliceIncludedLayerIds(
  doc: DesignDocument,
  oldId: string,
  newId: string,
  sourceDoc: DesignDocument = doc,
): void {
  if (!oldId || !newId || oldId === newId) return
  let aliases: Set<string> | undefined
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, candidate)
    if (!included.length) continue
    let changed = false
    const next = included.map(layerId => {
      if (layerId === oldId) {
        changed = true
        return newId
      }
      if (!aliases) aliases = buildAliasSet([oldId], sourceDoc)
      if (aliases.has(layerId.toUpperCase())) {
        changed = true
        return newId
      }
      return layerId
    })
    if (changed) {
      setSliceIncludedLayerIds(doc, candidate, next)
    }
  }
}
