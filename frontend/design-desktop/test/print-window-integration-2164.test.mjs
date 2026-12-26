import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  MAC_TABBING_IDENTIFIER,
  applyWindowProgress,
  cancelHostPrint,
  desktopTitleBarOptions,
  macWindowOptions,
  normalizeWindowProgress,
  runHostPrint,
  sanitizePrintPdfName,
  syncRepresentedFilename,
  validatePrintRequest,
} from '../src/window-integration.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'

test('Windows and Linux use native caption controls over the document strip', () => {
  for (const platform of ['win32', 'linux']) {
    for (const dark of [false, true]) {
      assert.deepEqual(desktopTitleBarOptions(platform, { shouldUseDarkColors: dark }), {
        titleBarStyle: 'hidden',
        titleBarOverlay: { height: 38, color: '#00000000', symbolColor: dark ? '#ffffff' : '#282828' },
      })
    }
  }
  assert.deepEqual(desktopTitleBarOptions('darwin'), {})
  assert.deepEqual(desktopTitleBarOptions('unknown'), {})
})

test('macWindowOptions sets tabbingIdentifier and hiddenInset only on macOS', () => {
  const mac = macWindowOptions('darwin')
  assert.equal(mac.tabbingIdentifier, MAC_TABBING_IDENTIFIER)
  assert.equal(mac.titleBarStyle, 'hiddenInset')
  assert.deepEqual(mac.trafficLightPosition, { x: 12, y: 12 })
  assert.deepEqual(macWindowOptions('win32'), {})
  assert.deepEqual(macWindowOptions('linux'), {})
})

test('syncRepresentedFilename sets absolute paths on macOS and clears unsaved or invalid inputs', () => {
  const calls = []
  const win = {
    isDestroyed: () => false,
    setRepresentedFilename: value => calls.push(value),
  }
  assert.equal(syncRepresentedFilename(win, '/tmp/example.fd', 'darwin'), '/tmp/example.fd')
  assert.equal(syncRepresentedFilename(win, '', 'darwin'), '')
  assert.equal(syncRepresentedFilename(win, 'relative.fd', 'darwin'), '')
  assert.equal(syncRepresentedFilename(win, '/tmp/bad\0.fd', 'darwin'), '')
  assert.equal(syncRepresentedFilename(win, null, 'darwin'), '')
  assert.deepEqual(calls, ['/tmp/example.fd', '', '', '', ''])

  // Non-macOS platforms never call setRepresentedFilename.
  assert.equal(syncRepresentedFilename(win, '/tmp/example.fd', 'linux'), null)
  assert.equal(calls.length, 5)
})

test('normalizeWindowProgress and applyWindowProgress enforce strict host bounds', () => {
  assert.equal(normalizeWindowProgress(-1), -1)
  assert.equal(normalizeWindowProgress(0), 0)
  assert.equal(normalizeWindowProgress(0.5), 0.5)
  assert.equal(normalizeWindowProgress(1), 1)
  for (const invalid of [-2, -0.01, 1.01, NaN, Infinity, -Infinity, '0.5', null, undefined, {}]) {
    assert.throws(() => normalizeWindowProgress(invalid), TypeError)
  }
  const seen = []
  const win = { isDestroyed: () => false, setProgressBar: v => seen.push(v) }
  applyWindowProgress(win, 0.42)
  applyWindowProgress(win, -1)
  assert.deepEqual(seen, [0.42, -1])
})

test('validatePrintRequest enforces schema allowlist, bounds, and rejects script/external HTML', () => {
  const clean = validatePrintRequest({
    mode: 'pdf',
    landscape: true,
    pageSize: { width: 210_000, height: 297_000 },
    margins: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
    scaleFactor: 125,
    printBackground: true,
    html: '<!doctype html><html><body><img src="data:image/png;base64,AA==" /></body></html>',
    filename: 'design/board?.pdf',
  })
  assert.equal(clean.mode, 'pdf')
  assert.equal(clean.landscape, true)
  assert.deepEqual(clean.pageSize, { width: 210_000, height: 297_000 })
  assert.equal(clean.scaleFactor, 125)
  assert.equal(clean.filename, 'board_.pdf')
  assert.equal(sanitizePrintPdfName(''), 'Untitled.pdf')

  // Reject unknown keys, invalid modes, out-of-range scales/sizes, and forbidden active HTML.
  assert.throws(() => validatePrintRequest({ unknownKey: true }), TypeError)
  assert.throws(() => validatePrintRequest({ mode: 'shell' }), TypeError)
  assert.throws(() => validatePrintRequest({ scaleFactor: 500 }), TypeError)
  assert.throws(() => validatePrintRequest({ pageSize: 'Poster' }), TypeError)
  assert.throws(() => validatePrintRequest({ pageSize: { width: 100, height: 200 } }), TypeError)
  assert.throws(() => validatePrintRequest({ margins: { top: 10 } }), TypeError)
  assert.throws(() => validatePrintRequest({ html: '<script>alert(1)</script>' }), TypeError)
  assert.throws(() => validatePrintRequest({ html: '<img src="https://evil.example/x.png" />' }), TypeError)
  assert.throws(() => validatePrintRequest({ html: '<iframe src="data:text/html,hi"></iframe>' }), TypeError)
  assert.throws(() => validatePrintRequest({ requestId: 'not a valid id!' }), TypeError)
  assert.equal(validatePrintRequest({ requestId: 'print_abc-1' }).requestId, 'print_abc-1')

  // Titles, visible text, and base64 payloads may contain "on...=" sequences
  // without being active attributes; they must remain printable.
  for (const html of [
    '<!doctype html><html><head><title>Online=1</title></head><body><p>Online=1 Onboarding=v2 On=true</p><img src="data:image/png;base64,//onABC=" /></body></html>',
    '<!doctype html><html><body><p data-online="1" title="Online=1">Onboarding=v2</p></body></html>',
  ]) {
    assert.equal(validatePrintRequest({ mode: 'print', html }).html, html)
  }
  for (const html of [
    '<!doctype html><html><body><img src=x onerror=alert(1)></body></html>',
    '<!doctype html><html><body><svg onload = "alert(1)"></svg></body></html>',
    '<!doctype html><html><body><svg/onload=alert(1)></body></html>',
    '<!doctype html><html><body><a href="javascript:alert(1)">x</a></body></html>',
  ]) {
    assert.throws(() => validatePrintRequest({ mode: 'print', html }), TypeError)
  }
})

test('runHostPrint prints via isolated sandboxed window and always cleans up window and progress bar', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-print-')))
  try {
    const progress = []
    const created = []
    let printBehavior = (_opts, cb) => cb(true, '')
    class StubWindow extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler: fn => { this.windowOpen = fn },
          print: (opts, cb) => {
            this.lastPrintOpts = opts
            printBehavior(opts, cb)
          },
          printToPDF: async opts => {
            this.lastPdfOpts = opts
            return Buffer.from('%PDF-1.4\n%test\n%%EOF\n')
          },
        })
        created.push(this)
      }
      isDestroyed() { return this.destroyed }
      async loadURL(url) { this.loadedUrl = url }
      destroy() { this.destroyed = true }
    }
    const parentWindow = {
      isDestroyed: () => false,
      setProgressBar: value => progress.push(value),
      webContents: new StubWindow({}).webContents,
    }
    created.length = 0

    // 1. Successful native print
    const printed = await runHostPrint({
      BrowserWindow: StubWindow,
      dialog: { showSaveDialog: async () => ({ canceled: true }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: {
        mode: 'print',
        landscape: true,
        pageSize: 'Letter',
        scaleFactor: 90,
        html: '<!doctype html><html><body><p>Sheet</p></body></html>',
      },
      writeFile,
    })
    assert.deepEqual(printed, { status: 'ok' })
    assert.equal(created.length, 1)
    assert.equal(created[0].destroyed, true)
    assert.equal(created[0].options.webPreferences.sandbox, true)
    assert.equal(created[0].options.webPreferences.nodeIntegration, false)
    assert.equal(created[0].options.webPreferences.javascript, false)
    assert.equal(created[0].options.webPreferences.navigateOnDragDrop, false)
    assert.equal(created[0].options.webPreferences.devTools, false)
    assert.equal(created[0].webContents.listenerCount('will-frame-navigate'), 1)
    assert.equal(created[0].lastPrintOpts.landscape, true)
    assert.equal(created[0].lastPrintOpts.pageSize, 'Letter')
    assert.equal(created[0].lastPrintOpts.scaleFactor, 90)
    assert.equal(progress.at(-1), -1)

    // 2. Cancelled print still cleans up window and resets progress bar
    progress.length = 0
    printBehavior = (_opts, cb) => cb(false, 'cancelled')
    const cancelledRes = await runHostPrint({
      BrowserWindow: StubWindow,
      dialog: { showSaveDialog: async () => ({ canceled: true }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: { mode: 'print', html: '<!doctype html><html><body></body></html>' },
      writeFile,
    })
    assert.deepEqual(cancelledRes, { status: 'cancelled' })
    assert.equal(created.at(-1).destroyed, true)
    assert.equal(progress.at(-1), -1)

    // 3. PDF printToPDF writes validated file and resets progress bar
    progress.length = 0
    const outPdf = path.join(root, 'sheet-output.pdf')
    const pdfRes = await runHostPrint({
      BrowserWindow: StubWindow,
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: outPdf }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: {
        mode: 'pdf',
        pageSize: 'A4',
        filename: 'Artboards',
        html: '<!doctype html><html><body><p>PDF Sheet</p></body></html>',
      },
      writeFile,
    })
    assert.deepEqual(pdfRes, { status: 'ok', displayName: 'sheet-output.pdf' })
    assert.equal((await readFile(outPdf, 'utf8')).startsWith('%PDF-1.4'), true)
    assert.equal(created.at(-1).destroyed, true)
    assert.equal(progress.at(-1), -1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('runHostPrint chooses the PDF destination before generating and skips work when cancelled', async () => {
  const events = []
  let pdfCalls = 0
  let windows = 0
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      windows += 1
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        printToPDF: async () => {
          pdfCalls += 1
          return Buffer.from('%PDF-1.4\n%%EOF\n')
        },
      })
    }
    isDestroyed() { return false }
    async loadURL() {}
    destroy() {}
  }
  const parentWindow = {
    isDestroyed: () => false,
    setProgressBar() {},
    webContents: new StubWindow().webContents,
  }
  windows = 0
  const cancelled = await runHostPrint({
    BrowserWindow: StubWindow,
    dialog: {
      showSaveDialog: async () => {
        events.push('dialog')
        return { canceled: true }
      },
    },
    parentWindow,
    session: { partition: 'isolated' },
    text: desktopText.en,
    value: { mode: 'pdf', html: '<!doctype html><html><body><p>Sheet</p></body></html>' },
    writeFile,
  })
  assert.deepEqual(cancelled, { status: 'cancelled' })
  assert.deepEqual(events, ['dialog'])
  assert.equal(pdfCalls, 0, 'a cancelled destination must not pay for PDF rasterization')
  assert.equal(windows, 0, 'a cancelled destination must not open a hidden print window')
})

test('runHostPrint stages large printable documents as a file URL instead of an oversized data URL', async () => {
  const urls = []
  const progress = []
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        print: (options, callback) => callback(true, ''),
        printToPDF: async () => Buffer.from('%PDF-1.4\n%%EOF\n'),
      })
    }
    isDestroyed() { return false }
    async loadURL(url) { urls.push(url) }
    destroy() {}
  }
  const parentWindow = {
    isDestroyed: () => false,
    setProgressBar: value => progress.push(value),
    webContents: new StubWindow().webContents,
  }
  // Twenty-one 2x sheets already exceed Chromium's ~2 MiB data-URL limit.
  const html = `<!doctype html><html><body><p>${'x'.repeat(2_500_000)}</p></body></html>`
  const result = await runHostPrint({
    BrowserWindow: StubWindow,
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    parentWindow,
    session: { partition: 'isolated' },
    text: desktopText.en,
    value: { mode: 'print', pageSize: 'A4', html },
    writeFile,
  })
  assert.deepEqual(result, { status: 'ok' })
  assert.equal(urls.length, 1)
  assert.ok(urls[0].startsWith('file://'), `expected file URL, got ${urls[0].slice(0, 32)}`)
  assert.equal(urls[0].includes('data:text/html'), false)
  const staged = fileURLToPath(urls[0])
  await assert.rejects(readFile(staged), /ENOENT/, 'the staged printable document must be cleaned up')
  assert.equal(progress.at(-1), -1)
})

test('cancelHostPrint closes the hidden print window and settles the pending job', async () => {
  let rejectPdf
  let destroyed = false
  let signalPdfStarted
  const pdfStarted = new Promise(resolve => { signalPdfStarted = resolve })
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        printToPDF: () => new Promise((_resolve, reject) => {
          rejectPdf = reject
          signalPdfStarted()
        }),
      })
    }
    isDestroyed() { return destroyed }
    async loadURL() {}
    destroy() {
      destroyed = true
      rejectPdf?.(Object.assign(new Error('window destroyed'), { code: 'PRINT_CANCELLED' }))
    }
  }
  const parentWindow = {
    isDestroyed: () => false,
    setProgressBar() {},
    webContents: new EventEmitter(),
  }
  const pending = runHostPrint({
    BrowserWindow: StubWindow,
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: path.join(os.tmpdir(), 'cancelled-print.pdf') }) },
    parentWindow,
    session: { partition: 'isolated' },
    text: desktopText.en,
    value: {
      mode: 'pdf',
      pageSize: 'A4',
      html: '<!doctype html><html><body><p>Sheet</p></body></html>',
      requestId: 'print_cancel_1',
    },
    writeFile: async () => {},
  })
  await pdfStarted
  assert.deepEqual(cancelHostPrint('print_cancel_1'), { status: 'cancelled' })
  assert.deepEqual(await pending, { status: 'cancelled' })
  assert.equal(destroyed, true)
  assert.throws(() => cancelHostPrint('bad id!'), TypeError)
})

test('runHostPrint bounds printToPDF so the PDF dialog can never hang forever', async () => {  const progress = []
  let destroyed = false
  let writes = 0
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        printToPDF: () => new Promise(() => {}),
      })
    }
    isDestroyed() { return false }
    async loadURL() {}
    destroy() { destroyed = true }
  }
  const parentWindow = {
    isDestroyed: () => false,
    setProgressBar: value => progress.push(value),
    webContents: new StubWindow().webContents,
  }
  const started = Date.now()
  const result = await runHostPrint({
    BrowserWindow: StubWindow,
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: path.join(os.tmpdir(), 'never-written.pdf') }) },
    parentWindow,
    session: { partition: 'isolated' },
    text: desktopText.en,
    value: { mode: 'pdf', pageSize: 'A4', html: '<!doctype html><html><body><p>Sheet</p></body></html>' },
    writeFile: async (target) => { if (String(target).endsWith('.pdf')) writes += 1 },
    pdfTimeoutMs: 25,
  })
  assert.deepEqual(result, {
    status: 'error',
    code: 'PRINT_PDF_TIMEOUT',
    message: desktopText.en.printTimeout,
  })
  assert.ok(Date.now() - started < 5_000)
  assert.equal(writes, 0)
  assert.equal(destroyed, true)
  assert.equal(progress.at(-1), -1)
})

// Boot the real main.mjs module with OS/Electron boundaries stubbed (matching main.test.mjs)
async function bootMainHost({ platform = 'darwin' } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-main-2164-')))
  const key = `__formaHost2164_${randomUUID()}`
  const state = {
    root,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    open: [],
    save: [],
    messages: [{ response: 1 }],
    sent: [],
    windows: [],
    represented: [],
    progressBars: [],
    printCalls: [],
    printPdfCalls: [],
    menu: [],
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const { promise: quit, resolve: finishQuit } = Promise.withResolvers()
  const app = Object.assign(new EventEmitter(), {
    commandLine: {
      switches: [],
      getSwitchValue: () => '',
      appendSwitch() {},
    },
    setName() {},
    setAppUserModelId() {},
    setUserTasks() {},
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    addRecentDocument() {},
    quit: () => finishQuit(),
    exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 1200, height: options.height ?? 800 }
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        send: (...args) => state.sent.push(args),
        print: (opts, cb) => {
          state.printCalls.push(opts)
          if (typeof cb === 'function') cb(true, '')
        },
        printToPDF: async opts => {
          state.printPdfCalls.push(opts)
          return Buffer.from('%PDF-1.4\n%%EOF\n')
        },
      })
      if (!state.primaryWindow) state.primaryWindow = this
      state.windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
    setDocumentEdited() {}
    setRepresentedFilename(filePath) { state.represented.push(filePath) }
    setProgressBar(value) { state.progressBars.push(value) }
    setBackgroundColor() {}
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return [this.options.minWidth ?? 800, this.options.minHeight ?? 600] }
    setMinimumSize() {}
    setBounds(value) { this.bounds = value }
    isMaximized() { return false }
    maximize() {}
    isFullScreen() { return false }
    setFullScreen() {}
    isMinimized() { return false }
    restore() {}
    focus() {}
    async loadURL(url) {
      this.webContents.mainFrame.url = url
      if (this === state.primaryWindow) {
        this.emit('ready-to-show')
        ready()
      }
    }
    show() {}
    close() { this.destroyed = true; this.emit('closed') }
  }
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  })
  const dialog = {
    showOpenDialog: async () => state.open.shift() || { canceled: true, filePaths: [] },
    showSaveDialog: async () => state.save.shift() || { canceled: true },
    showMessageBox: async (_w, prompt = _w) => state.messages.shift() || { response: prompt?.cancelId ?? 0 },
  }
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
    getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }),
    getDisplayMatching: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }),
  })
  const nativeTheme = Object.assign(new EventEmitter(), {
    shouldUseDarkColors: false,
    shouldUseHighContrastColors: false,
  })
  state.electron = {
    app, screen, nativeTheme, BrowserWindow: Window, dialog,
    ipcMain: { handle: (name, fn) => state.handlers.set(name, fn), on: (name, fn) => state.listeners.set(name, fn) },
    Menu: { buildFromTemplate: v => v, setApplicationMenu: v => { state.menu = v } },
    protocol: { registerSchemesAsPrivileged() {} },
    session: { fromPartition: () => isolated },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) },
    ClipboardItem: class {},
    powerMonitor: new EventEmitter(),
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown', encryptString() { throw new Error('na') }, decryptString() { throw new Error('na') } },
    shell: { showItemInFolder() {}, async openExternal() {} },
    utilityProcess: {
      fork() {
        const child = new EventEmitter()
        child.postMessage = () => {}
        child.kill = () => setImmediate(() => child.emit('exit', 0))
        return child
      },
    },
    clipboard: { read: async () => [], write: async () => {} },
  }
  state.Sidecar = class {
    async stop() { return true }
    async request(method, params = {}) {
      if (method === 'health') return { protocolVersion: 1, maxDocumentBytes: DOCUMENT_BYTE_LIMIT, documentTransferVersion: 1, documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES } }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'open') return { path: params.path, hash: 'h1', document: { id: 'd1', name: 'Opened', schemaVersion: 2, pages: [{ id: 'p1', name: 'P1', children: [], background: '#fff' }], nodes: {} } }
      if (method === 'stat') return { path: params.path, hash: null }
      if (method === 'save') return { path: params.path, hash: 'h2' }
      return {}
    }
  }
  state.spawn = () => {
    const child = Object.assign(new EventEmitter(), { unref() {} })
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
  source = source.replace('const here = path.dirname(fileURLToPath(import.meta.url))', `const here = ${JSON.stringify(path.dirname(fileURLToPath(src)))}`)
  source = source.replace(/from (['"])(\.\/[^'"]+)\1/g, (_m, _q, rel) => `from ${JSON.stringify(new URL(`../src/${rel.slice(2)}`, import.meta.url).href)}`)
  source = source.replaceAll('fileURLToPath(import.meta.url)', JSON.stringify(fileURLToPath(src)))
  source = 'const setTimeout = () => 0; const clearTimeout = () => {};\n' + source
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  await loaded
  const senderEvent = () => ({ sender: state.primaryWindow.webContents, senderFrame: state.primaryWindow.webContents.mainFrame })
  state.invoke = (name, value) => state.handlers.get(`design-desktop:${name}`)(senderEvent(), value)
  await state.invoke('renderer-ready')
  state.dispose = async () => {
    try {
      app.emit('before-quit', { preventDefault() {} })
      await quit
    } finally {
      delete globalThis[key]
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  return state
}

test('main.mjs integrates macOS tabbingIdentifier, setRepresentedFilename, setProgressBar, print IPC, and File/View/Layer menus', { timeout: 10_000 }, async () => {
  const state = await bootMainHost({ platform: 'darwin' })
  try {
    // 1. BrowserWindow configured with macOS native tabbingIdentifier
    assert.equal(state.primaryWindow.options.tabbingIdentifier, MAC_TABBING_IDENTIFIER)

    // 2. Open + accept sets representedFilename; save updates it; clear-represented-file resets to ''
    const fileA = path.join(state.root, 'project-a.fd')
    const fileB = path.join(state.root, 'project-b.fd')
    state.open.push({ canceled: false, filePaths: [fileA] })
    const opened = await state.invoke('open')
    assert.equal(opened.status, 'ok')
    assert.equal((await state.invoke('document-accept', { handle: opened.handle })).status, 'ok')
    assert.equal(state.represented.at(-1), fileA)

    state.save.push({ canceled: false, filePath: fileB })
    const saved = await state.invoke('save', { handle: opened.handle, documentJson: '{"id":"d1"}', saveAs: true })
    assert.equal(saved.status, 'ok')
    assert.equal(state.represented.at(-1), fileB)

    assert.deepEqual(await state.invoke('clear-represented-file'), { status: 'ok' })
    assert.equal(state.represented.at(-1), '')

    // 3. set-progress-bar enforces host bounds and fails closed
    assert.deepEqual(await state.invoke('set-progress-bar', 0.6), { status: 'ok', progress: 0.6 })
    assert.deepEqual(await state.invoke('set-progress-bar', -1), { status: 'ok', progress: -1 })
    assert.deepEqual(state.progressBars.slice(-2), [0.6, -1])
    assert.equal((await state.invoke('set-progress-bar', 2.5)).status, 'error')
    assert.equal((await state.invoke('set-progress-bar', 'bad')).status, 'error')

    // 4. print-document IPC invokes print & resets progress bar
    state.progressBars.length = 0
    const printReply = await state.invoke('print-document', {
      mode: 'print',
      pageSize: 'A4',
      landscape: false,
      html: '<!doctype html><html><body><p>Hello print</p></body></html>',
    })
    assert.deepEqual(printReply, { status: 'ok' })
    assert.equal(state.printCalls.length, 1)
    assert.equal(state.progressBars.at(-1), -1)

    // 5. Menus in both zh-CN and en, and both Figma and Sketch modes
    for (const locale of ['zh-CN', 'en']) {
      await state.invoke('set-interface-locale', locale)
      const zh = locale === 'zh-CN'
      for (const mode of ['figma', 'sketch']) {
        await state.invoke('set-interface-mode', mode)
        const fileMenu = state.menu.find(m => m.label === (zh ? '文件' : 'File')).submenu
        const pageSetup = fileMenu.find(m => m.label === (zh ? '打印设置…' : 'Page Setup…'))
        const printItem = fileMenu.find(m => m.label === (zh ? '打印…' : 'Print…'))
        assert.ok(pageSetup, `${locale}/${mode} missing Page Setup`)
        assert.ok(printItem, `${locale}/${mode} missing Print`)
        state.sent.length = 0
        pageSetup.click()
        printItem.click()
        assert.deepEqual(state.sent, [['design-desktop:command', 'page-setup'], ['design-desktop:command', 'print-document']])

        // Lock Guides checkbox & Reset Ruler Origin in View menu
        const viewMenu = state.menu.find(m => m.label === (zh ? '视图' : 'View')).submenu
        const container = mode === 'sketch'
          ? viewMenu.find(m => m.label === (zh ? '画布显示' : 'Canvas Display')).submenu
          : viewMenu
        const lockGuides = container.find(m => m.label === (zh ? '锁定参考线' : 'Lock Guides'))
        const resetOrigin = container.find(m => m.label === (zh ? '重设标尺原点' : 'Reset Ruler Origin'))
        assert.ok(lockGuides && resetOrigin, `${locale}/${mode} missing Lock Guides or Reset Ruler Origin`)
        assert.equal(lockGuides.checked, false)
        await state.invoke('set-guides-locked', true)
        const updatedView = state.menu.find(m => m.label === (zh ? '视图' : 'View')).submenu
        const updatedContainer = mode === 'sketch'
          ? updatedView.find(m => m.label === (zh ? '画布显示' : 'Canvas Display')).submenu
          : updatedView
        assert.equal(updatedContainer.find(m => m.label === (zh ? '锁定参考线' : 'Lock Guides')).checked, true)
        await state.invoke('set-guides-locked', false)

        // Resize to Original Size & Edit Bitmap in Object (Figma) / Layer (Sketch) menu
        const targetTop = state.menu.find(m => m.label === (mode === 'sketch' ? (zh ? '图层' : 'Layer') : (zh ? '对象' : 'Object'))).submenu
        const resizeOrig = targetTop.find(m => m.label === (zh ? '原始尺寸' : 'Resize to Original Size'))
        const editBitmap = targetTop.find(m => m.label === (zh ? '编辑位图' : 'Edit Bitmap'))
        assert.ok(resizeOrig && editBitmap, `${locale}/${mode} missing bitmap menu items`)
      }
    }
  } finally {
    await state.dispose()
  }
})

test('print excludes external styles, encoded resource URLs, hidden handlers and device names', () => {
  for (const html of [
    '<style>@import "https://example.invalid/a.css";</style>',
    '<img src="&#104;ttps://example.invalid/x">',
    '<img src="ht&#x74;ps://example.invalid/x">',
    '<!-- <a title=" --><img src=x onerror=bad> "',
  ]) assert.throws(() => validatePrintRequest({ html }), TypeError)
  const visible = '<p>Document titled @import</p><img alt="A &amp; B" src="data:image/png;base64,AA==">'
  assert.equal(validatePrintRequest({ html: visible }).html, visible)
  assert.equal(sanitizePrintPdfName('CON.pdf'), 'Untitled.pdf')
  assert.equal(sanitizePrintPdfName('content.pdf'), 'content.pdf')
})

test('duplicate ids cannot replace the cancellation handle of an outstanding print', async () => {
  const dialog = Promise.withResolvers()
  const requestId = 'only-one-print'
  const args = {
    parentWindow: { isDestroyed: () => false }, text: desktopText.en, value: { mode: 'pdf', requestId },
    dialog: { showSaveDialog: () => dialog.promise },
  }
  const pending = runHostPrint(args)
  try {
    const other = await runHostPrint({ ...args, dialog: { showSaveDialog: async () => ({ canceled: true }) } })
    assert.equal(other.code, 'BUSY')
    assert.equal(cancelHostPrint(requestId).status, 'cancelled')
  } finally {
    dialog.resolve({ canceled: true })
    assert.equal((await pending).status, 'cancelled')
  }
})
