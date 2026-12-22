import type { ComponentProperty, DesignDocument, DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

const binding = 'sketchOverrideProperties'
const nativeField = { text: 'stringValue', boolean: 'isVisible', 'instance-swap': 'symbolID' } as const
type InventoryEntry = Record<string, unknown> & { overrideName: string; canOverride: boolean }
type OverrideRow = { key: string; name: string; field: string; targetKey: string; at: number; enabled: boolean }

function sourceDisablesAllOverrides(document: DesignDocument, source: DesignNode): boolean {
  const flags = readSketchNodeBinding(document, source, 'sketchLayerFlags')
  if (flags === undefined) return false
  try {
    const parsed = JSON.parse(flags) as { allowsOverrides?: unknown }
    return parsed?.allowsOverrides === false
  } catch { /* malformed metadata keeps the authored entries */ }
  return false
}

/** Resolve addresses only through the source's own authored template. Each
 * slash step walks nested groups/frames/stacks; a step that names a nested
 * instance crosses into that instance's source before resolving the next. */
function addresses(document: DesignDocument) {
  const byRoot = new Map<string, Map<string, { node: DesignNode; names: string[] }>>()
  const mapFor = (root: DesignNode) => {
    let map = byRoot.get(root.id)
    if (map) return map
    map = new Map()
    const visit = (target: DesignNode, names: string[]) => {
      const key = target.id.toLowerCase()
      if (!map!.has(key)) map!.set(key, { node: target, names })
      if (target.componentKey) {
        const alias = target.componentKey.toLowerCase()
        if (!map!.has(alias)) map!.set(alias, { node: target, names })
      }
      if (!target.instance) for (const childId of target.children) {
        const child = document.nodes[childId]
        if (child) visit(child, [...names, child.name])
      }
    }
    visit(root, [])
    byRoot.set(root.id, map)
    return map
  }
  return (source: DesignNode, path: string) => {
    let root = source
    let prefixNames: string[] = []
    let node: DesignNode | undefined
    const parts = path.split('/')
    if (parts.length > 32) return
    for (const [index, raw] of parts.entries()) {
      const id = raw.toLowerCase()
      let match: { node: DesignNode; names: string[] } | undefined
      if (index === 0 && raw === '$root') match = { node: root, names: [] }
      else match = mapFor(root).get(id)
      if (!match) return
      node = match.node
      if (index === parts.length - 1) {
        const names = [...prefixNames, ...match.names]
        return node ? { node, names } : undefined
      }
      if (node.instance) {
        const nestedSource = document.nodes[node.instance.componentId]
        if (!nestedSource?.component) return
        prefixNames = [...prefixNames, ...match.names]
        root = nestedSource
      }
    }
    return node ? { node, names: prefixNames } : undefined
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
      const visit = (id: string, path: string[], stack: Set<string>) => {
        const child = document.nodes[id]
        if (!child || child.instanceOrigin) return
        const key = child.componentKey || child.id
        const address = [...path, key].join('/')
        const native = (field: string) => {
          const overrideName = `${address}_${field}`
          if (seen.has(overrideName)) return
          seen.add(overrideName)
          entries.push({ _class: 'overrideProperty', overrideName, canOverride: true })
        }
        if (child.kind === 'text') native('stringValue')
        if (child.instance) native('symbolID')
        else if (child.fills.some(fill => fill.kind === 'image')) native('image')
        if (child.instance) {
          const nested = document.nodes[child.instance.componentId]
          if (nested?.component && !stack.has(nested.id) && stack.size < 32) {
            const next = new Set(stack)
            next.add(nested.id)
            for (const nestedChild of nested.children) visit(nestedChild, [...path, key], next)
          }
        } else for (const nested of child.children) visit(nested, [...path, key], stack)
      }
      for (const child of source.children) visit(child, [], new Set([source.id]))
    }
  }
  if (sourceDisablesAllOverrides(document, source))
    for (const entry of entries) entry.canOverride = false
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

const ALL_NATIVE_OVERRIDE_FIELDS = [
  'stringValue', 'image', 'symbolID', 'isVisible', 'textStyle', 'layerStyle',
  'fillColor', 'tintColor', 'fills', 'strokes', 'effects',
] as const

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
  const all = sourceDisablesAllOverrides(document, source) ||
      (!inventory && readSketchNodeBinding(document, source, binding) !== undefined)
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
