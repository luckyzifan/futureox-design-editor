// Observes the HTTP facade of a packaged desktop grant.
// A published package can accept initialize and still omit Mcp-Session-Id.
// That is a failure of the package, recorded here, and it must not abort the
// later facade probes. The bearer token and session id stay out of the report.
const SESSION_MISSING = '此包的 initialize 没有 Mcp-Session-Id'

function redact(text, secret) {
  const value = String(text ?? '')
  return secret ? value.split(secret).join('[redacted]') : value
}

function errorCode(body) {
  const code = body?.error?.code ?? body?.result?.structuredContent?.error?.code
  return code === undefined ? null : code
}

function toolPayload(body) {
  const payload = body?.result?.structuredContent?.result
  return payload && typeof payload === 'object' ? payload : null
}

async function readMessage(response) {
  if (response.status === 202) {
    await response.text().catch(() => {})
    return { body: null, text: '' }
  }
  const text = await response.text()
  if (!text) return { body: null, text: '' }
  try { return { body: JSON.parse(text), text } }
  catch { return { body: null, text } }
}

export async function observePackagedFigmaHttp({ url, token, fileKey, designNodeId, timeoutMs = 15000 } = {}) {
  if (typeof url !== 'string' || !url) throw new TypeError('Figma MCP URL is required')
  if (typeof token !== 'string' || token.length < 16) throw new TypeError('Bridge token is required')
  if (typeof fileKey !== 'string' || !fileKey) throw new TypeError('fileKey is required')
  if (typeof designNodeId !== 'string' || !designNodeId) throw new TypeError('design node id is required')
  const report = {
    sessionStatus: 'failed',
    sessionFailure: null,
    unauthenticated: null,
    initialize: null,
    initialized: null,
    eventStream: null,
    tools: null,
    getMetadata: null,
    getMetadataNode: null,
    getDesignContext: null,
    useFigma: null,
  }
  let serial = 0
  let sessionId = null
  let protocolVersion = null
  const authHeaders = () => {
    const headers = {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    if (sessionId) headers['mcp-session-id'] = sessionId
    if (sessionId && protocolVersion) headers['mcp-protocol-version'] = protocolVersion
    return headers
  }
  const failed = error => ({ failed: true, message: redact(error?.message || String(error), token).slice(0, 180) })
  async function post(method, params, note = false) {
    const response = await fetch(url, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id: ++serial }), method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const message = await readMessage(response)
    return { status: response.status, sessionHeader: response.headers.get('mcp-session-id'), ...message }
  }
  async function attempt(run) {
    try { return await run() }
    catch (error) { return failed(error) }
  }

  const denied = await attempt(async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    await response.text().catch(() => {})
    return { status: response.status, wwwAuthenticate: response.headers.get('www-authenticate') }
  })
  report.unauthenticated = denied.failed
    ? { status: null, wwwAuthenticate: null, errorCode: 'request_failed', message: denied.message }
    : { status: denied.status, wwwAuthenticate: denied.wwwAuthenticate, errorCode: null, message: null }

  const init = await attempt(() => post('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'local-package', version: '1' },
  }))
  if (init.failed) {
    report.initialize = { status: null, mcpSessionIdPresent: false, protocolVersion: null, serverName: null, errorCode: 'request_failed', message: init.message }
    report.sessionFailure = 'initialize request failed'
    return { report, mcpSessionId: null }
  }
  const mcpSessionId = typeof init.sessionHeader === 'string' && init.sessionHeader ? init.sessionHeader : null
  report.initialize = {
    status: init.status,
    mcpSessionIdPresent: Boolean(mcpSessionId),
    protocolVersion: init.body?.result?.protocolVersion ?? null,
    serverName: init.body?.result?.serverInfo?.name ?? null,
    errorCode: errorCode(init.body),
    message: null,
  }
  if (mcpSessionId) {
    sessionId = mcpSessionId
    protocolVersion = report.initialize.protocolVersion
    report.sessionStatus = 'passed'
    report.sessionFailure = null
  } else {
    report.sessionStatus = 'failed'
    report.sessionFailure = SESSION_MISSING
  }

  const stream = await attempt(async () => {
    const headers = { authorization: 'Bearer ' + token, accept: 'text/event-stream' }
    if (sessionId) headers['mcp-session-id'] = sessionId
    if (sessionId && protocolVersion) headers['mcp-protocol-version'] = protocolVersion
    const response = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) })
    if (response.status === 200) {
      await response.body?.cancel()
      return { status: response.status, allow: response.headers.get('allow'), errorCode: null, message: null }
    }
    const message = await readMessage(response)
    return {
      status: response.status,
      allow: response.headers.get('allow'),
      errorCode: errorCode(message.body),
      message: redact(message.body?.error?.message || message.text, token).slice(0, 180) || null,
    }
  })
  report.eventStream = stream.failed
    ? { status: null, allow: null, errorCode: 'request_failed', message: stream.message }
    : stream

  const note = await attempt(() => post('notifications/initialized', {}, true))
  report.initialized = note.failed
    ? { status: null, errorCode: 'request_failed', message: note.message }
    : { status: note.status, errorCode: null, message: null }

  const listed = await attempt(() => post('tools/list', {}))
  if (listed.failed) {
    report.tools = { status: null, names: [], includesGetSelection: false, errorCode: 'request_failed', message: listed.message }
  } else {
    const names = Array.isArray(listed.body?.result?.tools) ? listed.body.result.tools.map(tool => tool?.name).filter(name => typeof name === 'string') : []
    report.tools = {
      status: listed.status,
      names,
      includesGetSelection: names.includes('get_selection'),
      errorCode: errorCode(listed.body),
      message: null,
    }
  }

  const pages = await attempt(() => post('tools/call', { name: 'get_metadata', arguments: { fileKey } }))
  const pagePayload = pages.failed ? null : toolPayload(pages.body)
  const pageId = typeof pagePayload?.pages?.[0]?.id === 'string' ? pagePayload.pages[0].id : null
  report.getMetadata = pages.failed
    ? { status: null, isError: null, errorCode: 'request_failed', pageId: null, fileKeyIgnored: null, message: pages.message }
    : {
      status: pages.status,
      isError: pages.body?.result?.isError ?? null,
      errorCode: errorCode(pages.body),
      pageId,
      fileKeyIgnored: typeof pagePayload?.fileKeyIgnored === 'boolean' ? pagePayload.fileKeyIgnored : null,
      message: null,
    }

  let spokenId = null
  if (pages.failed || !pageId) {
    report.getMetadataNode = { status: null, isError: null, errorCode: pages.failed ? 'request_failed' : 'page_not_listed', spokenId: null, message: null }
  } else {
    const outline = await attempt(() => post('tools/call', { name: 'get_metadata', arguments: { fileKey, nodeId: pageId } }))
    const nodes = outline.failed ? null : toolPayload(outline.body)?.nodes
    spokenId = Array.isArray(nodes) ? nodes.find(node => node?.name === 'External MCP card')?.id ?? null : null
    if (typeof spokenId !== 'string') spokenId = null
    report.getMetadataNode = outline.failed
      ? { status: null, isError: null, errorCode: 'request_failed', spokenId: null, message: outline.message }
      : { status: outline.status, isError: outline.body?.result?.isError ?? null, errorCode: errorCode(outline.body), spokenId, message: null }
  }

  if (!spokenId) {
    report.getDesignContext = { status: null, isError: null, errorCode: 'spoken_node_not_found', format: null, mentionsCard: false, message: null }
  } else {
    const context = await attempt(() => post('tools/call', {
      name: 'get_design_context',
      arguments: { fileKey, nodeId: spokenId, excludeScreenshot: true, forceCode: true },
    }))
    const result = context.failed ? null : toolPayload(context.body)
    report.getDesignContext = context.failed
      ? { status: null, isError: null, errorCode: 'request_failed', format: null, mentionsCard: false, message: context.message }
      : {
        status: context.status,
        isError: context.body?.result?.isError ?? null,
        errorCode: errorCode(context.body),
        format: typeof result?.format === 'string' ? result.format : null,
        mentionsCard: typeof result?.code === 'string' && result.code.includes('External MCP card'),
        message: null,
      }
  }

  const moved = await attempt(() => post('tools/call', {
    name: 'use_figma',
    arguments: {
      fileKey,
      description: 'Place card',
      code: `const node = figma.getNodeById(${JSON.stringify(designNodeId)}); node.x = 100; node.y = 200; figma.closePlugin('moved')`,
    },
  }))
  report.useFigma = moved.failed
    ? { status: null, isError: null, errorCode: 'request_failed', message: moved.message }
    : { status: moved.status, isError: moved.body?.result?.isError ?? null, errorCode: errorCode(moved.body), message: null }
  return { report, mcpSessionId: sessionId }
}
