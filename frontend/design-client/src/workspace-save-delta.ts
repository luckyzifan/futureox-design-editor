import { immutableDocument } from './immutable-document'
import { documentPatch, equalValue } from './document-patch'
import type { WorkspaceSaveDelta } from './desktop'
import type { DesignDocument, DesignNode } from './model'
import { utf8ByteLength } from './shared/encoding'

const MAX_DELTA_NODES = 512
const MAX_DELTA_JSON_CHARS = 192 * 1024

export function isEmptyWorkspaceSaveDelta(delta: WorkspaceSaveDelta): boolean {
  return (
    !Object.keys(delta.nodes).length &&
    delta.name === undefined &&
    delta.schemaVersion === undefined &&
    delta.pages === undefined &&
    delta.upsertedNodes === undefined &&
    delta.deletedNodes === undefined
  )
}

/** Preserve the exact authored snapshot shape. Root resource edits (`fonts`,
 * `designSystem`, `colorManagement`, `prototype`, `animations`) or large bulk
 * changes continue through the full snapshot codec. */
export function workspaceSaveDelta(before: DesignDocument, after: DesignDocument): WorkspaceSaveDelta | undefined {
  if (before.id !== after.id) return
  const patch = documentPatch(before, after)
  if (Object.keys(patch.fields).some(field => field !== 'name' && field !== 'schemaVersion' && field !== 'pages')) return
  const nodeEntries = Object.entries(patch.nodes)
  if (nodeEntries.length > MAX_DELTA_NODES) return

  const delta: WorkspaceSaveDelta = { nodes: Object.create(null) }
  let hasChange = false
  if (before.name !== after.name) {
    delta.name = after.name
    hasChange = true
  }
  if (before.schemaVersion !== after.schemaVersion) {
    delta.schemaVersion = after.schemaVersion
    hasChange = true
  }
  if ('pages' in patch.fields && !equalValue(before.pages, after.pages)) {
    delta.pages = after.pages
    hasChange = true
  }

  let upsertedNodes: Record<string, DesignNode> | undefined
  let deletedNodes: string[] | undefined

  for (const [id, next] of nodeEntries) {
    const prior = before.nodes[id]
    if (!next) {
      if (prior) {
        ;(deletedNodes ??= []).push(id)
        hasChange = true
      }
      continue
    }
    if (!prior) {
      ;(upsertedNodes ??= Object.create(null))[id] = next
      hasChange = true
      continue
    }
    const change: WorkspaceSaveDelta['nodes'][string] = {}
    let scalarOnly = true
    const fields = new Set([...Object.keys(prior), ...Object.keys(next)])
    for (const field of fields) {
      const a = prior[field as keyof typeof prior], b = next[field as keyof typeof next]
      if (equalValue(a, b)) continue
      if (field === 'name' && typeof b === 'string') change.name = b
      else if (field === 'transform' && Array.isArray(b) && b.length === 6) change.transform = next.transform
      else if (field === 'opacity' && typeof b === 'number') change.opacity = b
      else if (field === 'visible' && typeof b === 'boolean') change.visible = b
      else if (field === 'children' && Array.isArray(b) && b.every(child => typeof child === 'string')) change.children = b
      else if (field === 'width' && typeof b === 'number' && Number.isFinite(b)) change.width = b
      else if (field === 'height' && typeof b === 'number' && Number.isFinite(b)) change.height = b
      else if (field === 'locked' && typeof b === 'boolean') change.locked = b
      else {
        scalarOnly = false
        break
      }
    }
    if (scalarOnly) {
      if (Object.keys(change).length) {
        delta.nodes[id] = change
        hasChange = true
      }
    } else {
      ;(upsertedNodes ??= Object.create(null))[id] = next
      hasChange = true
    }
  }

  if (upsertedNodes) delta.upsertedNodes = upsertedNodes
  if (deletedNodes) delta.deletedNodes = deletedNodes
  if (!hasChange) return delta

  // Any such string alone exceeds the JSON cap, even before escaping.
  // Scalar-only edits to nodes with image paints must still stay small.
  if (upsertedNodes) for (const node of Object.values(upsertedNodes)) {
    if (node.text?.length > MAX_DELTA_JSON_CHARS ||
        node.fills?.some(p => (p.image?.length ?? 0) > MAX_DELTA_JSON_CHARS) ||
        node.strokes?.some(s => (s.paint.image?.length ?? 0) > MAX_DELTA_JSON_CHARS)) return
  }
  const serialized = JSON.stringify(delta)
  return serialized.length <= MAX_DELTA_JSON_CHARS && utf8ByteLength(serialized) <= 256 * 1024
    ? delta
    : undefined
}

/** Single recovery turn only. Recheck both snapshots and the confirmed
 * SQLite head after every await, including a rejected delta size probe. */
export function recoveryDelta() {
  let cached: { before: DesignDocument; after: DesignDocument; revision: number; generation: number; delta?: WorkspaceSaveDelta } | undefined
  return (before: DesignDocument, after: DesignDocument, revision: number, generation: number) => {
    if (!immutableDocument(before) || !immutableDocument(after)) return workspaceSaveDelta(before, after)
    if (cached && cached.before === before && cached.after === after &&
        cached.revision === revision && cached.generation === generation) return cached.delta
    const delta = workspaceSaveDelta(before, after)
    cached = { before, after, revision, generation, delta }
    return delta
  }
}
