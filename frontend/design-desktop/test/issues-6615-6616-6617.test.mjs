// Regression tests for GitHub issues #6615, #6616, and #6617 on the desktop host.
// Pure host modules + parameterized mock Electron stubs on local Node; not real-GPU Windows Electron GUI acceptance.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildTrailingMenus, buildViewMenu } from '../src/application-menu.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { declaredPluginEcosystem, pluginEcosystemMatchesLayout, pluginIdentityKey } from '../src/plugin-ecosystem.mjs'
import { installLocalPluginFolder, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import { APP_URL } from '../src/security.mjs'
import { sketchPluginAccelerator } from '../src/shortcut-platform.mjs'

async function writePlugin(folder, manifest, files = {}, manifestRel = 'manifest.json') {
  const manifestPath = path.join(folder, ...manifestRel.split('/'))
  await mkdir(path.dirname(manifestPath), { recursive: true })
  await writeFile(manifestPath, JSON.stringify(manifest))
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(folder, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

function makePluginHost(root, mode) {
  const handlers = new Map()
  const sent = []
  const windows = []
  let execListener = null
  const win = {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), {
      mainFrame: { url: APP_URL },
      send: (...args) => sent.push(args),
    }),
  }
  class UiWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send() {},
      })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    isFocused() { return false }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve() }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
    destroy() { this.close() }
    setSize() {}
    show() {}
    hide() {}
    focus() {}
  }
  const host = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: UiWindow,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: {
      on(name, listener) {
        if (name === 'design-desktop:plugins-exec') execListener = listener
      },
      handle() {},
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setDevicePermissionHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    here: root,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => root,
    getInterfaceLocale: () => 'en',
    getInterfaceMode: () => mode.current,
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: command => sent.push(['design-desktop:command', command]),
    runSketchResource: () => ({ status: 0, stdout: 'ok', stderr: '' }),
  })
  return { host, handlers, sent, windows, win, execListener: () => execListener }
}

function loadPreloadForPlatform(platform) {
  const preloadUrl = new URL('../src/preload.cjs', import.meta.url)
  return readFile(preloadUrl, 'utf8').then(source => {
    const events = new EventEmitter()
    const calls = []
    let api
    const ipcRenderer = Object.assign(events, {
      postMessage: (...args) => calls.push(args),
      invoke: async (...args) => {
        calls.push(args)
        return { status: 'ok' }
      },
    })
    const context = vm.createContext({
      process: { argv: [], platform },
      require(name) {
        assert.equal(name, 'electron')
        return {
          ipcRenderer,
          contextBridge: { exposeInMainWorld: (_name, value) => { api = value } },
        }
      },
    })
    vm.runInContext(source, context, { filename: String(preloadUrl), timeout: 1000 })
    return { api, events, calls }
  })
}

async function startMainHost({ platform = 'win32', appLocale = 'en-US' } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-6616-main-')))
  const key = `__fx6616Main_${randomUUID()}`
  const state = {
    root,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    sent: [],
    windows: [],
    quitCalls: 0,
    displays: [{ id: 1, workArea: { x: 0, y: 0, width: 1728, height: 1092 } }],
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: { appendSwitch() {}, getSwitchValue: () => '' },
    getGPUFeatureStatus: () => ({}),
    setActivationPolicy() {},
    setName() {},
    setAppUserModelId() {},
    setUserTasks() {},
    setPath() {},
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    getLocale: () => appLocale,
    getPreferredSystemLanguages: () => [appLocale],
    addRecentDocument() {},
    getRecentDocuments: () => [],
    clearRecentDocuments() {},
    quit() { state.quitCalls += 1 },
    relaunch() {},
    exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.menuBarVisible = true
      this.autoHideMenuBar = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: APP_URL },
        setWindowOpenHandler() {},
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    isFocused() { return true }
    isVisible() { return true }
    getBounds() { return this.bounds }
    setTitle(value) { this.title = value }
    setDocumentEdited() {}
    setBackgroundColor() {}
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return [this.options.minWidth, this.options.minHeight] }
    setMinimumSize() {}
    setBounds(value) { this.bounds = value }
    setAutoHideMenuBar(value) { this.autoHideMenuBar = value }
    setMenuBarVisibility(value) { this.menuBarVisible = value }
    isMaximized() { return false }
    maximize() {}
    isFullScreen() { return false }
    setFullScreen() {}
    isMinimized() { return false }
    restore() {}
    focus() {}
    async loadURL(url) {
      this.webContents.mainFrame.url = url
      this.emit('ready-to-show')
      ready()
    }
    show() {}
    close() { this.emit('close', { preventDefault() {} }) }
  }
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  })
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => state.displays,
    getPrimaryDisplay: () => state.displays[0],
    getDisplayMatching: () => state.displays[0],
  })
  state.electron = {
    app,
    screen,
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
    Menu: { buildFromTemplate: value => value, setApplicationMenu(value) { state.menu = value } },
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseHighContrastColors: false }),
    protocol: { registerSchemesAsPrivileged() {} },
    session: { fromPartition: () => isolated },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) },
    ClipboardItem: class {},
    powerMonitor: new EventEmitter(),
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' },
    clipboard: { read: async () => [], write: async () => {} },
    shell: { showItemInFolder() {}, openExternal: async () => {} },
    utilityProcess: {},
  }
  state.Sidecar = class {
    async stop() { return true }
    async request(method) {
      if (method === 'health') {
        return {
          protocolVersion: 1,
          maxDocumentBytes: DOCUMENT_BYTE_LIMIT,
          documentTransferVersion: 1,
          documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES },
        }
      }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'recovery.list') return { entries: [], issues: [] }
      return {}
    }
  }
  state.spawn = () => {
    const child = new EventEmitter()
    child.unref = () => {}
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
  source = `const setTimeout = () => 0; const clearTimeout = () => {};\n${source}`
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  await loaded
  state.invoke = (name, value) => state.handlers.get(`design-desktop:${name}`)(
    { sender: state.window.webContents, senderFrame: state.window.webContents.mainFrame },
    value,
  )
  await state.invoke('renderer-ready')
  state.dispose = async () => {
    if (!state.window.destroyed) { state.window.destroyed = true; state.window.emit('closed') }
    app.emit('before-quit', { preventDefault() {} })
    const deadline = Date.now() + 2000
    while (!state.quitCalls && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve))
    delete globalThis[key]
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
  return state
}

function buildNativeTemplate({ platform, interfaceMode, shortcutProfile }) {
  const figmaMenu = interfaceMode === 'figma'
  const sketchMenu = interfaceMode === 'sketch'
  const viewMenu = buildViewMenu({
    platform,
    guiTest: false,
    figmaMenu,
    sketchMenu,
    sketchView: { commandBar: 'Mod+K' },
    figmaView: {},
    figmaPropertyLabels: false,
    guidesLocked: false,
    appearance: 'system',
    shortcutOverrides: {},
    sendCommand() {},
  })
  return buildApplicationMenuTemplate({
    platform,
    interfaceMode,
    interfaceLocale: 'en',
    figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile,
    sketchMenu,
    figmaMenu,
    sketchView: { commandBar: 'Mod+K' },
    pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchPrototypeMenu: {},
    shortcutOverrides: {},
    viewMenu,
    localPlugins: [],
    launchDeclaredPlugin() {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand() {},
    openFromFileMenu() {},
    onCloseTab() {},
    onCloseWindow() {},
  })
}

function findMenuItem(menus, menuLabel, itemLabel) {
  const top = menus.find(item => item.label === menuLabel)
  assert.ok(top, `missing top menu ${menuLabel}`)
  const stack = [...(top.submenu ?? [])]
  while (stack.length) {
    const entry = stack.shift()
    if (entry.label === itemLabel) return entry
    if (Array.isArray(entry.submenu)) stack.push(...entry.submenu)
  }
  return undefined
}

test('#6615 same-ID cross-layout install preserves both plugins, scans both, and isolates enable/disable/remove', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fx-6615-same-id-'))
  try {
    const staging = path.join(root, 'staging')
    const pluginsDir = path.join(root, 'plugins')
    const figmaSrc = path.join(staging, 'vendor-tokens-figma')
    const sketchSrc = path.join(staging, 'vendor-tokens-sketch.sketchplugin')
    await writePlugin(figmaSrc, {
      name: 'Vendor Tokens (Figma)',
      id: 'com.vendor.tokens',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    }, { 'code.js': 'figma.closePlugin("figma")' })
    await writePlugin(sketchSrc, {
      name: 'Vendor Tokens (Sketch)',
      identifier: 'com.vendor.tokens',
      version: '1.0.0',
      commands: [{ name: 'Sync', identifier: 'sync', script: 'sync.js', handler: 'onRun' }],
    }, { 'Contents/Sketch/sync.js': 'module.exports = function onRun() {}' }, 'Contents/Sketch/manifest.json')

    const first = await installLocalPluginFolder(figmaSrc, { profileRoot: root, expectedLayout: 'figma' })
    assert.equal(first.replaced, false)
    assert.equal(first.ecosystem, 'figma')
    assert.equal(first.pluginId, 'com.vendor.tokens')

    const second = await installLocalPluginFolder(sketchSrc, { profileRoot: root, expectedLayout: 'sketch' })
    assert.equal(second.replaced, false, 'installing same-ID Sketch plugin must NOT overwrite Figma plugin')
    assert.equal(second.ecosystem, 'sketch')
    assert.equal(second.pluginId, 'com.vendor.tokens')
    assert.notEqual(second.folderName, first.folderName)

    // Both folders remain intact on disk.
    await stat(path.join(pluginsDir, first.folderName, 'manifest.json'))
    await stat(path.join(pluginsDir, second.folderName, 'Contents', 'Sketch', 'manifest.json'))

    // scanDeclaredPlugins preserves both same-ID plugins across ecosystems.
    const scanned = await scanDeclaredPlugins(pluginsDir)
    assert.equal(scanned.plugins.length, 2)
    const keys = scanned.plugins.map(plugin => pluginIdentityKey(plugin.ecosystem, plugin.id)).sort()
    assert.deepEqual(keys, [pluginIdentityKey('figma', 'com.vendor.tokens'), pluginIdentityKey('sketch', 'com.vendor.tokens')])

    // Desktop host lists both and scopes disable/remove to the targeted ecosystem only.
    const mode = { current: 'sketch' }
    const { host, handlers } = makePluginHost(root, mode)
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      assert.equal(listed.plugins.length, 2)
      const figma = listed.plugins.find(plugin => declaredPluginEcosystem(plugin) === 'figma')
      const sketch = listed.plugins.find(plugin => declaredPluginEcosystem(plugin) === 'sketch')
      assert.ok(figma && sketch)
      assert.notEqual(figma.grant, sketch.grant)

      // Disabling Sketch plugin leaves Figma plugin enabled.
      const disabledSketch = await handlers.get('plugins-set-enabled')({ grant: sketch.grant, enabled: false })
      assert.equal(disabledSketch.status, 'ok')
      assert.equal(disabledSketch.disabled, true)
      const afterDisable = await handlers.get('plugins-list')(undefined)
      assert.equal(afterDisable.plugins.find(p => p.grant === sketch.grant)?.disabled, true)
      assert.equal(afterDisable.plugins.find(p => p.grant === figma.grant)?.disabled, undefined)

      // Removing Sketch plugin deletes only Sketch and keeps Figma intact.
      const removed = await handlers.get('plugins-remove')({ grant: sketch.grant })
      assert.equal(removed.status, 'ok')
      const afterRemove = await handlers.get('plugins-list')(undefined)
      assert.equal(afterRemove.plugins.length, 1)
      assert.equal(declaredPluginEcosystem(afterRemove.plugins[0]), 'figma')
      assert.equal(afterRemove.plugins[0].id, 'com.vendor.tokens')
    } finally {
      host.onWindowClosed()
      await host.closeWatcher()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#6615 desktop runtime IPC endpoints fail closed on cross-layout grants and unify native ecosystem', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fx-6615-ipc-guard-'))
  try {
    await writePlugin(path.join(root, 'plugins', 'figma-demo'), {
      name: 'Figma Demo',
      id: 'com.demo.figma',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['https://example.invalid'] },
    }, { 'code.js': 'figma.closePlugin()' })
    await writePlugin(path.join(root, 'plugins', 'sketch-demo.sketchplugin'), {
      name: 'Sketch Demo',
      identifier: 'com.demo.sketch',
      version: '1.0.0',
      commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
    }, {
      'Contents/Sketch/run.js': 'module.exports = function onRun() {}',
      'Contents/Resources/data.txt': 'hello',
    }, 'Contents/Sketch/manifest.json')
    const nativeBin = process.platform === 'win32' ? 'bin/native.exe' : 'bin/native'
    const nativeDir = path.join(root, 'plugins', 'native-demo.nativeplugin')
    await writePlugin(nativeDir, {
      schema: 'futureox.native-plugin@1',
      id: 'com.demo.native',
      name: 'Native Demo',
      version: '1.0.0',
      executables: { [`${process.platform}-${process.arch}`]: nativeBin },
      permissions: ['notify'],
    }, { [nativeBin]: '#!/bin/sh\nexit 0\n' })
    if (process.platform !== 'win32') await chmod(path.join(nativeDir, nativeBin), 0o755)

    const mode = { current: 'figma' }
    const { host, handlers, win, execListener } = makePluginHost(root, mode)
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      const figma = listed.plugins.find(p => p.id === 'com.demo.figma')
      const sketch = listed.plugins.find(p => p.id === 'com.demo.sketch')
      const nativePlugin = listed.plugins.find(p => p.id === 'com.demo.native')
      assert.ok(figma && sketch && nativePlugin)

      // Unified native ecosystem classification & dual-layout visibility.
      assert.equal(declaredPluginEcosystem(figma), 'figma')
      assert.equal(declaredPluginEcosystem(sketch), 'sketch')
      assert.equal(declaredPluginEcosystem(nativePlugin), 'native')
      assert.equal(pluginEcosystemMatchesLayout('native', 'figma'), true)
      assert.equal(pluginEcosystemMatchesLayout('native', 'sketch'), true)
      assert.equal(pluginEcosystemMatchesLayout('figma', 'sketch'), false)
      assert.equal(pluginEcosystemMatchesLayout('sketch', 'figma'), false)

      // Menu visibility includes native plugin in both Figma and Sketch layouts.
      for (const sketchMenu of [false, true]) {
        const items = buildTrailingMenus({
          platform: 'win32',
          figmaMenu: !sketchMenu,
          sketchMenu,
          viewMenu: { label: 'View', submenu: [] },
          localPlugins: host.getLocalPlugins(),
          launchDeclaredPlugin() {},
          automationMenu: { label: 'Automation', submenu: [] },
          sendCommand() {},
        })[0].submenu.map(item => item.label)
        assert.ok(items.includes('Native Demo'))
        assert.equal(items.includes('Figma Demo'), !sketchMenu)
        assert.equal(items.includes('Sketch Demo'), sketchMenu)
      }

      // In Figma layout: all 6 runtime IPC endpoints fail closed for Sketch grant.
      await assert.rejects(() => handlers.get('plugins-read')({ grant: sketch.grant, paths: ['run.js'] }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      await assert.rejects(() => handlers.get('plugins-read-resources')({ grant: sketch.grant, paths: ['data.txt'] }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      await assert.rejects(() => handlers.get('plugins-storage-begin')({ source: { folderGrant: sketch.grant } }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      await assert.rejects(() => handlers.get('plugins-fetch')({ grant: sketch.grant, url: 'https://example.invalid', method: 'GET' }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      await assert.rejects(() => handlers.get('plugins-ui-open')({ grant: sketch.grant, html: '<p>x</p>', width: 200, height: 120, title: 'Sketch' }), { code: 'PLUGIN_LAYOUT_MISMATCH' })

      const execEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame, returnValue: null }
      execListener()(execEvent, { grant: sketch.grant, file: 'data.txt', args: [] })
      assert.equal(execEvent.returnValue.status, 'error')
      assert.equal(execEvent.returnValue.code, 'PLUGIN_LAYOUT_MISMATCH')

      // Matching Figma grant succeeds on read + storage-begin; switching layout blocks storage-call fail-closed.
      const readFigma = await handlers.get('plugins-read')({ grant: figma.grant, paths: ['code.js'] })
      assert.equal(readFigma.status, 'ok')
      const storage = await handlers.get('plugins-storage-begin')({ source: { folderGrant: figma.grant } })
      assert.equal(storage.status, 'ok')
      mode.current = 'sketch'
      await assert.rejects(() => handlers.get('plugins-storage-call')({ token: storage.token, operation: { kind: 'keys' } }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      await handlers.get('plugins-storage-end')({ token: storage.token })

      // In Sketch layout: Figma grant fails closed on runtime endpoints while Sketch grant succeeds.
      await assert.rejects(() => handlers.get('plugins-read')({ grant: figma.grant, paths: ['code.js'] }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      await assert.rejects(() => handlers.get('plugins-storage-begin')({ source: { folderGrant: figma.grant } }), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      const readSketch = await handlers.get('plugins-read')({ grant: sketch.grant, paths: ['run.js'] })
      assert.equal(readSketch.status, 'ok')
    } finally {
      host.onWindowClosed()
      await host.closeWatcher()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#6616 Windows preload and main host expose app-menu model and push menu updates in both layouts', async () => {
  const winPreload = await loadPreloadForPlatform('win32')
  assert.equal(typeof winPreload.api.linuxMenuModel, 'function')
  assert.equal(typeof winPreload.api.onMenuUpdated, 'function')
  const macPreload = await loadPreloadForPlatform('darwin')
  assert.equal(macPreload.api.linuxMenuModel, undefined)
  assert.equal(macPreload.api.onMenuUpdated, undefined)

  for (const [interfaceMode, expectedGroups] of [['figma', 11], ['sketch', 10]]) {
    const groups = linuxCommandMenu({
      platform: 'win32',
      interfaceMode,
      interfaceLocale: 'en',
      figmaKeyboardLayout: 'us-qwerty',
      shortcutProfile: interfaceMode === 'sketch' ? 'sketch-like' : 'figma-like',
      sketchView: { commandBar: 'Mod+K' },
      figmaView: {},
      figmaPropertyLabels: false,
      editHistory: { canUndo: false, canRedo: false },
      sketchPrototypeMenu: {},
    })
    assert.equal(groups.length, expectedGroups)
    assert.ok(groups.every(group => group.length > 0))
  }

  const host = await startMainHost({ platform: 'win32', appLocale: 'en-US' })
  try {
    assert.equal(host.window.menuBarVisible, false)
    assert.equal(host.window.autoHideMenuBar, false)

    await host.invoke('set-interface-locale', 'en')
    await host.invoke('set-interface-mode', 'figma')
    const figmaModel = await host.invoke('linux-menu-model')
    assert.equal(figmaModel.status, 'ok')
    assert.equal(figmaModel.mode, 'figma')
    assert.equal(figmaModel.groups.length, 11)

    host.sent.length = 0
    await host.invoke('set-interface-mode', 'sketch')
    assert.ok(host.sent.some(([channel, payload]) => channel === 'design-desktop:menu-updated' && payload.mode === 'sketch'))
    const sketchModel = await host.invoke('linux-menu-model')
    assert.equal(sketchModel.status, 'ok')
    assert.equal(sketchModel.mode, 'sketch')
    assert.equal(sketchModel.groups.length, 10)
  } finally {
    await host.dispose()
  }
})

test('#6617 desktop menus fix Windows Figma Pick Color, Sketch Run Last collision, Figma Sidebar chord and decoupled Document Settings', () => {
  // 1. Windows/Linux Figma Edit > Pick Color uses I (not Shift+I), Sketch stays Shift+I.
  for (const platform of ['win32', 'linux']) {
    const figmaMenus = buildNativeTemplate({ platform, interfaceMode: 'figma', shortcutProfile: 'figma-like' })
    const figmaPickColor = findMenuItem(figmaMenus, 'Edit', 'Pick Color')
    assert.equal(figmaPickColor?.accelerator, 'I')
    const figmaSidebar = findMenuItem(figmaMenus, 'View', 'Show/Hide Sidebar')
    assert.equal(figmaSidebar?.accelerator, 'CmdOrCtrl+Shift+\\')
    assert.equal(figmaSidebar?.registerAccelerator, false)

    const figmaDecoupled = buildNativeTemplate({ platform, interfaceMode: 'figma', shortcutProfile: 'sketch-like' })
    const figmaDecoupledPickColor = findMenuItem(figmaDecoupled, 'Edit', 'Pick Color')
    assert.equal(figmaDecoupledPickColor?.accelerator, 'Shift+I')

    const sketchMenus = buildNativeTemplate({ platform, interfaceMode: 'sketch', shortcutProfile: 'sketch-like' })

    // 2. Windows/Linux Sketch Run Last Plugin (Alt+Shift+L) does not collide with Show Prototyping (CmdOrCtrl+Alt+P).
    assert.equal(sketchPluginAccelerator(platform, 'sketch-run-last-plugin'), 'Alt+Shift+L')
    const runLast = findMenuItem(sketchMenus, 'Plugins', 'Run Last Plugin')
    const showProto = findMenuItem(sketchMenus, 'View', 'Show Prototyping')
    assert.equal(runLast?.accelerator, 'Alt+Shift+L')
    assert.equal(showProto?.accelerator, 'CmdOrCtrl+Alt+P')
    assert.notEqual(runLast?.accelerator, showProto?.accelerator)

    // Document Settings does not register a native host accelerator on Win/Linux.
    const docSettings = findMenuItem(sketchMenus, 'File', 'Document Settings…')
    assert.equal(docSettings?.registerAccelerator, false)

    // 3. Decoupled Sketch + figma-like clears File > Document Settings… accelerator (no collision with Text > Smaller).
    const decoupledSketch = buildNativeTemplate({ platform, interfaceMode: 'sketch', shortcutProfile: 'figma-like' })
    const decoupledDocSettings = findMenuItem(decoupledSketch, 'File', 'Document Settings…')
    const decoupledSmaller = findMenuItem(decoupledSketch, 'Text', 'Smaller')
    assert.equal(decoupledDocSettings?.accelerator, undefined)
    assert.equal(decoupledSmaller?.accelerator, 'CmdOrCtrl+Shift+,')
  }

  // macOS Figma View > Show/Hide Sidebar also exposes CmdOrCtrl+Shift+\ with registerAccelerator: false.
  const macFigma = buildNativeTemplate({ platform: 'darwin', interfaceMode: 'figma', shortcutProfile: 'figma-like' })
  const macSidebar = findMenuItem(macFigma, 'View', 'Show/Hide Sidebar')
  assert.equal(macSidebar?.accelerator, 'CmdOrCtrl+Shift+\\')
  assert.equal(macSidebar?.registerAccelerator, false)

  const macDecoupled = buildNativeTemplate({ platform: 'darwin', interfaceMode: 'sketch', shortcutProfile: 'figma-like' })
  assert.equal(findMenuItem(macDecoupled, 'File', 'Document Settings…')?.accelerator, undefined)
})
