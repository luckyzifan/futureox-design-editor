import { nextSketchVariantValue, sketchVariantNames, variantMembers, variantOwner } from './sketch-variants'
import { parseSketchTextOverrideMarkup } from './sketch-text-override-markup'
import { retainSketchVariantCopy } from './sketch-variant-draft'
import { cloneValue } from './draft'
import { isSketchHotspot } from './sketch-hotspot'
import { prototypeInteractionsForDetach, type Interaction } from './prototype'
import { projectSketchSwatchModeRename } from './sketch-swatch'
import { readSketchNodeBinding, setSketchNodeBinding, copySketchNodeMetadata } from './sketch-node-bindings'
import { findComponentPage, newComponentPageName } from './component-pages'
import { interfacePreference } from './interface-preference'
import { TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import { tileSketchSection, SKETCH_SECTION_PADDING } from './sketch-sections'
import { isSlotHost } from './component-slots'
import { peekChangedNodes, equalValue } from './document-patch'
import { isEffectivelyLocked } from './layer-lock'
import { remapUnifiedComponentPropertyReferences } from './component-property-variables'
import { localizedRuntimeError } from './runtime-error-i18n'
import { VARIANT_BINDING_PREFIX, eraseVariantAxisBinding, pruneVariantAxisBindings } from './variant-binding-paths'
import {
  pruneDisappearedComponentProperties,
  pruneInvalidBindingsForTargetNode,
  pruneRemappedOverrideBindings,
  removeComponentProperty,
  stripInstanceOnlyBindings,
  stripSwapSizeBindings,
} from './component-binding-hygiene'
export { removeComponentProperty }
import {
  node,
  uid,
  container,
  type DesignDocument,
  type DesignNode,
  type ComponentInstance,
  type ComponentProperty,
  type Point,
} from './model'
import { importFonts, reconcilePushedTextPatch } from './text'
import { importDesignDependencies, remapDesignDependencies } from './design-system'
import {
  allParents,
  worldMatrix,
  multiply,
  inverse,
  translate,
  bounds,
  boxPoints,
  apply,
  type ParentMap,
} from './geometry'
import {
  componentPropertyBindingPath,
  componentPropertyBindingVariable,
  componentPropertyBoundValue,
  componentPropertyVariableError,
  parseComponentPropertyVariableAlias,
  type ComponentPropertyVariableAlias,
} from './component-property-variables'
/** Instance override fields shared with the kernel's `components::FIELDS`.
 * Most map to a DesignNode property; `prototypeInteractions` is stored by the
 * dedicated prototype subsystem (see `documentStoredOverrideFields`). */
export const overrideFields = [
  'bindings',
  'styleRefs',
  'variableModes',
  'prototypeInteractions',
  'booleanOperation',
  'maskType',
  'name',
  'text',
  'fontSize',
  'textStyle',
  'textRuns',
  'textPath',
  'visible',
  'locked',
  'opacity',
  'blend',
  'fills',
  'strokes',
  'strokeWeights',
  'effects',
  'radii',
  'cornerStyle',
  'cornerStyles',
  'autoCorners',
  'smoothing',
  'sketchFade',
  'arc',
  'cornerRadius',
  'constrainProportions',
  'targetAspectRatio',
  'exportSettings',
  'layoutGrid',
  'layoutGrids',
  'fixedToViewport',
  'stickyScroll',
  'width',
  'height',
  'transform',
  'layout',
  'sizing',
  'constraints',
  'network',
  'vectorGeometry',
  'vectorBrush',
  'points',
  'pathOffset',
  'innerRadius',
  'clip',
  'mask',
  'repeat',
  'spatial',
] as const
/** Valid instance override fields whose authoritative storage is a dedicated
 * document table rather than a DesignNode property. `prototypeInteractions`
 * is persisted on instance overrides for FIG-compatible instance shadows and
 * played by `prototype.ts`; it is never captured as a node-field diff and must
 * not be promoted onto a main-component node by `pushInstanceChanges`. */
export const documentStoredOverrideFields = ['prototypeInteractions'] as const
const documentStoredOverrideFieldSet = new Set<string>(documentStoredOverrideFields)
const same = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)
export type PropertyEditScope = { before: DesignDocument; after: DesignDocument; ids: string[]; parents: ParentMap; definitions: Set<string> }
/** Complete authored diff, before any draft cleanup. These edits cannot remove
 * dependencies or change slot/instance topology. Do not derive this from the
 * selection or a caller-provided list of supposedly changed nodes. */
export function propertyEditScope(before: DesignDocument, after: DesignDocument): PropertyEditScope | undefined {
  // captureOverrides still has to write each changed descendant into its
  // instance owner. A cached transition here would omit that owner from
  // the subsequent patch to the kernel's resident component document.
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'nodes' || key === 'name' || key === 'schemaVersion') continue
    if (before[key as keyof DesignDocument] !== after[key as keyof DesignDocument]) return
  }
  const ids = Object.keys(peekChangedNodes(before, after))
  const topology = ['id','kind','children','instance','instanceOrigin','component','componentSet','componentSetProperties','componentKey'] as const
  if (ids.some(id => !before.nodes[id] || !after.nodes[id] || topology.some(key => before.nodes[id][key] !== after.nodes[id][key]))) return
  const parents = allParents(before), definitions = new Set<string>()
  for (const id of ids) {
    let at: string | undefined = id
    while (at) { if (before.nodes[at]?.component) definitions.add(at); at = parents.get(at) }
  }
  return { before, after, ids, parents, definitions }
}
export function instanceOwner(d: DesignDocument, id: string): string | undefined {
  const n = d.nodes[id]
  return n?.instanceOrigin?.owner || (n?.instance ? id : undefined)
}
export function definitionOwner(d: DesignDocument, id: string, parents: ParentMap = allParents(d)): string | undefined {
  let at: string | undefined = id
  while (at && d.nodes[at]) {
    if (d.nodes[at].component) return at
    at = parents.get(at)
  }
  return undefined
}
export function templateMap(d: DesignDocument, root: string) {
  const result = new Map<string, string>()
  const visit = (id: string, key: string, depth = 0) => {
    const n = d.nodes[id]
    if (!n || depth > 16) return
    // Component keys are authored aliases: imports that bound a property to a
    // node id must keep resolving after `stampKeys` names the same layer.
    result.set(key, id)
    result.set(id, id)
    if (!n.instance) {
      for (const child of n.children) visit(child, d.nodes[child].componentKey || child, depth + 1)
    } else if (key !== '$root') {
      // Recurse into nested instances under `${key}/${innerKey}` so grandchild
      // overrides inside swapped/nested components resolve uniquely (#4968).
      if (n.children.length) {
        const walkNested = (cid: string, innerDepth: number) => {
          const c = d.nodes[cid]
          if (!c || innerDepth > 16) return
          const innerKey = c.instanceOrigin?.owner === id ? c.instanceOrigin.key : (c.componentKey || cid)
          result.set(`${key}/${innerKey}`, cid)
          for (const grand of c.children) walkNested(grand, innerDepth + 1)
        }
        for (const child of n.children) walkNested(child, depth + 1)
      } else if (d.nodes[n.instance.componentId]?.component && n.instance.componentId !== root) {
        const sub = templateMap(d, n.instance.componentId)
        for (const [subKey, subId] of sub) {
          if (subKey === '$root') continue
          const nestedPath = `${key}/${subKey}`
          if (!result.has(nestedPath)) result.set(nestedPath, subId)
        }
      }
    }
  }
  visit(root, '$root')
  return result
}
function editInstance(d: DesignDocument, owner: string, fn: (i: ComponentInstance) => void) {
  const n = d.nodes[owner]
  if (!n?.instance) throw new Error('实例引用无效')
  const instance = cloneValue(n.instance)
  fn(instance)
  d.nodes[owner] = { ...n, instance }
}
/** Resolve all effective properties for a main component or variant member,
 * merging component-set-level definitions (`componentSetProperties`) with the
 * variant's own property map (mirroring Rust `components::effective_properties`). */
export function effectiveComponentProperties(
  d: DesignDocument,
  componentId: string,
  parents?: ParentMap,
): Record<string, ComponentProperty> {
  const compNode = d.nodes[componentId]
  const comp = compNode?.component
  if (!comp) return {}
  const out: Record<string, ComponentProperty> = { ...comp.properties }
  const set = family(d, componentId, parents)
  const setProps = set?.componentSetProperties
  if (!setProps || !Object.keys(setProps).length) return out
  const targets = templateMap(d, componentId)
  for (const [propId, setProp] of Object.entries(setProps)) {
    const resolved: ComponentProperty = cloneValue(setProp)
    if (setProp.variantValues && Object.hasOwn(setProp.variantValues, componentId)) {
      resolved.defaultValue = setProp.variantValues[componentId]
    }
    const variantKeys = setProp.variantTargets?.[componentId]
    if (variantKeys && variantKeys.length) {
      resolved.targetKey = variantKeys[0]
      resolved.alsoTargets = variantKeys.length > 1 ? variantKeys.slice(1) : undefined
      delete resolved.unbound
    } else if (out[propId] && !out[propId].unbound && out[propId].targetKey) {
      resolved.targetKey = out[propId].targetKey
      resolved.alsoTargets = out[propId].alsoTargets
      delete resolved.unbound
    } else {
      const candidates = [setProp.targetKey, ...(setProp.alsoTargets ?? [])].filter(key => {
        if (!key || key === '$root') return false
        const targetId = targets.get(key)
        const target = targetId ? d.nodes[targetId] : undefined
        if (!target) return false
        if (setProp.kind === 'text') return target.kind === 'text'
        if (setProp.kind === 'instance-swap') return !!target.instance
        return true
      })
      if (candidates.length) {
        resolved.targetKey = candidates[0]
        resolved.alsoTargets = candidates.length > 1 ? candidates.slice(1) : undefined
        delete resolved.unbound
      } else {
        resolved.targetKey = ''
        delete resolved.alsoTargets
        resolved.unbound = true
      }
    }
    out[propId] = resolved
  }
  return out
}

/** Find the authored source node inside a main component for a materialized instance descendant. */
export function instanceDescendantSource(d: DesignDocument, childId: string): DesignNode | undefined {
  const child = d.nodes[childId]
  if (!child?.instanceOrigin) return undefined
  const direct = d.nodes[child.instanceOrigin.source]
  if (direct) return direct
  const owner = d.nodes[child.instanceOrigin.owner]
  const compId = owner?.instance?.componentId
  if (!compId || !d.nodes[compId]) return undefined
  const targetId = templateMap(d, compId).get(child.instanceOrigin.key)
  return targetId ? d.nodes[targetId] : undefined
}

/** Apply a Sketch instance text override following Sketch's Overrides semantics (#3160):
 * - Clearing the field (`value === ''` without `explicitBlank`) resets the override so the
 *   instance falls back to the main component's source text.
 * - Entering text equal to the main component's source text also deletes the redundant override.
 * - Explicit blank content (`explicitBlank: true`) preserves `{ text: '' }` intentionally. */
export function applySketchTextOverride(
  d: DesignDocument,
  childId: string,
  value: string,
  options?: { explicitBlank?: boolean },
) {
  const child = d.nodes[childId]
  if (!child || child.kind !== 'text') return
  const origin = child.instanceOrigin
  if (!origin) {
    child.text = value
    return
  }
  const ownerNode = d.nodes[origin.owner]
  if (!ownerNode?.instance) {
    child.text = value
    return
  }
  const source = instanceDescendantSource(d, childId)
  const sourceText = source?.text ?? ''
  const parsed = parseSketchTextOverrideMarkup(value)
  const formattedRuns = parsed.runs.length ? parsed.runs : undefined
  if (formattedRuns && d.schemaVersion < 27) d.schemaVersion = 27 as DesignDocument['schemaVersion']
  // The kernel rematerializes the child and reconciles inherited text runs
  // against the authored replacement; editing only its text leaves stale runs.
  const shouldClear = (!options?.explicitBlank && value === '') || value === sourceText
  const key = origin.key
  const props = effectiveComponentProperties(d, ownerNode.instance.componentId)
  const writeTextRuns = (i: ComponentInstance, fields: Record<string, unknown>) => {
    delete fields.text
    if (formattedRuns) fields.textRuns = formattedRuns.map(run => ({ ...run }))
    else delete fields.textRuns
    if (Object.keys(fields).length) i.overrides[key] = fields
    else delete i.overrides[key]
  }
  if (shouldClear) {
    editInstance(d, origin.owner, i => {
      if (i.overrides[key]) {
        delete i.overrides[key].text
        delete i.overrides[key].textRuns
        if (!Object.keys(i.overrides[key]).length) delete i.overrides[key]
      }
      for (const [propId, p] of Object.entries(props)) {
        if (p.kind === 'text' && (p.targetKey === key || p.alsoTargets?.includes(key))) {
          delete i.propertyValues[propId]
        }
      }
    })
    // If the owning symbol instance uses Sketch Smart Layout and now has no
    // explicit root size override, restore its authored master box so clearing
    // the last override lets Smart Layout shrink back to baseline (#4567).
    const master = d.nodes[ownerNode.instance.componentId]
    const updatedInst = d.nodes[origin.owner]?.instance
    if (master && updatedInst && !updatedInst.overrides.$root?.width && !updatedInst.overrides.$root?.height) {
      const smartRaw = readSketchNodeBinding(d, master, 'sketchSmartLayout')
      if (typeof smartRaw === 'string') {
        try {
          const parsed = JSON.parse(smartRaw) as { axis?: number; anchor?: number }
          const instNode = d.nodes[origin.owner]
          if (parsed.axis === 0) {
            const delta = instNode.width - master.width
            instNode.width = master.width
            if (parsed.anchor === 1) instNode.transform[4] += delta / 2
            else if (parsed.anchor === 2) instNode.transform[4] += delta
          } else if (parsed.axis === 1) {
            const delta = instNode.height - master.height
            instNode.height = master.height
            if (parsed.anchor === 1) instNode.transform[5] += delta / 2
            else if (parsed.anchor === 2) instNode.transform[5] += delta
          }
        } catch { /* ignore malformed metadata */ }
      }
    }
    return
  }
  editInstance(d, origin.owner, i => {
    let handledByProp = false
    for (const [propId, p] of Object.entries(props)) {
      if (p.kind === 'text' && (p.targetKey === key || p.alsoTargets?.includes(key))) {
        i.propertyValues[propId] = parsed.text
        writeTextRuns(i, { ...(i.overrides[key] ?? {}) })
        handledByProp = true
      }
    }
    if (!handledByProp) {
      const fields: Record<string, unknown> = { ...(i.overrides[key] ?? {}), text: parsed.text }
      if (formattedRuns) fields.textRuns = formattedRuns.map(run => ({ ...run }))
      else delete fields.textRuns
      i.overrides[key] = fields
    }
  })
}

export function setOverride(
  d: DesignDocument,
  owner: string,
  key: string,
  values: Record<string, unknown>,
) {
  editInstance(d, owner, (i) => {
    i.overrides[key] = { ...i.overrides[key], ...cloneValue(values) }
  })
}

/** Read the authored override record for one materialized instance descendant. */
export function instanceOverrideFields(d: DesignDocument, childId: string): Record<string, unknown> | undefined {
  const origin = d.nodes[childId]?.instanceOrigin
  if (!origin) return
  return d.nodes[origin.owner]?.instance?.overrides[origin.key]
}

/** Edit only the override record; the kernel rematerializes inherited fields
 * instead of freezing resolved values back into a new diff. */
export function editInstanceOverride(
  d: DesignDocument,
  childId: string,
  edit: (fields: Record<string, unknown>) => void,
) {
  const origin = d.nodes[childId]?.instanceOrigin
  if (!origin) return
  const owner = d.nodes[origin.owner]
  if (!owner?.instance) return
  editInstance(d, origin.owner, (instance) => {
    const next = { ...(instance.overrides[origin.key] ?? {}) }
    edit(next)
    if (Object.keys(next).length) {
      instance.overrides[origin.key] = next
      if (d.schemaVersion < 38 && ['sketchFade', 'strokeWeights', 'cornerStyle', 'cornerStyles', 'autoCorners']
        .some(key => Object.hasOwn(next, key))) d.schemaVersion = 38 as DesignDocument['schemaVersion']
    } else delete instance.overrides[origin.key]
  })
}

/** Binding a variable on an instance must remove the literal override for the
 * same path; otherwise the explicit value keeps winning over the new binding.
 * Compound overrides are stored under their top-level field (`fills`,
 * `layout`, ...) even when the bound path is `fills.0.color`, so clear the
 * owning compound entry as well. */
export function clearBindingOverride(d: DesignDocument, id: string, path: string) {
  const node = d.nodes[id]
  const owner = node?.instanceOrigin?.owner ?? (node?.instance && !node.instanceOrigin ? id : undefined)
  const key = node?.instanceOrigin?.key ?? '$root'
  const instance = owner ? d.nodes[owner]?.instance : undefined
  const fields = instance?.overrides?.[key]
  if (!owner || !instance || !fields) return
  const matching = new Set<string>()
  if (Object.hasOwn(fields, path)) matching.add(path)
  let ancestor = path
  while (ancestor.includes('.')) {
    ancestor = ancestor.slice(0, ancestor.lastIndexOf('.'))
    if (Object.hasOwn(fields, ancestor)) matching.add(ancestor)
  }
  if (!matching.size) return
  const next = { ...fields }
  for (const field of matching) delete next[field]
  editInstance(d, owner, (i) => {
    if (Object.keys(next).length) i.overrides[key] = next
    else delete i.overrides[key]
  })
}
export function stampKeys(d: DesignDocument, root: string) {
  const walk = (id: string, first = false) => {
    const n = d.nodes[id]
    n.componentKey = first ? '$root' : n.componentKey || id
    if (!n.instance) for (const child of n.children) walk(child)
  }
  walk(root, true)
}
/** Copied layers become independent siblings instead of new template entries.
 * Drop authored template keys so new node ids provide unique kernel keys;
 * component/componentSet definitions keep their internal key tree. */
export function stripCopiedComponentKeys(nodes: Record<string, DesignNode>, roots: readonly string[]) {
  const visit = (id: string) => {
    const n = nodes[id]
    if (!n || n.component || n.componentSet) return
    delete n.componentKey
    for (const child of n.children) visit(child)
  }
  for (const root of roots) visit(root)
}
/** JSON-object key order is not identity. Arrays (including mode columns)
 * retain order. Used only to prove an exact design-system reference migration. */
function equivalentJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => equivalentJson(v, (b as unknown[])[i]))
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every(key => Object.hasOwn(y, key) && equivalentJson(x[key], y[key]))
}
/** Prove complete bijective mode-key renames, including atomic API batches.
 * Every changed column must replace a removed name with a fresh name at the
 * same position, and the entire system must equal the corresponding exact
 * values/default/active remap. Reorders, merges and value edits are ambiguous
 * and retain normal override capture. Computed once per edit, not per node. */
function variableModeRenames(before: DesignDocument, after: DesignDocument) {
  const a = before.designSystem, b = after.designSystem
  if (!a || !b || a === b) return
  const maps = new Map<string, Map<string, string>>(), collections = { ...a.collections }
  for (const [id, old] of Object.entries(a.collections)) {
    const next = b.collections[id]
    if (!next || old.modes.length !== next.modes.length) return
    if (same(old.modes, next.modes)) continue
    const modes = new Map<string, string>()
    for (let i = 0; i < old.modes.length; i++) if (old.modes[i] !== next.modes[i]) {
      const from = old.modes[i], to = next.modes[i]
      if (next.modes.includes(from) || old.modes.includes(to)) return
      modes.set(from, to)
    }
    maps.set(id, modes)
    collections[id] = { ...old, modes: [...next.modes], defaultMode: modes.get(old.defaultMode) ?? old.defaultMode }
  }
  if (!maps.size) return
  const variables = Object.fromEntries(Object.entries(a.variables).map(([key, v]) => {
    const modes = maps.get(v.collection)
    return [key, modes ? { ...v, values: Object.fromEntries(Object.entries(v.values).map(([mode, value]) => [modes.get(mode) ?? mode, value])) } : v]
  }))
  const activeModes = Object.fromEntries(Object.entries(a.activeModes).map(([id, mode]) => [id, maps.get(id)?.get(mode) ?? mode]))
  const expected = cloneValue({ ...a, collections, variables, activeModes })
  if (!projectSketchSwatchModeRename(before, a, b, expected)) return
  if (!equivalentJson(expected, b)) return
  return maps
}
/** Field-level writes explicitly applied to instances created inside one
 * plugin draft turn. New instances are materialized by the kernel only at
 * commit or on a read, so comparing them against their master would mistake
 * authoring defaults/serialization normalization for overrides. Track the
 * writes instead and record only fields whose final value differs from the
 * template, matching separate-commit override capture. */
export type NewInstanceOverrideWrites = Map<string, Map<string, Set<string>>>
const instanceOverrideCollections = new Set([
  'bindings', 'styleRefs', 'variableModes', 'textRuns', 'fills', 'strokes', 'effects', 'exportSettings', 'layoutGrids',
])
function absentInstanceField(value: unknown) {
  return value === undefined || value === null ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0)
}
function sameInstanceField(field: string, a: unknown, b: unknown) {
  if (equalValue(a, b)) return true
  return instanceOverrideCollections.has(field) && absentInstanceField(a) && absentInstanceField(b)
}
function overrideFieldDefault(field: string) {
  if (field === 'pathOffset') return 0
  if (['bindings', 'styleRefs', 'variableModes'].includes(field)) return {}
  if (['textRuns', 'fills', 'strokes', 'effects', 'exportSettings', 'layoutGrids'].includes(field)) return []
  return null
}
export function captureNewInstanceOverrides(
  before: DesignDocument,
  d: DesignDocument,
  writes: NewInstanceOverrideWrites,
) {
  if (!writes.size) return
  const materialized = new Map<string, DesignNode>()
  for (const node of Object.values(d.nodes)) {
    const origin = node.instanceOrigin
    if (origin) materialized.set(`${origin.owner}\0${origin.key}`, node)
  }
  const parents = allParents(d)
  const templates = new Map<string, Map<string, string>>()
  for (const [ownerId, keys] of writes) {
    const owner = d.nodes[ownerId]
    if (!owner?.instance || owner.instanceOrigin || before.nodes[ownerId]) continue
    const componentId = owner.instance.componentId
    const template = d.nodes[componentId]
    if (!template?.component) continue
    let templateKeys = templates.get(componentId)
    if (!templateKeys) { templateKeys = templateMap(d, componentId); templates.set(componentId, templateKeys) }
    const props = effectiveComponentProperties(d, componentId, parents)
    for (const [key, fields] of keys) {
      const source = key === '$root' ? template : d.nodes[templateKeys.get(key) ?? '']
      const target = key === '$root' ? owner : materialized.get(`${ownerId}\0${key}`)
      if (!source || !target) continue
      const changed: Record<string, unknown> = {}
      const sourceFields = source as unknown as Record<string, unknown>
      const targetFields = target as unknown as Record<string, unknown>
      const clear: string[] = []
      for (const field of fields) {
        if (!(overrideFields as readonly string[]).includes(field) || field === 'prototypeInteractions') continue
        if (key === '$root' && ['transform', 'visible', 'locked', 'constraints', 'variableModes'].includes(field)) continue
        if (sameInstanceField(field, sourceFields[field], targetFields[field])) { clear.push(field); continue }
        changed[field] = cloneValue(targetFields[field] ?? overrideFieldDefault(field))
      }
      if ('text' in changed && key !== '$root' && changed.text === source.text) delete changed.text
      if (clear.length) {
        const existing = owner.instance.overrides[key]
        if (existing && clear.some(field => Object.hasOwn(existing, field))) {
          const nextFields = { ...existing }
          let removed = false
          for (const field of clear) if (field in nextFields) { delete nextFields[field]; removed = true }
          if (removed) editInstance(d, ownerId, instance => {
            if (Object.keys(nextFields).length) instance.overrides[key] = nextFields
            else delete instance.overrides[key]
          })
        }
      }
      for (const [propertyId, property] of Object.entries(props)) {
        const field = property.kind === 'text' ? 'text' : property.kind === 'boolean' ? 'visible' : 'swapComponent'
        if ((property.targetKey === key || property.alsoTargets?.includes(key)) && field in changed) {
          const value = changed[field] as string | boolean
          editInstance(d, ownerId, instance => { instance.propertyValues[propertyId] = value })
          delete changed[field]
        }
      }
      if (Object.keys(changed).length) setOverride(d, ownerId, key, changed)
    }
  }
}
export function captureOverrides(before: DesignDocument, d: DesignDocument, scope?: PropertyEditScope) {
  if (scope && scope.before !== before) throw Error('Stale component property scope')
  let hostByOrigin: Map<string, DesignNode> | undefined
  for (const n of scope ? [] : Object.values(d.nodes)) if (n.instance?.slotContents) {
    if (!hostByOrigin) {
      hostByOrigin = new Map()
      for (const candidate of Object.values(d.nodes)) {
        if (candidate.instanceOrigin) {
          const k = `${candidate.instanceOrigin.owner}\0${candidate.instanceOrigin.key}`
          if (!hostByOrigin.has(k)) hostByOrigin.set(k, candidate)
        }
      }
    }
    for (const [slot, roots] of Object.entries(n.instance.slotContents)) {
      let remaining = roots.filter(id => !!d.nodes[id])
      const targetKey = d.nodes[n.instance.componentId]?.component?.slots?.[slot]?.targetKey
      const host = targetKey === undefined ? undefined : hostByOrigin.get(`${n.id}\0${targetKey}`)
      const remainingSet = new Set(remaining)
      const ordered = host?.children.filter(id => remainingSet.has(id))
      if (ordered?.length === remaining.length) remaining = ordered
      if (!same(remaining, roots)) editInstance(d, n.id, i => { i.slotContents![slot] = remaining })
    }
  }
  const modeRenames = variableModeRenames(before, d)
  const changedModeCollections = new Set(Object.keys(before.designSystem?.collections || {}).filter(id =>
    !same(before.designSystem?.collections[id].modes, d.designSystem?.collections[id]?.modes)))
  // A library release replaces its definitions. Do not turn those replacements
  // into user overrides or reject their regenerated instance children.
  const replaced = new Set<string>()
  const include = (id: string) => {
    if (replaced.has(id)) return
    replaced.add(id)
    before.nodes[id]?.children.forEach(include)
  }
  for (const [id, library] of Object.entries(before.designSystem?.libraries || {})) {
    const next = d.designSystem?.libraries[id]
    if (next && (library.version !== next.version || library.digest !== next.digest))
      library.componentIds.forEach(include)
  }
  const beforeParents = scope?.parents ?? allParents(before),
    afterParents = scope?.parents ?? allParents(d)
  for (const old of scope ? scope.ids.map(id => before.nodes[id]) : Object.values(before.nodes)) {
    if (replaced.has(old.id)) continue
    const owner = instanceOwner(before, old.id)
    if (!owner || !d.nodes[owner]?.instance) continue
    const next = (scope?.after ?? d).nodes[old.id],
      key = old.instanceOrigin?.key || '$root'
    if (!next) {
      if (old.instanceOrigin) setOverride(d, owner, key, { visible: false })
      continue
    }
    if (old.instanceOrigin && beforeParents.get(old.id) !== afterParents.get(old.id))
      throw new Error('实例内部结构由主组件控制，请先分离实例')
    if (next.kind !== old.kind) throw new Error('请先分离实例，再改变图层类型')
    const remaining = old.children.filter((id) => next.children.includes(id))
    const assignedRoots = isSlotHost(d, old.id) ? new Set(Object.values(d.nodes[owner].instance?.slotContents || {}).flat()) : undefined
    const legalSlotEdit = assignedRoots && next.children.every(id => old.children.includes(id) || assignedRoots.has(id))
    if (!legalSlotEdit && !same(remaining, next.children) && !(old.instance && next.children.every(id => old.children.includes(id) || isSlotHost(d, id)))) throw new Error('实例内部结构由主组件控制，请先分离实例')
    const changed: Record<string, unknown> = {}
    for (const field of overrideFields) {
      // Prototype interactions have dedicated document storage, not a node field.
      if (field === 'prototypeInteractions') continue
      if (key === '$root' && ['transform', 'visible', 'locked', 'constraints', 'variableModes'].includes(field))
        continue
      // Removing explicit root size overrides is a semantic edit: the
      // instance should fall back to its component source (and Smart Layout
      // reflow) rather than immediately re-recording a size override.
      if (key === '$root' && old.instance?.componentId !== next.instance?.componentId) {
        if (field === 'bindings') continue
        if ((field === 'width' || field === 'height') && !Object.hasOwn(next.instance?.overrides?.$root || {}, field))
          continue
      }
      if (key === '$root' && (field === 'width' || field === 'height')) {
        const beforeRoot = old.instance?.overrides?.$root
        const afterRoot = next.instance?.overrides?.$root
        if (beforeRoot && (Object.hasOwn(beforeRoot, 'width') || Object.hasOwn(beforeRoot, 'height')) &&
            (!afterRoot || (!Object.hasOwn(afterRoot, 'width') && !Object.hasOwn(afterRoot, 'height'))))
          continue
      }
      if (field === 'variableModes' && old.instanceOrigin && !modeRenames &&
        !Object.hasOwn(before.nodes[owner]?.instance?.overrides[key] || {}, 'variableModes') &&
        !Object.hasOwn(d.nodes[owner]?.instance?.overrides[key] || {}, 'variableModes') &&
        Object.entries(old.variableModes || {}).some(([id, mode]) => changedModeCollections.has(id) && next.variableModes?.[id] !== mode))
        throw new Error('变量模式重命名与其他设计系统修改无法安全合并；请分开操作以保留实例继承')
      if (field === 'variableModes' && old.instanceOrigin && modeRenames && old.variableModes &&
        !Object.hasOwn(before.nodes[owner]?.instance?.overrides[key] || {}, 'variableModes') &&
        !Object.hasOwn(d.nodes[owner]?.instance?.overrides[key] || {}, 'variableModes') &&
        equivalentJson(Object.fromEntries(Object.entries(old.variableModes).map(([id, mode]) => [id, modeRenames.get(id)?.get(mode) ?? mode])), next.variableModes)) continue
      if (!same(old[field], next[field])) {
        if (field === 'sizing' && old.sizing && next.sizing) {
          // Store only the sizing fields this edit actually changed. A whole
          // snapshot would freeze the instance's other axis and prevent later
          // master height/minHeight updates from being inherited (#2699).
          const partial: Record<string, unknown> = {}
          for (const key of new Set([...Object.keys(old.sizing), ...Object.keys(next.sizing)]))
            if (!same((old.sizing as Record<string, unknown>)[key], (next.sizing as Record<string, unknown>)[key]))
              partial[key] = (next.sizing as Record<string, unknown>)[key]
          if (Object.keys(partial).length) changed.sizing = partial
        } else
          changed[field] = cloneValue(
            next[field] ?? (['bindings', 'styleRefs', 'variableModes'].includes(field) ? {} : null),
          )
      }
    }
    if (Object.keys(changed).length) {
      const compId = d.nodes[owner].instance!.componentId
      const props = effectiveComponentProperties(d, compId, afterParents)
      if ('bindings' in changed) {
        const source = key === '$root' ? d.nodes[compId] : instanceDescendantSource(d, old.id)
        if (source && sameInstanceField('bindings', source.bindings, next.bindings)) {
          delete changed.bindings
          editInstance(d, owner, i => {
            if (!i.overrides[key] || !Object.hasOwn(i.overrides[key], 'bindings')) return
            delete i.overrides[key].bindings
            if (!Object.keys(i.overrides[key]).length) delete i.overrides[key]
          })
        }
      }
      // If an edited text override matches the main component's source text,
      // prune the redundant diff instead of recording a stale override (#3160).
      if ('text' in changed && old.instanceOrigin) {
        const sourceText = instanceDescendantSource(d, old.id)?.text
        if (sourceText !== undefined && changed.text === sourceText) {
          editInstance(d, owner, i => {
            if (i.overrides[key]) {
              delete i.overrides[key].text
              if (!Object.keys(i.overrides[key]).length) delete i.overrides[key]
            }
            for (const [propId, p] of Object.entries(props)) {
              if (p.kind === 'text' && (p.targetKey === key || p.alsoTargets?.includes(key)) &&
                  p.defaultValue === sourceText) {
                delete i.propertyValues[propId]
              }
            }
          })
          delete changed.text
        }
      }
      for (const [id, p] of Object.entries(props)) {
        const field =
          p.kind === 'text' ? 'text' : p.kind === 'boolean' ? 'visible' : 'swapComponent'
        if ((p.targetKey === key || p.alsoTargets?.includes(key)) && field in changed) {
          const value = changed[field] as string | boolean
          editInstance(d, owner, (i) => {
            i.propertyValues[id] = value
            if (i.overrides[key]) delete i.overrides[key][field]
          })
          delete changed[field]
        }
      }
      if (Object.keys(changed).length) setOverride(d, owner, key, changed)
    }
  }
  // Editing a bound layer in a main component changes that property's default.
  for (const root of scope ? [...scope.definitions].map(id => d.nodes[id]) : Object.values(d.nodes).filter((n) => n.component)) {
    if (replaced.has(root.id)) continue
    const oldRoot = before.nodes[root.id]
    if (!oldRoot?.component) continue
    const targets = templateMap(d, root.id),
      oldTargets = templateMap(before, root.id)
    for (const [id, p] of Object.entries(root.component!.properties)) {
      const oldProp = oldRoot.component.properties[id]
      const a = before.nodes[oldTargets.get(p.targetKey) || ''],
        b = d.nodes[targets.get(p.targetKey) || '']
      if (!a || !b) continue
      const old =
          p.kind === 'text' ? a.text : p.kind === 'boolean' ? a.visible : a.instance?.componentId,
        value =
          p.kind === 'text' ? b.text : p.kind === 'boolean' ? b.visible : b.instance?.componentId
      if (value === undefined || same(old, value) || same(p.defaultValue, value)) continue
      // Existing properties sync when their default was not explicitly updated by
      // this edit. Properties defined in the same transaction start from the
      // pre-edit target value, so a following in-batch edit must also move the
      // default or kernel resolution would overwrite the new target value.
      const canSync = oldProp
        ? same(oldProp.defaultValue, p.defaultValue)
        : same(p.defaultValue, old)
      if (!canSync) continue
      const component = cloneValue(d.nodes[root.id].component!)
      component.properties[id].defaultValue = value
      d.nodes[root.id] = { ...d.nodes[root.id], component }
    }
    const owningSet = family(d, root.id, afterParents)
    if (owningSet?.componentSetProperties && before.nodes[owningSet.id]?.componentSetProperties) {
      const oldSetProps = before.nodes[owningSet.id].componentSetProperties!
      for (const [id, p] of Object.entries(owningSet.componentSetProperties)) {
        const oldProp = oldSetProps[id]
        const targetKey = p.variantTargets?.[root.id]?.[0] ?? p.targetKey
        const a = before.nodes[oldTargets.get(targetKey) || ''],
          b = d.nodes[targets.get(targetKey) || '']
        if (!a || !b) continue
        const old =
            p.kind === 'text' ? a.text : p.kind === 'boolean' ? a.visible : a.instance?.componentId,
          value =
            p.kind === 'text' ? b.text : p.kind === 'boolean' ? b.visible : b.instance?.componentId
        if (value === undefined || same(old, value)) continue
        const oldDefault = oldProp
          ? (oldProp.variantValues?.[root.id] ?? oldProp.defaultValue)
          : old
        const currentDefault = p.variantValues?.[root.id] ?? p.defaultValue
        if (same(currentDefault, value) || !same(oldDefault, currentDefault)) continue
        const nextSetProps = cloneValue(d.nodes[owningSet.id].componentSetProperties!)
        if (nextSetProps[id].variantValues && Object.hasOwn(nextSetProps[id].variantValues!, root.id))
          nextSetProps[id].variantValues![root.id] = value
        else nextSetProps[id].defaultValue = value
        d.nodes[owningSet.id] = { ...d.nodes[owningSet.id], componentSetProperties: nextSetProps }
      }
    }
  }
}
function hasOpenSiblingMaskChain(d: DesignDocument, siblings: readonly string[], end = siblings.length) {
  let open = false
  for (let i = 0; i < end && i < siblings.length; i++) {
    const sibling = d.nodes[siblings[i]]
    if (!sibling) continue
    if (open && (sibling.mask || sibling.maskChain === 'break')) open = false
    if (!open && sibling.mask && (sibling.maskType === 'shape' || sibling.maskChain != null)) open = true
  }
  return open
}
function ensureSchema4(d: DesignDocument) {
  if (d.schemaVersion < 4) d.schemaVersion = 4
}
export function createMain(d: DesignDocument, ids: string[], page: string, figma = false): string {
  if (!ids.length) throw new Error('请先选择图层')
  if (figma && ids.some((id) => d.nodes[id]?.kind === 'section'))
    throw new Error('分区不支持创建为组件')
  const parents = allParents(d)
  const hasSubtreeMatch = (rootId: string, predicate: (node: DesignNode) => boolean): boolean => {
    const current = d.nodes[rootId]
    if (!current) return false
    if (predicate(current)) return true
    return current.children.some(childId => hasSubtreeMatch(childId, predicate))
  }
  if (ids.some((id) => d.nodes[id]?.kind === 'slice' || isSketchHotspot(d, d.nodes[id])))
    throw new Error('切片和热区不能创建为组件')
  if (ids.some((id) => hasSubtreeMatch(id, current => current.kind === 'section')))
    throw new Error('分区不能转换为组件')
  if (ids.some((id) =>
    !!d.nodes[id]?.instanceOrigin ||
    definitionOwner(d, id, parents) ||
    hasSubtreeMatch(id, current => !!current.component || !!current.componentSet),
  ))
    throw new Error('请先分离实例；主组件内部请插入实例')
  let root = ids[0]
  if (ids.length !== 1 || !container(d.nodes[root]) || !!d.nodes[root].instance) {
    const chains = ids.map((id) => {
      const chain: string[] = []
      for (let at = parents.get(id); at; at = parents.get(at)) {
        chain.push(at)
        if (!d.nodes[at]) break
      }
      chain.reverse()
      if (chain[0] !== page) throw new Error('请选择同一页面内的图层')
      return chain
    })
    let parent = page
    for (let i = 0; i < chains[0].length; i++) {
      const candidate = chains[0][i]
      if (chains.every((chain) => chain[i] === candidate)) parent = candidate
      else break
    }
    for (const id of ids) {
      for (let at = parents.get(id); at && at !== parent && d.nodes[at]; at = parents.get(at)) {
        const ancestor = d.nodes[at]
        if (ancestor.booleanOperation || ancestor.componentSet)
          throw new Error('布尔或组件集内部图层不能跨容器创建组件')
      }
    }
    const worldById = new Map(ids.map((id) => [id, worldMatrix(d, id, parents)]))
    const pm = worldMatrix(d, parent, parents),
      points = ids.flatMap((id) =>
        boxPoints({ x: 0, y: 0, width: d.nodes[id].width, height: d.nodes[id].height }).map((p) =>
          apply(worldById.get(id)!, p),
        ),
      ),
      b = bounds(points),
      n = node('frame', 0, 0, Math.max(1, b.width), Math.max(1, b.height))
    n.name = ids.length === 1 ? d.nodes[root].name : '组件'
    n.fills = []
    n.clip = false
    if (figma) n.blend = 'pass-through'
    n.transform = multiply(inverse(pm), translate(b.x, b.y))
    const wm = multiply(pm, n.transform)
    const list = d.nodes[parent]?.children || d.pages.find((p) => p.id === parent)!.children
    const directChild = (id: string) => {
      let at = id
      while (parents.get(at) && parents.get(at) !== parent) at = parents.get(at)!
      return at
    }
    const at = Math.min(...ids.map((id) => list.indexOf(directChild(id))))
    const firstWrapped = d.nodes[list[at]]
    const brokeSiblingChain = !!firstWrapped && ids.includes(firstWrapped.id) && !firstWrapped.mask && firstWrapped.maskChain === 'break'
    if (brokeSiblingChain) delete firstWrapped.maskChain
    if ((!d.nodes[parent] && hasOpenSiblingMaskChain(d, list, at)) || brokeSiblingChain) {
      n.maskChain = 'break'
      ensureSchema4(d)
    }
    d.nodes[n.id] = n
    list.splice(at, 0, n.id)
    for (const id of ids) {
      d.nodes[id].transform = multiply(inverse(wm), worldById.get(id)!)
      if (d.nodes[id].constraints)
        d.nodes[id].constraints = { ...d.nodes[id].constraints!, referenceWidth: null, referenceHeight: null }
      const srcParent = parents.get(id) || page
      const srcList = d.nodes[srcParent]?.children || d.pages.find((p) => p.id === srcParent)!.children
      const srcIndex = srcList.indexOf(id)
      if (srcIndex >= 0) srcList.splice(srcIndex, 1)
    }
    n.children = [...ids]
    root = n.id
  } else if (!parents.get(root)) {
    const list = d.pages.find((p) => p.id === page)!.children
    const at = list.indexOf(root)
    if (at > 0 && !d.nodes[root].mask && hasOpenSiblingMaskChain(d, list, at)) {
      d.nodes[root].maskChain = 'break'
      ensureSchema4(d)
    }
  }
  const n = d.nodes[root]
  n.kind = 'frame'
  n.component = { variants: {}, properties: {} }
  delete n.componentSet
  stampKeys(d, root)
  return root
}
export function insertInstance(
  d: DesignDocument,
  componentId: string,
  page: string,
  position: Point,
  parent?: string,
): string {
  const source = d.nodes[componentId]
  if (!source?.component) throw new Error('组件不存在')
  const n = cloneValue(source)
  n.id = uid()
  n.children = []
  delete n.component
  delete n.componentSet
  delete n.componentKey
  delete n.instanceOrigin
  delete n.sketchData
  delete n.constraints
  n.mask = false
  delete n.maskType
  delete n.maskChain
  // Main component modes are defaults, never authored instance-placement choices.
  delete n.variableModes
  n.visible = true
  n.locked = false
  n.transform = [1, 0, 0, 1, position.x, position.y]
  if (parent) n.transform = multiply(inverse(worldMatrix(d, parent)), n.transform)
  const siblings = parent ? d.nodes[parent].children : d.pages.find((p) => p.id === page)!.children
  if (!parent && !source.mask && hasOpenSiblingMaskChain(d, siblings)) {
    n.maskChain = 'break'
    ensureSchema4(d)
  }
  n.instance = { componentId, overrides: {}, propertyValues: {} }
  if (n.bindings) {
    const next = Object.fromEntries(Object.entries(n.bindings).filter(([path]) => !path.startsWith(VARIANT_BINDING_PREFIX)))
    if (Object.keys(next).length) n.bindings = next
    else delete n.bindings
  }
  d.nodes[n.id] = n
  siblings.push(n.id)
  return n.id
}
export function detach(d: DesignDocument, id: string, previous = d) {
  const root = d.nodes[id]
  if (!root?.instance) return
  if (root.instanceOrigin) throw new Error('请先分离最外层实例')
  const component = d.nodes[root.instance.componentId] || previous.nodes[root.instance.componentId]
  const detachedBindingKeys = ['sketchInferredGroupLayout', 'sketchSmartLayout', 'sketchSourceHotspot', 'sketchFlowOverlay'] as const
  const retainBindings = (node: DesignNode, template: DesignNode | undefined) => {
    if (!template) return
    for (const key of detachedBindingKeys) {
      const value = readSketchNodeBinding(previous, node, key) ?? readSketchNodeBinding(previous, template, key)
      if (value !== undefined) setSketchNodeBinding(d, node, key, value)
    }
  }
  retainBindings(root, component)
  const modes = cloneValue(
    root.instance.overrides.$root?.variableModes ?? {
      ...component?.variableModes,
      ...root.variableModes,
    },
  ) as Record<string, string>
  if (Object.keys(modes).length) root.variableModes = modes
  else delete root.variableModes
  const parents = allParents(d)
  const def = definitionOwner(d, parents.get(id) || '', parents)
  const prefix = def ? (root.componentKey || id) + '/' : ''
  const overrides = root.instance.overrides || {}
  // Snapshot before instanceOrigin and override ownership are removed.
  const authored = (n: DesignNode) => (previous.nodes[n.id] ? previous : d)
  const detachedReactions = new Map<string, Interaction[]>([[id, prototypeInteractionsForDetach(authored(root), id)]])
  const descendants = Object.values(d.nodes).filter(n => n.instanceOrigin?.owner === id)
  const survivingNested = new Set(descendants.filter(n => n.instance && d.nodes[n.instance.componentId]?.component).map(n => n.id))
  for (const n of descendants) {
    if (survivingNested.has(n.id)) continue
    let nested = false
    for (let at = parents.get(n.id); at && at !== id; at = parents.get(at)) if (survivingNested.has(at)) { nested = true; break }
    if (!nested) detachedReactions.set(n.id, prototypeInteractionsForDetach(authored(n), n.id))
  }
  for (const n of descendants) {
    const originKey = n.instanceOrigin!.key
    const originSource = n.instanceOrigin!.source
    // A nested instance remains a live owner after detaching the outer
    // instance. Move every override stored for its subtree into its own table
    // using template-relative paths so reset and re-expansion keep provenance.
    if (n.instance && d.nodes[n.instance.componentId]?.component) {
      const next = cloneValue(n.instance)
      next.overrides ??= {}
      next.propertyValues ??= {}
      const rootFields = overrides[originKey]
      if (rootFields) {
        const { swapComponent: _swap, propertyValues: values, ...fields } = cloneValue(rootFields)
        if (values && typeof values === 'object')
          Object.assign(next.propertyValues, cloneValue(values) as Record<string, string | boolean>)
        if (Object.keys(fields).length)
          next.overrides.$root = { ...next.overrides.$root, ...fields }
      }
      for (const [path, fields] of Object.entries(overrides)) {
        if (path === originKey || !path.startsWith(originKey + '/')) continue
        const relative = path.slice(originKey.length + 1)
        next.overrides[relative] = { ...next.overrides[relative], ...cloneValue(fields) }
      }
      n.instance = next
    }
    n.componentKey = prefix + originKey
    delete n.instanceOrigin
    // A nested component instance stays a live, independently editable instance.
    // Deleting `instance` here destroyed every nested button/icon; only children
    // materialized from the outer definition become plain layers.
    if (!n.instance) {
      retainBindings(n, previous.nodes[originSource])
      continue
    }
    if (!d.nodes[n.instance.componentId]?.component) {
      // The nested definition was generated inside the outer instance and has no
      // surviving master; keep the layers rather than a dangling instance.
      delete n.instance
      retainBindings(n, previous.nodes[originSource])
      stripInstanceOnlyBindings(n)
    }
  }
  delete root.instance
  for (const [nodeId, events] of detachedReactions) {
    if (events.length) (d.prototype ??= { interactions: {} }).interactions[nodeId] = events
    else if (d.prototype) delete d.prototype.interactions[nodeId]
  }
  stripInstanceOnlyBindings(root)
}
export function detachMissing(before: DesignDocument, d: DesignDocument) {
  let detached = false
  const dependencyCache = new Map<string, boolean>()
  const lostDependency = (id: string): boolean => {
    if (dependencyCache.has(id)) return dependencyCache.get(id)!
    if (!d.nodes[id]?.component) {
      dependencyCache.set(id, true)
      return true
    }
    dependencyCache.set(id, false)
    const definition = before.nodes[id]
    if (!definition?.component) return false
    for (const target of templateMap(before, id).values())
      for (const reference of instanceReferences(before, before.nodes[target]))
        if (lostDependency(reference)) {
          dependencyCache.set(id, true)
          return true
        }
    for (const p of Object.values(definition.component.properties))
      if (p.kind === 'instance-swap' && lostDependency(String(p.defaultValue))) {
        dependencyCache.set(id, true)
        return true
      }
    return false
  }
  // A removed nested definition may invalidate a swap/property binding. Preserve
  // customized appearances by detaching their owning instance in this operation.
  for (const n of Object.values(d.nodes))
    if (
      n.instance &&
      !n.instanceOrigin &&
      (Object.keys(n.instance.propertyValues).length ||
        Object.values(n.instance.overrides).some((fields) => Object.keys(fields).length)) &&
      lostDependency(n.instance.componentId)
    ) {
      detached = true
      detach(d, n.id, before)
    }
  for (const n of Object.values(d.nodes))
    if (
      n.instance &&
      !n.instanceOrigin &&
      instanceReferences(before, n).some((id) => !d.nodes[id]?.component)
    ) {
      detached = true
      detach(d, n.id, before)
    }
  for (const n of Object.values(d.nodes))
    if (n.instance && !d.nodes[n.instance.componentId]?.component) {
      detached = true
      if (n.instanceOrigin) {
        delete n.instance
        stripInstanceOnlyBindings(n)
      } else detach(d, n.id, before)
    }
  for (const n of Object.values(d.nodes))
    if (n.component) {
      const keys = templateMap(d, n.id)
      let component: typeof n.component | undefined
      for (const [id, p] of Object.entries(n.component.properties)) {
        // A kept-but-unbound FIG property has no layer target by design; an
        // unrelated edit must not silently delete it.
        if (p.unbound) continue
        const target = d.nodes[keys.get(p.targetKey) || '']
        if (
          !target ||
          (p.kind === 'text' && target.kind !== 'text') ||
          (p.kind === 'instance-swap' && (!target.instance || !d.nodes[String(p.defaultValue)]?.component))
        )
          delete (component ??= cloneValue(n.component)).properties[id]
      }
      // Preserve immutable identity when there is no dependency to prune.
      // Unrelated translations must not look like component-definition edits
      // to the layout admission guard merely because cleanup was inspected.
      if (component) d.nodes[n.id] = { ...n, component }
    }
  for (const n of Object.values(d.nodes)) {
    if (n.componentSet && n.componentSetProperties && Object.keys(n.componentSetProperties).length) {
      const members = new Set(variantMembers(d, n))
      let setProps: Record<string, ComponentProperty> | undefined
      for (const [propId, p] of Object.entries(n.componentSetProperties)) {
        if (p.kind === 'instance-swap' && !d.nodes[String(p.defaultValue)]?.component) {
          delete (setProps ??= cloneValue(n.componentSetProperties))[propId]
          continue
        }
        if (p.variantTargets) {
          for (const [vid, keys] of Object.entries(p.variantTargets)) {
            if (!members.has(vid)) {
              const target = (setProps ??= cloneValue(n.componentSetProperties))[propId]
              if (target.variantTargets) delete target.variantTargets[vid]
              continue
            }
            const tmap = templateMap(d, vid)
            const valid = keys.filter(k => {
              const node = d.nodes[tmap.get(k) || '']
              if (!node) return false
              if (p.kind === 'text') return node.kind === 'text'
              if (p.kind === 'instance-swap') return !!node.instance
              return true
            })
            if (valid.length !== keys.length) {
              const target = (setProps ??= cloneValue(n.componentSetProperties))[propId]
              if (target.variantTargets) {
                if (valid.length) target.variantTargets[vid] = valid
                else delete target.variantTargets[vid]
              }
            }
          }
        }
      }
      if (setProps) {
        d.nodes[n.id] = { ...n, componentSetProperties: setProps }
      }
    }
  }
  pruneDisappearedComponentProperties(before, d)
  return detached
}
function semanticPaths(d: DesignDocument, root: string, unique = false) {
  const result = new Map<string, string>()
  const walk = (id: string, path: string) => {
    const n = d.nodes[id]
    result.set(path, id)
    const occurrences = new Map<string, number>()
    const children=n.children.map(id=>{
      const c=d.nodes[id]
      return {id, label:unique ? JSON.stringify([c.kind,c.name,!!c.instance]) : `${c.kind}:${c.name}`}
    })
    if (unique) for (const {label} of children)
      occurrences.set(label,(occurrences.get(label) || 0)+1)
    for (const {id:child,label} of children) {
      const index = occurrences.get(label) || 0
      if (unique && (index!==1 || !d.nodes[child].name.trim())) continue
      occurrences.set(label, index + 1)
      walk(child, `${path}/${label}#${index}`)
    }
  }
  walk(root, '')
  return result
}
function layerKey(d: DesignDocument, root: string, id: string) {
  if (id === root) return '$root'
  const n = d.nodes[id]
  if (n.instanceOrigin) {
    const owner = d.nodes[n.instanceOrigin.owner]
    return `${owner.componentKey || owner.id}/${n.instanceOrigin.key}`
  }
  return n.componentKey || id
}
/** Figma keeps an overridden layer property across a variant switch only when
 * both variants gave that property the same default. Placement, layout,
 * binding and nested-property records are instance-owned and always move.
 * Text content and formatting keep the documented looser same-name rule. */
const variantPreservedFields = new Set([
  'width', 'height', 'transform', 'layout', 'sizing', 'constraints',
  'bindings', 'styleRefs', 'variableModes', 'prototypeInteractions',
  'propertyValues', 'slotContents',
])
const variantTextOverrideFields = new Set(['text', 'textRuns', 'fontSize', 'textStyle', 'textPath'])
function normalizedDefaultColor(value: unknown) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : value
}
function variantDefaultPaint(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const { id: _id, ...paint } = value as Record<string, unknown>
  const normalized: Record<string, unknown> = {
    ...paint,
    color: normalizedDefaultColor(paint.color),
  }
  if (Array.isArray(paint.stops)) normalized.stops = paint.stops.map(stop => {
    if (!stop || typeof stop !== 'object' || Array.isArray(stop)) return stop
    const record = stop as Record<string, unknown>
    return { ...record, color: normalizedDefaultColor(record.color) }
  })
  if (paint.mesh && typeof paint.mesh === 'object' && !Array.isArray(paint.mesh)) {
    const mesh = paint.mesh as Record<string, unknown>
    normalized.mesh = Array.isArray(mesh.points) ? {
      ...mesh,
      points: mesh.points.map(point => point && typeof point === 'object' && !Array.isArray(point) ? {
        ...(point as Record<string, unknown>),
        color: normalizedDefaultColor((point as Record<string, unknown>).color),
      } : point),
    } : mesh
  }
  return normalized
}
function variantDefaultEffect(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const { id: _id, ...effect } = value as Record<string, unknown>
  const normalized: Record<string, unknown> = {
    ...effect,
    color: normalizedDefaultColor(effect.color),
  }
  for (const key of ['glass', 'noise'] as const) {
    const nested = effect[key]
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue
    const record = nested as Record<string, unknown>
    const colorKey = key === 'glass' ? 'tintColor' : 'secondaryColor'
    if (colorKey in record)
      normalized[key] = { ...record, [colorKey]: normalizedDefaultColor(record[colorKey]) }
  }
  return normalized
}
function variantDefaultList(field: string, value: unknown): unknown {
  if (value == null) return []
  if (!Array.isArray(value)) return value
  if (field === 'fills') return value.map(variantDefaultPaint)
  if (field === 'strokes') return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const { id: _id, ...stroke } = item as Record<string, unknown>
    return { ...stroke, paint: variantDefaultPaint(stroke.paint) }
  })
  if (field === 'effects') return value.map(variantDefaultEffect)
  if (field === 'exportSettings') return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const { id: _id, ...setting } = item as Record<string, unknown>
    return setting
  })
  return value
}
function variantDefaultsEqual(field: string, oldNode: DesignNode, newNode: DesignNode) {
  const source = oldNode as unknown as Record<string, unknown>
  const target = newNode as unknown as Record<string, unknown>
  if (field === 'fills' || field === 'strokes' || field === 'effects' || field === 'exportSettings')
    return equalValue(variantDefaultList(field, source[field]), variantDefaultList(field, target[field]))
  return equalValue(source[field], target[field])
}
function variantOverrideFieldSurvives(field: string, oldNode: DesignNode, newNode: DesignNode) {
  if (oldNode.kind === 'text' && newNode.kind === 'text' && variantTextOverrideFields.has(field)) return true
  if (variantPreservedFields.has(field)) return true
  if (field === 'swapComponent') return oldNode.instance?.componentId === newNode.instance?.componentId
  return variantDefaultsEqual(field, oldNode, newNode)
}
export function remapInstance(
  d: DesignDocument,
  spec: ComponentInstance,
  target: string,
  sketch?: 'en'|'zh-CN',
): ComponentInstance {
  const next = cloneValue(spec),
    old = d.nodes[spec.componentId],
    fresh = d.nodes[target]
  if (!fresh?.component) throw new Error('替换目标不是主组件')
  const oldSetId = old?.component ? family(d, old.id)?.id : undefined
  const variantSwitch = !sketch && !!oldSetId && oldSetId === family(d, target)?.id
  const fail = () => {
    throw new Error(sketch==='en' ? 'No unique matching layer for one or more overrides, properties or slots. Kept the original component.'
      : '部分覆盖、属性或插槽找不到唯一匹配的图层。已保留原组件。')
  }
  next.componentId = target
  if (spec.slotContents) {
    next.slotContents = {}
    for (const [id, roots] of Object.entries(spec.slotContents)) {
      const slots = fresh.component.slots || {}
      const matching = slots[id] ? [id] : Object.keys(slots).filter(k => slots[k].name === old?.component?.slots?.[id]?.name)
      if (matching.length !== 1 || next.slotContents[matching[0]]) {
        if (sketch) fail()
        throw new Error('Target variant has no unambiguous matching content slot; reset or detach first')
      }
      next.slotContents[matching[0]] = [...roots]
    }
  }
  if (old?.component) {
    const a = semanticPaths(d, old.id,!!sketch),
      b = semanticPaths(d, target,!!sketch),
      targetKeys = templateMap(d, target),
      keys = new Map<string,string>(),
      moves: {
        from: string; to: string; value: Record<string, unknown>;
        oldNode?: string; newNode?: string; keepVariantDefaults?: boolean;
      }[] = []
    for (const [path, id] of a) {
      const matching = b.get(path)
      if (!matching) continue
      const from = layerKey(d, old.id, id),
        to = layerKey(d, target, matching)
      keys.set(from,to)
      if (spec.overrides[from]) moves.push({ from, to, value: spec.overrides[from], oldNode: id, newNode: matching })
    }
    // A nested replacement projects a different template than the original
    // master's preview. Its descendants belong to the explicitly chosen
    // component, so rebase the whole prefix in both Figma and Sketch.
    // Process outer swaps before inner ones so multi-level nested keys rebase cleanly.
    const swapEntries = Object.entries(spec.overrides)
      .filter(([, fields]) => typeof fields.swapComponent === 'string')
      .sort(([left], [right]) => left.length - right.length)
    for (const [key, fields] of swapEntries) {
      const replacement = fields.swapComponent as string
      if (!d.nodes[replacement]?.component) { if (sketch) fail(); continue }
      const replacementKey = keys.get(key) ?? (targetKeys.has(key) ? key : undefined)
      if (!replacementKey) { if (sketch) fail(); continue }
      const paths = templateMap(d, replacement)
      const prefix = key + '/'
      for (const [from, value] of Object.entries(spec.overrides)) {
        if (!from.startsWith(prefix)) continue
        const suffix = from.slice(prefix.length)
        if (!paths.has(suffix)) { if (sketch) fail(); continue }
        const to = replacementKey + '/' + suffix
        keys.set(from, to)
        const previous = moves.find(move => move.from === from)
        if (previous) {
          previous.to = to
          // Descendants of the explicitly chosen replacement component share
          // that component's defaults in both variants.
          previous.keepVariantDefaults = true
        } else moves.push({ from, to, value, keepVariantDefaults: true })
      }
    }
    if (sketch) {
      if (moves.length!==Object.keys(spec.overrides).length || new Set(moves.map(m=>m.to)).size!==moves.length)
        fail()
      for (const id of Object.keys(spec.slotContents ?? {})) {
        const slot = old.component.slots?.[id]
        const compatible = Object.entries(fresh.component.slots ?? {}).filter(([,s]) =>
          slot && s.name===slot.name && s.targetKey===keys.get(slot.targetKey))
        if (compatible.length!==1 || !equalValue(next.slotContents?.[compatible[0][0]],spec.slotContents![id])) fail()
      }
    }
    const movedFrom = new Set(moves.map(m => m.from))
    const movedTo = new Set(moves.map(m => m.to))
    const filterVariantFields = (
      value: Record<string, unknown>,
      oldNode: DesignNode | undefined,
      newNode: DesignNode | undefined,
    ) => {
      if (!variantSwitch || !oldNode || !newNode) return value
      const kept: Record<string, unknown> = {}
      for (const [field, fieldValue] of Object.entries(value)) {
        if (variantOverrideFieldSurvives(field, oldNode, newNode)) kept[field] = fieldValue
      }
      return kept
    }
    next.overrides = {}
    for (const m of moves) {
      const value = m.keepVariantDefaults || !variantSwitch
        ? m.value
        : filterVariantFields(
            m.value,
            m.oldNode ? d.nodes[m.oldNode] : undefined,
            m.newNode ? d.nodes[m.newNode] : undefined,
          )
      if (Object.keys(value).length) next.overrides[m.to] = cloneValue(value)
    }
    const oldTemplateKeys = variantSwitch ? templateMap(d, old.id) : undefined
    for (const [from, value] of Object.entries(spec.overrides)) {
      if (!movedFrom.has(from) && !movedTo.has(from) && targetKeys.has(from)) {
        const oldNode = oldTemplateKeys?.get(from)
        const newNode = targetKeys.get(from)
        const fields = filterVariantFields(
          value,
          oldNode ? d.nodes[oldNode] : undefined,
          newNode ? d.nodes[newNode] : undefined,
        )
        if (Object.keys(fields).length) next.overrides[from] = cloneValue(fields)
      }
    }
    const oldProps = effectiveComponentProperties(d, old.id)
    const freshProps = effectiveComponentProperties(d, target)
    const swapParents = allParents(d)
    const oldSetId = family(d, old.id, swapParents)?.id
    const sameSet = Boolean(oldSetId && oldSetId === family(d, target, swapParents)?.id)
    const properties: { from: string; to: string; value: string | boolean }[] = []
    for (const [oldId, p] of Object.entries(oldProps)) {
      if (sameSet && Object.hasOwn(freshProps, oldId) && Object.hasOwn(spec.propertyValues, oldId)) {
        // Component-set-level properties share one stable ID across every variant
        // in the set; switching variants preserves the instance's value (#3161).
        properties.push({ from: oldId, to: oldId, value: spec.propertyValues[oldId] })
        continue
      }
      const matching = Object.entries(freshProps).filter(
        ([, q]) => q.name === p.name && q.kind === p.kind && (!sketch || q.targetKey === keys.get(p.targetKey)),
      )
      const targetId = matching[0]?.[0]
      if (sketch && Object.hasOwn(spec.propertyValues, oldId) && matching.length !== 1) fail()
      if (targetId && Object.hasOwn(spec.propertyValues, oldId))
        properties.push({ from: oldId, to: targetId, value: spec.propertyValues[oldId] })
    }
    if (sketch && (properties.length !== Object.keys(spec.propertyValues).length ||
        new Set(properties.map(m => m.to)).size !== properties.length)) fail()
    next.propertyValues = {}
    for (const m of properties) next.propertyValues[m.to] = m.value
  }
  pruneRemappedOverrideBindings(d, target, next.overrides, templateMap(d, target), templateMap)
  return next
}
export function swapInstance(d: DesignDocument, id: string, target: string, sketch?: 'en'|'zh-CN', keepSize?:boolean, reveal?: boolean) {
  const n = d.nodes[id]
  if (!n?.instance) throw new Error('请选择实例')
  let forceVisible = false
  if (reveal && !n.visible) {
    if (n.instanceOrigin) {
      const sourceChild = instanceDescendantSource(d, id)
      forceVisible = !!sourceChild && !sourceChild.visible
      editInstanceOverride(d, id, fields => {
        if (forceVisible) fields.visible = true
        else delete fields.visible
      })
    } else {
      n.visible = true
    }
  }
  const effective = cloneValue(n.instance)
  if (n.instanceOrigin) {
    const o = n.instanceOrigin
    for (const [k, v] of Object.entries(d.nodes[o.owner].instance!.overrides)) {
      if (k === o.key || k.startsWith(o.key + '/')) {
        const relative = k === o.key ? '$root' : k.slice(o.key.length + 1)
        effective.overrides[relative] = { ...effective.overrides[relative], ...v }
      }
    }
  }
  if (sketch && target!==effective.componentId && readSketchNodeBinding(d,n,'sketchStaleOverrides'))
    throw new Error(sketch==='en' ? 'Resolve the missing Sketch overrides before replacing this component.'
      : '请先解决缺失的 Sketch 覆盖，再替换此组件。')
  const remapped = remapInstance(d, effective, target,sketch)
  if (keepSize !== undefined && target !== effective.componentId) {
    const master = d.nodes[target]
    const root = { ...remapped.overrides.$root }
    delete root.width
    delete root.height
    if (!keepSize) stripSwapSizeBindings(root, n.instanceOrigin ? undefined : n)
    if (keepSize && (master.width !== n.width || master.height !== n.height)) {
      root.width = n.width
      root.height = n.height
    }
    if (Object.keys(root).length) remapped.overrides.$root = root
    else delete remapped.overrides.$root
    // Modern native sizing also reads the placement bounds. Reset both the
    // override and those bounds when switching to the new source dimensions.
    if (!keepSize && !n.instanceOrigin) {
      n.width = master.width
      n.height = master.height
    }
  }
  if (!n.instanceOrigin && n.bindings) {
    const { next: prunedRootBindings, pruned } = pruneInvalidBindingsForTargetNode(
      n.bindings,
      d.nodes[target],
      remapped.overrides.$root || {},
    )
    if (pruned) {
      if (Object.keys(prunedRootBindings).length) n.bindings = prunedRootBindings
      else delete n.bindings
    }
  }
  if (n.instanceOrigin) {
    const o = n.instanceOrigin
    editInstance(d, o.owner, (i) => {
      for (const k of Object.keys(i.overrides))
        if (k === o.key || k.startsWith(o.key + '/')) delete i.overrides[k]
      for (const [k, v] of Object.entries(remapped.overrides)) {
        const path = k === '$root' ? o.key : `${o.key}/${k}`
        i.overrides[path] = cloneValue(v)
      }
      i.overrides[o.key] = {
        ...i.overrides[o.key],
        ...(forceVisible ? { visible: true } : {}),
        swapComponent: target,
        propertyValues: remapped.propertyValues,
      }
      // Keep the parent instance's instance-swap property value in sync with a
      // direct nested replacement. Otherwise the controlled property select
      // still shows the old component and choosing it again is a no-op (#2623).
      const properties = effectiveComponentProperties(d, i.componentId)
      for (const [propId, p] of Object.entries(properties))
        if (p.kind === 'instance-swap' &&
            (p.targetKey === o.key || p.alsoTargets?.includes(o.key)))
          i.propertyValues[propId] = target
    })
  } else {
    // The transaction still contains the previous generated host until the
    // kernel replaces it. Rebind its ownership key to the new declaration so
    // authored content remains parented during pre-materialization validation.
    for (const oldSlot of Object.keys(n.instance.slotContents || {})) {
      const oldKey = d.nodes[n.instance.componentId]?.component?.slots?.[oldSlot]?.targetKey
      const newSlots = d.nodes[target].component?.slots || {}
      const newSlot = newSlots[oldSlot] ? oldSlot : Object.keys(newSlots).find(slot => newSlots[slot].name === d.nodes[n.instance!.componentId]?.component?.slots?.[oldSlot]?.name)
      const newKey = newSlot && d.nodes[target].component?.slots?.[newSlot]?.targetKey
      if (oldKey && newKey && oldKey !== newKey) for (const host of Object.values(d.nodes)) {
        if (host.instanceOrigin?.owner === id && host.instanceOrigin.key === oldKey) host.instanceOrigin.key = newKey
      }
    }
    d.nodes[id] = { ...n, instance: remapped }
  }
  const replacement = d.nodes[target]
  pruneVariantAxisBindings(d, id, new Set(Object.keys(replacement?.component?.variants || {})))
}

/** Reset assigned content slots without deleting authored content. Roots are
 * returned to their owning page in page coordinates, matching assignSlot's
 * replacement policy, while the instance falls back to the component's
 * declared slot children. */
function releaseInstanceSlots(d: DesignDocument, ownerId: string) {
  const owner = d.nodes[ownerId], slots = owner?.instance?.slotContents
  if (!slots || !Object.keys(slots).length) return
  const parents = allParents(d)
  let pageId = ownerId
  const seen = new Set<string>()
  while (parents.get(pageId)) {
    const next = parents.get(pageId)!
    if (seen.has(next)) throw new Error('Cyclic slot ancestry')
    seen.add(next)
    pageId = next
  }
  const page = d.pages.find(p => p.id === pageId)
  if (!page) throw new Error('实例没有可恢复的页面')
  const worlds = new Map<string, DesignNode['transform']>()
  for (const rootId of new Set(Object.values(slots).flat()))
    if (d.nodes[rootId]) worlds.set(rootId, worldMatrix(d, rootId, parents))
  const componentSlots = d.nodes[owner.instance!.componentId]?.component?.slots || {}
  for (const [slot, roots] of Object.entries(slots)) {
    const targetKey = componentSlots[slot]?.targetKey
    const host = Object.values(d.nodes).find(node =>
      node.instanceOrigin?.owner === ownerId && node.instanceOrigin.key === targetKey)
    for (const rootId of roots) {
      const root = d.nodes[rootId]
      if (!root) continue
      const parent = parents.get(rootId)
      const list = parent ? d.nodes[parent]?.children : d.pages.find(p => p.id === parent)?.children
      if (list) {
        const at = list.indexOf(rootId)
        if (at >= 0) list.splice(at, 1)
      }
      if (host) host.children = host.children.filter(id => id !== rootId)
      if (!page.children.includes(rootId)) page.children.push(rootId)
      const world = worlds.get(rootId)
      if (world) root.transform = world
    }
  }
  editInstance(d, ownerId, i => { delete i.slotContents })
}

export function resetInstance(d: DesignDocument, id: string) {
  const n = d.nodes[id],
    owner = instanceOwner(d, id)
  if (!owner) return
  // A reset returns every assigned slot to its declared fallback. Assigned
  // content is preserved on the page rather than silently deleted.
  if (d.nodes[id]?.instance?.slotContents) releaseInstanceSlots(d, id)
  // Nested instances carry their own propertyValues/overrides outside the
  // owner's override table; reset must clear them or the old text re-appears.
  const resetNested = (keepPrefix?: string) => {
    for (const child of Object.values(d.nodes)) {
      if (!child.instance || child.instanceOrigin?.owner !== owner) continue
      const key = child.instanceOrigin.key
      if (keepPrefix !== undefined && key !== keepPrefix && !key.startsWith(keepPrefix + '/')) continue
      d.nodes[child.id] = { ...child, instance: { ...child.instance, propertyValues: {}, overrides: {} } }
    }
  }
  const restoreBindings = (nodeId: string, sourceId: string | undefined) => {
    const current = d.nodes[nodeId]
    if (!current) return
    const source = sourceId ? d.nodes[sourceId] : undefined
    const variantBindings = Object.fromEntries(
      Object.entries(current.bindings || {}).filter(([path]) => path.startsWith(VARIANT_BINDING_PREFIX)),
    )
    const merged = { ...cloneValue(source?.bindings || {}), ...variantBindings }
    if (Object.keys(merged).length) {
      d.nodes[nodeId] = { ...current, bindings: merged }
    } else if (current.bindings !== undefined) {
      const next = { ...current }
      delete next.bindings
      d.nodes[nodeId] = next
    }
  }
  const restoreScopeBindings = (key?: string) => {
    for (const child of Object.values(d.nodes)) {
      const origin = child.instanceOrigin
      if (!origin || origin.owner !== owner) continue
      if (key !== undefined && origin.key !== key && !origin.key.startsWith(key + '/')) continue
      restoreBindings(child.id, instanceDescendantSource(d, child.id)?.id)
    }
  }
  if (id === owner) {
    const ownerInst = d.nodes[owner]?.instance
    const master = ownerInst ? d.nodes[ownerInst.componentId] : undefined
    editInstance(d, owner, (i) => {
      i.overrides = {}
      i.propertyValues = {}
    })
    resetNested()
    restoreBindings(owner, master?.id)
    restoreScopeBindings()
    delete d.nodes[owner].variableModes
    if (master) {
      const smartRaw = readSketchNodeBinding(d, master, 'sketchSmartLayout')
      if (typeof smartRaw === 'string') {
        try {
          const parsed = JSON.parse(smartRaw) as { axis?: number; anchor?: number }
          const instNode = d.nodes[owner]
          if (parsed.axis === 0) {
            const delta = instNode.width - master.width
            instNode.width = master.width
            if (parsed.anchor === 1) instNode.transform[4] += delta / 2
            else if (parsed.anchor === 2) instNode.transform[4] += delta
          } else if (parsed.axis === 1) {
            const delta = instNode.height - master.height
            instNode.height = master.height
            if (parsed.anchor === 1) instNode.transform[5] += delta / 2
            else if (parsed.anchor === 2) instNode.transform[5] += delta
          }
        } catch { /* ignore malformed metadata */ }
      }
    }
  } else {
    const prefix = n.instanceOrigin!.key
    editInstance(d, owner, (i) => {
      for (const k of Object.keys(i.overrides))
        if (k === prefix || k.startsWith(prefix + '/')) delete i.overrides[k]
      // Clear nested-instance `propertyValues` stored under an ancestor
      // nested-instance override record targeting `prefix` (#4968).
      for (const [k, fields] of Object.entries(i.overrides)) {
        if (!prefix.startsWith(k + '/')) continue
        const nestedOverride = fields as Record<string, unknown>
        const nestedPropValues = nestedOverride.propertyValues as Record<string, unknown> | undefined
        if (!nestedPropValues || typeof nestedPropValues !== 'object') continue
        const nestedNode = Object.values(d.nodes).find(
          cand => cand.instanceOrigin?.owner === owner && cand.instanceOrigin.key === k && cand.instance,
        )
        const nestedCompId = typeof nestedOverride.swapComponent === 'string'
          ? nestedOverride.swapComponent
          : nestedNode?.instance?.componentId
        if (!nestedCompId) continue
        const relativePrefix = prefix.slice(k.length + 1)
        const nestedProps = effectiveComponentProperties(d, nestedCompId)
        const nextPropValues = { ...nestedPropValues }
        let changed = false
        for (const [propId, p] of Object.entries(nestedProps)) {
          if (!Object.hasOwn(nextPropValues, propId)) continue
          if (p.targetKey === relativePrefix || p.targetKey.startsWith(relativePrefix + '/') ||
              p.alsoTargets?.some(target => target === relativePrefix || target.startsWith(relativePrefix + '/'))) {
            delete nextPropValues[propId]
            changed = true
          }
        }
        if (changed) {
          if (Object.keys(nextPropValues).length) nestedOverride.propertyValues = nextPropValues
          else {
            delete nestedOverride.propertyValues
            if (!Object.keys(nestedOverride).length) delete i.overrides[k]
          }
        }
      }
      const props = effectiveComponentProperties(d, i.componentId)
      for (const [key, p] of Object.entries(props))
        if (p.targetKey === prefix || p.targetKey.startsWith(prefix + '/') ||
            p.alsoTargets?.some(target => target === prefix || target.startsWith(prefix + '/')))
          delete i.propertyValues[key]
    })
    resetNested(prefix)
    restoreScopeBindings(prefix)
  }
}

/** Whether resetting this instance (or nested instance) would clear any
 * explicit overrides, including entries owned by its outer materialized root. */
export function instanceHasChanges(d: DesignDocument, id: string): boolean {
  const n = d.nodes[id]
  if (!n?.instance) return false
  if (Object.keys(n.instance.overrides || {}).length || Object.keys(n.instance.propertyValues || {}).length)
    return true
  if (!n.instanceOrigin) {
    const master = d.nodes[n.instance.componentId]
    const active = (bindings: DesignNode['bindings']) =>
      bindings && Object.keys(bindings).length ? bindings : undefined
    if (!same(active(n.bindings), active(master?.bindings))) return true
  }
  const origin = n.instanceOrigin
  if (!origin) return false
  const ownerNode = d.nodes[origin.owner]
  const owner = ownerNode?.instance
  if (!owner) return false
  if (Object.keys(owner.overrides || {}).some(path => path === origin.key || path.startsWith(origin.key + '/')))
    return true
  const properties = effectiveComponentProperties(d, owner.componentId)
  for (const [propId, p] of Object.entries(properties)) {
    if (!Object.hasOwn(owner.propertyValues || {}, propId)) continue
    if ([p.targetKey, ...(p.alsoTargets ?? [])].some(key => key === origin.key || key.startsWith(origin.key + '/')))
      return true
  }
  return false
}

const SKIPPED_NESTED_ROOT_PUSH_FIELDS = new Set([
  'transform', 'visible', 'locked', 'constraints', 'variableModes', 'swapComponent', 'propertyValues', 'name',
])

function applyNodePatch(d: DesignDocument, targetId: string, patch: Record<string, unknown>) {
  const next = { ...d.nodes[targetId] } as Record<string, unknown>
  for (const [field, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[field]
    else next[field] = value
  }
  d.nodes[targetId] = next as unknown as DesignNode
}

/** Promote overrides scoped to one nested instance into its own main component,
 * leaving sibling/outer overrides and the outer main component untouched. */
function pushNestedInstanceChanges(d: DesignDocument, selected: DesignNode): boolean {
  const origin = selected.instanceOrigin
  const nested = selected.instance
  if (!origin || !nested) return false
  const outerNode = d.nodes[origin.owner]
  const outerInstance = outerNode?.instance
  const main = d.nodes[nested.componentId]
  if (!outerInstance || !main?.component) return false
  if (isEffectivelyLocked(d, main.id)) throw localizedRuntimeError('主组件已锁定，无法推送更改')
  const prefix = origin.key
  const prefixSlash = prefix + '/'
  const targets = templateMap(d, main.id)
  const allowed = new Set<string>(overrideFields)
  const patches = new Map<string, Record<string, unknown>>()
  const nestedOverrideBindings = new Map<string, { outerKey: string; bindings: Record<string, string> }>()
  const swaps = new Map<string, string>()
  const remainingOuter = cloneValue(outerInstance)
  const addPatch = (targetId: string, field: string, value: unknown) => {
    const patch = patches.get(targetId) ?? {}
    patch[field] = cloneValue(value)
    patches.set(targetId, patch)
  }
  const component = cloneValue(main.component)
  const effectiveProps = effectiveComponentProperties(d, main.id)
  const owningSet = family(d, main.id)
  let setProps: Record<string, ComponentProperty> | undefined
  const fieldForProperty = (prop: ComponentProperty) =>
    prop.kind === 'text' ? 'text' : prop.kind === 'boolean' ? 'visible' : 'swapComponent'
  const sharedFields = new Map<string, boolean>()
  const promotedFields = new Map<string, string | boolean>()
  for (const prop of Object.values(effectiveProps)) {
    if (prop.unbound) continue
    const field = fieldForProperty(prop)
    const keys = [prop.targetKey, ...(prop.alsoTargets ?? [])]
    for (const key of keys) {
      const fieldKey = `${key}:${field}`
      sharedFields.set(fieldKey, keys.length > 1 || sharedFields.has(fieldKey))
    }
  }
  let properties = false
  const nestedRootOverride = outerInstance.overrides[prefix]
  const nestedPropValues = nestedRootOverride?.propertyValues && typeof nestedRootOverride.propertyValues === 'object'
    ? (nestedRootOverride.propertyValues as Record<string, string | boolean>)
    : undefined
  if (nestedPropValues) {
    const remainingPropValues = remainingOuter.overrides[prefix]?.propertyValues as Record<string, string | boolean> | undefined
    for (const [propId, value] of Object.entries(nestedPropValues)) {
      const prop = effectiveProps[propId]
      if (!prop || prop.unbound) continue
      const keys = [prop.targetKey, ...(prop.alsoTargets ?? [])]
      const targetIds = keys.map(key => targets.get(key))
      if (!targetIds.every((targetId): targetId is string => !!targetId && !!d.nodes[targetId])) continue
      const field = fieldForProperty(prop)
      if (field === 'swapComponent') {
        if (typeof value !== 'string' || !d.nodes[value]?.component || targetIds.some(targetId => !d.nodes[targetId].instance)) continue
        for (const targetId of targetIds) swaps.set(targetId, value)
      } else {
        if (typeof value !== (field === 'text' ? 'string' : 'boolean')) continue
        for (const targetId of targetIds) addPatch(targetId, field, value)
      }
      if (owningSet?.componentSetProperties?.[propId]) {
        const next = setProps ??= cloneValue(owningSet.componentSetProperties)
        next[propId].defaultValue = value
        delete next[propId].variantValues
      } else if (component.properties[propId]) {
        component.properties[propId].defaultValue = value
        delete component.properties[propId].variantValues
        properties = true
      }
      for (const key of keys) promotedFields.set(`${key}:${field}`, value)
      if (remainingPropValues) delete remainingPropValues[propId]
    }
    if (remainingPropValues && !Object.keys(remainingPropValues).length && remainingOuter.overrides[prefix]) {
      delete remainingOuter.overrides[prefix].propertyValues
    }
  }
  for (const [outerKey, values] of Object.entries(outerInstance.overrides)) {
    if (outerKey !== prefix && !outerKey.startsWith(prefixSlash)) continue
    const relKey = outerKey === prefix ? '$root' : outerKey.slice(prefixSlash.length)
    const targetId = targets.get(relKey)
    if (!targetId || !d.nodes[targetId]) continue
    for (const [field, value] of Object.entries(values)) {
      if (relKey === '$root' && SKIPPED_NESTED_ROOT_PUSH_FIELDS.has(field)) continue
      const fieldKey = `${relKey}:${field}`
      if (promotedFields.has(fieldKey)) {
        if (promotedFields.get(fieldKey) === value && remainingOuter.overrides[outerKey]) {
          delete remainingOuter.overrides[outerKey][field]
        }
        continue
      }
      if (sharedFields.get(fieldKey)) continue
      if (field === 'swapComponent') {
        if (typeof value !== 'string' || !d.nodes[targetId].instance || !d.nodes[value]?.component) continue
        swaps.set(targetId, value)
      } else {
        if (field === 'bindings' && value && typeof value === 'object' && !Array.isArray(value)) {
          nestedOverrideBindings.set(targetId, { outerKey, bindings: cloneValue(value as Record<string, string>) })
          continue
        }
        if (!allowed.has(field) || field === 'variableModes' || field === 'bindings' ||
            documentStoredOverrideFieldSet.has(field)) continue
        addPatch(targetId, field, value)
      }
      if (remainingOuter.overrides[outerKey]) delete remainingOuter.overrides[outerKey][field]
    }
    if (remainingOuter.overrides[outerKey] && !Object.keys(remainingOuter.overrides[outerKey]).length) {
      delete remainingOuter.overrides[outerKey]
    }
  }
  if (!patches.size && !swaps.size) return false
  for (const [targetId, patch] of patches) {
    const nestedBinding = nestedOverrideBindings.get(targetId)
    reconcilePushedTextPatch(d.nodes[targetId], patch, nestedBinding?.bindings)
    applyNodePatch(d, targetId, patch)
    if (nestedBinding && remainingOuter.overrides[nestedBinding.outerKey] &&
        sameInstanceField('bindings', d.nodes[targetId].bindings, remainingOuter.overrides[nestedBinding.outerKey].bindings)) {
      delete remainingOuter.overrides[nestedBinding.outerKey].bindings
      if (!Object.keys(remainingOuter.overrides[nestedBinding.outerKey]).length) {
        delete remainingOuter.overrides[nestedBinding.outerKey]
      }
    }
  }
  for (const [targetId, replacement] of swaps) {
    if (d.nodes[targetId].instance?.componentId !== replacement) swapInstance(d, targetId, replacement)
  }
  if (properties) d.nodes[main.id] = { ...d.nodes[main.id], component }
  if (setProps && owningSet) d.nodes[owningSet.id] = { ...d.nodes[owningSet.id], componentSetProperties: setProps }
  d.nodes[origin.owner] = { ...outerNode, instance: remainingOuter }
  return true
}

/** Promote transferable overrides and retain local changes that were not written. */
export function pushInstanceChanges(d: DesignDocument, id: string): boolean {
  const selected = d.nodes[id]
  if (selected?.instance && selected.instanceOrigin) {
    return pushNestedInstanceChanges(d, selected)
  }
  const ownerId = instanceOwner(d, id)
  const instance = ownerId ? d.nodes[ownerId]?.instance : undefined
  if (!ownerId || !instance) return false
  const main = d.nodes[instance.componentId]
  if (!main?.component) return false
  if (isEffectivelyLocked(d, main.id)) throw localizedRuntimeError('主组件已锁定，无法推送更改')
  const targets = templateMap(d, main.id)
  const allowed = new Set<string>(overrideFields)
  const patches = new Map<string, Record<string, unknown>>()
  const swaps = new Map<string, string>()
  const remaining = cloneValue(instance)
  const addPatch = (targetId: string, field: string, value: unknown) => {
    const patch = patches.get(targetId) ?? {}
    patch[field] = cloneValue(value)
    patches.set(targetId, patch)
  }
  const component = cloneValue(main.component)
  const effectiveProps = effectiveComponentProperties(d, main.id)
  const owningSet = family(d, main.id)
  let setProps: Record<string, ComponentProperty> | undefined
  const fieldForProperty = (prop: ComponentProperty) =>
    prop.kind === 'text' ? 'text' : prop.kind === 'boolean' ? 'visible' : 'swapComponent'
  const sharedFields = new Map<string, boolean>()
  const promotedFields = new Map<string, string | boolean>()
  for (const prop of Object.values(effectiveProps)) {
    if (prop.unbound) continue
    const field = fieldForProperty(prop)
    const keys = [prop.targetKey, ...(prop.alsoTargets ?? [])]
    for (const key of keys) {
      const fieldKey = `${key}:${field}`
      sharedFields.set(fieldKey, keys.length > 1 || sharedFields.has(fieldKey))
    }
  }
  let properties = false
  for (const [propId, value] of Object.entries(instance.propertyValues)) {
    const prop = effectiveProps[propId]
    if (!prop || prop.unbound) continue
    const keys = [prop.targetKey, ...(prop.alsoTargets ?? [])]
    const targetIds = keys.map(key => targets.get(key))
    if (!targetIds.every((targetId): targetId is string => !!targetId && !!d.nodes[targetId])) continue
    const field = fieldForProperty(prop)
    if (field === 'swapComponent') {
      if (typeof value !== 'string' || !d.nodes[value]?.component || targetIds.some(targetId => !d.nodes[targetId].instance)) continue
      for (const targetId of targetIds) swaps.set(targetId, value)
    } else {
      if (typeof value !== (field === 'text' ? 'string' : 'boolean')) continue
      for (const targetId of targetIds) addPatch(targetId, field, value)
    }
    if (owningSet?.componentSetProperties?.[propId]) {
      const next = setProps ??= cloneValue(owningSet.componentSetProperties!)
      next[propId].defaultValue = value
      delete next[propId].variantValues
    } else if (component.properties[propId]) {
      component.properties[propId].defaultValue = value
      delete component.properties[propId].variantValues
      properties = true
    }
    for (const key of keys) promotedFields.set(`${key}:${field}`, value)
    delete remaining.propertyValues[propId]
  }
  for (const [key, values] of Object.entries(instance.overrides)) {
    const targetId = targets.get(key)
    if (!targetId || !d.nodes[targetId]) continue
    for (const [field, value] of Object.entries(values)) {
      // An instance layer name is local; never rename the main component root.
      if (field === 'name' && targetId === main.id) continue
      const fieldKey = `${key}:${field}`
      // FIG may store a property and its identical explicit override.
      if (promotedFields.has(fieldKey)) {
        if (promotedFields.get(fieldKey) === value) delete remaining.overrides[key][field]
        continue
      }
      // Keep per-layer edits when changing the default would edit other fields.
      if (sharedFields.get(fieldKey)) continue
      if (field === 'swapComponent') {
        if (typeof value !== 'string' || !d.nodes[targetId].instance || !d.nodes[value]?.component) continue
        swaps.set(targetId, value)
      } else {
        // Prototype reactions are owned by the document prototype store (or
        // an instance-local FIG shadow), never by a main-component node field.
        if (!allowed.has(field) || documentStoredOverrideFieldSet.has(field)) continue
        addPatch(targetId, field, value)
      }
      delete remaining.overrides[key][field]
    }
    if (!Object.keys(remaining.overrides[key]).length) delete remaining.overrides[key]
  }
  if (!patches.size && !swaps.size) return false
  for (const [targetId, patch] of patches) {
    reconcilePushedTextPatch(d.nodes[targetId], patch)
    applyNodePatch(d, targetId, patch)
  }
  for (const [targetId, replacement] of swaps) {
    if (d.nodes[targetId].instance?.componentId !== replacement) swapInstance(d, targetId, replacement)
  }
  if (properties) d.nodes[main.id] = { ...d.nodes[main.id], component }
  if (setProps && owningSet) d.nodes[owningSet.id] = { ...d.nodes[owningSet.id], componentSetProperties: setProps }
  d.nodes[ownerId] = { ...d.nodes[ownerId], instance: remaining }
  return true
}
/** Every authored path that can carry an explicit override for this property.
 * FIG may key a text override by node id, component key or a nested instance
 * slot prefix; a stale copy would otherwise keep winning over the new property
 * assignment during expansion. */
function propertyOverrideKeys(d: DesignDocument, componentId: string, p: ComponentProperty) {
  const keys = new Set<string>([p.targetKey, ...(p.alsoTargets ?? [])].filter(Boolean))
  const targets = templateMap(d, componentId)
  for (const key of [...keys]) {
    const target = targetNode(d, targets, key)
    if (!target) continue
    keys.add(target.id)
    if (target.componentKey) keys.add(target.componentKey)
  }
  return keys
}
function targetNode(d: DesignDocument, targets: Map<string, string>, key: string) {
  const id = targets.get(key) ?? key
  return d.nodes[id]
}
function clearPropertyField(overrides: ComponentInstance['overrides'], keys: Set<string>, field: string) {
  for (const path of keys) {
    const fields = overrides[path]
    if (!fields || !Object.hasOwn(fields, field)) continue
    delete fields[field]
    if (!Object.keys(fields).length) delete overrides[path]
  }
}
function reconcileTextPropertyBindings(
  d: DesignDocument,
  componentId: string,
  p: ComponentProperty,
  textValue: string,
  overrides: ComponentInstance['overrides'],
  scopePrefix?: string,
) {
  if (p.kind !== 'text' || p.unbound) return
  const targets = templateMap(d, componentId)
  for (const targetKey of [p.targetKey, ...(p.alsoTargets ?? [])]) {
    const tpl = targetNode(d, targets, targetKey)
    if (!tpl || tpl.kind !== 'text') continue
    if (!tpl.textRuns?.length && !tpl.bindings) continue
    const overrideKey = scopePrefix ? `${scopePrefix}/${targetKey}` : targetKey
    const existing = overrides[overrideKey]
    const patch: Record<string, unknown> = { text: textValue }
    reconcilePushedTextPatch(tpl, patch)
    if (Object.hasOwn(patch, 'bindings')) {
      overrides[overrideKey] = { ...(existing ?? {}), bindings: patch.bindings ?? {} }
    } else if (existing && Object.hasOwn(existing, 'bindings') &&
        sameInstanceField('bindings', tpl.bindings, existing.bindings)) {
      delete existing.bindings
      if (!Object.keys(existing).length) delete overrides[overrideKey]
    }
  }
}

export function setProperty(
  d: DesignDocument,
  id: string,
  key: string,
  value: string | boolean | null | ComponentPropertyVariableAlias,
) {
  const n = d.nodes[id]
  if (!n.instance) throw new Error('请选择实例')
  const componentId = n.instance.componentId
  const props = effectiveComponentProperties(d, componentId)
  const p = props[key]
  if (!p) throw new Error('组件属性不存在')
  const field = p.kind === 'text' ? 'text' : p.kind === 'boolean' ? 'visible' : 'swapComponent'
  const keys = p.unbound ? new Set<string>() : propertyOverrideKeys(d, componentId, p)
  const alias = parseComponentPropertyVariableAlias(value)
  const unbind = value === null
  if (value !== null && typeof value === 'object' && !alias)
    throw new Error('无效的组件属性值')
  if (alias) {
    const error = componentPropertyVariableError(d, p, alias.id)
    if (error) throw new Error(error.message)
  } else if (unbind && p.kind !== 'text' && p.kind !== 'boolean')
    throw new Error('Only TEXT and BOOLEAN component properties can unbind a variable')
  let retained: string | boolean | undefined
  if (unbind && componentPropertyBindingVariable(d, id, key)) {
    try { retained = componentPropertyBoundValue(d, id, key, p)?.value }
    catch { /* Clearing a stale or invalid binding still succeeds. */ }
  }
  const bindingPath = componentPropertyBindingPath(key)
  if (n.instanceOrigin) {
    const o = n.instanceOrigin
    editInstance(d, o.owner, (i) => {
      const fields: Record<string, unknown> = { ...(i.overrides[o.key] ?? {}) }
      const bindingFields = { ...((fields.bindings && typeof fields.bindings === 'object' && !Array.isArray(fields.bindings))
        ? fields.bindings as Record<string, string> : {}) }
      if (alias) bindingFields[bindingPath] = alias.id
      else delete bindingFields[bindingPath]
      if (Object.keys(bindingFields).length) fields.bindings = bindingFields
      else delete fields.bindings
      const propertyValues = { ...((fields.propertyValues && typeof fields.propertyValues === 'object' && !Array.isArray(fields.propertyValues))
        ? fields.propertyValues as Record<string, string | boolean> : {}) }
      if (alias) delete propertyValues[key]
      else if (unbind) { if (retained !== undefined) propertyValues[key] = retained }
      else propertyValues[key] = value as string | boolean
      if (Object.keys(propertyValues).length) fields.propertyValues = propertyValues
      else delete fields.propertyValues
      if (Object.keys(fields).length) i.overrides[o.key] = fields
      else delete i.overrides[o.key]
      if (!keys.size) return
      // Only the edited nested instance's own scope can stale-shadow this
      // property. Sibling instances may legitimately share a template key.
      clearPropertyField(
        i.overrides,
        new Set([...keys].map(target => `${o.key}/${target}`)),
        field,
      )
      // Legacy/$root-prefixed spellings address the same nested target.
      clearPropertyField(i.overrides, new Set([...keys].map(target => `${o.key}/$root/${target}`)), field)
      const effectiveText = !alias ? (unbind ? retained : value) : undefined
      if (typeof effectiveText === 'string') {
        reconcileTextPropertyBindings(d, componentId, p, effectiveText, i.overrides, o.key)
      }
    })
  } else {
    editInstance(d, id, (i) => {
      const rootOverride = i.overrides.$root
      const rootBindings = rootOverride && typeof rootOverride.bindings === 'object' && !Array.isArray(rootOverride.bindings)
        ? { ...rootOverride.bindings as Record<string, string> } : undefined
      if (rootBindings && Object.hasOwn(rootBindings, bindingPath)) {
        delete rootBindings[bindingPath]
        if (Object.keys(rootBindings).length) rootOverride.bindings = rootBindings
        else delete rootOverride.bindings
        if (!Object.keys(rootOverride).length) delete i.overrides.$root
      }
      if (alias) delete i.propertyValues[key]
      else if (unbind) { if (retained !== undefined) i.propertyValues[key] = retained }
      else i.propertyValues[key] = value as string | boolean
      if (keys.size) clearPropertyField(i.overrides, keys, field)
      const effectiveText = !alias ? (unbind ? retained : value) : undefined
      if (typeof effectiveText === 'string') {
        reconcileTextPropertyBindings(d, i.componentId, p, effectiveText, i.overrides)
      }
    })
    const current = d.nodes[id]
    const nextBindings = { ...(current.bindings ?? {}) }
    const hadBinding = Object.hasOwn(nextBindings, bindingPath)
    if (alias) nextBindings[bindingPath] = alias.id
    else if (hadBinding) delete nextBindings[bindingPath]
    if (alias || hadBinding) {
      if (Object.keys(nextBindings).length) d.nodes[id] = { ...current, bindings: nextBindings }
      else {
        const next = { ...current }
        delete next.bindings
        d.nodes[id] = next
      }
    }
  }
}

function findMatchingLayerInVariant(
  d: DesignDocument,
  variantId: string,
  kind: ComponentProperty['kind'],
  preferredKey: string,
  preferredName: string,
): string | undefined {
  stampKeys(d, variantId)
  const targets = templateMap(d, variantId)
  const isCompatible = (candidate: DesignNode | undefined): candidate is DesignNode =>
    !!candidate &&
    candidate.id !== variantId &&
    !candidate.instanceOrigin &&
    (kind === 'text' ? candidate.kind === 'text' : kind === 'instance-swap' ? !!candidate.instance : true)
  const byKey = d.nodes[targets.get(preferredKey) || '']
  if (isCompatible(byKey)) return byKey.componentKey || byKey.id
  const descendants: DesignNode[] = []
  const seen = new Set<string>([variantId])
  const walk = (parentId: string) => {
    const parent = d.nodes[parentId]
    if (!parent) return
    for (const childId of parent.children) {
      if (seen.has(childId)) continue
      seen.add(childId)
      const child = d.nodes[childId]
      if (!child) continue
      descendants.push(child)
      if (!child.instance) walk(childId)
    }
  }
  walk(variantId)
  const byName = descendants.filter(child => isCompatible(child) && child.name === preferredName)
  if (byName.length === 1) return byName[0].componentKey || byName[0].id
  const stripped = preferredName.replace(/^(?:show|hide|has|is|toggle|显示|隐藏)\s*/i, '').trim().toLowerCase()
  if (stripped) {
    const byStem = descendants.filter(child => isCompatible(child) && child.name.trim().toLowerCase() === stripped)
    if (byStem.length === 1) return byStem[0].componentKey || byStem[0].id
  }
  if (kind === 'text') {
    const texts = descendants.filter(isCompatible)
    if (texts.length === 1) return texts[0].componentKey || texts[0].id
  }
  return undefined
}

export function defineProperty(
  d: DesignDocument,
  target: string,
  kind: ComponentProperty['kind'],
  name: string,
) {
  const parents = allParents(d)
  const owner = definitionOwner(d, target, parents)
  if (!owner || target === owner || d.nodes[target].instanceOrigin)
    throw new Error('请选择主组件内部的直接图层；嵌套属性请在其主组件中定义')
  const set = family(d, owner, parents)
  if (isEffectivelyLocked(d, target, parents) || isEffectivelyLocked(d, owner, parents) || (set && isEffectivelyLocked(d, set.id, parents)))
    throw localizedRuntimeError('图层已锁定')
  stampKeys(d, owner)
  const n = d.nodes[target]
  const trimmedName = name.trim() || n.name
  const value = kind === 'text' ? n.text : kind === 'boolean' ? n.visible : n.instance?.componentId
  if (value === undefined) throw new Error('该图层不是嵌套实例')
  if (set) {
    // Figma component properties belong to the component set so all variants
    // and instances share one definition & preserve values on variant switch (#3161).
    const setProps = (set.componentSetProperties ??= {})
    if (Object.values(setProps).some(p => p.name === trimmedName))
      throw new Error('属性名称已存在')
    const members = variantMembers(d, set)
    const variantTargets: Record<string, string[]> = { [owner]: [n.componentKey!] }
    for (const memberId of members) {
      if (memberId === owner) continue
      const matched = findMatchingLayerInVariant(d, memberId, kind, n.componentKey!, n.name)
      if (matched) variantTargets[memberId] = [matched]
    }
    const variantValues: Record<string, string | boolean> = {}
    if (kind === 'text') {
      for (const memberId of Object.keys(variantTargets)) {
        const targetKey = variantTargets[memberId][0]
        const targetNode = d.nodes[templateMap(d, memberId).get(targetKey) || targetKey]
        if (targetNode?.kind === 'text') variantValues[memberId] = targetNode.text
      }
    }
    const propId = uid()
    setProps[propId] = {
      name: trimmedName,
      kind,
      targetKey: n.componentKey!,
      variantTargets,
      ...(Object.keys(variantValues).length ? { variantValues } : {}),
      defaultValue: value,
    }
    return propId
  }
  const props = d.nodes[owner].component!.properties
  if (Object.values(props).some((p) => p.name === trimmedName)) throw new Error('属性名称已存在')
  const propId = uid()
  props[propId] = {
    name: trimmedName,
    kind,
    targetKey: n.componentKey!,
    defaultValue: value,
  }
  return propId
}

/** Add a property directly on an isolated main component from its root inspector. */
export function defineComponentProperty(
  d: DesignDocument,
  componentId: string,
  kind: ComponentProperty['kind'],
  name: string,
  defaultValue: string | boolean,
): string {
  const owner = d.nodes[componentId]
  if (!owner?.component) throw new Error('请选择主组件')
  const parents = allParents(d)
  if (isEffectivelyLocked(d, componentId, parents)) throw localizedRuntimeError('图层已锁定')
  const trimmedName = name.trim()
  if (!trimmedName) throw new Error('请输入属性名称')
  if (kind === 'instance-swap') {
    const only = typeof defaultValue === 'string' ? d.nodes[defaultValue] : undefined
    if (!only?.component) throw new Error('实例替换默认组件不存在')
    const ownFamily = family(d, componentId)
    if (only.id === componentId || (ownFamily && family(d, only.id)?.id === ownFamily.id))
      throw new Error('实例替换默认组件不能来自当前组件')
  }
  const props = (owner.component.properties ??= {})
  if (Object.values(props).some(p => p.name === trimmedName)) throw new Error('属性名称已存在')
  const matched = findMatchingLayerInVariant(d, componentId, kind, '', trimmedName)
  const targetNode = matched ? d.nodes[templateMap(d, componentId).get(matched) || matched] : undefined
  const propId = uid()
  props[propId] = {
    name: trimmedName,
    kind,
    targetKey: matched ?? '',
    ...(!matched ? { unbound: true } : {}),
    defaultValue: kind === 'text' && targetNode?.kind === 'text' ? targetNode.text : defaultValue,
  }
  return propId
}

/** Add a component property directly on a Component Set (from the Component Set inspector). */
export function defineComponentSetProperty(
  d: DesignDocument,
  setId: string,
  kind: ComponentProperty['kind'],
  name: string,
  defaultValue: string | boolean,
): string {
  const set = d.nodes[setId]
  if (!set?.componentSet) throw new Error('请选择组件集')
  const parents = allParents(d)
  if (isEffectivelyLocked(d, setId, parents)) throw localizedRuntimeError('图层已锁定')
  const trimmedName = name.trim()
  if (!trimmedName) throw new Error('请输入属性名称')
  if (kind === 'instance-swap') {
    const only = typeof defaultValue === 'string' ? d.nodes[defaultValue] : undefined
    if (!only?.component) throw new Error('实例替换默认组件不存在')
    if (family(d, only.id)?.id === setId) throw new Error('实例替换默认组件不能来自当前组件集')
  }
  const setProps = (set.componentSetProperties ??= {})
  if (Object.values(setProps).some(p => p.name === trimmedName)) throw new Error('属性名称已存在')
  const members = variantMembers(d, set)
  const variantTargets: Record<string, string[]> = {}
  const variantValues: Record<string, string | boolean> = {}
  for (const memberId of members) {
    const matched = findMatchingLayerInVariant(d, memberId, kind, '', trimmedName)
    if (!matched) continue
    variantTargets[memberId] = [matched]
    if (kind === 'text') {
      const targetNode = d.nodes[templateMap(d, memberId).get(matched) || matched]
      if (targetNode?.kind === 'text') variantValues[memberId] = targetNode.text
    }
  }
  const firstTarget = Object.values(variantTargets)[0]?.[0] ?? ''
  const firstText = Object.values(variantValues).find((v): v is string => typeof v === 'string')
  const propId = uid()
  setProps[propId] = {
    name: trimmedName,
    kind,
    targetKey: firstTarget,
    ...(Object.keys(variantTargets).length ? { variantTargets } : { unbound: true }),
    ...(Object.keys(variantValues).length ? { variantValues } : {}),
    defaultValue: kind === 'text' && firstText !== undefined ? firstText : defaultValue,
  }
  return propId
}

/** Bind a child layer inside a main component or variant to an existing component/set property. */
export function bindLayerToComponentProperty(
  d: DesignDocument,
  targetId: string,
  propId: string,
): boolean {
  const parents = allParents(d)
  const owner = definitionOwner(d, targetId, parents)
  if (!owner || targetId === owner || d.nodes[targetId]?.instanceOrigin) return false
  const set = family(d, owner, parents)
  if (isEffectivelyLocked(d, targetId, parents) || isEffectivelyLocked(d, owner, parents) || (set && isEffectivelyLocked(d, set.id, parents)))
    return false
  stampKeys(d, owner)
  const target = d.nodes[targetId]
  const key = target?.componentKey
  if (!target || !key) return false
  if (set?.componentSetProperties?.[propId]) {
    const prop = set.componentSetProperties[propId]
    if ((prop.kind === 'text' && target.kind !== 'text') || (prop.kind === 'instance-swap' && !target.instance)) return false
    const vt = (prop.variantTargets ??= {})
    const list = vt[owner] ?? []
    if (!list.includes(key)) vt[owner] = [...list, key]
    if (!prop.targetKey) prop.targetKey = key
    delete prop.unbound
    return true
  }
  const prop = d.nodes[owner]?.component?.properties?.[propId]
  if (!prop) return false
  if ((prop.kind === 'text' && target.kind !== 'text') || (prop.kind === 'instance-swap' && !target.instance)) return false
  if (prop.targetKey !== key) {
    const also = prop.alsoTargets ?? []
    if (!also.includes(key)) prop.alsoTargets = [...also, key]
  }
  delete prop.unbound
  return true
}
/** Pass the caller's topology when it is still current for `d`. A mutable
 * draft never enters the shared parent cache, so each omitted map is a full walk. */
export function family(d: DesignDocument, componentId: string, parents?: ParentMap) {
  const family = parents ? variantOwner(d, componentId, parents) : variantOwner(d, componentId)
  return family?.componentSet ? family : undefined
}
export { variantMembers } from './sketch-variants'
export function componentSources(document: DesignDocument) {
  const result: DesignNode[] = []
  const nodes = document.nodes
  for (const id in nodes) {
    if (!Object.hasOwn(nodes, id)) continue
    const node = nodes[id]
    if (node.component && !node.instanceOrigin) result.push(node)
  }
  return result
}
export function cloneTree(d: DesignDocument, root: string): string {
  const ids = new Map<string, string>()
  const collect = (id: string) => {
    ids.set(id, uid())
    for (const c of d.nodes[id].children) collect(c)
  }
  collect(root)
  for (const [id, next] of ids) {
    const n = cloneValue(d.nodes[id])
    remapReferences(n, ids, d)
    n.id = next
    n.children = n.children.map((c) => ids.get(c)!)
    d.nodes[next] = n
  }
  return ids.get(root)!
}
function overrideComponent(
  source: DesignDocument,
  n: DesignNode,
  path: string,
  fields: Record<string, unknown>,
) {
  if (typeof fields.swapComponent === 'string') return fields.swapComponent
  if (!n.instance) return undefined
  if (path === '$root') return n.instance.componentId
  // A copied generated nested root has lifted relative override paths. Its
  // source document still stores those descendants under the outer owner.
  const origin = source.nodes[n.id]?.instanceOrigin
  const materialized = Object.values(source.nodes).find(
    (node) =>
      (node.instanceOrigin?.owner === n.id && node.instanceOrigin.key === path) ||
      (origin &&
        node.instanceOrigin?.owner === origin.owner &&
        node.instanceOrigin.key === `${origin.key}/${path}`),
  )
  if (materialized?.instance) return materialized.instance.componentId
  // Library/authored-only graphs need not have any generated descendants yet.
  // Follow template keys through nested instances, honoring ancestor swaps.
  let componentId = n.instance.componentId,
    instance = n.instance,
    prefix = ''
  const scopes = [{ prefix: '', instance }]
  for (const key of path.split('/')) {
    const values: Record<string, unknown> = { ...instance.propertyValues }
    for (const scope of [...scopes].reverse()) {
      const relative = prefix.slice(scope.prefix.length).replace(/^\//, '') || '$root'
      const overrides = scope.instance.overrides[relative]?.propertyValues
      if (overrides && typeof overrides === 'object') Object.assign(values, overrides)
    }
    const target = source.nodes[templateMap(source, componentId).get(key) || '']
    if (!target?.instance) return undefined
    const properties = effectiveComponentProperties(source, componentId)
    componentId = target.instance.componentId
    for (const [id, property] of Object.entries(properties)) {
      const value = values[id] ?? property.defaultValue
      if (
        property.kind === 'instance-swap' &&
        (property.targetKey === key || property.alsoTargets?.includes(key)) &&
        typeof value === 'string'
      )
        componentId = value
    }
    prefix = prefix ? `${prefix}/${key}` : key
    for (const scope of [...scopes].reverse()) {
      const relative = prefix.slice(scope.prefix.length).replace(/^\//, '')
      const swap = scope.instance.overrides[relative]?.swapComponent
      if (typeof swap === 'string') componentId = swap
    }
    instance = target.instance
    scopes.push({ prefix, instance })
  }
  return componentId
}
export function remapReferences(
  n: DesignNode,
  ids: Map<string, string>,
  source: DesignDocument,
  templateKeyPolicy: 'clone' | 'source' = 'clone',
) {
  const mapped = (id: string) => ids.get(id) || id
  const remapPaintSource = (paint: unknown) => {
    if (!paint || typeof paint !== 'object' || Array.isArray(paint)) return
    const sourceNodeId = (paint as { sourceNodeId?: unknown }).sourceNodeId
    if (typeof sourceNodeId === 'string') (paint as { sourceNodeId?: string }).sourceNodeId = mapped(sourceNodeId)
  }
  const remapPaints = (paints: unknown) => {
    if (!Array.isArray(paints)) return
    for (const paint of paints) remapPaintSource(paint)
  }
  const remapStrokes = (strokes: unknown) => {
    if (!Array.isArray(strokes)) return
    for (const stroke of strokes) {
      if (stroke && typeof stroke === 'object' && !Array.isArray(stroke)) remapPaintSource((stroke as { paint?: unknown }).paint)
    }
  }
  remapPaints(n.fills)
  remapStrokes(n.strokes)
  if (n.bindings?.[TEXT_PATH_SOURCE_BINDING]) n.bindings[TEXT_PATH_SOURCE_BINDING] = mapped(n.bindings[TEXT_PATH_SOURCE_BINDING])
  // Property values can be literal strings, including strings equal to a UUID.
  // Only instance-swap properties represent component references.
  const propertyCache = new Map<string, Record<string, ComponentProperty>>()
  const remapValues = (values: Record<string, unknown>, componentId: string | undefined) => {
    const cacheKey = componentId || ''
    let properties = propertyCache.get(cacheKey)
    if (!properties) {
      properties = effectiveComponentProperties(source, cacheKey)
      propertyCache.set(cacheKey, properties)
    }
    for (const [key, value] of Object.entries(values))
      if (properties[key]?.kind === 'instance-swap' && typeof value === 'string')
        values[key] = mapped(value)
  }
  if (n.component) {
    const oldRootId = source.nodes[n.id]
      ? n.id
      : [...ids].find(([, next]) => next === n.id)?.[0] ?? n.id
    const remapTemplateKey = (componentId: string, entry: string) => {
      let current = componentId
      return entry.split('/').map(segment => {
        if (!current) return segment
        const root = source.nodes[current]
        let found: DesignNode | undefined
        const stack = root && !root.instance ? [...root.children].reverse() : []
        while (stack.length) {
          const id = stack.pop() as string
          const candidate = source.nodes[id]
          if (!candidate) continue
          const key = candidate.componentKey || candidate.id
          if (key === segment || candidate.id === segment) { found = candidate; break }
          if (!candidate.instance) for (const child of [...candidate.children].reverse()) stack.push(child)
        }
        if (!found) { current = ''; return segment }
        const next = templateKeyPolicy === 'source'
          ? found.componentKey || found.id
          : found.componentKey || mapped(found.id)
        current = found.instance?.componentId || ''
        return next
      }).join('/')
    }
    if (n.component.exposedInstances)
      n.component.exposedInstances = n.component.exposedInstances.map(key => remapTemplateKey(oldRootId, key))
    if (n.component.disabledOverrides)
      n.component.disabledOverrides = n.component.disabledOverrides.map(key => remapTemplateKey(oldRootId, key))
  }
  if (n.instance) {
    const componentId = n.instance.componentId
    const overrideComponents = new Map<string, string | undefined>()
    // Resolve typed property values against the original swap graph before
    // remapping any ancestors. Paint, text and transform overrides need no lookup.
    for (const [path, fields] of Object.entries(n.instance.overrides)) {
      if (fields.propertyValues && typeof fields.propertyValues === 'object')
        overrideComponents.set(path, overrideComponent(source, n, path, fields))
    }
    remapValues(n.instance.propertyValues, componentId)
    const remapOverrideKey = (path: string) =>
      templateKeyPolicy === 'source' ? path : path.split('/').map(mapped).join('/')
    const remappedOverrides: typeof n.instance.overrides = {}
    for (const [path, fields] of Object.entries(n.instance.overrides)) {
      if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
        remapPaints((fields as { fills?: unknown }).fills)
        remapStrokes((fields as { strokes?: unknown }).strokes)
        const overrideBindings = (fields as { bindings?: Record<string, unknown> }).bindings
        if (overrideBindings && typeof overrideBindings[TEXT_PATH_SOURCE_BINDING] === 'string') {
          overrideBindings[TEXT_PATH_SOURCE_BINDING] = mapped(overrideBindings[TEXT_PATH_SOURCE_BINDING])
        }
      }
      if (fields.propertyValues && typeof fields.propertyValues === 'object') {
        const targetComponent = overrideComponents.get(path)
        remapValues(fields.propertyValues as Record<string, unknown>, targetComponent)
      }
      if (typeof fields.swapComponent === 'string')
        fields.swapComponent = mapped(fields.swapComponent)
      remappedOverrides[remapOverrideKey(path)] = fields
    }
    n.instance.overrides = remappedOverrides
    if (n.instance.slotContents) {
      const remappedSlots: Record<string, string[]> = {}
      for (const [slot, roots] of Object.entries(n.instance.slotContents)) {
        remappedSlots[remapOverrideKey(slot)] = roots.map(mapped)
      }
      n.instance.slotContents = remappedSlots
    }
    n.instance.componentId = mapped(componentId)
  }
  if (n.instanceOrigin) {
    n.instanceOrigin.owner = ids.get(n.instanceOrigin.owner) || n.instanceOrigin.owner
    n.instanceOrigin.source = ids.get(n.instanceOrigin.source) || n.instanceOrigin.source
  }
  if (n.component)
    for (const p of Object.values(n.component.properties)) {
      if (p.kind === 'instance-swap' && typeof p.defaultValue === 'string')
        p.defaultValue = ids.get(p.defaultValue) || p.defaultValue
      if (p.preferredValues) p.preferredValues = p.preferredValues.map(mapped)
    }
  if (n.componentSetProperties) {
    for (const p of Object.values(n.componentSetProperties)) {
      if (p.kind === 'instance-swap' && typeof p.defaultValue === 'string')
        p.defaultValue = ids.get(p.defaultValue) || p.defaultValue
      if (p.preferredValues) p.preferredValues = p.preferredValues.map(mapped)
      if (p.variantTargets) {
        const remappedTargets: Record<string, string[]> = {}
        for (const [vid, keys] of Object.entries(p.variantTargets)) {
          remappedTargets[mapped(vid)] = [...keys]
        }
        p.variantTargets = remappedTargets
      }
      if (p.variantValues) {
        const remappedValues: Record<string, string | boolean> = {}
        for (const [vid, value] of Object.entries(p.variantValues)) {
          remappedValues[mapped(vid)] =
            p.kind === 'instance-swap' && typeof value === 'string' ? mapped(value) : value
        }
        p.variantValues = remappedValues
      }
    }
  }
}
const VARIANT_COPY = {
  'zh-CN': { setSuffix: '组件集', axis: '状态', initial: '默认', variantPrefix: '变体 ' },
  en: { setSuffix: 'Component set', axis: 'State', initial: 'Default', variantPrefix: 'Variant ' },
} as const
export function variantSet(
  d: DesignDocument,
  ids: string[],
  page: string,
  locale?: 'en' | 'zh-CN',
  destination?: { parentId?: string; index?: number; uiLocale?: 'en' | 'zh-CN' },
): string {
  const sketch = !!locale
  const uiLocale: 'en' | 'zh-CN' = destination?.uiLocale ?? locale ?? 'zh-CN'
  const copy = VARIANT_COPY[uiLocale]
  if (!ids.length || ids.some((id) => !d.nodes[id]?.component)) throw new Error('请选择主组件')
  const parents = allParents(d)
  const parent = destination?.parentId ?? parents.get(ids[0]) ?? page
  if (!destination?.parentId && ids.some((id) => (parents.get(id) || page) !== parent))
    throw new Error('组件必须位于同一容器')
  const parentNode = d.nodes[parent]
  const targetPage = d.pages.find((p) => p.id === parent)
  if (!parentNode && !targetPage) throw new Error('组件集父容器不存在')
  if (ids.some((id) => isEffectivelyLocked(d, id, parents)) || (parentNode && isEffectivelyLocked(d, parent, parents)))
    throw localizedRuntimeError('图层已锁定')
  if (parentNode?.componentSet && !destination?.parentId) return parent
  for (let at: string | undefined = parent; at && d.nodes[at]; at = parents.get(at)) {
    if (ids.includes(at)) throw new Error('组件集不能放入所选组件内部')
  }
  const list = parentNode?.children ?? targetPage?.children
  if (!list) throw new Error('组件集父容器不存在')
  const pm = worldMatrix(d, parent, parents),
    b = bounds(
      ids.flatMap((id) =>
        boxPoints({ x: 0, y: 0, width: d.nodes[id].width, height: d.nodes[id].height }).map((p) =>
          apply(worldMatrix(d, id, parents), p),
        ),
      ),
    ),
    left = sketch ? SKETCH_SECTION_PADDING : 24, top = sketch ? SKETCH_SECTION_PADDING : 48,
    set = node('section', 0, 0, b.width + 2 * left, b.height + top + left)
  const naming = sketch ? sketchVariantNames(ids.map(id => d.nodes[id].name), locale === 'en') : undefined
  const baseName = d.nodes[ids[0]].name.trim()
  set.name = naming?.name ?? (baseName ? `${baseName} ${copy.setSuffix}` : copy.setSuffix)
  set.fills = []
  set.componentSet = true
  set.transform = multiply(inverse(pm), translate(b.x - left, b.y - top))
  const existingInTarget = ids.map((id) => list.indexOf(id)).filter((index) => index >= 0)
  const defaultAt = existingInTarget.length ? Math.min(...existingInTarget) : list.length
  const requestedAt = destination?.index === undefined ? defaultAt : Math.max(0, Math.floor(destination.index))
  for (const id of ids) {
    const oldParent = parents.get(id) ?? page
    const oldList = d.nodes[oldParent]?.children ?? d.pages.find((p) => p.id === oldParent)?.children
    const position = oldList?.indexOf(id) ?? -1
    if (oldList && position >= 0) oldList.splice(position, 1)
  }
  const wm = multiply(pm, set.transform)
  const at = Math.max(0, Math.min(list.length, requestedAt))
  const firstVariant = d.nodes[list[at]]
  const brokeSiblingChain = !!firstVariant && !firstVariant.mask && firstVariant.maskChain === 'break'
  if ((!parentNode && hasOpenSiblingMaskChain(d, list, at)) || brokeSiblingChain) {
    set.maskChain = 'break'
    ensureSchema4(d)
  }
  const invWm = inverse(wm)
  ids.forEach((id, i) => {
    d.nodes[id].transform = multiply(invWm, worldMatrix(d, id, parents))
    if (naming) d.nodes[id].name = Object.values(naming.properties[i]).join('/')
    d.nodes[id].component!.variants = naming?.properties[i] ?? { [copy.axis]: i === 0 ? copy.initial : `${copy.variantPrefix}${i + 1}` }
    if (!d.nodes[id].mask) delete d.nodes[id].maskChain
  })
  set.children = [...ids]
  d.nodes[set.id] = set
  list.splice(at, 0, set.id)
  // Resolve nested override targets before clearing member properties so
  // instance-swap properties on combined members remain visible to lookup.
  const overrideTargets = new Map<string, Map<string, string | undefined>>()
  for (const inst of Object.values(d.nodes)) {
    if (!inst.instance) continue
    const targets = new Map<string, string | undefined>()
    for (const [path, fields] of Object.entries(inst.instance.overrides)) {
      if (path === '$root' || !fields || typeof fields !== 'object' || Array.isArray(fields)) continue
      if (fields.propertyValues || fields.bindings) {
        targets.set(path, overrideComponent(d, inst, path, fields))
      }
    }
    if (targets.size) overrideTargets.set(inst.id, targets)
  }
  // Promote and unify any existing member component properties onto the component set (#3161).
  const hoisted: Record<string, ComponentProperty> = {}
  const propIdRemap = new Map<string, Map<string, string>>() // memberId -> (oldPropId -> setPropId)
  const keyByNameKind = new Map<string, string>()
  for (const id of ids) {
    const member = d.nodes[id]
    const ownProps = member.component?.properties
    if (!ownProps || !Object.keys(ownProps).length) continue
    stampKeys(d, id)
    const remap = new Map<string, string>()
    for (const [oldPropId, prop] of Object.entries(ownProps)) {
      const sig = `${prop.kind}\0${prop.name}`
      let setPropId = keyByNameKind.get(sig)
      if (!setPropId) {
        setPropId = Object.hasOwn(hoisted, oldPropId) ? uid() : oldPropId
        keyByNameKind.set(sig, setPropId)
        hoisted[setPropId] = {
          name: prop.name,
          kind: prop.kind,
          targetKey: prop.targetKey,
          ...(prop.preferredValues?.length ? { preferredValues: [...prop.preferredValues] } : {}),
          variantTargets: {},
          defaultValue: prop.defaultValue,
        }
      }
      if (!prop.unbound && prop.targetKey) {
        hoisted[setPropId].variantTargets![id] = [prop.targetKey, ...(prop.alsoTargets ?? [])]
      }
      if (prop.preferredValues?.length) {
        const merged = new Set([...(hoisted[setPropId].preferredValues ?? []), ...prop.preferredValues])
        hoisted[setPropId].preferredValues = [...merged]
      }
      remap.set(oldPropId, setPropId)
    }
    member.component!.properties = {}
    propIdRemap.set(id, remap)
  }
  if (Object.keys(hoisted).length) {
    set.componentSetProperties = hoisted
    // Remap direct and nested instances (propertyValues and componentOverrides.* bindings).
    remapUnifiedComponentPropertyReferences(d, propIdRemap, overrideTargets)
  }
  return set.id
}
export function addVariant(d: DesignDocument, id: string, page: string, locale?: 'en' | 'zh-CN', uiLocale?: 'en' | 'zh-CN') {
  const parents = allParents(d)
  if (!d.nodes[id]?.component || isEffectivelyLocked(d, id, parents)) throw localizedRuntimeError('图层已锁定')
  const sketch = !!locale
  const copy = VARIANT_COPY[uiLocale ?? locale ?? 'zh-CN']
  const setId = family(d, id, parents)?.id || variantSet(d, [id], page, locale, uiLocale ? { uiLocale } : undefined)
  stampKeys(d, id)
  const copyNode = cloneTree(d, id),
    n = d.nodes[copyNode],
    set = d.nodes[setId],
    axis = Object.keys(n.component!.variants)[0] || (sketch ? 'Property 1' : copy.axis)
  if (!n.mask) delete n.maskChain
  // Propagate set-level property target bindings from source variant `id` to cloned variant `copyNode`.
  if (set.componentSetProperties) {
    const copyTargets = templateMap(d, copyNode)
    for (const prop of Object.values(set.componentSetProperties)) {
      const srcKeys = prop.variantTargets?.[id]
      if (!srcKeys?.length) continue
      const matching = srcKeys.filter(k => copyTargets.has(k))
      if (matching.length) {
        prop.variantTargets = { ...prop.variantTargets, [copyNode]: matching }
      }
      if (prop.variantValues && Object.hasOwn(prop.variantValues, id)) {
        prop.variantValues = { ...prop.variantValues, [copyNode]: prop.variantValues[id] }
      }
    }
  }
  if (sketch) {
    if (!retainSketchVariantCopy(d,set,id,copyNode,page,locale==='en')) {
      const values = n.component!.variants
      const taken = new Set(variantMembers(d,set).map(child => d.nodes[child].component!.variants[axis]))
      values[axis] = nextSketchVariantValue(values[axis] || 'Value 1', taken)
      n.name = Object.values(values).join('/')
    }
    const section = d.nodes[allParents(d).get(id) ?? setId] ?? set
    section.children.push(copyNode)
    tileSketchSection(d, section.id, [copyNode])
    return copyNode
  }
  let index = set.children.length + 1
  while (variantMembers(d,set).some((memberId) => d.nodes[memberId].component!.variants[axis] === `${copy.variantPrefix}${index}`))
    index++
  n.component!.variants[axis] = `${copy.variantPrefix}${index}`
  n.name = `${d.nodes[id].name} / ${copy.variantPrefix}${index}`
  const siblings = variantMembers(d, set).filter(memberId => d.nodes[memberId]?.component)
  const maxRight = siblings.length
    ? Math.max(...siblings.map(memberId => d.nodes[memberId].transform[4] + d.nodes[memberId].width))
    : n.transform[4] + n.width
  const maxBottom = siblings.length
    ? Math.max(...siblings.map(memberId => d.nodes[memberId].transform[5] + d.nodes[memberId].height))
    : n.transform[5] + n.height
  const vertical = set.layout?.mode === 'vertical'
  if (vertical) {
    n.transform[4] = d.nodes[id].transform[4]
    n.transform[5] = maxBottom + 32
  } else {
    n.transform[4] = maxRight + 32
    n.transform[5] = d.nodes[id].transform[5]
  }
  set.width = Math.max(set.width, n.transform[4] + n.width + 24)
  if (vertical) set.height = Math.max(set.height, n.transform[5] + n.height + 24)
  else set.height = Math.max(set.height, maxBottom + 24)
  set.children.push(copyNode)
  return copyNode
}
/** A copied variant member stays a main component inside its owning set. Give it
 * a unique variant combination/name and carry set-property target bindings so
 * the document remains valid and the copy resolves set-level properties. */
export function adoptDuplicatedVariant(d: DesignDocument, setId: string, sourceId: string, copyId: string) {
  const set = d.nodes[setId], source = d.nodes[sourceId], copy = d.nodes[copyId]
  if (!set?.componentSet || !source?.component || !copy?.component) return
  const variants = copy.component.variants
  const axes = Object.keys(variants)
  if (axes.length) {
    const axis = axes[0]
    const members = variantMembers(d, set).filter(id => id !== copyId)
    const taken = new Set<string>()
    for (const id of members) {
      const value = d.nodes[id]?.component?.variants[axis]
      if (typeof value === 'string') taken.add(value)
    }
    let index = 2
    while (taken.has(`变体 ${index}`)) index++
    const value = `变体 ${index}`
    variants[axis] = value
    copy.name = `${source.name.slice(0, 200 - value.length - 3)} / ${value}`
  }
  if (set.componentSetProperties) {
    const targets = templateMap(d, copyId)
    const setProps = cloneValue(set.componentSetProperties)
    let changed = false
    for (const prop of Object.values(setProps)) {
      const srcKeys = prop.variantTargets?.[sourceId]
      if (!srcKeys?.length) continue
      const matching = srcKeys.filter(key => targets.has(key))
      if (!matching.length) continue
      prop.variantTargets = { ...prop.variantTargets, [copyId]: matching }
      if (prop.variantValues && Object.hasOwn(prop.variantValues, sourceId))
        prop.variantValues = { ...prop.variantValues, [copyId]: prop.variantValues[sourceId] }
      changed = true
    }
    if (changed) d.nodes[setId] = { ...set, componentSetProperties: setProps }
  }
}
export function switchVariant(d: DesignDocument, instanceId: string, axis: string, value: string,
  sketch?: 'en' | 'zh-CN', keepSize?: boolean) {
  const n = d.nodes[instanceId],
    source = d.nodes[n.instance?.componentId || ''],
    set = source && family(d, source.id)
  if (!set) throw new Error('实例没有组件集')
  const candidates = variantMembers(d,set).filter((id) => d.nodes[id].component!.variants[axis] === value)
  if (!candidates.length) throw new Error('没有对应的变体')
  const props = source.component!.variants
  const score = (id: string) =>
    Object.entries(props).filter(
      ([key, v]) => key !== axis && d.nodes[id].component!.variants[key] === v,
    ).length
  candidates.sort((a, b) => score(b) - score(a))
  // A variant is a component replacement. Sketch's preserve-size preference
  // must apply to it exactly like the component dropdown (#2623).
  swapInstance(d, instanceId, candidates[0], sketch, keepSize)
  // An explicit manual choice overrides a variable binding on that same axis.
  eraseVariantAxisBinding(d, instanceId, axis)
}
export function instanceReferences(doc: DesignDocument, n: DesignNode, parents?: ParentMap): string[] {
  if (!n.instance) return []
  const refs = new Set([n.instance.componentId])
  const add = (v: unknown) => {
    if (typeof v === 'string' && doc.nodes[v]?.component) refs.add(v)
  }
  const addValues = (values: Record<string, unknown>, componentId: string | undefined) => {
    const properties = componentId ? effectiveComponentProperties(doc, componentId, parents) : {}
    for (const [id, value] of Object.entries(values))
      if (properties[id]?.kind === 'instance-swap') add(value)
  }
  addValues(n.instance.propertyValues || {}, n.instance.componentId)
  for (const [path, fields] of Object.entries(n.instance.overrides || {})) {
    add(fields.swapComponent)
    if (fields.propertyValues && typeof fields.propertyValues === 'object')
      addValues(
        fields.propertyValues as Record<string, unknown>,
        overrideComponent(doc, n, path, fields),
      )
  }
  return [...refs]
}
/** Import the complete authored component closure once per paste, sharing one
 * resource map with the selected layers. Existing cross-document IDs never
 * establish component identity, even when their visible fields happen to match. */
function importDependencies(
  d: DesignDocument,
  source: DesignDocument,
  nodes: DesignNode[],
  copiedIds: Map<string, string>,
  componentIds: string[],
) {
  const needed = new Set<string>(),
    parents = allParents(source),
    sameDocument = d.id === source.id,
    copiedComponents = new Set(nodes.filter((n) => n.component).map((n) => n.id))
  const componentRoot = (id: string) => {
    const owner = variantOwner(source, id, parents)
    return owner?.componentSet ? owner.id : id
  }
  const references = (n: DesignNode) => [
    ...instanceReferences(source, n),
    ...Object.values(n.component?.properties || {})
      .filter((p) => p.kind === 'instance-swap')
      .map((p) => String(p.defaultValue)),
    ...Object.values(n.componentSetProperties || {})
      .filter((p) => p.kind === 'instance-swap')
      .map((p) => String(p.defaultValue)),
  ]
  const pending: string[] = []
  const existingMatches = new Map<string, string>()
  const findExistingLibraryMaster = (id: string): string | undefined => {
    const node = source.nodes[id]
    if (!node?.component) return undefined
    const keys = [node.componentKey, id].filter((value): value is string => typeof value === 'string' && !!value)
    for (const library of Object.values(d.designSystem?.libraries ?? {})) {
      for (const key of keys) {
        const local = library.nodeMap[key]
        if (local && d.nodes[local]?.component) return local
      }
    }
    // An older packet may carry the remote identity only in the foreign
    // symbol metadata; match it against installed library component keys too.
    const metadata = source.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined
    const bindings = node.bindings ?? metadata?.[id]?.bindings
    const symbol = bindings?.symbolID?.toUpperCase()
    if (symbol) {
      for (const library of Object.values(d.designSystem?.libraries ?? {})) {
        for (const local of Object.values(library.nodeMap)) {
          const candidate = d.nodes[local]
          if (!candidate?.component) continue
          const candidateMeta = d.designSystem?.sketchContainers?.nodeMetadata as
            Record<string, { bindings?: Record<string, string> }> | undefined
          const candidateSymbol = (candidate.bindings ?? candidateMeta?.[local]?.bindings)?.symbolID?.toUpperCase()
          if (candidateSymbol === symbol) return local
        }
      }
    }
    return undefined
  }
  const requireComponent = (id: string) => {
    if (copiedIds.has(id) && copiedComponents.has(id)) return
    if (sameDocument && d.nodes[id]?.component) return
    if (!source.nodes[id]?.component) throw new Error('剪贴板缺少组件定义')
    const existing = existingMatches.get(id) ?? findExistingLibraryMaster(id)
    if (existing) {
      existingMatches.set(id, existing)
      return
    }
    pending.push(componentRoot(id))
  }
  componentIds.forEach(requireComponent)
  nodes.flatMap(references).forEach(requireComponent)
  while (pending.length) {
    const id = pending.pop()!
    if (needed.has(id)) continue
    const n = source.nodes[id]
    if (!n) throw new Error('剪贴板缺少组件定义')
    // Instance descendants are regenerated from authored definitions by the kernel.
    if (n.instanceOrigin) continue
    needed.add(id)
    pending.push(...n.children)
    references(n).forEach(requireComponent)
  }
  const definitionIds = new Map<string, string>(existingMatches),
    reserved = new Set([
      ...Object.keys(d.nodes),
      ...d.pages.map((p) => p.id),
      ...Object.keys(source.nodes),
      ...copiedIds.values(),
    ])
  for (const id of needed) {
    let local = id
    if (d.nodes[id] || d.pages.some((p) => p.id === id) || copiedIds.has(id)) {
      do {
        local = uid()
      } while (reserved.has(local))
    }
    reserved.add(local)
    definitionIds.set(id, local)
  }
  const nodeIds = new Map([...copiedIds, ...definitionIds]),
    importedNodes = [...needed].map((id) => source.nodes[id]),
    designSystem = importDesignDependencies(d, source, [...nodes, ...importedNodes], nodeIds)
  const fontNodes = [...nodes, ...importedNodes].flatMap((n) => [
    n,
    ...Object.values(n.instance?.overrides || {}).map((fields) => ({
      ...n,
      textStyle: (fields.textStyle ?? undefined) as DesignNode['textStyle'],
      textRuns: (fields.textRuns ?? undefined) as DesignNode['textRuns'],
    })),
  ])
  importFonts(d, { ...source, fonts: cloneValue(source.fonts) }, fontNodes)
  if (!needed.size) return { nodeIds, designSystem }
  let page = findComponentPage(d)
  if (!page) {
    const { locale, uiMode } = interfacePreference.getSnapshot()
    page = { id: uid(), name: newComponentPageName(locale, uiMode), children: [], background: '#eeeff3' }
    d.pages.push(page)
  }
  for (const id of needed) {
    if (existingMatches.has(id)) continue
    const n = cloneValue(source.nodes[id])
    remapReferences(n, nodeIds, source, 'source')
    remapDesignDependencies(n, designSystem)
    n.id = definitionIds.get(id)!
    n.children = n.children
      .filter((child) => needed.has(child))
      .map((child) => definitionIds.get(child)!)
    // Template keys remain source identities across collision remapping.
    n.componentKey ??= id
    d.nodes[n.id] = n
    copySketchNodeMetadata(source, source.nodes[id], d, n)
    const parent = parents.get(id)
    if (!parent || !needed.has(parent)) page.children.push(n.id)
  }
  return { nodeIds, designSystem }
}
export function importClipboardDependencies(
  d: DesignDocument,
  source: DesignDocument,
  nodes: DesignNode[],
  copiedIds: Map<string, string>,
) {
  return importDependencies(d, source, nodes, copiedIds, [])
}
export function importDefinitions(d: DesignDocument, source: DesignDocument, componentId: string) {
  const { nodeIds } = importDependencies(d, source, [], new Map(), [componentId])
  return nodeIds.get(componentId) || componentId
}

/** Find the deepest unlocked frame/section on `pageId` containing world point `p`.
 * Uses exact local inverse hit-testing for rotated frames, traverses groups so
 * frames inside groups can receive drops, and blocks drop penetration through
 * any hit locked container (#6523). */
export function findComponentDropHost(d: DesignDocument, pageId: string, p: Point): string | undefined {
  const page = d.pages.find(pg => pg.id === pageId)
  if (!page) return undefined
  const parents = allParents(d)
  type DropHit = { kind: 'host'; id: string } | { kind: 'blocked' }
  const hitContainer = (node: DesignNode): boolean => {
    const world = worldMatrix(d, node.id, parents)
    const det = world[0] * world[3] - world[1] * world[2]
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return false
    const local = apply(inverse(world), p)
    return Number.isFinite(local.x) && Number.isFinite(local.y) &&
      local.x >= 0 && local.x <= node.width && local.y >= 0 && local.y <= node.height
  }
  const findHost = (ids: readonly string[], parentLocked: boolean): DropHit | undefined => {
    for (let i = ids.length - 1; i >= 0; i--) {
      const child = d.nodes[ids[i]]
      if (!child || !child.visible) continue
      const locked = parentLocked || !!child.locked
      if (child.kind === 'group' && !child.instance && !child.component && !child.componentSet && !child.booleanOperation) {
        const nested = findHost(child.children, locked)
        if (nested) return nested
        continue
      }
      if (child.kind !== 'frame' && child.kind !== 'section') continue
      const inside = hitContainer(child)
      if (inside) {
        if (locked) return { kind: 'blocked' }
        if (child.instance || child.component || child.componentSet) continue
        return findHost(child.children, false) ?? { kind: 'host', id: child.id }
      }
      if (!child.clip && !child.instance && !child.component && !child.componentSet) {
        const nested = findHost(child.children, locked)
        if (nested) return nested
      }
    }
    return undefined
  }
  const result = findHost(page.children, false)
  return result?.kind === 'host' ? result.id : undefined
}
