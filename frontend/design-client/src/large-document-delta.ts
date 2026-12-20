import { documentPatch, equalValue } from './document-patch'
import type { DesignDocument, DesignNode } from './model'

const properties = new Set(['name', 'transform', 'width', 'height', 'opacity', 'visible', 'locked'])

/** The native source owner keeps the validated working set. A bounded node
 * property edit carries only its changed values, never untouched images,
 * fonts or the other projected nodes. All other edits retain the full
 * admission path, including new layers and document-level fields. */
export function jsonCanvasEdit(before: DesignDocument, after: DesignDocument, workingDocumentId = before.id) {
  const full = () => JSON.stringify(workingDocumentId === after.id ? after : { ...after, id: workingDocumentId })
  const patch = documentPatch(before, after)
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > 128) return full()
  for (const field of Object.keys(patch.fields)) {
    const key = field as keyof DesignDocument
    if (Object.hasOwn(before, key) !== Object.hasOwn(after, key) || !equalValue(before[key], after[key])) return full()
  }
  const edits = []
  for (const nodeId of ids) {
    const original = before.nodes[nodeId], next = patch.nodes[nodeId]
    if (!original || !next || next.id !== nodeId || original.id !== nodeId) return full()
    const set: Record<string, unknown> = {}
    for (const field of new Set([...Object.keys(original), ...Object.keys(next)])) {
      const key = field as keyof DesignNode
      if (Object.hasOwn(original, key) === Object.hasOwn(next, key) && equalValue(original[key], next[key])) continue
      if (!properties.has(field) || next[key] == null) return full()
      set[field] = next[key]
    }
    if (Object.keys(set).length) edits.push({ nodeId, set })
  }
  if (!edits.length) return full()
  if (edits.length === 1) return JSON.stringify(['futureox.large-properties.v1', { workingDocumentId, ...edits[0] }])
  const batch = JSON.stringify(['futureox.large-properties.v2', { workingDocumentId, edits }])
  // Keep explicit full-admission compatibility for unusually long metadata.
  return batch.length > 512 * 1024 ? full() : batch
}
