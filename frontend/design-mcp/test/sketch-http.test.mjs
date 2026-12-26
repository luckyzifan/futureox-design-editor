import test from 'node:test'
import assert from 'node:assert/strict'
import { OperationBackend } from '../src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'
import { DEFAULT_SKETCH_MCP_PORT, startLoopbackSketchMcp } from '../src/sketch-http.mjs'

const token = 'cd'.repeat(16)
const authorization = `Bearer ${token}`
const doc = {
  id: 'doc-http', name: 'HTTP sketch', nodeCount: 3,
  pages: [{ id: 'page', name: 'Page', children: ['section', 'top'] }],
  nodes: {
    section: { id: 'section', name: 'HeroSection', kind: 'section', transform: [1, 0, 0, 1, 10, 20], width: 300, height: 200, children: ['inside'] },
    inside: { id: 'inside', name: 'FrameInsideSection', kind: 'frame', transform: [1, 0, 0, 1, 5, 6], width: 100, height: 80, children: [] },
    top: { id: 'top', name: 'TopFrame', kind: 'frame', transform: [1, 0, 0, 1, 400, 0], width: 100, height: 80, children: [] },
  },
}
const methods = [
  { name: 'document.get', description: 'Document', inputSchema: { type: 'object' }, mutates: false },
  { name: 'sketch.run', description: 'Sketch run', inputSchema: { type: 'object' }, mutates: true },
]

function sketchBackend(scope = 'write') {
  const operation = new OperationBackend({
    capabilities: { version: 1, methods: methods.filter(method => scope === 'write' || !method.mutates) },
    scope,
    target: { documentId: doc.id, session: 3 },
    execute: async request => {
      if (request.method === 'sketch.run') {
        return { ok: true, method: 'sketch.run', documentId: doc.id, session: 3, revision: 8,
          result: { closeMessage: 'ran', logs: ['ok'] } }
      }
      return { ok: true, method: request.method, documentId: doc.id, session: 3, revision: 7, result: doc }
    },
  })
  return new SketchCompatibilityBackend({ connect: async () => operation })
}

function post(url, body, authorizationValue, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(authorizationValue ? { authorization: authorizationValue } : {}), ...headers },
    body: JSON.stringify(body),
  })
}

const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'sketch-http-test', version: '1' },
} }
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' }
const list = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }

async function openClient(url) {
  const response = await post(url, initialize, authorization)
  assert.equal(response.status, 200)
  const sessionId = response.headers.get('mcp-session-id')
  assert.ok(sessionId)
  const headers = { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-11-25' }
  assert.equal((await post(url, initialized, authorization, headers)).status, 202)
  return headers
}

test('Sketch loopback HTTP defaults to 31126, enforces bearer and loopback origin, and lists the Sketch catalog', async t => {
  assert.equal(DEFAULT_SKETCH_MCP_PORT, 31126)
  const server = await startLoopbackSketchMcp({ backend: sketchBackend(), token, port: 0 })
  t.after(() => server.close())
  assert.match(server.url, /^http:\/\/localhost:\d+\/mcp$/)
  assert.equal(server.requiresBearer, true)
  assert.equal((await post(server.url, initialize)).status, 401)
  assert.equal((await post(server.url, initialize, 'Bearer wrong-token-value-123456')).status, 401)
  assert.equal((await post(server.url, initialize, authorization, { origin: 'https://example.invalid' })).status, 403)
  const headers = await openClient(server.url)
  const tools = (await (await post(server.url, list, authorization, headers)).json()).result.tools
  assert.ok(tools.some(tool => tool.name === 'get_guide'))
  assert.ok(tools.some(tool => tool.name === 'get_document_info'))
  assert.ok(tools.some(tool => tool.name === 'run_code'))
  const info = await post(server.url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_document_info', arguments: {} } }, authorization, headers)
  const payload = (await info.json()).result.structuredContent
  assert.equal(payload.ok, true)
  const page = payload.result.pages[0]
  assert.equal(page.sections[0].id, 'section')
  assert.equal(page.frames.find(frame => frame.id === 'inside').sectionID, 'section')
  const run = await post(server.url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'run_code', arguments: { code: '1' } } }, authorization, headers)
  const ran = (await run.json()).result.structuredContent
  assert.equal(ran.ok, true)
  assert.equal(ran.method, 'run_code')
  assert.equal(ran.revision, 8)
  assert.deepEqual(ran.result, { closeMessage: 'ran', logs: ['ok'] })
})

test('Sketch HTTP keeps read-only grants free of run_code and requires authorization', async t => {
  const server = await startLoopbackSketchMcp({ backend: sketchBackend('read'), token, port: 0 })
  t.after(() => server.close())
  const headers = await openClient(server.url)
  const tools = (await (await post(server.url, list, authorization, headers)).json()).result.tools
  assert.equal(tools.some(tool => tool.name === 'run_code'), false)
  const run = await post(server.url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_code', arguments: { code: '1' } } }, authorization, headers)
  const body = await run.json()
  assert.ok(body.error?.code === -32602 || body.result?.structuredContent?.error?.code === 'unsupported_method')
})

test('Sketch HTTP refuses public bind and accepts explicit loopback port', async t => {
  await assert.rejects(() => startLoopbackSketchMcp({ backend: sketchBackend(), token, host: '0.0.0.0', port: 0 }), /loopback/)
  const server = await startLoopbackSketchMcp({ backend: sketchBackend(), token, host: '::1', port: 0 })
  t.after(() => server.close())
  assert.match(server.url, /^http:\/\/\[::1\]:\d+\/mcp$/)
})

test('Sketch HTTP distinguishes explicit port zero from a blank environment and rejects malformed flags', async () => {
  const { extractHttpFlags } = await import('../src/sketch-http.mjs')
  const env = { FUTUREOX_SKETCH_MCP_PORT: ' ' }
  assert.equal(extractHttpFlags([], env).port, undefined)
  assert.equal(extractHttpFlags([], { FUTUREOX_SKETCH_MCP_PORT: '0' }).port, 0)
  assert.throws(() => extractHttpFlags([], { FUTUREOX_SKETCH_MCP_PORT: 'abc' }), /port/)
  assert.equal(extractHttpFlags(['--port=65535'], { FUTUREOX_SKETCH_MCP_PORT: '42' }).port, 65535)
  assert.equal(extractHttpFlags(['--port=0'], env).port, 0)
  assert.equal(extractHttpFlags(['--port', '31126'], env).port, 31126)
  for (const flags of [['--port='], ['--port', '--help'], ['--port=65536'], ['--port=1.5'], ['--port=0xF'], ['--port=-1']]) {
    assert.throws(() => extractHttpFlags(flags, env), /port/)
  }
})
