import { documentPatch, equalValue } from './document-patch'
import type { WorkspaceSaveDelta } from './desktop'
import type { DesignDocument } from './model'

/** Preserve the exact authored snapshot shape. Structural, resource and
 * unknown property edits continue through the full snapshot codec. */
export function workspaceSaveDelta(before: DesignDocument, after: DesignDocument): WorkspaceSaveDelta | undefined {
  if (before.id !== after.id) return
  const patch = documentPatch(before, after)
  if (Object.keys(patch.fields).some(field => field !== 'name') || Object.keys(patch.nodes).length > 128) return
  const delta: WorkspaceSaveDelta = { nodes: Object.create(null) }
  if (before.name !== after.name) delta.name = after.name
  for (const [id, next] of Object.entries(patch.nodes)) {
    const prior = before.nodes[id]
    if (!prior || !next) return
    const change: WorkspaceSaveDelta['nodes'][string] = {}
    const fields = new Set([...Object.keys(prior), ...Object.keys(next)])
    for (const field of fields) {
      const a = prior[field as keyof typeof prior], b = next[field as keyof typeof next]
      if (equalValue(a, b)) continue
      if (field === 'name' && typeof b === 'string') change.name = b
      else if (field === 'transform' && Array.isArray(b) && b.length === 6) change.transform = next.transform
      else if (field === 'opacity' && typeof b === 'number') change.opacity = b
      else if (field === 'visible' && typeof b === 'boolean') change.visible = b
      else return
    }
    if (Object.keys(change).length) delta.nodes[id] = change
  }
  // UTF-8 is at most three bytes per UTF-16 unit for this JSON payload.
  return JSON.stringify(delta).length <= 10 * 1024 ? delta : undefined
}
