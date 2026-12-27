import type { AutomationExtension } from '../../automation'
import { applySketchTextOverride, effectiveComponentProperties, instanceDescendantSource, variantSet as combineVariantSet } from '../../components'
import { duplicateGraph } from '../../duplicate-graph'
import { protectedPageIds, userPages } from '../../fig-document'
import { allParents } from '../../geometry'
import { clearNonLayoutSizing } from '../../layout-sizing'
import { node as createNode, uid, type DesignDocument, type DesignNode } from '../../model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from '../../protected-node'
import { canChangeSketchContainer } from '../../sketch-sections'
import { readSketchNodeBinding, setSketchNodeBinding, deleteSketchNodeBinding } from '../../sketch-node-bindings'
import { SKETCH_INACTIVE_SPECS, SKETCH_VARIANT_PROPERTIES, variantMembers, variantOwner } from '../../sketch-variants'
import { readVariantDraft } from '../../sketch-variant-draft'
import { migrateVariantAxisBindings, pruneVariantAxisBindings, type VariantAxisMigration } from '../../variant-binding-paths'
import { clearSketchTextOverrideBindings, listSketchInstanceOverrides } from './sketch-instance-overrides'
import { PluginApiError } from './errors'
import { boolean, record, shortText } from './value-guards'

type VariantPropertyInput = { name: string; values: string[] }
type CatalogValue = { do_objectID?: unknown; name?: unknown }
type CatalogProperty = { do_objectID?: unknown; name?: unknown; values?: unknown }

const IDENTIFIER_NAME = /^(?:__proto__|constructor|prototype)$/
const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 128 && !IDENTIFIER_NAME.test(value) &&
  !/[\u0000-\u001f\u007f]/.test(value)

function requireNode(doc: DesignDocument, raw: unknown, label = 'id') {
  const id = shortText(raw, label, 80)
  if (!Object.hasOwn(doc.nodes, id)) throw new PluginApiError('not_found', 'Layer does not exist')
  const node = doc.nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  return node
}

function assertMutableNode(doc: DesignDocument, nodeId: string, parents = allParents(doc)) {
  const seen = new Set<string>()
  for (let cursor: string | undefined = nodeId; cursor && !seen.has(cursor); cursor = parents.get(cursor)) {
    seen.add(cursor)
    if (Object.hasOwn(doc.nodes, cursor) && doc.nodes[cursor].locked) {
      throw new PluginApiError('locked', 'Layer or ancestor is locked')
    }
  }
  const reason = protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, parents))
  if (reason === 'library' || reason === 'page') {
    throw new PluginApiError('protected_page', 'Cannot modify layers on a protected or read-only page')
  }
  if (reason === 'cycle') {
    throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
  }
}

function isVariantSet(document: DesignDocument, node: DesignNode) {
  return node.componentSet === true ||
    (node.kind === 'section' && readSketchNodeBinding(document, node, SKETCH_INACTIVE_SPECS) !== undefined)
}

function parseProperties(raw: unknown): VariantPropertyInput[] {
  if (!Array.isArray(raw) || raw.length > 16) {
    throw new PluginApiError('invalid_value', 'variantProperties must be an array of at most 16 properties')
  }
  const names = new Set<string>()
  return raw.map(item => {
    const entry = record(item, 'variant property')
    if (!validLabel(entry.name)) throw new PluginApiError('invalid_value', 'Variant property names must be bounded, unique strings')
    if (names.has(entry.name)) throw new PluginApiError('invalid_value', 'Variant property names must be unique')
    names.add(entry.name)
    if (!Array.isArray(entry.values) || entry.values.length === 0 || entry.values.length > 256 ||
        !entry.values.every(validLabel)) {
      throw new PluginApiError('invalid_value', 'Variant property values must be a bounded nonempty list of unique strings')
    }
    const values: string[] = []
    for (const value of entry.values) {
      if (values.includes(value)) continue
      values.push(value)
    }
    return { name: entry.name, values }
  })
}

function writeProperties(document: DesignDocument, set: DesignNode, raw: unknown) {
  const properties = parseProperties(raw)
  const members = variantMembers(document, set)
  if (members.some(id => !document.nodes[id]?.component)) {
    throw new PluginApiError('invalid_value', 'Variant set members must be Symbol Sources')
  }
  const oldRaw = readSketchNodeBinding(document, set, SKETCH_VARIANT_PROPERTIES)
  let oldCatalog: CatalogProperty[] = []
  if (oldRaw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(oldRaw)
      if (Array.isArray(parsed)) oldCatalog = parsed as CatalogProperty[]
    } catch {
      oldCatalog = []
    }
  }
  const previousAxes: string[] = []
  for (const item of oldCatalog) {
    if (item && typeof item.name === 'string' && !previousAxes.includes(item.name)) {
      previousAxes.push(item.name)
    }
  }
  for (const id of members) {
    for (const axis of Object.keys(document.nodes[id]?.component?.variants ?? {})) {
      if (!previousAxes.includes(axis)) previousAxes.push(axis)
    }
  }
  const usedIds = new Set<string>()
  const nextId = (value: unknown): string => {
    let id = typeof value === 'string' && value && !usedIds.has(value) ? value : uid().toUpperCase()
    while (usedIds.has(id)) id = uid().toUpperCase()
    usedIds.add(id)
    return id
  }
  const catalog = properties.map(prop => {
    const old = oldCatalog.find(item => item && item.name === prop.name)
    const oldValues = new Map<string, unknown>((Array.isArray(old?.values) ? old.values as CatalogValue[] : [])
      .filter((item): item is CatalogValue & { name: string } => !!item && typeof item.name === 'string')
      .map(item => [item.name, item.do_objectID]))
    return {
      _class: 'variantProperty',
      do_objectID: nextId(old?.do_objectID),
      name: prop.name,
      values: prop.values.map(name => ({
        _class: 'variantPropertyValue',
        do_objectID: nextId(oldValues.get(name)),
        name,
      })),
    }
  })
  for (let memberIndex = 0; memberIndex < members.length; memberIndex++) {
    const member = document.nodes[members[memberIndex]]
    const component = member?.component
    if (!member || !component) throw new PluginApiError('invalid_value', 'Variant set members must be Symbol Sources')
    const previous = component.variants
    const next: Record<string, string> = {}
    for (let propertyIndex = 0; propertyIndex < properties.length; propertyIndex++) {
      const prop = properties[propertyIndex]
      let current: string | undefined = previous[prop.name]
      if (typeof current !== 'string') {
        const oldProp = oldCatalog[propertyIndex]
        const oldName = oldProp && typeof oldProp.name === 'string' ? oldProp.name : previousAxes[propertyIndex]
        if (oldName && typeof previous[oldName] === 'string') {
          const oldValue = previous[oldName]
          const oldValues = Array.isArray(oldProp?.values)
            ? (oldProp.values as CatalogValue[]).map(value => typeof value?.name === 'string' ? value.name : undefined)
            : []
          const oldIndex = oldValues.indexOf(oldValue)
          current = prop.values.includes(oldValue) ? oldValue
            : (oldIndex >= 0 ? prop.values[Math.min(oldIndex, prop.values.length - 1)] : undefined)
        }
      }
      next[prop.name] = typeof current === 'string' && prop.values.includes(current)
        ? current
        : prop.values[(memberIndex + propertyIndex) % prop.values.length]
    }
    component.variants = next
    member.name = properties.map(prop => next[prop.name]).join('/')
  }
  if (members.length && previousAxes.length) {
    const validAxes = new Set(properties.map(prop => prop.name))
    const previousSet = new Set(previousAxes)
    const renames = new Map<string, string>()
    const removed = new Set<string>()
    for (let i = 0; i < previousAxes.length; i++) {
      const oldAxis = previousAxes[i]
      if (validAxes.has(oldAxis)) continue
      const candidate = properties[i]?.name
      if (candidate && !previousSet.has(candidate)) renames.set(oldAxis, candidate)
      else removed.add(oldAxis)
    }
    if (renames.size || removed.size) {
      const migration: VariantAxisMigration = { renames, removed, validAxes }
      migrateVariantAxisBindings(document, new Map(members.map(id => [id, migration])))
    }
  }
  set.componentSet = true
  deleteSketchNodeBinding(document, set, SKETCH_INACTIVE_SPECS)
  setSketchNodeBinding(document, set, SKETCH_VARIANT_PROPERTIES, JSON.stringify(catalog))
  return catalog.map(item => ({ name: item.name, values: item.values.map(value => value.name) }))
}

function createVariantSet(document: DesignDocument, params: Record<string, unknown>, pageId: string) {
  const name = typeof params.name === 'string' && params.name.trim() ? shortText(params.name.trim(), 'name', 200) : 'VariantSet'
  const rawLayers = Array.isArray(params.layerIds) ? params.layerIds : []
  if (rawLayers.length > 1024) throw new PluginApiError('plugin_limit', 'VariantSet layer list is too large')
  const layerIds = rawLayers.map(value => shortText(value, 'layerId', 80))
  if (new Set(layerIds).size !== layerIds.length) throw new PluginApiError('invalid_value', 'VariantSet layers must be distinct')
  const parentId = params.parentId === undefined || params.parentId === null ? undefined : shortText(params.parentId, 'parentId', 80)
  const index = params.index === undefined ? undefined : Math.max(0, Math.floor(Number(params.index)))
  if (params.index !== undefined && (!Number.isFinite(Number(params.index)) || Number(params.index) < 0)) {
    throw new PluginApiError('invalid_value', 'VariantSet index must be a nonnegative number')
  }
  let setId: string
  const parents = allParents(document)
  const protectedScope = createProtectedNodeScope(document, parents)
  if (layerIds.length) {
    if (layerIds.some(id => !Object.hasOwn(document.nodes, id) || !document.nodes[id]?.component)) {
      throw new PluginApiError('invalid_value', 'VariantSet layers must be Symbol Sources')
    }
    for (const id of layerIds) {
      const reason = protectedNodeReason(document, id, protectedScope)
      if (reason === 'library' || reason === 'page') {
        throw new PluginApiError('protected_page', 'Cannot create a VariantSet from protected or read-only library layers')
      }
    }
    let page = pageId
    if (parentId && document.pages.some(page => page.id === parentId)) {
      if (isProtectedPage(document, parentId)) {
        throw new PluginApiError('protected_page', 'Cannot create a VariantSet on a protected or read-only page')
      }
      page = parentId
    } else if (parentId && Object.hasOwn(document.nodes, parentId)) {
      const parentReason = protectedNodeReason(document, parentId, protectedScope)
      if (parentReason === 'library' || parentReason === 'page') {
        throw new PluginApiError('protected_page', 'Cannot create a VariantSet inside a protected or read-only layer')
      }
      let at: string | undefined = parentId
      while (at && Object.hasOwn(document.nodes, at)) at = parents.get(at)
      if (at) page = at
    } else if (parentId) throw new PluginApiError('not_found', 'VariantSet parent does not exist')
    if (isProtectedPage(document, page)) {
      throw new PluginApiError('protected_page', 'Cannot create a VariantSet on a protected or read-only page')
    }
    const destination = parentId || index !== undefined ? { ...(parentId ? { parentId } : {}), ...(index !== undefined ? { index } : {}) } : undefined
    setId = combineVariantSet(document, layerIds, page, 'en', destination)
    const set = document.nodes[setId]
    set.name = name
    if (params.properties !== undefined) writeProperties(document, set, params.properties)
  } else {
    let parentNode: DesignNode | undefined
    if (parentId) {
      if (document.pages.some(page => page.id === parentId)) {
        if (isProtectedPage(document, parentId)) {
          throw new PluginApiError('protected_page', 'Cannot create a VariantSet on a protected or read-only page')
        }
        parentNode = undefined
      } else {
        parentNode = Object.hasOwn(document.nodes, parentId) ? document.nodes[parentId] : undefined
        if (!parentNode || (parentNode.kind !== 'section' && !isVariantSet(document, parentNode))) {
          throw new PluginApiError('invalid_value', 'VariantSet parent must be a Page or Section')
        }
        assertMutableNode(document, parentNode.id, parents)
      }
    }
    const pageParent = parentId ? document.pages.find(page => page.id === parentId) : undefined
    const fallbackPage = document.pages.find(page => page.id === pageId) ?? document.pages[0]
    if (!parentNode && isProtectedPage(document, (pageParent ?? fallbackPage).id)) {
      throw new PluginApiError('protected_page', 'Cannot create a VariantSet on a protected or read-only page')
    }
    const set = createNode('section', 0, 0, 100, 100)
    set.id = uid()
    set.name = name
    set.fills = []
    set.componentSet = true
    document.nodes[set.id] = set
    const targetChildren = pageParent ? pageParent.children : parentNode ? parentNode.children : fallbackPage.children
    if (index !== undefined) {
      const slot = Math.min(index, targetChildren.length)
      targetChildren.splice(slot, 0, set.id)
    } else {
      targetChildren.push(set.id)
    }
    if (params.properties !== undefined) writeProperties(document, set, params.properties)
    setId = set.id
  }
  return { id: setId }
}

function stripContainerLayoutMetadata(document: DesignDocument, node: DesignNode, target: 'group' | 'section') {
  delete node.layout
  if (node.sizing) {
    const next = { ...node.sizing }
    let changed = false
    if (next.width === 'hug') { next.width = 'fixed'; changed = true }
    if (next.height === 'hug') { next.height = 'fixed'; changed = true }
    if (changed) node.sizing = next
  }
  delete node.codeLayer
  delete node.devStatus
  delete node.guides
  delete node.strokeWeights
  for (const s of node.strokes) {
    delete s.sideWeights
    delete s.strokeSide
  }
  delete node.layoutGrid
  delete node.layoutGrids
  delete node.prototypeOverflow
  delete node.spatial
  if (target === 'group') {
    node.radii = [0, 0, 0, 0]
    node.smoothing = 0
    delete node.cornerStyle
    delete node.cornerStyles
    delete node.autoCorners
  } else {
    delete node.sketchTemplate
  }
  if (node.bindings) {
    for (const key of Object.keys(node.bindings)) {
      if (
        key === 'layout' ||
        key.startsWith('layout.') ||
        key.startsWith('layoutGrids.') ||
        key.startsWith('strokeWeights.') ||
        (target === 'group' && (key === 'cornerRadius' || key.startsWith('radii.')))
      ) {
        delete node.bindings[key]
      }
    }
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  if (node.styleRefs) {
    delete node.styleRefs.layoutGrids
    if (!Object.keys(node.styleRefs).length) delete node.styleRefs
  }
  for (const childId of node.children) {
    const child = document.nodes[childId]
    if (!child) continue
    if (child.sizing) {
      const cleaned = clearNonLayoutSizing(child.sizing)
      if (cleaned) child.sizing = cleaned
    }
    if (child.constraints) {
      child.constraints = { ...child.constraints, referenceWidth: null, referenceHeight: null }
    }
  }
}

function convertContainer(document: DesignDocument, params: Record<string, unknown>) {
  const node = requireNode(document, params.id)
  const target = params.target
  if (target !== 'frame' && target !== 'group' && target !== 'graphic' && target !== 'section') {
    throw new PluginApiError('invalid_value', 'Unsupported container conversion target')
  }
  const parents = allParents(document)
  const parentId = parents.get(node.id)
  const parent = parentId ? document.nodes[parentId] : undefined
  const targetKind = target === 'graphic' ? 'frame' : target
  if (!canChangeSketchContainer(document, node, parent, targetKind)) return { converted: false }
  if (target === 'section' && parentId && parent && parent.kind !== 'section') return { converted: false }
  if (target === 'frame') {
    node.kind = 'frame'
    delete node.graphic
    deleteSketchNodeBinding(document, node, 'sketchPluginOrdinaryGroup')
  } else if (target === 'graphic') {
    node.kind = 'frame'
    node.graphic = true
    deleteSketchNodeBinding(document, node, 'sketchPluginOrdinaryGroup')
  } else if (target === 'group') {
    node.kind = 'group'
    delete node.graphic
    node.clip = false
    stripContainerLayoutMetadata(document, node, 'group')
  } else {
    node.kind = 'section'
    delete node.graphic
    node.clip = false
    stripContainerLayoutMetadata(document, node, 'section')
  }
  return { converted: true }
}

function resetOverride(document: DesignDocument, params: Record<string, unknown>) {
  const instance = requireNode(document, params.instanceId, 'instanceId')
  const instanceData = instance.instance
  if (!instanceData || instance.instanceOrigin) {
    throw new PluginApiError('invalid_kind', 'reset requires a directly attached SymbolInstance')
  }
  const parents = allParents(document)
  assertMutableNode(document, instance.id, parents)
  const overrideId = shortText(params.overrideId, 'overrideId', 512)
  const row = listSketchInstanceOverrides(document, instance.id).find(item => item.id === overrideId)
  if (!row) throw new PluginApiError('not_found', 'Override does not exist on this instance')
  const child = row.childNodeId ? document.nodes[row.childNodeId] : undefined
  const key = child?.instanceOrigin?.key ?? row.path
  if (row.property === 'stringValue' && child?.kind === 'text') {
    const sourceText = instanceDescendantSource(document, child.id)?.text ?? ''
    applySketchTextOverride(document, child.id, sourceText)
    clearSketchTextOverrideBindings(document, child.id, { preserveSourceTextBinding: true })
    const current = document.nodes[child.id]
    if (current) current.text = sourceText
  } else {
    const instanceNode = document.nodes[instance.id]
    const currentInstance = instanceNode?.instance
    if (!instanceNode || !currentInstance) throw new PluginApiError('not_found', 'SymbolInstance does not exist')
    const existing = { ...(currentInstance.overrides[key] ?? {}) }
    const overrides = { ...currentInstance.overrides }
    const propertyValues = { ...currentInstance.propertyValues }
    if (row.property === 'symbolID') {
      delete existing.swapComponent
      delete existing.propertyValues
      for (const overrideKey of Object.keys(overrides)) {
        if (overrideKey.startsWith(`${key}/`)) delete overrides[overrideKey]
      }
      const props = effectiveComponentProperties(document, currentInstance.componentId)
      for (const [propId, prop] of Object.entries(props)) {
        if (prop.kind === 'instance-swap' && (prop.targetKey === key || prop.alsoTargets?.includes(key))) {
          delete propertyValues[propId]
        }
      }
      for (const [ancestorKey, fields] of Object.entries(overrides)) {
        if (!key.startsWith(`${ancestorKey}/`)) continue
        const nestedPropValues = fields?.propertyValues
        if (!nestedPropValues || typeof nestedPropValues !== 'object' || Array.isArray(nestedPropValues)) continue
        const nestedNode = Object.values(document.nodes).find(
          cand => cand.instanceOrigin?.owner === instance.id && cand.instanceOrigin.key === ancestorKey && cand.instance,
        )
        const nestedCompId = typeof fields.swapComponent === 'string'
          ? fields.swapComponent
          : nestedNode?.instance?.componentId
        if (!nestedCompId) continue
        const relativeKey = key.slice(ancestorKey.length + 1)
        const nestedProps = effectiveComponentProperties(document, nestedCompId)
        const nextNestedValues = { ...(nestedPropValues as Record<string, unknown>) }
        let changed = false
        for (const [propId, prop] of Object.entries(nestedProps)) {
          if (prop.kind === 'instance-swap' && Object.hasOwn(nextNestedValues, propId) &&
              (prop.targetKey === relativeKey || prop.alsoTargets?.includes(relativeKey))) {
            delete nextNestedValues[propId]
            changed = true
          }
        }
        if (changed) {
          const nextFields = { ...fields }
          if (Object.keys(nextNestedValues).length) nextFields.propertyValues = nextNestedValues
          else delete nextFields.propertyValues
          if (Object.keys(nextFields).length) overrides[ancestorKey] = nextFields
          else delete overrides[ancestorKey]
        }
      }
    } else if (row.property === 'image') {
      delete existing.fills
      const sourceChild = child ? instanceDescendantSource(document, child.id) : undefined
      if (child && sourceChild) child.fills = structuredClone(sourceChild.fills)
    } else throw new PluginApiError('unsupported_api', 'This override cannot be reset by the local host')
    if (Object.keys(existing).length) overrides[key] = existing
    else delete overrides[key]
    document.nodes[instance.id] = {
      ...instanceNode,
      instance: { ...currentInstance, overrides, propertyValues },
    }
    if (row.property === 'symbolID' && child?.instance) {
      const sourceChild = instanceDescendantSource(document, child.id)
      const sourceSymbol = sourceChild?.instance?.componentId
      if (sourceSymbol && document.nodes[sourceSymbol]?.component) {
        document.nodes[child.id] = {
          ...child,
          instance: { ...child.instance, componentId: sourceSymbol, overrides: {}, propertyValues: {} },
        }
        pruneVariantAxisBindings(document, child.id, new Set(Object.keys(document.nodes[sourceSymbol].component?.variants ?? {})))
      }
    }
  }
  const fresh = listSketchInstanceOverrides(document, instance.id).find(item => item.id === overrideId)
  return { row: fresh ? { value: fresh.value, isDefault: fresh.isDefault, editable: fresh.editable } : null }
}

function executeCompat(document: DesignDocument, body: Record<string, unknown>, pageId: string): unknown {
  const action = typeof body.action === 'string' ? body.action : ''
  if (action === 'setLayerFlag') {
    const node = requireNode(document, body.id)
    assertMutableNode(document, node.id)
    const flag = typeof body.flag === 'string' ? body.flag : ''
    if (!['nameIsFixed'].includes(flag)) throw new PluginApiError('invalid_value', 'Unsupported Sketch layer flag')
    const value = boolean(body.value, 'value')
    const raw = readSketchNodeBinding(document, node, 'sketchLayerFlags')
    let flags: Record<string, unknown> = {}
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) flags = parsed
      } catch {
        flags = {}
      }
    }
    if (value) flags[flag] = true
    else delete flags[flag]
    if (Object.keys(flags).length) setSketchNodeBinding(document, node, 'sketchLayerFlags', JSON.stringify(flags))
    else deleteSketchNodeBinding(document, node, 'sketchLayerFlags')
    return { value }
  }
  if (action === 'convertContainer') return convertContainer(document, body)
  if (action === 'createVariantSet') return createVariantSet(document, body, pageId)
  if (action === 'setVariantProperties') {
    const set = requireNode(document, body.id)
    assertMutableNode(document, set.id)
    if (!isVariantSet(document, set)) throw new PluginApiError('invalid_kind', 'Layer is not a VariantSet')
    return { id: set.id, properties: writeProperties(document, set, body.properties) }
  }
  if (action === 'resetOverride') return resetOverride(document, body)
  if (action === 'importTemplate') {
    if (isProtectedPage(document, pageId)) {
      throw new PluginApiError('protected_page', 'Cannot import a template onto a protected or read-only page')
    }
    const templateId = shortText(body.templateId, 'templateId', 80)
    const source = Object.hasOwn(document.nodes, templateId) ? document.nodes[templateId] : undefined
    if (!source?.sketchTemplate || source.instanceOrigin || source.instance || source.component || source.componentSet) {
      throw new PluginApiError('invalid_value', 'Frame or Graphic template is not available')
    }
    const graph: Record<string, DesignNode> = {}
    const pending = [templateId]
    while (pending.length) {
      const id = pending.pop()
      if (!id || graph[id] || !document.nodes[id]) throw new PluginApiError('invalid_value', 'Template hierarchy is incomplete')
      graph[id] = document.nodes[id]
      for (const child of graph[id].children) pending.push(child)
    }
    const duplicated = duplicateGraph(document, { nodes: graph, roots: [templateId], document }, { page: pageId })
    const placedId = duplicated.roots[0]
    const clear = [placedId]
    const seen = new Set<string>()
    while (clear.length) {
      const id = clear.pop()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const node = document.nodes[id]
      if (!node) continue
      delete node.sketchTemplate
      for (const child of node.children) clear.push(child)
    }
    const placed = document.nodes[placedId]
    if (!placed) throw new PluginApiError('plugin_failed', 'Template copy could not be created')
    placed.locked = false
    placed.visible = true
    return { id: placedId }
  }
  throw new PluginApiError('unsupported_api', `Unknown Sketch 2026 action: ${action}`)
}

export const sketch2026Extension: AutomationExtension = {
  name: 'plugin.sketch.compat2026',
  description: 'Local Sketch 2026 VariantSet, Section, override reset and layer flag mutations.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      id: { type: 'string' },
      target: { type: 'string' },
      flag: { type: 'string' },
      value: { type: 'boolean' },
      name: { type: 'string' },
      parentId: { type: 'string' },
      index: { type: 'number' },
      layerIds: { type: 'array', items: { type: 'string' } },
      properties: { type: 'array' },
      instanceId: { type: 'string' },
      overrideId: { type: 'string' },
      templateId: { type: 'string' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  execute(document, params, context) {
    return executeCompat(document, params, context.pageId)
  },
}

export type Sketch2026HostDeps = {
  sketchCompatibility: boolean
  document: () => DesignDocument
  pageId: () => string
  requireDesignWrite: () => void
  flushQueued: () => void
  execute: (method: string, params: Record<string, unknown>, mutate: boolean) => unknown
}

function operationValue(result: unknown): unknown {
  if (result && typeof result === 'object') {
    const operations = (result as { operations?: Array<{ result?: unknown }> }).operations
    if (Array.isArray(operations) && operations.length === 1) return operations[0]?.result
  }
  return result
}

export function handleSketch2026HostOp(
  op: string,
  body: Record<string, unknown>,
  deps: Sketch2026HostDeps,
): { handled: boolean; value?: unknown } {
  if (op !== 'sketch2026Host') return { handled: false }
  if (!deps.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  const action = typeof body.action === 'string' ? body.action : ''
  if (action === 'layerFlagRead') {
    const document = deps.document()
    const node = requireNode(document, body.id)
    const raw = readSketchNodeBinding(document, node, 'sketchLayerFlags')
    let value = false
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw)
        value = !!parsed && typeof parsed === 'object' && parsed.nameIsFixed === true
      } catch {
        value = false
      }
    }
    return { handled: true, value: { value } }
  }
  if (action === 'variantRead') {
    const document = deps.document()
    const node = requireNode(document, body.id)
    const variant = isVariantSet(document, node)
    let properties: VariantPropertyInput[] = []
    if (variant) {
      const draft = readVariantDraft(document, node)
      if (draft) properties = draft.properties.map(prop => ({ name: prop.name, values: prop.values.map(value => value.name) }))
      else {
        const catalogRaw = readSketchNodeBinding(document, node, SKETCH_VARIANT_PROPERTIES)
        let catalog: CatalogProperty[] = []
        if (typeof catalogRaw === 'string') {
          try {
            const parsed: unknown = JSON.parse(catalogRaw)
            if (Array.isArray(parsed)) catalog = parsed as CatalogProperty[]
          } catch { catalog = [] }
        }
        if (catalog.length) {
          properties = catalog.filter((item): item is CatalogProperty & { name: string } => !!item && typeof item.name === 'string').map(item => ({
            name: item.name,
            values: Array.isArray(item.values)
              ? (item.values as CatalogValue[]).filter((value): value is CatalogValue & { name: string } => !!value && typeof value.name === 'string').map(value => value.name)
              : [],
          }))
        } else {
          const members = variantMembers(document, node)
          const first = members.length ? document.nodes[members[0]]?.component?.variants : undefined
          properties = Object.keys(first ?? {}).map(name => ({ name, values: [] }))
        }
      }
    }
    const owner = variantOwner(document, node.id)
    const isVariant = !!node.component && !!owner && owner.id !== node.id
    const parent = (() => {
      const parents = allParents(document)
      let at: string | undefined = parents.get(node.id)
      while (at) {
        const candidate = document.nodes[at]
        if (candidate) {
          if (isVariantSet(document, candidate)) return candidate.id
          if (candidate.kind === 'section') return candidate.id
        }
        at = parents.get(at)
      }
      return undefined
    })()
    const parentVariantSet = (() => {
      const parents = allParents(document)
      let at: string | undefined = parents.get(node.id)
      while (at) {
        const candidate = document.nodes[at]
        if (candidate && isVariantSet(document, candidate)) return candidate.id
        at = parents.get(at)
      }
      return undefined
    })()
    return {
      handled: true,
      value: {
        isVariantSet: variant,
        isVariant,
        variantProperties: properties,
        variantConfiguration: isVariant && node.component ? { ...node.component.variants } : null,
        parentSectionId: parent ?? null,
        parentVariantSetId: parentVariantSet ?? null,
      },
    }
  }
  if (action === 'variantSets') {
    const document = deps.document()
    const hidden = protectedPageIds(document)
    const ids: string[] = []
    const visited = new Set<string>()
    const walk = (nodeId: string) => {
      if (visited.has(nodeId)) return
      visited.add(nodeId)
      const node = document.nodes[nodeId]
      if (!node) return
      if (isVariantSet(document, node)) ids.push(node.id)
      for (const childId of node.children) walk(childId)
    }
    for (const page of userPages(document)) {
      if (hidden.has(page.id)) continue
      for (const childId of page.children) walk(childId)
    }
    return { handled: true, value: { ids } }
  }
  if (action === 'bestVariant') {
    const document = deps.document()
    const set = requireNode(document, body.id)
    if (!isVariantSet(document, set)) throw new PluginApiError('invalid_kind', 'Layer is not a VariantSet')
    const config = body.configuration && typeof body.configuration === 'object' && !Array.isArray(body.configuration)
      ? body.configuration as Record<string, unknown> : {}
    const members = variantMembers(document, set).filter(id => document.nodes[id]?.component)
    let best: { id: string; score: number; matches: number } | undefined
    for (const id of members) {
      const component = document.nodes[id]?.component
      if (!component) continue
      const variants = component.variants
      let matches = 0
      let valid = true
      for (const [axis, expected] of Object.entries(config)) {
        if (typeof expected !== 'string') continue
        if (variants[axis] === expected) matches++
        else if (Object.hasOwn(variants, axis)) valid = false
      }
      if (!valid) continue
      if (!best || matches > best.matches) best = { id, score: matches, matches }
    }
    return { handled: true, value: { id: best?.id ?? null } }
  }
  if (action === 'templates') {
    const document = deps.document()
    const graphic = body.kind === 'graphic'
    const byId = new Map<string, { id: string; name: string }>()
    for (const [libraryId, library] of Object.entries(document.designSystem?.libraries ?? {})) {
      for (const localId of Object.values(library.nodeMap)) byId.set(localId, { id: libraryId, name: library.name })
    }
    const items = Object.values(document.nodes).filter(node =>
      node.sketchTemplate && !!node.graphic === graphic && !node.instanceOrigin && !node.instance &&
      !node.component && !node.componentSet).map(node => ({
      id: node.id, name: node.name, objectType: graphic ? 'GraphicTemplate' : 'FrameTemplate',
      ...(byId.has(node.id) ? { library: byId.get(node.id) } : {}),
    }))
    return { handled: true, value: { items } }
  }
  if (action === 'libraries') {
    const document = deps.document()
    const libraries = Object.entries(document.designSystem?.libraries ?? {}).map(([id, library]) => ({
      id, name: library.name, version: library.version, valid: true, enabled: true,
      variantSets: Object.entries(library.nodeMap ?? {}).flatMap(([remoteId, localId]) => {
        const node = document.nodes[localId]
        return node && isVariantSet(document, node) ? [{ id: remoteId, localId, name: node.name }] : []
      }),
      symbols: Object.entries(library.nodeMap ?? {}).flatMap(([remoteId, localId]) => {
        const node = document.nodes[localId]
        return node?.component ? [{ id: remoteId, localId, name: node.name }] : []
      }),
    }))
    return { handled: true, value: { libraries } }
  }
  if (action === 'ungroupLayer') {
    deps.requireDesignWrite()
    deps.flushQueued()
    const id = shortText(body.id, 'id', 80)
    const document = deps.document()
    requireNode(document, id)
    const parents = allParents(document)
    if (!parents.has(id)) return { handled: true, value: { ids: [] } }
    const result = operationValue(deps.execute('node.ungroup', { ids: [id] }, true))
    const ids = result && typeof result === 'object' && Array.isArray((result as { ids?: unknown }).ids)
      ? (result as { ids: unknown[] }).ids.filter((value): value is string => typeof value === 'string') : []
    return { handled: true, value: { ids } }
  }
  if (action === 'setLayerFlag' || action === 'convertContainer' || action === 'createVariantSet' ||
      action === 'setVariantProperties' || action === 'resetOverride' || action === 'importTemplate') {
    deps.requireDesignWrite()
    deps.flushQueued()
    const result = operationValue(deps.execute('plugin.sketch.compat2026', { ...body, action }, true))
    return { handled: true, value: result }
  }
  throw new PluginApiError('unsupported_api', `Unknown Sketch 2026 host action: ${action}`)
}
