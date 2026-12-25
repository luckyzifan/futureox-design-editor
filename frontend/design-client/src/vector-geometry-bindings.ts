import type { DesignNode } from './model'

/** Baked vector geometry must not be overwritten by its former authored
 * scalar variables. Retain unrelated paint, opacity and metadata bindings. */
export function clearReplacedVectorBindings(node: DesignNode, options: { extent?: boolean; primitive?: boolean }) {
  if (!node.bindings) return
  const next = { ...node.bindings }
  for (const field of Object.keys(next)) {
    if (options.extent && (field === 'width' || field === 'height') ||
        options.primitive && (field === 'cornerRadius' || /^radii\.[0-3]$/.test(field) || /^strokeWeights\.[0-3]$/.test(field))) delete next[field]
  }
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}
