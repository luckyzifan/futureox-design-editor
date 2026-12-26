import { isRecord } from './framing.mjs'
import { isDividerPage, protectedPageIds } from './protected-pages.mjs'
import { canReadSketchLayerPreview, readSketchLayerPreview, sketchLayerPreviewTool } from './sketch-layer-preview.mjs'
import { discoverSketchAssets, sketchAssetKinds, sketchAssets } from './sketch-design-assets.mjs'
import { canReadSymbolOverrides, readSymbolOverrides, symbolOverrides } from './sketch-symbol-overrides.mjs'
import { canReadSketchLayerTree, canReadSketchLibraries, readSketchLayerTree, readSketchLibraries, sketchLayerTreeTool, sketchLibrariesTool } from './sketch-layer-tree.mjs'
import { callSketchCommentTool, isSketchCommentTool, sketchCommentTools } from './sketch-comments.mjs'

const limits = Object.freeze({ pages: 64, nodes: 10000, frames: 512, sections: 512, outputBytes: 96 * 1024 })
const format = 'futureox.sketch-local.v1'
const guides = Object.freeze({
  mcp: 'This is the partial local Sketch compatibility catalog in Futureox. It uses the existing authorized desktop bridge over stdio or the loopback Streamable HTTP endpoint (default http://localhost:31126/mcp); read-only grants expose only read tools, while write-authorized grants may also offer bounded local comment, scale, component, layout and isolated plugin run_code writes. Call get_document_info to inspect the granted document including Sections, Variant Sets and their Frames, get_layer_tree_summary for a bounded layer hierarchy, and get_libraries for embedded local libraries. If offered, get_design_assets reads narrowly scoped local asset identifiers using optional document, session and revision guards. If offered, get_symbol_overrides reads bounded local component overrides for one attached component instance, including nested text, image, shared style and color variable overrides. If offered, get_comments reads local review threads and save_comment, edit_comment and delete_comment manage them with explicit revision guards; filters cover pageID, frameID, sectionID, resolved and thread IDs, while unread is explicitly unsupported because local reviews store no read state. Sketch symbols and stacks map to bounded Futureox component and layout operations only when listed by this grant. run_code executes bounded Sketch Plugin API JavaScript in the existing isolated QuickJS plugin host only for write-authorized grants; there is no host script, filesystem, process, or network expansion. Native Sketch app window screenshots, remote Workspace comments, unread state and asset preset export are not supported. If get_screenshot is in this grant’s catalog, it returns a bounded Futureox CPU preview of the active page (when layerID is omitted) or one named-by-ID layer, never app window or displayed viewport pixels. For Futureox-native tools use the default catalog instead.',
  use: 'Resolve the target in the returned page Sections, Variant Sets and Frame lists by its local ID, not by name. Frames inside Sections report their page-space positions and sectionID; Sections also report type and parentSectionID when nested. Use get_layer_tree_summary with an optional pageID or layerID and maxDepth to inspect structure before editing; truncated lines are not empty layers. For a rendered local layer call get_screenshot with layerID if granted; omit layerID to capture the active page through the same CPU exporter, and targetDocumentID defaults to the granted document. A large capture may be uniformly scaled down to fit 1024 pixels per side. Writes appear only when the desktop grant allows them and require current documentId, session and expectedRevision guards. run_code accepts only bounded Sketch Plugin API code and targets the granted document revision. Local comments are automation-authored and never published remotely; use frameID or sectionID to include reviews on descendant layers. For a rich native inspection switch to the default Futureox Design catalog.',
  styling: 'Use shared local document styles and variables through get_design_assets (text-style and layer-style, including effect styles), get_layer_tree_summary and the granted Sketch/Futureox write operations. Shared style and color changes stay local to the authorized document; there is no remote library or cloud publishing.',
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
const guideTopics = ['mcp', 'use', 'styling']
const guide = {
  name: 'get_guide', description: 'Read original local Futureox help for this partial Sketch compatibility catalog.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['topic'], properties: { topic: { type: 'string', enum: guideTopics } } },
  annotations: readOnly,
}
const runCodeTool = {
  name: 'run_code', description: 'Run bounded Sketch Plugin API JavaScript in the existing isolated local QuickJS plugin host for one write-authorized document revision. No host filesystem, process, or network capability is added.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['code'], properties: {
    code: { type: 'string', minLength: 1, maxLength: 50000 },
    expectedRevision: { type: 'integer', minimum: 0, description: 'Run only if the granted document still has this revision.' },
  } },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
}
const info = {
  name: 'get_document_info', description: 'Read the authorized Futureox document overview including page Sections, Variant Sets and Frames/Graphics (including Frames inside Sections). This is a partial local Sketch-compatible view.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 } } },
  annotations: readOnly,
}
const error = (method, code, message) => ({ ok: false, method, error: { code, message } })
const validCounter = value => Number.isSafeInteger(value) && value >= 0
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const validName = value => typeof value === 'string'
const unavailableFor = (assetKinds, names, scope = 'read') => [
  ...(canReadSketchLayerTree(names) ? [] : ['get_layer_tree_summary']),
  ...(assetKinds.length ? [] : ['get_design_assets']),
  ...(canReadSketchLibraries(names) ? [] : ['get_libraries']),
  ...(names.has('design_review_list') ? [] : ['get_comments']),
  ...(scope === 'write' ? [] : ['run_code']),
]
const assetKindsFor = names => names.has(overviewOperation) ? sketchAssetKinds(names) : []

function documentOverview(reply, target, assetKinds, names, scope = 'read') {
  if (reply?.ok !== true) {
    return error(info.name, 'document_unavailable', 'The granted document could not be read.')
  }
  const doc = reply.result
  if (!isRecord(doc) || reply.documentId !== target.documentId || reply.session !== target.session ||
      !validCounter(reply.revision) || doc.id !== target.documentId || !validName(doc.name) ||
      !Array.isArray(doc.pages) || !isRecord(doc.nodes) || !validCounter(doc.nodeCount)) {
    return error(info.name, 'invalid_document_snapshot', 'The native overview did not match the granted document and editor session.')
  }
  const tooLarge = () => error(info.name, 'document_limit', 'The local overview exceeds the page, node, section, frame or size limit; no partial overview was returned.')
  if (doc.pages.length > limits.pages || doc.nodeCount > limits.nodes) return tooLarge()
  const hiddenResult = protectedPageIds(doc, { strict: true })
  if (hiddenResult.error) return error(info.name, 'invalid_document_snapshot', hiddenResult.error)
  const hiddenPages = hiddenResult.hidden
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata
  const hasBinding = (node, key) => typeof node?.bindings?.[key] === 'string' ||
    typeof metadata?.[node.id]?.bindings?.[key] === 'string'
  const multiplyTransform = (parent, local) => [
    parent[0] * local[0] + parent[2] * local[1],
    parent[1] * local[0] + parent[3] * local[1],
    parent[0] * local[2] + parent[2] * local[3],
    parent[1] * local[2] + parent[3] * local[3],
    parent[0] * local[4] + parent[2] * local[5] + parent[4],
    parent[1] * local[4] + parent[3] * local[5] + parent[5],
  ]
  const cleanZero = n => (Object.is(n, -0) ? 0 : n)
  const pageBounds = (m, w, h) => {
    const [a, b, c, d, tx, ty] = m
    const xs = [tx, a * w + tx, c * h + tx, a * w + c * h + tx]
    const ys = [ty, b * w + ty, d * h + ty, b * w + d * h + ty]
    const minX = Math.min(...xs), maxX = Math.max(...xs)
    const minY = Math.min(...ys), maxY = Math.max(...ys)
    return {
      x: cleanZero(minX),
      y: cleanZero(minY),
      width: cleanZero(maxX - minX),
      height: cleanZero(maxY - minY),
    }
  }
  let frameCount = 0
  let sectionCount = 0
  const all = new Set()
  const pages = []
  for (const page of doc.pages) {
    if (!isRecord(page) || !validId(page.id) || !validName(page.name) || !Array.isArray(page.children)) {
      return error(info.name, 'invalid_document_snapshot', 'The native snapshot has an invalid page.')
    }
    if (page.children.length > limits.nodes) return tooLarge()
    const excludedPage = hiddenPages.has(page.id) || page.internalOnly === true || isDividerPage(page)
    let layerCount = 0
    const todo = page.children.map(id => ({ id, parentKind: 'page', parentTransform: [1, 0, 0, 1, 0, 0], parentSectionID: null, root: true })).reverse()
    const frames = []
    const sections = []
    while (todo.length) {
      const { id, parentKind, parentTransform, parentSectionID } = todo.pop()
      const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
      if (!validId(id) || all.has(id) || !isRecord(node) || node.id !== id || !Array.isArray(node.children)) {
        return error(info.name, 'invalid_document_snapshot', 'The native snapshot has an incomplete or inconsistent layer tree.')
      }
      all.add(id)
      if (all.size > limits.nodes) return tooLarge()
      layerCount++
      const transform = node.transform
      const validGeometry = () => validName(node.name) && Array.isArray(transform) && transform.length === 6 &&
        transform.every(Number.isFinite) && Number.isFinite(node.width) && Number.isFinite(node.height)
      const variantSet = node.componentSet === true || (node.kind === 'section' && hasBinding(node, 'sketchInactiveVariantSpecs'))
      const isSectionLike = node.kind === 'section' || variantSet
      const nodeTransform = Array.isArray(transform) && transform.length === 6 && transform.every(Number.isFinite)
        ? multiplyTransform(parentTransform, transform) : parentTransform
      if (!excludedPage && isSectionLike) {
        if (++sectionCount > limits.sections) return tooLarge()
        if (!validGeometry()) return error(info.name, 'invalid_document_snapshot', 'The native snapshot has invalid section geometry.')
        const box = pageBounds(nodeTransform, node.width, node.height)
        if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
          return error(info.name, 'invalid_document_snapshot', 'The native snapshot has invalid section geometry.')
        }
        sections.push({ id, name: node.name, type: variantSet ? 'VariantSet' : 'Section',
          x: box.x, y: box.y, width: box.width, height: box.height,
          ...(parentSectionID ? { parentSectionID } : {}) })
      }
      const isFrameLike = node.kind === 'frame' && !variantSet && (parentKind === 'page' || parentKind === 'section')
      if (!excludedPage && isFrameLike) {
        if (++frameCount > limits.frames) return tooLarge()
        if (!validGeometry()) return error(info.name, 'invalid_document_snapshot', 'The native snapshot has invalid frame geometry.')
        const box = pageBounds(nodeTransform, node.width, node.height)
        if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
          return error(info.name, 'invalid_document_snapshot', 'The native snapshot has invalid frame geometry.')
        }
        frames.push({ id, name: node.name, type: node.graphic ? 'Graphic' : 'Frame',
          x: box.x, y: box.y, width: box.width, height: box.height,
          ...(parentSectionID ? { sectionID: parentSectionID } : {}) })
      }
      if (todo.length + node.children.length > limits.nodes) return tooLarge()
      const childTransform = nodeTransform
      const childKind = isSectionLike ? 'section' : node.kind === 'frame' ? 'frame' : (node.kind || 'layer')
      const childSectionID = isSectionLike ? id : parentSectionID
      for (let i = node.children.length - 1; i >= 0; i--) {
        todo.push({ id: node.children[i], parentKind: childKind, parentTransform: childTransform, parentSectionID: childSectionID, root: false })
      }
    }
    if (!excludedPage) pages.push({ id: page.id, name: page.name, layerCount, frames, sections })
  }
  if (!completeNodeInventory(doc, all)) {
    return error(info.name, 'invalid_document_snapshot', 'The native snapshot has an inconsistent node inventory.')
  }
  const result = { format, compatibility: 'partial-local', documentID: doc.id, fileName: doc.name, fileNameSource: 'authored-document-name', pages,
    frameScope: 'page-sections-variants-and-frames', assetKinds, unsupported: unavailableFor(assetKinds, names, scope) }
  if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) return tooLarge()
  return { ok: true, method: info.name, documentId: reply.documentId, session: reply.session, revision: reply.revision, result }
}

// Archived components can be detached from every page. Validate them as a
// separate forest without including their names or geometry in the overview.
function completeNodeInventory(doc, mounted) {
  const keys = Object.keys(doc.nodes)
  if (keys.length !== doc.nodeCount) return false
  if (mounted.size === keys.length) return true
  const detached = keys.filter(key => !mounted.has(key))
  const children = new Set()
  for (const key of detached) {
    const node = doc.nodes[key]
    if (!validId(key) || !isRecord(node) || node.id !== key || !Array.isArray(node.children)) return false
    for (const child of node.children) {
      if (!validId(child) || !Object.hasOwn(doc.nodes, child) || mounted.has(child) || children.has(child)) return false
      children.add(child)
    }
  }
  const reachable = detached.filter(key => !children.has(key))
  for (const key of reachable) {
    for (const child of doc.nodes[key].children) reachable.push(child)
  }
  return reachable.length === detached.length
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
      ...(operation.scope === 'write' ? [runCodeTool] : []),
      ...passThroughTools(native).map(passThroughOutput)]
  }

  async callTool(name, args, context) {
    const known = name === guide.name || name === info.name || name === sketchAssets.name ||
      name === sketchLayerPreviewTool.name || name === symbolOverrides.name ||
      name === sketchLayerTreeTool.name || name === sketchLibrariesTool.name ||
      name === runCodeTool.name || isSketchCommentTool(name) || isPassThroughName(name)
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
        return error(name, 'invalid_params', 'Specify a single topic: mcp, use or styling.')
      }
      if (!Object.hasOwn(guides, args.topic)) return error(name, 'unsupported_topic', 'The local compatibility catalog only provides mcp, use and styling guides.')
      return { ok: true, method: name, result: { format, topic: args.topic, compatibility: 'partial-local', assetKinds,
        unsupported: unavailableFor(assetKinds, names, operation.scope) , modelText: guides[args.topic] } }
    }
    if (name === runCodeTool.name) {
      if (operation.scope !== 'write') {
        return error(name, 'unsupported_method', 'run_code requires a write-authorized desktop grant.')
      }
      if (args?.expectedRevision !== undefined && !validCounter(args.expectedRevision)) {
        return error(name, 'invalid_params', 'expectedRevision must be a nonnegative safe integer.')
      }
      if (!isRecord(args) || Object.keys(args).some(key => key !== 'code' && key !== 'expectedRevision') ||
          typeof args.code !== 'string' || !args.code.trim() || args.code.length > 50000) {
        return error(name, 'invalid_params', 'Supply bounded Sketch Plugin API code of at most 50000 characters.')
      }
      if (typeof operation.execute !== 'function') {
        return error(name, 'unsupported_method', 'The local bridge does not offer isolated plugin execution.')
      }
      const target = operation.target
      const read = await operation.callTool(overviewOperation, {}, context)
      context?.signal?.throwIfAborted()
      this.terminalSignal?.throwIfAborted()
      if (read?.ok !== true || read.documentId !== target.documentId || read.session !== target.session || !validCounter(read.revision)) {
        return error(name, 'run_code_unavailable', 'The current document revision could not be read for run_code.')
      }
      if (args.expectedRevision !== undefined && args.expectedRevision !== read.revision) {
        return error(name, 'revision_mismatch', 'The document changed before run_code. Read the current revision before retrying.')
      }
      const reply = await operation.execute({
        method: 'sketch.run', params: { code: args.code }, documentId: target.documentId, session: target.session,
        expectedRevision: read.revision,
      }, context)
      context?.signal?.throwIfAborted()
      this.terminalSignal?.throwIfAborted()
      if (reply?.ok !== true) {
        const code = typeof reply?.error?.code === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(reply.error.code)
          ? reply.error.code : 'run_code_failed'
        const message = typeof reply?.error?.message === 'string' && reply.error.message.trim()
          ? reply.error.message.slice(0, 500) : 'The isolated Sketch plugin run did not complete.'
        return error(name, code, message)
      }
      if (reply.documentId !== target.documentId || reply.session !== target.session || !validCounter(reply.revision)) {
        return error(name, 'invalid_tool_response', 'The plugin run result did not match the authorized document and session.')
      }
      const result = isRecord(reply.result) ? reply.result : { modelText: typeof reply.result === 'string' ? reply.result.slice(0, 500) : '' }
      if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) {
        return error(name, 'run_code_limit', 'The plugin run result exceeds the local response budget; inspect the document for committed changes.')
      }
      return { ok: true, method: name, documentId: target.documentId, session: target.session, revision: reply.revision, result }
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
    return documentOverview(reply, target, assetKinds, names, operation.scope)
  }

  close() { return this.closeBackend?.() }
}
