import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { computeEmbeddedDialogBounds, createLinuxDialogFacade } from '../src/linux-file-dialog.mjs'
import { desktopText } from '../src/native-locale.mjs'

function makeEmbeddedElectron() {
  const ipcHandlers = new Map()
  const createdWindows = []
  const createdViews = []
  let protocolHandler = null
  const isolated = {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle(_scheme, handler) { protocolHandler = handler } },
  }
  const session = { fromPartition: () => isolated }
  const ipcMain = { handle(channel, handler) { ipcHandlers.set(channel, handler) } }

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
    async loadURL(url) { this.webContents.mainFrame.url = url }
  }

  class FakeWebContentsView {
    constructor(options) {
      this.options = options
      this.bounds = null
      this.backgroundColor = null
      this.borderRadius = null
      this.visible = true
      this.destroyed = false
      this.focused = 0
      this.closed = 0
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        isDestroyed: () => this.destroyed,
        setWindowOpenHandler() {},
        setIgnoreMenuShortcuts() {},
        focus: () => { this.focused += 1 },
        close: () => {
          this.closed += 1
          this.destroyed = true
          this.webContents.emit('destroyed')
        },
        loadURL: async url => {
          this.webContents.mainFrame.url = url
        },
      })
      createdViews.push(this)
    }
    setBounds(bounds) { this.bounds = bounds }
    setBackgroundColor(color) { this.backgroundColor = color }
    setBorderRadius(radius) { this.borderRadius = radius }
    setVisible(visible) { this.visible = visible }
  }

  function createParentWindow(width = 1440, height = 900) {
    let size = [width, height]
    const childViews = []
    const sentMessages = []
    const parent = Object.assign(new EventEmitter(), {
      destroyed: false,
      parentFocused: 0,
      isDestroyed() { return this.destroyed },
      getContentSize() { return [...size] },
      setContentSize(nextW, nextH) { size = [nextW, nextH]; this.emit('resize') },
      contentView: {
        children: childViews,
        addChildView(view) { childViews.push(view) },
        removeChildView(view) {
          const idx = childViews.indexOf(view)
          if (idx >= 0) childViews.splice(idx, 1)
        },
      },
      webContents: Object.assign(new EventEmitter(), {
        mainFrame: { url: 'design-app://app/index.html' },
        send(channel, payload) { sentMessages.push([channel, payload]) },
        focus() { parent.parentFocused += 1 },
      }),
      sentMessages,
    })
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
    protocol: request => protocolHandler(request),
  }
}

test('#5339/#5340 Linux Export design copy embeds an app-owned WebContentsView modal inside the main window without spawning a separate window or OS dialog', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-in-app-save-5339-5340-')))
  const electron = makeEmbeddedElectron()
  let nativeSaveCalls = 0
  let nativeOpenCalls = 0
  try {
    const facade = createLinuxDialogFacade({
      dialog: {
        showOpenDialog: async () => { nativeOpenCalls += 1; return { canceled: true, filePaths: [] } },
        showSaveDialog: async () => { nativeSaveCalls += 1; return { canceled: true } },
      },
      BrowserWindow: electron.FakeBrowserWindow,
      WebContentsView: electron.FakeWebContentsView,
      session: electron.session,
      ipcMain: electron.ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
      forceAppDialog: true,
    })

    const parent = electron.createParentWindow(1440, 900)
    const pending = facade.showSaveDialog(parent, {
      title: desktopText['zh-CN'].saveDesign,
      defaultPath: '01有料素材-copy.fd',
      filters: [{ name: desktopText['zh-CN'].designFileFilter, extensions: ['fd'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    await new Promise(resolve => setImmediate(resolve))

    // Zero native dialogs and zero separate top-level BrowserWindows.
    assert.equal(nativeSaveCalls, 0)
    assert.equal(nativeOpenCalls, 0)
    assert.equal(electron.createdWindows.length, 0)
    assert.equal(electron.createdViews.length, 1)

    const view = electron.createdViews[0]
    assert.equal(parent.contentView.children.length, 1)
    assert.equal(parent.contentView.children[0], view)
    assert.equal(view.visible, true)
    assert.equal(view.borderRadius, 12)
    assert.equal(view.backgroundColor, '#f7f7f8')
    assert.deepEqual(view.bounds, { x: 330, y: 180, width: 780, height: 540 })
    assert.equal(view.options.webPreferences.sandbox, true)
    assert.equal(view.options.webPreferences.contextIsolation, true)
    assert.equal(view.options.webPreferences.nodeIntegration, false)
    assert.equal(view.options.webPreferences.webSecurity, true)
    assert.equal(view.options.webPreferences.devTools, false)
    assert.deepEqual(parent.sentMessages, [['design-desktop:file-dialog-state', { active: true }]])

    // Parent resize keeps the embedded modal centered inside the main window.
    parent.setContentSize(900, 620)
    assert.deepEqual(view.bounds, computeEmbeddedDialogBounds(parent))
    assert.deepEqual(view.bounds, { x: 60, y: 40, width: 780, height: 540 })

    // Verify embedded HTML/CSS carry Futureox branding and app-styled controls (no native checkbox/search chrome).
    const htmlUrl = view.webContents.mainFrame.url
    const html = await (await electron.protocol({ method: 'GET', url: htmlUrl })).text()
    const css = await (await electron.protocol({ method: 'GET', url: new URL('linux-file-dialog.css', htmlUrl).href })).text()
    assert.match(html, /id="dialog-brand"/)
    assert.match(html, /Futureox Design/)
    assert.match(css, /\[data-embedded="true"\] \.titlebar-drag\{-webkit-app-region:no-drag\}/)
    assert.match(css, /#show-hidden\{[^}]*appearance:none/)
    assert.match(css, /\.search-input\{[^}]*appearance:none/)

    // Editor parent renderer is strictly rejected from calling filesystem IPCs.
    assert.throws(
      () => electron.ipcHandlers.get('design-linux-dialog:init')({
        sender: parent.webContents,
        senderFrame: parent.webContents.mainFrame,
      }),
      /Unauthorized/,
    )

    const senderEvent = { sender: view.webContents, senderFrame: view.webContents.mainFrame }
    const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.embedded, true)
    assert.equal(init.mode, 'save')
    assert.equal(init.title, '保存 Futureox Design 文件')
    assert.equal(init.defaultFilename, '01有料素材-copy.fd')
    assert.equal(init.text.brand, 'Futureox Design')

    // Confirm save tears down the embedded view, restores focus, and clears the modal backdrop.
    const confirmed = await electron.ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
      mode: 'save',
      dir: scratch,
      filename: '01有料素材-copy',
      extensions: ['fd'],
      forceOverwrite: false,
    })
    assert.equal(confirmed.ok, true)
    assert.deepEqual(await pending, {
      canceled: false,
      filePath: path.join(scratch, '01有料素材-copy.fd'),
    })
    assert.equal(parent.contentView.children.length, 0)
    assert.equal(view.closed, 1)
    assert.equal(parent.parentFocused, 1)
    assert.deepEqual(parent.sentMessages.at(-1), ['design-desktop:file-dialog-state', { active: false }])
    assert.equal(nativeSaveCalls, 0)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#5202/#5339/#5340 embedded Linux open dialog cancels cleanly on Escape from parent backdrop and on parent window close', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-in-app-open-5202-')))
  const electron = makeEmbeddedElectron()
  try {
    const sample = path.join(scratch, 'sample.fig')
    await writeFile(sample, 'fig-placeholder')
    const facade = createLinuxDialogFacade({
      dialog: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true }),
      },
      BrowserWindow: electron.FakeBrowserWindow,
      WebContentsView: electron.FakeWebContentsView,
      session: electron.session,
      ipcMain: electron.ipcMain,
      nativeTheme: { shouldUseDarkColors: true },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
      forceAppDialog: true,
    })

    const parent = electron.createParentWindow(1280, 800)
    const openPending = facade.showOpenDialog(parent, {
      title: desktopText['zh-CN'].openDesign,
      properties: ['openFile'],
      filters: [{ name: 'Sketch / Figma / SVG / PDF', extensions: ['sketch', 'fig', 'svg', 'pdf'] }],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(electron.createdWindows.length, 0)
    assert.equal(electron.createdViews.length, 1)
    assert.equal(electron.createdViews[0].backgroundColor, '#1c1d21')

    // Stray keyboard shortcut on parent backdrop is swallowed and refocuses the embedded dialog.
    let keyPrevented = false
    parent.webContents.emit('before-input-event', { preventDefault() { keyPrevented = true } }, { type: 'keyDown', key: 's' })
    assert.equal(keyPrevented, true)
    assert.ok(electron.createdViews[0].focused >= 2)

    // Escape on parent backdrop cancels the embedded dialog cleanly.
    let escPrevented = false
    parent.webContents.emit('before-input-event', { preventDefault() { escPrevented = true } }, { type: 'keyDown', key: 'Escape' })
    assert.equal(escPrevented, true)
    assert.deepEqual(await openPending, { canceled: true, filePaths: [] })
    assert.equal(parent.contentView.children.length, 0)
    assert.deepEqual(parent.sentMessages.at(-1), ['design-desktop:file-dialog-state', { active: false }])

    // Closing the parent window while a save dialog is open resolves as cancelled without hanging.
    const savePending = facade.showSaveDialog(parent, {
      title: desktopText['zh-CN'].saveDesign,
      defaultPath: '01有料素材-copy.fd',
      filters: [{ name: desktopText['zh-CN'].designFileFilter, extensions: ['fd'] }],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(parent.contentView.children.length, 1)
    parent.destroyed = true
    parent.emit('closed')
    assert.deepEqual(await savePending, { canceled: true })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#5339/#5340 main.mjs passes WebContentsView to createLinuxDialogFacade and preload exposes onFileDialogState', async () => {
  const mainSource = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  const preloadSource = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8')
  assert.match(mainSource, /import\s*\{[^}]*\bWebContentsView\b[^}]*\}\s*from\s*'electron'/)
  assert.match(mainSource, /createLinuxDialogFacade\(\{[\s\S]*?\bWebContentsView\b[\s\S]*?\}\)/)
  assert.match(preloadSource, /onFileDialogState:\s*callback\s*=>\s*subscribe\('design-desktop:file-dialog-state'/)
})
