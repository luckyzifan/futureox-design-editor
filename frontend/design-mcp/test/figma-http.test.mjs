import { encodeRgbaPng } from '../src/figma-png-codec.mjs'
import { pngChunk } from './png-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { TemporaryAssetStore, startTemporaryAssetServer, curlForAsset } from '../src/figma-assets.mjs'
import { FigmaFacade, fileKeyForDocument } from '../src/figma-facade.mjs'
import { DEFAULT_FIGMA_MCP_PORT, loopbackAddressAllowed, loopbackHostAllowed, startLoopbackFigmaMcp } from '../src/figma-http.mjs'

const token = 'ab'.repeat(16)

function facade() {
  const execute = async request => {
    if (request.method === 'selection.get') return { ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2, result: { pageId: 'page', ids: ['node-1'] } }
    if (request.method === 'node.get') return { ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2, result: { id: request.params.id, name: 'Label', kind: 'text', width: 20, height: 8, node: { id: request.params.id } } }
    return { ok: false, method: request.method, documentId: 'doc', session: 1, revision: 1, error: { code: 'missing', message: request.method } }
  }
  return new FigmaFacade({
    execute,
    methods: ['selection.get', 'node.get'].map(name => ({ name, description: 'Read', inputSchema: { type: 'object' }, mutates: false })),
    scope: 'read',
  })
}

async function post(url, body, authorization, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(authorization ? { authorization } : {}), ...headers },
    body: JSON.stringify(body),
  })
}

test('loopback check rejects other addresses', () => {
  assert.equal(loopbackAddressAllowed('127.0.0.1'), true)
  assert.equal(loopbackAddressAllowed('::1'), true)
  assert.equal(loopbackAddressAllowed('::ffff:127.0.0.1'), true)
  assert.equal(loopbackAddressAllowed('10.0.0.8'), false)
})

// Isolate short-lived servers from pooled HTTP sockets left by previous tests.
// The dedicated default-port test below still exercises 3845 and fallback.
const authorization = `Bearer ${token}`
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'integration-test', version: '1' },
} }
const initializedNote = { jsonrpc: '2.0', method: 'notifications/initialized' }
const listRequest = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
const selectionRequest = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_selection', arguments: {} } }

async function openClient(url, init = initialize) {
  const response = await post(url, init, authorization)
  assert.equal(response.status, 200)
  const id = response.headers.get('mcp-session-id')
  assert.ok(id)
  const version = (await response.json()).result.protocolVersion
  assert.equal(version, '2025-11-25')
  const headers = { 'mcp-session-id': id, 'mcp-protocol-version': version }
  assert.equal((await post(url, initializedNote, authorization, headers)).status, 202)
  return headers
}

test('HTTP server refuses public bind and serves only authorized clients with the negotiated session', async t => {
  await assert.rejects(() => startLoopbackFigmaMcp({ backend: facade(), token, host: '0.0.0.0' }), /loopback/)
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, host: '127.0.0.1', port: 0 })
  t.after(() => server.close())
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  const anonymous = await post(server.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
  assert.equal(anonymous.status, 401)
  assert.equal(anonymous.headers.get('www-authenticate'), 'Bearer')
  const wrong = await post(server.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, 'Bearer not-the-token')
  assert.equal(wrong.status, 401)
  const remoteOrigin = await post(server.url, initialize, `Bearer ${token}`, { origin: 'https://example.invalid' })
  assert.equal(remoteOrigin.status, 403)
  const init = await post(server.url, initialize, `Bearer ${token}`, { origin: new URL(server.url).origin })
  assert.equal(init.status, 200)
  const initialized = await init.json()
  assert.equal(initialized.result.protocolVersion, '2025-11-25')
  const sessionId = init.headers.get('mcp-session-id')
  assert.match(sessionId, /^[0-9a-f-]{36}$/)
  const headers = { 'mcp-session-id': sessionId }
  const note = await post(server.url, initializedNote, authorization, headers)
  assert.equal(note.status, 202)
  const badVersion = await post(server.url, listRequest, authorization, { ...headers, 'mcp-protocol-version': 'invalid' })
  assert.equal(badVersion.status, 400)
  const otherVersion = await post(server.url, listRequest, authorization, { ...headers, 'mcp-protocol-version': '2026-07-28' })
  assert.equal(otherVersion.status, 400)
  const list = await post(server.url, listRequest, authorization, { ...headers, 'mcp-protocol-version': '2025-11-25' })
  const tools = await list.json()
  assert.ok(tools.result.tools.every(tool => tool.annotations.readOnlyHint))
  const write = await post(server.url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'use_figma', arguments: { fileKey: 'a'.repeat(32), description: 'Update selection', code: 'figma.currentPage.selection = []' } } }, authorization, headers)
  assert.deepEqual((await write.json()).error, { code: -32602, message: 'Unknown tool name' })
  const call = await post(server.url, selectionRequest, authorization, headers)
  const selected = await call.json()
  assert.equal(selected.result.isError, false)
  assert.match(selected.result.content[0].text, /node-1/)
  const get = await fetch(server.url, { headers: { ...headers, authorization, accept: 'text/event-stream' } })
  assert.equal(get.status, 200)
  assert.match(get.headers.get('content-type'), /^text\/event-stream/)
  await get.body?.cancel()
})

test('two HTTP clients can initialize concurrently and use the same request IDs independently', async t => {
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, port: 0 })
  t.after(() => server.close())
  const [first, second] = await Promise.all([openClient(server.url), openClient(server.url)])
  assert.notEqual(first['mcp-session-id'], second['mcp-session-id'])
  for (const headers of [first, second]) {
    const result = await (await post(server.url, listRequest, authorization, headers)).json()
    assert.ok(result.result.tools.some(tool => tool.name === 'get_selection'))
  }
  assert.equal((await post(server.url, selectionRequest, authorization)).status, 400)
  assert.equal((await post(server.url, initialize, authorization, first)).status, 400)
  const end = await fetch(server.url, { method: 'DELETE', headers: { authorization, ...first } })
  assert.equal(end.status, 204)
  assert.equal((await post(server.url, selectionRequest, authorization, first)).status, 404)
  const alive = await (await post(server.url, selectionRequest, authorization, second)).json()
  assert.match(alive.result.content[0].text, /node-1/)
})

function readWithin(reader, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SSE read timed out')), ms)
    reader.read().then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}

test('HTTP GET opens one text/event-stream per session, and DELETE ends it', async t => {
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, port: 0 })
  t.after(() => server.close())
  const headers = await openClient(server.url)
  const missing = await fetch(server.url, { headers: { authorization, accept: 'text/event-stream' } })
  assert.equal(missing.status, 400)
  const notAcceptable = await fetch(server.url, { headers: { ...headers, authorization, accept: 'application/json' } })
  assert.equal(notAcceptable.status, 406)
  const stream = await fetch(server.url, { headers: { ...headers, authorization, accept: 'text/event-stream' } })
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/)
  const reader = stream.body.getReader()
  const opened = await readWithin(reader, 4000)
  assert.match(Buffer.from(opened.value).toString('utf8'), /^: stream open/)
  const duplicate = await fetch(server.url, { headers: { ...headers, authorization, accept: 'text/event-stream' } })
  assert.equal(duplicate.status, 409)
  // POST request/response traffic continues while the event stream is open.
  const list = await post(server.url, listRequest, authorization, headers)
  assert.equal(list.status, 200)
  assert.equal((await list.json()).result.tools.length > 0, true)
  const end = await fetch(server.url, { method: 'DELETE', headers: { authorization, ...headers } })
  assert.equal(end.status, 204)
  const closed = await readWithin(reader, 4000)
  assert.equal(closed.done, true)
})

test('HTTP validates a tool session assertion against the current client before forwarding', async t => {
  const backend = facade()
  const execute = backend.execute
  const forwarded = []
  backend.execute = (request, context) => { forwarded.push(request); return execute(request, context) }
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(() => server.close())
  const [first, second] = await Promise.all([openClient(server.url), openClient(server.url)])
  const request = { ...selectionRequest, params: { ...selectionRequest.params, arguments: { sessionId: first['mcp-session-id'] } } }
  const denied = (await (await post(server.url, request, authorization, second)).json()).result
  assert.equal(denied.isError, true)
  assert.equal(denied.structuredContent.error.code, 'invalid_local_session')
  assert.deepEqual(forwarded, [])
  const allowed = (await (await post(server.url, request, authorization, first)).json()).result
  assert.equal(allowed.isError, false)
  assert.deepEqual(forwarded.map(request => request.method), ['selection.get', 'node.get'])
  assert.ok(forwarded.every(request => !Object.hasOwn(request.params, 'sessionId')))
})

test('a pending HTTP tool can be cancelled and grant revocation retires every client', async t => {
  const grant = new AbortController()
  let started, aborted
  const toolStarted = new Promise(resolve => { started = resolve })
  const toolAborted = new Promise(resolve => { aborted = resolve })
  const backend = {
    terminalSignal: grant.signal,
    listTools: () => facade().listTools(),
    callTool: (_name, _args, { signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => {
        aborted()
        resolve({ content: [] })
      }, { once: true })
      started()
    }),
  }
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(() => server.close())
  const [first, second] = await Promise.all([openClient(server.url), openClient(server.url)])
  const active = post(server.url, selectionRequest, authorization, first)
  await toolStarted
  const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: selectionRequest.id } }
  assert.equal((await post(server.url, cancel, authorization, first)).status, 202)
  await toolAborted
  assert.equal((await active).status, 202)
  grant.abort()
  for (const headers of [first, second]) {
    assert.equal((await post(server.url, listRequest, authorization, headers)).status, 404)
  }
  assert.equal((await post(server.url, initialize, authorization)).status, 404)
})

test('HTTP body and session limits allow recovery without replacing another client', async t => {
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, port: 0 })
  t.after(() => server.close())
  const oversize = await post(server.url, { ...initialize, extra: 'x'.repeat(1024 * 1024) }, authorization)
  assert.equal(oversize.status, 413)
  assert.equal((await oversize.json()).error.code, -32000)
  const clients = await Promise.all(Array.from({ length: 8 }, () => openClient(server.url)))
  const extra = await post(server.url, initialize, authorization)
  assert.equal(extra.status, 429)
  assert.equal((await fetch(server.url, { method: 'DELETE', headers: { authorization, ...clients[1] } })).status, 204)
  const replacement = await openClient(server.url)
  assert.ok(clients.every(headers => headers['mcp-session-id'] !== replacement['mcp-session-id']))
  assert.equal((await post(server.url, listRequest, authorization, clients[0])).status, 200)
})

test('HTTP download_assets URLs require the same bearer and are not anonymous', async t => {
  const nodeIds = Array.from({ length: 20 }, (_, i) => `1:${i + 1}`)
  const backend = new FigmaFacade({
    methods: ['document.get', 'page.list', 'node.find', 'node.get', 'vector.export', 'raster.sourceAssets'].map(name => ({ name })),
    scope: 'read',
    execute: async request => ({
      ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2,
      result: request.method === 'vector.export'
        ? { content: `<svg xmlns="http://www.w3.org/2000/svg"><title>${request.params.nodeIds[0]}</title></svg>` }
        : request.method === 'page.list' ? { pages: [{ id: '0:1', name: 'Page' }] }
        : request.method === 'node.find' ? { nodes: nodeIds.map(id => ({ id })), nextCursor: null }
        : request.method === 'node.get' ? { node: { id: request.params.id } }
        : request.method === 'raster.sourceAssets' ? { rawImagesTruncated: false, assets: [] }
        : {},
    }),
  })
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(() => server.close())
  const exporter = await openClient(server.url)
  const response = await post(server.url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
    name: 'download_assets', arguments: { fileKey: fileKeyForDocument('doc'), nodeId: nodeIds.join(','), defaultFormat: 'svg' },
  } }, authorization, exporter)
  const result = (await response.json()).result
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(result.structuredContent.result.temporaryUrls, true)
  assert.deepEqual(result.structuredContent.result.exports.map(asset => asset.nodeId), nodeIds)
  assert.equal(result.content.some(item => item.type === 'resource_link'), false)
  assert.equal(JSON.stringify(result).includes(token), false)
  const first = result.structuredContent.result.exports[0]
  assert.equal((await fetch(first.url)).status, 401)
  assert.equal((await fetch(first.url, { headers: { authorization: 'Bearer not-the-token' } })).status, 401)
  const body = await fetch(first.url, { headers: { authorization } })
  assert.equal(body.status, 200)
  assert.equal(body.headers.get('content-type'), 'image/svg+xml')
  assert.match(await body.text(), /<title>1:1<\/title>/)
  assert.equal((await fetch(new URL('/assets/' + 'a'.repeat(43), server.url), { headers: { authorization } })).status, 404)
})

test('HTTP use_figma sends plugin code to the injected host bridge and keeps the typed boundary otherwise', async t => {
  const seen = []
  const bridge = {
    run: async input => {
      seen.push({ code: input.code, description: input.description, documentId: input.documentId, session: input.session, revision: input.revision })
      return { ok: true, method: 'use_figma', documentId: input.documentId, session: input.session, revision: input.revision, result: { bridged: true } }
    },
  }
  const execute = async request => ({ ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2, result: {} })
  const bridged = new FigmaFacade({ execute, methods: [{ name: 'document.get' }], scope: 'write', pluginBridge: bridge })
  const server = await startLoopbackFigmaMcp({ backend: bridged, token, port: 0 })
  t.after(() => server.close())
  const headers = await openClient(server.url)
  const call = await post(server.url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
    name: 'use_figma', arguments: { fileKey: fileKeyForDocument('doc'), description: 'Plugin edit', code: 'figma.currentPage.selection.length' },
  } }, authorization, headers)
  const result = (await call.json()).result
  assert.equal(result.isError, false)
  assert.equal(result.structuredContent.result.bridged, true)
  assert.deepEqual(seen, [{ code: 'figma.currentPage.selection.length', description: 'Plugin edit', documentId: 'doc', session: 1, revision: 2 }])

  const bare = new FigmaFacade({ execute, methods: [{ name: 'document.get' }, { name: 'batch.apply' }], scope: 'write', pluginBridge: null })
  const blockedServer = await startLoopbackFigmaMcp({ backend: bare, token, port: 0 })
  t.after(() => blockedServer.close())
  const blockedHeaders = await openClient(blockedServer.url)
  const blocked = await post(blockedServer.url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
    name: 'use_figma', arguments: { fileKey: fileKeyForDocument('doc'), description: 'Plugin edit', code: 'PLUGIN_SENTINEL' },
  } }, authorization, blockedHeaders)
  const blockedResult = (await blocked.json()).result
  assert.equal(blockedResult.isError, true)
  assert.equal(blockedResult.structuredContent.error.code, 'plugin_host_unavailable')
  assert.equal(JSON.stringify(blockedResult).includes('PLUGIN_SENTINEL'), false)
})

test('IPv6 loopback publishes its own reachable URL', async t => {
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, host: '::1', port: 0 })
  t.after(() => server.close())
  assert.match(server.url, /^http:\/\/\[::1\]:\d+\/mcp$/)
  // A one-off direct connection keeps the loopback request independent of Node's ambient proxy.
  const status = await new Promise((resolve, reject) => {
    http.get(server.url, { agent: false }, response => {
      response.once('error', reject)
      response.once('end', () => resolve(response.statusCode))
      response.resume()
    }).once('error', reject)
  })
  assert.equal(status, 401)
})

test('PDF export URLs return the PDF bytes only with the bearer', async t => {
  const pdf = id => Buffer.from(`%PDF-1.4\n% ${id}\n%%EOF\n`).toString('base64')
  const known = ['1:1', '1:2']
  const backend = new FigmaFacade({
    methods: ['document.get', 'page.list', 'node.find', 'node.get', 'preview.capture', 'raster.sourceAssets'].map(name => ({ name })),
    scope: 'read',
    execute: async request => ({
      ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2,
      result: request.method === 'preview.capture' && request.params.format === 'pdf'
        ? { format: 'futureox.design-preview.v1', mimeType: 'application/pdf', dataUrl: `data:application/pdf;base64,${pdf(request.params.nodeIds[0])}` }
        : request.method === 'page.list' ? { pages: [{ id: '0:1', name: 'Page' }] }
        : request.method === 'node.find' ? { nodes: known.map(id => ({ id })), nextCursor: null }
        : request.method === 'node.get' ? { node: { id: request.params.id } }
        : request.method === 'raster.sourceAssets' ? { assets: [], rawImagesTruncated: false }
        : {},
    }),
  })
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(() => server.close())
  const headers = await openClient(server.url)
  let requestId = 2
  for (const nodeIds of [['1:1'], ['1:1', '1:2']]) {
    const capture = { jsonrpc: '2.0', id: requestId++, method: 'tools/call', params: {
      name: 'download_assets', arguments: { fileKey: fileKeyForDocument('doc'), nodeId: nodeIds.join(','), defaultFormat: 'pdf' },
    } }
    const response = await post(server.url, capture, authorization, headers)
    const body = await response.json()
    if (!body.result) throw new Error(`${response.status} ${JSON.stringify(body)}`)
    const result = body.result
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.equal(result.content.some(item => item.type === 'image'), false)
    assert.equal(result.structuredContent.result.exports.length, nodeIds.length)
    for (const [i, item] of result.structuredContent.result.exports.entries()) {
      const saved = await fetch(item.url, { headers: { authorization } })
      assert.equal(saved.status, 200)
      assert.equal(saved.headers.get('content-type'), 'application/pdf')
      assert.equal(Buffer.from(await saved.arrayBuffer()).toString('base64'), pdf(nodeIds[i]))
    }
  }
})

test('get_screenshot URL is the PNG and the default crop includes overlapping content', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const seen = []
  const backend = new FigmaFacade({
    methods: ['document.get', 'page.list', 'node.find', 'preview.capture'].map(name => ({ name })),
    scope: 'read',
    execute: async request => {
      if (request.method === 'preview.capture') seen.push(request.params)
      return {
        ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2,
        result: request.method === 'preview.capture'
          ? {
            format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 8, height: 4,
            naturalWidth: 40, naturalHeight: 20, contentsOnly: request.params.contentsOnly === true,
            dataUrl: `data:image/png;base64,${png.toString('base64')}`,
          }
          : request.method === 'page.list' ? { pages: [{ id: '0:1', name: 'Page' }] }
          : request.method === 'node.find' ? { nodes: [{ id: '1:2', kind: 'rectangle' }], nextCursor: null }
          : {},
      }
    },
  })
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(() => server.close())
  const headers = await openClient(server.url)
  const response = await post(server.url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
    name: 'get_screenshot', arguments: { fileKey: fileKeyForDocument('doc'), nodeId: '1:2' },
  } }, authorization, headers)
  const body = await response.json()
  const result = body.result
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(seen[0], { format: 'png', maxDimension: 1024, contentsOnly: false, nodeIds: ['1:2'] })
  assert.match(result.content[0].text, /^http:\/\/127\.0\.0\.1:\d+\/assets\//)
  assert.match(result.content[0].text, /curl -fsSL/)
  assert.equal(result.content.some(item => item.type === 'image'), false)
  assert.equal(JSON.stringify(result).includes(token), false)
  const meta = result.structuredContent.result
  assert.equal(meta.width, 8)
  assert.equal(meta.height, 4)
  assert.equal(meta.original_width, 40)
  assert.equal(meta.original_height, 20)
  assert.equal(meta.contentsOnly, false)
  assert.equal(meta.pixelSource, 'product-cpu-export')
  assert.equal((await fetch(meta.url)).status, 401)
  const saved = await fetch(meta.url, { headers: { authorization } })
  assert.equal(saved.status, 200)
  assert.equal(saved.headers.get('content-type'), 'image/png')
  assert.equal(Buffer.compare(Buffer.from(await saved.arrayBuffer()), png), 0)
  const viaMcpPrefix = await fetch(meta.url.replace('/assets/', '/mcp/assets/'), { headers: { authorization } })
  assert.equal(viaMcpPrefix.status, 200)
})

test('Figma desktop local mode supports unauthenticated loopback, Origin defense, SSE-only POST, and port 3845 fallback', async t => {
  assert.equal(DEFAULT_FIGMA_MCP_PORT, 3845)
  await assert.rejects(() => startLoopbackFigmaMcp({ backend: facade(), host: '0.0.0.0' }), /loopback/)
  await assert.rejects(() => startLoopbackFigmaMcp({ backend: facade(), allowUnauthenticatedLoopback: false }), /token/)
  await assert.rejects(() => startLoopbackFigmaMcp({ backend: facade(), token: 'short' }), /token/)

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const makeShotBackend = () => new FigmaFacade({
    methods: ['document.get', 'page.list', 'node.find', 'preview.capture'].map(name => ({ name })),
    scope: 'read',
    execute: async request => ({
      ok: true, method: request.method, documentId: 'doc', session: 1, revision: 2,
      result: request.method === 'preview.capture'
        ? { format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 1, height: 1, naturalWidth: 10, naturalHeight: 10, dataUrl: `data:image/png;base64,${png.toString('base64')}` }
        : request.method === 'page.list' ? { pages: [{ id: '0:1', name: 'Page' }] }
        : request.method === 'node.find' ? { nodes: [{ id: '1:2', kind: 'rectangle' }], nextCursor: null }
        : {},
    }),
  })

  const first = await startLoopbackFigmaMcp({ backend: makeShotBackend() })
  t.after(() => first.close())
  assert.equal(first.requiresBearer, false)

  // A second concurrent listener without an explicit port must fall back cleanly instead of throwing EADDRINUSE.
  const second = await startLoopbackFigmaMcp({ backend: facade(), token, allowUnauthenticatedLoopback: true })
  t.after(() => second.close())
  assert.notEqual(first.port, second.port)
  await assert.rejects(() => startLoopbackFigmaMcp({ backend: facade(), port: first.port, allowPortFallback: false }), /EADDRINUSE/)

  // Cross-origin browser CSRF is still blocked even without a bearer token.
  const badOrigin = await post(first.url, initialize, undefined, { origin: 'https://attacker.invalid' })
  assert.equal(badOrigin.status, 403)

  // SSE-only Accept on POST /mcp returns text/event-stream with Mcp-Session-Id.
  const sseInit = await fetch(first.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(initialize),
  })
  assert.equal(sseInit.status, 200)
  assert.match(sseInit.headers.get('content-type'), /^text\/event-stream/)
  const sessionA = sseInit.headers.get('mcp-session-id')
  assert.ok(sessionA)
  const ssePayload = await sseInit.text()
  assert.match(ssePayload, /^event: message\ndata: /)
  assert.equal((await post(first.url, initializedNote, undefined, { 'mcp-session-id': sessionA })).status, 202)

  // Unauthenticated asset download and curl without Bearer header.
  const shotCall = await post(first.url, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'get_screenshot', arguments: { fileKey: fileKeyForDocument('doc'), nodeId: '1:2' } },
  }, undefined, { 'mcp-session-id': sessionA })
  const shotResult = (await shotCall.json()).result
  assert.equal(shotResult.isError, false)
  assert.equal(shotResult.structuredContent.result.curl.includes('Authorization'), false)
  const anonAsset = await fetch(shotResult.structuredContent.result.url)
  assert.equal(anonAsset.status, 200)

  // When token is configured alongside allowUnauthenticatedLoopback, omitted auth passes while wrong Bearer still returns 401 + WWW-Authenticate.
  const wrongAuth = await post(second.url, initialize, 'Bearer wrong-token')
  assert.equal(wrongAuth.status, 401)
  assert.equal(wrongAuth.headers.get('www-authenticate'), 'Bearer')
  const noAuth = await post(second.url, initialize)
  assert.equal(noAuth.status, 200)
})

test('HTTP initialize emits canonical Mcp-Session-Id header and grant revocation clears both MCP resources and /assets downloads', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const grant = new AbortController()
  const backend = new FigmaFacade({
    terminalSignal: grant.signal,
    methods: ['document.get', 'page.list', 'node.find', 'preview.capture'].map(name => ({ name })),
    scope: 'read',
    execute: async request => ({
      ok: true,
      method: request.method,
      documentId: 'doc',
      session: 1,
      revision: 2,
      result: request.method === 'preview.capture'
        ? { format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 1, height: 1, naturalWidth: 10, naturalHeight: 10, dataUrl: `data:image/png;base64,${png.toString('base64')}` }
        : request.method === 'page.list' ? { pages: [{ id: '0:1', name: 'Page' }] }
        : request.method === 'node.find' ? { nodes: [{ id: '1:2', kind: 'rectangle' }], nextCursor: null }
        : {},
    }),
  })
  const server = await startLoopbackFigmaMcp({ backend, token, host: '127.0.0.1', port: 0 })
  t.after(() => server.close())

  // Verify exact raw wire header casing 'Mcp-Session-Id' on initialize.
  const rawInit = await new Promise((resolve, reject) => {
    const target = new URL(server.url)
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: 'POST',
      headers: {
        authorization,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode,
        rawHeaders: res.rawHeaders,
        sessionId: res.headers['mcp-session-id'],
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }))
    })
    req.on('error', reject)
    req.end(JSON.stringify(initialize))
  })
  assert.equal(rawInit.status, 200)
  assert.ok(rawInit.rawHeaders.includes('Mcp-Session-Id'))
  const sessionA = { 'mcp-session-id': rawInit.sessionId, 'mcp-protocol-version': rawInit.body.result.protocolVersion }
  assert.equal((await post(server.url, initializedNote, authorization, sessionA)).status, 202)
  const sessionB = await openClient(server.url)

  const shotRes = await post(server.url, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'get_screenshot', arguments: { fileKey: fileKeyForDocument('doc'), nodeId: '1:2', enableBase64Response: true } },
  }, authorization, sessionA)
  const shotResult = (await shotRes.json()).result
  assert.equal(shotResult.isError, false)
  const resourceUri = shotResult.content.find(item => item.type === 'resource_link')?.uri
  assert.match(resourceUri, /^futureox-design:\/\/artifacts\//)
  const assetUrl = shotResult.structuredContent.result.url
  assert.match(assetUrl, /^http:\/\/127\.0\.0\.1:\d+\/assets\//)

  // Session A can read its captured MCP resource; Session B cannot read Session A's artifact URI.
  const readOwn = await (await post(server.url, { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: resourceUri } }, authorization, sessionA)).json()
  assert.equal(Buffer.from(readOwn.result.contents[0].blob, 'base64').equals(png), true)
  const readForeign = await (await post(server.url, { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: resourceUri } }, authorization, sessionB)).json()
  assert.ok(readForeign.error)

  // Authorized /assets/<id> download succeeds before revocation.
  assert.equal((await fetch(assetUrl, { headers: { authorization } })).status, 200)

  // Also verify standalone startTemporaryAssetServer (used by figma-cli.mjs) revokes on terminalSignal.
  const standaloneStore = new TemporaryAssetStore()
  const standaloneServer = await startTemporaryAssetServer({ token, store: standaloneStore, terminalSignal: grant.signal })
  t.after(() => standaloneServer.close())
  const standaloneAsset = standaloneStore.publish({ bytes: png, mimeType: 'image/png', filename: 'shot.png' })
  const standaloneUrl = `${standaloneServer.url}/assets/${standaloneAsset.id}`
  assert.equal((await fetch(standaloneUrl, { headers: { authorization } })).status, 200)

  // Revoke desktop grant: all HTTP sessions, MCP resources, and both /assets/<id> endpoints immediately reject.
  grant.abort()
  assert.equal((await post(server.url, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: resourceUri } }, authorization, sessionA)).status, 404)
  const revokedHttpAsset = await fetch(assetUrl, { headers: { authorization } })
  assert.equal(revokedHttpAsset.status, 404)
  assert.equal((await revokedHttpAsset.json()).error?.code, -32000)
  const revokedStandaloneAsset = await fetch(standaloneUrl, { headers: { authorization } })
  assert.equal(revokedStandaloneAsset.status, 404)
  assert.equal((await revokedStandaloneAsset.json()).error?.code, -32000)
})

test('HTTP upload_assets succeeds at the advertised 512 KiB single-asset limit and isolates Code Connect per HTTP session (#2634)', async t => {
  let revision = 2
  const backend = new FigmaFacade({
    methods: ['document.get', 'page.list', 'node.find', 'node.get', 'batch.apply', 'node.create'].map(name => ({ name })),
    scope: 'write',
    execute: async request => {
      if (request.method === 'batch.apply') {
        revision += 1
        return {
          ok: true, method: request.method, documentId: 'doc', session: 1, revision,
          result: { operations: request.params.operations.map(() => ({ method: 'node.create', result: { id: 'uploaded-1' } })) },
        }
      }
      return {
        ok: true, method: request.method, documentId: 'doc', session: 1, revision,
        result: request.method === 'page.list' ? { pages: [{ id: '0:1', name: 'Page' }] }
          : request.method === 'node.find' ? { nodes: [{ id: '1:2', name: 'Btn', component: { variants: {}, properties: {} } }], nextCursor: null }
          : request.method === 'node.get' ? { node: { id: request.params.id, name: 'Btn', component: { variants: {}, properties: {} } } }
          : {},
      }
    },
  })
  const server = await startLoopbackFigmaMcp({ backend, token, host: '127.0.0.1', port: 0 })
  t.after(() => server.close())
  const [sessionA, sessionB] = await Promise.all([openClient(server.url), openClient(server.url)])

  // A valid 512 KiB PNG with a private ancillary chunk must not trigger HTTP 413.
  const image = encodeRgbaPng(64, 64, Buffer.alloc(64 * 64 * 4))
  const padding = pngChunk('paDd', Buffer.alloc(512 * 1024 - image.length - 12))
  const png512k = Buffer.concat([image.subarray(0, 33), padding, image.subarray(33)])
  assert.equal(png512k.length, 512 * 1024)
  const uploadRes = await post(server.url, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: {
      name: 'upload_assets',
      arguments: {
        fileKey: fileKeyForDocument('doc'),
        nodeId: '1:2',
        assets: [{ name: 'hero-512k', mimeType: 'image/png', dataUrl: `data:image/png;base64,${png512k.toString('base64')}` }],
      },
    },
  }, authorization, sessionA)
  assert.equal(uploadRes.status, 200)
  const uploadBody = (await uploadRes.json()).result
  assert.equal(uploadBody.isError, false, JSON.stringify(uploadBody))
  assert.equal(uploadBody.structuredContent.result.imported, 1)

  // Session A adds a Code Connect mapping using get_metadata nodeId '1:2'; Session B must NOT see it, and DELETE clears Session A's store
  const addCc = (await (await post(server.url, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: {
      name: 'add_code_connect_map',
      arguments: { fileKey: fileKeyForDocument('doc'), nodeId: '1:2', source: 'src/Btn.tsx', componentName: 'Btn', label: 'React' },
    },
  }, authorization, sessionA)).json()).result
  assert.equal(addCc.isError, false)
  const readA = (await (await post(server.url, {
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'get_code_connect_map', arguments: { nodeId: '1:2' } },
  }, authorization, sessionA)).json()).result
  assert.equal(readA.isError, false)
  const readB = (await (await post(server.url, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'get_code_connect_map', arguments: { nodeId: '1:2' } },
  }, authorization, sessionB)).json()).result
  assert.equal(readB.isError, true)
  assert.equal(readB.structuredContent.error.code, 'unsupported_remote_capability')

  assert.equal((await fetch(server.url, { method: 'DELETE', headers: { authorization, ...sessionA } })).status, 204)
  assert.equal(backend.codeConnectStores.size, 0)
})

test('loopback HTTP and asset servers reject forged Host headers to block DNS rebinding (#2760)', async t => {
  for (const allowed of ['127.0.0.1', '127.0.0.1:3845', 'localhost', 'LOCALHOST:3845', '[::1]', '[::1]:3845']) {
    assert.equal(loopbackHostAllowed(allowed), true, allowed)
  }
  for (const blocked of ['', null, undefined, 'evil.attacker.test', 'evil.attacker.test:3845', '127.0.0.1.evil.test', 'localhost.evil.test:3845', '127.0.0.1:0', '127.0.0.1:70000', '::1']) {
    assert.equal(loopbackHostAllowed(blocked), false, String(blocked))
  }

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, host: '127.0.0.1', port: 0 })
  t.after(() => server.close())

  const rawRequest = (urlStr, { method = 'POST', hostHeader, headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const target = new URL(urlStr)
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method,
      headers: { ...headers, ...(hostHeader !== undefined ? { host: hostHeader } : {}) },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })

  // DNS rebinding Host on /mcp MUST be rejected with 403 even with valid Bearer token
  const forgedMcp = await rawRequest(server.url, {
    method: 'POST',
    hostHeader: 'evil.attacker.test',
    headers: { authorization, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(initialize),
  })
  assert.equal(forgedMcp.status, 403)
  assert.match(forgedMcp.body, /Host header is not allowed/)

  // Legitimate localhost:<port> Host header succeeds
  const localhostMcp = await rawRequest(server.url, {
    method: 'POST',
    hostHeader: `localhost:${server.port}`,
    headers: { authorization, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(initialize),
  })
  assert.equal(localhostMcp.status, 200)

  // Standalone TemporaryAssetServer MUST ALSO reject forged Host headers with 403
  const store = new TemporaryAssetStore()
  const assetServer = await startTemporaryAssetServer({ token, store })
  t.after(() => assetServer.close())
  const published = store.publish({ bytes: png, mimeType: 'image/png', filename: 'a.png' })
  const assetUrl = `${assetServer.url}/assets/${published.id}`

  const forgedAsset = await rawRequest(assetUrl, {
    method: 'GET',
    hostHeader: 'evil.attacker.test',
    headers: { authorization },
  })
  assert.equal(forgedAsset.status, 403)

  const okAsset = await rawRequest(assetUrl, {
    method: 'GET',
    hostHeader: `localhost:${new URL(assetUrl).port}`,
    headers: { authorization },
  })
  assert.equal(okAsset.status, 200)
})

test('asset policy bounds and download commands reject invalid values before use', () => {
  for (const key of ['ttlMs', 'maxEntries', 'maxBytes']) {
    for (const value of [NaN, Infinity, -1, 0, 1.5, '10']) assert.throws(() => new TemporaryAssetStore({ [key]: value }), TypeError)
  }
  for (const path of ['$(invalid)', 'invalid&arg', 'x;y']) {
    assert.throws(() => curlForAsset('http://127.0.0.1:9090/assets/' + path), TypeError)
  }
})

test('published assets keep an immutable byte snapshot and cannot be sniffed', async t => {
  const store = new TemporaryAssetStore()
  const bytes = Buffer.from('<p>original</p>')
  const { id } = store.publish({ bytes, filename: 'asset.html', mimeType: 'text/html' })
  bytes.fill(0)
  const server = await startTemporaryAssetServer({ token, store })
  t.after(() => server.close())
  const response = await fetch(server.url + '/assets/' + id, { headers: { authorization: 'Bearer ' + token } })
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('content-disposition'), /^attachment;/)
  assert.equal(await response.text(), '<p>original</p>')
})

test('failed publication cannot evict unrelated assets from a protected batch', () => {
  const store = new TemporaryAssetStore({ maxEntries: 3, maxBytes: 8 })
  const put = (n, protectedIds) => store.publish({ bytes: Buffer.alloc(n, 1), mimeType: 'image/png', filename: 'a.png', protectedIds })
  const a = put(2), b = put(5)
  assert.throws(() => put(4, new Set([b.id])), { code: 'artifact_unavailable' })
  assert.equal(store.read(a.id).bytes.length, 2)
  assert.equal(store.read(b.id).bytes.length, 5)
  assert.equal(store.bytes, 7)
})

test('HTTP rejects non-JSON posts and disabled SSE ranges, with explicit port zero kept distinct from empty defaults', async t => {
  const server = await startLoopbackFigmaMcp({ backend: facade(), token, port: 0 })
  t.after(() => server.close())
  const badType = await post(server.url, initialize, authorization, { 'content-type': 'text/plain' })
  assert.equal(badType.status, 415)
  const headers = await openClient(server.url)
  const denied = await fetch(server.url, { headers: { ...headers, authorization, accept: 'text/event-stream;q=0, */*;q=1' } })
  await denied.body?.cancel()
  assert.equal(denied.status, 406)
  const ok = await post(server.url, listRequest, authorization, { ...headers, 'content-type': 'application/json; charset=utf-8' })
  assert.equal(ok.status, 200)
  const { extractHttpFlags } = await import('../src/figma-http.mjs')
  assert.equal(extractHttpFlags([], { FUTUREOX_FIGMA_MCP_PORT: ' ' }).port, undefined)
  assert.equal(extractHttpFlags([], { FUTUREOX_FIGMA_MCP_PORT: '0' }).port, 0)
  assert.equal(extractHttpFlags(['--port=3845'], {}).port, 3845)
})
