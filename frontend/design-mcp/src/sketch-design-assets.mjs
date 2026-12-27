import { isRecord } from './framing.mjs'

const name = 'get_design_assets'
const localFormat = 'futureox.sketch-local.assets.v1'
const limits = { nodes: 10000, swatchReceipts: 4096, rows: 1024, outputBytes: 48 * 1024 }
const capabilities = Object.freeze({
  symbol: 'design_component_list',
  'text-style': 'design_style_list',
  'frame-template': 'design_document_get',
  'graphic-template': 'design_document_get',
  'color-swatch': 'design_document_get',
  'layer-style': 'design_document_get',
})
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype'])
function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}
const id = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !UNSAFE_TEXT_RE.test(value) &&
  !hasLoneSurrogate(value) &&
  !FORBIDDEN_IDS.has(value)
const validName = value =>
  typeof value === 'string' &&
  !UNSAFE_TEXT_RE.test(value) &&
  !hasLoneSurrogate(value)
const wireUuid = value => typeof value === 'string' && value.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const counter = value => Number.isSafeInteger(value) && value >= 0
const failure = (code, message) => ({ ok: false, method: name, error: { code, message } })

function nativeAssetFailure(reply) {
  const code = typeof reply?.error?.code === 'string' ? reply.error.code.toLowerCase() : ''
  if (code === 'document_mismatch') return failure('document_mismatch', 'The requested document is not granted.')
  if (['session_mismatch', 'stale_session', 'session_closed'].includes(code)) {
    return failure('session_mismatch', 'The requested editor session is not granted.')
  }
  if (['revision_mismatch', 'revision_conflict', 'stale_revision', 'stale_notification_revision'].includes(code)) {
    return failure('revision_mismatch', 'The document changed; read the current overview before retrying.')
  }
  return failure('assets_unavailable', 'The fenced asset read did not complete. Refresh the document overview before retrying.')
}

export const sketchAssets = {
  name,
  description: 'Read document-local component sources, shared text and document-owned layer styles, explicitly marked Frame or Graphic templates, or admitted document-local Sketch swatch identifiers in the granted Futureox document. This is a partial Futureox-local contract; no rendering or file export.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['kind'],
    properties: {
      kind: { type: 'string', enum: Object.keys(capabilities) },
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}

export function sketchAssetKinds(nativeNames) {
  if (!nativeNames.has('design_document_get')) return []
  const kinds = ['symbol', 'text-style'].filter(kind => nativeNames.has(capabilities[kind]))
  // Keep the overview-only grant unchanged; extend only the existing asset
  // catalog when the same authorized document read exposes typed Frames.
  if (kinds.length) kinds.push('frame-template', 'graphic-template', 'color-swatch')
  if (nativeNames.has(capabilities['text-style'])) kinds.push('layer-style')
  return kinds
}

function collectOwnershipExclusions(snapshot, invalid) {
  const protectedPages = new Set()
  const foreignNodes = new Set()
  const system = snapshot.designSystem
  if (system !== undefined && system !== null && !isRecord(system)) return { ok: false, error: invalid() }
  for (const libraries of [snapshot.libraries, system?.libraries]) {
    if (libraries === undefined || libraries === null) continue
    if (!isRecord(libraries)) return { ok: false, error: invalid() }
    for (const library of Object.values(libraries)) {
      if (!isRecord(library)) return { ok: false, error: invalid() }
      if (library.pageId !== undefined && library.pageId !== null) {
        if (!id(library.pageId)) return { ok: false, error: invalid() }
        protectedPages.add(library.pageId)
      }
      if (library.componentIds !== undefined) {
        if (!Array.isArray(library.componentIds)) return { ok: false, error: invalid() }
        for (const cid of library.componentIds) {
          if (typeof cid !== 'string') return { ok: false, error: invalid() }
          if (cid) foreignNodes.add(cid)
        }
      }
      if (library.nodeMap !== undefined) {
        if (!isRecord(library.nodeMap)) return { ok: false, error: invalid() }
        for (const nid of Object.values(library.nodeMap)) {
          if (typeof nid !== 'string') return { ok: false, error: invalid() }
          if (nid) foreignNodes.add(nid)
        }
      }
    }
  }
  if (system?.sketchContainers !== undefined) {
    if (!isRecord(system.sketchContainers)) return { ok: false, error: invalid() }
    const figDocument = system.sketchContainers.figDocument
    if (figDocument !== undefined) {
      if (!isRecord(figDocument)) return { ok: false, error: invalid() }
      if (figDocument.internalPages !== undefined) {
        if (!Array.isArray(figDocument.internalPages)) return { ok: false, error: invalid() }
        for (const pageId of figDocument.internalPages) {
          if (typeof pageId !== 'string') return { ok: false, error: invalid() }
          if (pageId) protectedPages.add(pageId)
        }
      }
    }
    const auxiliaryPages = system.sketchContainers.sketchAuxiliaryPages
    if (auxiliaryPages !== undefined) {
      if (!isRecord(auxiliaryPages)) return { ok: false, error: invalid() }
      for (const pageId of Object.keys(auxiliaryPages)) {
        if (pageId) protectedPages.add(pageId)
      }
    }
  }
  return { ok: true, protectedPages, foreignNodes }
}

function collectEditablePageNodes(snapshot, documentId, { protectedPages, foreignNodes }, overLimit, invalid) {
  if (!isRecord(snapshot) || snapshot.id !== documentId || !counter(snapshot.nodeCount) ||
      !isRecord(snapshot.nodes) || !Array.isArray(snapshot.pages)) {
    return { ok: false, error: invalid() }
  }
  if (snapshot.nodeCount > limits.nodes) return { ok: false, error: overLimit() }
  const entries = Object.entries(snapshot.nodes)
  if (entries.length > limits.nodes) return { ok: false, error: overLimit() }
  if (entries.length !== snapshot.nodeCount || entries.some(([key, node]) => !id(key) || !isRecord(node) || key !== node.id)) {
    return { ok: false, error: invalid() }
  }
  // Exclude entire protected subtrees before visiting editable pages. A
  // duplicate reference on a user page must not reclassify a library variant.
  const seenPages = new Set()
  const excluded = new Set()
  const excludedSeeds = []
  const editable = []
  for (const page of snapshot.pages) {
    if (!isRecord(page) || !id(page.id) || seenPages.has(page.id) || !Array.isArray(page.children)) {
      return { ok: false, error: invalid() }
    }
    seenPages.add(page.id)
    if (page.internalOnly === true || protectedPages.has(page.id)) {
      for (const key of page.children) excludedSeeds.push(key)
    } else editable.push(page)
  }
  for (const key of foreignNodes) if (Object.hasOwn(snapshot.nodes, key)) excludedSeeds.push(key)
  const excludedState = new Map()
  for (const seed of excludedSeeds) {
    const stack = [[seed, 0]]
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const nodeId = frame[0]
      if (frame[1] === 0) {
        if (!id(nodeId) || !Object.hasOwn(snapshot.nodes, nodeId)) return { ok: false, error: invalid() }
        const state = excludedState.get(nodeId)
        if (state === 1) return { ok: false, error: invalid() }
        if (state === 2) { stack.pop(); continue }
        excludedState.set(nodeId, 1)
        excluded.add(nodeId)
        const { children } = snapshot.nodes[nodeId]
        if (children !== undefined && !Array.isArray(children)) return { ok: false, error: invalid() }
        frame[1] = 1
        if (children) {
          for (let i = children.length - 1; i >= 0; i -= 1) stack.push([children[i], 0])
        }
      } else {
        excludedState.set(nodeId, 2)
        stack.pop()
      }
    }
  }

  const visitState = new Map()
  const localNodes = []
  for (const page of editable) {
    for (const rootId of page.children) {
      const stack = [[rootId, 0]]
      while (stack.length) {
        const frame = stack[stack.length - 1]
        const nodeId = frame[0]
        if (frame[1] === 0) {
          if (!id(nodeId) || !Object.hasOwn(snapshot.nodes, nodeId)) return { ok: false, error: invalid() }
          if (excluded.has(nodeId)) { stack.pop(); continue }
          const state = visitState.get(nodeId)
          if (state === 1) return { ok: false, error: invalid() }
          if (state === 2) { stack.pop(); continue }
          const node = snapshot.nodes[nodeId]
          visitState.set(nodeId, 1)
          localNodes.push(node)
          if (node.children !== undefined && !Array.isArray(node.children)) return { ok: false, error: invalid() }
          frame[1] = 1
          if (node.children) {
            for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push([node.children[i], 0])
          }
        } else {
          visitState.set(nodeId, 2)
          stack.pop()
        }
      }
    }
  }
  return { ok: true, nodes: localNodes }
}

function collectLocalStyles(snapshot, documentId, allowedKinds, overLimit, invalid) {
  if (!isRecord(snapshot) || snapshot.id !== documentId) return { ok: false, error: invalid() }
  const system = snapshot.designSystem
  if (system == null) return { ok: true, rows: [] }
  if (!isRecord(system) || (system.styles !== undefined && !isRecord(system.styles)) ||
      (system.sketchContainers !== undefined && !isRecord(system.sketchContainers)) ||
      (system.libraries !== undefined && !isRecord(system.libraries))) {
    return { ok: false, error: invalid() }
  }
  const entries = Object.entries(system.styles ?? {})
  if (entries.length > limits.nodes) return { ok: false, error: overLimit() }
  const bag = system.sketchContainers ?? {}
  const idMap = bag.sharedStyleIds
  if (idMap !== undefined && !isRecord(idMap)) return { ok: false, error: invalid() }
  const styleKey = key => wireUuid(key) ? key.toUpperCase() : key
  const foreign = new Set()
  // Match the native export ownership exclusion, without exposing archive
  // data or opening a linked library.
  for (const field of ['foreignLayerStyles', 'foreignTextStyles']) {
    const group = bag[field]
    if (group === undefined) continue
    if (!Array.isArray(group)) return { ok: false, error: invalid() }
    if (group.length > limits.nodes) return { ok: false, error: overLimit() }
    for (const entry of group) {
      const wire = entry?.localSharedStyle?.do_objectID
      if (!id(wire)) return { ok: false, error: invalid() }
      foreign.add(styleKey(wire))
    }
  }
  const installedStyles = bag.sketchInstalledStyles
  if (installedStyles !== undefined) {
    if (!isRecord(installedStyles)) return { ok: false, error: invalid() }
    const installedEntries = Object.entries(installedStyles)
    if (installedEntries.length > limits.nodes) return { ok: false, error: overLimit() }
    for (const [key, libraryId] of installedEntries) {
      if (!id(key) || !id(libraryId)) return { ok: false, error: invalid() }
      foreign.add(styleKey(key))
    }
  }
  if (idMap) {
    const mapped = Object.entries(idMap)
    if (mapped.length > limits.nodes) return { ok: false, error: overLimit() }
    for (const [wire, key] of mapped) {
      if (!foreign.has(styleKey(wire))) continue
      if (!id(key)) return { ok: false, error: invalid() }
      foreign.add(styleKey(key))
    }
  }
  if (entries.some(([key, style]) => !id(key) || !isRecord(style) || !['paint', 'text', 'effect', 'grid'].includes(style.kind))) {
    return { ok: false, error: invalid() }
  }
  const rows = entries
    .filter(([key, style]) => allowedKinds.includes(style.kind) && !foreign.has(styleKey(key)) && !key.includes('/'))
    .map(([styleId, style]) => ({ id: styleId, name: style.name, kind: style.kind }))
  return { ok: true, rows }
}

export async function discoverSketchAssets(operation, kinds, args, context, terminalSignal) {
  if (!isRecord(args) || Object.keys(args).some(key => !Object.hasOwn(sketchAssets.inputSchema.properties, key)) ||
      (args.targetDocumentID !== undefined && !id(args.targetDocumentID)) ||
      (args.expectedSession !== undefined && !counter(args.expectedSession)) ||
      (args.expectedRevision !== undefined && !counter(args.expectedRevision)) ||
      typeof args.kind !== 'string' || !args.kind) {
    return failure('invalid_params', 'Supply kind with optional exact targetDocumentID, expectedSession and expectedRevision guards.')
  }
  if (!Object.hasOwn(capabilities, args.kind)) return failure('unsupported_asset_kind', 'This local catalog reads only component sources, text styles, document-owned layer styles, explicitly marked Frame or Graphic templates, and admitted document-local Sketch swatches.')
  if (!kinds.includes(args.kind)) return failure('asset_kind_unavailable', 'This bridge grant does not expose this asset kind.')
  const { documentId, session } = operation.target
  if (args.targetDocumentID !== undefined && args.targetDocumentID !== documentId) return failure('document_mismatch', 'The requested document is not granted.')
  if (args.expectedSession !== undefined && args.expectedSession !== session) return failure('session_mismatch', 'The requested editor session is not granted.')

  const isSymbol = args.kind === 'symbol'
  const isGraphic = args.kind === 'graphic-template'
  const isTemplate = isGraphic || args.kind === 'frame-template'
  const isSwatch = args.kind === 'color-swatch'
  const isLayerStyle = args.kind === 'layer-style'
  const isTextStyle = args.kind === 'text-style'
  const params = isTemplate || isSymbol ? { includeNodes: true } : {}
  const expectedRevision = args.expectedRevision
  const reply = await operation.callTool('design_document_get', { params, documentId, session,
    ...(expectedRevision === undefined ? {} : { expectedRevision }) }, context)
  context?.signal?.throwIfAborted()
  terminalSignal?.throwIfAborted()
  if (reply?.ok !== true) return nativeAssetFailure(reply)
  if (reply.documentId !== documentId || reply.session !== session || !counter(reply.revision) ||
      (expectedRevision !== undefined && reply.revision !== expectedRevision)) {
    return failure('invalid_assets_snapshot', 'The native receipt does not match the requested document, session, revision, or asset list.')
  }
  const revision = reply.revision
  const overLimit = () => failure('asset_limit', 'The local inventory exceeds the result limit; no partial list was returned.')
  let rows = reply.result
  if (isTemplate || isSymbol) {
    const snapshot = reply.result
    const invalid = () => failure('invalid_assets_snapshot', isTemplate
      ? 'The native document is not a complete template source.'
      : 'The native document is not a complete symbol source.')
    if (!isRecord(snapshot)) return invalid()
    const ownership = collectOwnershipExclusions(snapshot, invalid)
    if (!ownership.ok) return ownership.error
    const walked = collectEditablePageNodes(snapshot, documentId, ownership, overLimit, invalid)
    if (!walked.ok) return walked.error
    if (isTemplate) {
      // Match the native Sketch Components view's typed template predicate;
      // traverse only editable user pages and exclude component definitions.
      rows = walked.nodes.filter(node =>
        node.kind === 'frame' && node.sketchTemplate === true && (node.graphic === true) === isGraphic &&
        node.instanceOrigin == null && node.instance == null && !node.component && !node.componentSet)
    } else {
      rows = walked.nodes
        .filter(node => isRecord(node.component) && !node.componentSet && node.instanceOrigin == null)
        .map(node => ({ id: node.id, name: node.name, componentSet: false }))
    }
  }
  if (isSwatch) {
    const snapshot = reply.result
    if (!isRecord(snapshot) || snapshot.id !== documentId) {
      return failure('invalid_assets_snapshot', 'The native document is not a bound swatch snapshot.')
    }
    const system = snapshot.designSystem
    if (system != null && (!isRecord(system) ||
        (system.sketchContainers !== undefined && !isRecord(system.sketchContainers)))) {
      return failure('invalid_assets_snapshot', 'The native swatch metadata is invalid.')
    }
    const foreignSwatchWires = new Set()
    const foreignSwatches = system?.sketchContainers?.foreignSwatches
    if (foreignSwatches !== undefined) {
      if (!Array.isArray(foreignSwatches)) {
        return failure('invalid_assets_snapshot', 'The native swatch metadata is invalid.')
      }
      if (foreignSwatches.length > limits.nodes) return overLimit()
      for (const entry of foreignSwatches) {
        const localWire = entry?.localSwatch?.do_objectID
        if (!wireUuid(localWire)) return failure('invalid_assets_snapshot', 'The native foreign swatch has no valid identifier.')
        foreignSwatchWires.add(localWire.toUpperCase())
      }
    }
    const receipt = system?.sketchContainers?.sketchSwatchVariables
    if (receipt === undefined) rows = []
    else {
      if (!isRecord(receipt) || !isRecord(system.variables)) {
        return failure('invalid_assets_snapshot', 'The native swatch receipt is not a complete identity map.')
      }
      const entries = Object.entries(receipt)
      if (entries.length > limits.swatchReceipts) return overLimit()
      rows = []
      // Local admitted swatches match the client's local ownership predicate:
      // non-namespaced local color variables mapped to a valid Sketch wire UUID
      // (which syncSketchSwatchTables uppercases or assigns for non-UUID local keys).
      for (const [key, wire] of entries) {
        if (!id(key) || !wireUuid(wire)) {
          return failure('invalid_assets_snapshot', 'The native swatch receipt contains an invalid identifier or wire UUID.')
        }
        if (key.includes('/')) continue
        if (foreignSwatchWires.has(key.toUpperCase()) || foreignSwatchWires.has(wire.toUpperCase())) continue
        if (!Object.hasOwn(system.variables, key)) continue
        const variable = system.variables[key]
        if (!isRecord(variable)) {
          return failure('invalid_assets_snapshot', 'The native swatch variable metadata is invalid.')
        }
        if (variable.kind !== 'color') continue
        if (variable.collection !== undefined) {
          if (typeof variable.collection !== 'string') {
            return failure('invalid_assets_snapshot', 'The native swatch variable collection is invalid.')
          }
          if (variable.collection.includes('/')) continue
        }
        rows.push({ id: key, name: variable.name })
      }
    }
  }
  if (isLayerStyle || isTextStyle) {
    const invalid = () => failure('invalid_assets_snapshot', isLayerStyle
      ? 'The native document metadata is not a complete layer style source.'
      : 'The native document metadata is not a complete text style source.')
    const collected = collectLocalStyles(
      reply.result,
      documentId,
      isLayerStyle ? ['paint', 'effect'] : ['text'],
      overLimit,
      invalid,
    )
    if (!collected.ok) return collected.error
    rows = collected.rows
  }
  if (!Array.isArray(rows)) return failure('invalid_assets_snapshot', 'The native asset list is not available.')
  if (rows.length > limits.rows) return overLimit()
  const items = [], seen = new Set()
  for (const row of rows) {
    if (!isRecord(row) || !id(row.id) || !validName(row.name) || seen.has(row.id) ||
        (isSymbol ? typeof row.componentSet !== 'boolean' : !isTemplate && !isSwatch &&
          (isLayerStyle ? !['paint', 'effect'].includes(row.kind) : row.kind !== 'text'))) {
      return failure('invalid_assets_snapshot', 'The native receipt contains an invalid or duplicate asset.')
    }
    seen.add(row.id)
    // Component-set wrappers are not individual reusable component sources.
    if (isSymbol && row.componentSet) continue
    items.push({ id: row.id, name: row.name })
  }
  const result = { format: localFormat, compatibility: 'partial-local', scope: 'present-in-granted-document', kind: args.kind, items }
  // Never substitute a successful empty or truncated result.
  if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) return overLimit()
  return { ok: true, method: name, documentId, session, revision, result }
}
