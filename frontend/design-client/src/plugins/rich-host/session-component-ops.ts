import { effectiveVariableModesForNode, variableValue as resolveVariableValue } from '../../design-system'
import { allParents, multiply, type ParentMap } from '../../geometry'
import { identity, type DesignDocument, type DesignNode, type Matrix } from '../../model'
import { effectiveVariantBindingMap, VARIANT_BINDING_PREFIX } from '../../variant-binding-paths'
import { PluginApiError } from './errors'
import { figmaType } from './node-type'
import { boolean, record, shortText } from './value-guards'

/** Resolve the owning ComponentSet for a component or variant, penetrating
 * ordinary grouping Sections inside a ComponentSet without crossing other
 * components or instances. */
export function owningComponentSet(
  doc: DesignDocument,
  componentId: string,
  parents: ParentMap = allParents(doc),
): DesignNode | undefined {
  const node = doc.nodes[componentId]
  if (!node) return undefined
  if (node.componentSet === true) return node
  let at = parents.get(componentId)
  const visited = new Set<string>()
  while (at && !visited.has(at)) {
    visited.add(at)
    const parent = doc.nodes[at]
    if (!parent) break
    if (parent.componentSet === true) return parent
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    at = parents.get(at)
  }
  return undefined
}

function componentSetVariants(
  doc: DesignDocument,
  set: DesignNode,
  nodeLimit?: number,
): Array<{ node: DesignNode; transform: Matrix }> {
  const out: Array<{ node: DesignNode; transform: Matrix }> = []
  const stack: Array<{ id: string; parentTransform: Matrix }> = set.children
    .map(id => ({ id, parentTransform: identity() }))
    .reverse()
  const visited = new Set<string>()
  while (stack.length) {
    const entry = stack.pop()
    if (!entry) continue
    if (visited.has(entry.id)) continue
    visited.add(entry.id)
    if (nodeLimit !== undefined && visited.size > nodeLimit) {
      throw new PluginApiError('plugin_limit', 'Component variant definitions exceed the plugin node limit')
    }
    const child = doc.nodes[entry.id]
    if (!child) continue
    const transform = multiply(entry.parentTransform, child.transform)
    if (child.kind === 'section' && !child.component && !child.componentSet && !child.instance && !child.instanceOrigin) {
      for (let i = child.children.length - 1; i >= 0; i--) {
        stack.push({ id: child.children[i], parentTransform: transform })
      }
      continue
    }
    if (child.component && figmaType(child) === 'COMPONENT') {
      out.push({ node: child, transform })
    }
  }
  return out
}

export type ComponentAutomationOp = { method: string; params: Record<string, unknown> }

const FONT_VALIDATION_DEFERRED_METHODS = new Set([
  'node.move', 'node.update', 'node.create', 'node.delete', 'selection.set', 'page.setCurrent',
  'component.instantiate', 'plugin.figma.group', 'plugin.sketch.createSymbolFromLayers', 'plugin.data.replace', 'font.import',
])

function textStyleFontIds(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const rec = value as Record<string, unknown>
  return [
    ...(typeof rec.fontId === 'string' ? [rec.fontId] : []),
    ...(Array.isArray(rec.fallbacks) ? rec.fallbacks.filter((id): id is string => typeof id === 'string') : []),
  ]
}

export function operationsNeedPendingFonts(
  ops: readonly { method: string; params?: Record<string, unknown> }[],
  doc: DesignDocument,
  pendingFontKeys: Iterable<string>,
  draftAppliedFontIds: ReadonlySet<string>,
): boolean {
  const unapplied = new Set([...pendingFontKeys].filter(id => !draftAppliedFontIds.has(id)))
  if (!unapplied.size) return false
  const referencesUnapplied = (value: unknown) => textStyleFontIds(value).some(id => unapplied.has(id))
  if (ops.some(op => {
    if (op.method === 'style.create') return op.params?.kind === 'text' && referencesUnapplied(op.params.value)
    if (op.method === 'style.update') return referencesUnapplied(op.params?.value)
    if (op.method === 'node.create' || op.method === 'node.update') {
      const patch = op.params?.patch
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false
      const node = patch as Record<string, unknown>
      // A text geometry getter can resolve the draft immediately after these
      // writes. Stage referenced faces first, rather than letting layout see
      // a font ID with no bytes until the final commit.
      return referencesUnapplied(node.textStyle) ||
        (Array.isArray(node.textRuns) && node.textRuns.some(referencesUnapplied))
    }
    return false
  })) return true
  const draftHasPendingTextStyle = Object.values(doc.designSystem?.styles ?? {})
    .some(style => style.kind === 'text' && referencesUnapplied(style.value))
  return draftHasPendingTextStyle && ops.some(op => !FONT_VALIDATION_DEFERRED_METHODS.has(op.method))
}

function resolvePluginVariableValue(
  system: NonNullable<DesignDocument['designSystem']>,
  variableId: string,
  modes: Record<string, string>,
): string | number | boolean {
  try {
    return resolveVariableValue(system, variableId, modes)
  } catch (error) {
    void error
    throw new PluginApiError('invalid_value', 'Variable value could not be resolved')
  }
}

export function readComponentPropertiesOp(doc: DesignDocument, body: Record<string, unknown>): Record<string, unknown> {
  const id = shortText(body.id, 'id', 80)
  const instance = doc.nodes[id]
  if (!instance?.instance) throw new PluginApiError('invalid_kind', 'componentProperties requires an instance')
  const component = doc.nodes[instance.instance.componentId]
  if (!component?.component) return {}
  const set = owningComponentSet(doc, component.id)
  const props = { ...(set?.componentSetProperties ?? {}), ...(component.component.properties ?? {}) }
  const out: Record<string, unknown> = Object.create(null)
  const rootBindings = instance.instance.overrides.$root?.bindings as Record<string, string> | undefined
  let effectiveModes: Record<string, string> | undefined
  for (const [propertyId, prop] of Object.entries(props)) {
    const type = prop.kind === 'text' ? 'TEXT' : prop.kind === 'boolean' ? 'BOOLEAN' : 'INSTANCE_SWAP'
    const literal = Object.hasOwn(instance.instance.propertyValues, propertyId)
      ? instance.instance.propertyValues[propertyId] : prop.defaultValue
    const path = `componentOverrides.${propertyId}`
    const variableId = instance.bindings?.[path] ?? rootBindings?.[path]
    const variable = variableId && doc.designSystem?.variables[variableId]
    const compatible = variable && ((prop.kind === 'text' && variable.kind === 'string') || (prop.kind === 'boolean' && variable.kind === 'boolean'))
    out[`${prop.name}#${propertyId}`] = compatible && variableId && doc.designSystem ? {
      type, value: resolvePluginVariableValue(doc.designSystem, variableId, (effectiveModes ??= effectiveVariableModesForNode(doc, id))),
      boundVariables: { value: { type: 'VARIABLE_ALIAS', id: variableId } },
    } : { type, value: literal }
  }
  if (set) {
    const variantBindings = effectiveVariantBindingMap(doc, instance)
    for (const [axis, value] of Object.entries(component.component.variants)) {
      const path = `${VARIANT_BINDING_PREFIX}${axis}`
      const variableId = variantBindings[path]
      const variable = variableId ? doc.designSystem?.variables[variableId] : undefined
      const compatible = !!variable && (variable.kind === 'string' || variable.kind === 'boolean' || variable.kind === 'number')
      out[axis] = compatible && variableId
        ? { type: 'VARIANT', value, boundVariables: { value: { type: 'VARIABLE_ALIAS', id: variableId } } }
        : { type: 'VARIANT', value }
    }
  }
  return out
}

export function readComponentPropertyDefinitionsOp(
  doc: DesignDocument,
  body: Record<string, unknown>,
  op: 'componentPropertyDefinitions' | 'variantGroupProperties',
  findNodesLimit: number,
): Record<string, unknown> {
  const id = shortText(body.id, 'id', 80)
  const component = doc.nodes[id]
  if (!component || (!component.component && !component.componentSet))
    throw new PluginApiError('invalid_kind', 'componentPropertyDefinitions requires a component or component set')
  const set = owningComponentSet(doc, component.id)
  const props = { ...(set?.componentSetProperties ?? {}), ...(component.component?.properties ?? {}) }
  const out: Record<string, unknown> = Object.create(null)
  if (op === 'variantGroupProperties' && !component.componentSet)
    throw new PluginApiError('invalid_kind', 'variantGroupProperties requires a component set')
  if (op === 'componentPropertyDefinitions') for (const [propertyId, prop] of Object.entries(props)) {
    out[`${prop.name}#${propertyId}`] = {
      type: prop.kind === 'text' ? 'TEXT' : prop.kind === 'boolean' ? 'BOOLEAN' : 'INSTANCE_SWAP',
      defaultValue: prop.defaultValue,
    }
  }
  if (component.componentSet) {
    const values = new Map<string, Set<string>>()
    let defaults: Record<string, string> = {}, top = Infinity, left = Infinity
    for (const { node: child, transform } of componentSetVariants(doc, component, findNodesLimit)) {
      if (!child.component) continue
      for (const [axis, value] of Object.entries(child.component.variants)) {
        let options = values.get(axis)
        if (!options) { options = new Set(); values.set(axis, options) }
        options.add(value)
      }
      // Match the existing defaultVariant rule: top-left in set coordinates.
      const [a, b, c, d, x, y] = transform
      const childLeft = x + Math.min(0, a * child.width) + Math.min(0, c * child.height)
      const childTop = y + Math.min(0, b * child.width) + Math.min(0, d * child.height)
      if (childTop < top || (childTop === top && childLeft < left)) {
        defaults = child.component.variants; top = childTop; left = childLeft
      }
    }
    for (const [axis, options] of values) {
      const variantOptions = [...options]
      out[axis] = op === 'variantGroupProperties' ? { values: variantOptions } : {
        type: 'VARIANT', defaultValue: Object.hasOwn(defaults, axis) ? defaults[axis] : variantOptions[0], variantOptions,
      }
    }
  }
  return out
}

export function planSetInstancePropertiesOps(doc: DesignDocument, body: Record<string, unknown>): ComponentAutomationOp[] {
  const id = shortText(body.id, 'id', 80)
  const properties = record(body.properties, 'properties')
  const instance = doc.nodes[id]
  if (!instance?.instance) throw new PluginApiError('invalid_kind', 'setProperties requires an instance')
  const component = doc.nodes[instance.instance.componentId]
  if (!component?.component) throw new PluginApiError('not_found', 'Instance component does not exist')
  const set = owningComponentSet(doc, component.id)
  const entries = Object.entries(properties)
  const axes = set ? component.component.variants : {}
  // Resolve all requested variant axes together. Sequential switches can select
  // a different intermediate variant and drop unspecified axis values.
  const variantEntries = entries.filter(([name]) => Object.hasOwn(axes, name))
  let target = component
  if (variantEntries.length) {
    if (!set) throw new PluginApiError('invalid_value', 'No variant matches the requested properties')
    const requested = { ...axes }
    for (const [name, value] of variantEntries)
      requested[name] = shortText(value, `properties.${name}`, 128)
    const match = componentSetVariants(doc, set).map(entry => entry.node).find(member => {
      const variants = member.component?.variants
      return Boolean(variants) && Object.keys(requested).length === Object.keys(variants ?? {}).length &&
        Object.entries(requested).every(([axis, value]) => variants !== undefined && Object.hasOwn(variants, axis) && variants[axis] === value)
    })
    if (!match) throw new PluginApiError('invalid_value', 'No variant matches the requested properties')
    target = match
  }
  const all = { ...(set?.componentSetProperties ?? {}), ...(target.component?.properties ?? {}) }
  const ops: ComponentAutomationOp[] = []
  const rootBindings = instance.instance.overrides.$root?.bindings as Record<string, string> | undefined
  const nextRootBindings = rootBindings ? { ...rootBindings } : null
  let rootBindingsChanged = false
  let effectiveModes: Record<string, string> | undefined
  if (variantEntries.length) {
    const variantBindings = effectiveVariantBindingMap(doc, instance)
    for (const [axis] of variantEntries) {
      const path = `${VARIANT_BINDING_PREFIX}${axis}`
      if (!Object.hasOwn(variantBindings, path)) continue
      if (nextRootBindings && Object.hasOwn(nextRootBindings, path)) {
        delete nextRootBindings[path]
        rootBindingsChanged = true
      }
      ops.push({ method: 'variable.unbind', params: { nodeId: id, path } })
    }
  }
  if (target.id !== component.id) ops.push({ method: 'component.swap', params: { nodeId: id, componentId: target.id } })
  for (const [rawKey, value] of entries) {
    if (Object.hasOwn(axes, rawKey)) continue
    const entry = Object.entries(all).find(([propertyId, prop]) =>
      rawKey === propertyId || rawKey === prop.name || rawKey === `${prop.name}#${propertyId}`)
    if (!entry) throw new PluginApiError('not_found', `Component property ${rawKey} does not exist`)
    const [propertyId, prop] = entry
    const path = `componentOverrides.${propertyId}`
    if (value && typeof value === 'object' && !Array.isArray(value) && (value as Record<string, unknown>).type === 'VARIABLE_ALIAS') {
      if (instance.instanceOrigin)
        throw new PluginApiError('unsupported_api', 'Variable aliases on nested component properties are not supported')
      const variableId = shortText((value as Record<string, unknown>).id, `properties.${rawKey}.id`, 128)
      const system = doc.designSystem
      const variable = system?.variables[variableId]
      if (!system || !variable || !((prop.kind === 'text' && variable.kind === 'string') || (prop.kind === 'boolean' && variable.kind === 'boolean')))
        throw new PluginApiError('invalid_value', 'Variable/property type mismatch')
      // Reuse the kernel's authored binding path. Set the current value
      // through the ordinary component op to remove stale child overrides;
      // the separate binding remains live across subsequent mode changes.
      const valueAtMode = resolvePluginVariableValue(system, variableId, (effectiveModes ??= effectiveVariableModesForNode(doc, id)))
      ops.push({ method: 'component.setProperty', params: { nodeId: id, propertyId, value: valueAtMode } })
      ops.push({ method: 'variable.bind', params: { nodeId: id, path, variableId } })
      if (nextRootBindings) {
        nextRootBindings[path] = variableId
        rootBindingsChanged = true
      }
      continue
    }
    if (nextRootBindings && Object.hasOwn(nextRootBindings, path)) {
      if (instance.instanceOrigin) throw new PluginApiError('unsupported_api', 'Variable alias removal on nested component properties is unsupported')
      delete nextRootBindings[path]; rootBindingsChanged = true
    }
    if (instance.bindings?.[path]) ops.push({ method: 'variable.unbind', params: { nodeId: id, path } })
    if (value === null) {
      if (prop.kind !== 'text' && prop.kind !== 'boolean')
        throw new PluginApiError('unsupported_api', 'Only TEXT and BOOLEAN component properties can unbind a variable')
      ops.push({ method: 'component.setProperty', params: { nodeId: id, propertyId, value: null } })
      continue
    }
    const typed = prop.kind === 'boolean' ? boolean(value, `properties.${rawKey}`)
      : prop.kind === 'instance-swap'
        ? shortText(value, `properties.${rawKey}`, 128)
        : shortText(value, `properties.${rawKey}`, 100_000)
    ops.push({ method: 'component.setProperty', params: { nodeId: id, propertyId, value: typed } })
  }
  if (rootBindingsChanged) ops.push({ method: 'component.setOverride', params: { nodeId: id, targetKey: '$root', values: { bindings: nextRootBindings } } })
  return ops
}
