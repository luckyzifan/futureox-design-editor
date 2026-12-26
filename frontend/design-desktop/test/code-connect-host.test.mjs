import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CODE_CONNECT_STORE_LIMITS, createCodeConnectHost } from '../src/code-connect-host.mjs'
import { LocalAutomationBridge, registerAutomationBridge } from '../src/automation-bridge.mjs'
import { APP_URL, assertSender } from '../src/security.mjs'

const draft = (overrides = {}) => ({
  nodeId: 'comp-1', label: 'React', componentId: 'comp-1',
  componentName: 'Button', source: 'src/Button.tsx', snippet: 'export const Button = () => null',
  documentRevision: 4, ...overrides,
})

async function temporaryStore(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-code-connect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'code-connect-v1.json')
  return { dir, file, host: createCodeConnectHost({ storePath: file, ...options }) }
}

class MemorySocket extends EventEmitter {
  destroyed = false
  writableLength = 0
  setTimeout() {}
  write(value) { this.emit('reply', JSON.parse(value)); return true }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close') } }
  end() { this.destroy() }
}

const editorMethods = [
  { name: 'document.get', description: 'Read', inputSchema: {}, mutates: false },
  { name: 'node.create', description: 'Write', inputSchema: {}, mutates: true },
]
const editor = { documentId: 'doc-one', session: 3, name: 'Selected design', methods: editorMethods }
const caps = { capabilities: { version: 1, methods: editorMethods, limits: {}, unsupported: [] }, documentId: editor.documentId, session: editor.session, revision: 7 }

function bridgeFixture(t, { scope = 'read', host, ...options } = {}) {
  const calls = [], journal = []
  const bridge = new LocalAutomationBridge({
    dispatch: async payload => { calls.push(payload); return payload.kind === 'capabilities' ? caps : { ok: true, result: payload.request } },
    codeConnectHost: host,
    onAudit: value => journal.push(value),
    ...options,
  })
  bridge.setEditor(editor)
  const state = { scope, token: 'a'.repeat(64), sessionId: randomUUID(), editor: bridge.editor, sockets: new Set(), pending: new Set(), server: { close: cb => cb() } }
  bridge.active = state
  t.after(() => bridge.close())
  const socket = new MemorySocket()
  const waiters = new Map()
  socket.on('reply', value => { waiters.get(value.id)?.(value); waiters.delete(value.id) })
  bridge.accept(state, socket)
  let id = 0
  const send = (method, params) => {
    const requestId = `request-${++id}`
    const reply = new Promise(resolve => waiters.set(requestId, resolve))
    socket.emit('data', Buffer.from(`${JSON.stringify({ id: requestId, method, params })}\n`))
    return reply
  }
  const auth = () => send('capabilities', { protocolVersion: 1, sessionId: state.sessionId, token: state.token })
  const execute = (method, params, expectedRevision = 7) => send('execute', {
    method, params, documentId: editor.documentId, session: editor.session, expectedRevision,
  })
  return { bridge, state, send, auth, execute, calls, journal }
}

test('persistent host store validates, saves atomically with 0600, reloads after restart, and removes', async t => {
  const { file, host } = await temporaryStore(t)
  const added = await host.save('doc-1', draft())
  assert.equal(added.ok, true)
  assert.equal(added.created, true)
  assert.equal(added.mapping.nodeId, 'comp-1')
  assert.equal(added.mapping.componentId, 'comp-1')
  assert.equal(added.mapping.confirmed, false)
  assert.equal(added.mapping.confirmedRevision, null)
  assert.equal(added.mapping.documentRevision, 4)
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  const parsed = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(parsed.version, 1)
  assert.deepEqual(parsed.documents['doc-1'].mappings.map(mapping => mapping.label), ['React'])

  const reloaded = createCodeConnectHost({ storePath: file })
  const listed = await reloaded.list('doc-1')
  assert.equal(listed.ok, true)
  assert.equal(listed.mappings.length, 1)
  assert.equal(listed.mappings[0].source, 'src/Button.tsx')
  assert.deepEqual(await reloaded.list('doc-2'), { ok: true, mappings: [], catalogRevision: 0 })

  const unchanged = await reloaded.save('doc-1', draft())
  assert.equal(unchanged.ok, true)
  assert.equal(unchanged.unchanged, true)
  assert.equal(unchanged.created, false)
  const confirmed = await reloaded.save('doc-1', draft({ confirmed: true, confirmedRevision: 4 }))
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.mapping.confirmed, true)
  assert.equal(confirmed.mapping.confirmedRevision, 4)
  const refreshed = await reloaded.save('doc-1', draft({ documentRevision: 5 }))
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.refreshed, true)
  assert.equal(refreshed.mapping.documentRevision, 5)
  assert.equal(refreshed.mapping.confirmed, false)
  assert.equal(refreshed.mapping.confirmedRevision, null)

  const conflict = await reloaded.save('doc-1', draft({ source: 'src/Other.tsx', documentRevision: 5 }))
  assert.deepEqual(conflict, { ok: false, code: 'mapping_conflict', field: 'label' })
  const replaced = await reloaded.save('doc-1', draft({ source: 'src/Other.tsx', documentRevision: 5, replace: true }))
  assert.equal(replaced.ok, true)
  assert.equal(replaced.mapping.source, 'src/Other.tsx')

  const originalKey = 'comp-1\u0000React'
  const moved = await reloaded.save('doc-1', draft({ label: 'Vue', source: 'src/Other.tsx', documentRevision: 5, originalKey }))
  assert.equal(moved.ok, true)
  assert.equal(moved.created, false)
  const afterMove = await reloaded.list('doc-1')
  assert.deepEqual(afterMove.mappings.map(mapping => mapping.label), ['Vue'])
  assert.equal(afterMove.mappings[0].source, 'src/Other.tsx')

  await Promise.all([
    reloaded.save('doc-1', draft({ nodeId: 'comp-2', componentId: 'comp-2', label: 'React', documentRevision: 5 })),
    reloaded.save('doc-1', draft({ nodeId: 'comp-3', componentId: 'comp-3', label: 'React', documentRevision: 5 })),
  ])
  assert.equal((await reloaded.list('doc-1')).mappings.length, 3)
  assert.deepEqual(await reloaded.remove('doc-1', { nodeId: 'comp-1', label: 'Vue' }), { ok: true, removed: true })
  assert.deepEqual(await reloaded.remove('doc-1', { nodeId: 'comp-1', label: 'Vue' }), { ok: true, removed: false })
  const restarted = createCodeConnectHost({ storePath: file })
  assert.equal((await restarted.list('doc-1')).mappings.length, 2)
})

test('host store fails closed on malformed or corrupt files without overwriting them', async t => {
  const { file, host } = await temporaryStore(t)
  await host.save('doc-1', draft())
  const valid = await readFile(file, 'utf8')
  await writeFile(file, '{"version":1,')
  await assert.rejects(() => createCodeConnectHost({ storePath: file }).list('doc-1'), error =>
    error.code === 'CODE_CONNECT_STORE_CORRUPT' && !error.message.includes(file))
  await assert.rejects(() => createCodeConnectHost({ storePath: file }).save('doc-1', draft({ label: 'Vue' })), error =>
    error.code === 'CODE_CONNECT_STORE_CORRUPT')
  assert.equal(await readFile(file, 'utf8'), '{"version":1,')

  await writeFile(file, JSON.stringify({ version: 1, documents: { 'doc-1': { catalogRevision: 1, mappings: [{ bogus: true }] } } }))
  await assert.rejects(() => createCodeConnectHost({ storePath: file }).list('doc-1'), error => error.code === 'CODE_CONNECT_STORE_CORRUPT')
  await writeFile(file, JSON.stringify({ version: 2, documents: {} }))
  await assert.rejects(() => createCodeConnectHost({ storePath: file }).list('doc-1'), error => error.code === 'CODE_CONNECT_STORE_CORRUPT')
  await writeFile(file, JSON.stringify({ version: 1, documents: { 'doc-1': { catalogRevision: 1, mappings: [] }, 'doc-2': { catalogRevision: 0, mappings: [] } } }))
  await assert.rejects(() => createCodeConnectHost({ storePath: file, limits: { maxDocuments: 1 } }).list('doc-1'), error => error.code === 'CODE_CONNECT_STORE_CORRUPT')

  await writeFile(file, valid)
  assert.equal((await createCodeConnectHost({ storePath: file }).list('doc-1')).mappings.length, 1)
  await writeFile(file, 'x'.repeat(600))
  await assert.rejects(() => createCodeConnectHost({ storePath: file, limits: { maxFileBytes: 512 } }).list('doc-1'), error => error.code === 'CODE_CONNECT_STORE_CORRUPT')
})

test('host store enforces field bounds, conflict/replace, document, mapping, and byte limits', async t => {
  const { file, host } = await temporaryStore(t, { limits: { maxMappings: 2, maxDocuments: 1, maxFileBytes: 1024 * 1024 } })
  assert.deepEqual(await host.save('doc-1', draft({ label: '   ' })), { ok: false, code: 'invalid_field', field: 'label' })
  assert.deepEqual(await host.save('doc-1', draft({ source: 'x'.repeat(CODE_CONNECT_STORE_LIMITS.maxSource + 1) })), { ok: false, code: 'invalid_field', field: 'source' })
  assert.deepEqual(await host.save('doc-1', draft({ snippet: 'x'.repeat(CODE_CONNECT_STORE_LIMITS.maxSnippet + 1) })), { ok: false, code: 'invalid_field', field: 'snippet' })
  assert.equal((await host.save('doc-1', draft({ label: 'One' }))).ok, true)
  assert.equal((await host.save('doc-1', draft({ label: 'Two' }))).ok, true)
  assert.deepEqual(await host.save('doc-1', draft({ label: 'Three' })), { ok: false, code: 'limit_reached', field: 'nodeId' })
  assert.equal((await host.save('doc-1', draft({ label: 'One', componentName: 'Renamed', documentRevision: 5, originalKey: 'comp-1\u0000One' }))).ok, true)
  assert.deepEqual(await host.save('doc-2', draft({ nodeId: 'comp-9', componentId: 'comp-9' })), { ok: false, code: 'limit_reached', field: 'nodeId' })
  const originalKey = 'comp-1\u0000One'
  assert.equal((await host.save('doc-1', draft({ label: 'Moved', documentRevision: 5, originalKey }))).ok, true)
  assert.equal((await host.save('doc-1', draft({ label: 'Missing', documentRevision: 5, originalKey: 'comp-1\u0000Missing' }))).ok, false)
  assert.deepEqual(await host.list('bad document'), { ok: false, code: 'invalid_field', field: 'nodeId' })
  await assert.rejects(() => createCodeConnectHost({ storePath: file, limits: { maxFileBytes: 128 } }).list('doc-1'), error => error.code === 'CODE_CONNECT_STORE_CORRUPT')
  assert.ok((await stat(file)).isFile())
})

test('automation bridge advertises codeConnect.list in read scope, write methods only in write scope, and executes in-process', async t => {
  const { file, host } = await temporaryStore(t)
  const read = bridgeFixture(t, { scope: 'read', host })
  const readAuth = await read.auth()
  const readMethods = readAuth.result.capabilities.methods.map(method => method.name)
  assert.ok(readMethods.includes('codeConnect.list'))
  assert.equal(readMethods.includes('codeConnect.save'), false)
  assert.equal(readMethods.includes('codeConnect.remove'), false)
  const listReply = await read.execute('codeConnect.list', {})
  assert.equal(listReply.result.ok, true)
  assert.deepEqual(listReply.result.result.mappings, [])
  const denied = await read.execute('codeConnect.save', draft())
  assert.equal(denied.error.code, 'PERMISSION_DENIED')
  assert.equal(read.calls.filter(call => call.kind === 'execute').length, 0)

  const write = bridgeFixture(t, { scope: 'write', host })
  const writeAuth = await write.auth()
  const writeMethods = writeAuth.result.capabilities.methods.map(method => method.name)
  for (const name of ['codeConnect.list', 'codeConnect.save', 'codeConnect.remove']) assert.ok(writeMethods.includes(name), name)
  const before = write.calls.length
  const saved = await write.execute('codeConnect.save', draft())
  assert.equal(saved.result.ok, true)
  assert.equal(saved.result.result.mapping.label, 'React')
  assert.equal(write.calls.length, before)
  const listed = await write.execute('codeConnect.list', {})
  assert.equal(listed.result.result.mappings.length, 1)
  assert.equal(JSON.stringify(write.journal).includes('src/Button.tsx'), false)
  // The desktop renderer IPC layer and the automation bridge share this host.
  const rendererSaved = await host.saveForRenderer({ documentId: editor.documentId, ...draft({ label: 'Vue' }) })
  assert.equal(rendererSaved.status, 'ok')
  assert.deepEqual((await write.execute('codeConnect.list', {})).result.result.mappings.map(mapping => mapping.label), ['React', 'Vue'])
  assert.equal((await host.listForRenderer({ documentId: editor.documentId })).mappings.length, 2)

  const missingRevision = await write.send('execute', {
    method: 'codeConnect.save', params: draft(), documentId: editor.documentId, session: editor.session,
  })
  assert.equal(missingRevision.error.code, 'REVISION_REQUIRED')
  const stale = await write.send('execute', {
    method: 'codeConnect.save', params: draft(), documentId: editor.documentId, session: editor.session + 1, expectedRevision: 7,
  })
  assert.equal(stale.error.code, 'STALE_SESSION')
  const withPath = await write.execute('codeConnect.save', { ...draft(), path: '/etc/private' })
  assert.equal(withPath.error.code, 'INVALID_PARAMS')
  const tooLong = await write.execute('codeConnect.save', draft({ label: 'x'.repeat(CODE_CONNECT_STORE_LIMITS.maxLabel + 1) }))
  assert.equal(tooLong.error.code, 'INVALID_PARAMS')
  const listWithParams = await write.execute('codeConnect.list', { documentId: 'doc-1' })
  assert.equal(listWithParams.error.code, 'INVALID_PARAMS')

  const removed = await write.execute('codeConnect.remove', { nodeId: 'comp-1', label: 'React' })
  assert.equal(removed.result.result.removed, true)
  assert.equal((await createCodeConnectHost({ storePath: file }).list('doc-one')).mappings.length, 1)
  const removedRenderer = await host.removeForRenderer({ documentId: editor.documentId, nodeId: 'comp-1', label: 'Vue' })
  assert.equal(removedRenderer.removed, true)
  assert.equal((await createCodeConnectHost({ storePath: file }).list('doc-one')).mappings.length, 0)
  const switched = bridgeFixture(t, { scope: 'write', host })
  await switched.auth()
  assert.deepEqual((await switched.execute('codeConnect.list', {})).result.result.mappings, [])
})

test('renderer Code Connect IPC shares the host store, validates sender/params, and never leaks paths', async t => {
  const { file, host } = await temporaryStore(t)
  const handlers = new Map()
  const frame = { url: APP_URL }
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send() {} } }
  const api = registerAutomationBridge({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    getWindow: () => window, assertSender, dialog: {}, clipboard: {},
    codeConnect: { storePath: file },
  })
  t.after(() => api.close())
  const event = { sender: window.webContents, senderFrame: frame }
  const call = (method, value) => handlers.get(`design-desktop:code-connect-${method}`)(event, value)
  assert.throws(() => handlers.get('design-desktop:code-connect-list')({ sender: {}, senderFrame: frame }, { documentId: 'doc-1' }), /Untrusted/)
  assert.equal((await call('list', { documentId: 'doc-1' })).status, 'ok')
  const saved = await call('save', { documentId: 'doc-1', ...draft() })
  assert.equal(saved.status, 'ok')
  assert.equal(saved.mapping.label, 'React')
  assert.equal(saved.created, true)
  const listed = await call('list', { documentId: 'doc-1' })
  assert.equal(listed.status, 'ok')
  assert.equal(listed.mappings.length, 1)
  assert.equal(JSON.stringify(listed).includes(file), false)
  assert.equal((await call('list', { documentId: 'doc-2' })).mappings.length, 0)
  const rejected = await call('save', { documentId: 'doc-1', ...draft({ label: 'Vue' }), path: '/private/secret' })
  assert.equal(rejected.status, 'error')
  assert.equal(rejected.code, 'INVALID_PARAMS')
  assert.equal(JSON.stringify(rejected).includes('/private/secret'), false)
  const removed = await call('remove', { documentId: 'doc-1', nodeId: 'comp-1', label: 'React' })
  assert.equal(removed.status, 'ok')
  assert.equal(removed.removed, true)
  assert.equal((await call('list', { documentId: 'doc-1' })).mappings.length, 0)
  assert.equal((await host.list('doc-1')).mappings.length, 0)

  await writeFile(file, '{not-json')
  const corruptHandlers = new Map()
  const corruptApi = registerAutomationBridge({
    ipcMain: { handle: (name, callback) => corruptHandlers.set(name, callback) },
    getWindow: () => window, assertSender, dialog: {}, clipboard: {},
    codeConnect: { storePath: file },
  })
  t.after(() => corruptApi.close())
  const corrupt = await corruptHandlers.get('design-desktop:code-connect-list')(event, { documentId: 'doc-1' })
  assert.equal(corrupt.status, 'error')
  assert.equal(corrupt.code, 'CODE_CONNECT_STORE_CORRUPT')
  assert.equal(JSON.stringify(corrupt).includes(file), false)
})

test('#7601 reserved document identifiers stay separate across restarts and obey limits', async t => {
  const {file,host}=await temporaryStore(t,{limits:{maxDocuments:3}})
  for (const id of ['__proto__','constructor','toString']) {
    assert.deepEqual((await host.list(id)).mappings,[])
    assert.equal((await host.save(id,draft())).created,true)
  }
  assert.equal((await host.save('other',draft())).code,'limit_reached')
  const second=createCodeConnectHost({storePath:file})
  for (const id of ['__proto__','constructor','toString'])
    assert.equal((await second.list(id)).mappings[0].documentId,id)
  assert.deepEqual((await second.list('mappings')).mappings,[])
})

test('#7601 distinct hosts see replacements and serialize updates without losing an earlier mapping', async t => {
  const {file,host}=await temporaryStore(t)
  const peer=createCodeConnectHost({storePath:file})
  const add=(h,label)=>h.save('a',draft({label}))
  await add(host,'One')
  await host.list('a')
  await add(peer,'Two')
  assert.equal((await host.list('a')).mappings.length,2)
  const list=await Promise.all([add(host,'Three'),add(peer,'Four'),host.list('a')])
  assert.equal(list[2].mappings.length,4)
  assert.equal((await createCodeConnectHost({storePath:file}).list('a')).mappings.length,4)
})

test('#7601 refresh confirmation is revision bound and execute propagates mapping conflicts', async t => {
  const {host}=await temporaryStore(t)
  await host.save('a',draft())
  const confirmed=await host.save('a',draft({documentRevision:5,confirmed:true,confirmedRevision:5}))
  assert.equal(confirmed.mapping.confirmed,true)
  assert.equal(confirmed.mapping.confirmedRevision,5)
  const stale=await host.save('a',draft({documentRevision:6,confirmed:true,confirmedRevision:5}))
  assert.equal(stale.mapping.confirmed,false)
  assert.equal(stale.mapping.confirmedRevision,null)
  const bad=await host.execute({scope:'write',documentId:'a',session:7,deadline:Date.now()+5000,request:{
    method:'codeConnect.save',documentId:'a',session:7,expectedRevision:6,params:draft({source:'different.tsx'}),
  }})
  assert.equal(bad.ok,false)
  assert.equal(bad.result.code,'mapping_conflict')
})

test('mapping writes respect the same component and document limits as a fresh reader', async t => {
  const { file, host } = await temporaryStore(t, { limits: { maxDocumentId: 5 } })
  assert.equal((await host.save('doc-1', draft())).ok, true)
  const before = await readFile(file)
  assert.equal((await host.save('doc-1', draft({ nodeId: 'other', componentId: 'bad\0id' }))).ok, false)
  assert.equal((await host.save('long-doc', draft())).ok, false)
  assert.deepEqual(await readFile(file), before)
  const reader = createCodeConnectHost({ storePath: file, limits: { maxDocumentId: 5 } })
  assert.equal((await reader.list('doc-1')).mappings.length, 1)
})

test('only finite positive and narrowing Code Connect store budgets are accepted', () => {
  for (const maxMappings of [NaN, Infinity, -1, 0, 1.5, 2001]) {
    assert.throws(() => createCodeConnectHost({ limits: { maxMappings } }), TypeError)
  }
  assert.throws(() => createCodeConnectHost({ limits: { maxFileBytes: NaN } }), TypeError)
})
