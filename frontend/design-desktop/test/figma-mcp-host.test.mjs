import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { LocalAutomationBridge, registerAutomationBridge } from '../src/automation-bridge.mjs'
import { attachFigmaMcp, desktopMcpClientConfig, desktopMcpPaths } from '../src/figma-mcp-host.mjs'
import { DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { APP_URL, assertSender } from '../src/security.mjs'

const editor = {
  documentId: 'doc-one', session: 3, name: 'Selected design',
  methods: [{ name: 'document.get', description: 'Read', inputSchema: {}, mutates: false }],
}

test('published Figma MCP status omits the bridge token and closes with the session', async () => {
  const changes = []
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}), onChange: () => changes.push('changed') })
  let closed = 0
  const figma = attachFigmaMcp(bridge, async config => {
    assert.equal(config.token, 'secret-token-value')
    return { url: 'http://127.0.0.1:9/mcp', close: async () => { closed += 1 } }
  })
  bridge.active = {
    sessionId: 'session-1', scope: 'read', grants: {}, token: 'secret-token-value', endpoint: '/tmp/bridge.sock',
    editor: { documentId: 'doc-one', session: 3 }, sockets: new Set(), pending: new Set(), server: { close: callback => callback() },
  }
  const shown = await figma.afterEnable({ sessionId: 'session-1', token: 'secret-token-value', endpoint: '/tmp/bridge.sock' })
  assert.equal(shown.figmaMcp.url, 'http://127.0.0.1:9/mcp')
  assert.equal(changes.length, 1, 'afterEnable must publish the Figma MCP status change')
  assert.equal(JSON.stringify(bridge.status()).includes('secret-token-value'), false)
  assert.equal(bridge.connection().token, 'secret-token-value')
  assert.equal(bridge.connection().figmaMcp.url, 'http://127.0.0.1:9/mcp')
  await bridge.close()
  assert.equal(closed, 1)
  assert.equal(bridge.status().enabled, false)
})

test('a failed loopback start is redacted and does not block the existing socket grant', async () => {
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}) })
  bridge.active = {
    sessionId: 'session-1', scope: 'read', grants: {}, token: 'secret-token-value', endpoint: '/tmp/bridge.sock',
    editor: { documentId: 'doc-one', session: 3 }, sockets: new Set(), pending: new Set(), server: { close: callback => callback() },
  }
  const figma = attachFigmaMcp(bridge, async () => { throw new Error('bind failed for secret-token-value') })
  const shown = await figma.afterEnable({ sessionId: 'session-1', token: 'secret-token-value' })
  assert.equal(shown.figmaMcp.available, false)
  assert.equal(shown.figmaMcp.reason.includes('secret-token-value'), false)
  assert.match(shown.figmaMcp.reason, /\[redacted\]/)
  assert.equal(JSON.stringify(bridge.status()).includes('secret-token-value'), false)
  await bridge.close()
})

test('a failed loopback start never echoes host paths or mangles missing tokens', async () => {
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}) })
  bridge.active = {
    sessionId: 'session-1', scope: 'read', grants: {}, token: 'secret-token-value', endpoint: '/tmp/bridge.sock',
    editor: { documentId: 'doc-one', session: 3 }, sockets: new Set(), pending: new Set(), server: { close: callback => callback() },
  }
  const figma = attachFigmaMcp(bridge, async () => { throw new Error('listen failed at /Users/private/bridge.sock') })
  const shown = await figma.afterEnable({ sessionId: 'session-1', token: 'secret-token-value' })
  assert.equal(shown.figmaMcp.available, false)
  assert.equal(shown.figmaMcp.reason, 'unavailable')
  assert.equal(JSON.stringify(bridge.status()).includes('/Users/private'), false)
  // Missing/empty tokens must not trigger empty-string replacement insertion.
  const empty = await attachFigmaMcp(new LocalAutomationBridge({ dispatch: async () => ({}) }), async () => { throw new Error('bind failed') })
    .afterEnable({ sessionId: 'session-empty', token: '' })
  assert.equal(empty.figmaMcp.reason, 'bind failed')
  await bridge.close()
})

test('stdio config survives a replaced environment and omits unrelated secrets', () => {
  const token = 'a'.repeat(64)
  const config = desktopMcpClientConfig(
    { endpoint: '\\\\.\\pipe\\futureox-design-session', sessionId: 'session-1', token },
    {
      resourcesPath: 'C:/Program Files/Futureox/resources',
      executable: 'C:/Program Files/Futureox/futureox-desgin.exe',
      env: { Path: 'C:/Windows', PathExt: '.EXE', NODE_OPTIONS: '--inspect', SECRET_TOKEN: token, LD_PRELOAD: '/tmp/lib.so' },
      platform: 'win32',
    },
  ).mcpServers.futureox_design
  assert.equal(config.command, 'C:/Program Files/Futureox/futureox-desgin.exe')
  assert.deepEqual(config.args, [path.join('C:/Program Files/Futureox/resources', 'design-mcp/src/cli.mjs')])
  assert.equal(config.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(config.env.Path, 'C:/Windows')
  assert.equal(config.env.PathExt, '.EXE')
  assert.equal(config.env.FUTUREOX_DESIGN_BRIDGE_TOKEN, token)
  assert.equal(config.env.CORE_DOCUMENT_MEMORY_BYTES, String(DOCUMENT_MEMORY_BYTES))
  assert.equal(config.env.CORE_DOCUMENT_MEMORY_INHERITED, '1')
  assert.equal(config.env.NODE_OPTIONS, undefined)
  assert.equal(config.env.LD_PRELOAD, undefined)
  assert.equal(config.env.SECRET_TOKEN, undefined)
})

test('confirmed enable publishes the loopback URL without putting the token in status', async t => {
  const details = []
  const copied = []
  const handlers = new Map()
  const frame = { url: APP_URL }
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send() {} } }
  const api = registerAutomationBridge({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    getWindow: () => window,
    assertSender,
    dialog: { showMessageBox: async (...args) => { const options = args.at(-1); details.push(options?.detail || ''); return { response: details.length === 1 ? 1 : 0 } } },
    clipboard: { writeText: value => copied.push(value) },
    clientConfig: (connection, format) => desktopMcpClientConfig(connection, { format, env: {} }),
    figmaMcp: async () => ({ url: 'http://127.0.0.1:9/mcp', close: async () => {} }),
  })
  t.after(() => api.close())
  const event = { sender: window.webContents, senderFrame: frame }
  const call = (method, value) => handlers.get(`design-desktop:automation-${method}`)(event, value)
  assert.deepEqual(call('copy-connection', 'figma-stdio'), { copied: false })
  assert.deepEqual(call('copy-connection', 'figma-http'), { copied: false })
  assert.deepEqual(call('register', editor), { status: 'ok' })
  const status = await call('enable', { scope: 'read' })
  assert.equal(status.enabled, true)
  assert.equal(status.figmaMcp.url, 'http://127.0.0.1:9/mcp')
  assert.equal('token' in status, false)
  assert.match(details[1], /127\.0\.0\.1:9\/mcp/)
  assert.match(details[1], /Authorization: Bearer/)
  assert.deepEqual(call('copy-connection', 'figma-stdio'), { copied: true })
  assert.deepEqual(call('copy-connection', 'stdio'), { copied: true })
  assert.deepEqual(call('copy-connection', 'codex'), { copied: true })
  assert.deepEqual(call('copy-connection', 'figma-http'), { copied: true })
  const figma = JSON.parse(copied[0]).mcpServers
  const design = JSON.parse(copied[1]).mcpServers
  assert.deepEqual(Object.keys(figma), ['futureox_design_figma'])
  assert.deepEqual(Object.keys(design), ['futureox_design'])
  assert.deepEqual(figma.futureox_design_figma.args, [desktopMcpPaths().figmaCli])
  assert.deepEqual(design.futureox_design.args, [desktopMcpPaths().cli])
  assert.deepEqual(figma.futureox_design_figma.env, design.futureox_design.env)
  assert.match(copied[2], /^\[mcp_servers.futureox_design\]/)
  assert.deepEqual(JSON.parse(copied[3]), { mcpServers: { futureox_design_figma_http: {
    type: 'http', url: status.figmaMcp.url,
    headers: { Authorization: `Bearer ${design.futureox_design.env.FUTUREOX_DESIGN_BRIDGE_TOKEN}` },
  } } })
  assert.equal(desktopMcpClientConfig({ token: 'not-granted' }, { format: 'figma-http' }), null)
  await call('disable')
  assert.deepEqual(call('copy-connection', 'figma-stdio'), { copied: false })
  assert.equal(copied.length, 4)
})

test('unawaited bridge teardown drains in-flight HTTP host close before subsequent close or enable resolves', async () => {
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}) })
  let finishClose
  let closed = false
  const figma = attachFigmaMcp(bridge, async () => ({
    url: 'http://127.0.0.1:3845/mcp',
    close: () => new Promise(resolve => {
      finishClose = () => {
        closed = true
        resolve()
      }
    }),
  }))
  bridge.setEditor(editor)
  const grant = await bridge.enable('read')
  await figma.afterEnable(grant)

  // Changing document identity calls void this.close() synchronously in setEditor.
  bridge.setEditor({ ...editor, documentId: 'doc-two' })
  assert.equal(closed, false)

  let secondCloseSettled = false
  const pendingClose = bridge.close().then(() => { secondCloseSettled = true })
  await Promise.resolve()
  assert.equal(secondCloseSettled, false)

  finishClose()
  await pendingClose
  assert.equal(closed, true)
  assert.equal(secondCloseSettled, true)
})
