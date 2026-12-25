import type { DesignNode } from './model'
import type { SharedCorners } from './sketch-shared-corners'

/** Applying a shared style replaces the local values it owns. Remove only
 * bindings for those properties, retaining independently owned attributes. */
export function clearSketchStyleBindings(node: DesignNode, fields: readonly string[]) {
  if (!node.bindings) return
  const next = { ...node.bindings }
  for (const field of Object.keys(next)) {
    if (fields.some(key => field === key || field.startsWith(`${key}.`))) delete next[field]
  }
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

export function clearSketchStyleCornerBindings(node: DesignNode, corners?: SharedCorners) {
  if (corners?.enabled && (node.kind === 'rectangle' || node.kind === 'frame'))
    clearSketchStyleBindings(node, ['radii', 'cornerRadius'])
}
