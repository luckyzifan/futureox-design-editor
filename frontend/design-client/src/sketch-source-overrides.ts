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
      names = [...names, ...match.names]
      if (index === parts.length - 1) continue
      const nestedSource = node.instance && document.nodes[node.instance.componentId]
      if (!nestedSource?.component) return
      root = nestedSource
    }
    return node ? { node, names } : undefined
  }
}

function sketchSourceOverrideInventoryResolved(
  document: DesignDocument,
  source: DesignNode,
  resolve: ReturnType<typeof addresses>,
) {
  if (!source.component) return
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
        if (child.instance) native('symbolID')
        else if (child.fills.some(fill => fill.kind === 'image')) native('image')
        for (const nested of child.children) visit(nested, [...path, id])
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

export function sketchSourceOverrideInventory(document: DesignDocument, source: DesignNode) {
  return sketchSourceOverrideInventoryResolved(document, source, addresses(document))
}

const ALL_NATIVE_OVERRIDE_FIELDS = ['stringValue', 'image', 'symbolID', 'isVisible'] as const

/** Resolve the inventory and disabled native override fields once for every
 * source layer of a component. The inspector reuses this map instead of
 * rebuilding the resolver and reparsing component metadata for each child. */
export function sketchSourceDisabledFieldIndex(document: DesignDocument, source: DesignNode) {
  const resolve = addresses(document)
  const inventory = sketchSourceOverrideInventoryResolved(document, source, resolve)
  const bySourceNode = new Map<string, Set<string>>()
  for (const row of inventory?.rows ?? []) {
    if (row.enabled) continue
    const target = resolve(source, row.targetKey)?.node
    if (!target) continue
    let fields = bySourceNode.get(target.id)
    if (!fields) bySourceNode.set(target.id, fields = new Set())
    fields.add(row.field)
  }
  const all = !inventory && readSketchNodeBinding(document, source, binding) !== undefined
    ? new Set<string>(ALL_NATIVE_OVERRIDE_FIELDS) : undefined
  return { inventory, bySourceNode, all }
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
  const index = sketchSourceDisabledFieldIndex(document, source)
  return index.all ?? index.bySourceNode.get(sourceNodeId) ?? new Set<string>()
}

export function sketchSourcePropertyFilter(document: DesignDocument, source: DesignNode) {
  const inventory = sketchSourceOverrideInventory(document, source)
  if (!inventory && readSketchNodeBinding(document, source, binding) !== undefined) return () => false
  const disabled = new Set(inventory?.rows.filter(row => !row.enabled).map(row => `${row.targetKey}_${row.field}`))
  return (property: ComponentProperty) => [property.targetKey, ...(property.alsoTargets ?? [])]
    .every(key => !disabled.has(`${key}_${nativeField[property.kind]}`))
}
