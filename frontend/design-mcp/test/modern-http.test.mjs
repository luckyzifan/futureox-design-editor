import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { modernKeys as K, MODERN_PROTOCOL_VERSION as V } from '../src/modern-protocol.mjs'

const token = 'ef'.repeat(16)
const authorization = `Bearer ${token}`
const descriptor = { name: 'design_export', description: 'Fixture operation', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
const meta = (overrides = {}) => ({
  [K.version]: V, [K.capabilities]: {}, [K.clientInfo]: { name: 'modern-http-test', version: '1' }, ...overrides,
})
const modernRequest = (id, method, params = {}, metadata = meta()) => ({
  jsonrpc: '2.0', id, method, params: { ...params, _meta: metadata },
})
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy-http-test', version: '1' },
} }
const modernNameField = method => ({ 'tools/call': 'name', 'resources/read': 'uri', 'prompts/get': 'name' })[method]

function fixture(signal) {
  const counts = { catalogCalls: 0, toolCalls: 0 }
  const backend = {
    ...(signal ? { terminalSignal: signal } : {}),
    listTools: async () => { counts.catalogCalls++; return [descriptor] },
    callTool: async () => {
      counts.toolCalls++
      return {
        ok: true, method: 'document.export', documentId: 'doc', session: 1, revision: 1,
        result: { format: 'futureox.design-document.v1', mimeType: 'application/json', content: '{"fixture":true}' },
      }
    },
  }
  return { backend, counts }
}

async function postModern(url, message, { headers = {}, auth = authorization, body } = {}) {
  const finalHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(auth ? { authorization: auth } : {}),
    'mcp-protocol-version': V,
    'mcp-method': message.method,
  }
  if (body === undefined) {
    const field = modernNameField(message.method)
    if (field && typeof message.params?.[field] === 'string') finalHeaders['mcp-name'] = message.params[field]
  }
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (value === undefined) delete finalHeaders[lower]
    else finalHeaders[lower] = value
  }
  return fetch(url, {
    method: 'POST',
    headers: finalHeaders,
    body: body ?? JSON.stringify(message),
  })
}

async function postLegacy(url, message, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization,
      ...headers,
    },
    body: JSON.stringify(message),
  })
}

async function openLegacy(url) {
  const response = await postLegacy(url, initialize)
  assert.equal(response.status, 200)
  const session = response.headers.get('mcp-session-id')
  assert.ok(session)
  await response.body?.cancel()
  const headers = { 'mcp-session-id': session, 'mcp-protocol-version': '2025-11-25' }
  assert.equal((await postLegacy(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, headers)).status, 202)
  return headers
}

function rawRequest(urlStr, { method = 'POST', hostHeader, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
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
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

test('modern HTTP server/discover needs no initialize or session and subsequent requests stay stateless', async t => {
  const f = fixture()
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(() => server.close())

  const discover = await postModern(server.url, modernRequest('discover-1', 'server/discover'))
  assert.equal(discover.status, 200)
  assert.equal(discover.headers.get('mcp-session-id'), null)
  assert.match(discover.headers.get('content-type'), /^application\/json/)
  const discoverBody = await discover.json()
  const result = discoverBody.result
  assert.deepEqual(result.supportedVersions, [V])
  assert.equal(result.resultType, 'complete')
  assert.equal(result.ttlMs, 0)
  assert.equal(result.cacheScope, 'private')
  assert.equal(result._meta[K.serverInfo].name, 'futureox-design')
  assert.deepEqual(result.capabilities, { tools: {}, resources: {}, prompts: {} })
  assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })

  const sseDiscover = await postModern(server.url, modernRequest('discover-sse', 'server/discover'), {
    headers: { accept: 'text/event-stream' },
  })
  assert.equal(sseDiscover.status, 200)
  assert.match(sseDiscover.headers.get('content-type'), /^text\/event-stream/)
  assert.match(await sseDiscover.text(), /^event: message\ndata: \{/)
  assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })

  const list = await postModern(server.url, modernRequest(2, 'tools/list'))
  assert.equal(list.status, 200)
  assert.equal(list.headers.get('mcp-session-id'), null)
  assert.deepEqual((await list.json()).result.tools.map(tool => tool.name), ['design_export'])
  assert.deepEqual(f.counts, { catalogCalls: 1, toolCalls: 0 })

  const call = await postModern(server.url, modernRequest(3, 'tools/call', { name: 'design_export', arguments: {} }))
  assert.equal(call.status, 200)
  assert.equal(call.headers.get('mcp-session-id'), null)
  const callBody = await call.json()
  const link = callBody.result.content.find(item => item.type === 'resource_link')
  assert.ok(link)
  assert.equal(callBody.result.resultType, 'complete')
  assert.deepEqual(f.counts, { catalogCalls: 2, toolCalls: 1 })

  const read = await postModern(server.url, modernRequest(4, 'resources/read', { uri: link.uri }))
  assert.equal(read.status, 200)
  assert.equal(read.headers.get('mcp-session-id'), null)
  assert.equal((await read.json()).result.contents[0].text, '{"fixture":true}')
  assert.deepEqual(f.counts, { catalogCalls: 2, toolCalls: 1 })

  const capabilities = await postModern(server.url, modernRequest(5, 'resources/read', { uri: 'futureox-design://automation/capabilities' }))
  assert.equal(capabilities.status, 200)
  assert.equal(JSON.parse((await capabilities.json()).result.contents[0].text).protocolVersion, V)
  assert.deepEqual(f.counts, { catalogCalls: 3, toolCalls: 1 })
})

test('modern HTTP validates required headers, envelope, version and method error shapes', async t => {
  const f = fixture()
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(() => server.close())
  const discover = modernRequest('discover', 'server/discover')

  for (const [label, message, headers] of [
    ['missing protocol version', discover, { 'mcp-protocol-version': undefined }],
    ['mismatched protocol version', discover, { 'mcp-protocol-version': '2025-11-25' }],
    ['missing method', discover, { 'mcp-method': undefined }],
    ['mismatched method', discover, { 'mcp-method': 'tools/list' }],
  ]) {
    const response = await postModern(server.url, message, { headers })
    assert.equal(response.status, 400, label)
    const body = await response.json()
    assert.equal(body.error.code, -32020, label)
    assert.match(body.error.message, /Header mismatch/, label)
  }

  const unsupportedMessage = modernRequest('unsupported', 'server/discover', {}, meta({ [K.version]: '2099-01-01' }))
  const unsupported = await postModern(server.url, unsupportedMessage, { headers: { 'mcp-protocol-version': '2099-01-01' } })
  assert.equal(unsupported.status, 400)
  const unsupportedBody = await unsupported.json()
  assert.equal(unsupportedBody.error.code, -32022)
  assert.deepEqual(unsupportedBody.error.data, { requested: '2099-01-01', supported: [V] })

  const malformed = modernRequest('malformed', 'server/discover', {}, { [K.version]: V })
  const malformedRes = await postModern(server.url, malformed)
  assert.equal(malformedRes.status, 400)
  assert.equal((await malformedRes.json()).error.code, -32602)

  const call = modernRequest('call', 'tools/call', { name: 'design_export', arguments: {} })
  for (const [label, headers] of [
    ['missing name', { 'mcp-name': undefined }],
    ['mismatched name', { 'mcp-name': 'other_tool' }],
    ['malformed base64 name', { 'mcp-name': '=?base64?%%%?=' }],
  ]) {
    const response = await postModern(server.url, call, { headers })
    assert.equal(response.status, 400, label)
    assert.equal((await response.json()).error.code, -32020, label)
  }
  assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })

  const encodedName = `=?base64?${Buffer.from('design_export').toString('base64')}?=`
  const encoded = await postModern(server.url, call, { headers: { 'mcp-name': encodedName } })
  assert.equal(encoded.status, 200)
  assert.equal(encoded.headers.get('mcp-session-id'), null)
  assert.deepEqual(f.counts, { catalogCalls: 1, toolCalls: 1 })

  const unknown = await postModern(server.url, modernRequest('unknown', 'unknown/method'))
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).error.code, -32601)

  const modernInitialize = await postModern(server.url, modernRequest('init', 'initialize', { protocolVersion: V, capabilities: {}, clientInfo: { name: 'x', version: '1' } }))
  assert.equal(modernInitialize.status, 404)
  assert.equal((await modernInitialize.json()).error.code, -32601)

  const notification = await postModern(server.url, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: meta(), requestId: 'x' } })
  assert.equal(notification.status, 202)
  assert.equal(notification.headers.get('mcp-session-id'), null)
  await notification.body?.cancel()
})

test('modern HTTP keeps bearer, Host and Origin checks with zero backend work on rejection', async t => {
  const f = fixture()
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(() => server.close())
  const discover = modernRequest('discover', 'server/discover')

  const missingAuth = await postModern(server.url, discover, { auth: null })
  assert.equal(missingAuth.status, 401)
  assert.equal(missingAuth.headers.get('www-authenticate'), 'Bearer')
  const wrongAuth = await postModern(server.url, discover, { auth: 'Bearer not-the-token' })
  assert.equal(wrongAuth.status, 401)
  const wrongCall = await postModern(server.url, modernRequest('call', 'tools/call', { name: 'design_export', arguments: {} }), { auth: 'Bearer not-the-token' })
  assert.equal(wrongCall.status, 401)
  assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })

  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization,
    'mcp-protocol-version': V,
    'mcp-method': 'server/discover',
  }
  const forgedHost = await rawRequest(server.url, { hostHeader: 'evil.attacker.test', headers, body: JSON.stringify(discover) })
  assert.equal(forgedHost.status, 403)
  assert.match(forgedHost.body, /Host header is not allowed/)

  const badOrigin = await postModern(server.url, discover, { headers: { origin: 'https://attacker.invalid' } })
  assert.equal(badOrigin.status, 403)
  assert.match(await badOrigin.text(), /Origin is not allowed/)

  const goodOrigin = await postModern(server.url, discover, { headers: { origin: new URL(server.url).origin } })
  assert.equal(goodOrigin.status, 200)
  assert.equal((await goodOrigin.json()).result.supportedVersions[0], V)
  assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })
})

test('modern HTTP resource handles stay inside one grant context and clear on revocation', async t => {
  const grant = new AbortController()
  const f = fixture(grant.signal)
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(() => server.close())

  const call = await postModern(server.url, modernRequest('call', 'tools/call', { name: 'design_export', arguments: {} }))
  const link = (await call.json()).result.content.find(item => item.type === 'resource_link')
  assert.ok(link)
  const ownRead = await postModern(server.url, modernRequest('read', 'resources/read', { uri: link.uri }))
  assert.equal(ownRead.status, 200)
  assert.equal((await ownRead.json()).result.contents[0].text, '{"fixture":true}')

  const legacy = await openLegacy(server.url)
  const legacyReadModern = await postLegacy(server.url, { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: link.uri } }, legacy)
  const legacyError = await legacyReadModern.json()
  assert.equal(legacyError.error.code, -32002)

  const legacyCall = await postLegacy(server.url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'design_export', arguments: {} } }, legacy)
  assert.equal(legacyCall.status, 200)
  const legacyLink = (await legacyCall.json()).result.content.find(item => item.type === 'resource_link')
  assert.ok(legacyLink)
  const modernReadLegacy = await postModern(server.url, modernRequest('read-legacy', 'resources/read', { uri: legacyLink.uri }))
  assert.equal(modernReadLegacy.status, 200)
  assert.equal((await modernReadLegacy.json()).error.code, -32602)

  const separateFixture = fixture()
  const separate = await startLoopbackFigmaMcp({ backend: separateFixture.backend, token, port: 0 })
  t.after(() => separate.close())
  const foreign = await postModern(separate.url, modernRequest('read', 'resources/read', { uri: link.uri }))
  assert.equal(foreign.status, 200)
  assert.equal((await foreign.json()).error.code, -32602)
  assert.deepEqual(separateFixture.counts, { catalogCalls: 0, toolCalls: 0 })

  grant.abort()
  const revokedModern = await postModern(server.url, modernRequest('after', 'resources/read', { uri: link.uri }))
  assert.equal(revokedModern.status, 404)
  assert.equal((await revokedModern.json()).error.code, -32000)
  const revokedLegacy = await postLegacy(server.url, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: link.uri } }, legacy)
  assert.equal(revokedLegacy.status, 404)
})

test('modern HTTP does not consume legacy session slots and preserves the eight-session limit', async t => {
  const f = fixture()
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(() => server.close())
  const sessions = await Promise.all(Array.from({ length: 8 }, () => openLegacy(server.url)))
  assert.equal(new Set(sessions.map(headers => headers['mcp-session-id'])).size, 8)
  const extra = await postLegacy(server.url, initialize)
  assert.equal(extra.status, 429)
  assert.equal((await extra.json()).error.code, -32000)

  const modern = await postModern(server.url, modernRequest('list', 'tools/list'))
  assert.equal(modern.status, 200)
  assert.equal(modern.headers.get('mcp-session-id'), null)
  assert.deepEqual(f.counts, { catalogCalls: 1, toolCalls: 0 })

  const stillFull = await postLegacy(server.url, initialize)
  assert.equal(stillFull.status, 429)
  const end = await fetch(server.url, { method: 'DELETE', headers: { authorization, ...sessions[0] } })
  assert.equal(end.status, 204)
  const replacement = await openLegacy(server.url)
  assert.ok(replacement['mcp-session-id'])
  const list = await postLegacy(server.url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sessions[1])
  assert.equal(list.status, 200)
  assert.ok((await list.json()).result.tools.every(tool => !('resultType' in tool)))
})

test('modern HTTP bounds concurrent stateless requests with 429 without creating sessions', async t => {
  const releases = []
  let pending = 0
  let started = 0
  const backend = {
    listTools: async () => {
      started++
      pending++
      await new Promise(resolve => { releases.push(resolve) })
      pending--
      return [descriptor]
    },
    callTool: async () => ({ ok: true }),
  }
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  t.after(async () => {
    for (const resolve of releases.splice(0)) resolve()
    await server.close()
  })
  const requests = Array.from({ length: 32 }, (_, index) => postModern(server.url, modernRequest(`r${index}`, 'tools/list')))
  const deadline = Date.now() + 4000
  while (started < 32 && Date.now() < deadline) await delay(5)
  assert.equal(started, 32)
  const overflow = await postModern(server.url, modernRequest('overflow', 'tools/list'))
  assert.equal(overflow.status, 429)
  assert.equal((await overflow.json()).error.code, -32000)
  for (const resolve of releases) resolve()
  const responses = await Promise.all(requests)
  assert.ok(responses.every(response => response.status === 200))
  assert.equal(pending, 0)
})

test('modern HTTP honors explicit zero quality and routes cancellation only to a matching live request', async t => {
  const signals = []
  const waits = []
  const f = fixture()
  f.backend.callTool = async (_name, _args, { signal }) => {
    signals.push(signal)
    await new Promise(resolve => {
      waits.push(resolve)
      signal.addEventListener('abort', resolve, { once: true })
    })
    return { ok: true, result: {} }
  }
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(async () => { for (const done of waits) done(); await server.close() })
  const discover = accept => postModern(server.url, modernRequest(1, 'server/discover'), { headers: { accept } })
  assert.equal((await discover('text/event-stream;q=0')).status, 406)
  assert.match((await discover('text/event-stream, application/json;q=0')).headers.get('content-type'), /^text\/event-stream/)
  assert.match((await discover('text/event-stream;q=0, application/json')).headers.get('content-type'), /^application\/json/)
  const client = name => meta({ [K.clientInfo]: { name, version: '1' } })
  const start = async name => {
    const count = signals.length
    const response = postModern(server.url, modernRequest('same', 'tools/call', { name: descriptor.name }, client(name)))
    const deadline = Date.now() + 2000
    while (signals.length <= count && Date.now() < deadline) await delay(2)
    assert.equal(signals.length, count + 1)
    return { response }
  }
  const first = await start('left')
  const second = await start('right')
  const cancel = name => postModern(server.url, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: client(name), requestId: 'same' } })
  assert.equal((await cancel('unknown')).status, 202)
  assert.equal(signals.some(s => s.aborted), false)
  assert.equal((await cancel('left')).status, 202)
  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)
  assert.equal((await first.response).status, 202)
  waits[1]()
  assert.equal((await second.response).status, 200)

  const sameA = await start('ambiguous')
  const sameB = await start('ambiguous')
  assert.equal((await cancel('ambiguous')).status, 409)
  assert.equal(signals[2].aborted || signals[3].aborted, false)
  waits[2]()
  waits[3]()
  assert.equal((await sameA.response).status, 200)
  assert.equal((await sameB.response).status, 200)
})
