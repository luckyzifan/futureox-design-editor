import type { DesignDocument, DesignNode } from './model'

/** Generated instances normally inherit shape geometry. Only an existing
 * authored FD path override may re-enter point editing in Sketch mode. */
export function editableInstancePath(doc:DesignDocument,node:DesignNode) {
  const origin=node.instanceOrigin
  if (!origin || node.instance || node.locked || !node.visible || node.kind!=='vector') return false
  const override=doc.nodes[origin.owner]?.instance?.overrides[origin.key]
  return !!(override?.network && node.network || override?.vectorGeometry && node.vectorGeometry)
}
