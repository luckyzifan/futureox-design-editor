import { isRecord } from './framing.mjs'

const name = 'get_symbol_overrides'
const scope = 'local-instance-overrides'
const maxNodes = 1024
const maxRows = 1024
const maxDepth = 16
const maxOutputBytes = 48 * 1024
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const counter = value => Number.isSafeInteger(value) && value >= 0
const failure = (code, message) => ({ ok: false, method: name, error: { code, message } })
const invalidSnapshot = () => failure('invalid_override_snapshot', 'The native instance or template receipt is missing, inconsistent, or not bound to the requested snapshot.')
const overLimit = () => failure('override_limit', 'The local override inspection exceeds the size or read budget; no partial output was returned.')
const requiredTools = ['design_document_get', 'design_node_get', 'design_component_get']

export const symbolOverrides = {
  name,
  description: 'Read source eligibility and saved local overrides for one attached Futureox component instance, including nested text, image fills, shared style references, color variable bindings and nested component swaps. Partial local schema; not effective rendering or an edit permission.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['targetDocumentID', 'instanceID', 'expectedSession', 'expectedRevision'],
    properties: {
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      instanceID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}

export const canReadSymbolOverrides = nativeNames => requiredTools.every(name => nativeNames.has(name))

function boundedImageValue(value) {
  if (typeof value !== 'string' || !value) return null
  if (value.startsWith('data:')) return null
  return value.length <= 512 ? value : null
}

function findImageFill(fills) {
  if (!Array.isArray(fills)) return undefined
  return fills.find(fill => isRecord(fill) && fill.kind === 'image' && fill.visible !== false)
    ?? fills.find(fill => isRecord(fill) && fill.kind === 'image')
}

export async function readSymbolOverrides(operation, available, args, context, terminalSignal) {
  if (!isRecord(args) || Object.keys(args).some(key => !Object.hasOwn(symbolOverrides.inputSchema.properties, key)) ||
      !validId(args.targetDocumentID) || !validId(args.instanceID) ||
      !counter(args.expectedSession) || !counter(args.expectedRevision)) {
    return failure('invalid_params', 'Supply an instanceID and a document ID, session and revision from the current overview.')
  }
  if (!available) return failure('unsupported_method', 'The current bridge grant does not expose local instance and component reads.')
  const { documentId, session } = operation.target
  if (args.targetDocumentID !== documentId) return failure('document_mismatch', 'The requested document is not granted.')
  if (args.expectedSession !== session) return failure('session_mismatch', 'The requested editor session is not granted.')
  const revision = args.expectedRevision
  const read = async (method, params) => {
    const reply = await operation.callTool(method, { params, documentId, session, expectedRevision: revision }, context)
    context?.signal?.throwIfAborted()
    terminalSignal?.throwIfAborted()
    if (reply?.ok !== true) {
      return { error: failure('overrides_unavailable', 'The fenced native read did not complete; refresh the overview before retrying.') }
    }
    if (reply.documentId !== documentId || reply.session !== session || reply.revision !== revision || !isRecord(reply.result)) {
      return { error: invalidSnapshot() }
    }
    return { value: reply.result }
  }
  const nodes = new Map()
  const readNode = async id => {
    if (nodes.has(id)) return { value: nodes.get(id) }
    if (nodes.size >= maxNodes) return { error: overLimit() }
    const result = await read('design_node_get', { id })
    if (result.error) return result
    const node = result.value.node
    if (!isRecord(node) || node.id !== id) return { error: invalidSnapshot() }
    const value = { node, parentId: result.value.parentId }
    nodes.set(id, value)
    return { value }
  }
  const instance = await readNode(args.instanceID)
  if (instance.error) return instance.error
  const root = instance.value.node
  if (!isRecord(root.instance) || root.instanceOrigin != null) {
    return failure('not_supported_instance', 'Choose a directly attached component instance, not a source, ordinary layer or inherited nested instance.')
  }
  const { componentId, overrides } = root.instance
  if (!validId(componentId) || !isRecord(overrides)) return invalidSnapshot()

  const rows = []
  const componentCache = new Map()
  const readComponent = async (id) => {
    if (componentCache.has(id)) return componentCache.get(id)
    const component = await read('design_component_get', { componentId: id })
    if (component.error) return component
    const source = component.value
    if (source.id !== id || !isRecord(source.component) || !Array.isArray(source.children) || !isRecord(source.template)) {
      return { error: invalidSnapshot() }
    }
    const blocked = source.component.disabledOverrides ?? []
    if (!Array.isArray(blocked) || !blocked.every(validId)) return { error: invalidSnapshot() }
    if (source.children.length > maxNodes) return { error: overLimit() }
    const value = { source, blocked: new Set(blocked) }
    componentCache.set(id, value)
    return { value }
  }

  const visitComponent = async (id, prefix, depth, active) => {
    if (depth > maxDepth) return { error: overLimit() }
    if (active.has(id)) return { value: null }
    const component = await readComponent(id)
    if (component.error) return component
    const { source, blocked } = component.value
    const nextActive = new Set(active)
    nextActive.add(id)
    const visitLayer = async (layerId, parentId, pathPrefix, componentTemplate, depthNow, activeSet) => {
      if (depthNow > maxDepth) return { error: overLimit() }
      if (!validId(layerId)) return { error: invalidSnapshot() }
      const child = await readNode(layerId)
      if (child.error) return child
      const field = child.value.node
      if (child.value.parentId !== parentId || field.id !== layerId || typeof field.kind !== 'string' || typeof field.name !== 'string') {
        return { error: invalidSnapshot() }
      }
      const sourceKey = field.componentKey ?? layerId
      if (!validId(sourceKey) || !Object.hasOwn(componentTemplate, sourceKey) || componentTemplate[sourceKey] !== layerId) {
        return { error: invalidSnapshot() }
      }
      const pathKey = pathPrefix ? `${pathPrefix}/${sourceKey}` : sourceKey
      const saved = Object.hasOwn(overrides, pathKey) ? overrides[pathKey]
        : (pathPrefix === '' && Object.hasOwn(overrides, sourceKey) ? overrides[sourceKey] : {})
      if (!isRecord(saved)) return { error: invalidSnapshot() }
      const disabled = key => blocked.has(pathKey) || blocked.has(sourceKey) || blocked.has(`${pathKey}_${key}`) ||
        blocked.has(`${sourceKey}_${key}`) || blocked.has(key)
      const push = row => {
        if (rows.length >= maxRows) return overLimit()
        rows.push(row)
        if (Buffer.byteLength(JSON.stringify(rows)) > maxOutputBytes) return overLimit()
        return null
      }
      if (field.kind === 'text') {
        if (typeof field.text !== 'string') return { error: invalidSnapshot() }
        const hasStored = Object.hasOwn(saved, 'text')
        if (hasStored && typeof saved.text !== 'string') return { error: invalidSnapshot() }
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'stringValue',
          sourceText: field.text, sourceValue: field.text,
          editableInSource: !disabled('stringValue'),
          storedText: hasStored ? saved.text : null, storedValue: hasStored ? saved.text : null })
        if (limit) return { error: limit }
      }
      const imageFill = findImageFill(field.fills)
      if (imageFill) {
        const sourceImage = boundedImageValue(imageFill.image)
        const storedFills = Object.hasOwn(saved, 'fills') && Array.isArray(saved.fills) ? saved.fills : undefined
        const storedFill = findImageFill(storedFills)
        const storedImage = storedFill ? boundedImageValue(storedFill.image) : null
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'image',
          sourceValue: sourceImage, storedValue: storedImage, editableInSource: !disabled('image') })
        if (limit) return { error: limit }
      }
      if (isRecord(field.styleRefs)) {
        for (const [styleField, styleId] of Object.entries(field.styleRefs)) {
          if (!validId(styleId) || (styleField !== 'fills' && styleField !== 'strokes' && styleField !== 'effects' &&
              styleField !== 'textStyle' && styleField !== 'text')) continue
          const property = styleField === 'textStyle' || styleField === 'text' ? 'textStyle' : 'layerStyle'
          const storedStyle = isRecord(saved.styleRefs) && Object.hasOwn(saved.styleRefs, styleField)
            ? saved.styleRefs[styleField]
            : (Object.hasOwn(saved, styleField) && typeof saved[styleField] === 'string' ? saved[styleField] : null)
          const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property,
            styleField, sourceValue: styleId, storedValue: typeof storedStyle === 'string' ? storedStyle : null,
            editableInSource: !disabled(property) })
          if (limit) return { error: limit }
        }
      }
      if (isRecord(field.bindings)) {
        for (const [path, variableId] of Object.entries(field.bindings)) {
          if (!validId(variableId) || !/color|fill|stroke/i.test(path)) continue
          const storedBinding = isRecord(saved.bindings) && Object.hasOwn(saved.bindings, path) ? saved.bindings[path] : null
          const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'colorVariable',
            bindingPath: path, sourceValue: variableId, storedValue: typeof storedBinding === 'string' ? storedBinding : null,
            editableInSource: !disabled('colorVariable') })
          if (limit) return { error: limit }
        }
      }
      if (isRecord(field.instance) && validId(field.instance.componentId)) {
        const hasSwap = Object.hasOwn(saved, 'swapComponent') && saved.swapComponent !== undefined && saved.swapComponent !== null
        if (hasSwap && !validId(saved.swapComponent)) return { error: invalidSnapshot() }
        const targetComponentId = hasSwap ? saved.swapComponent : field.instance.componentId
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'symbolID',
          sourceValue: field.instance.componentId, storedValue: hasSwap ? saved.swapComponent : null,
          editableInSource: !disabled('symbolID') })
        if (limit) return { error: limit }
        const nested = await visitComponent(targetComponentId, pathKey, depth + 1, activeSet)
        if (nested.error) return nested
      } else if (Array.isArray(field.children) && field.children.length) {
        for (const nestedId of field.children) {
          const nested = await visitLayer(nestedId, layerId, pathPrefix, componentTemplate, depthNow + 1, activeSet)
          if (nested.error) return nested
        }
      }
      return { value: null }
    }
    for (const layerId of source.children) {
      const visited = await visitLayer(layerId, id, prefix, source.template, depth, nextActive)
      if (visited.error) return visited
    }
    return { value: null }
  }

  const result = await visitComponent(componentId, '', 0, new Set())
  if (result.error) return result.error
  const output = { format: 'futureox.sketch-local.symbol-overrides.v1', compatibility: 'partial-local', scope,
    instanceID: args.instanceID, sourceComponentID: componentId, rows }
  if (Buffer.byteLength(JSON.stringify(output)) > maxOutputBytes) return overLimit()
  return { ok: true, method: name, documentId, session, revision, result: output }
}
