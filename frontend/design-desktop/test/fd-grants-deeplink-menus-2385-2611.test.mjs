// Regression tests for #2385 and #2611 in Electron desktop host/preload:
// - #2611.3: 10+ simultaneously open .fd tabs keep all accepted file grants valid for source-save
//   without evicting Tab 1, update macOS representedFilename/activeHandle, and release forgotten grants.
// - #2611.2: External .fd modification returns structured source CONFLICT (never overwriting external bytes)
//   and source-open reloads the updated disk snapshot.
// - #2611.4: Figma layout native File menu exposes Save, Duplicate document, Revert to Saved, and Export design copy (.fd)…;
//   macOS open-file queues and serves .sketch and .fig imports cleanly.
// - #2385: Local futureox-design:// page deep links (?page-id=...) parse strictly, reject https:// or unknown query keys,
//   and pass preload validation end-to-end.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { createDeepLinkQueue, deepLinksFromArgv, parseDeepLinkUrl } from '../src/deep-link.mjs'

const sha256 = value => createHash('sha256').update(value).digest('hex')

async function startDesktopHost({ platform = 'darwin' } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-host-2611-')))
  const diskDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-disk-2611-')))
  const key = `__formaHost2611_${randomUUID()}`
  const state = {
    root,
    diskDir,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    sent: [],
    windows: [],
    timers: [],
    representedFiles: [],
    documentEdited: [],
    releasedPaths: [],
    quitCalls: 0,
    stopCalls: 0,
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: { appendSwitch() {}, getSwitchValue() { return '' } },
    setName() {},
    setAppUserModelId() {},
    setUserTasks() {},
    setAsDefaultProtocolClient() { return true },
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    getLocale: () => 'en-US',
    getPreferredSystemLanguages: () => ['en-US'],
    addRecentDocument() {},
    clearRecentDocuments() {},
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
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    setDocumentEdited(flag) { state.documentEdited.push(flag) }
    setRepresentedFilename(filePath) { state.representedFiles.push(filePath) }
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
      this.emit('close', { preventDefault() {} })
    }
  }
  const isolated = new EventEmitter()
  Object.assign(isolated, {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    flushStorageData: () => Promise.resolve(),
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  })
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
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
      async showMessageBox() { return { response: 1 } },
    },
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
      if (method === 'health') {
        return {
          protocolVersion: 1,
          maxDocumentBytes: DOCUMENT_BYTE_LIMIT,
          documentTransferVersion: 1,
          documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES },
        }
      }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'workspace.leave') return {}
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'file.poll') {
        const bytes = await readFile(params.path, 'utf8')
        return { hash: sha256(bytes), changed: true, readonly: false, immutable: false, externalLock: false }
      }
      if (method === 'file.release') {
        state.releasedPaths.push(params.path)
        return {}
      }
      if (method === 'open') {
        const documentJson = await readFile(params.path, 'utf8')
        return {
          path: params.path,
          hash: sha256(documentJson),
          documentJson,
          readonly: false,
          immutable: false,
          externalLock: false,
        }
      }
      if (method === 'save') {
        const currentJson = await readFile(params.path, 'utf8').catch(() => null)
        const currentHash = currentJson === null ? null : sha256(currentJson)
        if (params.expectedHash && currentHash !== params.expectedHash) {
          throw Object.assign(new Error('Disk file changed outside Futureox Design'), { code: 'CONFLICT' })
        }
        const nextJson = typeof params.documentJson === 'string'
          ? params.documentJson
          : JSON.stringify(params.document)
        await writeFile(params.path, nextJson, 'utf8')
        return { path: params.path, hash: sha256(nextJson) }
      }
      return {}
    }
  }
  state.spawn = () => {
    const child = new EventEmitter()
    child.pid = 45000
    child.exitCode = 0
    child.unref = () => {}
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

  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  await loaded
  state.invoke = (name, value) =>
    state.handlers.get(`design-desktop:${name}`)(
      { sender: state.window.webContents, senderFrame: state.window.webContents.mainFrame },
      value,
    )
  await state.invoke('renderer-ready')
  state.dispose = async () => {
    if (!state.window.destroyed) { state.window.destroyed = true; state.window.emit('closed') }
    app.emit('before-quit', { preventDefault() {} })
    const deadline = Date.now() + 2000
    while (!state.quitCalls && Date.now() < deadline) await new Promise(r => setImmediate(r))
    delete globalThis[key]
    await rm(root, { recursive: true, force: true })
    await rm(diskDir, { recursive: true, force: true })
  }
  return state
}

function makeFdJson(id, name, rectX = 10) {
  return JSON.stringify({
    schemaVersion: 2,
    id,
    name,
    pages: [{ id: 'page-1', name: 'Page 1', children: ['rect-1'], background: '#f5f5f5' }],
    nodes: {
      'rect-1': {
        id: 'rect-1',
        kind: 'rectangle',
        name: 'RectA',
        x: rectX,
        y: 20,
        width: 100,
        height: 80,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        blendMode: 'normal',
        fills: [],
        strokes: [],
        effects: [],
        radii: [0, 0, 0, 0],
        smoothing: 0,
        clip: false,
        mask: false,
        children: [],
      },
    },
  })
}

test('#2611.2 & #2611.3: opening 12 .fd tabs never evicts Tab 1 handle, source-save writes Tab 1, external change raises CONFLICT, and forget releases closed tab grants', async () => {
  const state = await startDesktopHost({ platform: 'darwin' })
  try {
    const tabs = []
    for (let i = 0; i < 12; i++) {
      const filePath = path.join(state.diskDir, `g-${i}.fd`)
      const docId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      await writeFile(filePath, makeFdJson(docId, `GDoc${i}`, 10), 'utf8')
      state.electron.app.emit('open-file', { preventDefault() {} }, filePath)
      const opened = await state.invoke('open-pending')
      assert.equal(opened.status, 'ok')
      assert.equal(opened.displayName, `g-${i}.fd`)
      const accepted = await state.invoke('document-accept', { handle: opened.handle })
      assert.deepEqual(accepted, { status: 'ok' })
      tabs.push({ i, filePath, docId, handle: opened.handle })
    }

    // Switch back to Tab 1 (g-0.fd) after 12 .fd tabs are open and save x = 70.
    const tab0 = tabs[0]
    const updatedTab0Json = makeFdJson(tab0.docId, 'GDoc0', 70)
    const saved0 = await state.invoke('source-save', { handle: tab0.handle, documentJson: updatedTab0Json })
    assert.equal(saved0.status, 'ok')
    assert.equal(saved0.displayName, 'g-0.fd')
    const diskAfterSave = JSON.parse(await readFile(tab0.filePath, 'utf8'))
    assert.equal(diskAfterSave.nodes['rect-1'].x, 70)
    assert.equal(state.representedFiles.at(-1), tab0.filePath)

    // External modification on disk must return source CONFLICT (never overwriting external bytes).
    const externalJson = makeFdJson(tab0.docId, 'GDoc0 External', 320)
    await writeFile(tab0.filePath, externalJson, 'utf8')
    const conflictSave = await state.invoke('source-save', {
      handle: tab0.handle,
      documentJson: makeFdJson(tab0.docId, 'GDoc0 Local Stale', 95),
    })
    assert.equal(conflictSave.status, 'conflict')
    assert.equal(conflictSave.code, 'CONFLICT')
    const diskPreserved = JSON.parse(await readFile(tab0.filePath, 'utf8'))
    assert.equal(diskPreserved.nodes['rect-1'].x, 320)

    // Revert to Saved (source-open) reloads the external disk bytes and issues a fresh handle.
    const reverted = await state.invoke('source-open', { handle: tab0.handle })
    assert.equal(reverted.status, 'ok')
    assert.equal(JSON.parse(reverted.documentJson).nodes['rect-1'].x, 320)
    assert.deepEqual(await state.invoke('document-accept', { handle: reverted.handle }), { status: 'ok' })

    // Releasing the superseded handle with forget=true removes it cleanly so later saves fail closed.
    assert.deepEqual(await state.invoke('file-release', { handle: tab0.handle, forget: true }), { status: 'ok' })
    const staleAttempt = await state.invoke('source-save', { handle: tab0.handle, documentJson: updatedTab0Json })
    assert.equal(staleAttempt.status, 'error')
  } finally {
    await state.dispose()
  }
})

test('#5938 dropped .fd uses the normal writable source binding and a stable opaque sourceKey', async () => {
  const state = await startDesktopHost({ platform: 'darwin' })
  try {
    const fdPath = path.join(state.diskDir, 'dropped.fd')
    const docId = '22222222-3333-4444-8555-666666666666'
    await writeFile(fdPath, makeFdJson(docId, 'Dropped', 10), 'utf8')
    const first = await state.invoke('open-picked-fd', { path: fdPath })
    assert.equal(first.status, 'ok')
    assert.equal(first.readonly, false)
    assert.equal(typeof first.sourceKey, 'string')
    assert.ok(first.sourceKey.length > 0)
    assert.equal('path' in first, false)
    assert.deepEqual(await state.invoke('document-accept', { handle: first.handle }), { status: 'ok' })
    const saved = await state.invoke('source-save', {
      handle: first.handle,
      documentJson: makeFdJson(docId, 'Dropped', 70),
    })
    assert.equal(saved.status, 'ok')
    assert.equal(JSON.parse(await readFile(fdPath, 'utf8')).nodes['rect-1'].x, 70)
    const reopened = await state.invoke('source-open', { handle: first.handle })
    assert.equal(reopened.status, 'ok')
    assert.equal(JSON.parse(reopened.documentJson).nodes['rect-1'].x, 70)
    const second = await state.invoke('open-picked-fd', { path: fdPath })
    assert.equal(second.status, 'ok')
    assert.equal(second.sourceKey, first.sourceKey)
  } finally {
    await state.dispose()
  }
})

test('#2611.4: Figma native File menu exposes Save, Duplicate document, Revert to Saved, and macOS open-file serves .sketch/.fig', async () => {
  const state = await startDesktopHost({ platform: 'darwin' })
  try {
    await state.invoke('set-interface-mode', 'figma')
    await state.invoke('set-interface-locale', 'en')
    const fileMenu = state.menu.find(section => section.label === 'File')
    assert.ok(fileMenu, 'File menu must exist in Figma layout')
    const labels = fileMenu.submenu.filter(item => item.label).map(item => item.label)
    assert.ok(labels.includes('Save'), `Figma File menu missing Save: ${labels.join(', ')}`)
    assert.ok(labels.includes('Duplicate document'), `Figma File menu missing Duplicate document: ${labels.join(', ')}`)
    assert.ok(labels.includes('Revert to Saved'), `Figma File menu missing Revert to Saved: ${labels.join(', ')}`)
    assert.ok(labels.includes('Export design copy (.fd)…'), `Figma File menu missing Export design copy (.fd)…: ${labels.join(', ')}`)

    const sketchPath = path.join(state.diskDir, 'sample-open.sketch')
    const figPath = path.join(state.diskDir, 'sample-open.fig')
    await writeFile(sketchPath, Buffer.from('PK-sketch-fixture'))
    await writeFile(figPath, Buffer.from('fig-kiwi-fixture'))

    state.electron.app.emit('open-file', { preventDefault() {} }, sketchPath)
    state.electron.app.emit('open-file', { preventDefault() {} }, figPath)

    const first = await state.invoke('open-pending-import')
    assert.equal(first.status, 'ok')
    assert.equal(first.kind, 'import')
    assert.equal(first.displayName, 'sample-open.sketch')
    assert.equal(first.pendingCount, 1)

    const second = await state.invoke('open-pending-import')
    assert.equal(second.status, 'ok')
    assert.equal(second.kind, 'import')
    assert.equal(second.displayName, 'sample-open.fig')
    assert.equal(second.pendingCount, 0)
  } finally {
    await state.dispose()
  }
})

test('#2385: local futureox-design:// page deep links parse page-id strictly, reject https:// and unknown params, and pass preload validation', () => {
  const docId = '11111111-2222-4333-8444-555555555555'
  assert.deepEqual(
    parseDeepLinkUrl(`futureox-design://${docId}?page-id=page_2-main`),
    { documentId: docId, pageId: 'page_2-main' },
  )
  assert.deepEqual(
    parseDeepLinkUrl(`futureox-design:${docId}?page-id=page:3`),
    { documentId: docId, pageId: 'page:3' },
  )
  for (const rejected of [
    `https://futureox.invalid/file/${docId}?page-id=page-1`,
    `http://localhost:3000/${docId}?page-id=page-1`,
    `futureox-design://${docId}?page-id=../etc/passwd`,
    `futureox-design://${docId}?page-id=p1&page-id=p2`,
    `futureox-design://${docId}?page-id=p1&share=cloud`,
  ]) {
    assert.equal(parseDeepLinkUrl(rejected), null, `Must reject ${rejected}`)
  }

  const argvLinks = deepLinksFromArgv([
    '--flag',
    `futureox-design://${docId}?page-id=page-a`,
    `futureox-design://${docId}?page-id=page-b`,
    `futureox-design://${docId}?page-id=page-a`,
  ])
  assert.deepEqual(argvLinks, [
    { documentId: docId, pageId: 'page-a' },
    { documentId: docId, pageId: 'page-b' },
  ])

  // Verify preload.cjs onDeepLink accepts pageId and rejects extra keys or invalid characters.
  const preloadPath = fileURLToPath(new URL('../src/preload.cjs', import.meta.url))
  const preloadSource = readFileSync(preloadPath, 'utf8')
  const events = new EventEmitter()
  let exposedApi
  const context = vm.createContext({
    process: { argv: ['electron', '--core-document-memory-bytes=536870912'] },
    require(specifier) {
      assert.equal(specifier, 'electron')
      return {
        contextBridge: { exposeInMainWorld(_name, value) { exposedApi = value } },
        ipcRenderer: {
          invoke: async () => ({ status: 'ok' }),
          on: (ch, fn) => events.on(ch, fn),
          removeListener: (ch, fn) => events.removeListener(ch, fn),
          postMessage() {},
        },
        webUtils: { getPathForFile: () => '' },
      }
    },
  })
  vm.runInContext(preloadSource, context, { filename: preloadPath, timeout: 1000 })
  const received = []
  const off = exposedApi.onDeepLink(link => received.push(link))
  events.emit('design-desktop:deep-link', {}, { documentId: docId, pageId: 'page-2' })
  events.emit('design-desktop:deep-link', {}, { documentId: docId, pageId: '../bad' })
  events.emit('design-desktop:deep-link', {}, { documentId: docId, pageId: 'page-2', remoteUrl: 'https://evil.invalid' })
  off()
  assert.deepEqual(received, [{ documentId: docId, pageId: 'page-2' }])
})

test('deep links validate immutable snapshots, open once and retain a failed delivery for retry', async () => {
  const documentId = '11111111-2222-4333-8444-555555555555'
  const url = 'futureox-design://' + documentId
  const ready = Promise.withResolvers()
  let opening = 0, accepting = false, fail = true
  const received = [], errors = []
  const queue = createDeepLinkQueue({
    canSchedule: () => true, isClosing: () => false, canDeliver: () => accepting,
    hasReadyWindow: () => accepting, focusWindow() {},
    openWindow: () => { opening++; return ready.promise },
    deliver(link) {
      if (fail) { fail = false; throw new Error('busy') }
      received.push(link)
    },
    reportError: err => errors.push(err),
  })
  for (const bad of [url + '\n', url + '?node-id=%2e', url + '?page-id=..', {}, [], { documentId: 'bad' },
    { documentId, other: 1 }, { documentId, nodeId: '..' }]) assert.equal(queue.enqueue(bad), false)
  const link = { documentId, pageId: 'page-a' }
  assert.ok(queue.enqueue(link))
  link.pageId = 'changed'
  assert.ok(queue.enqueue(url + '?node-id=b'))
  assert.equal(opening, 1)
  accepting = true
  ready.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(errors.length, 1)
  assert.equal(queue.pending(), 2)
  assert.ok(queue.flush())
  assert.deepEqual(received, [{ documentId, pageId: 'page-a' }, { documentId, nodeId: 'b' }])
  assert.equal(queue.pending(), 0)
})
