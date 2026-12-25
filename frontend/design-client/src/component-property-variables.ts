import { effectiveVariableModesForNode, variableValue } from './design-system'
import { allParents } from './geometry'
import type { ComponentProperty, DesignDocument, DesignNode } from './model'

export type ComponentPropertyVariableAlias = { type: 'VARIABLE_ALIAS'; id: string }
export type ComponentPropertyBindingError = {
  code: 'invalid_value' | 'not_found' | 'unsupported_api'
  message: string
}

/** Per-instance component property bindings live beside node bindings using
 * the kernel's existing `componentOverrides.<propertyId>` path. */
export const COMPONENT_PROPERTY_BINDING_PREFIX = 'componentOverrides.'
export function componentPropertyBindingPath(propertyId: string): string {
  return `${COMPONENT_PROPERTY_BINDING_PREFIX}${propertyId}`
}

function bindingRecord(value: unknown): Record<string, string> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, string>
    : undefined
}

export function isComponentPropertyAliasObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (value as Record<string, unknown>).type === 'VARIABLE_ALIAS'
}

/** Parse a Figma VariableAlias. Returns undefined for non-alias values and
 * throws for malformed aliases so invalid ids never become plain literals. */
export function parseComponentPropertyVariableAlias(value: unknown): ComponentPropertyVariableAlias | undefined {
  if (!isComponentPropertyAliasObject(value)) return undefined
  const id = (value as Record<string, unknown>).id
  if (typeof id !== 'string' || !id.trim() || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id))
    throw new Error('VariableAlias.id must name a local variable')
  return { type: 'VARIABLE_ALIAS', id }
}

export function componentPropertyVariableError(
  document: DesignDocument,
  property: Pick<ComponentProperty, 'name' | 'kind'>,
  variableId: string,
): ComponentPropertyBindingError | undefined {
  const expected = property.kind === 'text' ? 'string' : property.kind === 'boolean' ? 'boolean' : undefined
  if (!expected) return {
    code: 'unsupported_api',
    message: `Component property ${property.name} does not support variables`,
  }
  const system = document.designSystem
  const variable = system?.variables?.[variableId]
  if (!variable) return { code: 'not_found', message: 'Variable does not exist' }
  if (!system?.collections?.[variable.collection])
    return { code: 'not_found', message: 'Variable collection does not exist' }
  if (variable.kind !== expected) return {
    code: 'invalid_value',
    message: `Component property ${property.name} requires a ${expected} variable`,
  }
  return undefined
}

/** Read the variable id bound to one instance property, including nested
 * instance override bindings and legacy root override bindings. */
export function componentPropertyBindingVariable(
  document: DesignDocument,
  instanceId: string,
  propertyId: string,
): string | undefined {
  const node = document.nodes[instanceId]
  if (!node?.instance) return undefined
  const path = componentPropertyBindingPath(propertyId)
  if (node.instanceOrigin) {
    const owner = document.nodes[node.instanceOrigin.owner]?.instance
    const nested = bindingRecord(owner?.overrides?.[node.instanceOrigin.key]?.bindings)?.[path]
    if (nested) return nested
  }
  const direct = bindingRecord(node.bindings)?.[path]
  if (direct) return direct
  return bindingRecord(node.instance.overrides?.$root?.bindings)?.[path]
}

/** Resolve a bound property value under the instance's effective variable modes. */
export function componentPropertyBoundValue(
  document: DesignDocument,
  instanceId: string,
  propertyId: string,
  property: Pick<ComponentProperty, 'name' | 'kind'>,
): { variableId: string; value: string | boolean } | undefined {
  const variableId = componentPropertyBindingVariable(document, instanceId, propertyId)
  if (!variableId) return undefined
  const error = componentPropertyVariableError(document, property, variableId)
  if (error) throw new Error(error.message)
  const system = document.designSystem
  const expected = property.kind === 'text' ? 'string' : 'boolean'
  const modes = effectiveVariableModesForNode(document, instanceId)
  const resolved = variableValue(system!, variableId, modes)
  if (expected === 'string' ? typeof resolved !== 'string' : typeof resolved !== 'boolean')
    throw new Error(`Component property ${property.name} requires a ${expected} variable value`)
  return { variableId, value: resolved as string | boolean }
}

/** Component-property references attached to a component sublayer. */
export function componentPropertyReferencesForNode(
  document: DesignDocument,
  nodeId: string,
): Record<string, string> | null {
  const node = document.nodes[nodeId]
  if (!node) return null
  const parents = allParents(document)
  let ownerId = parents.get(nodeId)
  while (ownerId && !document.nodes[ownerId]?.component) ownerId = parents.get(ownerId)
  if (!ownerId) return null
  const owner = document.nodes[ownerId]!
  let setId = parents.get(ownerId)
  while (setId && !document.nodes[setId]?.componentSet) setId = parents.get(setId)
  const set = setId ? document.nodes[setId] : undefined
  const props = { ...(set?.componentSetProperties ?? {}), ...(owner.component?.properties ?? {}) }
  const key = node.componentKey || node.id
  const out: Record<string, string> = {}
  for (const [propertyId, prop] of Object.entries(props)) {
    const targets = [prop.targetKey, ...(prop.alsoTargets ?? []), ...(prop.variantTargets?.[owner.id] ?? [])]
    if (!targets.includes(key) && !targets.includes(node.id)) continue
    const field = prop.kind === 'text' ? 'characters' : prop.kind === 'boolean' ? 'visible' : 'mainComponent'
    out[field] = `${prop.name}#${propertyId}`
  }
  return Object.keys(out).length ? out : null
}

export function removeComponentPropertyBinding(
  node: DesignNode,
  propertyId: string,
): void {
  if (!node.instance) return
  const path = componentPropertyBindingPath(propertyId)
  const removeFrom = (record: Record<string, unknown> | undefined) => {
    const bindings = bindingRecord(record?.bindings)
    if (!bindings || !Object.hasOwn(bindings, path)) return
    delete bindings[path]
    if (Object.keys(bindings).length) record!.bindings = bindings
    else delete record!.bindings
  }
  removeFrom(node)
  removeFrom(node.instance.overrides.$root)
  for (const fields of Object.values(node.instance.overrides)) {
    removeFrom(fields as Record<string, unknown>)
  }
}

/** Simultaneously remap component property IDs in a propertyValues record so
 * swapped or merged property IDs never clobber each other. */
export function remapPropertyValuesRecord(
  values: Record<string, unknown> | undefined,
  remap: ReadonlyMap<string, string>,
): boolean {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return false
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!remap.has(key)) next[key] = value
  }
  for (const [key, value] of Object.entries(values)) {
    const mapped = remap.get(key)
    if (mapped === undefined) continue
    if (mapped !== key) changed = true
    next[mapped] = value
  }
  if (!changed) return false
  for (const key of Object.keys(values)) delete values[key]
  Object.assign(values, next)
  return true
}

/** Simultaneously remap `componentOverrides.<oldId>` keys in a bindings record. */
export function remapComponentOverrideBindingsRecord(
  bindings: Record<string, string> | undefined,
  remap: ReadonlyMap<string, string>,
): boolean {
  const record = bindingRecord(bindings)
  if (!record) return false
  let changed = false
  const next: Record<string, string> = {}
  for (const [path, varId] of Object.entries(record)) {
    if (!path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)) {
      next[path] = varId
      continue
    }
    const propId = path.slice(COMPONENT_PROPERTY_BINDING_PREFIX.length)
    if (!remap.has(propId)) next[path] = varId
  }
  for (const [path, varId] of Object.entries(record)) {
    if (!path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)) continue
    const propId = path.slice(COMPONENT_PROPERTY_BINDING_PREFIX.length)
    const mapped = remap.get(propId)
    if (mapped === undefined) continue
    if (mapped !== propId) changed = true
    next[componentPropertyBindingPath(mapped)] = varId
  }
  if (!changed) return false
  for (const key of Object.keys(record)) delete record[key]
  Object.assign(record, next)
  return true
}

/** Remap direct and nested instance propertyValues and componentOverrides.*
 * bindings after member component properties are unified onto a component set. */
export function remapUnifiedComponentPropertyReferences(
  doc: DesignDocument,
  propIdRemap: ReadonlyMap<string, ReadonlyMap<string, string>>,
  overrideTargets: ReadonlyMap<string, ReadonlyMap<string, string | undefined>>,
): void {
  for (const inst of Object.values(doc.nodes)) {
    if (!inst.instance) continue
    const directRemap = propIdRemap.get(inst.instance.componentId)
    if (directRemap) {
      remapPropertyValuesRecord(inst.instance.propertyValues, directRemap)
      remapComponentOverrideBindingsRecord(inst.bindings, directRemap)
    }
    const targets = overrideTargets.get(inst.id)
    for (const [path, fields] of Object.entries(inst.instance.overrides)) {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
      const targetComponent = path === '$root' ? inst.instance.componentId : targets?.get(path)
      const remap = targetComponent ? propIdRemap.get(targetComponent) : undefined
      if (!remap) continue
      remapPropertyValuesRecord(
        (fields as { propertyValues?: Record<string, unknown> }).propertyValues,
        remap,
      )
      remapComponentOverrideBindingsRecord(
        (fields as { bindings?: Record<string, string> }).bindings,
        remap,
      )
    }
  }
}
