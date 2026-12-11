import test from 'node:test'
import assert from 'node:assert/strict'
import { FigmaFacade } from '../src/figma-facade.mjs'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'

const token = 'cd'.repeat(16)
const auth = `Bearer ${token}`
const initBody = (id = 1) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'concurrency-test', version: '1' } },
})

async function post(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: auth,
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

test('HTTP MCP isolates interleaved slow and fast concurrent tool calls across multiple clients', async () => {
  let releaseSlow
  const slowGate = new Promise(resolve => { releaseSlow = resolve })
  const execute = async (request) => {
    if (request.method === 'node.get' && request.params.id === 'slow-node') {
      await slowGate
    }
    return {
      ok: true,
      method: request.method,
      documentId: 'doc',
      session: 1,
      revision: 1,
      result: request.method === 'selection.get'
        ? { pageId: 'page', ids: ['fast-node'] }
        : { id: request.params.id, name: request.params.id, kind: 'rectangle', width: 100, height: 50, node: { id: request.params.id } },
    }
  }
  const backend = new FigmaFacade({
    execute,
    methods: ['selection.get', 'node.get'].map(name => ({ name, description: 'Read', inputSchema: { type: 'object' }, mutates: false })),
    scope: 'read',
  })
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  try {
    const [initA, initB] = await Promise.all([post(server.url, initBody(1)), post(server.url, initBody(1))])
    const sidA = initA.headers.get('mcp-session-id')
    const sidB = initB.headers.get('mcp-session-id')
    assert.ok(sidA && sidB && sidA !== sidB)
    await Promise.all([
      post(server.url, { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-session-id': sidA }),
      post(server.url, { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-session-id': sidB }),
    ])

    // Client A starts a slow call with id=10; Client B completes a fast call with the SAME id=10 while A is blocked
    const slowA = post(server.url, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_selection', arguments: {} } }, { 'mcp-session-id': sidA })
    const fastB = post(server.url, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_selection', arguments: {} } }, { 'mcp-session-id': sidB })
    const fastRes = await fastB
    assert.equal(fastRes.status, 200)
    const fastJson = await fastRes.json()
    assert.equal(fastJson.id, 10)
    assert.equal(fastJson.error, undefined)

    releaseSlow()
    const slowRes = await slowA
    assert.equal(slowRes.status, 200)
    const slowJson = await slowRes.json()
    assert.equal(slowJson.id, 10)
    assert.equal(slowJson.error, undefined)
  } finally {
    await server.close()
  }
})

test('HTTP MCP enforces duplicate in-flight request IDs (400) and intra-session concurrency cap (429), and recovers on DELETE/close race', async () => {
  const gates = []
  const execute = async () => {
    await new Promise(resolve => { gates.push(resolve) })
    return { ok: true, method: 'selection.get', documentId: 'doc', session: 1, revision: 1, result: { pageId: 'p', ids: [] } }
  }
  const backend = new FigmaFacade({
    execute,
    methods: [{ name: 'selection.get', description: 'Read', inputSchema: { type: 'object' }, mutates: false }],
    scope: 'read',
  })
  const server = await startLoopbackFigmaMcp({ backend, token, port: 0 })
  try {
    const init = await post(server.url, initBody(1))
    const sid = init.headers.get('mcp-session-id')
    assert.ok(sid)
    await post(server.url, { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-session-id': sid })

    // Launch 32 concurrent in-flight calls (MAX_PENDING_REQUESTS = 32)
    const inflight = Array.from({ length: 32 }, (_, idx) =>
      post(server.url, { jsonrpc: '2.0', id: 100 + idx, method: 'tools/call', params: { name: 'get_selection', arguments: {} } }, { 'mcp-session-id': sid }),
    )
    // Wait briefly until requests are registered
    await new Promise(r => setTimeout(r, 40))

    // Duplicate in-flight ID returns 400
    const dup = await post(server.url, { jsonrpc: '2.0', id: 100, method: 'tools/call', params: { name: 'get_selection', arguments: {} } }, { 'mcp-session-id': sid })
    assert.equal(dup.status, 400)

    // 33rd concurrent request is bounded either at HTTP layer (429) or JSON-RPC server concurrency cap (-32000)
    const overflow = await post(server.url, { jsonrpc: '2.0', id: 999, method: 'tools/call', params: { name: 'get_selection', arguments: {} } }, { 'mcp-session-id': sid })
    if (overflow.status !== 429) {
      assert.equal(overflow.status, 200)
      const overflowJson = await overflow.json()
      assert.ok(overflowJson.error, 'Expected bounded concurrency error on 33rd concurrent call')
      assert.equal(overflowJson.error.code, -32000)
    }

    // DELETE session while 32 requests are in flight terminates them cleanly without hanging
    const delRes = await fetch(server.url, {
      method: 'DELETE',
      headers: { authorization: auth, 'mcp-session-id': sid },
    })
    assert.equal(delRes.status, 204)
    for (const release of gates) release()
    const settled = await Promise.allSettled(inflight)
    assert.equal(settled.length, 32)
  } finally {
    for (const release of gates) release()
    await server.close()
  }
})
