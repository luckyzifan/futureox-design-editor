import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import Module from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { createLinuxDialogFacade } from '../src/linux-file-dialog.mjs'
import { PLUGIN_UI_BYTES, createPluginDirectoryHost } from '../src/plugin-package.mjs'
import { PLUGIN_UI_CSP, PLUGIN_UI_LOAD_TIMEOUT_MS, createPluginUiHost, wrapPluginUiDocument } from '../src/plugin-ui.mjs'
import { APP_URL, CSP, resultError } from '../src/security.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const preloadFile = path.resolve(here, '../src/plugin-ui-preload.cjs')

function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
    const comp = deflateRawSync(data)
    const sum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(sum >>> 0, 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, comp)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(sum >>> 0, 16)
    central.writeUInt32LE(comp.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + comp.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

function loadPreloadInMockWindow({ readyState = 'loading', lang = 'en', onTimeoutScheduled = null } = {}) {
  const ipcHandlers = new Map()
  const ipcSent = []
  const ipcInvoked = []
  const windowListeners = new Map()
  const messageDelivered = []
  const fetchCalls = []
  const rafCallbacks = []
  const mountedNodes = []

  function makeElement(tagName) {
    const attrs = new Map()
    const elListeners = new Map()
    const children = []
    let shadow = null
    const node = {
      tagName: String(tagName).toUpperCase(),
      className: '',
      textContent: '',
      type: '',
      focused: false,
      children,
      setAttribute(k, v) { attrs.set(k, String(v)) },
      getAttribute(k) { return attrs.get(k) ?? null },
      addEventListener(type, fn) {
        const list = elListeners.get(type) ?? []
        list.push(fn)
        elListeners.set(type, list)
      },
      click() {
        for (const fn of elListeners.get('click') ?? []) fn({ preventDefault() {}, stopPropagation() {} })
      },
      focus() { node.focused = true },
      append(...items) { children.push(...items) },
      remove() {
        const idx = mountedNodes.indexOf(node)
        if (idx >= 0) mountedNodes.splice(idx, 1)
      },
      attachShadow(init) {
        shadow = { mode: init?.mode, children: [], append(...items) { shadow.children.push(...items) } }
        node._shadow = shadow
        return shadow
      },
    }
    return node
  }

  const body = {
    append(...items) { mountedNodes.push(...items) },
  }
  const documentListeners = new Map()
  const mockDocument = {
    readyState,
    documentElement: { lang, append(...items) { mountedNodes.push(...items) } },
    body,
    createElement: tag => makeElement(tag),
    addEventListener(type, fn) {
      const list = documentListeners.get(type) ?? []
      list.push(fn)
      documentListeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = documentListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEvent(type, event) {
      for (const fn of [...(documentListeners.get(type) ?? [])]) fn(event)
    },
  }
  class MockHTMLElement {
    click() { this.clicks += 1 }
  }
  class MockHTMLInputElement extends MockHTMLElement {
    constructor(type = 'text') {
      super()
      this.tagName = 'INPUT'
      this.type = type
      this.parentElement = null
      this.parentNode = null
      this.clicks = 0
      this.pickers = 0
    }
    click() { this.clicks += 1 }
    showPicker() { this.pickers += 1 }
  }

  const mockWindow = {
    location: { protocol: 'data:' },
    addEventListener(type, fn) {
      const list = windowListeners.get(type) ?? []
      list.push(fn)
      windowListeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEvent(type, event) {
      for (const fn of [...(windowListeners.get(type) ?? [])]) fn(event)
    },
    requestAnimationFrame(cb) { rafCallbacks.push(cb) },
    postMessage(data, targetOrigin) {
      messageDelivered.push({ data, targetOrigin })
      for (const fn of [...(windowListeners.get('message') ?? [])]) {
        fn({ source: mockWindow, data })
      }
      if (typeof mockWindow.onmessage === 'function') {
        mockWindow.onmessage({ source: mockWindow, data })
      }
    },
    onmessage: null,
    alert() { throw new Error('Native window.alert must not be called') },
    confirm() { throw new Error('Native window.confirm must not be called') },
    prompt() { throw new Error('Native window.prompt must not be called') },
    fetch: async (input, init) => {
      fetchCalls.push({ input, init })
      return new Response('blob-ok', { status: 200 })
    },
  }
  mockWindow.top = mockWindow
  mockWindow.parent = mockWindow
  mockWindow.self = mockWindow
  mockWindow.HTMLElement = MockHTMLElement
  mockWindow.HTMLInputElement = MockHTMLInputElement

  const exposed = {}
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld(key, fn) {
        exposed[key] = fn
        mockWindow[key] = fn
      },
      executeInMainWorld({ func }) {
        // Run the main-world bootstrap with our mock window/document/navigator.
        const prevWindow = globalThis.window
        const prevDocument = globalThis.document
        const prevNavigator = globalThis.navigator
        globalThis.window = mockWindow
        globalThis.document = mockDocument
        Object.defineProperty(globalThis, 'navigator', { value: { language: lang }, configurable: true })
        try {
          func()
        } finally {
          if (prevWindow === undefined) delete globalThis.window
          else globalThis.window = prevWindow
          if (prevDocument === undefined) delete globalThis.document
          else globalThis.document = prevDocument
          if (prevNavigator !== undefined) {
            Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true })
          }
        }
      },
    },
    ipcRenderer: {
      on(channel, fn) { ipcHandlers.set(channel, fn) },
      send(channel, payload) { ipcSent.push([channel, payload]) },
      invoke(channel, payload) {
        ipcInvoked.push([channel, payload])
        return Promise.resolve({ ok: false, error: 'blocked' })
      },
    },
  }

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevLoad = Module._load
  const prevSetTimeout = globalThis.setTimeout
  globalThis.window = mockWindow
  globalThis.document = mockDocument
  if (onTimeoutScheduled) {
    globalThis.setTimeout = (fn, delay, ...args) => {
      const handle = prevSetTimeout(fn, delay, ...args)
      onTimeoutScheduled(fn, delay, handle)
      return handle
    }
  }
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fakeElectron
    return prevLoad.call(this, request, parent, isMain)
  }
  const resolved = Module._resolveFilename(preloadFile, null, false)
  const restore = () => {
    Module._load = prevLoad
    globalThis.setTimeout = prevSetTimeout
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
  try {
    const req = Module.createRequire(import.meta.url)
    delete req.cache[resolved]
    req(preloadFile)
  } catch (error) {
    restore()
    throw error
  } finally {
    Module._load = prevLoad
    globalThis.setTimeout = prevSetTimeout
  }

  return {
    mockWindow,
    mockDocument,
    ipcHandlers,
    ipcSent,
    ipcInvoked,
    messageDelivered,
    fetchCalls,
    rafCallbacks,
    mountedNodes,
    exposed,
    MockHTMLInputElement,
    restore,
  }
}

test('#4636/#4628/#4633/#4652: plugin-ui-preload stops parent.postMessage self-echo, buffers startup messages until mount, and allows blob: fetch', async () => {
  const env = loadPreloadInMockWindow({ readyState: 'loading' })
  try {
    const receivedInUi = []
    env.mockWindow.onmessage = event => { receivedInUi.push(event.data) }

    // Private bridge helpers must be cleaned off window after bootstrap.
    assert.equal(env.mockWindow.__futureoxPluginSendMessage, undefined)
    assert.equal(env.mockWindow.__futureoxPluginSendDrop, undefined)
    assert.equal(env.mockWindow.__futureoxPluginFetch, undefined)

    // Host posts startup message BEFORE load/useEffect completes (#4628, #4633).
    const deliver = env.ipcHandlers.get('design-desktop:plugin-ui-deliver')
    deliver({}, { pluginMessage: { type: 'UPDATE_SELECTION_STATE', selectionState: 'VALID' } })
    assert.equal(receivedInUi.length, 0, 'startup message must wait until UI mounts')

    // Simulate load + rAF + macrotask mount completion.
    env.mockWindow.dispatchEvent('load', {})
    assert.equal(env.rafCallbacks.length, 1)
    env.rafCallbacks.shift()()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(receivedInUi, [{ pluginMessage: { type: 'UPDATE_SELECTION_STATE', selectionState: 'VALID' } }])
    assert.equal('fromHost' in receivedInUi[0], false, 'fromHost must never leak into plugin UI message data')

    // Polychrom / GridGen: parent.postMessage({ pluginMessage }) MUST go to IPC
    // and MUST NOT echo back into the UI's own onmessage listener (#4636, #4652).
    receivedInUi.length = 0
    env.mockWindow.parent.postMessage({ pluginMessage: { type: 'ColorSpaceDisplayModeChange', mode: 'oklch' } }, '*')
    assert.equal(receivedInUi.length, 0, 'outgoing pluginMessage must never self-echo into UI window')
    assert.deepEqual(env.ipcSent.at(-1), [
      'design-desktop:plugin-ui-message',
      { pluginMessage: { type: 'ColorSpaceDisplayModeChange', mode: 'oklch' } },
    ])

    // Ordinary non-plugin window.postMessage calls still work normally.
    env.mockWindow.postMessage({ internalLib: 123 }, '*')
    assert.deepEqual(receivedInUi, [{ internalLib: 123 }])

    // blob: fetch passes through to browserFetch (#4629).
    const res = await env.mockWindow.fetch('blob:null/1234-5678')
    assert.equal(await res.text(), 'blob-ok')
    assert.equal(env.fetchCalls.length, 1)
  } finally {
    env.restore()
  }
})

test('#4630: plugin-ui-preload renders window.alert as an in-window Shadow-DOM alertdialog without OS window chrome', async () => {
  const env = loadPreloadInMockWindow({ readyState: 'loading', lang: 'en' })
  try {
    // Must not throw (native alert throws in harness).
    env.mockWindow.alert('Code copied to clipboard!')
    env.mockWindow.alert('Second notice')
    assert.equal(env.mountedNodes.length, 1)
    const host = env.mountedNodes[0]
    assert.equal(host.getAttribute('data-futureox-plugin-alert'), '1')
    const shadow = host._shadow
    assert.equal(shadow.mode, 'closed')
    const card = shadow.children[1].children[0]
    assert.equal(card.getAttribute('role'), 'alertdialog')
    assert.equal(card.getAttribute('aria-modal'), 'true')
    assert.equal(card.children[0].textContent, 'Code copied to clipboard!')
    const okBtn = card.children[1].children[0]
    assert.equal(okBtn.textContent, 'OK')
    assert.equal(okBtn.focused, true)

    // Dismissing the first alert opens the queued second alert.
    okBtn.click()
    assert.equal(env.mountedNodes.length, 1)
    const secondCard = env.mountedNodes[0]._shadow.children[1].children[0]
    assert.equal(secondCard.children[0].textContent, 'Second notice')
    env.mockWindow.dispatchEvent('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} })
    assert.equal(env.mountedNodes.length, 0)
  } finally {
    env.restore()
  }
})

test('#4629/#4633/#4634/#4651/#4665: plugin-ui saves user-confirmed export downloads, handles deferred close, injects themeColors, reports blocked network, allows unsafe-eval only in plugin sandbox, and force-destroys on close', async () => {
  // #4665: plugin sandbox CSP allows unsafe-eval; main app CSP never does.
  assert.match(PLUGIN_UI_CSP, /script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'/)
  assert.match(PLUGIN_UI_CSP, /connect-src 'none'/)
  assert.doesNotMatch(CSP, /'unsafe-eval'/)

  // #4633: themeColors injects standard --figma-color-* tokens and html { height: 100%; }.
  const themed = wrapPluginUiDocument('<!doctype html><html><body style="height:100%"></body></html>', { themeColors: true, theme: 'light' })
  assert.match(themed, /<style id="figma-style">/)
  assert.match(themed, /html \{ height: 100%; \}/)
  assert.match(themed, /--figma-color-bg:/)
  assert.match(themed, /figma-light/)
  const plain = wrapPluginUiDocument('<!doctype html><html><body></body></html>')
  assert.doesNotMatch(plain, /figma-style/)

  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-dl-'))
  try {
    const recoveryRoot = path.join(dir, 'recovery')
    const exportTarget = path.join(dir, 'exported.zip')
    const sent = []
    const windows = []
    const sessionEvents = new EventEmitter()
    let requestPolicy
    const saveCalls = []
    let saveResult = { canceled: false, filePath: exportTarget }
    const host = createPluginUiHost({
      BrowserWindow: class extends EventEmitter {
        constructor(options) {
          super()
          this.options = options
          this.webContents = Object.assign(new EventEmitter(), {
            mainFrame: {},
            setWindowOpenHandler() {},
            send: (...args) => sent.push(args),
          })
          this.destroyed = false
          this.hidden = false
          this.ignoreClose = false
          this.destroyCalls = 0
          windows.push(this)
        }
        isDestroyed() { return this.destroyed }
        loadURL(url) { this.url = url; return Promise.resolve() }
        hide() { this.hidden = true }
        close() {
          if (!this.ignoreClose) {
            this.destroyed = true
            this.emit('closed')
          }
        }
        destroy() {
          this.destroyCalls += 1
          this.destroyed = true
          this.emit('closed')
        }
      },
      session: {
        fromPartition() {
          return Object.assign(sessionEvents, {
            setPermissionRequestHandler() {},
            setPermissionCheckHandler() {},
            setDevicePermissionHandler() {},
            webRequest: { onBeforeRequest: fn => { requestPolicy = fn } },
          })
        },
      },
      ipcMain: { on() {}, handle() {} },
      preloadPath: '/plugin-ui-preload.cjs',
      send: (ch, v) => sent.push([ch, v]),
      dialog: {
        async showSaveDialog(parentOrOptions, maybeOptions) {
          saveCalls.push([parentOrOptions, maybeOptions])
          return saveResult
        },
      },
      getParent: () => ({ isDestroyed: () => false, id: 'main-win' }),
      getLocale: () => 'zh-CN',
      recoveryDir: () => recoveryRoot,
    })

    await host.open({ html: '<p>Export</p>', visible: false, themeColors: true })
    const win = windows[0]

    // Non-frame blob:null/ is allowed; external https:// is cancelled and emits content-free notice (#4629, #4634).
    let blobDecision
    requestPolicy({ url: 'blob:null/abc-123', resourceType: 'other' }, res => { blobDecision = res })
    assert.deepEqual(blobDecision, { cancel: false })

    let httpsDecision
    requestPolicy({ url: 'https://unpkg.com/emoji.json@12.1.0/emoji.json', resourceType: 'script' }, res => { httpsDecision = res })
    assert.deepEqual(httpsDecision, { cancel: true })
    const notices = sent.filter(([ch]) => ch === 'design-desktop:plugin-ui-notice')
    assert.ok(notices.some(([, payload]) => payload.kind === 'network-blocked'))
    assert.equal(JSON.stringify(notices).includes('unpkg.com'), false, 'notice must be content-free')

    // Disallowed executable extension is cancelled and reported (#2765 + #4629).
    let evilPrevented = false
    let evilCancelled = false
    sessionEvents.emit('will-download',
      { preventDefault() { evilPrevented = true } },
      { getURL: () => 'data:text/plain,bad', getFilename: () => 'evil.command', getTotalBytes: () => 10, setSavePath() {}, cancel() { evilCancelled = true } },
      win.webContents,
    )
    assert.equal(evilPrevented, true)
    assert.equal(evilCancelled, true)
    assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-notice', { kind: 'download-rejected' }])

    // Safe export.zip download while Export .zip immediately calls close() (#4629).
    const item = new EventEmitter()
    let stagedPath = null
    item.getURL = () => 'blob:null/export-zip-1'
    item.getFilename = () => 'export.zip'
    item.getTotalBytes = () => 12
    item.getReceivedBytes = () => 12
    item.setSavePath = p => { stagedPath = p }
    item.cancel = () => { throw new Error('valid export must not cancel') }
    sessionEvents.emit('will-download', { preventDefault() {} }, item, win.webContents)
    assert.ok(stagedPath && stagedPath.startsWith(path.join(recoveryRoot, 'pending-plugin-downloads')))
    await writeFile(stagedPath, 'PK\x03\x04zipdata')

    // Simulate Export .zip calling figma.closePlugin() before the staged download completes.
    host.close()
    assert.equal(win.hidden, true)
    assert.equal(win.destroyed, false, 'window stays alive briefly while staged download finishes')

    item.emit('done', {}, 'completed')
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(win.destroyed, true, 'window is destroyed once staged download finishes')
    assert.equal(await readFile(exportTarget, 'utf8'), 'PK\x03\x04zipdata')
    assert.equal(saveCalls.length, 1)
    assert.equal(saveCalls[0][0].id, 'main-win', 'closed plugin windows fall back to the visible app parent')
    assert.equal(saveCalls[0][1].title, '保存插件导出文件')
    assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-notice', { kind: 'download-saved', filename: 'exported.zip' }])

    // #4651: If a frameless Linux window ignores close(), host.close() falls back to destroy().
    await host.open({ html: '<p>Feather</p>' })
    const stuckWin = windows[1]
    stuckWin.ignoreClose = true
    host.close()
    assert.equal(stuckWin.destroyCalls, 1)
    assert.equal(stuckWin.destroyed, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#4631: plugin UI exceeding 512 KiB rejects with PLUGIN_UI_TOO_LARGE and localized size-limit message', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-4631-'))
  try {
    const folder = path.join(dir, 'big-ui')
    await mkdir(folder)
    await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
      name: 'Design Lint', id: 'local.big.ui', api: '1.0.0', main: 'code.js', ui: 'dist/ui.html', editorType: ['figma'],
    }))
    await writeFile(path.join(folder, 'code.js'), 'figma.showUI(__html__)')
    await mkdir(path.join(folder, 'dist'))
    const oversized = 'a'.repeat(PLUGIN_UI_BYTES + 1024)
    await writeFile(path.join(folder, 'dist', 'ui.html'), oversized)

    const host = createPluginDirectoryHost()
    const opened = await host.take(folder)
    let folderErr
    try { await host.read(opened.grant, ['code.js', 'dist/ui.html']) } catch (err) { folderErr = err }
    assert.equal(folderErr?.code, 'PLUGIN_UI_TOO_LARGE')
    assert.equal(resultError(folderErr, 'zh-CN').message, '插件界面文件超过 512 KiB 大小限制。')
    assert.equal(resultError(folderErr, 'en').message, 'The plugin UI file exceeds the 512 KiB size limit.')

    // Archive path must also produce PLUGIN_UI_TOO_LARGE.
    const zipPath = path.join(dir, 'big-ui.zip')
    await writeFile(zipPath, makeZip({
      'manifest.json': JSON.stringify({ name: 'Big Zip', id: 'local.big.zip', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'] }),
      'code.js': 'figma.showUI(__html__)',
      'ui.html': oversized,
    }))
    const zipOpened = await host.takeArchive(zipPath)
    let zipErr
    try { await host.read(zipOpened.grant, ['code.js', 'ui.html']) } catch (err) { zipErr = err }
    assert.equal(zipErr?.code, 'PLUGIN_UI_TOO_LARGE')
    assert.equal(resultError(zipErr, 'zh-CN').message, '插件界面文件超过 512 KiB 大小限制。')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#4666: plugin folder/archive dialogs attach to the active parent window and Linux modal dialog stays on top when parent focuses or directory navigates', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-4666-'))
  try {
    // 1. ipc-plugin-handlers passes live parent window to dialog.showOpenDialog(parent, options)
    const handlers = new Map()
    const openCalls = []
    const mainWin = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: { send() {} } })
    createDesktopPluginHost({
      app: { getPath: () => dir },
      BrowserWindow: class {},
      dialog: {
        async showOpenDialog(...args) {
          openCalls.push(args)
          return { canceled: true, filePaths: [] }
        },
      },
      ipcMain: { on() {}, handle() {} },
      session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } } } },
      here: dir,
      register: (name, fn) => { handlers.set(name, fn) },
      sqliteCodec: {},
      getBackend: () => ({}),
      getWindow: () => mainWin,
      getProfileRoot: () => dir,
      getInterfaceLocale: () => 'zh-CN',
      getInterfaceMode: () => 'figma',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu() {},
      sendCommand() {},
    })
    await handlers.get('plugins-pick')()
    await handlers.get('plugins-pick-archive')()
    assert.equal(openCalls.length, 2)
    assert.equal(openCalls[0][0], mainWin)
    assert.equal(openCalls[0][1].title, '打开 Figma / 原生插件文件夹')
    assert.equal(openCalls[1][0], mainWin)
    assert.equal(openCalls[1][1].title, '加载 Figma / 原生插件压缩包')

    // 2. Linux app file dialog calls moveTop/focus on show, on parent focus, and on directory navigation, and cleans up listener on close.
    const ipcHandlers = new Map()
    const createdWindows = []
    const fileDialog = createLinuxDialogFacade({
      platform: 'linux',
      forceAppDialog: true,
      BrowserWindow: class extends EventEmitter {
        constructor(options) {
          super()
          this.options = options
          this.destroyed = false
          this.moveTopCalls = 0
          this.focusCalls = 0
          this.showCalls = 0
          this.webContents = Object.assign(new EventEmitter(), {
            mainFrame: { url: new URL('linux-file-dialog.html', APP_URL).href },
            setWindowOpenHandler() {},
            setIgnoreMenuShortcuts() {},
          })
          createdWindows.push(this)
        }
        isDestroyed() { return this.destroyed }
        loadURL() { return Promise.resolve() }
        show() { this.showCalls += 1 }
        moveTop() { this.moveTopCalls += 1 }
        focus() { this.focusCalls += 1 }
        destroy() { this.destroyed = true; this.emit('closed') }
      },
      session: {
        fromPartition() {
          return {
            setPermissionCheckHandler() {},
            setPermissionRequestHandler() {},
            on() {},
            webRequest: { onBeforeRequest() {} },
            protocol: { handle() {} },
          }
        },
      },
      ipcMain: { handle(channel, fn) { ipcHandlers.set(channel, fn) } },
      dialog: {},
      getLocale: () => 'zh-CN',
      getHomeDir: () => dir,
    })

    const pending = fileDialog.showOpenDialog(mainWin, { title: '打开 Figma 插件文件夹', properties: ['openDirectory'] })
    await new Promise(resolve => setTimeout(resolve, 20))
    const dialogWin = createdWindows[0]
    assert.equal(dialogWin.options.parent, mainWin)
    assert.equal(dialogWin.options.modal, true)
    assert.ok(dialogWin.showCalls >= 1)
    assert.ok(dialogWin.moveTopCalls >= 1)
    assert.ok(dialogWin.focusCalls >= 1)

    const beforeFocusRaise = dialogWin.moveTopCalls
    mainWin.emit('focus')
    assert.equal(dialogWin.moveTopCalls, beforeFocusRaise + 1)

    // Navigating into a subdirectory also re-raises the dialog window.
    const listHandler = ipcHandlers.get('design-linux-dialog:list')
    const listed = await listHandler({ sender: dialogWin.webContents, senderFrame: dialogWin.webContents.mainFrame }, dir)
    assert.equal(listed.ok, true)
    assert.equal(dialogWin.moveTopCalls, beforeFocusRaise + 2)

    // Closing removes parent focus listener.
    const cancelHandler = ipcHandlers.get('design-linux-dialog:cancel')
    await cancelHandler({ sender: dialogWin.webContents, senderFrame: dialogWin.webContents.mainFrame })
    const result = await pending
    assert.deepEqual(result, { canceled: true, filePaths: [] })
    assert.equal(mainWin.listenerCount('focus'), 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#4780: plugin UI CSP allows local blob images only, hidden blob extraction messages round-trip, and load timeout/cancel stay bounded', async () => {
  const directives = Object.fromEntries(PLUGIN_UI_CSP.split('; ').map(rule => {
    const space = rule.indexOf(' ')
    return [rule.slice(0, space), rule.slice(space + 1)]
  }))
  assert.equal(directives['default-src'], "'none'")
  assert.equal(directives['img-src'], 'data: blob:')
  assert.equal(directives['font-src'], 'data: blob:')
  assert.equal(directives['connect-src'], "'none'")
  assert.equal(directives['frame-src'], "'none'")
  assert.equal(directives['object-src'], "'none'")
  assert.doesNotMatch(PLUGIN_UI_CSP, /(?:img-src|font-src)[^;]*(?:https?:|\*)/)
  assert.doesNotMatch(CSP, /'unsafe-eval'/)
  assert.equal(PLUGIN_UI_LOAD_TIMEOUT_MS, 10_000)

  const wrapped = wrapPluginUiDocument('<!doctype html><html><body>extract</body></html>')
  assert.ok(wrapped.includes(`content="${PLUGIN_UI_CSP}"`))

  const sent = []
  const windows = []
  const listeners = new Map()
  let requestPolicy
  let headersPolicy
  let resolveLoad
  let deferNext = false
  let neverNext = false
  const host = createPluginUiHost({
    loadTimeoutMs: 40,
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        this.destroyed = false
        this.deferLoad = deferNext
        this.neverLoad = neverNext
        deferNext = false
        neverNext = false
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) {
        this.url = url
        this.webContents.mainFrame.url = url
        if (this.neverLoad) return new Promise(() => {})
        if (this.deferLoad) return new Promise(resolve => { resolveLoad = resolve })
        return Promise.resolve()
      }
      close() {
        if (this.destroyed) return
        this.destroyed = true
        this.emit('closed')
      }
      destroy() {
        if (this.destroyed) return
        this.destroyed = true
        this.emit('closed')
      }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setDevicePermissionHandler() {},
          webRequest: {
            onBeforeRequest: fn => { requestPolicy = fn },
            onHeadersReceived: fn => { headersPolicy = fn },
          },
        }
      },
    },
    ipcMain: {
      on: (name, fn) => listeners.set(name, fn),
      handle: (name, fn) => listeners.set(name, fn),
    },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })

  // Hidden visible:false UI opens, queues the image-bytes post until load finishes,
  // then delivers the exact bytes for the plugin's blob image extraction.
  deferNext = true
  const opening = host.open({ html: '<p>extract</p>', visible: false })
  const win = windows[0]
  assert.equal(win.options.show, false)
  const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  host.post({ type: 'extract', bytes: imageBytes })
  assert.equal(sent.length, 0)
  resolveLoad()
  await opening
  const delivered = sent.find(([channel]) => channel === 'design-desktop:plugin-ui-deliver')
  assert.equal(delivered?.[1]?.pluginMessage?.type, 'extract')
  assert.deepEqual(Array.from(delivered[1].pluginMessage.bytes), Array.from(imageBytes))

  // Only local blob:null/ image subresources are allowed; remote blobs, frames,
  // data:text/html, and network images stay blocked with content-free notices.
  let decision
  requestPolicy({ url: 'blob:null/11111111-1111-4111-8111-111111111111', resourceType: 'image' }, result => { decision = result })
  assert.deepEqual(decision, { cancel: false })
  requestPolicy({ url: 'blob:https://evil.test/11111111-1111-4111-8111-111111111111', resourceType: 'image' }, result => { decision = result })
  assert.deepEqual(decision, { cancel: true })
  requestPolicy({ url: 'blob:null/11111111-1111-4111-8111-111111111111', resourceType: 'subFrame' }, result => { decision = result })
  assert.deepEqual(decision, { cancel: true })
  requestPolicy({ url: 'data:image/png;base64,iVBORw0KGgo=', resourceType: 'image' }, result => { decision = result })
  assert.deepEqual(decision, { cancel: false })
  requestPolicy({ url: 'data:text/html,<script>evil()</script>', resourceType: 'image' }, result => { decision = result })
  assert.deepEqual(decision, { cancel: true })
  requestPolicy({ url: 'https://evil.test/pixel.png', resourceType: 'image' }, result => { decision = result })
  assert.deepEqual(decision, { cancel: true })
  const notices = sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-notice')
  assert.ok(notices.some(([, payload]) => payload.kind === 'network-blocked'))
  assert.equal(JSON.stringify(notices).includes('evil.test'), false)

  let enforcedHeaders
  headersPolicy({
    responseHeaders: { 'Content-Security-Policy': ['default-src *'], 'X-Keep': ['1'] },
  }, result => { enforcedHeaders = result })
  assert.deepEqual(enforcedHeaders.responseHeaders['Content-Security-Policy'], [PLUGIN_UI_CSP])
  assert.deepEqual(enforcedHeaders.responseHeaders['X-Keep'], ['1'])

  // UI -> plugin color reply reaches the editor host after extraction.
  const messageHandler = listeners.get('design-desktop:plugin-ui-message')
  const trustedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  messageHandler(trustedEvent, { pluginMessage: { type: 'colors', colors: ['#112233', '#445566'] } })
  assert.deepEqual(sent.at(-1), [
    'design-desktop:plugin-ui-message',
    { pluginMessage: { type: 'colors', colors: ['#112233', '#445566'] } },
  ])

  // Cancelling while loadURL is still pending closes the window, rejects the open,
  // and drops queued posts even if the stale load later resolves.
  deferNext = true
  const cancelledOpening = host.open({ html: '<p>cancel</p>', visible: false })
  const cancelledWin = windows[1]
  assert.equal(cancelledWin.destroyed, false)
  host.post({ type: 'late-after-cancel' })
  const deliversBeforeCancel = sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-deliver').length
  host.close()
  assert.equal(cancelledWin.destroyed, true)
  await assert.rejects(cancelledOpening, /closed before loading finished/)
  resolveLoad()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-deliver').length, deliversBeforeCancel)

  // A stalled load fails closed at the host-owned timeout and closes the window.
  neverNext = true
  const timedOut = host.open({ html: '<p>timeout</p>', visible: false })
  const timeoutWin = windows[2]
  await assert.rejects(timedOut, /host timeout/)
  assert.equal(timeoutWin.destroyed, true)
  assert.ok(sent.some(([channel, value]) => channel === 'design-desktop:plugin-ui-closed' && value.closed === true))
})

test('#4780: hidden plugin UI preload flushes pending host messages when load events are delayed and forwards blob replies', async () => {
  let fallback = null
  let fallbackDelay = null
  const env = loadPreloadInMockWindow({
    readyState: 'loading',
    onTimeoutScheduled: (fn, delay) => {
      if (delay >= 1000) {
        fallback = fn
        fallbackDelay = delay
      }
    },
  })
  try {
    const received = []
    env.mockWindow.onmessage = event => { received.push(event.data) }
    assert.equal(typeof fallback, 'function', 'preload must arm a bounded incoming fallback timer')
    assert.equal(fallbackDelay, 2000)

    const deliver = env.ipcHandlers.get('design-desktop:plugin-ui-deliver')
    const imageBytes = new Uint8Array([137, 80, 78, 71])
    deliver({}, { pluginMessage: { type: 'extract', bytes: imageBytes } })
    assert.equal(received.length, 0, 'message waits for load/mount while load events are pending')

    fallback()
    assert.equal(received.length, 1)
    assert.equal(received[0].pluginMessage.type, 'extract')
    assert.deepEqual(Array.from(received[0].pluginMessage.bytes), [137, 80, 78, 71])

    // UI replies with extracted colors without self-echoing onto its own onmessage.
    received.length = 0
    env.mockWindow.parent.postMessage({ pluginMessage: { type: 'colors', colors: ['#112233'] } }, '*')
    assert.equal(received.length, 0)
    assert.deepEqual(env.ipcSent.at(-1), [
      'design-desktop:plugin-ui-message',
      { pluginMessage: { type: 'colors', colors: ['#112233'] } },
    ])
  } finally {
    env.restore()
  }
})


test('#5436: plugin-ui-preload intercepts window.confirm/prompt with app-owned in-window modals and fails closed', async () => {
  const env = loadPreloadInMockWindow({ readyState: 'loading', lang: 'en' })
  try {
    assert.equal(env.mockWindow.confirm('Apply this change?'), false)
    assert.equal(env.mountedNodes.length, 1)
    const confirmHost = env.mountedNodes[0]
    assert.equal(confirmHost.getAttribute('data-futureox-plugin-alert'), '1')
    assert.equal(confirmHost.getAttribute('data-futureox-plugin-dialog'), 'confirm')
    const confirmCard = confirmHost._shadow.children[1].children[0]
    assert.equal(confirmCard.getAttribute('role'), 'alertdialog')
    assert.equal(confirmCard.children[0].textContent, 'Apply this change?')
    const confirmActions = confirmCard.children[1]
    assert.equal(confirmActions.children[0].textContent, 'Cancel')
    assert.equal(confirmActions.children[1].textContent, 'OK')
    assert.equal(confirmActions.children[0].focused, true)
    confirmActions.children[1].click()
    assert.equal(env.mountedNodes.length, 0)

    assert.equal(env.mockWindow.prompt('Rename layer', 'Home'), null)
    assert.equal(env.mountedNodes.length, 1)
    const promptHost = env.mountedNodes[0]
    assert.equal(promptHost.getAttribute('data-futureox-plugin-dialog'), 'prompt')
    const promptCard = promptHost._shadow.children[1].children[0]
    assert.equal(promptCard.getAttribute('role'), 'alertdialog')
    assert.equal(promptCard.children[0].textContent, 'Rename layer')
    assert.equal(promptCard.children[1].value, 'Home')
    for (const options of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }]) {
      env.mockWindow.dispatchEvent('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, ...options })
      assert.equal(env.mountedNodes.length, 1)
    }
    env.mockWindow.dispatchEvent('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} })
    assert.equal(env.mountedNodes.length, 0)

    // Text is bounded so a plugin cannot force unbounded DOM text.
    env.mockWindow.confirm('x'.repeat(5000))
    assert.equal(env.mountedNodes[0]._shadow.children[1].children[0].children[0].textContent.length, 2000)
  } finally {
    env.restore()
  }
})

test('#5847: plugin-ui-preload blocks file/directory pickers and file input clicks while preserving normal clicks', async () => {
  const env = loadPreloadInMockWindow({ readyState: 'loading', lang: 'en' })
  try {
    assert.equal(typeof env.mockWindow.showOpenFilePicker, 'function')
    assert.equal(typeof env.mockWindow.showSaveFilePicker, 'function')
    assert.equal(typeof env.mockWindow.showDirectoryPicker, 'function')
    await assert.rejects(env.mockWindow.showOpenFilePicker(), error => error?.name === 'NotAllowedError')
    await assert.rejects(env.mockWindow.showSaveFilePicker(), error => error?.name === 'NotAllowedError')
    await assert.rejects(env.mockWindow.showDirectoryPicker(), error => error?.name === 'NotAllowedError')

    let prevented = 0
    let stopped = 0
    const fileClick = {
      target: { tagName: 'INPUT', type: 'file', parentElement: null, parentNode: null },
      preventDefault() { prevented += 1 },
      stopPropagation() { stopped += 1 },
      stopImmediatePropagation() { stopped += 1 },
    }
    env.mockDocument.dispatchEvent('click', fileClick)
    assert.equal(prevented, 1)
    assert.ok(stopped >= 1)

    for (const type of ['file', 'color', 'text']) {
      let preventedInShadow = 0
      const target = { tagName: 'DIV' }
      env.mockDocument.dispatchEvent('click', {
        target, composedPath: () => [{ tagName: 'INPUT', type }, {}, target],
        preventDefault() { preventedInShadow++ },
      })
      assert.equal(preventedInShadow, type === 'text' ? 0 : 1)
    }

    let labelPrevented = 0
    env.mockDocument.dispatchEvent('click', {
      target: { tagName: 'LABEL', control: { tagName: 'INPUT', type: 'file' } },
      preventDefault() { labelPrevented += 1 },
      stopPropagation() {},
      stopImmediatePropagation() {},
    })
    assert.equal(labelPrevented, 1, 'labels associated with a file input must not open the picker')

    let normalPrevented = 0
    const normalClick = {
      target: { tagName: 'BUTTON', type: 'button', parentElement: null, parentNode: null },
      preventDefault() { normalPrevented += 1 },
      stopPropagation() {},
      stopImmediatePropagation() {},
    }
    env.mockDocument.dispatchEvent('click', normalClick)
    assert.equal(normalPrevented, 0)

    const fileInput = new env.MockHTMLInputElement('file')
    fileInput.click()
    env.mockWindow.HTMLElement.prototype.click.call(fileInput)
    assert.equal(fileInput.clicks, 0, 'programmatic file input click must stay blocked')
    assert.throws(() => fileInput.showPicker(), error => error?.name === 'NotAllowedError')
    const colorInput = new env.MockHTMLInputElement('color')
    colorInput.click()
    env.mockWindow.HTMLElement.prototype.click.call(colorInput)
    assert.equal(colorInput.clicks, 0, 'programmatic color input click must stay blocked')
    assert.throws(() => colorInput.showPicker(), error => error?.name === 'NotAllowedError')
    let colorPrevented = 0
    const colorClick = {
      target: { tagName: 'INPUT', type: 'color', parentElement: null, parentNode: null },
      preventDefault() { colorPrevented += 1 },
      stopPropagation() {},
      stopImmediatePropagation() {},
    }
    env.mockDocument.dispatchEvent('click', colorClick)
    assert.equal(colorPrevented, 1, 'native color input clicks must stay blocked')
    const textInput = new env.MockHTMLInputElement('text')
    textInput.click()
    assert.equal(textInput.clicks, 1, 'non-picker input clicks must remain intact')
    env.mockWindow.HTMLElement.prototype.click.call(textInput)
    assert.equal(textInput.clicks, 2)
    textInput.showPicker()
    assert.equal(textInput.pickers, 1)
  } finally {
    env.restore()
  }
})
