import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LargeDocumentHost } from '../src/large-document.mjs'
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

async function waitForWindow(createdWindows) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (createdWindows.length) return createdWindows[0]
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail('Timed out waiting for the Linux app file dialog window')
}

test('#3629 File > Open large JSON / Sketch uses the app-owned Linux open dialog for LargeDocumentHost.open', async () => {
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-large-open-3629-')))
  try {
    const selectedPath = path.join(scratch, '117.sketch')
    await writeFile(selectedPath, 'sketch-source')
    const { ipcHandlers, createdWindows, ipcMain, session, FakeBrowserWindow } = fakeElectron()
    let nativeOpenCalls = 0
    const nativeOpen = () => {
      nativeOpenCalls += 1
      return Promise.resolve({ canceled: true, filePaths: [] })
    }
    // Electron 44's dialog module exposes plain JS wrappers around its linked
    // binding (`function showOpenDialog(e,t){...return openDialog(false,e,t)}`).
    // Re-wrapping getters return a fresh function per property read, so startup
    // identity alone must not send this request to the native GTK chooser.
    const rawDialog = {
      get showOpenDialog() {
        return function showOpenDialog(e, t) { return openDialog(false, e, t) }
      },
      get showSaveDialog() {
        return function showSaveDialog(e, t) { return saveDialog(false, e, t) }
      },
      async showMessageBox() { return { response: 0 } },
    }
    const openDialog = () => nativeOpen()
    const saveDialog = () => Promise.resolve({ canceled: true })
    assert.notEqual(rawDialog.showOpenDialog, rawDialog.showOpenDialog)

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
    assert.equal(facade.isAppDialogActive('open'), true)

    const window = { isDestroyed: () => false, webContents: { id: 7 } }
    const requests = []
    let live
    const host = new LargeDocumentHost(async (method, params) => {
      requests.push({ method, params })
      if (method === 'large.open') {
        live = {
          owner: { documentId: params.documentId, sessionEpoch: params.sessionEpoch },
          revision: 0,
          name: '117.sketch',
          format: 'sketch',
          expandedBytes: 1024,
          maxExpandedBytes: 4096,
          indexedObjects: 1,
          dirty: false,
          undoCount: 0,
          redoCount: 0,
        }
        return live
      }
      if (method === 'large.close') return {}
      throw new Error(method)
    }, facade, () => window, undefined, () => 'zh-CN')

    const opening = host.open()
    const dialogWindow = await waitForWindow(createdWindows)
    assert.equal(dialogWindow.options.frame, false)
    assert.equal(nativeOpenCalls, 0)

    const senderEvent = { sender: dialogWindow.webContents, senderFrame: dialogWindow.webContents.mainFrame }
    const init = await ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.mode, 'open')
    assert.equal(init.title, desktopText['zh-CN'].largeDocOpenTitle)
    assert.equal(init.title, '打开大型 JSON / Sketch（按需编辑）')
    assert.equal(init.buttonLabel, '打开')
    assert.deepEqual(init.filters, [{ name: 'JSON / Sketch', extensions: ['json', 'sketch'] }])
    assert.equal(init.directoryOnly, false)
    assert.equal(init.multi, false)
    assert.equal(init.allowCreateDirectory, false)

    const confirmed = await ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
      mode: 'open',
      paths: [selectedPath],
    })
    assert.deepEqual(confirmed, { ok: true })
    const opened = await opening
    assert.equal(opened.status, 'ok')
    assert.equal(opened.name, '117.sketch')
    assert.equal(nativeOpenCalls, 0)
    assert.equal(dialogWindow.destroyed, true)
    assert.deepEqual(requests.map(call => call.method), ['large.open'])
    assert.equal(requests[0].params.path, selectedPath)
  } finally {
    await rm(scratch, { recursive: true, force: true })
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
  }
})
