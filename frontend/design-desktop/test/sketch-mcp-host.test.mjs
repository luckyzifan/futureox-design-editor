import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalAutomationBridge } from '../src/automation-bridge.mjs'
import { attachSketchMcp } from '../src/sketch-mcp-host.mjs'
import { desktopMcpClientConfig } from '../src/figma-mcp-host.mjs'

test('published Sketch MCP status is separate from Figma, omits the token and closes with the session', async () => {
  const changes = []
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}), onChange: () => changes.push('changed') })
  let closed = 0
  const sketch = attachSketchMcp(bridge, async config => {
    assert.equal(config.token, 'secret-token-value')
    return { url: 'http://localhost:31126/mcp', close: async () => { closed += 1 } }
  })
  bridge.active = {
    sessionId: 'session-1', scope: 'read', grants: {}, token: 'secret-token-value', endpoint: '/tmp/bridge.sock',
    editor: { documentId: 'doc-one', session: 3 }, sockets: new Set(), pending: new Set(), server: { close: callback => callback() },
  }
  const shown = await sketch.afterEnable({ sessionId: 'session-1', token: 'secret-token-value', endpoint: '/tmp/bridge.sock' })
  assert.equal(shown.sketchMcp.url, 'http://localhost:31126/mcp')
  assert.equal(shown.sketchMcp.protocol, '2025-11-25')
  assert.equal(changes.length, 1)
  assert.equal(bridge.status().sketchMcp.url, 'http://localhost:31126/mcp')
  assert.equal(JSON.stringify(bridge.status()).includes('secret-token-value'), false)
  assert.equal(bridge.connection().sketchMcp.url, 'http://localhost:31126/mcp')
  assert.equal(bridge.connection().token, 'secret-token-value')
  const copied = desktopMcpClientConfig({ ...bridge.connection(), sketchMcp: { url: 'http://localhost:31126/mcp' } }, { format: 'sketch-http', env: {} })
  assert.deepEqual(copied, { mcpServers: { futureox_design_sketch_http: {
    type: 'http', url: 'http://localhost:31126/mcp',
    headers: { Authorization: 'Bearer secret-token-value' },
  } } })
  await bridge.close()
  assert.equal(closed, 1)
  assert.equal(bridge.status().enabled, false)
})

test('failed Sketch loopback start is redacted and never blocks the existing socket grant', async () => {
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}) })
  bridge.active = {
    sessionId: 'session-1', scope: 'write', grants: {}, token: 'secret-token-value', endpoint: '/tmp/bridge.sock',
    editor: { documentId: 'doc-one', session: 3 }, sockets: new Set(), pending: new Set(), server: { close: callback => callback() },
  }
  const sketch = attachSketchMcp(bridge, async () => { throw new Error('bind failed for secret-token-value at /Users/private/path') })
  const shown = await sketch.afterEnable({ sessionId: 'session-1', token: 'secret-token-value' })
  assert.equal(shown.sketchMcp.available, false)
  assert.equal(shown.sketchMcp.reason, 'unavailable')
  assert.equal(JSON.stringify(bridge.status()).includes('secret-token-value'), false)
  assert.equal(JSON.stringify(bridge.status()).includes('/Users/private'), false)
  await bridge.close()
})

test('enabling the same session twice releases the previous Sketch host and closes each once', async () => {
  const config = { sessionId: 'one' }
  const bridge = { active: config, close() { this.active = null }, connection: () => config, status: () => config }
  const closed = []
  let starts = 0
  const sketch = attachSketchMcp(bridge, async () => {
    const id = ++starts
    return { url: 'http://localhost:' + (31000 + id) + '/mcp', close: () => closed.push(id) }
  })
  await sketch.afterEnable(config)
  const current = await sketch.afterEnable(config)
  assert.deepEqual(closed, [1])
  assert.equal(bridge.connection().sketchMcp.url, current.sketchMcp.url)
  await bridge.close()
  assert.deepEqual(closed, [1, 2])
})

test('a late Sketch MCP start cannot replace the newest host or reappear after shutdown', async () => {
  const config = { sessionId: 'same' }
  const bridge = { active: config, close() { this.active = null }, connection: () => config, status: () => config }
  const closed = []
  const slow = Promise.withResolvers(), started = Promise.withResolvers()
  const sketch = attachSketchMcp(bridge, async ({ name }) => {
    if (name === 'first') { started.resolve(); await slow.promise }
    return { url: 'http://localhost:31000/' + name, close: () => closed.push(name) }
  })
  const old = sketch.afterEnable({ ...config, name: 'first' })
  await started.promise
  const latest = await sketch.afterEnable({ ...config, name: 'second' })
  slow.resolve()
  assert.equal((await old).sketchMcp.reason, 'session-changed')
  assert.equal(bridge.connection().sketchMcp.url, latest.sketchMcp.url)
  assert.deepEqual(closed, ['first'])
  await bridge.close()
  assert.deepEqual(closed, ['first', 'second'])
  assert.equal((await sketch.afterEnable(config)).sketchMcp.reason, 'session-changed')
})
