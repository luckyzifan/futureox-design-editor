import { documentPatch, equalValue } from './document-patch'
import type { WorkspaceSaveDelta } from './desktop'
import type { DesignDocument, DesignNode } from './model'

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
/** Bounded JSON size probe. Walks fields and nodes while accumulating the exact
 * UTF-16 and UTF-8 length JSON.stringify would produce, and stops as soon as a
 * budget is blown so the accept path never serializes the whole delta. */
function withinJsonBudget(value: unknown, maxChars: number, maxBytes: number): boolean {
  let chars = 0
  let bytes = 0
  const over = () => chars > maxChars || bytes > maxBytes
  const plain = (n: number) => {
    chars += n
    bytes += n
  }
  const text = (input: string) => {
    plain(2)
    for (let i = 0; i < input.length; i++) {
      const code = input.charCodeAt(i)
      if (code === 0x22 || code === 0x5c) plain(2)
      else if (code < 0x20) plain(code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6)
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = input.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          chars += 2
          bytes += 4
          i++
        } else plain(6)
      } else if (code >= 0xdc00 && code <= 0xdfff) plain(6)
      else if (code < 0x80) plain(1)
      else if (code < 0x800) {
        chars += 1
        bytes += 2
      } else {
        chars += 1
        bytes += 3
      }
      if (over()) return
    }
  }
  const walk = (item: unknown, inArray: boolean): boolean => {
    if (over()) return false
    if (item === null) {
      plain(4)
      return !over()
    }
    switch (typeof item) {
      case 'string':
        text(item)
        break
      case 'number':
        plain(Number.isFinite(item) ? (Object.is(item, -0) ? 1 : String(item).length) : 4)
        break
      case 'boolean':
        plain(item ? 4 : 5)
        break
      case 'object':
        if (Array.isArray(item)) {
          plain(2)
          for (let i = 0; i < item.length; i++) {
            if (i) plain(1)
            if (!walk(item[i], true)) return false
          }
        } else {
          plain(2)
          let first = true
          for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
            if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue
            if (!first) plain(1)
            first = false
            text(key)
            plain(1)
            if (!walk(child, false)) return false
          }
        }
        break
      default:
        // undefined, functions and symbols serialize as null inside arrays and
        // are dropped from objects, so this only counts the array placeholder.
        if (!inArray) return true
        plain(4)
    }
    return !over()
  }
  return walk(value, false)
}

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

  // The estimate is exact for JSON text, but an over-budget answer is still
  // re-checked on the serialized delta so a sizing bug can only cost time.
  if (withinJsonBudget(delta, MAX_DELTA_JSON_CHARS, 256 * 1024)) return delta
  const serialized = JSON.stringify(delta)
  return serialized.length <= MAX_DELTA_JSON_CHARS && new TextEncoder().encode(serialized).byteLength <= 256 * 1024
    ? delta
    : undefined
}
