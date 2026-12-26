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

const VALID_STYLE_FIELDS = new Set(['fills', 'strokes', 'effects', 'textStyle', 'text'])
const MAX_OVERRIDE_ENTRIES = 10000
const COLOR_BINDING_PATTERNS = [
  /^fills\.(?:0|[1-9]\d*)\.color$/,
  /^fills\.(?:0|[1-9]\d*)\.stops\.(?:0|[1-9]\d*)\.color$/,
  /^strokes\.(?:0|[1-9]\d*)\.paint\.color$/,
  /^strokes\.(?:0|[1-9]\d*)\.paint\.stops\.(?:0|[1-9]\d*)\.color$/,
  /^effects\.(?:0|[1-9]\d*)\.color$/,
  /^effects\.(?:0|[1-9]\d*)\.glass\.tintColor$/,
  /^layoutGrids\.(?:0|[1-9]\d*)\.color$/,
  /^textRuns\.(?:[0-9]|[1-5][0-9]|6[0-3])\.color$/,
]

const isColorBindingPath = path => COLOR_BINDING_PATTERNS.some(pattern => pattern.test(path))

function colorBindingDisabledFields(path) {
  if (path.startsWith('fills.')) return ['colorVariable', 'fillColor', 'tintColor', 'fills']
  if (path.startsWith('textRuns.')) return ['colorVariable', 'fillColor', 'tintColor', 'textStyle', 'stringValue']
  if (path.startsWith('strokes.')) return ['colorVariable', 'strokes', 'fillColor', 'tintColor', 'layerStyle']
  if (path.startsWith('effects.')) return ['colorVariable', 'effects', 'fillColor', 'tintColor', 'layerStyle']
  return ['colorVariable', 'fillColor', 'tintColor', 'layerStyle']
}

function hiddenPageIds(doc) {
  const hidden = new Set()
  const system = doc.designSystem
  if (system === undefined || system === null) return { hidden }
  if (!isRecord(system)) return { error: invalidSnapshot() }
  const libraries = system.libraries
  if (libraries !== undefined && libraries !== null) {
    if (!isRecord(libraries)) return { error: invalidSnapshot() }
    for (const library of Object.values(libraries)) {
      if (!isRecord(library)) return { error: invalidSnapshot() }
      if (library.pageId !== undefined && library.pageId !== null) {
        if (!validId(library.pageId)) return { error: invalidSnapshot() }
        hidden.add(library.pageId)
      }
    }
  }
  const containers = system.sketchContainers
  if (containers !== undefined && containers !== null) {
    if (!isRecord(containers)) return { error: invalidSnapshot() }
    const figDocument = containers.figDocument
    if (figDocument !== undefined && figDocument !== null) {
      if (!isRecord(figDocument)) return { error: invalidSnapshot() }
      const internalPages = figDocument.internalPages
      if (internalPages !== undefined && internalPages !== null) {
        if (!Array.isArray(internalPages) || internalPages.some(id => !validId(id))) {
          return { error: invalidSnapshot() }
        }
        for (const id of internalPages) hidden.add(id)
      }
    }
    const auxiliary = containers.sketchAuxiliaryPages
    if (auxiliary !== undefined && auxiliary !== null) {
      if (!isRecord(auxiliary)) return { error: invalidSnapshot() }
      for (const id of Object.keys(auxiliary)) hidden.add(id)
    }
  }
  return { hidden }
}

function findImageFill(fills) {
  if (!Array.isArray(fills)) return undefined
  for (let i = fills.length - 1; i >= 0; i--) {
    const fill = fills[i]
    if (isRecord(fill) && fill.kind === 'image' && fill.visible !== false) return fill
  }
  for (let i = fills.length - 1; i >= 0; i--) {
    const fill = fills[i]
    if (isRecord(fill) && fill.kind === 'image') return fill
  }
  return undefined
}

function readSketchBinding(source, nodeMetadata, componentId, key) {
  if (isRecord(source?.bindings) && typeof source.bindings[key] === 'string') return source.bindings[key]
  const metaEntry = nodeMetadata && Object.hasOwn(nodeMetadata, componentId) ? nodeMetadata[componentId] : undefined
  if (isRecord(metaEntry?.bindings) && typeof metaEntry.bindings[key] === 'string') return metaEntry.bindings[key]
  return undefined
}

function parseSketchAllowsOverrides(source, nodeMetadata, componentId) {
  const raw = readSketchBinding(source, nodeMetadata, componentId, 'sketchLayerFlags')
  if (raw === undefined) return true
  try {
    const parsed = JSON.parse(raw)
    if (isRecord(parsed) && parsed.allowsOverrides === false) return false
  } catch { /* ignore malformed metadata, matching sketch-source-overrides.ts */ }
  return true
}

function parseSketchDisabledOverrideNames(source, nodeMetadata, componentId) {
  const raw = readSketchBinding(source, nodeMetadata, componentId, 'sketchOverrideProperties')
  if (raw === undefined) return { disabled: [], corrupt: false }
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length > MAX_OVERRIDE_ENTRIES) {
      return { disabled: [], corrupt: true }
    }
    const disabled = []
    for (const item of parsed) {
      if (!isRecord(item) || typeof item.overrideName !== 'string' || typeof item.canOverride !== 'boolean') {
        return { disabled: [], corrupt: true }
      }
      if (item.canOverride === false) {
        disabled.push(item.overrideName)
      }
    }
    return { disabled, corrupt: false }
  } catch {
    return { disabled: [], corrupt: true }
  }
}

function buildBlockedLookup(entries) {
  const exact = new Set()
  const lower = new Set()
  for (const entry of entries) {
    exact.add(entry)
    const split = entry.lastIndexOf('_')
    if (split > 0) {
      lower.add(`${entry.slice(0, split).toLowerCase()}_${entry.slice(split + 1)}`)
    }
  }
  return { exact, lower }
}

function isBlockedIn(lookup, paths, key) {
  if (lookup.exact.has(key)) return true
  for (const path of paths) {
    if (!path) continue
    if (lookup.exact.has(path) || lookup.exact.has(`${path}_${key}`) || lookup.lower.has(`${path.toLowerCase()}_${key}`)) {
      return true
    }
  }
  return false
}

function resolvePropertyOverride(propScopes, kind, pathKey, sourceKey, layerId) {
  for (let i = propScopes.length - 1; i >= 0; i--) {
    const { properties, values, prefix } = propScopes[i]
    if (!isRecord(properties) || !isRecord(values)) continue
    for (const [propId, prop] of Object.entries(properties)) {
      if (!isRecord(prop) || prop.kind !== kind || prop.unbound === true) continue
      if (!Object.hasOwn(values, propId)) continue
      const targets = [prop.targetKey, ...(Array.isArray(prop.alsoTargets) ? prop.alsoTargets : [])]
      const matches = targets.some(target => {
        if (typeof target !== 'string' || !target) return false
        if (target === pathKey) return true
        const qualified = prefix ? `${prefix}/${target}` : target
        if (qualified === pathKey) return true
        return prefix === (pathKey.includes('/') ? pathKey.slice(0, pathKey.lastIndexOf('/')) : '') &&
          (target === sourceKey || target === layerId)
      })
      if (matches) return { found: true, value: values[propId] }
    }
  }
  return { found: false, value: undefined }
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
    const value = { node, parentId: result.value.parentId, pageId: result.value.pageId }
    nodes.set(id, value)
    return { value }
  }
  const instance = await readNode(args.instanceID)
  if (instance.error) return instance.error

  const docSnapshot = await read('design_document_get', {})
  if (docSnapshot.error) return docSnapshot.error
  if (docSnapshot.value.id !== undefined && docSnapshot.value.id !== documentId) return invalidSnapshot()
  const hiddenResult = hiddenPageIds(docSnapshot.value)
  if (hiddenResult.error) return hiddenResult.error
  const hiddenPages = hiddenResult.hidden
  const notFound = () => failure('not_found', 'The requested instance is not in the granted document.')
  if (instance.value.pageId !== undefined) {
    if (!validId(instance.value.pageId)) return invalidSnapshot()
    if (hiddenPages.has(instance.value.pageId)) return notFound()
  }
  if (validId(instance.value.parentId) && hiddenPages.has(instance.value.parentId)) return notFound()
  if (hiddenPages.size > 0 && instance.value.pageId === undefined) {
    const visiblePageIds = new Set()
    const hiddenRootNodeIds = new Set()
    if (Array.isArray(docSnapshot.value.pages)) {
      for (const page of docSnapshot.value.pages) {
        if (!isRecord(page) || !validId(page.id)) continue
        if (hiddenPages.has(page.id)) {
          if (Array.isArray(page.children)) {
            for (const childId of page.children) if (validId(childId)) hiddenRootNodeIds.add(childId)
          }
        } else {
          visiblePageIds.add(page.id)
        }
      }
    }
    if (hiddenRootNodeIds.has(args.instanceID)) return notFound()
    let cur = instance.value.parentId
    const seenAncestors = new Set([args.instanceID])
    for (let steps = 0; validId(cur) && steps < maxDepth * 4; steps++) {
      if (hiddenPages.has(cur) || hiddenRootNodeIds.has(cur)) return notFound()
      if (visiblePageIds.has(cur)) break
      if (seenAncestors.has(cur)) return invalidSnapshot()
      seenAncestors.add(cur)
      const reply = await operation.callTool('design_node_get', { params: { id: cur }, documentId, session, expectedRevision: revision }, context)
      context?.signal?.throwIfAborted()
      terminalSignal?.throwIfAborted()
      if (reply?.ok === true) {
        if (reply.documentId !== documentId || reply.session !== session || reply.revision !== revision ||
            !isRecord(reply.result) || !isRecord(reply.result.node) || reply.result.node.id !== cur) {
          return invalidSnapshot()
        }
        if (reply.result.pageId !== undefined) {
          if (!validId(reply.result.pageId)) return invalidSnapshot()
          if (hiddenPages.has(reply.result.pageId)) return notFound()
          break
        }
        cur = reply.result.parentId
      } else if (reply?.error?.code === 'not_found') {
        break
      } else {
        return failure('overrides_unavailable', 'The fenced native read did not complete; refresh the overview before retrying.')
      }
    }
  }

  const root = instance.value.node
  if (!isRecord(root.instance) || root.instanceOrigin != null) {
    return failure('not_supported_instance', 'Choose a directly attached component instance, not a source, ordinary layer or inherited nested instance.')
  }
  const { componentId, overrides, propertyValues } = root.instance
  if (!validId(componentId) || !isRecord(overrides)) return invalidSnapshot()
  if (propertyValues !== undefined && !isRecord(propertyValues)) return invalidSnapshot()
  const rootPropertyValues = isRecord(propertyValues) ? propertyValues : {}

  const rawNodeMetadata = docSnapshot.value.designSystem?.sketchContainers?.nodeMetadata
  if (rawNodeMetadata !== undefined && rawNodeMetadata !== null && !isRecord(rawNodeMetadata)) return invalidSnapshot()
  const nodeMetadata = isRecord(rawNodeMetadata) ? rawNodeMetadata : null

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
    if (source.component.properties !== undefined && !isRecord(source.component.properties)) {
      return { error: invalidSnapshot() }
    }
    if (source.children.length > maxNodes) return { error: overLimit() }
    const parsedDisabled = parseSketchDisabledOverrideNames(source, nodeMetadata, id)
    const allowsOverrides = parseSketchAllowsOverrides(source, nodeMetadata, id) && !parsedDisabled.corrupt
    const blockedLookup = buildBlockedLookup([...blocked, ...parsedDisabled.disabled])
    const value = { source, blocked: blockedLookup, allowsOverrides }
    componentCache.set(id, value)
    return { value }
  }

  const visitComponent = async (
    id,
    prefix,
    depth,
    active,
    parentAllowsOverrides,
    parentPropScopes,
    instancePropValues,
    outerContainerPrefix,
    outerContainerIdPrefix,
    inheritedBlocked,
  ) => {
    if (depth > maxDepth) return { error: overLimit() }
    if (active.has(id)) return { value: null }
    const component = await readComponent(id)
    if (component.error) return component
    const { source, blocked, allowsOverrides } = component.value
    const effectiveAllows = parentAllowsOverrides && allowsOverrides
    const nextActive = new Set(active)
    nextActive.add(id)
    const propScopes = isRecord(source.component.properties)
      ? [...parentPropScopes, { properties: source.component.properties, values: instancePropValues, prefix }]
      : parentPropScopes
    const nextInheritedBlocked = [...inheritedBlocked, blocked]
    const visitLayer = async (
      layerId,
      parentId,
      pathPrefix,
      componentTemplate,
      depthNow,
      activeSet,
      localContainerPrefix,
      localContainerIdPrefix,
      fullContainerPrefix,
      fullContainerIdPrefix,
    ) => {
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
      const localKeyPath = localContainerPrefix ? `${localContainerPrefix}/${sourceKey}` : sourceKey
      const localIdPath = localContainerIdPrefix ? `${localContainerIdPrefix}/${layerId}` : layerId
      const fullKeyPath = fullContainerPrefix ? `${fullContainerPrefix}/${sourceKey}` : sourceKey
      const fullIdPath = fullContainerIdPrefix ? `${fullContainerIdPrefix}/${layerId}` : layerId
      const saved = Object.hasOwn(overrides, pathKey) ? overrides[pathKey]
        : (pathPrefix === '' && Object.hasOwn(overrides, sourceKey) ? overrides[sourceKey] : {})
      if (!isRecord(saved)) return { error: invalidSnapshot() }
      const localPaths = [pathKey, sourceKey, layerId, localKeyPath, localIdPath, fullKeyPath, fullIdPath]
      const fullPaths = [pathKey, fullKeyPath, fullIdPath]
      const disabled = key => !effectiveAllows ||
        isBlockedIn(blocked, localPaths, key) ||
        inheritedBlocked.some(outer => isBlockedIn(outer, fullPaths, key))
      const push = row => {
        if (rows.length >= maxRows) return overLimit()
        rows.push(row)
        if (Buffer.byteLength(JSON.stringify(rows)) > maxOutputBytes) return overLimit()
        return null
      }
      if (field.kind === 'text') {
        if (typeof field.text !== 'string') return { error: invalidSnapshot() }
        const hasExplicitText = Object.hasOwn(saved, 'text')
        if (hasExplicitText && typeof saved.text !== 'string') return { error: invalidSnapshot() }
        let storedText = null
        if (hasExplicitText) {
          storedText = saved.text
        } else {
          const propText = resolvePropertyOverride(propScopes, 'text', pathKey, sourceKey, layerId)
          if (propText.found) {
            if (typeof propText.value !== 'string') return { error: invalidSnapshot() }
            storedText = propText.value
          }
        }
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'stringValue',
          sourceText: field.text, sourceValue: field.text,
          editableInSource: !disabled('stringValue'),
          storedText, storedValue: storedText })
        if (limit) return { error: limit }
      }
      const imageFill = findImageFill(field.fills)
      const storedFills = Object.hasOwn(saved, 'fills') && Array.isArray(saved.fills) ? saved.fills : undefined
      const storedFill = findImageFill(storedFills)
      if (imageFill || storedFill) {
        const sourceImage = imageFill ? boundedImageValue(imageFill.image) : null
        const storedImage = storedFill ? boundedImageValue(storedFill.image) : null
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'image',
          sourceValue: sourceImage, storedValue: storedImage, editableInSource: !disabled('image') })
        if (limit) return { error: limit }
      }
      const styleFields = new Set()
      if (isRecord(field.styleRefs)) {
        for (const styleField of Object.keys(field.styleRefs)) {
          if (VALID_STYLE_FIELDS.has(styleField)) styleFields.add(styleField)
        }
      }
      if (isRecord(saved.styleRefs)) {
        for (const styleField of Object.keys(saved.styleRefs)) {
          if (VALID_STYLE_FIELDS.has(styleField)) styleFields.add(styleField)
        }
      }
      for (const styleField of VALID_STYLE_FIELDS) {
        if (Object.hasOwn(saved, styleField) && typeof saved[styleField] === 'string' && validId(saved[styleField])) {
          styleFields.add(styleField)
        }
      }
      for (const styleField of styleFields) {
        const rawSourceStyle = isRecord(field.styleRefs) && Object.hasOwn(field.styleRefs, styleField)
          ? field.styleRefs[styleField] : null
        const sourceStyle = typeof rawSourceStyle === 'string' && validId(rawSourceStyle) ? rawSourceStyle : null
        const rawStoredStyle = isRecord(saved.styleRefs) && Object.hasOwn(saved.styleRefs, styleField)
          ? saved.styleRefs[styleField]
          : (Object.hasOwn(saved, styleField) && typeof saved[styleField] === 'string' ? saved[styleField] : null)
        const storedStyle = typeof rawStoredStyle === 'string' && validId(rawStoredStyle) ? rawStoredStyle : null
        if (sourceStyle === null && storedStyle === null) continue
        const property = styleField === 'textStyle' || styleField === 'text' ? 'textStyle' : 'layerStyle'
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property,
          styleField, sourceValue: sourceStyle, storedValue: storedStyle,
          editableInSource: !(disabled(property) || disabled(styleField)) })
        if (limit) return { error: limit }
      }
      const bindingPaths = new Set()
      if (isRecord(field.bindings)) {
        for (const path of Object.keys(field.bindings)) {
          if (isColorBindingPath(path)) bindingPaths.add(path)
        }
      }
      if (isRecord(saved.bindings)) {
        for (const path of Object.keys(saved.bindings)) {
          if (isColorBindingPath(path)) bindingPaths.add(path)
        }
      }
      for (const path of bindingPaths) {
        const rawSourceVar = isRecord(field.bindings) && Object.hasOwn(field.bindings, path) ? field.bindings[path] : null
        const sourceVar = typeof rawSourceVar === 'string' && validId(rawSourceVar) ? rawSourceVar : null
        const rawStoredVar = isRecord(saved.bindings) && Object.hasOwn(saved.bindings, path) ? saved.bindings[path] : null
        const storedVar = typeof rawStoredVar === 'string' && validId(rawStoredVar) ? rawStoredVar : null
        if (sourceVar === null && storedVar === null) continue
        const colorDisabled = colorBindingDisabledFields(path).some(disabled)
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'colorVariable',
          bindingPath: path, sourceValue: sourceVar, storedValue: storedVar,
          editableInSource: !colorDisabled })
        if (limit) return { error: limit }
      }
      if (isRecord(field.instance) && validId(field.instance.componentId)) {
        const hasExplicitSwap = Object.hasOwn(saved, 'swapComponent') && saved.swapComponent !== undefined && saved.swapComponent !== null
        if (hasExplicitSwap && !validId(saved.swapComponent)) return { error: invalidSnapshot() }
        let storedSwap = null
        if (hasExplicitSwap) {
          storedSwap = saved.swapComponent
        } else {
          const propSwap = resolvePropertyOverride(propScopes, 'instance-swap', pathKey, sourceKey, layerId)
          if (propSwap.found && propSwap.value !== undefined && propSwap.value !== null) {
            if (!validId(propSwap.value)) return { error: invalidSnapshot() }
            storedSwap = propSwap.value
          }
        }
        const targetComponentId = storedSwap ?? field.instance.componentId
        if (Object.hasOwn(saved, 'propertyValues') && saved.propertyValues !== undefined && !isRecord(saved.propertyValues)) {
          return { error: invalidSnapshot() }
        }
        const nestedPropValues = {
          ...(isRecord(field.instance.propertyValues) ? field.instance.propertyValues : {}),
          ...(isRecord(saved.propertyValues) ? saved.propertyValues : {}),
        }
        const limit = push({ sourceLayerID: layerId, templateKey: pathKey, name: field.name, property: 'symbolID',
          sourceValue: field.instance.componentId, storedValue: storedSwap,
          editableInSource: !disabled('symbolID') })
        if (limit) return { error: limit }
        const nested = await visitComponent(
          targetComponentId,
          pathKey,
          depth + 1,
          activeSet,
          effectiveAllows,
          propScopes,
          nestedPropValues,
          fullKeyPath,
          fullIdPath,
          nextInheritedBlocked,
        )
        if (nested.error) return nested
      } else if (Array.isArray(field.children) && field.children.length) {
        for (const nestedId of field.children) {
          const nested = await visitLayer(
            nestedId,
            layerId,
            pathPrefix,
            componentTemplate,
            depthNow + 1,
            activeSet,
            localKeyPath,
            localIdPath,
            fullKeyPath,
            fullIdPath,
          )
          if (nested.error) return nested
        }
      }
      return { value: null }
    }
    for (const layerId of source.children) {
      const visited = await visitLayer(
        layerId,
        id,
        prefix,
        source.template,
        depth,
        nextActive,
        '',
        '',
        outerContainerPrefix,
        outerContainerIdPrefix,
      )
      if (visited.error) return visited
    }
    return { value: null }
  }

  const result = await visitComponent(componentId, '', 0, new Set(), true, [], rootPropertyValues, '', '', [])
  if (result.error) return result.error
  const output = { format: 'futureox.sketch-local.symbol-overrides.v1', compatibility: 'partial-local', scope,
    instanceID: args.instanceID, sourceComponentID: componentId, rows }
  if (Buffer.byteLength(JSON.stringify(output)) > maxOutputBytes) return overLimit()
  return { ok: true, method: name, documentId, session, revision, result: output }
}
