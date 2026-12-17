import { isRecord } from './framing.mjs'
import { canReadSymbolOverrides, readSymbolOverrides, symbolOverrides } from './sketch-symbol-overrides.mjs'

const limits = Object.freeze({ pages: 64, nodes: 10000, frames: 512, outputBytes: 96 * 1024 })
const format = 'futureox.sketch-local.v1'
const unavailable = Object.freeze(['get_layer_tree_summary', 'get_screenshot', 'get_design_assets', 'run_code'])
const guides = Object.freeze({
  mcp: 'This is the partial local Sketch compatibility catalog in Futureox, not a Sketch application or HTTP service. It uses the existing authorized desktop bridge and is read-only. Call get_document_info to inspect the granted document. If offered, get_symbol_overrides reads direct text overrides for one attached local component instance. Sketch screenshots, asset preset export, and code execution are not implemented here. For Futureox-native tools use the default catalog instead.',
  use: 'Resolve the target in the returned page and frame lists by its local ID, not by name. Frames have local model dimensions and positions. The overview does not inspect selections, deeply resolve Section membership, or export a screenshot. For a rich native inspection switch to the default Futureox Design catalog.',
})
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const overviewOperation = 'design_document_get'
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

function documentOverview(reply, target) {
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
    frameScope: 'immediate-page-frames-and-graphics', unsupported: unavailable }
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
    const names = new Set(operation.listTools().map(tool => tool.name))
    return [guide, ...(names.has(overviewOperation) ? [info] : []),
      ...(canReadSymbolOverrides(names) ? [symbolOverrides] : [])]
  }

  async callTool(name, args, context) {
    if (name !== guide.name && name !== info.name && name !== symbolOverrides.name) return error(name, 'unsupported_method', 'This Sketch tool is not implemented in the local compatibility catalog.')
    const operation = await this.authorizedOperation(context)
    if (!isRecord(args)) return error(name, 'invalid_params', 'Expected an arguments object.')
    if (name === symbolOverrides.name) {
      const names = new Set(operation.listTools().map(tool => tool.name))
      return readSymbolOverrides(operation, canReadSymbolOverrides(names), args, context, this.terminalSignal)
    }
    if (name === guide.name) {
      if (Object.keys(args).some(key => key !== 'topic') || typeof args.topic !== 'string' || !args.topic) {
        return error(name, 'invalid_params', 'Specify a single topic: mcp or use.')
      }
      if (!Object.hasOwn(guides, args.topic)) return error(name, 'unsupported_topic', 'The local compatibility catalog only provides mcp and use guides.')
      return { ok: true, method: name, result: { format, topic: args.topic, compatibility: 'partial-local', unsupported: unavailable, modelText: guides[args.topic] } }
    }
    if (Object.keys(args).some(key => key !== 'targetDocumentID') ||
        (args.targetDocumentID !== undefined && !validId(args.targetDocumentID))) {
      return error(name, 'invalid_params', 'Only an optional nonempty targetDocumentID is supported.')
    }
    const target = operation.target
    if (args.targetDocumentID !== undefined && args.targetDocumentID !== target.documentId) {
      return error(name, 'document_mismatch', 'The requested document is not the one granted to this bridge.')
    }
    if (!operation.listTools().some(tool => tool.name === overviewOperation)) return error(name, 'unsupported_method', 'This bridge grant does not expose the document overview.')
    const reply = await operation.callTool(overviewOperation, { params: { includeNodes: true } }, context)
    context?.signal?.throwIfAborted()
    this.terminalSignal?.throwIfAborted()
    return documentOverview(reply, target)
  }

  close() { return this.closeBackend?.() }
}
