import { isRecord } from './framing.mjs'

const layerTreeName = 'get_layer_tree_summary'
const librariesName = 'get_libraries'
const overviewOperation = 'design_document_get'
const layerTreeFormat = 'futureox.sketch-local.layer-tree.v1'
const librariesFormat = 'futureox.sketch-local.libraries.v1'
const limits = { pages: 64, nodes: 10000, depth: 64, defaultDepth: 24, libraries: 256, outputBytes: 96 * 1024 }
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const validName = value => typeof value === 'string'
const counter = value => Number.isSafeInteger(value) && value >= 0
const failure = (method, code, message) => ({ ok: false, method, error: { code, message } })
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

export const sketchLayerTreeTool = {
  name: layerTreeName,
  description: 'Read a bounded Futureox-local text hierarchy of the granted document: layer kind, name, ID, position, dimensions, inline text, stack layout hints and instance override counts. Optionally scope to one page or root layer and limit traversal depth. This is not a Sketch app rendering or screenshot.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      pageID: { type: 'string', minLength: 1, maxLength: 512 },
      layerID: { type: 'string', minLength: 1, maxLength: 512, description: 'Optional root layer ID to scope the traversal.' },
      rootID: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of layerID; supply at most one root selector.' },
      maxDepth: { type: 'integer', minimum: 0, maximum: limits.depth },
      depth: { type: 'integer', minimum: 0, maximum: limits.depth, description: 'Alias of maxDepth; supply at most one depth limit.' },
    },
  },
  annotations: readOnly,
}

export const sketchLibrariesTool = {
  name: librariesName,
  description: 'List libraries embedded in the granted local Futureox document with their IDs, names, versions and component counts. Local document links only; no team, organization, network or cross-file libraries are opened.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      offset: { type: 'integer', minimum: 0, maximum: 1000000 },
      limit: { type: 'integer', minimum: 1, maximum: 256 },
    },
  },
  annotations: readOnly,
}

export const canReadSketchLayerTree = nativeNames => nativeNames.has(overviewOperation)
export const canReadSketchLibraries = nativeNames => nativeNames.has(overviewOperation)

function optionalGuards(method, args, target) {
  if (!isRecord(args) || (args.targetDocumentID !== undefined && !validId(args.targetDocumentID)) ||
      (args.expectedSession !== undefined && !counter(args.expectedSession)) ||
      (args.expectedRevision !== undefined && !counter(args.expectedRevision))) {
    return { error: failure(method, 'invalid_params', 'Optional document, session and revision guards must be exact bounded identifiers.') }
  }
  if (args.targetDocumentID !== undefined && args.targetDocumentID !== target.documentId) {
    return { error: failure(method, 'document_mismatch', 'The requested document is not the granted document.') }
  }
  if (args.expectedSession !== undefined && args.expectedSession !== target.session) {
    return { error: failure(method, 'session_mismatch', 'The requested session is not the granted editor session.') }
  }
  return { request: {
    ...(args.targetDocumentID === undefined ? {} : { documentId: args.targetDocumentID }),
    ...(args.expectedSession === undefined ? {} : { session: args.expectedSession }),
    ...(args.expectedRevision === undefined ? {} : { expectedRevision: args.expectedRevision }),
  } }
}

async function readDocument(operation, method, args, params, context, terminalSignal) {
  const guard = optionalGuards(method, args, operation.target)
  if (guard.error) return guard
  const reply = await operation.callTool(overviewOperation, { params, ...guard.request }, context)
  context?.signal?.throwIfAborted()
  terminalSignal?.throwIfAborted()
  if (reply?.ok !== true) {
    if (reply?.error?.code === 'stale_revision' || reply?.error?.code === 'revision_conflict') {
      return { error: failure(method, 'revision_mismatch', 'The document changed; read the current overview before retrying.') }
    }
    if (reply?.error?.code === 'session_mismatch' || reply?.error?.code === 'stale_session') {
      return { error: failure(method, 'session_mismatch', 'The authorized editor session changed.') }
    }
    return { error: failure(method, 'document_unavailable', 'The granted document could not be read.') }
  }
  const target = operation.target
  if (reply.documentId !== target.documentId || reply.session !== target.session || !counter(reply.revision) ||
      !isRecord(reply.result) || reply.result.id !== target.documentId) {
    return { error: failure(method, 'invalid_document_snapshot', 'The native snapshot did not match the granted document, session or revision.') }
  }
  if (args.expectedRevision !== undefined && args.expectedRevision !== reply.revision) {
    return { error: failure(method, 'revision_mismatch', 'The requested revision is not current.') }
  }
  return { reply, document: reply.result }
}

function escapeText(value, max = 120) {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return JSON.stringify(text.length > max ? text.slice(0, max) + '…' : text)
}

function formatGridTrack(track) {
  if (!isRecord(track) || typeof track.mode !== 'string') return ''
  const hasMin = Number.isFinite(track.min)
  const hasMax = Number.isFinite(track.max)
  if (hasMin || hasMax) {
    if (track.mode === 'flex' && Number.isFinite(track.value)) {
      return `minmax(${hasMin ? `${track.min}px` : '0px'},${track.value}fr)`
    }
    if (track.mode === 'hug') {
      return `minmax(${hasMin ? `${track.min}px` : 'hug'},${hasMax ? `${track.max}px` : 'hug'})`
    }
    if (track.mode === 'fixed' && Number.isFinite(track.value)) {
      return `minmax(${hasMin ? track.min : track.value}px,${hasMax ? track.max : track.value}px)`
    }
    return ''
  }
  if (track.mode === 'hug') return 'hug'
  if (track.mode === 'flex' && Number.isFinite(track.value)) return `${track.value}fr`
  if (track.mode === 'fixed' && Number.isFinite(track.value)) return `${track.value}px`
  return ''
}

function formatGridTracks(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return ''
  return tracks.map(formatGridTrack).filter(Boolean).join(',')
}

function layerLine(node, depth) {
  const indent = '  '.repeat(depth + 1)
  const name = typeof node.name === 'string' ? node.name : ''
  const transform = Array.isArray(node.transform) && node.transform.length === 6 ? node.transform : undefined
  const x = transform?.[4], y = transform?.[5]
  const geometry = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(node.width) && Number.isFinite(node.height)
    ? ` @(${x},${y}) ${node.width}×${node.height}` : ''
  const parts = [`[${node.kind}] ${escapeText(name)} id=${node.id}${geometry}`]
  if (node.kind === 'text' && typeof node.text === 'string') parts.push(`text=${escapeText(node.text)}`)
  if (node.component) parts.push('main-component')
  if (node.componentSet) parts.push('component-set')
  if (node.instance) {
    const overrides = isRecord(node.instance.overrides) ? Object.keys(node.instance.overrides).length : 0
    parts.push(`instance-of=${node.instance.componentId} overrides=${overrides}`)
  } else if (node.instanceOrigin) {
    parts.push(`inherited-instance=${node.instanceOrigin.owner}`)
  }
  if (node.layout && node.layout.mode !== 'none') {
    const padding = Array.isArray(node.layout.padding) ? node.layout.padding.join(',') : ''
    const layoutParts = [`stack=${node.layout.mode}`, `gap=${node.layout.gap}`]
    if (node.layout.mode === 'grid') {
      if (Number.isFinite(node.layout.lineGap)) layoutParts.push(`lineGap=${node.layout.lineGap}`)
      if (Number.isInteger(node.layout.columns) && node.layout.columns > 0) layoutParts.push(`columns=${node.layout.columns}`)
      const cols = formatGridTracks(node.layout.gridColumns)
      if (cols) layoutParts.push(`gridColumns=${cols}`)
      const rows = formatGridTracks(node.layout.gridRows)
      if (rows) layoutParts.push(`gridRows=${rows}`)
    }
    layoutParts.push(`padding=${padding}`)
    parts.push(layoutParts.join(' '))
  }
  if (node.visible === false) parts.push('hidden')
  if (node.locked) parts.push('locked')
  if (Array.isArray(node.children) && node.children.length) parts.push(`children=${node.children.length}`)
  return indent + parts.join(' ')
}

function hiddenPageIds(doc) {
  const hidden = new Set()
  const system = doc.designSystem
  if (system === undefined || system === null) return { hidden }
  if (!isRecord(system)) {
    return { error: failure(layerTreeName, 'invalid_document_snapshot', 'The native document design-system metadata is invalid.') }
  }
  const libraries = system.libraries
  if (libraries !== undefined && libraries !== null) {
    if (!isRecord(libraries)) {
      return { error: failure(layerTreeName, 'invalid_document_snapshot', 'The native document library metadata is invalid.') }
    }
    for (const library of Object.values(libraries)) {
      if (!isRecord(library)) {
        return { error: failure(layerTreeName, 'invalid_document_snapshot', 'A linked library record is incomplete or malformed.') }
      }
      if (library.pageId !== undefined && library.pageId !== null) {
        if (!validId(library.pageId)) {
          return { error: failure(layerTreeName, 'invalid_document_snapshot', 'A linked library page identifier is invalid.') }
        }
        hidden.add(library.pageId)
      }
    }
  }
  const containers = system.sketchContainers
  if (containers !== undefined && containers !== null) {
    if (!isRecord(containers)) {
      return { error: failure(layerTreeName, 'invalid_document_snapshot', 'The native document container metadata is invalid.') }
    }
    const figDocument = containers.figDocument
    if (figDocument !== undefined && figDocument !== null) {
      if (!isRecord(figDocument)) {
        return { error: failure(layerTreeName, 'invalid_document_snapshot', 'The native Figma document metadata is invalid.') }
      }
      const internalPages = figDocument.internalPages
      if (internalPages !== undefined && internalPages !== null) {
        if (!Array.isArray(internalPages) || internalPages.some(id => !validId(id))) {
          return { error: failure(layerTreeName, 'invalid_document_snapshot', 'The native internal page list is invalid.') }
        }
        for (const id of internalPages) hidden.add(id)
      }
    }
    const auxiliary = containers.sketchAuxiliaryPages
    if (auxiliary !== undefined && auxiliary !== null) {
      if (!isRecord(auxiliary)) {
        return { error: failure(layerTreeName, 'invalid_document_snapshot', 'The native auxiliary page metadata is invalid.') }
      }
      for (const id of Object.keys(auxiliary)) hidden.add(id)
    }
  }
  return { hidden }
}

export async function readSketchLayerTree(operation, args, context, terminalSignal, available = true) {
  if (!available) return failure(layerTreeName, 'unsupported_method', 'This bridge grant does not expose the document overview needed for a layer tree summary.')
  if (!isRecord(args) ||
      Object.keys(args).some(key => !Object.hasOwn(sketchLayerTreeTool.inputSchema.properties, key)) ||
      (args.layerID !== undefined && args.rootID !== undefined) ||
      (args.maxDepth !== undefined && args.depth !== undefined) ||
      (args.pageID !== undefined && !validId(args.pageID)) ||
      (args.layerID !== undefined && !validId(args.layerID)) ||
      (args.rootID !== undefined && !validId(args.rootID)) ||
      (args.maxDepth !== undefined && (!Number.isSafeInteger(args.maxDepth) || args.maxDepth < 0 || args.maxDepth > limits.depth)) ||
      (args.depth !== undefined && (!Number.isSafeInteger(args.depth) || args.depth < 0 || args.depth > limits.depth))) {
    return failure(layerTreeName, 'invalid_params', 'Supply optional exact pageID, one root layer selector, and a depth 0–64.')
  }
  const rootID = args.layerID ?? args.rootID
  const maxDepth = args.maxDepth ?? args.depth ?? limits.defaultDepth
  if (rootID !== undefined && args.pageID !== undefined) {
    return failure(layerTreeName, 'invalid_params', 'Scope by pageID or one root layer selector, not both.')
  }
  const read = await readDocument(operation, layerTreeName, args, { includeNodes: true }, context, terminalSignal)
  if (read.error) return read.error
  const { reply, document: doc } = read
  if (!validName(doc.name) || !Array.isArray(doc.pages) || !isRecord(doc.nodes) || !counter(doc.nodeCount)) {
    return failure(layerTreeName, 'invalid_document_snapshot', 'The native overview did not contain a complete layer tree.')
  }
  const hiddenResult = hiddenPageIds(doc)
  if (hiddenResult.error) return hiddenResult.error
  const hiddenPages = hiddenResult.hidden
  const all = new Set()
  const visibleNodes = new Set()
  const hiddenNodes = new Set()
  const pageRows = []
  for (const page of doc.pages) {
    if (!isRecord(page) || !validId(page.id) || !validName(page.name) || !Array.isArray(page.children)) {
      return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot has an invalid page.')
    }
    const isHiddenPage = hiddenPages.has(page.id)
    if (!isHiddenPage) {
      if (pageRows.length + 1 > limits.pages || page.children.length > limits.nodes) {
        return failure(layerTreeName, 'document_limit', 'The local document exceeds the layer-tree page or node limit; no partial summary was returned.')
      }
    }
    const todo = [...page.children].map(id => ({ id, depth: 0 }))
    while (todo.length) {
      const { id, depth } = todo.pop()
      if (!validId(id) || all.has(id) || !Object.hasOwn(doc.nodes, id) ||
          !isRecord(doc.nodes[id]) || doc.nodes[id].id !== id || !Array.isArray(doc.nodes[id].children)) {
        return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot has an incomplete or inconsistent layer tree.')
      }
      all.add(id)
      if (isHiddenPage) {
        hiddenNodes.add(id)
      } else {
        visibleNodes.add(id)
        if (visibleNodes.size > limits.nodes) {
          return failure(layerTreeName, 'document_limit', 'The local document exceeds the layer-tree node limit; no partial summary was returned.')
        }
      }
      const node = doc.nodes[id]
      if (!isHiddenPage && todo.length + node.children.length > limits.nodes) {
        return failure(layerTreeName, 'document_limit', 'The local document exceeds the layer-tree node limit; no partial summary was returned.')
      }
      for (let i = node.children.length - 1; i >= 0; i--) todo.push({ id: node.children[i], depth: depth + 1 })
    }
    if (!isHiddenPage) pageRows.push(page)
  }
  // Exclude hidden/protected external library pages from the user-query node budget.
  if (doc.nodeCount - hiddenNodes.size > limits.nodes) {
    return failure(layerTreeName, 'document_limit', 'The local document exceeds the layer-tree page or node limit; no partial summary was returned.')
  }
  // Validate legitimate unattached archived main components (and their subtrees)
  // that live in `doc.nodes` without being mounted under `pages[].children`.
  const unmounted = []
  for (const key of Object.keys(doc.nodes)) {
    if (all.has(key)) continue
    const node = doc.nodes[key]
    if (!validId(key) || !isRecord(node) || node.id !== key || !Array.isArray(node.children)) {
      return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot has an incomplete or inconsistent layer tree.')
    }
    unmounted.push(key)
  }
  const archivedNodes = new Set()
  if (unmounted.length) {
    const unmountedChildIds = new Set()
    for (const id of unmounted) {
      for (const childId of doc.nodes[id].children) {
        if (!validId(childId) || all.has(childId) || !Object.hasOwn(doc.nodes, childId)) {
          return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot has an incomplete or inconsistent layer tree.')
        }
        unmountedChildIds.add(childId)
      }
    }
    const archivedRoots = unmounted.filter(id => !unmountedChildIds.has(id))
    for (const rootId of archivedRoots) {
      const rootNode = doc.nodes[rootId]
      if (!rootNode.component && !rootNode.componentSet) {
        return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot does not contain the complete page layer trees.')
      }
      const stack = [rootId]
      while (stack.length) {
        const id = stack.pop()
        if (archivedNodes.has(id) || all.has(id) || !Object.hasOwn(doc.nodes, id)) {
          return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot has an incomplete or inconsistent layer tree.')
        }
        archivedNodes.add(id)
        for (const childId of doc.nodes[id].children) stack.push(childId)
      }
    }
    if (archivedNodes.size !== unmounted.length) {
      return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot does not contain the complete page layer trees.')
    }
  }
  if (all.size + archivedNodes.size !== doc.nodeCount) {
    return failure(layerTreeName, 'invalid_document_snapshot', 'The native snapshot does not contain the complete page layer trees.')
  }
  if (args.pageID !== undefined) {
    const page = pageRows.find(page => page.id === args.pageID)
    if (!page) return failure(layerTreeName, 'not_found', 'The requested page is not in the granted document.')
    pageRows.splice(0, pageRows.length, page)
  } else if (rootID !== undefined && !visibleNodes.has(rootID)) {
    return failure(layerTreeName, 'not_found', 'The requested root layer is not in the granted document.')
  }

  const lines = [], stack = []
  let truncated = false, visited = 0
  const visit = (id, depth) => {
    const node = doc.nodes[id]
    lines.push(layerLine(node, depth))
    visited++
    if (node.children.length && depth >= maxDepth) {
      truncated = true
      lines.push('  '.repeat(depth + 2) + `… ${node.children.length} child${node.children.length === 1 ? '' : 'ren'} omitted at maxDepth`)
      return
    }
    for (let i = node.children.length - 1; i >= 0; i--) stack.push({ id: node.children[i], depth: depth + 1 })
  }
  if (rootID !== undefined) {
    visit(rootID, 0)
    while (stack.length) {
      const { id, depth } = stack.pop()
      visit(id, depth)
    }
  } else {
    for (const page of pageRows) {
      lines.push(`Page ${escapeText(page.name)} id=${page.id}`)
      for (let i = page.children.length - 1; i >= 0; i--) stack.push({ id: page.children[i], depth: 0 })
      while (stack.length) {
        const { id, depth } = stack.pop()
        visit(id, depth)
      }
    }
  }
  const result = {
    format: layerTreeFormat, compatibility: 'partial-local', documentID: doc.id, fileName: doc.name,
    ...(args.pageID === undefined ? {} : { pageID: args.pageID }),
    ...(rootID === undefined ? {} : { rootID }),
    maxDepth, visited, truncated, text: lines.join('\n'),
  }
  if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) {
    return failure(layerTreeName, 'layer_tree_limit', 'The complete layer-tree summary exceeds the local output limit; request a page, root layer or smaller depth.')
  }
  return { ok: true, method: layerTreeName, documentId: reply.documentId, session: reply.session, revision: reply.revision, result }
}

export async function readSketchLibraries(operation, args, context, terminalSignal, available = true) {
  if (!available) return failure(librariesName, 'unsupported_method', 'This bridge grant does not expose the document snapshot needed for linked libraries.')
  if (!isRecord(args) || Object.keys(args).some(key => !Object.hasOwn(sketchLibrariesTool.inputSchema.properties, key)) ||
      (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset > 1000000)) ||
      (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > limits.libraries))) {
    return failure(librariesName, 'invalid_params', 'Supply optional exact guards and bounded offset/limit values.')
  }
  const read = await readDocument(operation, librariesName, args, {}, context, terminalSignal)
  if (read.error) return read.error
  const { reply, document: doc } = read
  const system = doc.designSystem
  if (system !== undefined && !isRecord(system)) {
    return failure(librariesName, 'invalid_document_snapshot', 'The native document library metadata is invalid.')
  }
  const libraries = system?.libraries
  let rows = []
  if (libraries !== undefined) {
    if (!isRecord(libraries)) return failure(librariesName, 'invalid_document_snapshot', 'The native document library list is invalid.')
    const entries = Object.entries(libraries)
    if (entries.length > limits.libraries) return failure(librariesName, 'library_limit', 'The local library list exceeds the bounded result limit.')
    for (const [id, library] of entries) {
      if (!isRecord(library) || !validId(id) || !validName(library.name) ||
          (library.version !== undefined && (!Number.isSafeInteger(library.version) || library.version < 0)) ||
          (library.componentIds !== undefined && (!Array.isArray(library.componentIds) || library.componentIds.some(componentId => !validId(componentId))))) {
        return failure(librariesName, 'invalid_document_snapshot', 'A linked library record is incomplete or malformed.')
      }
      rows.push({ id, name: library.name, ...(library.version === undefined ? {} : { version: library.version }), componentCount: Array.isArray(library.componentIds) ? library.componentIds.length : 0 })
    }
  }
  rows.sort((a, b) => a.id.localeCompare(b.id))
  const offset = args.offset ?? 0, limit = args.limit ?? 100
  const page = rows.slice(offset, offset + limit)
  const nextOffset = offset + limit < rows.length ? offset + limit : null
  const result = {
    format: librariesFormat, compatibility: 'partial-local', documentID: doc.id, fileName: doc.name,
    libraries: page, total: rows.length, offset, limit, nextOffset,
  }
  if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) {
    return failure(librariesName, 'library_limit', 'The complete library list exceeds the local output limit.')
  }
  return { ok: true, method: librariesName, documentId: reply.documentId, session: reply.session, revision: reply.revision, result }
}
