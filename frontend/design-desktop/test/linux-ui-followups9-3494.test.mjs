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

test('#3494: HTML ZIP export save-as uses the Linux app dialog with the localized export title, name and filter', async () => {
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  try {
    const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-save-html-zip-')))
    const { ipcHandlers, createdWindows, ipcMain, session, FakeBrowserWindow } = fakeElectron()
    let nativeSaveCalls = 0
    const nativeSave = function showSaveDialog() { nativeSaveCalls++; return Promise.resolve({ canceled: true }) }
    const rawDialog = {
      get showOpenDialog() { return new Proxy(() => Promise.resolve({ canceled: true, filePaths: [] }), {}) },
      get showSaveDialog() { return new Proxy(nativeSave, {}) },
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

    // Exact options registerProductExport('export-product-file') sends for the
    // inspector's Export HTML package (kind 'html-zip') save dialog.
    const pending = facade.showSaveDialog({ isDestroyed: () => false }, {
      title: desktopText['zh-CN'].exportDesign,
      defaultPath: 'Title.html.zip',
      filters: [{ name: desktopText['zh-CN'].exportFileFilter, extensions: ['zip'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(nativeSaveCalls, 0)
    assert.equal(createdWindows.length, 1)
    const dialogWindow = createdWindows[0]
    const senderEvent = { sender: dialogWindow.webContents, senderFrame: dialogWindow.webContents.mainFrame }
    const init = await ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.mode, 'save')
    assert.equal(init.title, '导出设计')
    assert.equal(init.defaultFilename, 'Title.html.zip')
    assert.deepEqual(init.filters, [{ name: '设计导出文件', extensions: ['zip'] }])

    const confirmed = await ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
      mode: 'save', dir: scratch, filename: 'Title.html', extensions: ['zip'], forceOverwrite: false,
    })
    assert.equal(confirmed.ok, true)
    const result = await pending
    assert.deepEqual(result, { canceled: false, filePath: path.join(scratch, 'Title.html.zip') })
    assert.equal(dialogWindow.destroyed, true)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
  }
})
