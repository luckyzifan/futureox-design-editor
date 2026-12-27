import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { DesignMcpServer, PROTOCOL_VERSION, DEFAULT_LIMITS } from './server.mjs'
import { FIGMA_ASSET_LIMIT, FIGMA_MCP_INSTRUCTIONS, FigmaFacade } from './figma-facade.mjs'
import { ArtifactResources } from './artifacts.mjs'
import { TemporaryAssetStore, assetIdFromPath } from './figma-assets.mjs'
import { bearerAuthorized as authorized, loopbackAddressAllowed, loopbackHostAllowed } from './figma-shared.mjs'
import { MODERN_PROTOCOL_VERSION, hasModernEnvelope, admitModern } from './modern-protocol.mjs'
import { SocketDesignBackend } from './socket-backend.mjs'
import { isDirectInvocation, parseOptions, redactBridgeToken } from './cli.mjs'
import { isRequestId } from './framing.mjs'

export { loopbackAddressAllowed, loopbackHostAllowed }
export const DEFAULT_FIGMA_MCP_PORT = 3845
export const HTTP_MAX_BODY_BYTES = 1024 * 1024
const MAX_BODY = HTTP_MAX_BODY_BYTES
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const MAX_SESSIONS = 8
const MAX_PENDING_REQUESTS = 32
const MAX_MODERN_PENDING = MAX_PENDING_REQUESTS
const SESSION_IDLE_MS = 30 * 60 * 1000
const MODERN_NAME_FIELDS = Object.freeze({ 'tools/call': 'name', 'resources/read': 'uri', 'prompts/get': 'name' })
const BASE64_HEADER_PATTERN = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/

/** One server-initiated MCP event stream. The stream carries JSON-RPC
 * notifications emitted by the per-client server; POST still owns request
 * responses. A second concurrent GET for the same session is refused. */
class SseStream {
  constructor(response) {
    this.response = response
    this.closed = false
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    response.on('error', () => this.close())
    response.on('close', () => this.close())
    response.write(': stream open\n\n')
    this.keepAlive = setInterval(() => this.comment('keepalive'), 25_000)
    this.keepAlive.unref?.()
  }

  comment(text) {
    if (this.closed || this.response.destroyed || this.response.writableEnded) return
    try { this.response.write(`: ${text}\n\n`) } catch { this.close() }
  }

  event(message, raw) {
    if (this.closed || this.response.destroyed || this.response.writableEnded) return
    try { this.response.write(`event: message\ndata: ${raw ?? JSON.stringify(message)}\n\n`) } catch { this.close() }
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.keepAlive)
    try { this.response.end() } catch {}
  }
}

class HttpMcpSession {
  constructor(backend, clientId, { artifactStore, instructions = FIGMA_MCP_INSTRUCTIONS, artifactCount = FIGMA_ASSET_LIMIT } = {}) {
    this.input = new PassThrough()
    this.output = new PassThrough()
    this.pending = new Map()
    this.streams = new Set()
    this.lastUsed = Date.now()
    this.closed = false
    this.server = new DesignMcpServer({
      // The desktop grant owns the shared socket. Ending one client session
      // only retires that client's request IDs, work and resources.
      backend: { ...backend, callTool: (name, args, context) => backend.callTool(name, args, { ...context, localSessionId: clientId }) },
      input: this.input, output: this.output, diagnostics: { write() {} },
      responseSink: (message, line) => this.receiveResponse(message, line),
      instructions, artifactCount, artifactStore,
    }).start()
  }

  receiveResponse(message, line) {
    const waiter = this.pending.get(message.id)
    if (waiter) waiter.finish({ status: 200, body: message, raw: line })
    else if (typeof message.method === 'string') for (const stream of this.streams) stream.event(message, line)
  }

  /** One event stream per client session; a second GET must not steal events. */
  attachStream(response) {
    if (this.closed || this.server.closed || this.streams.size) return null
    this.lastUsed = Date.now()
    const stream = new SseStream(response)
    this.streams.add(stream)
    const detach = () => this.streams.delete(stream)
    response.on('close', detach)
    response.on('error', detach)
    return stream
  }

  dispatch(message, frameBytes) {
    if (this.closed || this.server.closed) return { status: 404, body: rpcError(-32000, 'MCP session not found') }
    this.lastUsed = Date.now()
    if (!Object.hasOwn(message, 'id')) {
      this.server.receiveMessage(message, frameBytes)
      if (message.method === 'notifications/cancelled') {
        const cancelled = this.pending.get(message.params?.requestId)
        if (cancelled && cancelled.method !== 'initialize') cancelled.finish({ status: 202 })
      }
      return { status: 202 }
    }
    if (this.pending.has(message.id)) return { status: 400, body: rpcError(-32600, 'Request ID is already outstanding', message.id) }
    if (this.pending.size >= MAX_PENDING_REQUESTS) return { status: 429, body: rpcError(-32000, 'Too many HTTP requests', message.id) }
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer)
        this.pending.delete(message.id)
        this.lastUsed = Date.now()
        resolve(result)
      }
      const timer = setTimeout(() => {
        finish({ status: 504, body: rpcError(-32000, 'MCP response timed out. A dispatched mutation may already have completed.', message.id) })
      }, this.server.limits.requestTimeoutMs + 1000)
      timer.unref?.()
      this.pending.set(message.id, { method: message.method, finish })
      this.server.receiveMessage(message, frameBytes)
    })
  }

  async close() {
    if (this.closed) return
    this.closed = true
    for (const stream of this.streams) stream.close()
    this.streams.clear()
    for (const waiter of this.pending.values()) waiter.finish({ status: 404 })
    await this.server.close()
    this.input.destroy()
    this.output.destroy()
  }
}

function rpcError(code, message, id = null, data) {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } }
}

class HttpProtocolError extends Error {
  constructor(code, message, data) {
    super(message)
    this.code = code
    this.data = data
  }
}

function decodeMcpHeaderValue(raw) {
  if (!raw.startsWith('=?base64?') || !raw.endsWith('?=')) return raw
  const match = BASE64_HEADER_PATTERN.exec(raw)
  if (!match || match[1].length % 4 !== 0) return undefined
  try { return UTF8_DECODER.decode(Buffer.from(match[1], 'base64')) } catch { return undefined }
}

function modernHeaderProblem(headers, message, metadata) {
  const version = headers['mcp-protocol-version']
  if (typeof version !== 'string' || version !== metadata.protocolVersion) {
    return 'MCP-Protocol-Version header is missing or does not match the request body protocolVersion'
  }
  const method = headers['mcp-method']
  if (typeof method !== 'string' || method !== message.method) {
    return 'Mcp-Method header is missing or does not match the request body method'
  }
  const field = Object.hasOwn(MODERN_NAME_FIELDS, message.method) ? MODERN_NAME_FIELDS[message.method] : undefined
  const expected = field === undefined ? undefined : message.params?.[field]
  if (typeof expected === 'string') {
    const raw = headers['mcp-name']
    if (typeof raw !== 'string' || !raw) return 'Mcp-Name header is required'
    const decoded = decodeMcpHeaderValue(raw)
    if (decoded === undefined) return 'Mcp-Name header is malformed'
    if (decoded !== expected) return 'Mcp-Name header does not match the request body'
  }
  return null
}

// An explicit range takes priority over a wildcard, even when its weight is zero.
function acceptedMedia(accept) {
  const weights = new Map()
  for (const item of (accept ?? '*/*').split(',')) {
    const [type, ...params] = item.trim().toLowerCase().split(';')
    const range = type.trim()
    let weight = 1
    for (const param of params) {
      if (!/^\s*q\s*=/.test(param)) continue
      const value = param.slice(param.indexOf('=') + 1).trim()
      weight = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0
      break
    }
    weights.set(range, Math.max(weights.get(range) ?? 0, weight))
  }
  const any = weights.get('*/*') ?? 0
  return {
    json: weights.get('application/json') ?? weights.get('application/*') ?? any,
    sse: weights.get('text/event-stream') ?? weights.get('text/*') ?? any,
  }
}

function respond(response, status, body, headers = {}, { sse = false, raw } = {}) {
  if (response.writableEnded || response.destroyed) return
  if (raw !== undefined) {
    if (sse && status === 200) {
      response.writeHead(200, {
        ...headers,
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
      })
      response.end(`event: message\ndata: ${raw}\n\n`)
      return
    }
    response.writeHead(status, { ...headers, 'content-type': 'application/json' })
    response.end(raw)
    return
  }
  if (sse && status === 200 && body !== undefined) {
    response.writeHead(200, {
      ...headers,
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
    })
    response.end(`event: message\ndata: ${JSON.stringify(body)}\n\n`)
    return
  }
  response.writeHead(status, body === undefined ? headers : { ...headers, 'content-type': 'application/json' })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

async function facadeFromSocket({ endpoint, sessionId, token, connectTimeoutMs, pluginBridge, localWeave, weaveRuntime }) {
  const socket = new SocketDesignBackend({ endpoint, sessionId, token, connectTimeoutMs })
  const operation = await socket.connect()
  const facade = new FigmaFacade({
    execute: (request, context) => operation.execute(request, context),
    methods: [...operation.methods.values()],
    scope: operation.scope,
    target: operation.target,
    terminalSignal: socket.terminalSignal,
    pluginBridge,
    pluginRun: pluginBridge ? false : true,
    localWeave,
    weaveRuntime,
  })
  return { facade, close: () => socket.close() }
}

function listenOnce(server, listenPort, host) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(listenPort, host)
  })
}

/** Loopback Streamable HTTP using JSON/SSE responses and per-client MCP sessions.
 * Bind address must be a loopback host. Defaults to port 3845 (falling back to an
 * ephemeral port when 3845 is busy unless an explicit non-zero port was pinned).
 * When a bearer token is configured, Authorization: Bearer <token> is enforced
 * unless allowUnauthenticatedLoopback is explicitly enabled; when backend is
 * supplied without a token, loopback-only unauthenticated mode is used unless
 * allowUnauthenticatedLoopback is false.
 * GET /mcp opens one text/event-stream per session for server notifications. */
export async function startLoopbackFigmaMcp({
  endpoint, sessionId, token, backend, host = '127.0.0.1', port,
  allowPortFallback, allowUnauthenticatedLoopback,
  connectTimeoutMs = 10000, pluginBridge, localWeave, weaveRuntime,
  defaultPort = DEFAULT_FIGMA_MCP_PORT, instructions, artifactCount, advertisedHost,
} = {}) {
  if (host !== '127.0.0.1' && host !== '::1') throw new TypeError('Figma MCP HTTP listens on loopback only')
  const hasToken = typeof token === 'string' && token.length > 0
  if (token !== undefined && token !== null && token !== '' && (!hasToken || token.length < 16)) {
    throw new TypeError('An ephemeral bridge token is required')
  }
  if (!backend && !hasToken) {
    throw new TypeError('An ephemeral bridge token is required')
  }
  const unauthenticatedLoopback = allowUnauthenticatedLoopback === undefined
    ? !hasToken
    : allowUnauthenticatedLoopback === true
  if (!hasToken && !unauthenticatedLoopback) {
    throw new TypeError('An ephemeral bridge token is required')
  }
  const requestedPort = port === undefined ? defaultPort : port
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new TypeError('port must be an integer between 0 and 65535')
  }
  const canFallbackPort = allowPortFallback === undefined ? port === undefined : allowPortFallback === true
  const requiresBearer = !unauthenticatedLoopback

  const urlHost = host === '::1' ? '[::1]' : host
  const advertisedHostValue = advertisedHost ?? urlHost
  const owned = backend ? null : await facadeFromSocket({ endpoint, sessionId, token, connectTimeoutMs, pluginBridge, localWeave, weaveRuntime })
  const source = backend ?? owned.facade
  const assets = new TemporaryAssetStore()
  let assetBaseUrl = null
  if (source && typeof source === 'object') {
    source.assets = assets
    source.assetBaseUrl = () => assetBaseUrl
    source.assetRequiresBearer = () => requiresBearer
    if (localWeave !== undefined) source.localWeave = localWeave === true
    if (weaveRuntime !== undefined) source.weaveRuntime = weaveRuntime
  }
  const sharedBackend = {
    listTools: (...args) => source.listTools(...args),
    callTool: (...args) => source.callTool(...args),
    terminalSignal: source.terminalSignal,
    toolCatalogStatic: source.toolCatalogStatic === true,
  }
  const sessions = new Map()
  const modernArtifacts = new ArtifactResources({ maxArtifacts: FIGMA_ASSET_LIMIT, maxResponseBytes: DEFAULT_LIMITS.messageBytes })
  const modernClientId = randomUUID()
  const modernRequests = new Set()
  let modernPending = 0
  let closing = false
  function retire(id, session) {
    if (sessions.get(id) === session) sessions.delete(id)
    source?.clearSessionState?.(id)
    return session.close()
  }
  function clearModernState() {
    modernArtifacts.clear()
    source?.clearSessionState?.(modernClientId)
  }
  function expireSessions() {
    const now = Date.now()
    for (const [id, session] of sessions) {
      if (!session.pending.size && !session.streams.size && now - session.lastUsed > SESSION_IDLE_MS) void retire(id, session)
    }
  }
  const revoke = () => {
    assets.clear()
    source?.codeConnectStores?.clear?.()
    source?.weaveRuntime?.close?.()
    clearModernState()
    for (const [id, session] of sessions) void retire(id, session)
    for (const session of modernRequests) void session.close()
    modernRequests.clear()
  }
  if (sharedBackend.terminalSignal?.aborted) revoke()
  else sharedBackend.terminalSignal?.addEventListener('abort', revoke, { once: true })
  async function handleModernRequest(request, response, message, frameBytes, ssePost) {
    let metadata
    try { metadata = admitModern(message.params, HttpProtocolError) }
    catch (error) {
      if (!response.writableEnded && !response.destroyed) {
        respond(response, 400, rpcError(error.code, error.message, message.id ?? null, error.data))
      }
      return
    }
    const problem = modernHeaderProblem(request.headers, message, metadata)
    if (problem) {
      respond(response, 400, rpcError(-32020, `Header mismatch: ${problem}`, message.id ?? null))
      return
    }
    if (closing || sharedBackend.terminalSignal?.aborted) {
      respond(response, 404, rpcError(-32000, 'The desktop authorization has ended', message.id ?? null))
      return
    }
    if (!Object.hasOwn(message, 'id')) {
      if (message.method === 'notifications/cancelled' && isRequestId(message.params?.requestId)) {
        // Stateless requests already passed the listener's grant checks. Client
        // metadata only disambiguates IDs within that grant, never authorizes.
        let match
        for (const session of modernRequests) {
          if (!session.pending.has(message.params.requestId) ||
              session.clientName !== metadata.clientInfo?.name || session.clientVersion !== metadata.clientInfo?.version) continue
          if (match) {
            respond(response, 409, rpcError(-32600, 'Ambiguous cancellation target'))
            return
          }
          match = session
        }
        match?.dispatch(message, frameBytes)
      }
      if (!response.writableEnded && !response.destroyed) respond(response, 202)
      return
    }
    if (modernPending >= MAX_MODERN_PENDING) {
      respond(response, 429, rpcError(-32000, 'Too many HTTP requests', message.id))
      return
    }
    const requestSession = new HttpMcpSession(sharedBackend, modernClientId, { artifactStore: modernArtifacts, instructions, artifactCount })
    requestSession.clientName = metadata.clientInfo?.name
    requestSession.clientVersion = metadata.clientInfo?.version
    modernPending += 1
    modernRequests.add(requestSession)
    let result
    try {
      result = await requestSession.dispatch(message, frameBytes)
    } finally {
      modernPending -= 1
      modernRequests.delete(requestSession)
      await requestSession.close()
    }
    if (response.writableEnded || response.destroyed) return
    let status = result.status
    if (status === 200 && result.body?.error?.code === -32601) status = 404
    respond(response, status, result.body, {}, { sse: ssePost, raw: result.raw })
  }
  const server = http.createServer((request, response) => {
    const remote = request.socket.remoteAddress
    if (!loopbackAddressAllowed(remote)) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Loopback clients only' } }))
      return
    }
    if (!loopbackHostAllowed(request.headers.host)) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Host header is not allowed' } }))
      return
    }
    const origin = request.headers.origin
    const localPort = request.socket.localPort
    const allowedOrigins = new Set([
      `http://${urlHost}:${localPort}`, `http://127.0.0.1:${localPort}`,
      `http://localhost:${localPort}`, `http://[::1]:${localPort}`,
    ])
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Origin is not allowed' } }))
      return
    }
    const authHeader = request.headers.authorization
    const authOk = unauthenticatedLoopback
      ? (authHeader === undefined || (hasToken && authorized(authHeader, token)))
      : (hasToken && authorized(authHeader, token))
    if (!authOk) {
      response.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } }))
      return
    }
    const assetId = request.method === 'GET' || request.method === 'HEAD' ? assetIdFromPath(request.url) : null
    if (assetId) {
      if (closing || sharedBackend.terminalSignal?.aborted) {
        respond(response, 404, rpcError(-32000, 'The desktop authorization has ended'))
        return
      }
      const entry = assets.read(assetId)
      if (!entry) {
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32002, message: 'Asset expired or unknown' } }))
        return
      }
      response.writeHead(200, {
        'content-type': entry.mimeType,
        'x-content-type-options': 'nosniff',
        'content-length': entry.bytes.length,
        'cache-control': 'private, no-store',
        'content-disposition': `attachment; filename="${String(entry.filename).replace(/["\r\n]/g, '')}"`,
      })
      response.end(request.method === 'HEAD' ? undefined : entry.bytes)
      return
    }
    const requestPath = typeof request.url === 'string' ? request.url.split('?')[0] : ''
    if (requestPath !== '/mcp') {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32601, message: 'Not found' } }))
      return
    }
    if (closing || sharedBackend.terminalSignal?.aborted) {
      respond(response, 404, rpcError(-32000, 'The desktop authorization has ended'))
      return
    }
    expireSessions()
    const protocolVersion = request.headers['mcp-protocol-version']
    const id = request.headers['mcp-session-id']
    const existing = sessions.get(id)
    if (request.method !== 'POST' && protocolVersion !== undefined && protocolVersion !== PROTOCOL_VERSION && protocolVersion !== MODERN_PROTOCOL_VERSION) {
      respond(response, 400, rpcError(-32600, 'Unsupported MCP-Protocol-Version'))
      return
    }
    if (request.method !== 'POST' && id !== undefined && !existing) {
      respond(response, 404, rpcError(-32000, 'MCP session not found'))
      return
    }
    if (request.method !== 'POST' && existing && protocolVersion !== undefined && protocolVersion !== existing.protocolVersion) {
      respond(response, 400, rpcError(-32600, 'Protocol version does not match this session'))
      return
    }
    if (request.method === 'GET') {
      if (!existing) {
        respond(response, 400, rpcError(-32600, 'MCP-Session-Id is required'))
        return
      }
      if (!acceptedMedia(request.headers.accept ?? '').sse) {
        respond(response, 406, rpcError(-32600, 'GET requires Accept: text/event-stream'), { allow: 'GET, POST, DELETE' })
        return
      }
      if (!existing.attachStream(response)) {
        respond(response, 409, rpcError(-32000, 'This MCP session already has an open event stream'))
      }
      return
    }
    if (request.method !== 'POST' && request.method !== 'DELETE') {
      respond(response, 405, rpcError(-32601, 'Use GET for the event stream, POST for JSON-RPC, or DELETE to end the session.'), { allow: 'GET, POST, DELETE' })
      return
    }
    if (request.method === 'DELETE') {
      if (!existing) respond(response, 400, rpcError(-32600, 'MCP-Session-Id is required'))
      else void retire(id, existing).then(() => respond(response, 204))
      return
    }
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      respond(response, 415, rpcError(-32600, 'POST requires Content-Type: application/json'))
      return
    }
    const accepted = acceptedMedia(request.headers.accept)
    if (!accepted.json && !accepted.sse) {
      respond(response, 406, rpcError(-32600, 'POST requires an acceptable JSON or event stream response'))
      return
    }
    const ssePost = accepted.sse > accepted.json
    const chunks = []
    let bytes = 0
    let failed = false
    request.on('error', () => {
      failed = true
      chunks.length = 0
    })
    request.on('data', chunk => {
      if (failed) return
      bytes += chunk.length
      if (bytes > MAX_BODY) {
        failed = true
        chunks.length = 0
        respond(response, 413, rpcError(-32000, 'Request body exceeds 1 MiB'), { connection: 'close' })
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      void (async () => {
        if (failed || response.writableEnded || response.destroyed) return
        let message
        try { message = JSON.parse(UTF8_DECODER.decode(Buffer.concat(chunks))) }
        catch {
          response.writeHead(400, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }))
          return
        }
        if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
          || Object.hasOwn(message, 'id') && !isRequestId(message.id)) {
          respond(response, 400, rpcError(-32600, 'Expected one JSON-RPC request or notification'))
          return
        }
        if (id !== undefined && !existing) {
          respond(response, 404, rpcError(-32000, 'MCP session not found', Object.hasOwn(message, 'id') ? message.id : null))
          return
        }
        const modernBody = hasModernEnvelope(message) || (!existing && protocolVersion === MODERN_PROTOCOL_VERSION)
        if (modernBody && !existing) {
          await handleModernRequest(request, response, message, bytes, ssePost)
          return
        }
        if (existing) {
          if (protocolVersion !== undefined && protocolVersion !== existing.protocolVersion) {
            respond(response, 400, rpcError(-32600, 'Protocol version does not match this session'))
            return
          }
          if (message.method === 'initialize') {
            respond(response, 400, rpcError(-32600, 'Initialize without an MCP-Session-Id', message.id))
            return
          }
          const result = await existing.dispatch(message, bytes)
          if (!response.writableEnded && !response.destroyed) respond(response, result.status, result.body, {}, { sse: ssePost, raw: result.raw })
          return
        }
        if (protocolVersion !== undefined && protocolVersion !== PROTOCOL_VERSION) {
          respond(response, 400, rpcError(-32600, 'Unsupported MCP-Protocol-Version'))
          return
        }
        if (message.method !== 'initialize' || !Object.hasOwn(message, 'id')) {
          respond(response, 400, rpcError(-32600, 'MCP-Session-Id is required', message.id))
          return
        }
        if (closing || sharedBackend.terminalSignal?.aborted) {
          respond(response, 404, rpcError(-32000, 'The desktop authorization has ended'))
          return
        }
        if (sessions.size >= MAX_SESSIONS) {
          respond(response, 429, rpcError(-32000, 'HTTP session limit reached; end an unused session', message.id))
          return
        }
        const clientId = randomUUID()
        const session = new HttpMcpSession(sharedBackend, clientId, { instructions, artifactCount })
        sessions.set(clientId, session)
        void session.server.done.then(() => retire(clientId, session))
        const result = await session.dispatch(message, bytes)
        const negotiated = result.body?.result?.protocolVersion
        if (typeof negotiated === 'string' && sessions.has(clientId) && !response.destroyed) {
          session.protocolVersion = negotiated
          respond(response, result.status, result.body, { 'Mcp-Session-Id': clientId }, { sse: ssePost, raw: result.raw })
        } else {
          await retire(clientId, session)
          if (!response.writableEnded && !response.destroyed) respond(response, result.status, result.body)
        }
      })().catch(() => {
        if (!response.writableEnded && !response.destroyed) {
          respond(response, 500, rpcError(-32603, 'Internal MCP server error'))
        }
      })
    })
  })
  try {
    try {
      await listenOnce(server, requestedPort, host)
    } catch (error) {
      if (requestedPort !== 0 && canFallbackPort && (error?.code === 'EADDRINUSE' || error?.code === 'EACCES')) {
        await listenOnce(server, 0, host)
      } else {
        throw error
      }
    }
  } catch (error) {
    sharedBackend.terminalSignal?.removeEventListener('abort', revoke)
    await owned?.close()
    throw error
  }
  const address = server.address()
  const boundPort = typeof address === 'object' && address ? address.port : requestedPort
  assetBaseUrl = `http://${urlHost}:${boundPort}`
  return {
    url: `http://${advertisedHostValue}:${boundPort}/mcp`,
    port: boundPort,
    requiresBearer,
    close: async () => {
      closing = true
      sharedBackend.terminalSignal?.removeEventListener('abort', revoke)
      assets.clear()
      source?.codeConnectStores?.clear?.()
      source?.weaveRuntime?.close?.()
      clearModernState()
      await Promise.all([
        ...[...sessions].map(([id, session]) => retire(id, session)),
        ...[...modernRequests].map(session => session.close()),
      ])
      server.closeIdleConnections?.()
      const forceTimer = setTimeout(() => server.closeAllConnections(), 50)
      forceTimer.unref?.()
      await new Promise(resolve => server.close(resolve))
      clearTimeout(forceTimer)
      await new Promise(resolve => setTimeout(resolve, 5))
      await owned?.close()
    },
  }
}

function parsePort(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,4})$/.test(value) || Number(value) > 65535) {
    throw new Error('--port requires an integer between 0 and 65535')
  }
  return Number(value)
}

export function extractHttpFlags(argv, env = process.env) {
  return extractLoopbackFlags(argv, env.FUTUREOX_FIGMA_MCP_PORT, env.FUTUREOX_FIGMA_UNAUTHENTICATED_LOOPBACK)
}

export function extractLoopbackFlags(argv, portSetting, unauthenticatedSetting) {
  const forward = []
  const envPort = portSetting?.trim()
  let port
  let portSeen = false
  let allowUnauthenticatedLoopback = unauthenticatedSetting === '1' || unauthenticatedSetting === 'true' ? true : undefined
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--allow-unauthenticated-loopback') {
      allowUnauthenticatedLoopback = true
      continue
    }
    if (flag === '--port' || flag.startsWith('--port=')) {
      if (portSeen) throw new Error('--port may only be specified once')
      portSeen = true
      port = parsePort(flag === '--port' ? argv[++i] : flag.slice(7))
      continue
    }
    forward.push(flag)
  }
  if (port === undefined && envPort) port = parsePort(envPort)
  return { forward, port, allowUnauthenticatedLoopback }
}

async function main(argv = process.argv.slice(2)) {
  const { forward, port, allowUnauthenticatedLoopback } = extractHttpFlags(argv)
  const options = parseOptions(forward)
  if (options.help) {
    process.stderr.write('Futureox Design Figma-shaped MCP (loopback Streamable HTTP)\nUsage: node src/figma-http.mjs --socket ABSOLUTE_SOCKET_PATH --session SESSION_ID [--port 3845] [--allow-unauthenticated-loopback]\nToken: FUTUREOX_DESIGN_BRIDGE_TOKEN. The URL is printed to stderr. Clients send Authorization: Bearer <token> unless --allow-unauthenticated-loopback is set.\nPOST sends JSON-RPC: modern 2026-07-28 requests are stateless (server/discover without initialize or session); legacy GET opens one notification stream per initialized session and DELETE ends it.\nThe desktop app starts this listener when local automation is enabled. Use this command when that listener is unavailable.\n')
    return
  }
  const server = await startLoopbackFigmaMcp({
    endpoint: options.endpoint, sessionId: options.sessionId, token: options.token,
    port, allowUnauthenticatedLoopback,
  })
  const authNote = server.requiresBearer
    ? 'Send Authorization: Bearer with FUTUREOX_DESIGN_BRIDGE_TOKEN. The token is not printed.'
    : 'Loopback-only unauthenticated mode enabled for local Figma-compatible clients.'
  process.stderr.write(`Futureox Figma MCP listening on ${server.url}\n${authNote}\n`)
  await new Promise(resolve => {
    const stop = () => { void server.close().then(resolve) }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

if (isDirectInvocation(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`[futureox-figma-mcp] ${redactBridgeToken(error?.message ?? error)}\n`)
    process.exitCode = 1
  })
}
