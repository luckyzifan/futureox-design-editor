// Focused native menu contracts for #5258: consolidated layout IPC, Figma View
// state isolation, and one menu rebuild per layout switch. No live Electron GUI.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false,
  prototyping: false, renameFormat: false, grid: false, rulers: false, layout: false, minimap: false,
  pixelFitting: false, pixelPreview: false,
}

async function startDesktopHost(platform = 'darwin') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-5258-')))
  const key = `__forma5258_${randomUUID()}`
  const state = {
    root, platform, handlers: new Map(), listeners: new Map(), sent: [], windows: [], menuWrites: 0,
    quitCalls: 0, displays: [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }], messages: [{ response: 1 }],
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: { switches: [], appendSwitch(name, value) { this.switches.push([name, value]) }, getSwitchValue() { return '' } },
    setName() {}, enableSandbox() {}, isPackaged: false, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getPath: () => root, getAppPath: () => root,
    addRecentDocument() {}, quit() { state.quitCalls++ }, relaunch() {}, exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.webContents = new EventEmitter()
      Object.assign(this.webContents, {
        mainFrame: { url: '' }, setWindowOpenHandler() {}, setZoomFactor() {},
        setIgnoreMenuShortcuts(value) { state.ignoreMenuShortcuts = value }, send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    isFocused() { return this.focused !== false }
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
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} }, protocol: { handle() {} },
  })
  const screen = new EventEmitter()
  Object.assign(screen, { getAllDisplays: () => state.displays, getPrimaryDisplay: () => state.displays[0] })
  state.electron = {
    app, screen, BrowserWindow: Window,
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
      async showMessageBox() { return state.messages.shift() || { response: 1 } },
    },
    ipcMain: { handle: (name, fn) => state.handlers.set(name, fn), on: (name, fn) => state.listeners.set(name, fn) },
    Menu: {
      buildFromTemplate: value => value,
      setApplicationMenu(value) { state.menu = value; state.menuWrites++ },
    },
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
      if (method === 'health') return {
        protocolVersion: 1, maxDocumentBytes: DOCUMENT_BYTE_LIMIT,
        documentTransferVersion: 1, documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES },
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
    { sender: state.window.webContents, senderFrame: state.window.webContents.mainFrame }, value,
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

function flatten(items) {
  return (items ?? []).flatMap(item => item?.submenu ? [item, ...flatten(item.submenu)] : item ? [item] : [])
}

function viewItems(state) {
  const view = state.menu.find(item => item.label === 'View' || item.label === '视图')
  assert.ok(view, 'View menu exists')
  return flatten(view.submenu).filter(item => item && item.label)
}

test('#5258 Figma native View menu drops Sketch shortcuts and tracks Figma view/review state', async () => {
  const state = await startDesktopHost('darwin')
  try {
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    await state.invoke('set-sketch-view-options', { ...sketchView, rulers: true })
    await state.invoke('set-interface-mode', 'figma')
    let items = viewItems(state)
    const item = label => items.find(entry => entry.label === label)
    assert.equal(item('Rulers').checked, false, 'Sketch rulers must not leak into Figma View state')
    assert.equal(item('Show/Hide Sidebar').accelerator, undefined)
    assert.equal(item('Show/Hide Inspector').accelerator, undefined)
    assert.deepEqual(
      await state.invoke('set-figma-review-visibility', {
        comments: false, annotations: true, maskOutlines: true, frameOutlines: true, showSlices: false,
      }),
      { status: 'ok' },
    )
    assert.deepEqual(await state.invoke('set-figma-view-options', {
      pixelGrid: true, layoutGrids: true, rulers: true, outlines: true, pixelPreview: true,
    }), { status: 'ok' })
    items = viewItems(state)
    for (const label of ['Pixel Grid', 'Layout Grids', 'Rulers', 'Outlines', 'Show Pixels on Zoom', 'Mask Outlines', 'Frame Outlines'])
      assert.equal(item(label).checked, true, label)
    assert.equal(item('Show Comments').checked, false)
    assert.equal(item('Show Annotations').checked, true)
    assert.equal(item('Show Slices').checked, false)
    assert.equal((await state.invoke('set-figma-view-options', {
      pixelGrid: 'yes', layoutGrids: true, rulers: true, outlines: true, pixelPreview: true,
    })).status, 'error')
  } finally {
    await state.dispose()
  }
})

test('#5258 combined set-interface-mode applies complete state atomically with one menu rebuild', async () => {
  const state = await startDesktopHost('darwin')
  try {
    await state.invoke('set-interface-locale', 'en')
    state.menuWrites = 0
    const combined = {
      mode: 'sketch',
      sketchView: { ...sketchView, prototyping: true, rulers: true, commandBar: 'Mod+Shift+K' },
      sketchPause: true,
      figmaView: { pixelGrid: true, layoutGrids: true, rulers: true, outlines: true, pixelPreview: true },
      figmaReview: { comments: false, annotations: false, maskOutlines: true, frameOutlines: true, showSlices: false },
      editHistory: { canUndo: true, canRedo: false, undoLabel: 'Rename', redoLabel: undefined },
    }
    assert.deepEqual(await state.invoke('set-interface-mode', combined), { status: 'ok' })
    assert.equal(state.menuWrites, 1, 'one layout switch rebuilds the native menu once')
    const sketchItems = flatten(state.menu.find(item => item.label === 'View').submenu)
    const sketchItem = label => sketchItems.find(item => item.label === label)
    assert.equal(sketchItem('Rulers').checked, true)
    assert.equal(sketchItem('Show Prototyping').checked, true)
    const edit = state.menu.find(item => item.label === 'Edit').submenu
    assert.ok(edit.some(item => item.label === 'Undo Rename'))

    // Validation happens before mutation: a bad sibling field leaves mode and
    // menu state intact with no rebuild.
    state.menuWrites = 0
    const beforeMenu = state.menu
    const invalid = await state.invoke('set-interface-mode', {
      mode: 'figma',
      sketchView: { ...sketchView, pixelPreview: 'yes' },
      figmaView: combined.figmaView,
    })
    assert.equal(invalid.status, 'error')
    assert.equal(state.menuWrites, 0)
    assert.equal(state.menu, beforeMenu)

    assert.deepEqual(await state.invoke('set-interface-mode', { mode: 'figma' }), { status: 'ok' })
    const figmaItems = flatten(state.menu.find(item => item.label === 'View').submenu)
    for (const label of ['Pixel Grid', 'Layout Grids', 'Rulers', 'Outlines', 'Show Pixels on Zoom', 'Mask Outlines', 'Frame Outlines'])
      assert.equal(figmaItems.find(item => item.label === label).checked, true, label)
    assert.equal(figmaItems.find(item => item.label === 'Show Comments').checked, false)
    assert.equal(figmaItems.find(item => item.label === 'Show Slices').checked, false)
  } finally {
    await state.dispose()
  }
})

test('#5258 Figma menu template keeps accelerator-free panel rows', () => {
  const menu = buildViewMenu({
    platform: 'darwin', figmaMenu: true, sketchMenu: false, sketchView: { ...sketchView, rulers: true },
    figmaView: { pixelGrid: false, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false },
    figmaPropertyLabels: false,
    figmaReview: { comments: true, annotations: true, maskOutlines: true, frameOutlines: true, showSlices: false },
    sendCommand: () => {},
  })
  const item = label => menu.submenu.find(entry => entry.label === label)
  assert.equal(item('Rulers').checked, false)
  assert.equal(item('Mask Outlines').checked, true)
  assert.equal(item('Frame Outlines').checked, true)
  assert.equal(item('Show Slices').checked, false)
  assert.equal(item('Show/Hide Sidebar').accelerator, undefined)
  assert.equal(item('Show/Hide Inspector').accelerator, undefined)
})
