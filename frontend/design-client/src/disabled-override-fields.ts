import type { DesignDocument, DesignNode } from './model'
import { allParents, type ParentMap } from './geometry'
import { instanceDescendantSource } from './components'
import { sketchSourceDisabledFields } from './sketch-source-overrides'

/** Text/image/visibility/instance fields whose native Sketch override can be
 * disabled on a symbol. Geometry and paint colour are not part of this list.
 * Nested component masters participate too: an outer instance inherits a nested
 * master's `allowsOverrides:false` and per-slot disabled inventory instead of
 * only consulting the outermost source definition. */
export function disabledOverrideFields(
  doc: DesignDocument,
  id: string,
  parents?: ParentMap,
): Set<string> | null {
  const node = doc.nodes[id]
  if (!node) return null
  const ownerId = node.instanceOrigin?.owner ?? (node.instance ? id : undefined)
  if (!ownerId) return null
  const owner = doc.nodes[ownerId]
  const sourceRoot = owner?.instance ? doc.nodes[owner.instance.componentId] : undefined
  if (!sourceRoot?.component) return null
  const sourceNode = node.instanceOrigin
    ? (instanceDescendantSource(doc, id) ?? doc.nodes[node.instanceOrigin.source] ?? sourceRoot)
    : sourceRoot
  const tree = parents ?? allParents(doc)
  const components = new Set<string>([sourceRoot.id])
  // Component definitions containing the authored source node (including the
  // nested master that owns it).
  for (let at: string | undefined = sourceNode.id; at && doc.nodes[at]; at = tree.get(at)) {
    if (doc.nodes[at].component) components.add(at)
  }
  // Nested instance components along the materialized node's ancestry.
  for (let at: string | undefined = id; at && doc.nodes[at]; at = tree.get(at)) {
    const current: DesignNode = doc.nodes[at]
    const componentId = current.instance?.componentId
    if (componentId && doc.nodes[componentId]?.component) components.add(componentId)
  }
  // Origin owner chain covers flattened materialized descendants whose actual
  // parent is not the nested instance that supplied the source.
  let cursor = node
  for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
    const next = doc.nodes[cursor.instanceOrigin.owner]
    if (!next) break
    if (next.instance && doc.nodes[next.instance.componentId]?.component) components.add(next.instance.componentId)
    cursor = next
  }
  const fields = new Set<string>()
  for (const componentId of components) {
    const component = doc.nodes[componentId]
    if (!component?.component) continue
    for (const field of sketchSourceDisabledFields(doc, component, sourceNode.id)) fields.add(field)
  }
  return fields.size ? fields : null
}
