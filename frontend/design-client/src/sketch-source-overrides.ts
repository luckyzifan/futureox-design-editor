import type { ComponentProperty, DesignDocument, DesignNode } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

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

/** The override slots the master's current children expose right now:
 * promoted component properties plus every text/text-style/layer-style/color-
 * variable/visibility/image/symbol/hotspot slot Sketch lists as a Can
 * Override checkbox (#5841/#6039). */
function freshOverrideEntries(
  document: DesignDocument,
  source: DesignNode,
  resolve: ReturnType<typeof addresses>,
): InventoryEntry[] {
  if (!source.component) return []
  const seen = new Set<string>()
  const seenSlots = new Set<string>()
  const entries: InventoryEntry[] = []
  const push = (overrideName: string, targetId: string, field: string) => {
    const slot = `${targetId}\u0000${field}`
    if (seen.has(overrideName) || seenSlots.has(slot)) return
    seen.add(overrideName)
    seenSlots.add(slot)
    entries.push({ _class: 'overrideProperty', overrideName, canOverride: true })
  }
  for (const property of Object.values(source.component.properties)) {
    for (const key of [property.targetKey, ...(property.alsoTargets ?? [])]) {
      const target = resolve(source, key)
      if (!target) continue
      const field = nativeField[property.kind]
      push(`${target.node.id}_${field}`, target.node.id, field)
    }
  }
  // Sketch exposes every style/color/visibility/hotspot slot alongside promoted
  // content properties as a Can Override checkbox (#5841/#6039). Promoted
  // properties keep their stable native names while the full child scan fills
  // in every remaining override slot.
  const visit = (id: string, path: string[], stack: Set<string>) => {
    const child = document.nodes[id]
    if (!child || child.instanceOrigin) return
    const key = child.componentKey || child.id
    const address = [...path, key].join('/')
    const native = (field: string) => push(`${address}_${field}`, child.id, field)
    if (child.kind === 'text') { native('stringValue'); native('textStyle') }
    if (child.instance) native('symbolID')
    else {
      if (child.fills.some(fill => fill.kind === 'image')) native('image')
      if (child.kind !== 'text') native('layerStyle')
    }
    if (child.fills.length) native('fillColor')
    if (child.fills.length || child.instance || child.kind === 'frame' || child.kind === 'group') native('tintColor')
    const hasNavigation = readSketchNodeBinding(document, child, 'sketchSourceHotspot') === 'true' ||
      !!document.prototype?.interactions?.[child.id]?.some(event =>
        event.actions.some(action => action.kind === 'navigate' || action.kind === 'overlay' || action.kind === 'back'))
    if (hasNavigation) native('flowDestination')
    native('isVisible')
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
  return entries
}

const MAX_OVERRIDE_ENTRIES = 10000

function sketchSourceOverrideInventoryResolved(
  document: DesignDocument,
  source: DesignNode,
  resolve: ReturnType<typeof addresses>,
) {
  if (!source.component) return
  const archived = readSketchNodeBinding(document, source, binding)
  const fresh = freshOverrideEntries(document, source, resolve)
  const entries: InventoryEntry[] = []
  if (archived !== undefined) {
    try {
      const decoded: unknown = JSON.parse(archived)
      if (!Array.isArray(decoded) || decoded.length > MAX_OVERRIDE_ENTRIES || decoded.some(item =>
        !item || typeof item !== 'object' || typeof item.overrideName !== 'string' || typeof item.canOverride !== 'boolean')) return
      // Sketch keeps Manage Overrides live: the archived canOverride choices
      // stay sticky, slots whose layer is gone drop out, and slots for
      // children added after the first toggle still appear (#5841). Fresh
      // slots only extend layers the archived list never covered, so authored
      // bindings are never silently widened with extra fields.
      const live: InventoryEntry[] = []
      const liveNames = new Set<string>()
      const archivedPaths = new Set<string>()
      const pathOf = (overrideName: string) => {
        const split = overrideName.lastIndexOf('_')
        return split > 0 ? overrideName.slice(0, split) : ''
      }
      for (const item of decoded) {
        const entry = item as InventoryEntry
        const path = pathOf(entry.overrideName)
        if (!resolve(source, path)) continue
        live.push(entry)
        liveNames.add(entry.overrideName)
        archivedPaths.add(path)
      }
      for (const entry of fresh) {
        if (liveNames.has(entry.overrideName) || archivedPaths.has(pathOf(entry.overrideName))) continue
        live.push(entry)
        liveNames.add(entry.overrideName)
        if (live.length > MAX_OVERRIDE_ENTRIES) break
      }
      entries.push(...live)
    } catch { return }
  } else {
    entries.push(...fresh)
  }
  // Imported `allowsOverrides:false` starts with every slot unchecked but
  // stays live: writing the inventory clears the source-level flag so the
  // user can enable any or all slots again (#6039).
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
  'fillColor', 'tintColor', 'fills', 'strokes', 'effects', 'flowDestination',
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
  const archived = readSketchNodeBinding(document, source, binding)
  const all = sourceDisablesAllOverrides(document, source) ||
      (!inventory && archived !== undefined)
    ? new Set<string>(ALL_NATIVE_OVERRIDE_FIELDS) : undefined
  return { inventory, bySourceNode, all }
}

export function writeSketchSourceOverrides(document: DesignDocument, source: DesignNode, entries: InventoryEntry[]) {
  // `sketchLayerFlags.allowsOverrides:false` is the native master-wide lock.
  // Keep it in sync with the explicit inventory so re-enabling overrides on an
  // imported source is not immediately forced back off (#6039).
  const rawFlags = readSketchNodeBinding(document, source, 'sketchLayerFlags')
  let flags: Record<string, unknown> = {}
  if (rawFlags !== undefined) {
    // Reject corrupt flags before mutating either binding.
    const parsed: unknown = JSON.parse(rawFlags)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid Sketch layer flags')
    flags = parsed as Record<string, unknown>
  }
  setSketchNodeBinding(document, source, binding, JSON.stringify(entries))
  const hasEnabled = entries.some(entry => entry.canOverride)
  if (hasEnabled) delete flags.allowsOverrides
  else flags.allowsOverrides = false
  if (Object.keys(flags).length) setSketchNodeBinding(document, source, 'sketchLayerFlags', JSON.stringify(flags))
  else deleteSketchNodeBinding(document, source, 'sketchLayerFlags')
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
