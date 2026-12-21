import type { DesignDocument } from '../../model'
import type { ParentMap } from '../../geometry'

/**
 * Whether one guest x/y/rotation write can be mirrored straight into the cached
 * staged document instead of forcing a full re-stage. Kernel-derived geometry
 * (group and section bounds re-fitted from children, instance template
 * resolution, auto-layout placement) must go through a full re-stage, or the
 * cached staged view would drift from what the kernel resolves (#4710).
 */
export function transformWriteMirrorsStaged(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  const node = doc.nodes[id]
  if (!node) return false
  if (node.kind === 'group' || node.kind === 'section' || node.component || node.componentSet || node.instance || node.booleanOperation)
    return false
  for (let parent = parents.get(id); parent && doc.nodes[parent]; parent = parents.get(parent)) {
    const container = doc.nodes[parent]
    if (!container) return false
    if (container.kind !== 'frame') return false
    if (container.layout && container.layout.mode !== 'none') return false
    if (container.component || container.componentSet || container.instance || container.booleanOperation) return false
  }
  return true
}
