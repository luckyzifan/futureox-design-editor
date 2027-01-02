// Regression tests for #2643: desktop close watchdog, multi-window profile seeding
// & graceful child quit, futureox-design: deep links, windowless macOS Cmd+O filters,
// English drag-and-drop fallback error code, and native menu shortcut hijacks.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile, mkdtemp, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { buildSketchMenus, buildTrailingMenus } from '../src/application-menu.mjs'
import { DEEP_LINK_SCHEME, deepLinksFromArgv, parseDeepLinkUrl } from '../src/deep-link.mjs'
import { LOCAL_PEER_LIFECYCLE_CHANNEL, localWindowLaunchArguments, mergePeerWindows, parsePeerLifecycleMessage, requestPeerChildrenQuit, sanitizeHostSourceTransfer, sanitizeInitialSourceBinding, sanitizePeerMergeDocuments, sanitizeRendererSourceReference } from '../src/local-peer-lifecycle.mjs'
import { encodeInitialSourceBinding, resolveRendererSourceTransfer } from '../src/local-peer-merge.mjs'
import { createLocalWindowProfile, seedLocalWindowProfile } from '../src/local-window-profile.mjs'

async function startDesktopHost({ platform = 'darwin', argvExtra = [], prepare } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-host-2643-')))
  const key = `__formaHost2643_${randomUUID()}`
  const state = {
    root,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    openCalls: [],
    openReplies: [],
    prompts: [],
    messages: [{ response: 1 }],
    timers: [],
    sent: [],
    windows: [],
    children: [],
    spawnArgs: [],
    protocolClients: [],
    quitCalls: 0,
    stopCalls: 0,
    closeCalls: 0,
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: { appendSwitch() {}, getSwitchValue() { return '' } },
    disableHardwareAcceleration() {},
    setName() {},
    setAppUserModelId() {},
    setUserTasks() {},
    setAsDefaultProtocolClient(scheme) { state.protocolClients.push(scheme); return true },
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    addRecentDocument() {},
    quit() { state.quitCalls++ },
    relaunch() {},
    exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.webContents = new EventEmitter()
      Object.assign(this.webContents, {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        reload() { state.reloadCalls = (state.reloadCalls ?? 0) + 1 },
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    setDocumentEdited() {}
    setBackgroundColor() {}
    setTitle() {}
    getBounds() { return this.bounds }
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return [this.options.minWidth, this.options.minHeight] }
    setMinimumSize() {}
    setBounds(value) { this.bounds = value }
    isMaximized() { return false }
    isFullScreen() { return false }
    isMinimized() { return false }
    restore() {}
    focus() {}
    show() {}
    async loadURL(url) {
      this.webContents.mainFrame.url = url
      this.emit('ready-to-show')
      ready()
    }
    close() {
      state.closeCalls++
      this.emit('close', { preventDefault() {} })
    }
  }
  const isolated = new EventEmitter()
  Object.assign(isolated, {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    flushStorageData() { state.flushedStorage = true; return Promise.resolve() },
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  })
  const dialog = {
    async showOpenDialog(winOrOptions, maybeOptions) {
      const options = maybeOptions ?? winOrOptions
      state.openCalls.push(options)
      return state.openReplies.shift() || { canceled: true, filePaths: [] }
    },
    async showSaveDialog() { return { canceled: true } },
    async showMessageBox(_w, prompt = _w) {
      state.prompts.push(prompt)
      return state.messages.shift() || { response: prompt.cancelId }
    },
  }
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 25, width: 1440, height: 900 } }],
    getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1440, height: 900 } }),
    getDisplayMatching: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1440, height: 900 } }),
  })
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseHighContrastColors: false })
  state.electron = {
    app,
    screen,
    nativeTheme,
    BrowserWindow: Window,
    dialog,
    ipcMain: {
      handle: (name, fn) => state.handlers.set(name, fn),
      on: (name, fn) => state.listeners.set(name, fn),
    },
    Menu: { buildFromTemplate: v => v, setApplicationMenu(v) { state.menu = v } },
    protocol: { registerSchemesAsPrivileged() {} },
    session: { fromPartition: () => isolated },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) },
    ClipboardItem: class {},
    powerMonitor: new EventEmitter(),
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' },
    shell: { showItemInFolder() {} },
    utilityProcess: { fork() { const c = new EventEmitter(); c.postMessage = () => {}; c.kill = () => {}; return c } },
    clipboard: { read: async () => [], write: async () => {} },
  }
  state.Sidecar = class {
    async stop() { state.stopCalls++; return true }
    async request(method, params = {}) {
      if (method === 'health') return { protocolVersion: 1, maxDocumentBytes: DOCUMENT_BYTE_LIMIT, documentTransferVersion: 1, documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES } }
      if (method === 'workspace.open') return { id: params.id }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'workspace.leave') return {}
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      return {}
    }
  }
  state.spawn = (execPath, args, options) => {
    const child = new EventEmitter()
    child.pid = 40000 + state.children.length
    child.exitCode = null
    child.signalCode = null
    child.connected = true
    child.sent = []
    child.send = (msg, cb) => { child.sent.push(msg); cb?.() }
    child.unref = () => {}
    state.spawnArgs.push({ execPath, args, options })
    state.children.push(child)
    setImmediate(() => child.emit('spawn'))
    return child
  }
  globalThis[key] = state
  const src = new URL('../src/main.mjs', import.meta.url)
  let source = await readFile(src, 'utf8')
  source = source.replace(
    /import (\{ app, BrowserWindow, [^}\n]+\}) from 'electron'/,
    `const $1 = globalThis[${JSON.stringify(key)}].electron`,
  )
  source = source.replace("import { spawn } from 'node:child_process'", `const { spawn } = globalThis[${JSON.stringify(key)}]`)
  source = source.replace("import { Sidecar } from './sidecar.mjs'", `const { Sidecar } = globalThis[${JSON.stringify(key)}]`)
  source = source.replaceAll('process.platform', `globalThis[${JSON.stringify(key)}].platform`)
  source = source.replace(
    'const here = path.dirname(fileURLToPath(import.meta.url))',
    `const here = ${JSON.stringify(path.dirname(fileURLToPath(src)))}`,
  )
  source = source.replace(/from (['"])(\.\/[^'"]+)\1/g, (_m, _q, rel) =>
    `from ${JSON.stringify(new URL(`../src/${rel.slice(2)}`, import.meta.url).href)}`)
  source = source.replaceAll('fileURLToPath(import.meta.url)', JSON.stringify(fileURLToPath(src)))
  source =
    `const setTimeout = (callback, ms) => { globalThis[${JSON.stringify(key)}].timers.push({ callback, ms }); return globalThis[${JSON.stringify(key)}].timers.length }; const clearTimeout = () => {};\n` +
    source

  const prevArgv = process.argv
  if (argvExtra.length) process.argv = [...prevArgv, ...argvExtra]
  if (prepare) await prepare(root)
  try {
    await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  } finally {
    process.argv = prevArgv
  }
  await loaded
  state.invoke = (name, value, event) =>
    state.handlers.get(`design-desktop:${name}`)(
      event || { sender: state.window.webContents, senderFrame: state.window.webContents.mainFrame },
      value,
    )
  await state.invoke('renderer-ready')
  state.prompts.length = 0
  state.dispose = async () => {
    for (const child of state.children) {
      if (child.exitCode === null) { child.exitCode = 0; child.connected = false; child.emit('exit', 0) }
    }
    if (!state.window.destroyed) { state.window.destroyed = true; state.window.emit('closed') }
    app.emit('before-quit', { preventDefault() {} })
    const deadline = Date.now() + 2000
    while (!state.quitCalls && Date.now() < deadline) await new Promise(r => setImmediate(r))
    delete globalThis[key]
    await rm(root, { recursive: true, force: true })
  }
  state.waitFor = async predicate => {
    const deadline = Date.now() + 2000
    while (!predicate() && Date.now() < deadline) await new Promise(r => setImmediate(r))
    assert.ok(predicate(), 'Timed out waiting for desktop host condition')
  }
  return state
}

test('#2643.2: close-acknowledge pauses 20s closeFallback watchdog during save confirmation, while hangs trigger fallback and crashes offer recovery', async () => {
  const state = await startDesktopHost()
  try {
    // 1. Renderer acknowledges awaiting user save confirmation -> firing 20s timer MUST NOT show unresponsive dialog
    state.window.close()
    const requestId = state.sent.findLast(([ch]) => ch === 'design-desktop:close-request')[1].requestId
    const closeTimer = state.timers.findLast(t => t.ms === 20_000)
    assert.ok(closeTimer, 'expected 20s watchdog timer')

    assert.deepEqual(await state.invoke('close-acknowledge', { requestId, state: 'awaiting-user' }), { accepted: true })
    await closeTimer.callback()
    assert.equal(state.prompts.length, 0, 'watchdog must stay silent while awaiting user save confirmation')

    // User clicks Cancel inside the in-app save dialog -> accepted cleanly
    assert.deepEqual(await state.invoke('close-response', { requestId, allow: false }), { accepted: true })

    // 2. Without close-acknowledge, a genuinely unresponsive renderer STILL fires closeFallback after 20s
    state.window.close()
    const unackedTimer = state.timers.findLast(t => t.ms === 20_000)
    state.messages.push({ response: 0 }) // Keep open
    await unackedTimer.callback()
    assert.equal(state.prompts.length, 1)

    // 3. Renderer crashes after close-acknowledge -> offer recovery immediately and retire the save watchdog
    state.prompts.length = 0
    state.window.close()
    const crashReqId = state.sent.findLast(([ch]) => ch === 'design-desktop:close-request')[1].requestId
    assert.deepEqual(await state.invoke('close-acknowledge', { requestId: crashReqId, state: 'saving' }), { accepted: true })
    const saveTimer = state.timers.at(-1)
    assert.ok(saveTimer.ms > 20_000)
    state.messages.push({ response: 0 })
    state.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    assert.equal(state.prompts.length, 1)
    await state.waitFor(() => state.reloadCalls === 1)
    await saveTimer.callback()
    assert.equal(state.prompts.length, 1)
    assert.equal(state.closeCalls, 3)
  } finally {
    await state.dispose()
  }
})

test('#2643.3: seedLocalWindowProfile copies locale, window state, and Local Storage while skipping LOCK and symlinks', t => {
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'forma-seed-2643-')))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const primary = path.join(scratch, 'primary')
  const workspace = path.join(scratch, 'workspace')
  const secret = path.join(scratch, 'secret.txt')
  mkdirSync(path.join(primary, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb'), { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(secret, 'do-not-copy')
  writeFileSync(path.join(primary, 'interface-locale.txt'), 'en')
  writeFileSync(path.join(primary, 'window-state-v1.json'), JSON.stringify({ version: 1, layout: 'sketch' }))
  writeFileSync(path.join(primary, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb', 'CURRENT'), 'MANIFEST-000001\n')
  writeFileSync(path.join(primary, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb', 'LOCK'), '')
  symlinkSync(secret, path.join(primary, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb', 'evil-link'))

  const { profile } = createLocalWindowProfile(workspace)
  const seeded = seedLocalWindowProfile(primary, profile)
  assert.equal(seeded.copied, 3)
  assert.equal(readFileSync(path.join(profile, 'interface-locale.txt'), 'utf8'), 'en')
  assert.equal(JSON.parse(readFileSync(path.join(profile, 'window-state-v1.json'), 'utf8')).layout, 'sketch')
  assert.equal(readFileSync(path.join(profile, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb', 'CURRENT'), 'utf8'), 'MANIFEST-000001\n')
  assert.equal(existsSync(path.join(profile, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb', 'LOCK')), false)
  assert.equal(existsSync(path.join(profile, 'Partitions', 'forma-desktop', 'Local Storage', 'leveldb', 'evil-link')), false)
})

test('#2643.3: live-new-window forwards FORMA_LOCAL_PRIMARY_PROFILE, and app quit asks dirty children cleanly without force-killing', async () => {
  const state = await startDesktopHost({ platform: 'win32' })
  try {
    const docId = '10000000-0000-4000-8000-000000000001'
    const opened = await state.invoke('live-new-window', { id: docId })
    assert.equal(opened.status, 'ok')
    assert.equal(state.flushedStorage, true)
    assert.equal(state.spawnArgs.at(-1).options.env.FORMA_LOCAL_PRIMARY_PROFILE, state.root)

    const child = state.children[0]
    assert.ok(child)

    // Press Quit while child window has unsaved changes -> child receives quit-request, replies quit-cancelled -> quit aborts cleanly!
    const closeCallsBefore = state.closeCalls
    state.electron.app.emit('before-quit', { preventDefault() {} })
    await state.waitFor(() => child.sent.some(m => m?.channel === LOCAL_PEER_LIFECYCLE_CHANNEL && m.type === 'quit-request'))
    const quitReq = child.sent.find(m => m.type === 'quit-request')
    child.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-cancelled', requestId: quitReq.requestId })
    await new Promise(r => setImmediate(r))
    assert.equal(state.closeCalls, closeCallsBefore, 'cancelled child quit must not close primary window')
    assert.equal(state.quitCalls, 0)

    // Press Quit again -> child saves and exits cleanly -> primary now closes cleanly
    state.electron.app.emit('before-quit', { preventDefault() {} })
    await state.waitFor(() => child.sent.filter(m => m.type === 'quit-request').length === 2)
    child.exitCode = 0
    child.connected = false
    child.emit('exit', 0)
    await state.waitFor(() => state.closeCalls === closeCallsBefore + 1)
  } finally {
    await state.dispose()
  }
})

test('#2643.3: requestPeerChildrenQuit handles multiple children exiting cleanly', async () => {
  const makeChild = () => Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, connected: true, sent: [],
    send(msg, cb) { this.sent.push(msg); cb?.() },
  })
  const a = makeChild(), b = makeChild()
  const pending = requestPeerChildrenQuit([a, b], { requestId: 'req-1' })
  assert.equal(a.sent[0].type, 'quit-request')
  assert.equal(b.sent[0].type, 'quit-request')
  a.exitCode = 0; a.connected = false; a.emit('exit', 0)
  b.exitCode = 0; b.connected = false; b.emit('exit', 0)
  assert.deepEqual(await pending, { ok: true, cancelled: false, asked: 2 })
})

test('#5975 requestPeerChildrenQuit does not commit clean siblings before a dirty peer cancels or approves', async () => {
  const makeChild = () => Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, connected: true, sent: [],
    send(msg, cb) { this.sent.push(msg); cb?.() },
  })
  const clean = makeChild(), dirty = makeChild()
  const cancelled = requestPeerChildrenQuit([clean, dirty], { requestId: 'req-cancel' })
  const requestId = clean.sent[0].requestId
  assert.equal(requestId, 'req-cancel')
  assert.equal(dirty.sent[0].type, 'quit-request')
  clean.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-ready', requestId })
  assert.equal(clean.sent.some(message => message.type === 'quit-commit'), false)
  dirty.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-cancelled', requestId })
  assert.deepEqual(await cancelled, { ok: false, cancelled: true, asked: 2 })
  assert.equal(clean.sent.some(message => message.type === 'quit-commit'), false)
  assert.equal(clean.sent.some(message => message.type === 'quit-abort'), true)

  const clean2 = makeChild(), dirty2 = makeChild()
  const approved = requestPeerChildrenQuit([clean2, dirty2], { requestId: 'req-commit' })
  clean2.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-ready', requestId: 'req-commit' })
  assert.equal(clean2.sent.some(message => message.type === 'quit-commit'), false)
  dirty2.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-ready', requestId: 'req-commit' })
  assert.equal(clean2.sent.some(message => message.type === 'quit-commit'), true)
  assert.equal(dirty2.sent.some(message => message.type === 'quit-commit'), true)
  for (const child of [clean2, dirty2]) { child.exitCode = 0; child.connected = false; child.emit('exit', 0) }
  assert.deepEqual(await approved, { ok: true, cancelled: false, asked: 2 })
})

test('#5975 live-new-window forwards trusted host render policy flags and rejects cpu-only GPU bits', async () => {
  assert.deepEqual(localWindowLaunchArguments({
    packaged: false, appPath: '/app', peerId: 'peer-1', cpuOnly: true,
    hdrDisplay: true, displayDither: true, imageMips: true, imageAtlas: true,
  }), ['/app', '--local-peer=peer-1', '--core-cpu-only'])
  assert.deepEqual(localWindowLaunchArguments({
    packaged: true, appPath: '/ignored', peerId: 'peer-2', cpuOnly: false,
    hdrDisplay: true, displayDither: true, imageMips: true, imageAtlas: true,
  }), [
    '--local-peer=peer-2', '--desktop-hdr-display', '--desktop-display-dither',
    '--desktop-image-mips', '--desktop-image-atlas',
  ])

  const cpuOnly = await startDesktopHost({ argvExtra: ['--core-cpu-only'] })
  try {
    const docId = '10000000-0000-4000-8000-000000000011'
    assert.equal((await cpuOnly.invoke('live-new-window', { id: docId })).status, 'ok')
    const args = cpuOnly.spawnArgs.at(-1).args
    assert.ok(args.includes('--core-cpu-only'))
    assert.equal(args.includes('--desktop-hdr-display'), false)
    assert.equal(args.includes('--desktop-display-dither'), false)
  } finally { await cpuOnly.dispose() }

  const policy = await startDesktopHost({ argvExtra: ['--desktop-hdr-display', '--desktop-display-dither'] })
  try {
    const docId = '10000000-0000-4000-8000-000000000012'
    assert.equal((await policy.invoke('live-new-window', { id: docId })).status, 'ok')
    const args = policy.spawnArgs.at(-1).args
    assert.equal(args.filter(value => value === '--desktop-hdr-display').length, 1)
    assert.equal(args.filter(value => value === '--desktop-display-dither').length, 1)
    assert.equal(args.includes('--core-cpu-only'), false)
  } finally { await policy.dispose() }
})

test('#5975 parent quit keeps clean child windows open until every child approves', async () => {
  const state = await startDesktopHost({ platform: 'win32' })
  try {
    const docA = '10000000-0000-4000-8000-000000000021'
    const docB = '10000000-0000-4000-8000-000000000022'
    assert.equal((await state.invoke('live-new-window', { id: docA })).status, 'ok')
    assert.equal((await state.invoke('live-new-window', { id: docB })).status, 'ok')
    const [clean, dirty] = state.children
    const closeCalls = state.closeCalls
    state.electron.app.emit('before-quit', { preventDefault() {} })
    await state.waitFor(() => clean.sent.some(m => m.type === 'quit-request') && dirty.sent.some(m => m.type === 'quit-request'))
    const requestId = clean.sent.find(m => m.type === 'quit-request').requestId
    clean.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-ready', requestId })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clean.sent.some(m => m.type === 'quit-commit'), false)
    dirty.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-cancelled', requestId })
    await state.waitFor(() => clean.sent.some(m => m.type === 'quit-abort'))
    assert.equal(clean.sent.some(m => m.type === 'quit-commit'), false)
    assert.equal(state.closeCalls, closeCalls)
    assert.equal(state.quitCalls, 0)
  } finally { await state.dispose() }
})

test('#5975 cancelling a close flushes queued and duplicate deep links without a permanent dedupe short-circuit', async () => {
  const state = await startDesktopHost({ platform: 'darwin' })
  try {
    const docId = '11111111-2222-4333-8444-555555555555'
    const url = `futureox-design:${docId}?node-id=layer-42`
    state.sent = []
    state.window.close()
    const requestId = state.sent.findLast(([channel]) => channel === 'design-desktop:close-request')[1].requestId
    state.electron.app.emit('open-url', { preventDefault() {} }, url)
    state.electron.app.emit('open-url', { preventDefault() {} }, url)
    assert.equal(state.sent.filter(([channel]) => channel === 'design-desktop:deep-link').length, 0)
    assert.deepEqual(await state.invoke('close-response', { requestId, allow: false }), { accepted: true })
    await state.waitFor(() => state.sent.filter(([channel]) => channel === 'design-desktop:deep-link').length === 1)
    assert.deepEqual(state.sent.filter(([channel]) => channel === 'design-desktop:deep-link'), [
      ['design-desktop:deep-link', { documentId: docId, nodeId: 'layer-42' }],
    ])
    state.electron.app.emit('open-url', { preventDefault() {} }, url)
    await state.waitFor(() => state.sent.filter(([channel]) => channel === 'design-desktop:deep-link').length === 2)
  } finally { await state.dispose() }
})

test('#2643.4: futureox-design: deep link parser, Info.plist URL scheme, open-url delivery, windowless Cmd+O filters, and English drag-drop error code', async () => {
  // 1. Strict parser admits valid Copy Link URLs and rejects invalid/hostile inputs
  const docId = '11111111-2222-4333-8444-555555555555'
  assert.deepEqual(parseDeepLinkUrl(`futureox-design:${docId}?node-id=node_1-2:3`), { documentId: docId, nodeId: 'node_1-2:3' })
  assert.deepEqual(parseDeepLinkUrl(`futureox-design://${docId}?node-id=abc`), { documentId: docId, nodeId: 'abc' })
  assert.deepEqual(parseDeepLinkUrl(`futureox-design:${docId}`), { documentId: docId })
  for (const bad of [
    'https://example.com',
    'futureox-design:not-a-uuid?node-id=1',
    `futureox-design:${docId}?node-id=../etc/passwd`,
    `futureox-design:${docId}?node-id=abc&extra=1`,
    `futureox-design:${docId}?path=/etc/passwd`,
  ]) {
    assert.equal(parseDeepLinkUrl(bad), null, `must reject ${bad}`)
  }
  assert.equal(deepLinksFromArgv(['--flag', `futureox-design:${docId}?node-id=n1`]).length, 1)

  // 2. package.mjs registers CFBundleURLTypes for futureox-design
  const packageSource = readFileSync(new URL('../scripts/package.mjs', import.meta.url), 'utf8')
  assert.match(packageSource, /CFBundleURLTypes[\s\S]*CFBundleURLSchemes:\s*\['futureox-design'\]/)

  // 3. main.mjs registers protocol client, delivers open-url deep links, and uses multi-format filters for windowless Cmd+O
  const state = await startDesktopHost({ platform: 'darwin' })
  try {
    assert.ok(state.protocolClients.includes(DEEP_LINK_SCHEME))
    state.electron.app.emit('open-url', { preventDefault() {} }, `futureox-design:${docId}?node-id=layer-42`)
    await state.waitFor(() => state.sent.some(([ch]) => ch === 'design-desktop:deep-link'))
    assert.deepEqual(state.sent.findLast(([ch]) => ch === 'design-desktop:deep-link'), [
      'design-desktop:deep-link',
      { documentId: docId, nodeId: 'layer-42' },
    ])

    // Close window on macOS (windowless state), then trigger File -> Open…
    state.window.close()
    const closeReq = state.sent.findLast(([ch]) => ch === 'design-desktop:close-request')[1].requestId
    await state.invoke('close-response', { requestId: closeReq, allow: true })
    state.window.destroyed = true
    state.window.emit('closed')

    const fileMenu = state.menu.find(m => m.label === '文件' || m.label === 'File')
    const openItem = fileMenu.submenu.find(i => i.label === '打开…' || i.label === 'Open…')
    assert.ok(openItem)
    await openItem.click()
    await state.waitFor(() => state.openCalls.length > 0)
    const extensions = state.openCalls.at(-1).filters.flatMap(f => f.extensions)
    for (const ext of ['fd', 'fig', 'sketch', 'svg']) {
      assert.ok(extensions.includes(ext), `windowless Cmd+O filter must include .${ext}`)
    }
  } finally {
    await state.dispose()
  }

  // 4. preload.cjs openPickedFile tags pathless rejection with LOCAL_FILE_PATH_UNAVAILABLE in English AND Chinese
  const preloadSource = readFileSync(new URL('../src/preload.cjs', import.meta.url), 'utf8')
  for (const [locale, expectedMsg] of [['en', /Choose a local \.fd file/], ['zh-CN', /请选择本机 \.fd 文件/]]) {
    let api
    const localStorage = { getItem: () => JSON.stringify({ locale }) }
    const ctx = vm.createContext({
      process: { argv: [] },
      localStorage,
      window: { localStorage, addEventListener() {} },
      require: () => ({
        ipcRenderer: Object.assign(new EventEmitter(), { invoke: async () => ({ status: 'ok' }) }),
        contextBridge: { exposeInMainWorld: (_n, v) => { api = v } },
        webUtils: { getPathForFile: () => '' },
      }),
    })
    vm.runInContext(preloadSource, ctx)
    await assert.rejects(api.openPickedFile({}), err => {
      assert.equal(err.code, 'LOCAL_FILE_PATH_UNAVAILABLE')
      assert.match(err.message, expectedMsg)
      return true
    })
  }
})

test('#2643.5: Help -> Run Command… (Cmd+K) and Sketch Arrange -> Group/Group as Frame/Ungroup set registerAccelerator: false', () => {
  const sketchMenus = buildSketchMenus({
    interfaceLocale: 'en',
    sketchPrototypeMenu: {},
    sendCommand: () => {},
  })
  const arrange = sketchMenus.find(m => m.label === 'Arrange').submenu
  for (const label of ['Group', 'Group as Frame', 'Ungroup']) {
    const item = arrange.find(entry => entry.label === label)
    assert.ok(item, `missing ${label}`)
    assert.equal(item.registerAccelerator, false, `${label} must set registerAccelerator: false`)
  }

  for (const mode of ['sketch', 'figma']) {
    const trailing = buildTrailingMenus({
      platform: 'darwin',
      figmaMenu: mode === 'figma',
      sketchMenu: mode === 'sketch',
      viewMenu: { label: 'View', submenu: [] },
      localPlugins: [],
      launchDeclaredPlugin: () => {},
      automationMenu: { label: 'Automation', submenu: [] },
      sendCommand: () => {},
    })
    const help = trailing.find(m => m.label === 'Help').submenu
    const runCommand = help.find(entry => entry.label === 'Run Command…')
    if (mode === 'figma') {
      assert.equal(runCommand.accelerator, 'CmdOrCtrl+K')
      assert.equal(runCommand.registerAccelerator, false, `${mode} Help -> Run Command… must set registerAccelerator: false`)
    } else {
      // #2815: Sketch File -> Command Bar owns CmdOrCtrl+K; Help -> Run Command… omits the duplicate binding.
      assert.equal(runCommand.accelerator, undefined, 'sketch Help -> Run Command… must not duplicate CmdOrCtrl+K')
    }
  }
})


test('#4862 merge lifecycle messages reject malformed tab descriptors and timeouts abort without closing', async () => {
  const docA = '10000000-0000-4000-8000-000000000001'
  const docB = '10000000-0000-4000-8000-000000000002'
  assert.deepEqual(sanitizePeerMergeDocuments([{ id: docA, name: '  Alpha  ' }, { id: docA, name: 'Duplicate' }]), [{ id: docA, name: 'Alpha' }])
  assert.equal(sanitizePeerMergeDocuments([{ id: 'not-a-uuid', name: 'Bad' }]), null)
  assert.equal(sanitizePeerMergeDocuments([{ id: docA, name: 'A', path: '/secret' }]), null)
  assert.equal(sanitizePeerMergeDocuments([{ id: docA, name: '\u0000' }]), null)
  assert.deepEqual(parsePeerLifecycleMessage({
    channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: 'req-1', ok: true,
    documents: [{ id: docA, name: 'Alpha' }, { id: docB, name: 'Beta' }],
  }), {
    channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: 'req-1', ok: true,
    documents: [{ id: docA, name: 'Alpha' }, { id: docB, name: 'Beta' }],
  })
  assert.equal(parsePeerLifecycleMessage({
    channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: 'req-1', ok: true, documents: [{ id: 'bad', name: 'A' }],
  }), null)

  const child = () => Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, connected: true, sent: [],
    send(msg, cb) { this.sent.push(msg); cb?.() },
  })
  const a = child(), b = child()
  const result = await mergePeerWindows([a, b], { requestId: 'req-timeout', timeoutMs: 10 })
  assert.deepEqual(result, { ok: false, cancelled: false, timedOut: true, asked: 2 })
  assert.ok(a.sent.some(m => m.type === 'merge-abort' && m.requestId === 'req-timeout'))
  assert.ok(b.sent.some(m => m.type === 'merge-abort' && m.requestId === 'req-timeout'))
  assert.equal(a.sent.some(m => m.type === 'merge-commit'), false)
})

test('#6156 peer merge and new-window source transfer keep paths host-owned and reject invalid descriptors', () => {
  const docA = '10000000-0000-4000-8000-000000000001'
  const handle = '20000000-0000-4000-8000-000000000001'
  assert.deepEqual(sanitizeRendererSourceReference({ handle, dirty: true, externalChanged: false }), { handle, dirty: true, externalChanged: false })
  assert.equal(sanitizeRendererSourceReference({ handle, dirty: true, path: '/secret/a.fd' }), null)
  assert.equal(sanitizeRendererSourceReference({ handle: '/secret/a.fd', dirty: true }), null)
  const host = { path: '/tmp/design.fd', hash: 'abc', readonly: false, immutable: false, externalLock: false, dirty: true, externalChanged: false }
  assert.deepEqual(sanitizeHostSourceTransfer(host), host)
  assert.equal(sanitizeHostSourceTransfer({ ...host, path: 'relative.fd' }), null)
  assert.equal(sanitizeHostSourceTransfer({ ...host, path: '/tmp/design.txt' }), null)
  assert.deepEqual(sanitizeInitialSourceBinding(encodeInitialSourceBinding(host)), host)
  assert.equal(sanitizeInitialSourceBinding('../bad'), null)
  assert.deepEqual(sanitizePeerMergeDocuments([{ id: docA, name: 'A', source: { handle, dirty: true, externalChanged: false } }]), [
    { id: docA, name: 'A', source: { handle, dirty: true, externalChanged: false } },
  ])
  assert.equal(sanitizePeerMergeDocuments([{ id: docA, name: 'A', source: { handle, dirty: true, path: '/secret' } }]), null)
  const tooMany = Array.from({ length: 65 }, (_, index) => ({ id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name: `Doc ${index}` }))
  assert.equal(sanitizePeerMergeDocuments(tooMany), null)
  const parsed = parsePeerLifecycleMessage({ channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: 'req-source', ok: true, documents: [{ id: docA, name: 'A', source: host }] })
  assert.deepEqual(parsed.documents[0].source, host)
  const lookup = grant => ({ accepted: true, path: host.path, hash: host.hash, readonly: false, immutable: false, externalLock: false, ...grant })
  assert.deepEqual(resolveRendererSourceTransfer({ handle, dirty: true, externalChanged: false }, () => lookup({})), host)
  assert.deepEqual(resolveRendererSourceTransfer({ handle, dirty: true, externalChanged: false }, () => lookup({ readonly: true })), { ...host, readonly: true })
  assert.equal(resolveRendererSourceTransfer({ handle, dirty: true, externalChanged: false }, () => lookup({ readOnly: true })), null)
  assert.equal(resolveRendererSourceTransfer({ handle, dirty: true, externalChanged: false }, () => undefined), null)
})

test('#4862 Window menu detach/merge commands are wired and live merge moves peer tabs atomically', async () => {
  const commands = []
  const trailing = buildTrailingMenus({
    platform: 'darwin',
    figmaMenu: true,
    sketchMenu: false,
    viewMenu: { label: 'View', submenu: [] },
    localPlugins: [],
    launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand: command => commands.push(command),
  })
  const windowMenu = trailing.find(menu => menu.role === 'windowMenu')
  assert.ok(windowMenu)
  windowMenu.submenu.find(item => item.label === 'Move Tab to New Window').click()
  windowMenu.submenu.find(item => item.label === 'Merge All Windows').click()
  assert.deepEqual(commands, ['detach-tab-window', 'merge-all-windows'])

  const state = await startDesktopHost({ platform: 'darwin' })
  try {
    assert.deepEqual(await state.invoke('merge-all-windows'), { status: 'ok', documents: [] })

    const docA = '10000000-0000-4000-8000-000000000001'
    const docB = '10000000-0000-4000-8000-000000000002'
    assert.equal((await state.invoke('live-new-window', { id: docA })).status, 'ok')
    assert.equal((await state.invoke('live-new-window', { id: docB })).status, 'ok')
    const [a, b] = state.children

    const mergedTask = state.invoke('merge-all-windows')
    await state.waitFor(() => a.sent.some(m => m.type === 'merge-request') && b.sent.some(m => m.type === 'merge-request'))
    const requestId = a.sent.find(m => m.type === 'merge-request').requestId
    assert.equal(b.sent.find(m => m.type === 'merge-request').requestId, requestId)

    // One peer ready is not enough: nothing closes or commits until every peer replies.
    a.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId, ok: true, documents: [{ id: docA, name: 'Alpha' }] })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(a.sent.some(m => m.type === 'merge-commit'), false)
    assert.equal(b.sent.some(m => m.type === 'merge-commit'), false)

    b.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId, ok: true, documents: [{ id: docB, name: 'Beta' }] })
    assert.deepEqual(await mergedTask, { status: 'ok', documents: [{ id: docA, name: 'Alpha' }, { id: docB, name: 'Beta' }] })
    assert.ok(a.sent.some(m => m.type === 'merge-commit' && m.requestId === requestId))
    assert.ok(b.sent.some(m => m.type === 'merge-commit' && m.requestId === requestId))
    assert.equal(a.sent.some(m => m.type === 'merge-abort'), false)

    for (const child of [a, b]) {
      child.exitCode = 0
      child.connected = false
      child.emit('exit', 0)
    }

    assert.equal((await state.invoke('live-new-window', { id: docA })).status, 'ok')
    assert.equal((await state.invoke('live-new-window', { id: docB })).status, 'ok')
    const c = state.children[2], d = state.children[3]
    const cancelledTask = state.invoke('merge-all-windows')
    await state.waitFor(() => c.sent.some(m => m.type === 'merge-request') && d.sent.some(m => m.type === 'merge-request'))
    const cancelledRequestId = c.sent.find(m => m.type === 'merge-request').requestId
    c.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: cancelledRequestId, ok: false })
    assert.deepEqual(await cancelledTask, { status: 'cancelled' })
    assert.ok(d.sent.some(m => m.type === 'merge-abort' && m.requestId === cancelledRequestId))
    assert.equal(d.sent.some(m => m.type === 'merge-commit'), false)
  } finally {
    await state.dispose()
  }
})

test('over-budget local storage is skipped atomically while regular preferences still seed', t => {
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'profile-seed-')))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const source = path.join(scratch, 'source'), peer = path.join(scratch, 'peer')
  const part = path.join('Partitions', 'forma-desktop', 'Local Storage')
  const db = path.join(source, part, 'leveldb')
  mkdirSync(db, { recursive: true })
  mkdirSync(peer)
  writeFileSync(path.join(source, 'interface-locale.txt'), 'en')
  for (let i = 0; i < 260; i++) writeFileSync(path.join(db, i + '.ldb'), 'data')
  writeFileSync(path.join(db, 'CURRENT'), 'MANIFEST-000001\n')
  writeFileSync(path.join(db, 'MANIFEST-000001'), 'manifest')
  const result = seedLocalWindowProfile(source, peer)
  assert.equal(result.copied, 1)
  assert.ok(result.skipped > 0)
  assert.equal(existsSync(path.join(peer, part)), false)
  assert.equal(readFileSync(path.join(peer, 'interface-locale.txt'), 'utf8'), 'en')
})
