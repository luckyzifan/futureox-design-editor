import type { AutomationExtension } from '../../automation'
import { flattenEditableNetworks } from '../../commands/flatten-command'
import { allParents } from '../../geometry'
import { isEffectivelyLocked } from '../../layer-lock'
import {
  componentPropertyReferencesForNode,
  removeComponentPropertyBinding,
} from '../../component-property-variables'
import { node as createNode, uid, type ComponentProperty, type DesignDocument } from '../../model'
import {
  createProtectedNodeScope,
  isProtectedPage,
  protectedNodeReason,
  type ProtectedNodeScope,
} from '../../protected-node'
import { prunePrototypeReferences } from '../../prototype'
import { PluginApiError } from './errors'

const id = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new PluginApiError('invalid_value', `${label} must be a node id`)
  return value
}

function assertEditablePage(document: DesignDocument, pageId: string) {
  if (isProtectedPage(document, pageId)) {
    throw new PluginApiError('protected_page', 'Cannot modify a protected or read-only page')
  }
}

function assertEditableTarget(document: DesignDocument, nodeId: string, scope: ProtectedNodeScope) {
  const reason = protectedNodeReason(document, nodeId, scope)
  if (reason === 'library') {
    throw new PluginApiError('protected_page', 'Cannot modify a read-only external library layer')
  }
  if (reason === 'page') {
    throw new PluginApiError('protected_page', 'Cannot modify a layer on a protected or read-only page')
  }
  if (reason === 'cycle') {
    throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
  }
  if (isEffectivelyLocked(document, nodeId, scope.parents)) {
    throw new PluginApiError('locked_node', 'Cannot modify a locked layer')
  }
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
    assertEditablePage(document, page.id)
    if (Object.hasOwn(document.nodes, setId) || document.pages.some(candidate => candidate.id === setId)) {
      throw new PluginApiError('invalid_value', `Component set id ${setId} already exists`)
    }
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
    const target = document.nodes[componentId]
    if (!target) throw new PluginApiError('not_found', 'Component does not exist')
    if (!target.componentSet && !target.component) {
      throw new PluginApiError('invalid_kind', 'Node is not a component or component set')
    }
    if (target.instanceOrigin) {
      throw new PluginApiError('instance_structure', 'Cannot modify component properties on generated instance internals')
    }
    const scope = createProtectedNodeScope(document)
    assertEditableTarget(document, componentId, scope)
    if (params.action === 'add') {
      const owner = propertyOwner(document, componentId)
      const name = typeof params.name === 'string' ? params.name.trim() : ''
      if (!name || name.length > 128) throw new PluginApiError('invalid_value', 'Component property name must be 1–128 characters')
      if (Object.values(owner.props).some(property => property.name === name))
        throw new PluginApiError('invalid_value', 'A component property with that name already exists')
      const kind = propertyKind(params.propertyType)
      const rawDefault = params.defaultValue
      if (kind === 'boolean' && rawDefault !== undefined && typeof rawDefault !== 'boolean') {
        throw new PluginApiError('invalid_value', 'Boolean component property defaultValue must be a boolean')
      }
      const defaultValue: string | boolean = kind === 'boolean'
        ? (typeof rawDefault === 'boolean' ? rawDefault : false)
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
      let nextName: string | undefined
      if (Object.hasOwn(value, 'name') && value.name !== undefined) {
        if (typeof value.name !== 'string') {
          throw new PluginApiError('invalid_value', 'Component property name must be 1–128 characters')
        }
        const candidateName = value.name.trim()
        if (!candidateName || candidateName.length > 128) {
          throw new PluginApiError('invalid_value', 'Component property name must be 1–128 characters')
        }
        if (Object.entries(found.props).some(([key, property]) => key !== found.propertyId && property.name === candidateName))
          throw new PluginApiError('invalid_value', 'A component property with that name already exists')
        nextName = candidateName
      }
      let hasDefault = false
      let nextDefault: string | boolean = ''
      if (Object.hasOwn(value, 'defaultValue')) {
        hasDefault = true
        if (found.property.kind === 'boolean') {
          if (typeof value.defaultValue !== 'boolean') {
            throw new PluginApiError('invalid_value', 'Boolean component property defaultValue must be a boolean')
          }
          nextDefault = value.defaultValue
        } else {
          nextDefault = String(value.defaultValue ?? '')
        }
        if (found.property.kind === 'instance-swap' && typeof nextDefault === 'string' && nextDefault && !document.nodes[nextDefault]?.component)
          throw new PluginApiError('invalid_value', 'Instance swap property default must be a component id')
      }
      if (nextName !== undefined) found.property.name = nextName
      if (hasDefault) found.property.defaultValue = nextDefault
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
        removeComponentPropertyBinding(instance, found.propertyId)
      }
      return null
    }
    throw new PluginApiError('invalid_value', 'Unknown component property action')
  },
}

export function figmaComponentPropertyReferencesView(document: DesignDocument, nodeId: string) {
  return componentPropertyReferencesForNode(document, nodeId)
}

export const figmaComponentPropertyReferencesExtension: AutomationExtension = {
  name: 'plugin.figma.componentPropertyReferences',
  description: 'Attach or detach component property references on a component sublayer.',
  mutates: true,
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      nodeId: { type: 'string', minLength: 1, maxLength: 128 },
      references: {},
    },
    required: ['nodeId', 'references'],
  },
  execute(document, params) {
    const nodeId = id(params.nodeId, 'nodeId')
    const node = document.nodes[nodeId]
    if (!node) throw new PluginApiError('not_found', 'Component sublayer does not exist')
    const parents = allParents(document)
    const scope = createProtectedNodeScope(document, parents)
    assertEditableTarget(document, nodeId, scope)
    if (node.instanceOrigin) {
      throw new PluginApiError('instance_structure', 'Cannot modify componentPropertyReferences on generated instance internals')
    }
    let ownerId = parents.get(nodeId)
    while (ownerId && !document.nodes[ownerId]?.component) ownerId = parents.get(ownerId)
    if (!ownerId) throw new PluginApiError('invalid_kind', 'componentPropertyReferences requires a component sublayer')
    const owner = document.nodes[ownerId]
    if (!owner?.component) throw new PluginApiError('invalid_kind', 'componentPropertyReferences requires a component sublayer')
    assertEditableTarget(document, ownerId, scope)
    let setId = parents.get(ownerId)
    while (setId && !document.nodes[setId]?.componentSet) setId = parents.get(setId)
    const set = setId ? document.nodes[setId] : undefined
    if (setId) assertEditableTarget(document, setId, scope)
    const raw = params.references
    if (raw !== null && (typeof raw !== 'object' || Array.isArray(raw)))
      throw new PluginApiError('invalid_value', 'componentPropertyReferences must be an object or null')
    const wanted = raw === null ? {} : raw as Record<string, unknown>
    const fieldKinds: Record<string, ComponentProperty['kind']> = {
      characters: 'text', visible: 'boolean', mainComponent: 'instance-swap',
    }
    for (const field of Object.keys(wanted))
      if (!Object.hasOwn(fieldKinds, field))
        throw new PluginApiError('unsupported_api', `componentPropertyReferences.${field} is not available`)
    const ownerProps = owner.component.properties
    const setProps = set?.componentSetProperties
    const targetKey = node.componentKey || node.id
    const findProperty = (wantedName: string) => {
      for (const [map, isSet] of [[ownerProps, false], [setProps, true]] as const) {
        if (!map) continue
        for (const [propertyId, property] of Object.entries(map)) {
          if (wantedName === propertyId || wantedName === property.name || wantedName === publicPropertyKey(propertyId, property))
            return { propId: propertyId, property, isSet }
        }
      }
      return undefined
    }
    // Phase 1: validate every reference before mutating any binding (atomic commit).
    const planned: Array<{
      kind: ComponentProperty['kind']
      found?: { propId: string; property: ComponentProperty; isSet: boolean }
    }> = []
    for (const [field, kind] of Object.entries(fieldKinds)) {
      const value = wanted[field]
      if (value === undefined || value === null || value === '') {
        planned.push({ kind })
        continue
      }
      if (typeof value !== 'string')
        throw new PluginApiError('invalid_value', `componentPropertyReferences.${field} must be a property name or null`)
      if (field === 'characters' && node.kind !== 'text')
        throw new PluginApiError('invalid_kind', 'characters references require a text layer')
      if (field === 'mainComponent' && !node.instance)
        throw new PluginApiError('invalid_kind', 'mainComponent references require an instance layer')
      const found = findProperty(value)
      if (!found) throw new PluginApiError('not_found', `Component property ${value} does not exist`)
      if (found.property.kind !== kind)
        throw new PluginApiError('invalid_value', `Component property ${found.property.name} does not match ${field}`)
      planned.push({ kind, found })
    }
    const detach = (kind: ComponentProperty['kind']) => {
      for (const [map, isSet] of [[ownerProps, false], [setProps, true]] as const) {
        if (!map) continue
        for (const property of Object.values(map)) {
          if (property.kind !== kind) continue
          if (property.targetKey === targetKey || property.targetKey === node.id) {
            const rest = (property.alsoTargets ?? []).filter(key => key !== targetKey && key !== node.id)
            property.targetKey = rest.shift() ?? ''
            if (rest.length) property.alsoTargets = rest
            else delete property.alsoTargets
          } else if (property.alsoTargets?.length) {
            const rest = property.alsoTargets.filter(key => key !== targetKey && key !== node.id)
            if (rest.length) property.alsoTargets = rest
            else delete property.alsoTargets
          }
          if (isSet && property.variantTargets?.[ownerId]) {
            const rest = property.variantTargets[ownerId].filter(key => key !== targetKey && key !== node.id)
            if (rest.length) property.variantTargets[ownerId] = rest
            else delete property.variantTargets[ownerId]
            if (!Object.keys(property.variantTargets).length) delete property.variantTargets
            if (!property.targetKey) {
              const remaining = Object.values(property.variantTargets ?? {}).flat()
              if (remaining.length) property.targetKey = remaining[0]
            }
          }
          if (!property.targetKey && !property.alsoTargets?.length &&
              !Object.values(property.variantTargets ?? {}).some(list => list.length)) {
            property.unbound = true
          }
        }
      }
    }
    // Phase 2: apply all validated detach/attach updates.
    for (const { kind, found } of planned) {
      detach(kind)
      if (!found) continue
      if (found.isSet) {
        const targets = (found.property.variantTargets ??= {})
        const list = targets[ownerId] ?? []
        if (!list.includes(targetKey)) targets[ownerId] = [...list, targetKey]
        if (!found.property.targetKey) found.property.targetKey = targetKey
        delete found.property.unbound
      } else {
        if (!found.property.targetKey) found.property.targetKey = targetKey
        else if (found.property.targetKey !== targetKey) {
          const also = found.property.alsoTargets ?? []
          if (!also.includes(targetKey)) found.property.alsoTargets = [...also, targetKey]
        }
        delete found.property.unbound
      }
    }
    return null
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
    if (new Set(selected).size !== selected.length) {
      throw new PluginApiError('invalid_value', 'flatten requires unique node ids')
    }
    const parentId = id(params.parentId, 'parentId')
    const parents = allParents(document)
    const scope = createProtectedNodeScope(document, parents)
    const parentNode = document.nodes[parentId]
    const page = document.pages.find(candidate => candidate.id === parentId)
    const siblings = parentNode?.children ?? page?.children
    if (!siblings) throw new PluginApiError('not_found', 'Flatten parent does not exist')
    let explicitIndex: number | undefined
    if (params.index !== undefined) {
      if (
        typeof params.index !== 'number' ||
        !Number.isInteger(params.index) ||
        params.index < 0 ||
        params.index > siblings.length
      ) {
        throw new PluginApiError('invalid_value', `flatten index must be an integer from 0 to ${siblings.length}`)
      }
      explicitIndex = params.index
    }
    if (page) assertEditablePage(document, page.id)
    if (parentNode) {
      assertEditableTarget(document, parentId, scope)
      if (parentNode.instanceOrigin) {
        throw new PluginApiError('instance_structure', 'Cannot flatten layers inside generated instance internals')
      }
    }
    const assertEditableSubtree = (rootId: string) => {
      const stack = [rootId]
      const seen = new Set<string>()
      while (stack.length) {
        const currentId = stack.pop()
        if (!currentId || seen.has(currentId)) continue
        seen.add(currentId)
        const current = document.nodes[currentId]
        if (!current) continue
        assertEditableTarget(document, currentId, scope)
        if (current.instanceOrigin) {
          throw new PluginApiError('instance_structure', 'Generated instance layers cannot be flattened')
        }
        if (current.children.length) stack.push(...current.children)
      }
    }
    for (const nodeId of selected) {
      const node = document.nodes[nodeId]
      if (!node) throw new PluginApiError('not_found', 'Flatten node does not exist')
      assertEditableSubtree(nodeId)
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
    const beforeNodes = { ...document.nodes }
    if (parentNode) beforeNodes[parentId] = { ...parentNode, children: [...parentNode.children] }
    const beforeSnapshot: DesignDocument = {
      ...document,
      nodes: beforeNodes,
      pages: document.pages.map(candidate => ({ ...candidate, children: [...candidate.children] })),
    }
    const removeTree = (targetId: string) => {
      for (const child of [...(document.nodes[targetId]?.children ?? [])]) removeTree(child)
      delete document.nodes[targetId]
    }
    const position = explicitIndex === undefined
      ? Math.max(0, siblings.indexOf(ordered[0]))
      : explicitIndex
    document.nodes[vector.id] = vector
    siblings.splice(position, 0, vector.id)
    for (const nodeId of ordered) {
      const at = siblings.indexOf(nodeId)
      if (at >= 0) siblings.splice(at, 1)
      removeTree(nodeId)
    }
    prunePrototypeReferences(beforeSnapshot, document)
    context.createdIds.push(vector.id)
    return { id: vector.id }
  },
}

export const figmaPluginCompatExtensions: AutomationExtension[] = [
  figmaComponentSetExtension,
  figmaComponentPropertyExtension,
  figmaComponentPropertyReferencesExtension,
  figmaFlattenExtension,
]
