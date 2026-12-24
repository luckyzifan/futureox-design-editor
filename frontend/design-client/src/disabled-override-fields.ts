import type { DesignDocument } from './model'
import { instanceDescendantSource } from './components'
import { sketchSourceDisabledFields } from './sketch-source-overrides'

/** Text/image/visibility/instance fields whose native Sketch override can be
 * disabled on a symbol. Geometry and paint colour are not part of this list. */
export function disabledOverrideFields(doc: DesignDocument, id: string): Set<string> | null {
  const node = doc.nodes[id]
  if (!node) return null
  const ownerId = node.instanceOrigin?.owner ?? (node.instance ? id : undefined)
  if (!ownerId) return null
  const owner = doc.nodes[ownerId]
  const sourceRoot = owner?.instance ? doc.nodes[owner.instance.componentId] : undefined
  if (!sourceRoot?.component) return null
  const sourceNodeId = instanceDescendantSource(doc, id)?.id ??
    node.instanceOrigin?.source ?? sourceRoot.id
  const fields = sketchSourceDisabledFields(doc, sourceRoot, sourceNodeId)
  return fields.size ? fields : null
}
