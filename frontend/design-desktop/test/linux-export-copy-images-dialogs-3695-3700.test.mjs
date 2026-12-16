import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { createLinuxDialogFacade } from '../src/linux-file-dialog.mjs'
import { desktopText } from '../src/native-locale.mjs'

function fakeElectron() {
  const ipcHandlers = new Map()
  const createdWindows = []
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
  return { ipcHandlers, createdWindows, ipcMain, session, FakeBrowserWindow }
}

test('#3695/#3700 Linux Figma native menu template and command model expose export copy/images', () => {
  let sent
  const menu = buildApplicationMenuTemplate({
    platform: 'linux',
    interfaceMode: 'figma',
    interfaceLocale: 'zh-CN',
    figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: false,
    figmaMenu: true,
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
    sendCommand: command => { sent = command },
    openFromFileMenu: async () => {},
    reportWindowError: () => {},
    onCloseWindow: () => {},
  })
  const file = menu.find(item => item.label === '文件').submenu
  const exportCopy = file.find(item => item.label === '导出设计副本 (.fd)…')
  const exportImages = file.find(item => item.label === '导出图像 / 资产…')
  assert.ok(exportCopy)
  assert.ok(exportImages)
  assert.equal(exportCopy.accelerator, 'CmdOrCtrl+Shift+S')
  exportCopy.click()
  assert.equal(sent, 'saveAs')
  exportImages.click()
  assert.equal(sent, 'export-all-assets')

  const rows = linuxCommandMenu({
    interfaceMode: 'figma',
    interfaceLocale: 'zh-CN',
    figmaKeyboardLayout: 'us-qwerty',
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
  })[0]
  assert.deepEqual(
    rows.filter(row => row.command === 'saveAs' || row.command === 'export-all-assets')
      .map(row => ({ command: row.command, label: row.label, shortcut: row.shortcut, disabled: row.disabled })),
    [
      { command: 'saveAs', label: '导出设计副本 (.fd)…', shortcut: 'Ctrl+Shift+S', disabled: false },
      { command: 'export-all-assets', label: '导出图像 / 资产…', shortcut: 'Ctrl+Shift+E', disabled: false },
    ],
  )
})

test('#3700 Export design copy uses the app-owned Linux save dialog when Electron re-wraps its JS dialog wrapper', async () => {
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  // The runnable app is Electron; node --test has no process.versions.electron.
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
    const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-export-copy-3695-3700-')))
    const { ipcHandlers, createdWindows, ipcMain, session, FakeBrowserWindow } = fakeElectron()
    let nativeSaveCalls = 0
    let nativeOpenCalls = 0
    const nativeSave = () => { nativeSaveCalls += 1; return Promise.resolve({ canceled: true }) }
    const nativeOpen = () => { nativeOpenCalls += 1; return Promise.resolve({ canceled: true, filePaths: [] }) }
    // Electron 44's dialog module exports plain JS wrappers around its linked
    // binding (`function showSaveDialog(e,t){...return saveDialog(!1,r,o)}`).
    // A re-wrapping getter returns a fresh wrapper function per property read,
    // so identity against the startup capture fails while it is still native.
    const rawDialog = {
      get showOpenDialog() {
        return function showOpenDialog(e, t) { return openDialog(false, e, t) }
      },
      get showSaveDialog() {
        return function showSaveDialog(e, t) { return saveDialog(false, e, t) }
      },
      async showMessageBox() { return { response: 0 } },
    }
    function openDialog() { return nativeOpen() }
    function saveDialog() { return nativeSave() }
    assert.notEqual(rawDialog.showSaveDialog, rawDialog.showSaveDialog)

    const facade = createLinuxDialogFacade({
      dialog: rawDialog,
      BrowserWindow: FakeBrowserWindow,
      session,
      ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
    })
    assert.equal(facade.isAppDialogActive('save'), true)
    assert.equal(facade.isAppDialogActive('open'), true)

    // Options register('save') sends for Figma File > Export design copy (.fd)…
    // on the reported imported document (#3700 default filename).
    const pending = facade.showSaveDialog({ isDestroyed: () => false }, {
      title: desktopText['zh-CN'].saveDesign,
      defaultPath: 'web-dev-figma-resources__07-saas-modern-copy.fd',
      filters: [{ name: desktopText['zh-CN'].designFileFilter, extensions: ['fd'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(nativeSaveCalls, 0)
    assert.equal(nativeOpenCalls, 0)
    assert.equal(createdWindows.length, 1)
    const dialogWindow = createdWindows[0]
    assert.equal(dialogWindow.options.frame, false)
    const senderEvent = { sender: dialogWindow.webContents, senderFrame: dialogWindow.webContents.mainFrame }
    const init = await ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.mode, 'save')
    assert.equal(init.title, '保存 Futureox Design 文件')
    assert.equal(init.defaultFilename, 'web-dev-figma-resources__07-saas-modern-copy.fd')
    assert.deepEqual(init.filters, [{ name: 'Futureox Design 设计文件', extensions: ['fd'] }])
    const confirmed = await ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
      mode: 'save', dir: scratch, filename: 'web-dev-figma-resources__07-saas-modern-copy', extensions: ['fd'], forceOverwrite: false,
    })
    assert.equal(confirmed.ok, true)
    assert.deepEqual(await pending, {
      canceled: false,
      filePath: path.join(scratch, 'web-dev-figma-resources__07-saas-modern-copy.fd'),
    })
    assert.equal(nativeSaveCalls, 0)
    assert.equal(dialogWindow.destroyed, true)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
  }
})

test('#3695/#3700 negative control: an explicit JS showSaveDialog replacement still receives the request', async () => {
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
    const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-export-copy-override-')))
    const { createdWindows, ipcMain, session, FakeBrowserWindow } = fakeElectron()
    const calls = []
    const rawDialog = {
      showOpenDialog: async function showOpenDialog() { return { canceled: true, filePaths: [] } },
      showSaveDialog: async function showSaveDialog() { return { canceled: true } },
      async showMessageBox() { return { response: 0 } },
    }
    const facade = createLinuxDialogFacade({
      dialog: rawDialog,
      BrowserWindow: FakeBrowserWindow,
      session,
      ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
    })
    assert.equal(facade.isAppDialogActive('save'), true)
    rawDialog.showSaveDialog = async (...args) => { calls.push(args.at(-1)); return { canceled: true } }
    assert.equal(facade.isAppDialogActive('save'), false)
    const result = await facade.showSaveDialog({ isDestroyed: () => false }, {
      title: desktopText['zh-CN'].saveDesign,
      defaultPath: 'Untitled.fd',
      filters: [{ name: desktopText['zh-CN'].designFileFilter, extensions: ['fd'] }],
    })
    assert.deepEqual(result, { canceled: true })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].title, '保存 Futureox Design 文件')
    assert.equal(createdWindows.length, 0)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
  }
})
