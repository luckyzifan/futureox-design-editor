import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'

async function startDesktopHost(platform = 'darwin') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-menu-parity-1979-')))
  const key = `__formaMenuParity1979_${randomUUID()}`
  const state = {
    root,
    platform,
    names: [],
    paths: new Map(),
    handlers: new Map(),
    listeners: new Map(),
    sent: [],
    windows: [],
    quitCalls: 0,
    displays: [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
    messages: [{ response: 1 }],
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: {
      switches: [],
      appendSwitch(name, value) { this.switches.push([name, value]) },
      getSwitchValue() { return '' },
    },
    setName(name) { state.names.push(name) },
    setPath(keyName, target) { state.paths.set(keyName, target) },
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: keyName => state.paths.get(keyName) ?? root,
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
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    setDocumentEdited() {}
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return [this.options.minWidth, this.options.minHeight] }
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
      this.emit('ready-to-show')
      ready()
    }
    show() {}
    close() { this.emit('close', { preventDefault() {} }) }
  }
  const isolated = new EventEmitter()
  Object.assign(isolated, {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  })
  const screen = new EventEmitter()
  Object.assign(screen, { getAllDisplays: () => state.displays, getPrimaryDisplay: () => state.displays[0] })
  state.electron = {
    app,
    screen,
    BrowserWindow: Window,
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
      async showMessageBox() { return state.messages.shift() || { response: 1 } },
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
    shell: { showItemInFolder() {} },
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
    /import \{ app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess \} from 'electron'/,
    `const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess } = globalThis[${JSON.stringify(key)}].electron`,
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
    await rm(root, { recursive: true, force: true })
  }
  return state
}

function loadPreloadCommandFilter() {
  const events = new EventEmitter()
  let exposed
  const require = createRequire(import.meta.url)
  const preloadPath = fileURLToPath(new URL('../src/preload.cjs', import.meta.url))
  const electronStub = {
    contextBridge: { exposeInMainWorld(_name, api) { exposed = api } },
    ipcRenderer: {
      invoke: async () => ({ status: 'ok' }),
      on: (channel, listener) => events.on(channel, listener),
      removeListener: (channel, listener) => events.removeListener(channel, listener),
      postMessage() {},
    },
    webUtils: { getPathForFile: () => '' },
  }
  const Module = require('node:module')
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    delete require.cache[preloadPath]
    require(preloadPath)
  } finally {
    Module._load = originalLoad
  }
  const received = []
  exposed.onCommand(value => received.push(value))
  return command => {
    received.length = 0
    events.emit('design-desktop:command', {}, command)
    return received[0]
  }
}

test('macOS native menus match Figma 126 and Sketch 2025 without duplicate or leaked rows (#1979)', async () => {
  const packageSource = await readFile(new URL('../scripts/package.mjs', import.meta.url), 'utf8')
  assert.match(packageSource, /CFBundleDisplayName:\s*'Futureox Design'/)
  assert.match(packageSource, /CFBundleName:\s*'Futureox Design'/)

  const state = await startDesktopHost('darwin')
  const allowPreload = loadPreloadCommandFilter()
  try {
    // Unpackaged macOS sets display name to Futureox Design after pinning userData.
    assert.equal(state.names.at(-1), 'Futureox Design')
    assert.equal(state.paths.get('userData'), state.root)

    await state.invoke('set-interface-locale', 'en')
    const top = label => state.menu.find(item => item.label === label)

    // File menu omits Open Pending Finder File when empty and exposes Export Frames to PDF…
    const fileLabels = top('File').submenu.filter(item => item.label).map(item => item.label)
    assert.equal(fileLabels.includes('Open Pending Finder File'), false)
    assert.equal(fileLabels.includes('Export Frames to PDF…'), true)
    state.sent = []
    top('File').submenu.find(item => item.label === 'Export Frames to PDF…').click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'export-frames-pdf']])
    assert.equal(allowPreload('export-frames-pdf'), 'export-frames-pdf')

    // Figma Edit menu on macOS omits duplicate Settings… (in appMenu) and includes Delete.
    const figmaEditLabels = top('Edit').submenu.filter(item => item.label).map(item => item.label)
    assert.equal(figmaEditLabels.includes('Settings…'), false)
    assert.equal(figmaEditLabels.includes('Delete'), true)
    // Figma Edit > Select all with… maps every signature query to its command.
    const selectWith = top('Edit').submenu.find(item => item.label === 'Select All with')
    assert.deepEqual(selectWith.submenu.map(item => item.label),
      ['Same Properties', 'Same Fill', 'Same Stroke', 'Same Effect', 'Same Text Properties', 'Same Font', 'Same Instance', 'Same Variant'])
    for (const [label, command] of [['Same Fill', 'select-fill'], ['Same Stroke', 'select-stroke'], ['Same Font', 'select-font']]) {
      state.sent = []
      selectWith.submenu.find(item => item.label === label).click()
      assert.deepEqual(state.sent, [['design-desktop:command', command]])
    }
    assert.equal(top('Edit').submenu.find(item => item.label === 'Select Children')?.registerAccelerator, false)

    // Switch to Sketch 2026.4.1 layout: View has no duplicate Canvas item, Edit organizes Copy/Paste/Duplicate submenus, Arrange uses Move Forward/Back.
    await state.invoke('set-interface-mode', 'sketch')
    const sketchViewLabels = top('View').submenu.filter(item => item.label).map(item => item.label)
    assert.equal(sketchViewLabels.filter(label => label === 'Canvas').length, 1)
    assert.equal(sketchViewLabels.includes('Canvas Display'), true)

    const sketchEdit = top('Edit').submenu
    const sketchCopyLabels = sketchEdit.find(item => item.label === 'Copy').submenu.filter(item => item.label).map(item => item.label)
    const sketchPasteLabels = sketchEdit.find(item => item.label === 'Paste').submenu.filter(item => item.label).map(item => item.label)
    assert.equal(sketchCopyLabels.includes('Copy Properties'), true)
    assert.equal(sketchPasteLabels.includes('Paste Style'), true)
    assert.equal(sketchPasteLabels.includes('Paste Style without Corners'), true)
    assert.equal(sketchPasteLabels.includes('Paste and Replace'), true)
    assert.equal(sketchPasteLabels.includes('Paste Fills'), true)

    const sketchArrange = top('Arrange').submenu
    assert.equal(sketchArrange.find(item => item.label === 'Move Forward')?.accelerator, 'Command+]')
    assert.equal(sketchArrange.find(item => item.label === 'Move to Front')?.accelerator, 'Alt+Command+]')
    assert.equal(sketchArrange.find(item => item.label === 'Move Backward')?.accelerator, 'Command+[')
    assert.equal(sketchArrange.find(item => item.label === 'Move to Back')?.accelerator, 'Alt+Command+[')

    await state.invoke('set-interface-locale', 'zh-CN')
    assert.ok(top('文件').submenu.some(item => item.label === '将画框导出为 PDF…'))
    assert.ok(top('视图').submenu.some(item => item.label === '画布显示'))
    assert.ok(top('编辑').submenu.find(item => item.label === '拷贝').submenu.some(item => item.label === '拷贝属性'))
    assert.ok(top('编辑').submenu.find(item => item.label === '粘贴').submenu.some(item => item.label === '粘贴样式'))
    assert.ok(top('排列').submenu.some(item => item.label === '前移一层'))
  } finally {
    await state.dispose()
  }
})
