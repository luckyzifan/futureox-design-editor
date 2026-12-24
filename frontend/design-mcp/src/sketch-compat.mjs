import { isRecord } from './framing.mjs'
import { canReadSketchLayerPreview, readSketchLayerPreview, sketchLayerPreviewTool } from './sketch-layer-preview.mjs'
import { discoverSketchAssets, sketchAssetKinds, sketchAssets } from './sketch-design-assets.mjs'
import { canReadSymbolOverrides, readSymbolOverrides, symbolOverrides } from './sketch-symbol-overrides.mjs'
import { canReadSketchLayerTree, canReadSketchLibraries, readSketchLayerTree, readSketchLibraries, sketchLayerTreeTool, sketchLibrariesTool } from './sketch-layer-tree.mjs'
import { callSketchCommentTool, isSketchCommentTool, sketchCommentTools } from './sketch-comments.mjs'

const limits = Object.freeze({ pages: 64, nodes: 10000, frames: 512, outputBytes: 96 * 1024 })
const format = 'futureox.sketch-local.v1'
const guides = Object.freeze({
  mcp: 'This is the partial local Sketch compatibility catalog in Futureox, not a Sketch application or HTTP service. It uses the existing authorized desktop bridge; read-only grants expose only read tools, while write-authorized grants may also offer bounded local comment, scale, component and stack writes. Call get_document_info to inspect the granted document, get_layer_tree_summary for a bounded layer hierarchy, and get_libraries for embedded local libraries. If offered, get_design_assets reads narrowly scoped local asset identifiers using the same document, session and revision. If offered, get_symbol_overrides reads direct text overrides for one attached local component instance. If offered, get_comments reads local review threads and save_comment, edit_comment and delete_comment manage them with explicit revision guards. Sketch symbols and stacks map to bounded Futureox component and layout operations only when listed by this grant. Native Sketch app screenshots, arbitrary code execution (run_code), remote Workspace comments and asset preset export are not supported. If get_screenshot is in this grant’s catalog, it returns a bounded Futureox CPU preview of one named-by-ID layer, not app pixels. This optional tool requires a runtime with zlib.crc32 (Node 22.2+ on Node 22); guides and document reads do not. For Futureox-native tools use the default catalog instead.',
  use: 'Resolve the target in the returned page and frame lists by its local ID, not by name. Frames have local model dimensions and positions. The overview does not inspect selections or resolve Section membership. Use get_layer_tree_summary with an optional pageID or layerID and maxDepth to inspect structure before editing; truncated lines are not empty layers. For a rendered local layer call get_screenshot with the exact document and layer IDs if granted; a large layer may be uniformly scaled down to fit 1024 pixels per side. Writes appear only when the desktop grant allows them and require current documentId, session and expectedRevision guards. Local comments are automation-authored and never published remotely. For a rich native inspection switch to the default Futureox Design catalog.',
})
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const overviewOperation = 'design_document_get'
const passThroughPrefixes = ['design_component_', 'design_layout_']
const isPassThroughName = name => name === 'design_selection_scale' ||
  passThroughPrefixes.some(prefix => name.startsWith(prefix))
const passThroughTools = tools => tools.filter(tool =>
  isPassThroughName(tool.name) && tool.annotations?.readOnlyHint === false)
const passThroughOutput = tool => ({
  ...tool,
  description: `Sketch-local partial write bridge to the granted Futureox ${tool.name} operation. ${tool.description}`,
})
const guide = {
  name: 'get_guide', description: 'Read original local Futureox help for this partial Sketch compatibility catalog.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['topic'], properties: { topic: { type: 'string', enum: ['mcp', 'use'] } } },
  annotations: readOnly,
}
const info = {
  name: 'get_document_info', description: 'Read the authorized Futureox document overview and immediate page Frames/Graphics. This is a partial local Sketch-compatible view.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 } } },
  annotations: readOnly,
}
const error = (method, code, message) => ({ ok: false, method, error: { code, message } })
const validCounter = value => Number.isSafeInteger(value) && value >= 0
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const validName = value => typeof value === 'string'
const unavailableFor = (assetKinds, names) => [
  ...(canReadSketchLayerTree(names) ? [] : ['get_layer_tree_summary']),
  ...(assetKinds.length ? [] : ['get_design_assets']),
  ...(canReadSketchLibraries(names) ? [] : ['get_libraries']),
  ...(names.has('design_review_list') ? [] : ['get_comments']),
  'run_code',
]
const assetKindsFor = names => names.has(overviewOperation) ? sketchAssetKinds(names) : []

function documentOverview(reply, target, assetKinds, names) {
  if (reply?.ok !== true) {
    return error(info.name, 'document_unavailable', 'The granted document could not be read.')
  }
  const doc = reply.result
  if (!isRecord(doc) || reply.documentId !== target.documentId || reply.session !== target.session ||
      !validCounter(reply.revision) || doc.id !== target.documentId || !validName(doc.name) ||
      !Array.isArray(doc.pages) || !isRecord(doc.nodes) || !validCounter(doc.nodeCount)) {
    return error(info.name, 'invalid_document_snapshot', 'The native overview did not match the granted document and editor session.')
  }
  const tooLarge = () => error(info.name, 'document_limit', 'The local overview exceeds the page, node, frame or size limit; no partial overview was returned.')
  if (doc.pages.length > limits.pages || doc.nodeCount > limits.nodes) return tooLarge()
  let frameCount = 0
  const all = new Set()
  const pages = []
  for (const page of doc.pages) {
    if (!isRecord(page) || !validId(page.id) || !validName(page.name) || !Array.isArray(page.children)) {
      return error(info.name, 'invalid_document_snapshot', 'The native snapshot has an invalid page.')
    }
    if (page.children.length > limits.nodes) return tooLarge()
    let layerCount = 0
    const todo = [...page.children].map(id => ({ id, root: true }))
    const frames = []
    while (todo.length) {
      const { id, root } = todo.pop()
      if (!validId(id) || all.has(id) || !Object.hasOwn(doc.nodes, id) ||
          !isRecord(doc.nodes[id]) || doc.nodes[id].id !== id || !Array.isArray(doc.nodes[id].children)) {
        return error(info.name, 'invalid_document_snapshot', 'The native snapshot has an incomplete or inconsistent layer tree.')
      }
      all.add(id)
      if (all.size > limits.nodes) return tooLarge()
      layerCount++
      const node = doc.nodes[id]
      if (root && node.kind === 'frame') {
        if (++frameCount > limits.frames) return tooLarge()
        const transform = node.transform
        if (!validName(node.name) || !Array.isArray(transform) || transform.length !== 6 ||
            !transform.every(Number.isFinite) || !Number.isFinite(node.width) || !Number.isFinite(node.height)) {
          return error(info.name, 'invalid_document_snapshot', 'The native snapshot has invalid frame geometry.')
        }
        frames.push({ id, name: node.name, type: node.graphic ? 'Graphic' : 'Frame',
          x: transform[4], y: transform[5], width: node.width, height: node.height })
      }
      if (todo.length + node.children.length > limits.nodes) return tooLarge()
      for (const childId of node.children) todo.push({ id: childId, root: false })
    }
    pages.push({ id: page.id, name: page.name, layerCount, frames: frames.reverse() })
  }
  if (all.size !== doc.nodeCount) {
    return error(info.name, 'invalid_document_snapshot', 'The native snapshot does not contain the complete page layer trees.')
  }
  const result = { format, compatibility: 'partial-local', documentID: doc.id, fileName: doc.name, fileNameSource: 'authored-document-name', pages,
    frameScope: 'immediate-page-frames-and-graphics', assetKinds, unsupported: unavailableFor(assetKinds, names) }
  if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) return tooLarge()
  return { ok: true, method: info.name, documentId: reply.documentId, session: reply.session, revision: reply.revision, result }
}

/** The connector is supplied by the host, never by an MCP request. */
export class SketchCompatibilityBackend {
  constructor({ connect, terminalSignal, close }) {
    this.connect = connect
    this.terminalSignal = terminalSignal
    this.closeBackend = close
  }

  get toolCatalogStatic() { return true }

  async authorizedOperation(context) {
    context?.signal?.throwIfAborted()
    this.terminalSignal?.throwIfAborted()
    const operation = await this.connect()
    context?.signal?.throwIfAborted()
    this.terminalSignal?.throwIfAborted()
    if (!validId(operation?.target?.documentId) || !validCounter(operation.target.session)) {
      throw new Error('A document-bound desktop bridge grant is required for the Sketch compatibility catalog.')
    }
    return operation
  }

  async listTools(context) {
    const operation = await this.authorizedOperation(context)
    const native = operation.listTools()
    const names = new Set(native.map(tool => tool.name))
    const assetKinds = assetKindsFor(names)
    return [guide, ...(names.has(overviewOperation) ? [info, sketchLayerTreeTool, sketchLibrariesTool] : []),
      ...sketchCommentTools(names),
      ...(assetKinds.length ? [{ ...sketchAssets, inputSchema: { ...sketchAssets.inputSchema, properties: {
        ...sketchAssets.inputSchema.properties, kind: { type: 'string', enum: assetKinds },
      } } }] : []),
      ...(canReadSymbolOverrides(names) ? [symbolOverrides] : []),
      ...(await canReadSketchLayerPreview(native) ? [sketchLayerPreviewTool] : []),
      ...passThroughTools(native).map(passThroughOutput)]
  }

  async callTool(name, args, context) {
    const known = name === guide.name || name === info.name || name === sketchAssets.name ||
      name === sketchLayerPreviewTool.name || name === symbolOverrides.name ||
      name === sketchLayerTreeTool.name || name === sketchLibrariesTool.name ||
      isSketchCommentTool(name) || isPassThroughName(name)
    if (!known) return error(name, 'unsupported_method', 'This Sketch tool is not implemented in the local compatibility catalog.')
    const operation = await this.authorizedOperation(context)
    const native = operation.listTools()
    const names = new Set(native.map(tool => tool.name))
    const assetKinds = assetKindsFor(names)
    if (name === sketchLayerPreviewTool.name) return readSketchLayerPreview(operation, args, context, this.terminalSignal)
    if (name === sketchLayerTreeTool.name) return readSketchLayerTree(operation, args, context, this.terminalSignal, canReadSketchLayerTree(names))
    if (name === sketchLibrariesTool.name) return readSketchLibraries(operation, args, context, this.terminalSignal, canReadSketchLibraries(names))
    if (isSketchCommentTool(name)) return callSketchCommentTool(name, operation, args, context, this.terminalSignal, names)
    if (name === sketchAssets.name) return discoverSketchAssets(operation, assetKinds, args, context, this.terminalSignal)
    if (name === symbolOverrides.name) return readSymbolOverrides(operation, canReadSymbolOverrides(names), args, context, this.terminalSignal)
    if (name === guide.name) {
      if (!isRecord(args) || Object.keys(args).some(key => key !== 'topic') || typeof args.topic !== 'string' || !args.topic) {
        return error(name, 'invalid_params', 'Specify a single topic: mcp or use.')
      }
      if (!Object.hasOwn(guides, args.topic)) return error(name, 'unsupported_topic', 'The local compatibility catalog only provides mcp and use guides.')
      return { ok: true, method: name, result: { format, topic: args.topic, compatibility: 'partial-local', assetKinds,
        unsupported: unavailableFor(assetKinds, names), modelText: guides[args.topic] } }
    }
    if (isPassThroughName(name)) {
      if (!passThroughTools(native).some(tool => tool.name === name)) {
        return error(name, 'unsupported_method', 'This Sketch write tool is not available in the current bridge grant.')
      }
      const reply = await operation.callTool(name, args, context)
      context?.signal?.throwIfAborted()
      this.terminalSignal?.throwIfAborted()
      if (!isRecord(reply)) return error(name, 'invalid_tool_response', 'The native write operation returned no result.')
      return { ...reply, method: name }
    }
    // get_document_info
    if (!isRecord(args) || Object.keys(args).some(key => key !== 'targetDocumentID') ||
        (args.targetDocumentID !== undefined && !validId(args.targetDocumentID))) {
      return error(name, 'invalid_params', 'Only an optional nonempty targetDocumentID is supported.')
    }
    const target = operation.target
    if (args.targetDocumentID !== undefined && args.targetDocumentID !== target.documentId) {
      return error(name, 'document_mismatch', 'The requested document is not the one granted to this bridge.')
    }
    if (!names.has(overviewOperation)) return error(name, 'unsupported_method', 'This bridge grant does not expose the document overview.')
    const reply = await operation.callTool(overviewOperation, { params: { includeNodes: true } }, context)
    context?.signal?.throwIfAborted()
    this.terminalSignal?.throwIfAborted()
    return documentOverview(reply, target, assetKinds, names)
  }

  close() { return this.closeBackend?.() }
}
