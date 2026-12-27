import { cloneValue } from './draft'
import { componentPropertyBindingPath, COMPONENT_PROPERTY_BINDING_PREFIX } from './component-property-variables'
import { allParents, lockedInHierarchy } from './geometry'
import type { DesignDocument, DesignNode, Effect, LayoutGrid, Paint, Stroke, TextRun } from './model'
import { createProtectedNodeScope, protectedNodeReason, protectedPageIds } from './protected-node'
import { variantMembers } from './sketch-variants'
import { VARIANT_BINDING_PREFIX } from './variant-binding-paths'

function hiddenOrProtectedPageIds(d: DesignDocument): Set<string> {
  const hidden = protectedPageIds(d)
  const directInternal = (d as { internalPages?: unknown }).internalPages
  if (Array.isArray(directInternal)) {
    for (const id of directInternal) {
      if (typeof id === 'string') hidden.add(id)
    }
  }
  for (const page of d.pages) {
    if ((page as { internalOnly?: unknown }).internalOnly === true) hidden.add(page.id)
  }
  return hidden
}

const BOX_KINDS = new Set<DesignNode['kind']>(['rectangle', 'frame', 'section'])
const GRADIENT_PAINT_KINDS = new Set<Paint['kind']>(['linear', 'radial', 'angular', 'diamond'])
const SHADOW_EFFECT_KINDS = new Set<Effect['kind']>(['shadow', 'inner-shadow'])
const COLORED_EFFECT_KINDS = new Set<Effect['kind']>(['shadow', 'inner-shadow', 'noise', 'glass'])
const SWAP_SIZE_BINDING_KEYS = [
  'width',
  'height',
  'sizing.minWidth',
  'sizing.maxWidth',
  'sizing.minHeight',
  'sizing.maxHeight',
] as const
const INDEX_RE = /^\d+$/

function plainBindings(value: unknown): Record<string, string> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, string>)
    : undefined
}

function sameBindingRecord(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  const entriesA = a ? Object.entries(a) : []
  const entriesB = b ? Object.entries(b) : []
  if (entriesA.length !== entriesB.length) return false
  for (const [k, v] of entriesA) {
    if (!b || !Object.hasOwn(b, k) || b[k] !== v) return false
  }
  return true
}

/** Remove instance-only bindings (`variant.*` / `componentOverrides.*`) when a
 * node ceases to be a live component instance (detach or missing master). */
export function stripInstanceOnlyBindings(node: DesignNode): void {
  if (!node.bindings) return
  let changed = false
  const next: Record<string, string> = {}
  for (const [path, value] of Object.entries(node.bindings)) {
    if (path.startsWith(VARIANT_BINDING_PREFIX) || path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)) {
      changed = true
      continue
    }
    next[path] = value
  }
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function owningComponentSet(d: DesignDocument, componentId: string, parents: ReadonlyMap<string, string>): DesignNode | undefined {
  let current = parents.get(componentId)
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    seen.add(current)
    const candidate = d.nodes[current]
    if (!candidate) break
    if (candidate.componentSet) return candidate
    current = parents.get(current)
  }
  return undefined
}

function componentTemplateKeyNode(d: DesignDocument, componentId: string, key: string): DesignNode | undefined {
  if (key === '$root') return d.nodes[componentId]
  const walk = (id: string, prefix: string, depth: number): DesignNode | undefined => {
    const node = d.nodes[id]
    if (!node || depth > 16) return undefined
    if (prefix === key) return node
    if (!node.instance) {
      for (const childId of node.children) {
        const child = d.nodes[childId]
        if (!child) continue
        const childKey = child.componentKey || childId
        if (childKey === key || childId === key) return child
        const nested = walk(childId, childKey, depth + 1)
        if (nested) return nested
      }
      return undefined
    }
    if (prefix && key.startsWith(`${prefix}/`)) {
      const rest = key.slice(prefix.length + 1)
      return componentTemplateKeyNode(d, node.instance.componentId, rest)
    }
    return undefined
  }
  const root = d.nodes[componentId]
  if (!root) return undefined
  for (const childId of root.children) {
    const child = d.nodes[childId]
    if (!child) continue
    const childKey = child.componentKey || childId
    if (childKey === key || childId === key) return child
    const nested = walk(childId, childKey, 1)
    if (nested) return nested
  }
  return undefined
}

/** Purge `propertyValues[propId]` and `componentOverrides.<propId>` bindings
 * across every instance (including nested/swapped instances) referencing any
 * component in `componentIds`. Preserves untouched node object identities. */
export function pruneRemovedComponentPropertyReferences(
  d: DesignDocument,
  componentIds: ReadonlySet<string>,
  propId: string,
): void {
  if (!componentIds.size) return
  const parents = allParents(d)
  const baseScope = createProtectedNodeScope(d, parents)
  const protectedScope = { ...baseScope, protectedPages: hiddenOrProtectedPageIds(d) }
  const bindingPath = componentPropertyBindingPath(propId)
  const descendantByOrigin = new Map<string, DesignNode>()
  for (const candidate of Object.values(d.nodes)) {
    if (candidate.instanceOrigin) {
      const originKey = `${candidate.instanceOrigin.owner}\0${candidate.instanceOrigin.key}`
      if (!descendantByOrigin.has(originKey)) descendantByOrigin.set(originKey, candidate)
    }
  }

  for (const node of Object.values(d.nodes)) {
    if (protectedNodeReason(d, node.id, protectedScope) !== null || lockedInHierarchy(d, node.id, parents)) {
      continue
    }
    let nextNode: DesignNode | undefined
    const ensureNode = (): DesignNode => {
      if (!nextNode) nextNode = { ...node }
      return nextNode
    }

    const isDirectTarget = !!node.instance && componentIds.has(node.instance.componentId)

    // 1. Direct `node.bindings['componentOverrides.<propId>']` on an instance of an affected component.
    if (isDirectTarget && node.bindings && Object.hasOwn(node.bindings, bindingPath)) {
      const target = ensureNode()
      const nextBindings = { ...node.bindings }
      delete nextBindings[bindingPath]
      if (Object.keys(nextBindings).length) target.bindings = nextBindings
      else delete target.bindings
    }

    if (node.instance) {
      let nextInstance: DesignNode['instance'] | undefined
      const ensureInstance = () => {
        if (!nextInstance) nextInstance = cloneValue(node.instance)
        return nextInstance
      }

      // 2. Direct `node.instance.propertyValues[propId]`.
      if (isDirectTarget && node.instance.propertyValues && Object.hasOwn(node.instance.propertyValues, propId)) {
        const inst = ensureInstance()
        if (inst) delete inst.propertyValues[propId]
      }

      // 3. `node.instance.overrides[key]` for `$root` and any nested/swapped instances targeting an affected component.
      if (node.instance.overrides) {
        const swapEntries = Object.entries(node.instance.overrides)
          .filter(([, raw]) => !!raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).swapComponent === 'string')
          .sort(([a], [b]) => b.length - a.length)
        for (const [key, rawFields] of Object.entries(node.instance.overrides)) {
          if (!rawFields || typeof rawFields !== 'object') continue
          const fields = rawFields as Record<string, unknown>
          let targetCompId: string | undefined
          let sourceNode: DesignNode | undefined
          if (key === '$root') {
            targetCompId = node.instance.componentId
            sourceNode = d.nodes[targetCompId]
          } else {
            const descendant = descendantByOrigin.get(`${node.id}\0${key}`)
            if (typeof fields.swapComponent === 'string') {
              targetCompId = fields.swapComponent
              sourceNode = d.nodes[targetCompId]
            } else if (descendant?.instance) {
              targetCompId = descendant.instance.componentId
              sourceNode = d.nodes[descendant.instanceOrigin?.source ?? ''] ?? d.nodes[targetCompId]
            } else {
              let baseCompId = node.instance.componentId
              let relKey = key
              for (const [swapKey, rawSwapFields] of swapEntries) {
                if (key.startsWith(`${swapKey}/`)) {
                  baseCompId = (rawSwapFields as Record<string, unknown>).swapComponent as string
                  relKey = key.slice(swapKey.length + 1)
                  break
                }
              }
              const tpl = componentTemplateKeyNode(d, baseCompId, relKey)
              if (tpl?.instance) {
                targetCompId = tpl.instance.componentId
                sourceNode = tpl
              }
            }
          }
          if (!targetCompId || !componentIds.has(targetCompId)) continue

          const existingBindings = plainBindings(fields.bindings)
          const hasBinding = !!existingBindings && Object.hasOwn(existingBindings, bindingPath)
          const existingPropValues = fields.propertyValues && typeof fields.propertyValues === 'object' && !Array.isArray(fields.propertyValues)
            ? (fields.propertyValues as Record<string, unknown>)
            : undefined
          const hasPropValue = !!existingPropValues && Object.hasOwn(existingPropValues, propId)
          if (!hasBinding && !hasPropValue) continue

          const inst = ensureInstance()
          if (!inst) continue
          const nextFields = inst.overrides[key] as Record<string, unknown> | undefined
          if (!nextFields) continue
          if (hasPropValue) {
            const pv = nextFields.propertyValues as Record<string, unknown>
            delete pv[propId]
            if (!Object.keys(pv).length) delete nextFields.propertyValues
          }
          if (hasBinding) {
            const nb = plainBindings(nextFields.bindings)
            if (nb) {
              delete nb[bindingPath]
              if (sameBindingRecord(nb, sourceNode?.bindings)) delete nextFields.bindings
              else nextFields.bindings = nb
            }
          }
          if (!Object.keys(nextFields).length) delete inst.overrides[key]
        }
      }

      if (nextInstance) {
        ensureNode().instance = nextInstance
      }
    }

    if (nextNode) d.nodes[node.id] = nextNode
  }
}

/** Remove one component or component-set property and clean all instance
 * `propertyValues` and `componentOverrides.<propId>` bindings referencing it. */
export function removeComponentProperty(d: DesignDocument, ownerId: string, propId: string): boolean {
  const owner = d.nodes[ownerId]
  if (!owner) return false
  const parents = allParents(d)
  const protectedScope = { ...createProtectedNodeScope(d, parents), protectedPages: hiddenOrProtectedPageIds(d) }
  if (protectedNodeReason(d, ownerId, protectedScope) !== null || lockedInHierarchy(d, ownerId, parents)) {
    return false
  }
  const affected = new Set<string>()
  let removed = false
  if (owner.componentSet && owner.componentSetProperties && Object.hasOwn(owner.componentSetProperties, propId)) {
    const nextSetProps = { ...owner.componentSetProperties }
    delete nextSetProps[propId]
    const nextOwner: DesignNode = { ...owner }
    if (Object.keys(nextSetProps).length) nextOwner.componentSetProperties = nextSetProps
    else delete nextOwner.componentSetProperties
    d.nodes[ownerId] = nextOwner
    removed = true
    for (const memberId of variantMembers(d, nextOwner)) {
      if (!d.nodes[memberId]?.component?.properties?.[propId]) affected.add(memberId)
    }
  } else if (owner.component && Object.hasOwn(owner.component.properties, propId)) {
    const nextComponent = cloneValue(owner.component)
    delete nextComponent.properties[propId]
    d.nodes[ownerId] = { ...owner, component: nextComponent }
    removed = true
    const set = owningComponentSet(d, ownerId, parents)
    if (!set?.componentSetProperties?.[propId]) affected.add(ownerId)
  }
  if (removed && affected.size) pruneRemovedComponentPropertyReferences(d, affected, propId)
  return removed
}

function bindingValidForTarget(
  path: string,
  targetNode: DesignNode,
  overrideFields: Record<string, unknown>,
): boolean {
  const parts = path.split('.')
  const head = parts[0]

  if (head === 'fills') {
    if (!INDEX_RE.test(parts[1] ?? '')) return false
    const fills = Array.isArray(overrideFields.fills) ? (overrideFields.fills as Paint[]) : targetNode.fills
    const paint = fills[Number(parts[1])]
    if (!paint) return false
    if (parts[2] === 'stops') {
      if (!GRADIENT_PAINT_KINDS.has(paint.kind)) return false
      if (!INDEX_RE.test(parts[3] ?? '')) return false
      const stopIdx = Number(parts[3])
      return Number.isSafeInteger(stopIdx) && stopIdx < (paint.stops?.length ?? 0)
    }
    return true
  }

  if (head === 'strokes') {
    if (!INDEX_RE.test(parts[1] ?? '')) return false
    const strokes = Array.isArray(overrideFields.strokes) ? (overrideFields.strokes as Stroke[]) : targetNode.strokes
    const paint = strokes[Number(parts[1])]?.paint
    if (!paint) return false
    if (parts[2] === 'paint' && parts[3] === 'stops') {
      if (!GRADIENT_PAINT_KINDS.has(paint.kind)) return false
      if (!INDEX_RE.test(parts[4] ?? '')) return false
      const stopIdx = Number(parts[4])
      return Number.isSafeInteger(stopIdx) && stopIdx < (paint.stops?.length ?? 0)
    }
    return true
  }

  if (head === 'effects') {
    if (!INDEX_RE.test(parts[1] ?? '')) return false
    const effects = Array.isArray(overrideFields.effects) ? (overrideFields.effects as Effect[]) : targetNode.effects
    const fx = effects[Number(parts[1])]
    if (!fx) return false
    if (parts[2] === 'glass') return fx.kind === 'glass' && !!fx.glass
    if (parts[2] === 'noise' || (parts[2] === 'amount' && fx.kind === 'noise')) return fx.kind === 'noise' && !!fx.noise
    if (parts[2] === 'texture') return fx.kind === 'texture' && !!fx.texture
    if (parts[2] === 'spread' || parts[2] === 'x' || parts[2] === 'y') return SHADOW_EFFECT_KINDS.has(fx.kind)
    if (parts[2] === 'color') return COLORED_EFFECT_KINDS.has(fx.kind)
    return true
  }

  if (head === 'layoutGrids') {
    if (!INDEX_RE.test(parts[1] ?? '')) return false
    const idx = Number(parts[1])
    if (!Number.isSafeInteger(idx) || idx >= 32) return false
    const grids = Array.isArray(overrideFields.layoutGrids)
      ? (overrideFields.layoutGrids as LayoutGrid[])
      : targetNode.layoutGrids
    if (grids && grids.length > 0) return idx < grids.length
    const legacyGrid = Object.hasOwn(overrideFields, 'layoutGrid') ? overrideFields.layoutGrid : targetNode.layoutGrid
    return idx === 0 && !!legacyGrid
  }

  if (head === 'textRuns') {
    if (targetNode.kind !== 'text' || !INDEX_RE.test(parts[1] ?? '')) return false
    const runs = Array.isArray(overrideFields.textRuns) ? (overrideFields.textRuns as TextRun[]) : targetNode.textRuns
    const idx = Number(parts[1])
    return Number.isSafeInteger(idx) && idx < (runs?.length ?? 0)
  }

  if (head === 'layout') {
    const layout = (Object.hasOwn(overrideFields, 'layout') ? overrideFields.layout : targetNode.layout) as DesignNode['layout'] | undefined
    return !!layout && layout.mode !== 'none'
  }

  if (head === 'text' || head === 'fontSize' || head === 'textStyle') {
    return targetNode.kind === 'text'
  }

  if (head === 'strokeWeights') {
    const network = Object.hasOwn(overrideFields, 'network') ? overrideFields.network : targetNode.network
    return BOX_KINDS.has(targetNode.kind) && !network
  }

  if (head === 'radii') {
    if (!INDEX_RE.test(parts[1] ?? '')) return false
    const idx = Number(parts[1])
    const network = Object.hasOwn(overrideFields, 'network') ? overrideFields.network : targetNode.network
    return BOX_KINDS.has(targetNode.kind) && !network && Number.isSafeInteger(idx) && idx < 4
  }

  if (head === 'cornerRadius') {
    const network = Object.hasOwn(overrideFields, 'network') ? overrideFields.network : targetNode.network
    if (network) return false
    if (BOX_KINDS.has(targetNode.kind) || targetNode.kind === 'polygon' || targetNode.kind === 'star') return true
    if (targetNode.kind === 'ellipse') {
      const arc = Object.hasOwn(overrideFields, 'arc') ? overrideFields.arc : targetNode.arc
      return !!arc
    }
    return false
  }

  if (head === 'smoothing') {
    const network = Object.hasOwn(overrideFields, 'network') ? overrideFields.network : targetNode.network
    return !network && (BOX_KINDS.has(targetNode.kind) || targetNode.kind === 'polygon' || targetNode.kind === 'star')
  }

  return true
}

/** Drop indexed or node-incompatible bindings from an instance override map
 * against the target component template node overlaid with kept overrides. */
export function pruneInvalidBindingsForTargetNode(
  bindings: Record<string, string>,
  targetNode: DesignNode,
  overrideFields: Record<string, unknown>,
): { next: Record<string, string>; pruned: boolean } {
  const next: Record<string, string> = {}
  let pruned = false
  for (const [path, varId] of Object.entries(bindings)) {
    if (bindingValidForTarget(path, targetNode, overrideFields)) next[path] = varId
    else pruned = true
  }
  return { next, pruned }
}

/** Prune out-of-range indexed and node-incompatible bindings across every
 * remapped override entry after swapping an instance to `target`. */
export function pruneRemappedOverrideBindings(
  d: DesignDocument,
  target: string,
  overrides: Record<string, Record<string, unknown>>,
  targetKeys: ReadonlyMap<string, string>,
  templateMapFn: (doc: DesignDocument, rootId: string) => ReadonlyMap<string, string>,
): void {
  const swapEntries = Object.entries(overrides)
    .filter(([, fields]) => typeof fields.swapComponent === 'string')
    .sort(([a], [b]) => b.length - a.length)
  const swapMaps = new Map<string, ReadonlyMap<string, string>>()
  const resolveTargetNode = (key: string): DesignNode | undefined => {
    if (key === '$root') return d.nodes[target]
    for (const [swapKey, swapFields] of swapEntries) {
      if (key.startsWith(`${swapKey}/`)) {
        const repId = swapFields.swapComponent as string
        let map = swapMaps.get(repId)
        if (!map) {
          map = templateMapFn(d, repId)
          swapMaps.set(repId, map)
        }
        const tplId = map.get(key.slice(swapKey.length + 1))
        if (tplId) return d.nodes[tplId]
      }
    }
    const directId = targetKeys.get(key)
    return directId ? d.nodes[directId] : undefined
  }
  for (const [key, fields] of Object.entries(overrides)) {
    const bindings = plainBindings(fields.bindings)
    if (!bindings) continue
    const targetNode = resolveTargetNode(key)
    if (!targetNode) continue
    const hadKeys = Object.keys(bindings).length > 0
    const { next, pruned } = pruneInvalidBindingsForTargetNode(bindings, targetNode, fields)
    if (!pruned) continue
    if (Object.keys(next).length) fields.bindings = next
    else if (hadKeys) delete fields.bindings
    if (!Object.keys(fields).length) delete overrides[key]
  }
}

/** Remove `width`/`height` and `sizing` min/max dimension bindings when
 * `swapInstance(..., keepSize = false)` resets an instance back to the
 * replacement component's default dimensions. */
export function stripSwapSizeBindings(rootFields: Record<string, unknown>, node?: DesignNode): void {
  const strip = (bindings: Record<string, string> | undefined): Record<string, string> | undefined => {
    if (!bindings || !SWAP_SIZE_BINDING_KEYS.some(key => Object.hasOwn(bindings, key))) return bindings
    const next = { ...bindings }
    for (const key of SWAP_SIZE_BINDING_KEYS) delete next[key]
    return Object.keys(next).length ? next : undefined
  }
  const rootBindings = plainBindings(rootFields.bindings)
  if (rootBindings) {
    const next = strip(rootBindings)
    if (next !== rootBindings) {
      if (next) rootFields.bindings = next
      else delete rootFields.bindings
    }
  }
  if (node?.bindings) {
    const next = strip(node.bindings)
    if (next !== node.bindings) {
      if (next) node.bindings = next
      else delete node.bindings
    }
  }
}

/** Detect any component or component-set properties removed between `before`
 * and `d` (via UI, `detachMissing`, ungrouping a component set, or direct edit)
 * and purge orphan instance `propertyValues` and `componentOverrides.<propId>`
 * references. */
export function pruneDisappearedComponentProperties(before: DesignDocument, d: DesignDocument): void {
  let parents: ReadonlyMap<string, string> | undefined
  for (const old of Object.values(before.nodes)) {
    const cur = d.nodes[old.id]
    if (cur && old.component && cur.component) {
      for (const propId of Object.keys(old.component.properties)) {
        if (Object.hasOwn(cur.component.properties, propId)) continue
        parents ??= allParents(d)
        const set = owningComponentSet(d, old.id, parents)
        if (set?.componentSetProperties && Object.hasOwn(set.componentSetProperties, propId)) continue
        pruneRemovedComponentPropertyReferences(d, new Set([old.id]), propId)
      }
    }
    if (old.componentSet && old.componentSetProperties) {
      const stillActiveSet = !!cur?.componentSet
      const candidateMembers = new Set<string>([
        ...variantMembers(before, old),
        ...(cur ? variantMembers(d, cur) : []),
      ])
      for (const propId of Object.keys(old.componentSetProperties)) {
        if (stillActiveSet && cur.componentSetProperties && Object.hasOwn(cur.componentSetProperties, propId)) {
          continue
        }
        parents ??= allParents(d)
        const members = new Set<string>()
        for (const memberId of candidateMembers) {
          if (d.nodes[memberId]?.component?.properties && Object.hasOwn(d.nodes[memberId].component.properties, propId)) {
            continue
          }
          const ownerSet = owningComponentSet(d, memberId, parents)
          if (ownerSet?.componentSetProperties && Object.hasOwn(ownerSet.componentSetProperties, propId)) {
            continue
          }
          members.add(memberId)
        }
        if (members.size) pruneRemovedComponentPropertyReferences(d, members, propId)
      }
    }
  }
}
