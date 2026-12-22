import type { ComponentProperty, DesignDocument, DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

const binding = 'sketchOverrideProperties'
const nativeField = { text: 'stringValue', boolean: 'isVisible', 'instance-swap': 'symbolID' } as const
type InventoryEntry = Record<string, unknown> & { overrideName: string; canOverride: boolean }
type OverrideRow = { key: string; name: string; field: string; targetKey: string; at: number; enabled: boolean }

/** Resolve addresses only through the source's own authored template. A slash
 * can cross a nested instance into that instance's source. */
function addresses(document: DesignDocument) {
  const byRoot = new Map<string, Map<string, { node: DesignNode; names: string[] }>>()
  return (source: DesignNode, path: string) => {
    let root = source
    let names: string[] = []
    let node: DesignNode | undefined
    const parts = path.split('/')
    if (parts.length > 32) return
    for (const [index, id] of parts.entries()) {
      let map = byRoot.get(root.id)
      if (!map) {
        map = new Map()
        const visit = (target: DesignNode, names: string[]) => {
          map!.set(target.id.toLowerCase(), { node: target, names })
          if (target.componentKey) map!.set(target.componentKey.toLowerCase(), { node: target, names })
          if (!target.instance) for (const childId of target.children) {
            const child = document.nodes[childId]
            if (child) visit(child, [...names, child.name])
          }
        }
        visit(root, [])
        byRoot.set(root.id, map)
      }
      const match = map.get(id.toLowerCase())
      if (!match) return
      node = match.node
      if (index === parts.length - 1) {
        names = [...names, ...match.names]
        continue
      }
      const nestedSource = node.instance && document.nodes[node.instance.componentId]
      if (nestedSource?.component) {
        names = [...names, ...match.names]
        root = nestedSource
      } else if (node.children.length > 0) {
        // Non-instance container (group/frame/stack) inside the same master:
        // keep resolving the next segment inside `root` without duplicating
        // container names in the display path (#5151).
        continue
      } else {
        return
      }
    }
    return node ? { node, names } : undefined
  }
}

export function sketchSourceOverrideInventory(document: DesignDocument, source: DesignNode) {
  if (!source.component) return
  const resolve = addresses(document)
  const archived = readSketchNodeBinding(document, source, binding)
  const entries: InventoryEntry[] = []
  if (archived !== undefined) {
    try {
      const decoded: unknown = JSON.parse(archived)
      if (!Array.isArray(decoded) || decoded.length > 10000 || decoded.some(item =>
        !item || typeof item !== 'object' || typeof item.overrideName !== 'string' || typeof item.canOverride !== 'boolean')) return
      entries.push(...decoded)
    } catch { return }
  } else {
    const seen = new Set<string>()
    for (const property of Object.values(source.component.properties)) {
      for (const key of [property.targetKey, ...(property.alsoTargets ?? [])]) {
        const target = resolve(source, key)
        if (!target) continue
        const overrideName = `${target.node.id}_${nativeField[property.kind]}`
        if (seen.has(overrideName)) continue
        seen.add(overrideName)
        entries.push({ _class: 'overrideProperty', overrideName, canOverride: true })
      }
    }
    // A freshly created symbol has no promoted Figma properties yet. Sketch
    // still exposes every text/image/symbol slot as a Can Override checkbox.
    if (!entries.length) {
      const visitedSources = new Set<string>([source.id])
      const visit = (id: string, path: string[]) => {
        const child = document.nodes[id]
        if (!child || child.instanceOrigin) return
        const address = [...path, id].join('/')
        const native = (field: string) => {
          const overrideName = `${address}_${field}`
          if (seen.has(overrideName)) return
          seen.add(overrideName)
          entries.push({ _class: 'overrideProperty', overrideName, canOverride: true })
        }
        if (child.kind === 'text') native('stringValue')
        if (child.instance) {
          native('symbolID')
          const nestedSource = document.nodes[child.instance.componentId]
          if (nestedSource?.component && !visitedSources.has(nestedSource.id)) {
            visitedSources.add(nestedSource.id)
            for (const nestedChild of nestedSource.children) visit(nestedChild, [...path, id])
            visitedSources.delete(nestedSource.id)
          }
          return
        }
        if (child.fills.some(fill => fill.kind === 'image')) native('image')
        // Plain groups/frames/stacks stay in the same symbol namespace; only
        // nested symbol instances add a `/` segment (#5151).
        for (const nested of child.children) visit(nested, path)
      }
      for (const child of source.children) visit(child, [])
    }
  }
  const flags = readSketchNodeBinding(document, source, 'sketchLayerFlags')
  if (flags !== undefined) {
    try {
      const parsed = JSON.parse(flags) as { allowsOverrides?: unknown }
      if (parsed?.allowsOverrides === false)
        for (const entry of entries) entry.canOverride = false
    } catch { /* malformed metadata keeps the authored entries */ }
  }
  const rows = entries.flatMap((entry, at): OverrideRow[] => {
    const split = entry.overrideName.lastIndexOf('_')
    if (split <= 0) return []
    const path = entry.overrideName.slice(0, split)
    const target = resolve(source, path)
    if (!target) return []
    const field = entry.overrideName.slice(split + 1)
    return [{ key: JSON.stringify([target.names, field]), name: target.names.join(' / '), field,
      // Keep the authored path so a nested `LeftIcon/Glyph` filter matches the
      // component property instead of collapsing to the leaf key.
      targetKey: path, at, enabled: entry.canOverride }]
  })
  return { entries, rows }
}

export function writeSketchSourceOverrides(document: DesignDocument, source: DesignNode, entries: InventoryEntry[]) {
  setSketchNodeBinding(document, source, binding, JSON.stringify(entries))
}

/** Native override field names (`stringValue`, `image`, ...) disabled for a
 * source-layer path. Direct canvas/inspector edits use this to honour
 * `canOverride: false` instead of only the property API. */
export function sketchSourceDisabledFields(
  document: DesignDocument,
  source: DesignNode,
  sourceNodeId: string,
): Set<string> {
  const resolve = addresses(document)
  const inventory = sketchSourceOverrideInventory(document, source)
  const disabled = new Set<string>()
  for (const row of inventory?.rows ?? []) {
    if (row.enabled) continue
    if (resolve(source, row.targetKey)?.node.id === sourceNodeId) disabled.add(row.field)
  }
  if (!inventory && readSketchNodeBinding(document, source, binding) !== undefined) {
    for (const field of ['stringValue', 'image', 'symbolID', 'isVisible']) disabled.add(field)
  }
  return disabled
}

export function sketchSourcePropertyFilter(document: DesignDocument, source: DesignNode) {
  const inventory = sketchSourceOverrideInventory(document, source)
  if (!inventory && readSketchNodeBinding(document, source, binding) !== undefined) return () => false
  const disabled = new Set(inventory?.rows.filter(row => !row.enabled).map(row => `${row.targetKey}_${row.field}`))
  return (property: ComponentProperty) => [property.targetKey, ...(property.alsoTargets ?? [])]
    .every(key => !disabled.has(`${key}_${nativeField[property.kind]}`))
}
