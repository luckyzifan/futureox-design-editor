import { JsonLineReader, isRecord, isRequestId } from './framing.mjs'
import { ArtifactResources, previewImage } from './artifacts.mjs'
import { DESIGN_PROMPTS, getDesignPrompt } from './prompts.mjs'
import { MODERN_PROTOCOL_VERSION, hasModernEnvelope, admitModern, modernResult, modernDiscovery } from './modern-protocol.mjs'
import {
  LOCAL_COLLABORATION_SCOPE,
  isUnsupportedBranchingMergeTool,
  unsupportedBranchingMergeFailure,
} from './collaboration-scope.mjs'

// Deliberately support this released, handshake-based revision, not an unversioned draft.
export const PROTOCOL_VERSION = '2025-11-25'
export const SERVER_INFO = Object.freeze({ name: 'futureox-design', version: '0.1.0', title: 'Futureox Design' })
export const DEFAULT_LIMITS = Object.freeze({
  messageBytes: 32 * 1024 * 1024,
  standardMessageBytes: 8 * 1024 * 1024,
  toolResponseBytes: 256 * 1024,
  pendingInputBytes: 48 * 1024 * 1024,
  queuedOutputBytes: 40 * 1024 * 1024,
  concurrentRequests: 8,
  concurrentHeavyRequests: 1,
  sessionRequests: 65536,
  requestTimeoutMs: 60000,
})
const CAPABILITIES_URI = 'futureox-design://automation/capabilities'
const HEAVY_TOOLS = new Set([
  'design_workspace_importCopy',
  'design_font_import',
  'design_document_import',
  'design_sketch_import',
  'design_clipboard_paste',
  'design_clipboard_pasteProperties',
])
const HEAVY_BATCH_METHODS = new Set([
  'font.import',
  'document.import',
  'sketch.import',
  'clipboard.paste',
  'clipboard.pasteProperties',
])

function isAllowedHeavyBatch(message, bytes, standardMessageBytes) {
  const operations = message.params?.arguments?.params?.operations
  if (!Array.isArray(operations) || !operations.length) return false
  const heavyOps = []
  const ordinaryOps = []
  for (const op of operations) {
    if (isRecord(op) && HEAVY_BATCH_METHODS.has(op.method)) heavyOps.push(op)
    else ordinaryOps.push(op)
  }
  if (!heavyOps.length) return false
  const nonHeavyEnvelope = {
    ...message,
    params: {
      ...message.params,
      arguments: {
        ...message.params.arguments,
        params: {
          ...message.params.arguments.params,
          operations: ordinaryOps,
        },
      },
    },
  }
  const nonHeavyBytes = Buffer.byteLength(JSON.stringify(nonHeavyEnvelope))
  if (nonHeavyBytes > standardMessageBytes) return false
  const heavyBytes = Buffer.byteLength(JSON.stringify(heavyOps))
  return heavyBytes >= bytes - standardMessageBytes
}

export class ProtocolError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data }
}
const invalid = message => new ProtocolError(-32602, message)

function validTool(tool) {
  return isRecord(tool) && typeof tool.name === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(tool.name)
    && typeof tool.description === 'string' && isRecord(tool.inputSchema) && tool.inputSchema.type === 'object'
}

/**
 * Inject a backend with listTools(context) and callTool(name, arguments, context).
 * callTool returns a JSON object (the shared operation result), never an MCP envelope.
 * All design validation, transactions and actual mutations belong to that backend.
 */
export class DesignMcpServer {
  constructor({ backend, input = process.stdin, output = process.stdout, diagnostics = process.stderr, limits = {}, instructions, artifactCount, designPrompts = true, responseSink, artifactStore }) {
    if (!backend || typeof backend.listTools !== 'function' || typeof backend.callTool !== 'function') {
      throw new TypeError('A real design operation backend is required')
    }
    this.backend = backend
    this.instructions = typeof instructions === 'string' ? instructions : undefined
    this.designPrompts = designPrompts
    this.input = input
    this.output = output
    this.diagnostics = diagnostics
    this.responseSink = typeof responseSink === 'function' ? responseSink : undefined
    this.limits = { ...DEFAULT_LIMITS, ...limits }
    for (const [name, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`Invalid limit: ${name}`)
    }
    if (artifactCount !== undefined && (!Number.isSafeInteger(artifactCount) || artifactCount < 1)) throw new TypeError('Invalid artifact count')
    const maxArtifacts = artifactCount !== undefined && this.limits.maxArtifacts !== undefined
      ? Math.min(artifactCount, this.limits.maxArtifacts)
      : artifactCount ?? this.limits.maxArtifacts
    this.artifacts = artifactStore ?? new ArtifactResources({ maxArtifacts, maxResponseBytes: this.limits.messageBytes })
    this.ownsArtifacts = artifactStore === undefined
    this.phase = 'new'
    this.era = 'undecided'
    this.activeWork = new Set()
    this.modernRequestCount = 0
    this.requests = new Map()
    this.seen = new Set()
    this.queue = Promise.resolve()
    this.queuedBytes = 0
    this.pendingBytes = 0
    this.heavyRequests = 0
    this.closed = false
    this.started = false
    this.toolCatalogCache = null
    this.done = new Promise(resolve => { this.resolveDone = resolve })
    this.reader = new JsonLineReader({
      maxBytes: this.limits.messageBytes,
      onLine: (line, bytes) => this.receiveLine(line, bytes),
      onError: (error, kind) => { void this.sendError(undefined, kind === 'size' ? -32000 : -32700, error.message) },
    })
    this.onData = data => this.reader.push(data)
    this.onEnd = () => { this.reader.end(); void this.close() }
    this.onInputError = () => { this.log('Input stream failed'); void this.close() }
    this.onOutputError = () => { this.log('Output stream failed'); void this.close() }
    // Only trusted construction supplies the backend lifetime. JSON-RPC input
    // cannot provide a signal, substitute a backend or revive an ended grant.
    this.backendTerminalSignal = backend.terminalSignal
    this.onBackendTerminal = () => { this.toolCatalogCache = null; this.artifacts.clear() }
    if (this.backendTerminalSignal?.aborted) this.onBackendTerminal()
    else this.backendTerminalSignal?.addEventListener('abort', this.onBackendTerminal, { once: true })
  }

  start() {
    if (this.started) throw new Error('Server already started')
    this.started = true
    this.input.on('data', this.onData)
    this.input.once('end', this.onEnd)
    this.input.once('error', this.onInputError)
    this.output.on('error', this.onOutputError)
    this.input.resume?.()
    return this
  }

  log(message) { this.diagnostics?.write?.(`[futureox-design-mcp] ${message}\n`) }

  async write(message, { shouldWrite, beforeWrite, authorizationSignal } = {}) {
    if (this.closed) return
    let outMessage = message
    let line
    try { line = JSON.stringify(outMessage) + '\n' }
    catch {
      outMessage = { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Backend returned non-JSON data' } }
      line = JSON.stringify(outMessage) + '\n'
    }
    let encodedLine = this.responseSink ? undefined : Buffer.from(line)
    let size = encodedLine ? encodedLine.length : Buffer.byteLength(line)
    if (size > this.limits.messageBytes) {
      outMessage = { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Response exceeds the byte limit; narrow the query' } }
      line = JSON.stringify(outMessage) + '\n'
      encodedLine = this.responseSink ? undefined : Buffer.from(line)
      size = encodedLine ? encodedLine.length : Buffer.byteLength(line)
    }
    const revoked = authorizationSignal ? { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Backend authorization ended before delivery; result withheld. An operation may already have completed; do not blindly retry a mutation.' } } : undefined
    const revokedLine = revoked ? JSON.stringify(revoked) + '\n' : undefined
    // Reserve the larger encoding so a final authorization failure cannot
    // escape the same output budget. Never inspect client metadata for grants.
    let revokedEncodedLine = this.responseSink || !revokedLine ? undefined : Buffer.from(revokedLine)
    if (revokedLine) size = Math.max(size, revokedEncodedLine ? revokedEncodedLine.length : Buffer.byteLength(revokedLine))
    if (this.queuedBytes + size > this.limits.queuedOutputBytes) {
      this.log('Output backpressure limit reached; closing session')
      void this.close()
      return
    }
    this.queuedBytes += size
    let charged = true
    const release = () => { if (charged) { charged = false; this.queuedBytes -= size } }
    this.queue = this.queue.then(() => new Promise(resolve => {
      if (this.closed || this.output.destroyed || this.output.writableEnded || (shouldWrite && !shouldWrite())) return resolve()
      if (authorizationSignal?.aborted) { line = revokedLine; outMessage = revoked; encodedLine = revokedEncodedLine }
      beforeWrite?.()
      if (this.responseSink) {
        this.responseSink(outMessage, line.slice(0, -1))
        release()
        resolve()
        return
      }
      this.output.write(encodedLine, error => {
        release()
        // Node signals a failed write to its callback before emitting the
        // stream error. Do not detach the listener in the intervening microtask.
        if (error) setImmediate(resolve)
        else resolve()
      })
      // A synchronous consumer can receive the complete frame and issue its next
      // request before Node schedules this write's callback. Charge only bytes
      // still queued, not an already-drained frame awaiting callback bookkeeping.
      line = undefined
      encodedLine = undefined
      revokedEncodedLine = undefined
      if (this.output.writableLength === 0) release()
    })).catch(() => { this.log('Could not write protocol response') }).finally(release)
    return this.queue
  }

  sendError(id, code, message, data) {
    const error = { code, message }
    if (data !== undefined) error.data = data
    return this.write({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error })
  }

  receiveLine(line, frameBytes) {
    if (this.closed) return
    let message
    try { message = JSON.parse(line) }
    catch { void this.sendError(undefined, -32700, 'Invalid JSON'); return }
    this.receiveMessage(message, Number.isSafeInteger(frameBytes) ? frameBytes : Buffer.byteLength(line))
  }

  receiveMessage(message, frameBytes) {
    if (this.closed) return
    if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (message.params !== undefined && !isRecord(message.params)) || 'result' in message || 'error' in message ||
      ('id' in message && !isRequestId(message.id))) {
      void this.sendError(isRecord(message) && isRequestId(message.id) ? message.id : undefined, -32600, 'Invalid JSON-RPC request')
      return
    }
    if (!('id' in message)) { this.notification(message); return }
    const { id, method } = message
    const modern = this.era === 'modern' || hasModernEnvelope(message)
    let requestMetadata
    try {
      if (modern) {
        if (this.era === 'legacy') throw invalid('Modern requests cannot be mixed into a legacy stdio connection')
        requestMetadata = admitModern(message.params, ProtocolError)
      }
    } catch (error) { void this.sendError(id, error.code, error.message, error.data); return }
    const bytes = Number.isSafeInteger(frameBytes) ? frameBytes : 0
    const heavy = bytes > this.limits.standardMessageBytes
    const tool = message.params?.name
    const allowedHeavy = heavy && method === 'tools/call' && (
      HEAVY_TOOLS.has(tool) ||
      (tool === 'design_batch_apply' && isAllowedHeavyBatch(message, bytes, this.limits.standardMessageBytes))
    )
    if (heavy && !allowedHeavy) { void this.sendError(id, -32000, 'Ordinary requests are limited to 8 MiB; only font/document/Sketch imports, explicit clipboard paste operations and their atomic batches allow larger payloads'); return }
    if (modern && this.requests.has(id)) { void this.sendError(id, -32600, 'Request ID is already outstanding'); return }
    if (!modern && this.seen.has(id)) { void this.sendError(id, -32600, 'Request ID has already been used in this session'); return }
    if ((modern ? this.modernRequestCount : this.seen.size) >= this.limits.sessionRequests) {
      void this.sendError(id, -32000, 'Session request limit reached; reconnect')
      return
    }
    if (this.activeWork.size >= this.limits.concurrentRequests) {
      void this.sendError(id, -32000, 'Too many concurrent requests'); return
    }
    if (this.pendingBytes + bytes > this.limits.pendingInputBytes || (heavy && this.heavyRequests >= this.limits.concurrentHeavyRequests)) {
      void this.sendError(id, -32000, 'Pending input budget reached; wait for the current operation'); return
    }
    if (modern) {
      this.era = 'modern'
      this.modernRequestCount++
    } else this.seen.add(id)
    const state = { controller: new AbortController(), cancelled: false, method, bytes, heavy, modern, id, timer: undefined }
    this.pendingBytes += bytes
    if (heavy) this.heavyRequests++
    this.requests.set(id, state)
    this.activeWork.add(state)
    state.timer = setTimeout(() => {
      if (this.requests.get(id) !== state || state.cancelled) return
      state.cancelled = true
      state.controller.abort(new Error('Request timed out'))
      if (modern) {
        state.timedOut = true
        void this.write({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Request timed out; a dispatched mutation may already have committed' } }, {
          shouldWrite: () => !this.closed && this.requests.get(id) === state && state.timedOut,
          beforeWrite: () => { if (this.requests.get(id) === state) this.requests.delete(id) },
        })
      } else void this.sendError(id, -32000, 'Request timed out; a dispatched mutation may already have committed')
    }, this.limits.requestTimeoutMs)
    state.timer.unref?.()
    // Execute immediately: initialize and initialized in one input chunk must retain wire ordering.
    let result
    try { result = this.dispatch(method, message.params ?? {}, { signal: state.controller.signal, requestId: id, ...(modern ? { modern: true, requestMetadata } : {}) }) }
    catch (error) { result = Promise.reject(error) }
    const respond = envelope => {
      const authorizationSignal = envelope.result && ['tools/list', 'tools/call', 'resources/list', 'resources/read', 'resources/templates/list', 'prompts/list', 'prompts/get'].includes(method) ? this.backendTerminalSignal : undefined
      if (!modern) return this.write(envelope, { authorizationSignal })
      clearTimeout(state.timer)
      return this.write(envelope, {
        authorizationSignal,
        shouldWrite: () => !this.closed && !state.cancelled && this.requests.get(id) === state,
        beforeWrite: () => { if (this.requests.get(id) === state) this.requests.delete(id) },
      })
    }
    Promise.resolve(result).then(
      value => { if (!state.cancelled && !this.closed) return respond({ jsonrpc: '2.0', id, result: modern ? modernResult(method, value, SERVER_INFO) : value }) },
      error => {
        if (state.cancelled || this.closed) return
        if (error instanceof ProtocolError) return respond({ jsonrpc: '2.0', id, error: { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } })
        this.log(`Request failed: ${method}`)
        return respond({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Design backend unavailable or failed' } })
      },
    ).finally(() => {
      clearTimeout(state.timer)
      if (this.requests.get(id) === state && !state.timedOut) this.requests.delete(id)
      if (this.activeWork.delete(state)) { this.pendingBytes -= bytes; if (heavy) this.heavyRequests-- }
    })
  }

  notification({ method, params = {} }) {
    if (this.era !== 'modern' && method === 'notifications/initialized' && this.phase === 'initializing') this.phase = 'ready'
    if (method !== 'notifications/cancelled' || !isRequestId(params.requestId)) return
    const state = this.requests.get(params.requestId)
    if (!state || (!state.modern && state.method === 'initialize')) return
    if (state.modern) { state.timedOut = false; if (this.requests.get(params.requestId) === state) this.requests.delete(params.requestId) }
    state.cancelled = true
    clearTimeout(state.timer)
    state.controller.abort(new Error('Request cancelled by client'))
    // Cancellation is best effort and never rewinds committed design operations.
  }

  dispatch(method, params, context) {
    if (context.modern && method === 'server/discover') return modernDiscovery(SERVER_INFO)
    if (context.modern && method === 'initialize') throw new ProtocolError(-32601, 'Modern stdio does not use initialize')
    if (method === 'ping') {
      if (context.modern) throw new ProtocolError(-32601, 'ping is not part of the modern protocol')
      this.era = 'legacy'
      return {}
    }
    if (method === 'initialize') {
      if (this.phase !== 'new') throw invalid('Session already initialized')
      if (typeof params.protocolVersion !== 'string' || !params.protocolVersion || !isRecord(params.capabilities) ||
        !isRecord(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
        throw invalid('initialize requires protocolVersion, capabilities and clientInfo')
      }
      this.era = 'legacy'
      this.phase = 'initializing'
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: SERVER_INFO,
        instructions: this.instructions ?? 'Live Futureox Design operation API. Read capabilities and document revision before edits. Use documentId, session and expectedRevision to protect writes. Export tool responses contain metadata and expiring resource links, not inline files. Use resources/read for client-side file saving and context.get for AI inspection. If preview.capture is in the live catalog, it returns product CPU design-content export, not an app/GPU screenshot. Preview bytes are delivered as image content when bounded and as exact snapshot resources. No arbitrary JavaScript, shell execution, renderer reconfiguration or network access is exposed. Cancellation does not roll back a mutation already committed.',
      }
    }
    if (!context.modern && this.phase !== 'ready') throw new ProtocolError(-32000, 'Complete initialize and notifications/initialized first')
    if (method === 'tools/list') return this.listTools(params, context)
    if (method === 'tools/call') return this.callTool(params, context)
    if (method === 'resources/list') {
      this.assertBackendSession()
      this.noCursor(params)
      return { resources: [{ uri: CAPABILITIES_URI, name: 'automation-capabilities', title: 'Live design operation capabilities', description: 'Live operation schemas and transport limits. No rendering support is implied.', mimeType: 'application/json' }, ...(context.modern ? [] : this.artifacts.list())] }
    }
    if (method === 'resources/templates/list') { this.assertBackendSession(); this.noCursor(params); return { resourceTemplates: [] } }
    if (method === 'resources/read') {
      this.assertBackendSession()
      if (params.uri !== CAPABILITIES_URI) {
        const artifact = typeof params.uri === 'string' ? this.artifacts.read(params.uri) : undefined
        if (artifact) return artifact
        throw new ProtocolError(context.modern ? -32602 : -32002, 'Resource not found or expired')
      }
      return this.listTools({}, context).then(({ tools }) => {
        this.assertBackendSession()
        return { contents: [{ uri: CAPABILITIES_URI, mimeType: 'application/json', text: JSON.stringify({ protocolVersion: context.modern ? MODERN_PROTOCOL_VERSION : PROTOCOL_VERSION, limits: this.limits, collaboration: LOCAL_COLLABORATION_SCOPE, tools }) }] }
      })
    }
    if (method === 'prompts/list') { this.assertBackendSession(); this.noCursor(params); return { prompts: this.designPrompts ? DESIGN_PROMPTS : [] } }
    if (method === 'prompts/get') {
      this.assertBackendSession()
      if (!this.designPrompts) throw invalid('No prompts are available in this catalog')
      try { return getDesignPrompt(params.name, params.arguments) }
      catch (error) { throw invalid(error.message) }
    }
    throw new ProtocolError(-32601, 'Method not found')
  }

  assertBackendSession() {
    if (this.backendTerminalSignal?.aborted) throw new ProtocolError(-32000, 'Backend authorization session ended; export resources expired. Start a new authorized session.')
  }

  noCursor(params) {
    if (params.cursor !== undefined) throw invalid('This server returns the complete bounded catalog; no cursor is supported')
  }

  async validatedToolCatalog(context) {
    this.assertBackendSession()
    const cacheable = this.backend.toolCatalogStatic === true
    if (cacheable && this.toolCatalogCache) return this.toolCatalogCache
    const tools = await this.backend.listTools(context)
    this.assertBackendSession()
    if (!Array.isArray(tools) || tools.length > 512 || tools.some(tool => !validTool(tool)) || new Set(tools.map(tool => tool.name)).size !== tools.length) {
      throw new ProtocolError(-32603, 'Backend returned an invalid tool catalog')
    }
    const catalog = { tools, names: new Set(tools.map(tool => tool.name)) }
    if (cacheable && !this.closed && !context?.signal?.aborted) this.toolCatalogCache = catalog
    return catalog
  }

  async listTools(params, context) {
    this.assertBackendSession()
    this.noCursor(params)
    const catalog = await this.validatedToolCatalog(context)
    return { tools: catalog.tools.slice() }
  }

  async callTool(params, context) {
    if (typeof params.name !== 'string' || (params.arguments !== undefined && !isRecord(params.arguments))) throw invalid('tools/call requires a name and object arguments')
    if (params.task !== undefined) throw invalid('Task-augmented execution is not supported')
    const catalog = await this.validatedToolCatalog(context)
    if (!catalog.names.has(params.name)) {
      if (isUnsupportedBranchingMergeTool(params.name)) {
        const failure = unsupportedBranchingMergeFailure(params.name)
        throw new ProtocolError(-32602, failure.error.message, failure.error)
      }
      throw invalid('Unknown tool name')
    }
    if (context.signal.aborted) throw context.signal.reason
    try {
      this.assertBackendSession()
      let value = await this.backend.callTool(params.name, params.arguments ?? {}, context)
      // A backend may finish after cancellation or disconnect. Do not repopulate
      // a cleared cache, or evict an earlier resource for an abandoned result.
      if (this.closed || context.signal.aborted) throw context.signal.reason ?? new Error('MCP session closed')
      if (this.backendTerminalSignal?.aborted) throw Object.assign(new Error('Backend authorization session ended; export resources expired. The operation may already have completed; do not blindly retry a mutation.'), { code: 'backend_session_ended', exposeMessage: true })
      if (!isRecord(value) || typeof value.ok !== 'boolean' || (value.ok && !('result' in value)) || (!value.ok && (!isRecord(value.error) || typeof value.error.message !== 'string'))) throw Object.assign(new Error('Backend returned an invalid operation response'), { code: 'invalid_backend', exposeMessage: true })
      const isError = value.ok === false
      const unprojected = value
      const projected = this.artifacts.prepare(value)
      value = projected.value
      const artifacts = projected.links
      const modelText = value.ok && isRecord(value.result) && typeof value.result.modelText === 'string' ? value.result.modelText : undefined
      if (modelText !== undefined) {
        value = { ...value, result: { ...value.result } }
        delete value.result.modelText
      }
      // The payload is serialized exactly once. The response object below is
      // delivered to the transport, which serializes it again on the wire, so
      // its JSON byte length is reconstructed here from the same members in the
      // same insertion order ({ content, structuredContent, isError }) instead
      // of re-serializing the whole envelope up to three times per response.
      const valueJson = JSON.stringify(value)
      let text
      if (modelText !== undefined && Buffer.byteLength(modelText) <= 65536) text = modelText
      else text = Buffer.byteLength(valueJson) <= 65536 ? valueJson : JSON.stringify({ ok: value.ok, method: value.method, documentId: value.documentId, session: value.session, revision: value.revision, summary: 'Inspect structuredContent metadata and resource references. File bytes are available only through explicit resources/read for saving. Prefer context.get for AI inspection.' })
      const response = { content: [{ type: 'text', text }, ...artifacts], structuredContent: value, isError }
      let responseBytes = Buffer.byteLength('{"content":[')
      for (let index = 0; index < response.content.length; index++) {
        if (index > 0) responseBytes += 1
        responseBytes += Buffer.byteLength(JSON.stringify(response.content[index]))
      }
      responseBytes += Buffer.byteLength('],"structuredContent":') + Buffer.byteLength(valueJson) + Buffer.byteLength(',"isError":') + (isError ? 4 : 5) + 1
      // Only one base64 copy enters model-facing output, as native image content.
      // Larger captures still succeed with exact immutable resource references.
      const imageBudget = this.limits.toolResponseBytes - 3072 - responseBytes
      const preview = imageBudget > 0 ? previewImage(unprojected, imageBudget) : undefined
      if (preview) {
        response.content.push(preview)
        responseBytes += 1 + Buffer.byteLength(JSON.stringify(preview))
      }
      if (responseBytes > this.limits.toolResponseBytes - 2048) throw Object.assign(new Error('Tool result exceeds the 256 KiB model-context budget; narrow the selection or page the query. Large export bytes must be retrieved through resources/read. The operation may already have completed; inspect the revision before retrying a write.'), { code: 'result_too_large', exposeMessage: true })
      projected.commit?.()
      return response
    } catch (error) {
      if (this.closed || context.signal.aborted) throw error
      // Execution failures are tool results; malformed protocol/tool names are JSON-RPC errors.
      // Only surface explicitly marked safe errors; never leak raw host/FS messages or paths.
      const safe = error?.exposeMessage === true
      const value = {
        ok: false,
        error: {
          code: safe && typeof error?.code === 'string' ? error.code.slice(0, 128) : 'BACKEND_ERROR',
          ...(safe && typeof error?.feature === 'string' ? { feature: error.feature.slice(0, 128) } : {}),
          message: safe && typeof error?.message === 'string' ? error.message.slice(0, 1024) : 'Design operation failed',
        },
      }
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: true }
    }
  }

  async close() {
    if (this.closed) return this.done
    this.closed = true
    this.phase = 'closed'
    this.toolCatalogCache = null
    this.backendTerminalSignal?.removeEventListener('abort', this.onBackendTerminal)
    this.input.off('data', this.onData)
    this.input.off('end', this.onEnd)
    this.input.off('error', this.onInputError)
    this.input.pause?.()
    // A pending write can still emit 'error' after close starts. Keep its
    // listener through the last write, independently of the shutdown timer.
    const detachOutput = () => this.output.off?.('error', this.onOutputError)
    void this.queue.then(detachOutput, detachOutput)
    for (const state of this.activeWork) { state.cancelled = true; clearTimeout(state.timer); state.controller.abort(new Error('MCP session closed')) }
    this.requests.clear()
    this.activeWork.clear()
    this.pendingBytes = 0; this.heavyRequests = 0
    if (this.ownsArtifacts) this.artifacts.clear()
    try { await this.backend.close?.() } catch { this.log('Backend close failed') }
    // Do not wait indefinitely for a client that stopped reading stdout.
    let timer
    await Promise.race([this.queue, new Promise(resolve => { timer = setTimeout(resolve, 200); timer.unref?.() })])
    clearTimeout(timer)
    this.resolveDone()
    return this.done
  }
}
