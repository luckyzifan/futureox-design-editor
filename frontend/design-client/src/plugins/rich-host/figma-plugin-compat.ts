import type { AutomationExtension } from '../../automation'
import { flattenEditableNetworks } from '../../commands/flatten-command'
import { allParents } from '../../geometry'
import { node as createNode, uid, type ComponentProperty, type DesignDocument } from '../../model'
import { PluginApiError } from './errors'

const id = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !value || value.length > 128) throw new PluginApiError('invalid_value', `${label} must be a node id`)
  return value
}

function propertyKind(value: unknown): ComponentProperty['kind'] {
  if (value === 'TEXT' || value === 'text') return 'text'
  if (value === 'BOOLEAN' || value === 'boolean') return 'boolean'
  if (value === 'INSTANCE_SWAP' || value === 'instance-swap') return 'instance-swap'
  throw new PluginApiError('unsupported_api', `Component property type ${String(value)} is not available`)
}

function publicPropertyKey(propertyId: string, property: ComponentProperty) {
  return `${property.name}#${propertyId}`
}

function propertyOwner(document: DesignDocument, componentId: string) {
  const target = document.nodes[componentId]
  if (!target) throw new PluginApiError('not_found', 'Component does not exist')
  if (target.componentSet) {
    return { target, props: (target.componentSetProperties ??= {}), set: true }
  }
  if (!target.component) throw new PluginApiError('invalid_kind', 'Node is not a component or component set')
  return { target, props: (target.component.properties ??= {}), set: false }
}

function findProperty(document: DesignDocument, componentId: string, name: unknown) {
  const owner = propertyOwner(document, componentId)
  const wanted = String(name)
  const entry = Object.entries(owner.props).find(([propertyId, property]) =>
    wanted === propertyId || wanted === property.name || wanted === publicPropertyKey(propertyId, property))
  if (!entry) throw new PluginApiError('not_found', `Component property ${wanted} does not exist`)
  return { ...owner, propertyId: entry[0], property: entry[1] }
}

export const figmaComponentSetExtension: AutomationExtension = {
  name: 'plugin.figma.createComponentSet',
  description: 'Create an empty authored component set on a page.',
  mutates: true,
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      parentId: { type: 'string', minLength: 1, maxLength: 80 },
    },
    required: ['id', 'parentId'],
  },
  execute(document, params, context) {
    const setId = id(params.id, 'id')
    const parentId = id(params.parentId, 'parentId')
    const page = document.pages.find(candidate => candidate.id === parentId)
    if (!page) throw new PluginApiError('not_found', 'Component set parent page does not exist')
    const set = createNode('section', 0, 0, 100, 100)
    set.id = setId
    set.name = 'Component Set'
    set.fills = []
    set.strokes = []
    set.componentSet = true
    document.nodes[setId] = set
    page.children.push(setId)
    context.createdIds.push(setId)
    return { id: setId }
  },
}

export const figmaComponentPropertyExtension: AutomationExtension = {
  name: 'plugin.figma.componentProperty',
  description: 'Add, edit, or delete a local component property.',
  mutates: true,
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['add', 'edit', 'delete'] },
      componentId: { type: 'string', minLength: 1, maxLength: 128 },
      name: { type: 'string', maxLength: 128 },
      propertyName: { type: 'string', maxLength: 256 },
      propertyType: { type: 'string', maxLength: 40 },
      defaultValue: {},
      value: {},
    },
    required: ['action', 'componentId'],
  },
  execute(document, params) {
    const componentId = id(params.componentId, 'componentId')
    if (params.action === 'add') {
      const owner = propertyOwner(document, componentId)
      const name = typeof params.name === 'string' ? params.name.trim() : ''
      if (!name || name.length > 128) throw new PluginApiError('invalid_value', 'Component property name must be 1–128 characters')
      if (Object.values(owner.props).some(property => property.name === name))
        throw new PluginApiError('invalid_value', 'A component property with that name already exists')
      const kind = propertyKind(params.propertyType)
      const rawDefault = params.defaultValue
      const defaultValue: string | boolean = kind === 'boolean'
        ? Boolean(rawDefault)
        : rawDefault == null ? '' : String(rawDefault)
      if (kind === 'instance-swap' && typeof defaultValue === 'string' && defaultValue && !document.nodes[defaultValue]?.component)
        throw new PluginApiError('invalid_value', 'Instance swap property default must be a component id')
      const propertyId = uid()
      owner.props[propertyId] = {
        name, kind, targetKey: '', unbound: true, defaultValue,
      }
      return { propertyName: publicPropertyKey(propertyId, owner.props[propertyId]) }
    }
    if (params.action === 'edit') {
      const found = findProperty(document, componentId, params.propertyName ?? params.name)
      const value = params.value && typeof params.value === 'object' && !Array.isArray(params.value)
        ? params.value as Record<string, unknown> : { name: params.value }
      if (typeof value.name === 'string' && value.name.trim()) {
        const nextName = value.name.trim().slice(0, 128)
        if (Object.entries(found.props).some(([key, property]) => key !== found.propertyId && property.name === nextName))
          throw new PluginApiError('invalid_value', 'A component property with that name already exists')
        found.property.name = nextName
      }
      if (Object.hasOwn(value, 'defaultValue')) {
        const next = found.property.kind === 'boolean' ? Boolean(value.defaultValue) : String(value.defaultValue ?? '')
        if (found.property.kind === 'instance-swap' && typeof next === 'string' && next && !document.nodes[next]?.component)
          throw new PluginApiError('invalid_value', 'Instance swap property default must be a component id')
        found.property.defaultValue = next
      }
      return { propertyName: publicPropertyKey(found.propertyId, found.property) }
    }
    if (params.action === 'delete') {
      const found = findProperty(document, componentId, params.propertyName ?? params.name)
      delete found.props[found.propertyId]
      for (const instance of Object.values(document.nodes)) {
        if (instance.instance?.propertyValues && Object.hasOwn(instance.instance.propertyValues, found.propertyId))
          delete instance.instance.propertyValues[found.propertyId]
        if (instance.instance?.overrides) {
          for (const fields of Object.values(instance.instance.overrides)) {
            const values = fields?.propertyValues as Record<string, unknown> | undefined
            if (values && Object.hasOwn(values, found.propertyId)) delete values[found.propertyId]
          }
        }
      }
      return null
    }
    throw new PluginApiError('invalid_value', 'Unknown component property action')
  },
}

export const figmaFlattenExtension: AutomationExtension = {
  name: 'plugin.figma.flatten',
  description: 'Flatten directly editable sibling layers into one vector while preserving authored contours.',
  mutates: true,
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      ids: { type: 'array', minItems: 1, maxItems: 256, items: { type: 'string', minLength: 1, maxLength: 128 } },
      parentId: { type: 'string', minLength: 1, maxLength: 128 },
      index: { type: 'integer', minimum: 0 },
    },
    required: ['ids', 'parentId'],
  },
  execute(document, params, context) {
    if (!Array.isArray(params.ids) || !params.ids.length) throw new PluginApiError('invalid_value', 'flatten needs at least one node')
    const selected = params.ids.map(value => id(value, 'node id'))
    const parentId = id(params.parentId, 'parentId')
    const parents = allParents(document)
    const parentNode = document.nodes[parentId]
    const page = document.pages.find(candidate => candidate.id === parentId)
    const siblings = parentNode?.children ?? page?.children
    if (!siblings) throw new PluginApiError('not_found', 'Flatten parent does not exist')
    for (const nodeId of selected) {
      const node = document.nodes[nodeId]
      if (!node) throw new PluginApiError('not_found', 'Flatten node does not exist')
      if (node.kind === 'slice' || node.instance || node.component || node.componentSet)
        throw new PluginApiError('unsupported_api', 'Slices, components, and instances cannot be flattened')
      if (parents.get(nodeId) !== parentId)
        throw new PluginApiError('invalid_value', 'Flatten requires nodes in the same parent')
    }
    const ordered = [...selected].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
    const named = document.nodes[ordered[ordered.length - 1]]
    const front = document.nodes[ordered[ordered.length - 1]]
    const flattened = flattenEditableNetworks(document, ordered, parentId, parents, named, front)
    if ('message' in flattened) throw new PluginApiError('invalid_value', flattened.message || 'Flatten produced no contours')
    const vector = flattened.vector
    const removeTree = (targetId: string) => {
      for (const child of [...(document.nodes[targetId]?.children ?? [])]) removeTree(child)
      delete document.nodes[targetId]
    }
    const position = params.index === undefined
      ? Math.max(0, siblings.indexOf(ordered[0]))
      : Math.min(siblings.length, Number(params.index))
    document.nodes[vector.id] = vector
    siblings.splice(position, 0, vector.id)
    for (const nodeId of ordered) {
      const at = siblings.indexOf(nodeId)
      if (at >= 0) siblings.splice(at, 1)
      removeTree(nodeId)
    }
    context.createdIds.push(vector.id)
    return { id: vector.id }
  },
}

export const figmaPluginCompatExtensions: AutomationExtension[] = [
  figmaComponentSetExtension,
  figmaComponentPropertyExtension,
  figmaFlattenExtension,
]
