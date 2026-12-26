import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { createLinuxDialogFacade } from '../src/linux-file-dialog.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { registerExports } from '../src/register-exports.mjs'

function fakeElectron() {
  const ipcHandlers = new Map()
  const createdWindows = []
  const createdViews = []
  const ipcMain = { handle(channel, fn) { ipcHandlers.set(channel, fn) } }
  const isolated = {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  }
  const session = { fromPartition: () => isolated }
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setIgnoreMenuShortcuts() {},
      })
      createdWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    setMenuBarVisibility() {}
    show() {}
    destroy() { this.destroyed = true }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve() }
  }
  class FakeWebContentsView {
    constructor(options) {
      this.options = options
      this.destroyed = false
      this.closed = 0
      this.visible = true
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        isDestroyed: () => this.destroyed,
        setWindowOpenHandler() {},
        setIgnoreMenuShortcuts() {},
        focus() {},
        close: () => {
          this.closed += 1
          this.destroyed = true
          this.webContents.emit('destroyed')
        },
        loadURL: async url => { this.webContents.mainFrame.url = url },
      })
      createdViews.push(this)
    }
    setBounds() {}
    setBackgroundColor() {}
    setBorderRadius() {}
    setVisible(visible) { this.visible = visible }
  }
  function createParentWindow(width = 1440, height = 900) {
    const childViews = []
    const sentMessages = []
    const parent = Object.assign(new EventEmitter(), {
      destroyed: false,
      isDestroyed() { return this.destroyed },
      getContentSize() { return [width, height] },
      contentView: {
        addChildView(view) { childViews.push(view) },
        removeChildView(view) {
          const index = childViews.indexOf(view)
          if (index >= 0) childViews.splice(index, 1)
        },
      },
      webContents: Object.assign(new EventEmitter(), {
        mainFrame: { url: 'design-app://app/index.html' },
        send(channel, payload) { sentMessages.push([channel, payload]) },
        focus() {},
      }),
      sentMessages,
    })
    parent.contentView.children = childViews
    return parent
  }
  return {
    ipcHandlers,
    createdWindows,
    createdViews,
    ipcMain,
    session,
    FakeBrowserWindow,
    FakeWebContentsView,
    createParentWindow,
  }
}

function electron44Dialog(nativeCalls) {
  // Electron 44 exposes each dialog method as a fresh plain-JS wrapper per
  // property read; both wrapper shapes are still the OS dialog implementation.
  const rawDialog = {
    get showOpenDialog() {
      const openDialog = () => { nativeCalls.open += 1; return Promise.resolve({ canceled: true, filePaths: [] }) }
      return function showOpenDialog(e, t) { return openDialog(false, e, t) }
    },
    get showSaveDialog() {
      const saveDialog = () => { nativeCalls.save += 1; return Promise.resolve({ canceled: true }) }
      return (...args) => saveDialog(false, ...args)
    },
    async showMessageBox() { return { response: 0 } },
  }
  return rawDialog
}

function menuInput(interfaceMode) {
  return {
    interfaceMode,
    interfaceLocale: 'zh-CN',
    figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile: 'figma-like',
    sketchView: { commandBar: 'Mod+K' },
    figmaPropertyLabels: false,
    figmaReview: { comments: true, annotations: true },
    guidesLocked: false,
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none',
    sketchPrototypeMenu: 'none',
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sketchPathAction: 'none',
    sketchThumbnailChecked: false,
    sketchStackState: null,
    sketchSharedStyleState: null,
    enabled: undefined,
  }
}

function menuTemplate(interfaceMode, sendCommand) {
  return buildApplicationMenuTemplate({
    platform: 'linux',
    interfaceMode,
    interfaceLocale: 'zh-CN',
    figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: interfaceMode === 'sketch',
    figmaMenu: interfaceMode === 'figma',
    sketchView: { commandBar: 'Mod+K' },
    pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none',
    sketchPrototypeMenu: 'none',
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sketchPathAction: 'none',
    sketchSharedStyleState: null,
    viewMenu: [],
    localPlugins: [],
    launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand,
    openFromFileMenu: async () => {},
    reportWindowError: () => {},
    onCloseWindow: () => {},
  })
}

async function loadPreload() {
  const source = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8')
  const events = new EventEmitter()
  const calls = []
  let api
  const ipcRenderer = Object.assign(events, {
    postMessage() {},
    invoke: async (...args) => { calls.push(args); return { status: 'ok' } },
  })
  const contextBridge = {
    exposeInMainWorld(name, value) {
      assert.equal(name, 'coreDesktop')
      api = value
    },
  }
  vm.runInContext(source, vm.createContext({
    process: { argv: [], platform: 'linux' },
    window: { addEventListener() {} },
    require(name) {
      assert.equal(name, 'electron')
      return { ipcRenderer, contextBridge, webUtils: { getPathForFile: () => '' } }
    },
  }), { filename: 'preload.cjs', timeout: 1000 })
  return { api, events, calls }
}

function dialogSaveOptions(defaultFilename) {
  return {
    title: desktopText['zh-CN'].saveDesign,
    defaultPath: defaultFilename,
    filters: [{ name: desktopText['zh-CN'].designFileFilter, extensions: ['fd'] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  }
}

async function verifyEmbeddedSave({ layout, defaultFilename, confirmName }) {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), `fx-linux-copy-${layout}-`)))
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
    const electron = fakeElectron()
    const nativeCalls = { open: 0, save: 0 }
    const facade = createLinuxDialogFacade({
      dialog: electron44Dialog(nativeCalls),
      BrowserWindow: electron.FakeBrowserWindow,
      WebContentsView: electron.FakeWebContentsView,
      session: electron.session,
      ipcMain: electron.ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
    })
    assert.equal(facade.isAppDialogActive('save'), true)
    const parent = electron.createParentWindow()
    const pending = facade.showSaveDialog(parent, dialogSaveOptions(defaultFilename))
    await new Promise(resolve => setImmediate(resolve))

    assert.equal(nativeCalls.save, 0)
    assert.equal(nativeCalls.open, 0)
    assert.equal(electron.createdWindows.length, 0, `${layout} export copy must not create a separate dialog window`)
    assert.equal(electron.createdViews.length, 1)
    const view = electron.createdViews[0]
    assert.equal(parent.contentView.children[0], view)
    assert.equal(view.options.webPreferences.sandbox, true)
    assert.equal(view.options.webPreferences.contextIsolation, true)
    assert.equal(view.options.webPreferences.nodeIntegration, false)
    assert.deepEqual(parent.sentMessages, [['design-desktop:file-dialog-state', { active: true }]])

    const senderEvent = { sender: view.webContents, senderFrame: view.webContents.mainFrame }
    const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.embedded, true)
    assert.equal(init.mode, 'save')
    assert.equal(init.title, '保存 Futureox Design 文件')
    assert.equal(init.defaultFilename, defaultFilename)
    assert.deepEqual(init.filters, [{ name: 'Futureox Design 设计文件', extensions: ['fd'] }])
    assert.equal(init.text.brand, 'Futureox Design')

    const confirmed = await electron.ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
      mode: 'save',
      dir: scratch,
      filename: confirmName,
      extensions: ['fd'],
      forceOverwrite: false,
    })
    assert.equal(confirmed.ok, true)
    assert.deepEqual(await pending, { canceled: false, filePath: path.join(scratch, `${confirmName}.fd`) })
    assert.equal(parent.contentView.children.length, 0)
    assert.equal(view.closed, 1)
    assert.deepEqual(parent.sentMessages.at(-1), ['design-desktop:file-dialog-state', { active: false }])
    assert.equal(nativeCalls.save, 0)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
    await rm(scratch, { recursive: true, force: true })
  }
}

test('#3700/#7377 Figma export design copy uses the embedded app-owned Linux save dialog without colliding with Convert to Slot Ctrl+Shift+S', async () => {
  let sent
  const file = menuTemplate('figma', command => { sent = command }).find(item => item.label === '文件').submenu
  const exportCopy = file.find(item => item.label === '导出设计副本 (.fd)…')
  assert.equal(exportCopy.accelerator, undefined)
  exportCopy.click()
  assert.equal(sent, 'saveAs')
  const rows = linuxCommandMenu(menuInput('figma'))[0]
  assert.deepEqual(
    rows.filter(row => row.command === 'saveAs').map(row => ({
      command: row.command, label: row.label, shortcut: row.shortcut, disabled: row.disabled,
    })),
    [{ command: 'saveAs', label: '导出设计副本 (.fd)…', shortcut: '', disabled: false }],
  )

  const preload = await loadPreload()
  const request = { documentJson: '{}', saveAs: true, documentName: 'web-dev-figma-resources__07-saas-modern' }
  await preload.api.saveDocument(request)
  assert.deepEqual(preload.calls.at(-1), ['design-desktop:save', request])
  let dialogState
  const unsubscribe = preload.api.onFileDialogState(state => { dialogState = state })
  preload.events.emit('design-desktop:file-dialog-state', {}, { active: true })
  assert.deepEqual(dialogState, { active: true })
  preload.events.emit('design-desktop:file-dialog-state', {}, { active: 'yes' })
  assert.deepEqual(dialogState, { active: true })
  unsubscribe()

  await verifyEmbeddedSave({
    layout: 'figma',
    defaultFilename: 'web-dev-figma-resources__07-saas-modern-copy.fd',
    confirmName: 'web-dev-figma-resources__07-saas-modern-copy',
  })
})

test('#3466 Sketch File > Export Design Copy uses the embedded app-owned Linux save dialog', async () => {
  let sent
  const file = menuTemplate('sketch', command => { sent = command }).find(item => item.label === '文件').submenu
  const exportCopy = file.find(item => item.label === '导出设计副本 (.fd)…')
  const duplicate = file.find(item => item.label === '复制文档')
  assert.equal(duplicate.accelerator, 'CmdOrCtrl+Shift+S')
  assert.equal(exportCopy.accelerator, 'Alt+Shift+CmdOrCtrl+S')
  assert.equal(exportCopy.registerAccelerator, false)
  exportCopy.click()
  assert.equal(sent, 'saveAs')
  const rows = linuxCommandMenu(menuInput('sketch'))[0]
  assert.deepEqual(
    rows.filter(row => row.command === 'saveAs' || row.command === 'duplicate-document')
      .map(row => ({ command: row.command, label: row.label, shortcut: row.shortcut })),
    [
      { command: 'duplicate-document', label: '复制文档', shortcut: 'Ctrl+Shift+S' },
      { command: 'saveAs', label: '导出设计副本 (.fd)…', shortcut: 'Alt+Shift+Ctrl+S' },
    ],
  )

  await verifyEmbeddedSave({
    layout: 'sketch',
    defaultFilename: '01有料素材-copy-copy.fd',
    confirmName: '01有料素材-copy-copy',
  })
})

test('#3700/#3466 native wrapper detection recognizes delegating Electron wrappers but preserves explicit JS overrides', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-copy-wrapper-')))
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
    const electron = fakeElectron()
    const rawDialog = {
      // Future/variant Electron wrapper with a differently named linked binding.
      async showSaveDialog(e, t) { return binding.showSaveDialog(e, t) },
      showOpenDialog: function showOpenDialog(e, t) { return binding.showOpenDialog(e, t) },
      async showMessageBox() { return { response: 0 } },
    }
    const binding = {
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    }
    rawDialog.showSaveDialog = async function showSaveDialog(e, t) { return binding.showSaveDialog(e, t) }
    const facade = createLinuxDialogFacade({
      dialog: rawDialog,
      BrowserWindow: electron.FakeBrowserWindow,
      WebContentsView: electron.FakeWebContentsView,
      session: electron.session,
      ipcMain: electron.ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
    })
    assert.equal(facade.isAppDialogActive('save'), true)
    assert.equal(facade.isAppDialogActive('open'), true)

    const calls = []
    rawDialog.showSaveDialog = async function showSaveDialog(_e, options) {
      calls.push(options)
      return { canceled: true }
    }
    assert.equal(facade.isAppDialogActive('save'), false)
    const result = await facade.showSaveDialog({ isDestroyed: () => false }, dialogSaveOptions('Untitled.fd'))
    assert.deepEqual(result, { canceled: true })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].title, '保存 Futureox Design 文件')
    assert.equal(electron.createdWindows.length, 0)
    assert.equal(electron.createdViews.length, 0)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#5643 Linux multi-layer export folder picker uses the embedded app dialog instead of the native GTK folder chooser', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-multi-export-folder-')))
  const outDir = path.join(scratch, 'multi-export-out')
  await mkdir(outDir)
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
    const electron = fakeElectron()
    const nativeCalls = { open: 0, save: 0 }
    // Electron 44 exposes delegating wrappers around its linked dialog binding
    // and can recreate them on each property read. The broadened wrapper
    // detection must also cover the folder-picker (showOpenDialog) path.
    const binding = {
      async showOpenDialog() { nativeCalls.open += 1; return { canceled: true, filePaths: [] } },
      async showSaveDialog() { nativeCalls.save += 1; return { canceled: true } },
    }
    const rawDialog = {
      get showOpenDialog() { return async (...args) => binding.showOpenDialog(...args) },
      get showSaveDialog() { return async (...args) => binding.showSaveDialog(...args) },
      async showMessageBox() { return { response: 0 } },
    }
    assert.notEqual(rawDialog.showOpenDialog, rawDialog.showOpenDialog)
    const facade = createLinuxDialogFacade({
      dialog: rawDialog,
      BrowserWindow: electron.FakeBrowserWindow,
      WebContentsView: electron.FakeWebContentsView,
      session: electron.session,
      ipcMain: electron.ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
    })
    assert.equal(facade.isAppDialogActive('open'), true)

    const handlers = new Map()
    const parent = electron.createParentWindow()
    registerExports({
      register: (name, handler) => { handlers.set(name, handler) },
      fileDialog: facade,
      cancelled: () => ({ status: 'cancelled', saved: false, cancelled: true }),
      app: { getPath: () => scratch },
      dialog: rawDialog,
      messageBox: async () => ({ response: 0 }),
      nativeImage: {},
      shell: { showItemInFolder() {} },
      currentWindow: () => parent,
      currentLocale: () => 'zh-CN',
    })

    const pngA = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const pngB = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6])
    // Exact request sent by the multi-selection inspector's "Export 2 layers".
    const pending = handlers.get('save-export-folder')({
      title: '选择导出文件夹',
      files: [
        { relativeName: 'Card@1x.png', bytes: pngA },
        { relativeName: 'Badge@1x.png', bytes: pngB },
      ],
    })
    await new Promise(resolve => setImmediate(resolve))

    assert.equal(nativeCalls.open, 0)
    assert.equal(nativeCalls.save, 0)
    assert.equal(electron.createdWindows.length, 0)
    assert.equal(electron.createdViews.length, 1)
    const view = electron.createdViews[0]
    assert.equal(parent.contentView.children[0], view)
    const senderEvent = { sender: view.webContents, senderFrame: view.webContents.mainFrame }
    const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.embedded, true)
    assert.equal(init.mode, 'open')
    assert.equal(init.directoryOnly, true)
    assert.equal(init.title, '选择导出文件夹')
    assert.equal(init.buttonLabel, '选择此文件夹')

    const confirmed = await electron.ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, { paths: [outDir] })
    assert.equal(confirmed.ok, true)
    const result = await pending
    assert.equal(result.status, 'ok')
    assert.equal(result.saved, true)
    assert.equal(result.count, 2)
    assert.equal(result.directoryName, 'multi-export-out')
    assert.deepEqual(result.files, ['Card@1x.png', 'Badge@1x.png'])
    assert.equal('path' in result, false)
    assert.deepEqual(new Uint8Array(await readFile(path.join(outDir, 'Card@1x.png'))), pngA)
    assert.deepEqual(new Uint8Array(await readFile(path.join(outDir, 'Badge@1x.png'))), pngB)
    assert.equal(parent.contentView.children.length, 0)
    assert.equal(view.closed, 1)
    assert.equal(nativeCalls.open, 0)
    assert.equal(nativeCalls.save, 0)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
    await rm(scratch, { recursive: true, force: true })
  }
})
