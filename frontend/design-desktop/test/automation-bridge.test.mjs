import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { CAPTURE_EXPORT_TIMEOUT_MS, LocalAutomationBridge, MAX_AUTOMATION_FRAME_BYTES, REQUEST_TIMEOUT_MS, STANDARD_AUTOMATION_FRAME_BYTES, registerAutomationBridge } from '../src/automation-bridge.mjs'
import { APP_URL, assertSender } from '../src/security.mjs'

// Parser/security tests deliberately use an in-memory byte stream. Real socket
// ownership and permissions are tested separately in automation-bridge-socket.
class MemorySocket extends EventEmitter {
  destroyed = false
  writableLength = 0
  setTimeout() {}
  write(value) { this.emit('reply', JSON.parse(value)); return true }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close') } }
  end() { this.destroy() }
}
const methods = [
  { name: 'document.get', description: 'Read', inputSchema: {}, mutates: false },
  { name: 'node.create', description: 'Write', inputSchema: {}, mutates: true },
]
const editor = { documentId: 'doc-one', session: 3, name: 'Selected design', methods }
const caps = { capabilities: { version: 1, methods, limits: {}, unsupported: [] }, documentId: editor.documentId, session: editor.session, revision: 7 }
const request = (method = 'document.get') => ({ method, documentId: editor.documentId, session: editor.session, ...(method === 'node.create' ? { expectedRevision: 7 } : {}) })
function fixture(t, { scope = 'read', ...options } = {}) {
  const calls = [], journal = []
  const bridge = new LocalAutomationBridge({ dispatch: async payload => { calls.push(payload); return payload.kind === 'capabilities' ? caps : { ok: true, result: payload.request } }, onAudit: value => journal.push(value), ...options })
  bridge.setEditor(editor)
  const state = { scope, token: 'a'.repeat(64), sessionId: randomUUID(), editor: bridge.editor, sockets: new Set(), pending: new Set(), server: { close: cb => cb() } }
  bridge.active = state
  t.after(() => bridge.close())
  const socket = new MemorySocket()
  const replies = [], waiters = new Map()
  socket.on('reply', value => { replies.push(value); waiters.get(value.id)?.(value); waiters.delete(value.id) })
  bridge.accept(state, socket)
  let id = 0
  const send = (method, params, explicitId) => {
    const requestId = explicitId ?? `request-${++id}`
    const reply = new Promise(resolve => waiters.set(requestId, resolve))
    socket.emit('data', Buffer.from(`${JSON.stringify({ id: requestId, method, params })}\n`))
    return Object.assign(reply, { id: requestId })
  }
  const auth = (token = state.token) => send('capabilities', { protocolVersion: 1, sessionId: state.sessionId, token })
  return { bridge, state, socket, send, auth, calls, journal, replies }
}

test('in-memory framing authenticates exactly the explicitly selected capability', async t => {
  const good = fixture(t)
  const result = await good.auth()
  assert.equal(result.result.protocolVersion, 1)
  assert.equal(result.result.documentId, editor.documentId)
  assert.equal((await good.send('execute', request())).result.ok, true)
  assert.equal(good.calls.length, 2)
  const bad = fixture(t)
  assert.equal((await bad.auth('b'.repeat(64))).error.code, 'AUTH_FAILED')
  assert.equal(bad.calls.length, 0)
  assert.equal(bad.socket.destroyed, true)
})

test('in-memory rejects unauthenticated calls, read-only mutations and foreign sessions', async t => {
  const unauthenticated = fixture(t)
  assert.equal((await unauthenticated.send('execute', request())).error.code, 'AUTH_REQUIRED')
  const f = fixture(t); await f.auth()
  assert.equal((await f.send('execute', request('node.create'))).error.code, 'PERMISSION_DENIED')
  assert.equal((await f.send('execute', { ...request(), session: 99 })).error.code, 'STALE_SESSION')
  assert.equal((await f.send('execute', { ...request(), method: 'shell.execute' })).error.code, 'METHOD_NOT_FOUND')
  assert.equal((await f.send('execute', { ...request(), path: '/tmp/private' })).error.code, 'INVALID_REQUEST')
  assert.equal(f.calls.length, 1)
})

test('plugin.run reaches the editor only when declared and for a write grant and does not log the source', async t => {
  const undeclared = fixture(t, { scope: 'write' })
  await undeclared.auth()
  const params = { code: 'figma.notify("SECRET_CODE")', description: 'Add', fileKey: 'a'.repeat(32) }
  assert.equal((await undeclared.send('execute', { method: 'plugin.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params })).error.code, 'METHOD_NOT_FOUND')
  const pluginMethod = { name: 'plugin.run', description: 'Plugin API', inputSchema: {}, mutates: true }
  const read = fixture(t)
  read.state.editor.methods = [...methods, pluginMethod]
  await read.auth()
  assert.equal((await read.send('execute', { method: 'plugin.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params })).error.code, 'PERMISSION_DENIED')
  const write = fixture(t, { scope: 'write' })
  write.state.editor.methods = [...methods, pluginMethod]
  await write.auth()
  const result = await write.send('execute', { method: 'plugin.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params })
  assert.equal(result.result.ok, true)
  assert.equal(write.calls.at(-1).request.method, 'plugin.run')
  assert.equal(JSON.stringify(write.journal).includes('SECRET_CODE'), false)
  assert.equal((await write.send('execute', { method: 'shell.execute', documentId: editor.documentId, session: editor.session })).error.code, 'METHOD_NOT_FOUND')
})

test('sketch.run reaches the editor only when declared and for a write grant and never logs the source', async t => {
  const undeclared = fixture(t, { scope: 'write' })
  await undeclared.auth()
  const params = { code: "new (require('sketch').ShapePath)({ name: 'SECRET_SKETCH' })" }
  assert.equal((await undeclared.send('execute', { method: 'sketch.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params })).error.code, 'METHOD_NOT_FOUND')
  const sketchMethod = { name: 'sketch.run', description: 'Sketch Plugin API', inputSchema: {}, mutates: true }
  const read = fixture(t)
  read.state.editor.methods = [...methods, sketchMethod]
  await read.auth()
  assert.equal((await read.send('execute', { method: 'sketch.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params })).error.code, 'PERMISSION_DENIED')
  const write = fixture(t, { scope: 'write' })
  write.state.editor.methods = [...methods, sketchMethod]
  await write.auth()
  const result = await write.send('execute', { method: 'sketch.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params })
  assert.equal(result.result.ok, true)
  assert.equal(write.calls.at(-1).request.method, 'sketch.run')
  assert.equal(JSON.stringify(write.journal).includes('SECRET_SKETCH'), false)
  const extra = await write.send('execute', { method: 'sketch.run', documentId: editor.documentId, session: editor.session, expectedRevision: 7, params: { ...params, fileKey: 'x' } })
  assert.equal(extra.error.code, 'INVALID_PARAMS')
  const missing = await write.send('execute', { method: 'sketch.run', documentId: editor.documentId, session: editor.session, params })
  assert.equal(missing.error.code, 'REVISION_REQUIRED')
})

test('in-memory write grant requires explicit revision and preserves caller fences', async t => {
  const f = fixture(t, { scope: 'write' }); await f.auth()
  const { expectedRevision, ...missing } = request('node.create')
  assert.equal((await f.send('execute', missing)).error.code, 'REVISION_REQUIRED')
  const original = { ...request('node.create'), expectedRevision: 1, id: 'public-id', params: { title: 'not logged' } }
  assert.deepEqual((await f.send('execute', original)).result.result, original)
  assert.equal(f.journal.at(-1).status, 'ok')
  assert.equal(JSON.stringify(f.journal).includes('not logged'), false)
  assert.equal(JSON.stringify(f.bridge.status()).includes(f.state.token), false)
})

test('in-memory stale selection synchronously revokes connections and pending requests', async t => {
  const f = fixture(t); await f.auth()
  f.bridge.setEditor({ ...editor, session: editor.session + 1 })
  assert.equal(f.bridge.active, null)
  assert.equal(f.socket.destroyed, true)
  assert.equal(f.journal.at(-1).method, 'bridge.disable')
})

test('#5978 navigation reply flushes its fresh session before the superseded editor closes automation', async t => {
  const { WorkspaceAutomationHost } = await import('../src/workspace-automation.mjs')
  const state = { documentId: 'doc-one', session: 3, revision: 7, storageRevision: 2, dirty: false, busy: false, pendingEdits: false, interactionActive: false }
  const root = {}
  let f
  const host = new WorkspaceAutomationHost({
    getRoot: () => root, status: () => ({ displayName: 'Local' }), confirm: async () => true,
    storage: async (method, params) => method === 'workspace.list' ? { documents: [] } : { revisions: [{ id: params.id, name: 'old', revision: 1, updatedAt: 1 }], hasMore: false },
    dispatch: async payload => {
      const { method, params } = payload.hostOperation
      if (method === 'inspect') return { ...state }
      if (method === 'workspace.open') {
        f.bridge.setEditor({ ...editor, documentId: 'doc-two', session: 4 })
        state.documentId = 'doc-two'; state.session = 4; state.revision = 0; state.storageRevision = 5
        return { id: params.id, name: 'two', revision: 5, updatedAt: 2, hash: 'a'.repeat(64), deleted: false,
          sessionContext: { documentId: 'doc-two', session: 4, revision: 0, storageRevision: 5 } }
      }
      throw new Error(`Unexpected host method ${method}`)
    },
  })
  f = fixture(t, { workspaceHost: host }); f.state.grants = { workspace: 'write' }
  const grant = await host.grant(f.state.sessionId, { workspace: 'write' })
  const documentHandle = host.issue(grant, 'document', 'doc-two', 'doc-two')
  await f.auth()
  const reply = await f.send('execute', { method: 'workspace.open', documentId: editor.documentId, session: editor.session, expectedRevision: 7,
    params: { rootHandle: grant.rootHandle, documentHandle, mutationId: 'open-nav' } })
  assert.equal(reply.result?.ok, true, JSON.stringify(reply))
  assert.equal(reply.result.documentId, 'doc-two')
  assert.equal(reply.result.session, 4)
  assert.equal(reply.result.revision, 0)
  assert.equal(reply.result.result.opened, true)
  assert.equal(host.grants.has(f.state.sessionId), false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.bridge.active, null)
  assert.equal(f.socket.destroyed, true)
  assert.equal(f.journal.at(-1).method, 'bridge.disable')
})

test('in-memory rejects excessive frames and rejects excessive responses without dropping the connection', async t => {
  const f = fixture(t, { frameBytes: 2048, dispatch: async payload => payload.kind === 'capabilities' ? caps : { result: 'x'.repeat(3000) } }); await f.auth()
  assert.equal((await f.send('execute', request())).error.code, 'FRAME_TOO_LARGE')
  assert.equal(f.socket.destroyed, false)
  f.socket.emit('data', Buffer.from('x'.repeat(2049)))
  assert.equal(f.socket.destroyed, true)
})

test('in-memory cancellation reaches an outstanding dispatch and timeout is bounded', async t => {
  let aborted = 0
  const f = fixture(t, { timeoutMs: 25, dispatch: async (payload, signal) => {
    if (payload.kind === 'capabilities') return caps
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted++; reject(signal.reason) }, { once: true }))
  } }); await f.auth()
  const pending = f.send('execute', request())
  await Promise.resolve()
  f.socket.emit('data', Buffer.from(`${JSON.stringify({ method: 'cancel', params: { requestId: pending.id } })}\n`))
  assert.equal((await pending).error.code, 'CANCELLED')
  assert.equal((await f.send('execute', request())).error.code, 'TIMEOUT')
  assert.equal(aborted, 2)
  assert.equal(f.bridge.status().pendingRequests, 0)
})

test('in-memory parser accepts split/coalesced frames and rejects duplicate IDs and concurrency overflow', async t => {
  const f = fixture(t, { dispatch: async payload => payload.kind === 'capabilities' ? caps : new Promise(() => {}) }); await f.auth()
  for (let i = 0; i < 8; i++) void f.send('execute', request())
  assert.equal((await f.send('execute', request())).error.code, 'BUSY')
  f.socket.emit('data', Buffer.from(JSON.stringify({ id: 'request-2', method: 'execute', params: request() }).slice(0, 10)))
  f.socket.emit('data', Buffer.from(JSON.stringify({ id: 'request-2', method: 'execute', params: request() }).slice(10) + '\n'))
  assert.equal(f.replies.at(-1).error.code, 'DUPLICATE_REQUEST')
})

test('in-memory parser drains coalesced frames without retaining consumed byte chunks', async t => {
  const f = fixture(t); await f.auth()
  const waitReply = id => new Promise(resolve => {
    const listener = value => { if (value.id === id) { f.socket.off('reply', listener); resolve(value) } }
    f.socket.on('reply', listener)
  })
  const frame = id => JSON.stringify({ id, method: 'execute', params: request() })
  const third = frame('coalesced-3'), fourth = frame('coalesced-4')
  const firstChunk = `${frame('coalesced-1')}\n\n${frame('coalesced-2')}\n${third.slice(0, 17)}`
  const secondChunk = `${third.slice(17)}\n${fourth}\n`
  const replies = ['coalesced-1', 'coalesced-2', 'coalesced-3', 'coalesced-4'].map(waitReply)
  f.socket.emit('data', Buffer.from(firstChunk))
  assert.equal(f.state.bufferedBytes, 17)
  f.socket.emit('data', Buffer.from(secondChunk))
  assert.deepEqual((await Promise.all(replies)).map(reply => [reply.id, reply.result.ok]), [
    ['coalesced-1', true], ['coalesced-2', true], ['coalesced-3', true], ['coalesced-4', true],
  ])
  assert.equal(f.state.bufferedBytes, 0)
  assert.equal(f.socket.destroyed, false)
})

test('IPC rejects wrong sender/subframe; UI enabling requires native confirmation and status never includes credentials', async t => {
  const handlers = new Map(), messages = []
  const frame = { url: APP_URL }
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send: (...args) => messages.push(args) } }
  let confirmations = 0
  const api = registerAutomationBridge({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, getWindow: () => window, assertSender, dialog: { showMessageBox: async () => { confirmations++; return { response: 0 } } }, clipboard: { writeText: () => assert.fail('Cancelled grant must never copy credentials') } })
  t.after(() => api.close())
  const trusted = { sender: window.webContents, senderFrame: frame }
  const call = (method, value, event = trusted) => handlers.get(`design-desktop:automation-${method}`)(event, value)
  assert.throws(() => call('register', editor, { sender: {}, senderFrame: frame }), /Untrusted/)
  assert.throws(() => call('register', editor, { sender: window.webContents, senderFrame: { url: APP_URL } }), /Untrusted/)
  assert.deepEqual(call('register', editor), { status: 'ok' })
  assert.equal((await call('enable', { scope: 'write' })).enabled, false)
  assert.equal(confirmations, 1)
  assert.equal((await call('copy-connection')).copied, false)
  assert.equal(call('status').editor.documentId, editor.documentId)
  assert.equal('token' in call('status'), false)
  await call('disable')
})

test('in-memory large imports are narrow, one-at-a-time and release their byte reservation on cancellation', async t => {
  const f = fixture(t, { scope: 'write', dispatch: async payload => payload.kind === 'capabilities' ? caps : new Promise(() => {}) })
  f.state.editor.methods.push(...['font.import', 'document.import', 'batch.apply'].map(name => ({ name, description: 'Import', inputSchema: {}, mutates: true })))
  await f.auth()
  const data = 'x'.repeat(9 * 1024 * 1024)
  assert.equal((await f.send('execute', { ...request(), params: { data } })).error.code, 'FRAME_TOO_LARGE')
  const heavy = { ...request('node.create'), method: 'font.import', params: { data } }
  const first = f.send('execute', heavy)
  assert.ok(f.state.pendingBytes > 9 * 1024 * 1024)
  assert.equal((await f.send('execute', heavy)).error.code, 'BUSY')
  f.socket.emit('data', Buffer.from(`${JSON.stringify({ method: 'cancel', params: { requestId: first.id } })}\n`))
  assert.equal((await first).error.code, 'CANCELLED')
  assert.equal(f.state.pendingBytes, 0)
  const nested = { ...heavy, method: 'batch.apply', params: { operations: [{ method: 'batch.apply', params: { data } }, { method: 'font.import', params: {} }] } }
  assert.equal((await f.send('execute', nested)).error.code, 'FRAME_TOO_LARGE')
  const batch = f.send('execute', { ...heavy, method: 'batch.apply', params: { operations: [{ method: 'font.import', params: { data } }] } })
  f.socket.emit('data', Buffer.from(`${JSON.stringify({ method: 'cancel', params: { requestId: batch.id } })}\n`))
  assert.equal((await batch).error.code, 'CANCELLED')
  assert.equal(f.state.pendingBytes, 0)
})

test('in-memory document export alone can use the larger output envelope', async t => {
  const f = fixture(t, { dispatch: async payload => payload.kind === 'capabilities' ? caps : { ok: true, result: { content: 'x'.repeat(9 * 1024 * 1024) } } })
  f.state.editor.methods.push({ name: 'document.export', description: 'Export', inputSchema: {}, mutates: false })
  await f.auth()
  assert.equal((await f.send('execute', request())).error.code, 'FRAME_TOO_LARGE')
  const response = await f.send('execute', { ...request(), method: 'document.export' })
  assert.equal(response.result.ok, true)
  assert.equal(response.result.result.content.length, 9 * 1024 * 1024)
})

test('committed edit IPC records manual/automation metadata without a grant and rejects stale/duplicate records', async t => {
  const handlers = new Map(), records = [], frame = { url: APP_URL }
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send() {} } }
  const api = registerAutomationBridge({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, getWindow: () => window, assertSender, dialog: {}, clipboard: {}, audit: async value => { records.push(value) } })
  t.after(() => api.close())
  const event = { sender: window.webContents, senderFrame: frame }
  const call = (method, value) => handlers.get(`design-desktop:automation-${method}`)(event, value)
  call('register', editor)
  assert.equal(call('status').enabled, false)
  const edit = { documentId: editor.documentId, session: editor.session, revision: 1, source: 'user', kind: 'edit', summary: 'Move\nlayer\u0000' }
  assert.equal(call('record-edit', edit).accepted, true)
  assert.equal(call('record-edit', edit).accepted, false)
  assert.equal(call('record-edit', { ...edit, revision: 2, source: 'automation', kind: 'undo', summary: 'API undo' }).accepted, true)
  assert.throws(() => call('record-edit', { ...edit, revision: 3, documentId: 'another-document' }), /Invalid committed edit/)
  assert.throws(() => call('record-edit', { ...edit, revision: 0 }), /Invalid committed edit/)
  assert.throws(() => call('record-edit', { ...edit, revision: 3, document: { content: 'not allowed' } }), /Invalid committed edit/)
  await api.close()
  assert.equal(records.length, 2)
  assert.deepEqual(records.map(record => [record.event, record.source, record.method, record.summary]), [['edit', 'user', 'editor.edit', 'Movelayer'], ['edit', 'automation', 'editor.undo', 'API undo']])
})

test('in-memory parser rejects malformed UTF-8 rather than replacing bytes inside valid JSON', async t => {
  const f = fixture(t); await f.auth()
  const prefix = Buffer.from('{"id":"utf8","method":"execute","params":{"method":"document.get","documentId":"doc-one","session":3,"params":{"value":"')
  f.socket.emit('data', Buffer.concat([prefix, Buffer.from([0xc3, 0x28]), Buffer.from('"}}}\n')]))
  assert.equal(f.replies.at(-1).error.code, 'PARSE_ERROR')
  assert.equal(f.socket.destroyed, true)
  assert.equal(f.calls.length, 1)
})

test('renderer IPC replies require exactly one result or typed error', async t => {
  const handlers = new Map()
  const api = registerAutomationBridge({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, getWindow: () => null, assertSender: () => {}, dialog: {}, clipboard: {} })
  t.after(() => api.close())
  const reply = value => handlers.get('design-desktop:automation-response')({}, value)
  for (const value of [{ requestId: 'one' }, { requestId: 'two', result: {}, error: { code: 'X', message: 'x' } }, { requestId: 'three', error: null }, { requestId: 'four', error: { code: 4, message: 'x' } }]) assert.throws(() => reply(value), { code: 'INVALID_RESPONSE' })
  assert.deepEqual(reply({ requestId: 'five', result: null }), { accepted: false })
  assert.deepEqual(reply({ requestId: 'six', error: { code: 'X', message: 'x' } }), { accepted: false })
})

test('large importCopy is standalone workspace-granted input only; it does not expand batch or output budgets', async t => {
  let imports = 0
  const descriptor = { name: 'workspace.importCopy', description: 'Import copy', grant: 'workspace', mutates: true, inputSchema: {} }
  const host = { methods: () => [descriptor], revoke() {}, execute: async () => { imports++; return { ok: true, result: { activated: false } } } }
  const f = fixture(t, { workspaceHost: host }); f.state.grants = { workspace: 'write' }
  await f.auth()
  const content = 'x'.repeat(9 * 1024 * 1024)
  const result = await f.send('execute', { ...request(), method: 'workspace.importCopy', expectedRevision: 7, params: { rootHandle: 'root', mutationId: 'copy', format: 'native-json', content } })
  assert.equal(result.result.ok, true); assert.equal(imports, 1)
  const batch = await f.send('execute', { ...request(), method: 'batch.apply', expectedRevision: 7, params: { operations: [{ method: 'workspace.importCopy', params: { content } }] } })
  assert.equal(batch.error.code, 'FRAME_TOO_LARGE'); assert.equal(imports, 1)
  f.state.grants = { workspace: 'read' }
  assert.equal((await f.send('execute', { ...request(), method: 'workspace.importCopy', expectedRevision: 7, params: {} })).error.code, 'PERMISSION_DENIED')
})

test('capture and export requests receive an extended 60s timeout while ordinary queries stay fast and bounded', async t => {
  assert.equal(REQUEST_TIMEOUT_MS, 15_000)
  assert.equal(CAPTURE_EXPORT_TIMEOUT_MS, 60_000)
  const defaults = fixture(t)
  defaults.state.editor.methods.push(
    { name: 'preview.capture', description: 'Preview', inputSchema: {}, mutates: false },
    { name: 'raster.export', description: 'Raster', inputSchema: {}, mutates: false },
    { name: 'vector.exportArtifact', description: 'Vector', inputSchema: {}, mutates: false },
  )
  await defaults.auth()
  const t0 = Date.now()
  assert.equal((await defaults.send('execute', request('document.get'))).result.ok, true)
  const ordinaryBudget = defaults.calls.at(-1).deadline - t0
  assert.ok(ordinaryBudget >= 14_000 && ordinaryBudget <= 20_000, `ordinary budget=${ordinaryBudget}`)
  for (const method of ['preview.capture', 'raster.export', 'vector.exportArtifact']) {
    const started = Date.now()
    assert.equal((await defaults.send('execute', { ...request(), method })).result.ok, true)
    const captureBudget = defaults.calls.at(-1).deadline - started
    assert.ok(captureBudget >= 59_000 && captureBudget <= 65_000, `${method} budget=${captureBudget}`)
  }

  const timed = fixture(t, {
    timeoutMs: 25,
    captureTimeoutMs: 140,
    dispatch: async (payload, signal) => {
      if (payload.kind === 'capabilities') return caps
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 60)
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
      })
      return { ok: true, result: { method: payload.request.method } }
    },
  })
  timed.state.editor.methods.push(
    { name: 'preview.capture', description: 'Preview', inputSchema: {}, mutates: false },
    { name: 'document.export', description: 'Export', inputSchema: {}, mutates: false },
  )
  await timed.auth()
  assert.equal((await timed.send('execute', request('document.get'))).error.code, 'TIMEOUT')
  const captured = await timed.send('execute', { ...request(), method: 'preview.capture' })
  assert.equal(captured.result.ok, true)
  assert.equal(captured.result.result.method, 'preview.capture')
  const exported = await timed.send('execute', { ...request(), method: 'document.export' })
  assert.equal(exported.result.ok, true)
  assert.equal(exported.result.result.method, 'document.export')
})

test('read-only editable delivery requires a revision and can use the large response envelope', async t => {
  const f = fixture(t, { dispatch: async () => ({ ok: true, result: { content: 'x'.repeat(9 * 1024 * 1024) } }) })
  f.state.editor.methods.push({ name: 'document.exportFiles', description: 'Export files', inputSchema: {}, mutates: false })
  await f.auth()
  const exportRequest = { ...request(), method: 'document.exportFiles', params: { formats: ['fd', 'fig'] } }
  delete exportRequest.expectedRevision
  assert.equal((await f.send('execute', exportRequest)).error.code, 'REVISION_REQUIRED')
  const delivered = await f.send('execute', { ...exportRequest, expectedRevision: 1 })
  assert.equal(delivered.result.result.content.length, 9 * 1024 * 1024)
})

// Differential oracle for the reply encoder: every write must be exactly the
// bytes of the old `JSON.stringify(message) + '\n'` string, and both reply
// envelopes and the buffered-bytes guard must keep their old byte boundaries.
const recorded = f => {
  const raw = [], write = f.socket.write.bind(f.socket)
  // The old encoder handed over a string; compare bytes either way.
  f.socket.write = frame => { raw.push(Buffer.isBuffer(frame) ? frame : Buffer.from(frame, 'utf8')); return write(frame) }
  return raw
}
const line = (id, result) => Buffer.from(JSON.stringify({ id, result }) + '\n', 'utf8')

test('in-memory replies are the old UTF-8 JSON line across text classes, sizes and both envelopes', async t => {
  let value
  const f = fixture(t, { dispatch: async payload => payload.kind === 'capabilities' ? caps : { ok: true, value } })
  f.state.editor.methods.push({ name: 'document.export', description: 'Export', inputSchema: {}, mutates: false })
  await f.auth()
  const raw = recorded(f)
  for (const entry of ['', 'ASCII text', '中文画板', '🚀🎨', '\ud800x\udfff', '\u0000\u0001\u001f\u007f\n\t"\\', '\u2028\u2029\ufeff', {}, [], null, 0, false, undefined, NaN, -0, 'x'.repeat(64 * 1024), '中'.repeat(300_000), 'x'.repeat(1024 * 1024)]) {
    value = entry
    const reply = await f.send('execute', request())
    assert.ok(raw.at(-1).equals(line(reply.id, { ok: true, value })))
  }
  const fitting = (id, limit) => 'x'.repeat(limit - Buffer.byteLength(JSON.stringify({ id, result: { ok: true, value: '' } })))
  const replaced = async (method, id) => {
    await f.send('execute', { ...request(), method }, id)
    assert.equal(f.replies.at(-1).error.code, 'FRAME_TOO_LARGE')
    assert.ok(raw.at(-1).equals(Buffer.from(JSON.stringify(f.replies.at(-1)) + '\n', 'utf8')))
  }
  // The ordinary envelope admits exactly STANDARD_AUTOMATION_FRAME_BYTES; one more byte becomes the error line.
  value = fitting('exact', STANDARD_AUTOMATION_FRAME_BYTES)
  await f.send('execute', request(), 'exact')
  assert.equal(raw.at(-1).length, STANDARD_AUTOMATION_FRAME_BYTES + 1)
  assert.ok(raw.at(-1).equals(line('exact', { ok: true, value })))
  value = fitting('over', STANDARD_AUTOMATION_FRAME_BYTES) + 'x'
  await replaced('document.get', 'over')
  // document.export alone may fill MAX_AUTOMATION_FRAME_BYTES; one more byte is replaced the same way.
  value = fitting('exact-large', MAX_AUTOMATION_FRAME_BYTES)
  await f.send('execute', { ...request(), method: 'document.export' }, 'exact-large')
  assert.equal(raw.at(-1).length, MAX_AUTOMATION_FRAME_BYTES + 1)
  assert.ok(raw.at(-1).equals(line('exact-large', { ok: true, value })))
  value = fitting('over-large', MAX_AUTOMATION_FRAME_BYTES) + 'x'
  await replaced('document.export', 'over-large')
  assert.equal(f.socket.destroyed, false)
})

test('the 40 MiB buffered-bytes guard keeps its old boundary on the reply size', async t => {
  const size = Buffer.byteLength(JSON.stringify({ id: 'guard', result: { ok: true, result: request() } }))
  for (const [writableLength, written] of [[40 * 1024 * 1024 - size, 1], [40 * 1024 * 1024 - size + 1, 0]]) {
    const f = fixture(t); await f.auth()
    const raw = recorded(f)
    f.socket.writableLength = writableLength
    void f.send('execute', request(), 'guard')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(raw.length, written)
    assert.equal(f.socket.destroyed, written === 0)
  }
})

test('failures after socket creation revoke only the newly enabled session before showing the error', async t => {
  const handlers = new Map(), frame = { url: APP_URL }, dialogs = []
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send() {} } }
  const event = { sender: window.webContents, senderFrame: frame }
  const call = (method, value) => handlers.get('design-desktop:automation-' + method)(event, value)
  let enabledAtError
  const api = registerAutomationBridge({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, getWindow: () => window, assertSender,
    messageBox: async (_, options) => {
      dialogs.push(options.type)
      if (options.type === 'info') throw new Error('display failed')
      if (options.type === 'error') enabledAtError = call('status').enabled
      return { response: 1 }
    },
  })
  t.after(() => api.close())
  call('register', editor)
  const result = await call('enable', { scope: 'write' })
  assert.deepEqual(dialogs, ['question', 'info', 'error'])
  assert.equal(enabledAtError, false)
  assert.equal(result.enabled, false)
  assert.equal((await call('copy-connection')).copied, false)
})

test('a full audit queue does not consume the rejected edit revision', async t => {
  const handlers = new Map(), frame = { url: APP_URL }
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send() {} } }
  const gate = Promise.withResolvers()
  const api = registerAutomationBridge({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, getWindow: () => window,
    assertSender, dialog: {}, audit: () => gate.promise,
  })
  t.after(() => { gate.resolve(); return api.close() })
  const event = { sender: window.webContents, senderFrame: frame }
  handlers.get('design-desktop:automation-register')(event, editor)
  const record = revision => handlers.get('design-desktop:automation-record-edit')(event, {
    documentId: editor.documentId, session: editor.session, revision, source: 'user', kind: 'edit', summary: '',
  }).accepted
  for (let i = 1; i <= 65; i++) assert.equal(record(i), true)
  assert.equal(record(66), false)
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(record(66), true)
  assert.equal(record(66), false)
})
