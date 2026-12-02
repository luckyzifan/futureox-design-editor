// Observes the HTTP facade of a packaged desktop grant.
// A published package can accept initialize and still omit Mcp-Session-Id.
// That is a failure of the package, recorded here, and it must not abort the
// later facade probes. The bearer token and session id stay out of the report.
import { randomUUID } from 'node:crypto'

const SESSION_MISSING = '此包的 initialize 没有 Mcp-Session-Id'
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function redact(text, secrets) {
  let value = String(text ?? '')
  for (const secret of Array.isArray(secrets) ? secrets : [secrets]) {
    if (secret) value = value.split(secret).join('[redacted]')
  }
  return value
}

function hasPngSignature(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)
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
    sessionEnforcement: null,
    unauthenticated: null,
    initialize: null,
    initialized: null,
    eventStream: null,
    tools: null,
    getMetadata: null,
    getMetadataNode: null,
    getDesignContext: null,
    getScreenshot: null,
    useFigma: null,
  }
  let serial = 0
  let sessionId = null
  let protocolVersion = null
  let resourceUri = null
  let assetUrl = null
  const secrets = () => [token, sessionId, resourceUri, assetUrl].filter(Boolean)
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
  const failed = error => ({ failed: true, message: redact(error?.message || String(error), secrets()).slice(0, 180) })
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
    return { report, mcpSessionId: null, resourceUri: null, assetUrl: null }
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
    const baseHeaders = {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    const missingSession = await attempt(async () => {
      const response = await fetch(url, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: ++serial, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const message = await readMessage(response)
      return { status: response.status, errorCode: errorCode(message.body) }
    })
    let unknownCandidate = randomUUID()
    if (unknownCandidate === sessionId) unknownCandidate = randomUUID()
    const unknownSession = await attempt(async () => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...baseHeaders, 'mcp-session-id': unknownCandidate },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++serial, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const message = await readMessage(response)
      return { status: response.status, errorCode: errorCode(message.body) }
    })
    const reinitialize = await attempt(async () => {
      const response = await fetch(url, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++serial,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'duplicate-init', version: '1' } },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const message = await readMessage(response)
      return { status: response.status, errorCode: errorCode(message.body) }
    })
    const secondaryLifecycle = await attempt(async () => {
      const secondInit = await fetch(url, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++serial,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ephemeral-session', version: '1' } },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      await readMessage(secondInit)
      const secondId = secondInit.headers.get('mcp-session-id')
      if (!secondId || secondId === sessionId) {
        return { distinctSessionIssued: false, deletedSessionStatus: null, afterDeleteStatus: null }
      }
      const deleted = await fetch(url, {
        method: 'DELETE',
        headers: { authorization: 'Bearer ' + token, 'mcp-session-id': secondId },
        signal: AbortSignal.timeout(timeoutMs),
      })
      await deleted.text().catch(() => {})
      const afterDelete = await fetch(url, {
        method: 'POST',
        headers: { ...baseHeaders, 'mcp-session-id': secondId },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++serial, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      await readMessage(afterDelete)
      return {
        distinctSessionIssued: true,
        deletedSessionStatus: deleted.status,
        afterDeleteStatus: afterDelete.status,
      }
    })
    report.sessionEnforcement = {
      missingSessionStatus: missingSession.failed ? null : missingSession.status,
      missingSessionErrorCode: missingSession.failed ? 'request_failed' : missingSession.errorCode,
      unknownSessionStatus: unknownSession.failed ? null : unknownSession.status,
      unknownSessionErrorCode: unknownSession.failed ? 'request_failed' : unknownSession.errorCode,
      reinitializeStatus: reinitialize.failed ? null : reinitialize.status,
      reinitializeErrorCode: reinitialize.failed ? 'request_failed' : reinitialize.errorCode,
      distinctSessionIssued: secondaryLifecycle.failed ? false : secondaryLifecycle.distinctSessionIssued,
      deletedSessionStatus: secondaryLifecycle.failed ? null : secondaryLifecycle.deletedSessionStatus,
      afterDeleteStatus: secondaryLifecycle.failed ? null : secondaryLifecycle.afterDeleteStatus,
    }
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
      message: redact(message.body?.error?.message || message.text, secrets()).slice(0, 180) || null,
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
    report.getScreenshot = { status: null, isError: null, errorCode: 'spoken_node_not_found', mcpResourcePng: false, unauthenticatedAssetStatus: null, authorizedAssetStatus: null, authorizedAssetPng: false, bytesMatchResource: false, message: null }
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

    const screenshot = await attempt(() => post('tools/call', {
      name: 'get_screenshot',
      arguments: { fileKey, nodeId: spokenId, enableBase64Response: true },
    }))
    if (screenshot.failed) {
      report.getScreenshot = {
        status: null, isError: null, errorCode: 'request_failed',
        mcpResourcePng: false, unauthenticatedAssetStatus: null, authorizedAssetStatus: null,
        authorizedAssetPng: false, bytesMatchResource: false, message: screenshot.message,
      }
    } else {
      const shotResult = toolPayload(screenshot.body)
      const content = Array.isArray(screenshot.body?.result?.content) ? screenshot.body.result.content : []
      const linkUri = content.find(block => block?.type === 'resource_link' && typeof block.uri === 'string')?.uri ?? null
      const remoteUrl = typeof shotResult?.url === 'string' && /^http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+\//.test(shotResult.url)
        ? shotResult.url
        : null
      if (linkUri) resourceUri = linkUri
      if (remoteUrl) assetUrl = remoteUrl
      let resourceBytes = null
      let mcpResourcePng = false
      if (linkUri && sessionId) {
        const readRes = await attempt(() => post('resources/read', { uri: linkUri }))
        const blob = !readRes.failed ? readRes.body?.result?.contents?.[0]?.blob : null
        if (typeof blob === 'string') {
          const decoded = Buffer.from(blob, 'base64')
          if (hasPngSignature(decoded)) {
            resourceBytes = decoded
            mcpResourcePng = true
          }
        }
      }
      let unauthenticatedAssetStatus = null
      let authorizedAssetStatus = null
      let authorizedAssetPng = false
      let bytesMatchResource = false
      if (remoteUrl) {
        const anonAsset = await attempt(async () => {
          const response = await fetch(remoteUrl, { signal: AbortSignal.timeout(timeoutMs) })
          await response.arrayBuffer().catch(() => {})
          return { status: response.status }
        })
        if (!anonAsset.failed) unauthenticatedAssetStatus = anonAsset.status
        const authAsset = await attempt(async () => {
          const response = await fetch(remoteUrl, {
            headers: { authorization: 'Bearer ' + token },
            signal: AbortSignal.timeout(timeoutMs),
          })
          const bytes = Buffer.from(await response.arrayBuffer())
          return { status: response.status, bytes }
        })
        if (!authAsset.failed) {
          authorizedAssetStatus = authAsset.status
          authorizedAssetPng = authAsset.status === 200 && hasPngSignature(authAsset.bytes)
          bytesMatchResource = Boolean(authorizedAssetPng && resourceBytes && authAsset.bytes.equals(resourceBytes))
        }
      }
      report.getScreenshot = {
        status: screenshot.status,
        isError: screenshot.body?.result?.isError ?? null,
        errorCode: errorCode(screenshot.body),
        mcpResourcePng,
        unauthenticatedAssetStatus,
        authorizedAssetStatus,
        authorizedAssetPng,
        bytesMatchResource,
        message: null,
      }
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
  return { report, mcpSessionId: sessionId, resourceUri, assetUrl }
}

export async function observeRevokedFigmaHttp({
  url,
  token,
  mcpSessionId = null,
  resourceUri = null,
  assetUrl = null,
  timeoutMs = 8000,
} = {}) {
  if (typeof url !== 'string' || !url) throw new TypeError('Figma MCP URL is required')
  if (typeof token !== 'string' || token.length < 16) throw new TypeError('Bridge token is required')
  const headers = {
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  const checkPost = async (body, extraHeaders = {}) => {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, ...extraHeaders },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const message = await readMessage(response)
      const code = errorCode(message.body)
      const rejected = response.status === 404 || response.status === 401 || code === -32000
      return { rejected, status: response.status, errorCode: code, outcome: rejected ? 'http_rejected' : 'unexpected_response' }
    } catch {
      return { rejected: true, status: null, errorCode: null, outcome: 'connection_closed' }
    }
  }
  const session = await checkPost(
    {
      jsonrpc: '2.0',
      id: 1,
      method: resourceUri ? 'resources/read' : 'tools/list',
      params: resourceUri ? { uri: resourceUri } : {},
    },
    mcpSessionId ? { 'mcp-session-id': mcpSessionId } : {},
  )
  const initialize = await checkPost({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'revoked-probe', version: '1' } },
  })
  let asset = null
  if (assetUrl) {
    try {
      const response = await fetch(assetUrl, {
        headers: { authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(timeoutMs),
      })
      await response.arrayBuffer().catch(() => {})
      const rejected = response.status === 404 || response.status === 401
      asset = { rejected, status: response.status, outcome: rejected ? 'http_rejected' : 'unexpected_response' }
    } catch {
      asset = { rejected: true, status: null, outcome: 'connection_closed' }
    }
  }
  return {
    sessionRejected: session.rejected,
    initializeRejected: initialize.rejected,
    assetRejected: asset ? asset.rejected : null,
    session,
    initialize,
    asset,
  }
}
