import { isRecord } from './framing.mjs'

const name = 'get_design_assets'
const localFormat = 'futureox.sketch-local.assets.v1'
const limits = { nodes: 10000, swatchReceipts: 4096, rows: 1024, outputBytes: 48 * 1024 }
const sources = Object.freeze({ symbol: 'design_component_list', 'text-style': 'design_style_list', 'frame-template': 'design_document_get', 'graphic-template': 'design_document_get', 'color-swatch': 'design_document_get', 'layer-style': 'design_document_get' })
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const wireUuid = value => typeof value === 'string' && value.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const counter = value => Number.isSafeInteger(value) && value >= 0
const failure = (code, message) => ({ ok: false, method: name, error: { code, message } })

export const sketchAssets = {
  name,
  description: 'Read component sources, shared text and document-owned layer styles, explicitly marked Frame or Graphic templates, or admitted document-local Sketch swatch identifiers in the granted Futureox document. This is a partial Futureox-local contract; no rendering or file export.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['kind'],
    properties: {
      kind: { type: 'string', enum: Object.keys(sources) },
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}

export function sketchAssetKinds(nativeNames) {
  const kinds = ['symbol', 'text-style'].filter(kind => nativeNames.has(sources[kind]))
  // Keep the overview-only grant unchanged; extend only the existing asset
  // catalog when the same authorized document read exposes typed Frames.
  if (kinds.length && nativeNames.has(sources['frame-template'])) kinds.push('frame-template', 'graphic-template', 'color-swatch')
  if (nativeNames.has(sources['text-style']) && nativeNames.has(sources['layer-style'])) kinds.push('layer-style')
  return kinds
}

export async function discoverSketchAssets(operation, kinds, args, context, terminalSignal) {
  if (!isRecord(args) || Object.keys(args).some(key => !Object.hasOwn(sketchAssets.inputSchema.properties, key)) ||
      (args.targetDocumentID !== undefined && !id(args.targetDocumentID)) ||
      (args.expectedSession !== undefined && !counter(args.expectedSession)) ||
      (args.expectedRevision !== undefined && !counter(args.expectedRevision)) ||
      typeof args.kind !== 'string' || !args.kind) {
    return failure('invalid_params', 'Supply kind with optional exact targetDocumentID, expectedSession and expectedRevision guards.')
  }
  if (!Object.hasOwn(sources, args.kind)) return failure('unsupported_asset_kind', 'This local catalog reads only component sources, text styles, document-owned layer styles, explicitly marked Frame or Graphic templates, and admitted document-local Sketch swatches.')
  if (!kinds.includes(args.kind)) return failure('asset_kind_unavailable', 'This bridge grant does not expose this asset kind.')
  const { documentId, session } = operation.target
  if (args.targetDocumentID !== undefined && args.targetDocumentID !== documentId) return failure('document_mismatch', 'The requested document is not granted.')
  if (args.expectedSession !== undefined && args.expectedSession !== session) return failure('session_mismatch', 'The requested editor session is not granted.')

  const isSymbol = args.kind === 'symbol'
  const isGraphic = args.kind === 'graphic-template'
  const isTemplate = isGraphic || args.kind === 'frame-template'
  const isSwatch = args.kind === 'color-swatch'
  const isLayerStyle = args.kind === 'layer-style'
  const params = isSymbol || isSwatch || isLayerStyle ? {} : isTemplate ? { includeNodes: true } : { kind: 'text' }
  const expectedRevision = args.expectedRevision
  const reply = await operation.callTool(sources[args.kind], { params, documentId, session,
    ...(expectedRevision === undefined ? {} : { expectedRevision }) }, context)
  context?.signal?.throwIfAborted()
  terminalSignal?.throwIfAborted()
  if (reply?.ok !== true) return failure('assets_unavailable', 'The fenced asset read did not complete. Refresh the document overview before retrying.')
  if (reply.documentId !== documentId || reply.session !== session || !counter(reply.revision) ||
      (expectedRevision !== undefined && reply.revision !== expectedRevision)) {
    return failure('invalid_assets_snapshot', 'The native receipt does not match the requested document, session, revision, or asset list.')
  }
  const revision = reply.revision
  const overLimit = () => failure('asset_limit', 'The local inventory exceeds the result limit; no partial list was returned.')
  let rows = reply.result
  if (isTemplate) {
    const snapshot = reply.result
    if (!isRecord(snapshot) || snapshot.id !== documentId || !counter(snapshot.nodeCount) || !isRecord(snapshot.nodes)) {
      return failure('invalid_assets_snapshot', 'The native document is not a complete template source.')
    }
    if (snapshot.nodeCount > limits.nodes) return overLimit()
    const entries = Object.entries(snapshot.nodes)
    if (entries.length > limits.nodes) return overLimit()
    if (entries.length !== snapshot.nodeCount || entries.some(([key, node]) => !isRecord(node) || key !== node.id)) {
      return failure('invalid_assets_snapshot', 'The native document is not a complete template source.')
    }
    // Match the native Sketch Components view's typed template predicate;
    // never infer templates from ordinary Frames or Graphics.
    rows = entries.map(([, node]) => node).filter(node =>
      node.kind === 'frame' && node.sketchTemplate === true && (node.graphic === true) === isGraphic && node.instanceOrigin == null)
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
    const receipt = system?.sketchContainers?.sketchSwatchVariables
    if (receipt === undefined) rows = []
    else {
      if (!isRecord(receipt) || !isRecord(system.variables)) {
        return failure('invalid_assets_snapshot', 'The native swatch receipt is not a complete identity map.')
      }
      const entries = Object.entries(receipt)
      if (entries.length > limits.swatchReceipts) return overLimit()
      const foreignSwatchWires = new Set()
      const foreignSwatches = system.sketchContainers?.foreignSwatches
      if (foreignSwatches !== undefined) {
        if (!Array.isArray(foreignSwatches)) {
          return failure('invalid_assets_snapshot', 'The native swatch metadata is invalid.')
        }
        if (foreignSwatches.length > limits.nodes) return overLimit()
        for (const entry of foreignSwatches) {
          const localWire = entry?.localSwatch?.do_objectID
          if (typeof localWire === 'string' && localWire) foreignSwatchWires.add(localWire.toUpperCase())
        }
      }
      rows = []
      // Local admitted swatches match the client's local ownership predicate:
      // non-namespaced local color variables mapped to a valid Sketch wire UUID
      // (which syncSketchSwatchTables uppercases or assigns for non-UUID local keys).
      for (const [key, wire] of entries) {
        if (!id(key) || key.includes('/') || !wireUuid(wire) || !Object.hasOwn(system.variables, key)) continue
        if (foreignSwatchWires.has(key.toUpperCase()) || foreignSwatchWires.has(wire.toUpperCase())) continue
        const variable = system.variables[key]
        if (!isRecord(variable) || variable.kind !== 'color') continue
        if (variable.collection !== undefined && (typeof variable.collection !== 'string' || variable.collection.includes('/'))) continue
        rows.push({ id: key, name: variable.name })
      }
    }
  }
  if (isLayerStyle) {
    const snapshot = reply.result
    const invalid = () => failure('invalid_assets_snapshot', 'The native document metadata is not a complete layer style source.')
    if (!isRecord(snapshot) || snapshot.id !== documentId) return invalid()
    const system = snapshot.designSystem
    if (system == null) rows = []
    else {
      if (!isRecord(system) || !isRecord(system.styles) ||
          (system.sketchContainers !== undefined && !isRecord(system.sketchContainers)) ||
          (system.libraries !== undefined && !isRecord(system.libraries))) return invalid()
      const entries = Object.entries(system.styles)
      if (entries.length > limits.nodes) return overLimit()
      const bag = system.sketchContainers ?? {}
      const idMap = bag.sharedStyleIds
      if (idMap !== undefined && !isRecord(idMap)) return invalid()
      const foreign = new Set()
      // Match the native export ownership exclusion, without exposing archive
      // data or opening a linked library.
      for (const field of ['foreignLayerStyles', 'foreignTextStyles']) {
        const group = bag[field]
        if (group === undefined) continue
        if (!Array.isArray(group)) return invalid()
        if (group.length > limits.nodes) return overLimit()
        for (const entry of group) {
          const wire = entry?.localSharedStyle?.do_objectID
          if (!id(wire)) return invalid()
          foreign.add(wire)
          if (idMap && Object.hasOwn(idMap, wire)) {
            if (!id(idMap[wire])) return invalid()
            foreign.add(idMap[wire])
          }
        }
      }
      const installedStyles = bag.sketchInstalledStyles
      if (installedStyles !== undefined) {
        if (!isRecord(installedStyles)) return invalid()
        const installedEntries = Object.entries(installedStyles)
        if (installedEntries.length > limits.nodes) return overLimit()
        for (const [styleKey, libraryId] of installedEntries) {
          if (!id(styleKey) || !id(libraryId)) return invalid()
          foreign.add(styleKey)
        }
      }
      if (entries.some(([, style]) => !isRecord(style) || !['paint', 'text', 'effect', 'grid'].includes(style.kind))) return invalid()
      rows = entries.filter(([key, style]) =>
        (style.kind === 'paint' || style.kind === 'effect') && !foreign.has(key) && !key.includes('/'))
        .map(([styleId, style]) => ({ id: styleId, name: style.name, kind: style.kind }))
    }
  }
  if (!Array.isArray(rows)) return failure('invalid_assets_snapshot', 'The native asset list is not available.')
  if (rows.length > limits.rows) return overLimit()
  const items = [], seen = new Set()
  for (const row of rows) {
    if (!isRecord(row) || !id(row.id) || typeof row.name !== 'string' || seen.has(row.id) ||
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
