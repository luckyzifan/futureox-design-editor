import { disabledOverrideFields } from './disabled-override-fields'
import type { ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

/** Preserved Sketch node-metadata bindings that travel with a layer across
 * single-node geometry replacements (flatten, outline stroke, rasterize). */
export const PRESERVED_REPLACEMENT_SKETCH_BINDINGS = [
  'sketchLayerFlags',
  'sketchExportColorProfile',
  'sketchExportFormatFields',
  'sketchTrimTransparentPixels',
  'sketchOmitFrameFillInExport',
  'sketchSourceFade',
  'sketchFixedUnpinnedAxes',
  'sketchLegacyConstraints',
  'sketchExportLayerOptions',
  'exportGroupContentsOnly',
] as const

/** Returns `{ ownerId, slotId }` when `childId` is a user-authored root
 * directly assigned to the component instance slot hosted by `hostId`. */
export function slotRootAssignment(
  doc: DesignDocument,
  childId: string,
  hostId: string,
): { ownerId: string; slotId: string } | null {
  const child = doc.nodes[childId]
  const host = doc.nodes[hostId]
  if (!child || child.instanceOrigin || !host?.instanceOrigin) return null
  const ownerId = host.instanceOrigin.owner
  const owner = doc.nodes[ownerId]
  const spec = owner?.instance
  if (!spec?.slotContents) return null
  const slots = doc.nodes[spec.componentId]?.component?.slots
  if (!slots) return null
  for (const [slotId, roots] of Object.entries(spec.slotContents)) {
    if (slots[slotId]?.targetKey === host.instanceOrigin.key && roots.includes(childId)) {
      return { ownerId, slotId }
    }
  }
  return null
}

/** Update `owner.instance.slotContents[slotId]` when a direct slot root inside
 * `hostId` is wrapped or replaced in place (e.g. Mask Image, Flatten to Bitmap,
 * Flatten/Outline). Keeps `slotContents` in sync with `host.children` so
 * `captureOverrides` and Rust admission accept the structural replacement. */
export function replaceSlotRoots(
  doc: DesignDocument,
  hostId: string,
  removedIds: readonly string[],
  insertedIds: readonly string[],
): boolean {
  const host = doc.nodes[hostId]
  if (!host?.instanceOrigin || !removedIds.length) return false
  const owner = doc.nodes[host.instanceOrigin.owner]
  const spec = owner?.instance
  const slotContents = spec?.slotContents
  if (!spec || !slotContents) return false
  const slots = doc.nodes[spec.componentId]?.component?.slots
  if (!slots) return false
  const removed = new Set(removedIds)
  let updated = false
  for (const [slotId, roots] of Object.entries(slotContents)) {
    if (slots[slotId]?.targetKey !== host.instanceOrigin.key) continue
    if (!roots.some(id => removed.has(id))) continue
    const next: string[] = []
    const seen = new Set<string>()
    let placed = false
    for (const id of roots) {
      if (removed.has(id)) {
        if (!placed) {
          placed = true
          for (const inserted of insertedIds) {
            if (!seen.has(inserted)) {
              seen.add(inserted)
              next.push(inserted)
            }
          }
        }
        continue
      }
      if (!seen.has(id)) {
        seen.add(id)
        next.push(id)
      }
    }
    if (next.length) {
      slotContents[slotId] = next
    } else {
      delete slotContents[slotId]
      if (!Object.keys(slotContents).length) delete spec.slotContents
    }
    updated = true
  }
  return updated
}

/** True when a generated `instanceOrigin` node has paint overrides disabled by
 * its master component (`sketchLayerFlags.allowsOverrides: false`,
 * `sketchAllowsOverrides: 'false'`, `sketchOverrideProperties`, or
 * `component.disabledOverrides`). */
export function isPaintOverrideDisabled(
  doc: DesignDocument,
  nodeId: string,
  parents: ParentMap,
  channel: 'fills' | 'strokes' | 'both',
): boolean {
  const node = doc.nodes[nodeId]
  if (!node?.instanceOrigin) return false
  const disabled = disabledOverrideFields(doc, nodeId, parents)
  if (disabled) {
    if (channel === 'fills') {
      if (
        disabled.has('fills') ||
        disabled.has('fillColor') ||
        disabled.has('layerStyle') ||
        (node.kind === 'text' && disabled.has('textStyle'))
      ) {
        return true
      }
    } else if (channel === 'strokes') {
      if (disabled.has('strokes') || disabled.has('layerStyle')) {
        return true
      }
    } else if (
      disabled.has('fills') ||
      disabled.has('strokes') ||
      disabled.has('fillColor') ||
      disabled.has('layerStyle') ||
      (node.kind === 'text' && disabled.has('textStyle'))
    ) {
      return true
    }
  }
  let cursor: DesignNode | undefined = node
  for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
    const owner: DesignNode | undefined = doc.nodes[cursor.instanceOrigin.owner]
    const source: DesignNode | undefined = owner?.instance ? doc.nodes[owner.instance.componentId] : undefined
    if (source && readSketchNodeBinding(doc, source, 'sketchAllowsOverrides') === 'false') {
      return true
    }
    const disabledKeys = source?.component?.disabledOverrides
    if (disabledKeys?.length) {
      const { key, source: sourceId } = cursor.instanceOrigin
      if (disabledKeys.includes(key) || (sourceId && disabledKeys.includes(sourceId))) {
        return true
      }
    }
    cursor = owner
  }
  return false
}

/** Copy Sketch layer-flag and export metadata bindings when `source` is
 * replaced by `target`. */
export function copyPreservedSketchReplacementMetadata(
  sourceDoc: DesignDocument,
  source: DesignNode,
  targetDoc: DesignDocument,
  target: DesignNode,
): void {
  for (const key of PRESERVED_REPLACEMENT_SKETCH_BINDINGS) {
    const value = readSketchNodeBinding(sourceDoc, source, key)
    if (value !== undefined) {
      setSketchNodeBinding(targetDoc, target, key, value)
    }
  }
}
