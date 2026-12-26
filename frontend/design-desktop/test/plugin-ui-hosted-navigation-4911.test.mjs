import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { createPluginUiHost } from '../src/plugin-ui.mjs'
import { createPluginUiNavigationPolicy } from '../src/plugin-ui-network.mjs'
import { classifyDiagnostic } from '../src/diagnostic-store.mjs'

function makeWindowClass({ navigateTo = null, rejectWith = null, onLoad = null } = {}) {
  return class MockBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send() {},
      })
      this.destroyed = false
      this.navigationEvents = []
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.mainFrame.url = url
      onLoad?.(this, url)
      if (navigateTo) {
        const event = { url: navigateTo, isMainFrame: true, preventDefault() { this.prevented = true } }
        this.navigationEvents.push(event)
        this.webContents.emit('will-navigate', event)
        if (!event.prevented) {
          this.url = navigateTo
          this.webContents.mainFrame.url = navigateTo
          this.webContents.emit('did-navigate', {}, navigateTo)
        } else if (rejectWith) {
          return Promise.reject(rejectWith)
        }
      }
      if (rejectWith && !navigateTo) return Promise.reject(rejectWith)
      return Promise.resolve()
    }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
}

function makeSession() {
  const policies = {}
  const sessionEvents = new EventEmitter()
  return {
    policies,
    sessionEvents,
    session: {
      fromPartition() {
        return Object.assign(sessionEvents, {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setDevicePermissionHandler() {},
          webRequest: {
            onBeforeRequest: fn => { policies.request = fn },
            onHeadersReceived: fn => { policies.headers = fn },
          },
        })
      },
    },
  }
}

test('#4911 official hosted sample navigates from data: UI to localhost:4004 under a wildcard grant while external navigation stays blocked', async () => {
  const sent = []
  const reported = []
  const windows = []
  const listeners = new Map()
  const { session, policies } = makeSession()
  const BrowserWindow = makeWindowClass({
    navigateTo: 'http://localhost:4004/',
    rejectWith: new Error('ERR_FAILED (-2) loading http://localhost:4004/'),
  })
  const host = createPluginUiHost({
    BrowserWindow: class extends BrowserWindow {
      constructor(options) {
        super(options)
        windows.push(this)
      }
    },
    session,
    ipcMain: {
      on: (name, fn) => listeners.set(name, fn),
      handle: (name, fn) => listeners.set(name, fn),
    },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
    reportError: operation => reported.push(operation),
    network: () => ({ fetch: async () => ({ status: 200, headers: {}, url: 'https://api.example.test', base64: '' }), close() {} }),
  })

  // The official drag-and-drop-hosted manifest declares allowedDomains: ["*"].
  await host.open({
    html: "<script>window.location = 'http://localhost:4004'</script>",
    title: 'drag-and-drop-hosted',
    allowedDomains: ['*'],
  })
  const win = windows[0]
  assert.equal(win.url, 'http://localhost:4004/')
  assert.equal(win.navigationEvents.length, 1)
  assert.equal(win.navigationEvents[0].prevented, undefined, 'granted localhost navigation must not be cancelled')
  assert.deepEqual(reported, [])
  assert.equal(win.options.webPreferences.sandbox, true)
  assert.equal(win.options.webPreferences.contextIsolation, true)
  assert.equal(win.options.webPreferences.nodeIntegration, false)

  // Main-frame requests to the granted hosted UI load; external, other
  // schemes, subframes, and remote resources remain blocked.
  let decision
  policies.request({ url: 'http://localhost:4004/', resourceType: 'mainFrame' }, value => { decision = value })
  assert.deepEqual(decision, { cancel: false })
  policies.request({ url: 'http://localhost:4004/index.html', resourceType: 'mainFrame' }, value => { decision = value })
  assert.deepEqual(decision, { cancel: false })
  for (const blocked of [
    { url: 'http://evil.test/', resourceType: 'mainFrame' },
    { url: 'https://evil.test/plugin', resourceType: 'mainFrame' },
    { url: 'http://localhost:4004/', resourceType: 'subFrame' },
    { url: 'file:///etc/passwd', resourceType: 'mainFrame' },
    { url: 'data:text/html,<script>evil()</script>', resourceType: 'mainFrame' },
    { url: 'https://evil.test/script.js', resourceType: 'script' },
  ]) {
    policies.request(blocked, value => { decision = value })
    assert.deepEqual(decision, { cancel: true }, `expected ${blocked.url} to be blocked`)
  }

  // Hosted-page navigation events remain checked against the same policy.
  const allowedNavigate = { url: 'http://localhost:4004/next', isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-navigate', allowedNavigate)
  assert.equal(allowedNavigate.prevented, undefined)
  const allowedFrame = { url: 'http://localhost:4004/next', isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-frame-navigate', allowedFrame)
  assert.equal(allowedFrame.prevented, undefined)
  const allowedRedirect = { url: 'http://localhost:4004/index.html', isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-redirect', allowedRedirect)
  assert.equal(allowedRedirect.prevented, undefined)
  for (const blocked of ['https://evil.test/', 'javascript:alert(1)', 'data:text/html,<p>x</p>']) {
    for (const name of ['will-navigate', 'will-redirect']) {
      const event = { url: blocked, isMainFrame: true, preventDefault() { this.prevented = true } }
      win.webContents.emit(name, event)
      assert.equal(event.prevented, true, `${name} must block ${blocked}`)
    }
    const subframe = { url: blocked, isMainFrame: false, preventDefault() { this.prevented = true } }
    win.webContents.emit('will-frame-navigate', subframe)
    assert.equal(subframe.prevented, true)
  }

  // IPC trust follows the granted hosted URL, not stale initial data URL.
  const message = listeners.get('design-desktop:plugin-ui-message')
  const trusted = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  message(trusted, { pluginMessage: { type: 'hosted-ok' } })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-message', { pluginMessage: { type: 'hosted-ok' } }])
  const spoofed = { sender: win.webContents, senderFrame: { url: 'https://evil.test/' } }
  const count = sent.length
  message(spoofed, { pluginMessage: { type: 'spoofed' } })
  assert.equal(sent.length, count)

  // Explicit HTTPS grants work for hosted UIs without opening wildcard HTTP.
  const policy = createPluginUiNavigationPolicy(['https://plugin.example.test/app'])
  assert.equal(policy.allows('https://plugin.example.test/app/index.html'), true)
  assert.equal(policy.allows('https://plugin.example.test/app'), true)
  assert.equal(policy.allows('https://plugin.example.test/application'), false)
  assert.equal(policy.allows('https://other.example.test/app/'), false)
  assert.equal(policy.allows('http://plugin.example.test/app/'), false)
  const local = createPluginUiNavigationPolicy(['http://localhost:4004'])
  assert.equal(local.allows('http://localhost:4004/index.html'), true)
  assert.equal(local.allows('http://localhost:5000/'), false)
  assert.equal(local.allows('http://127.0.0.1:4004/'), false)
  assert.equal(local.allows('https://localhost:4004/'), false)
  host.close()
})

test('#4911 blocked hosted navigation rejects with a bounded code/message and no URL in the IPC error', async () => {
  const sent = []
  const reported = []
  const windows = []
  const { session } = makeSession()
  const evilTarget = 'https://evil.test/secret?token=abc123'
  const host = createPluginUiHost({
    BrowserWindow: class extends makeWindowClass({
      navigateTo: evilTarget,
      rejectWith: new Error(`ERR_FAILED (-2) loading ${evilTarget}`),
    }) {
      constructor(options) {
        super(options)
        windows.push(this)
      }
    },
    session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
    reportError: operation => reported.push(operation),
  })
  await assert.rejects(
    () => host.open({ html: '<p>hosted</p>', allowedDomains: ['*'] }),
    error => {
      assert.equal(error.code, 'PLUGIN_UI_NAVIGATION_BLOCKED')
      assert.equal(error.message, 'Plugin UI navigation was blocked by host policy')
      assert.equal(JSON.stringify(error.message).includes('evil.test'), false)
      assert.equal(JSON.stringify(error.message).includes('ERR_FAILED'), false)
      return true
    },
  )
  assert.equal(windows[0].destroyed, true)
  assert.deepEqual(reported, ['plugin-ui-load'])
  assert.equal(sent.some(([channel]) => channel === 'design-desktop:plugin-ui-message'), false)

  // Timeout failures are also bounded and classified.
  const timedOutReported = []
  const neverHost = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
        this.destroyed = false
      }
      isDestroyed() { return this.destroyed }
      loadURL() { return new Promise(() => {}) }
      close() { this.destroyed = true; this.emit('closed') }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    session: makeSession().session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError: operation => timedOutReported.push(operation),
    loadTimeoutMs: 5,
  })
  await assert.rejects(
    () => neverHost.open({ html: '<p>timeout</p>', allowedDomains: [] }),
    error => error.code === 'PLUGIN_UI_LOAD_TIMEOUT' && /host timeout/.test(error.message) && !/timeout.*http/i.test(error.message),
  )
  assert.deepEqual(timedOutReported, ['plugin-ui-load'])

  // Diagnostic codes stay specific instead of falling back to OPERATION_FAILED.
  assert.equal(classifyDiagnostic({ code: 'PLUGIN_UI_NAVIGATION_BLOCKED' }), 'PLUGIN_UI_NAVIGATION_BLOCKED')
  assert.equal(classifyDiagnostic({ code: 'PLUGIN_UI_LOAD_TIMEOUT' }), 'PLUGIN_UI_LOAD_TIMEOUT')
})

test('#4911 plugin UI preload keeps the sandbox bridge for granted hosted http(s) pages', async () => {
  const vm = await import('node:vm')
  const preloadPath = fileURLToPath(new URL('../src/plugin-ui-preload.cjs', import.meta.url))
  const preloadCode = await readFile(preloadPath, 'utf8')
  for (const protocol of ['http:', 'https:']) {
    const ipcSent = []
    let guestMessage = null
    const messageListeners = []
    function nativePostMessage(data) {
      const event = { data, source: fakeWindow }
      if (typeof guestMessage === 'function') guestMessage(event)
      for (const fn of messageListeners) fn(event)
    }
    function FakeWindow() {}
    FakeWindow.prototype.postMessage = nativePostMessage
    const fakeWindow = Object.create(FakeWindow.prototype)
    fakeWindow.Window = FakeWindow
    fakeWindow.top = fakeWindow
    fakeWindow.parent = fakeWindow
    fakeWindow.location = { protocol }
    fakeWindow.fetch = async () => { throw new Error('unexpected fetch') }
    fakeWindow.addEventListener = (type, fn) => { if (type === 'message') messageListeners.push(fn) }
    Object.defineProperty(fakeWindow, 'onmessage', {
      get: () => guestMessage,
      set: fn => { guestMessage = fn },
      configurable: true,
    })
    const electronStub = {
      contextBridge: {
        exposeInMainWorld(name, value) { fakeWindow[name] = value },
        executeInMainWorld({ func }) {
          vm.runInContext(`(${func.toString()})()`, vm.createContext({
            window: fakeWindow, Object, Reflect, Request: globalThis.Request, Response: globalThis.Response,
            URL: globalThis.URL, Uint8Array, TypeError, atob: globalThis.atob,
          }))
        },
      },
      ipcRenderer: {
        send(channel, payload) { ipcSent.push([channel, payload]) },
        on() {},
        invoke() { return Promise.resolve({ ok: false, error: 'blocked' }) },
      },
    }
    const preloadWindow = { top: null, location: fakeWindow.location, postMessage: nativePostMessage }
    preloadWindow.top = preloadWindow
    const wrapper = vm.runInNewContext(`(function(require, window) {\n${preloadCode}\n})`, { Object, Set })
    wrapper(id => {
      if (id === 'electron') return electronStub
      throw new Error(`unexpected require: ${id}`)
    }, preloadWindow)
    assert.equal('__futureoxPluginSendMessage' in fakeWindow, false)
    fakeWindow.parent.postMessage({ pluginMessage: { type: 'hosted-ui' } }, '*')
    assert.deepEqual(JSON.parse(JSON.stringify(ipcSent)), [
      ['design-desktop:plugin-ui-message', { pluginMessage: { type: 'hosted-ui' } }],
    ])
  }
})

test('#4911 plugins-ui-open returns localized bounded failure without leaking a blocked target URL', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-hosted-ui-4911-'))
  try {
    const folder = path.join(root, 'plugins', 'hosted')
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
      name: 'Hosted UI', id: 'local.hosted.ui', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      editorType: ['figma'], networkAccess: { allowedDomains: ['*'] },
    }))
    await writeFile(path.join(folder, 'code.js'), 'figma.showUI(__html__)')
    await writeFile(path.join(folder, 'ui.html'), "<script>window.location = 'https://evil.test/private?token=secret'</script>")
    const handlers = new Map()
    const win = { isDestroyed: () => false, webContents: { send() {} } }
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: makeWindowClass({
        navigateTo: 'https://evil.test/private?token=secret',
        rejectWith: new Error('ERR_FAILED (-2) loading https://evil.test/private?token=secret'),
      }),
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: makeSession().session,
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => win,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })
    const listed = await handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    const blocked = await handlers.get('plugins-ui-open')({
      html: "<script>window.location = 'https://evil.test/private?token=secret'</script>",
      grant: listed.plugins[0].grant,
    })
    assert.equal(blocked.status, 'error')
    assert.equal(blocked.code, 'PLUGIN_UI_NAVIGATION_BLOCKED')
    assert.equal(blocked.message, 'The plugin UI navigation is outside its host policy.')
    assert.equal(JSON.stringify(blocked).includes('evil.test'), false)
    assert.equal(JSON.stringify(blocked).includes('token=secret'), false)
    desktopHost.onWindowClosed()
    await desktopHost.closeWatcher()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#4957 drag-and-drop-hosted stays open when themeColors initial data: load is aborted (-3) by authorized localhost:4004 navigation', async () => {
  const reported = []
  const windows = []
  const { session } = makeSession()
  class AbortedRedirectWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send() {},
      })
      this.destroyed = false
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.mainFrame.url = url
      const navEvent = { url: 'http://localhost:4004/', isMainFrame: true, preventDefault() { this.prevented = true } }
      this.webContents.emit('will-navigate', navEvent)
      assert.equal(navEvent.prevented, undefined)
      queueMicrotask(() => {
        this.url = 'http://localhost:4004/'
        this.webContents.mainFrame.url = 'http://localhost:4004/'
        this.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://localhost:4004/', true)
        this.webContents.emit('did-navigate', {}, 'http://localhost:4004/')
        this.webContents.emit('did-finish-load')
      })
      return Promise.reject(Object.assign(new Error("ERR_ABORTED (-3) loading 'http://localhost:4004/'"), { code: 'ERR_ABORTED', errno: -3 }))
    }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const host = createPluginUiHost({
    BrowserWindow: AbortedRedirectWindow,
    session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError: op => reported.push(op),
  })
  await host.open({
    html: "<script>window.location = 'http://localhost:4004'</script>",
    title: 'drag-and-drop-hosted',
    themeColors: true,
    allowedDomains: ['*'],
  })
  assert.equal(windows[0].destroyed, false)
  assert.equal(windows[0].url, 'http://localhost:4004/')
  assert.deepEqual(reported, [])
  host.close()

  // Real connection failure after authorized redirect still fails closed
  const failedReported = []
  const failedWindows = []
  class FailedRedirectWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
      this.destroyed = false
      failedWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      const navEvent = { url: 'http://localhost:4004/', isMainFrame: true, preventDefault() { this.prevented = true } }
      this.webContents.emit('will-navigate', navEvent)
      queueMicrotask(() => {
        this.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://localhost:4004/', true)
      })
      return Promise.reject(Object.assign(new Error("ERR_ABORTED (-3) loading 'http://localhost:4004/'"), { code: 'ERR_ABORTED', errno: -3 }))
    }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const failHost = createPluginUiHost({
    BrowserWindow: FailedRedirectWindow,
    session: makeSession().session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError: op => failedReported.push(op),
  })
  await assert.rejects(
    () => failHost.open({ html: "<script>window.location = 'http://localhost:4004'</script>", themeColors: true, allowedDomains: ['*'] }),
    error => error.code === 'PLUGIN_UI_LOAD_FAILED',
  )
  assert.equal(failedWindows[0].destroyed, true)
  assert.deepEqual(failedReported, ['plugin-ui-load'])
})

test('#4957 real Electron event order: did-start-navigation aborts loadURL (-3) before will-navigate and ignores superseded data: did-finish-load', async () => {
  const reported = []
  const windows = []
  const delivered = []
  const { session } = makeSession()
  class RealOrderElectronWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send: (channel, payload) => delivered.push([channel, payload]),
      })
      this.destroyed = false
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.mainFrame.url = url
      // Real Electron order: did-start-navigation fires BEFORE loadURL rejects (-3),
      // while will-frame-navigate and will-navigate fire AFTER the rejection,
      // followed by a superseded data: did-finish-load before the hosted commit.
      this.webContents.emit('did-start-navigation', { url, isSameDocument: false, isMainFrame: true }, url, false, true)
      this.webContents.emit('did-navigate', {}, url)
      this.webContents.emit('did-start-navigation', { url: 'http://localhost:4004/', isSameDocument: false, isMainFrame: true }, 'http://localhost:4004/', false, true)
      queueMicrotask(() => {
        const frameEv = { url: 'http://localhost:4004/', isMainFrame: true, preventDefault() { this.prevented = true } }
        const navEv = { url: 'http://localhost:4004/', isMainFrame: true, preventDefault() { this.prevented = true } }
        this.webContents.emit('will-frame-navigate', frameEv)
        this.webContents.emit('will-navigate', navEv)
        assert.equal(frameEv.prevented, undefined)
        assert.equal(navEv.prevented, undefined)
        // Superseded data: did-finish-load must NOT settle open() or flush queued messages early.
        this.webContents.emit('did-finish-load')
        assert.equal(delivered.length, 0, 'queued startup messages must wait until hosted page commits')
        this.url = 'http://localhost:4004/'
        this.webContents.mainFrame.url = 'http://localhost:4004/'
        this.webContents.emit('did-navigate', {}, 'http://localhost:4004/')
        this.webContents.emit('did-finish-load')
      })
      return Promise.reject(Object.assign(new Error("ERR_ABORTED (-3) loading 'http://localhost:4004/'"), { code: 'ERR_ABORTED', errno: -3 }))
    }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const host = createPluginUiHost({
    BrowserWindow: RealOrderElectronWindow,
    session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError: op => reported.push(op),
    platform: 'linux',
  })
  const pending = host.open({
    html: "<script>window.location = 'http://localhost:4004'</script>",
    title: 'drag-and-drop-hosted',
    themeColors: true,
    allowedDomains: ['*'],
  })
  host.post({ type: 'startup-ping' })
  await pending
  assert.equal(windows[0].destroyed, false)
  assert.equal(windows[0].url, 'http://localhost:4004/')
  assert.deepEqual(reported, [])
  assert.deepEqual(delivered, [['design-desktop:plugin-ui-deliver', { pluginMessage: { type: 'startup-ping' } }]])
  host.close()

  // Dead localhost port after superseded data: did-finish-load still fails closed.
  const deadWindows = []
  const deadReported = []
  class DeadPortRealOrderWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
      this.destroyed = false
      deadWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.emit('did-start-navigation', { url: 'http://localhost:4004/', isSameDocument: false, isMainFrame: true })
      queueMicrotask(() => {
        this.webContents.emit('will-frame-navigate', { url: 'http://localhost:4004/', isMainFrame: true, preventDefault() {} })
        this.webContents.emit('will-navigate', { url: 'http://localhost:4004/', isMainFrame: true, preventDefault() {} })
        this.webContents.emit('did-finish-load')
        this.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://localhost:4004/', true)
      })
      return Promise.reject(Object.assign(new Error("ERR_ABORTED (-3) loading 'http://localhost:4004/'"), { code: 'ERR_ABORTED', errno: -3 }))
    }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const deadHost = createPluginUiHost({
    BrowserWindow: DeadPortRealOrderWindow,
    session: makeSession().session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError: op => deadReported.push(op),
  })
  await assert.rejects(
    () => deadHost.open({ html: "<script>window.location = 'http://localhost:4004'</script>", themeColors: true, allowedDomains: ['*'] }),
    error => error.code === 'PLUGIN_UI_LOAD_FAILED',
  )
  assert.equal(deadWindows[0].destroyed, true)
  assert.deepEqual(deadReported, ['plugin-ui-load'])

  // Unauthorized external target aborted before will-navigate classifies as PLUGIN_UI_NAVIGATION_BLOCKED.
  const blockedWindows = []
  class BlockedRealOrderWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
      this.destroyed = false
      blockedWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.emit('did-start-navigation', { url: 'https://evil.test/secret', isSameDocument: false, isMainFrame: true })
      return Promise.reject(Object.assign(new Error("ERR_ABORTED (-3) loading 'https://evil.test/secret'"), { code: 'ERR_ABORTED', errno: -3 }))
    }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const blockedHost = createPluginUiHost({
    BrowserWindow: BlockedRealOrderWindow,
    session: makeSession().session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError() {},
  })
  await assert.rejects(
    () => blockedHost.open({ html: "<script>window.location = 'https://evil.test/secret'</script>", themeColors: true, allowedDomains: ['*'] }),
    error => error.code === 'PLUGIN_UI_NAVIGATION_BLOCKED',
  )
  assert.equal(blockedWindows[0].destroyed, true)
})

test('#4957 multi-window onBeforeRequest resolves policy by webContentsId instead of newestOpenWindow', async () => {
  let nextId = 10
  const { session, policies } = makeSession()
  class MultiIdWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), {
        id: ++nextId,
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send() {},
      })
      this.destroyed = false
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) { this.url = url; this.webContents.mainFrame.url = url; return Promise.resolve() }
    close() { this.destroyed = true; this.emit('closed') }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const host = createPluginUiHost({
    BrowserWindow: MultiIdWindow,
    session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
  })
  await host.open({ html: '<p>hosted</p>', pluginId: 'hosted.one', allowedDomains: ['http://localhost:4004'] })
  await host.open({ html: '<p>offline</p>', pluginId: 'offline.two', allowedDomains: [] })
  let allowedDecision
  policies.request({ url: 'http://localhost:4004/', resourceType: 'mainFrame', webContentsId: 11 }, value => { allowedDecision = value })
  assert.deepEqual(allowedDecision, { cancel: false })
  let deniedDecision
  policies.request({ url: 'http://localhost:4004/', resourceType: 'mainFrame', webContentsId: 12 }, value => { deniedDecision = value })
  assert.deepEqual(deniedDecision, { cancel: true })
  host.close()
})

test('#6929 forceCloseWindow uses direct destroy without close() race, drains webContents teardown before next open, and handles render-process-gone', async () => {
  const events = []
  const windows = []
  const delivered = []
  const reported = []
  const { session } = makeSession()
  class AsyncTeardownWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.id = windows.length + 1
      this.destroyed = false
      this.wcDestroyed = false
      this.closeCalls = 0
      this.destroyCalls = 0
      const self = this
      this.webContents = Object.assign(new EventEmitter(), {
        id: this.id,
        mainFrame: { url: '' },
        isDestroyed: () => self.wcDestroyed,
        setWindowOpenHandler() {},
        send: (channel, payload) => delivered.push([self.id, channel, payload]),
      })
      windows.push(this)
      events.push(`create:${this.id}`)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.mainFrame.url = url
      return Promise.resolve()
    }
    close() {
      this.closeCalls += 1
      events.push(`close:${this.id}`)
    }
    destroy() {
      this.destroyCalls += 1
      events.push(`destroy:${this.id}`)
      this.destroyed = true
      this.emit('closed')
      setTimeout(() => {
        this.wcDestroyed = true
        events.push(`wc-destroyed:${this.id}`)
        this.webContents.emit('destroyed')
      }, 15)
    }
  }
  const host = createPluginUiHost({
    BrowserWindow: AsyncTeardownWindow,
    session,
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    reportError: op => reported.push(op),
  })

  await host.open({ html: '<p>first</p>', pluginId: 'p1', allowedDomains: [] })
  host.close()
  assert.equal(windows[0].closeCalls, 0, 'forceCloseWindow must not invoke close() before destroy()')
  assert.equal(windows[0].destroyCalls, 1)

  // Immediate reopen must wait until win 1's webContents emits 'destroyed' before constructing win 2.
  const secondOpen = host.open({ html: '<p>second</p>', pluginId: 'p1', allowedDomains: [] })
  host.post({ type: 'queued-during-teardown' }, 'p1')
  assert.equal(windows.length, 1, 'second BrowserWindow must wait for prior webContents teardown')
  await secondOpen
  assert.equal(windows.length, 2)
  assert.ok(events.indexOf('wc-destroyed:1') < events.indexOf('create:2'))
  assert.deepEqual(delivered, [[2, 'design-desktop:plugin-ui-deliver', { pluginMessage: { type: 'queued-during-teardown' }, pluginId: 'p1' }]])

  // Closing while awaiting a prior teardown cancels the pending reopen cleanly without leaking a window.
  host.close()
  const cancelledOpen = host.open({ html: '<p>cancelled</p>', pluginId: 'p1', allowedDomains: [] })
  host.close('p1')
  await assert.rejects(() => cancelledOpen, /closed before loading finished/)
  assert.equal(windows.length, 2)

  // Abnormal render-process-gone destroys the dead window and records bounded diagnostic.
  await host.open({ html: '<p>crash</p>', pluginId: 'p2', allowedDomains: [] })
  const win3 = windows[2]
  win3.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
  assert.equal(win3.destroyed, true)
  assert.deepEqual(reported, ['plugin-ui-render-gone'])
  host.close()
})

test('identical plugin documents have independent lifetimes and window-scoped navigation', async t => {
  const windows = []
  const { session, policies } = makeSession()
  const host = createPluginUiHost({
    BrowserWindow: makeWindowClass({ onLoad: win => { win.webContents.id = windows.push(win) } }),
    session, ipcMain: { on() {}, handle() {} }, preloadPath: '/plugin-ui-preload.cjs', send() {},
  })
  t.after(() => host.close())
  const options = { html: '<p>shared</p>', title: 'Safe\u202egnp.exe' }
  await host.open({ ...options, pluginKey: 'k1' })
  await host.open({ ...options, pluginKey: 'k2' })
  assert.equal(windows[0].url, windows[1].url)
  host.close('k1')
  const check = (webContentsId, url, cancel) => {
    let decision
    policies.request({ url, resourceType: 'mainFrame', webContentsId }, result => { decision = result })
    assert.deepEqual(decision, { cancel })
  }
  check(2, windows[1].url, false)
  check(1, windows[1].url, true)
  assert.doesNotMatch(windows[1].options.title, /\p{Bidi_Control}/u)
  await host.open({ html: '<p>different</p>', pluginKey: 'k3' })
  check(3, windows[1].url, true)
  check(3, windows[2].url, false)
  assert.throws(() => host.open({ ...options, pluginKey: 'k3', maxUiBytes: 2, allowedDomains: ['api.example.org'] }),
    { code: 'PLUGIN_UI_TOO_LARGE' })
  assert.equal(windows[2].destroyed, false)
})
