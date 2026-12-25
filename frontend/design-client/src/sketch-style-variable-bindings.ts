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

const TEXT_RUN_STYLE_FIELDS = new Set([
  'fontId', 'fontSize', 'weight', 'italic', 'letterSpacing',
  'textCase', 'lineHeight', 'features', 'variations', 'underline', 'strikethrough',
])

export function clearSketchTextRunFields(node: DesignNode, fields: readonly string[]) {
  if (!node.bindings || !fields.length) return
  const targets = new Set(fields)
  const next = { ...node.bindings }
  let changed = false
  for (const field of Object.keys(next)) {
    const match = /^textRuns\.\d+\.([^.]+)(?:\.|$)/.exec(field)
    if (match && targets.has(match[1])) {
      delete next[field]
      changed = true
    }
  }
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

export function clearSketchTextRunStyleBindings(node: DesignNode, includeColor: boolean) {
  if (!node.bindings) return
  const next = { ...node.bindings }
  let changed = false
  for (const field of Object.keys(next)) {
    const match = /^textRuns\.\d+\.([^.]+)(?:\.|$)/.exec(field)
    if (match && (TEXT_RUN_STYLE_FIELDS.has(match[1]) || (includeColor && match[1] === 'color'))) {
      delete next[field]
      changed = true
    }
  }
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}
