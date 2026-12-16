import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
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

test('#3466: export design copy save-as uses the Linux app dialog when Electron re-wraps native dialog methods', async () => {
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  // The runnable app is Electron; node --test has no process.versions.electron.
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-save-copy-')))
  const { ipcHandlers, createdWindows, ipcMain, session, FakeBrowserWindow } = fakeElectron()
  let nativeOpenCalls = 0
  let nativeSaveCalls = 0
  const nativeOpen = function showOpenDialog() { nativeOpenCalls++; return Promise.resolve({ canceled: true, filePaths: [] }) }
  const nativeSave = function showSaveDialog() { nativeSaveCalls++; return Promise.resolve({ canceled: true }) }
  // Electron can expose a fresh native wrapper per property read; identity
  // against the captured reference then fails while the implementation is
  // still the OS dialog. A Proxy over a function stringifies as [native code].
  const rawDialog = {
    get showOpenDialog() { return new Proxy(nativeOpen, {}) },
    get showSaveDialog() { return new Proxy(nativeSave, {}) },
    async showMessageBox() { return { response: 0 } },
  }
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

  // Exact options register('save') sends for File > Export design copy (.fd)…
  // on an imported .fig draft with no .fd target (#3410 naming is not needed).
  const parent = { isDestroyed: () => false }
  const pending = facade.showSaveDialog(parent, {
    title: desktopText['zh-CN'].saveDesign,
    defaultPath: 'Untitled.fd',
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
  assert.equal(init.defaultFilename, 'Untitled.fd')
  assert.deepEqual(init.filters, [{ name: 'Futureox Design 设计文件', extensions: ['fd'] }])

  const confirmed = await ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
    mode: 'save', dir: scratch, filename: '01有料素材-copy', extensions: ['fd'], forceOverwrite: false,
  })
  assert.equal(confirmed.ok, true)
  const result = await pending
  assert.deepEqual(result, { canceled: false, filePath: path.join(scratch, '01有料素材-copy.fd') })
  assert.equal(nativeSaveCalls, 0)
  assert.equal(dialogWindow.destroyed, true)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
  }
})

test('#3466: an explicit JS replacement of dialog.showSaveDialog still receives the save-as request', async () => {
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-save-copy-override-')))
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
