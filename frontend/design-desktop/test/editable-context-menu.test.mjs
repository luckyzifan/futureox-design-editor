import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'

async function bootMainHost() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-ctx-host-')))
  const key = `__formaCtxHost_${randomUUID()}`
  const state = {
    root,
    platform: 'darwin',
    popups: [],
    replacedMisspellings: [],
    addedDictionaryWords: [],
    handlers: new Map(),
    listeners: new Map(),
    timers: [],
    window: null,
  }
  let ready, failReady
  const loaded = new Promise((resolve, reject) => { ready = resolve; failReady = reject })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: { switches: [], getSwitchValue: () => '', appendSwitch() {} },
    setName() {}, setPath() {}, setAppUserModelId() {}, setUserTasks() {},
    enableSandbox() {}, isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    addRecentDocument() {},
    quit() {}, relaunch() {}, exit(code) { failReady(new Error(`app.exit(${code}) called before window ready`)) },
  })
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
    addWordToSpellCheckerDictionary(word) { state.addedDictionaryWords.push(word) },
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: 0, y: 0, width: 1200, height: 800 }
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        session: isolated,
        setWindowOpenHandler() {},
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        replaceMisspelling(word) { state.replacedMisspellings.push(word) },
        send() {},
      })
      state.window = this
    }
    isDestroyed() { return Boolean(this.destroyed) }
    destroy() { this.destroyed = true }
    setDocumentEdited() {}
    setRepresentedFilename() {}
    setProgressBar() {}
    setBackgroundColor() {}
    getBounds() { return this.bounds }
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return [800, 600] }
    setMinimumSize() {}
    setBounds() {}
    isMaximized() { return false }
    maximize() {}
    isFullScreen() { return false }
    setFullScreen() {}
    isMinimized() { return false }
    restore() {}
    focus() {}
    async loadURL(url) { this.webContents.mainFrame.url = url; this.emit('ready-to-show'); ready() }
    show() {}
    close() {}
    setMenuBarVisibility() {}
    setAutoHideMenuBar() {}
  }
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
    getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }),
    getDisplayMatching: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }),
  })
  state.electron = {
    app,
    screen,
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseHighContrastColors: false }),
    BrowserWindow: Window,
    dialog: { async showOpenDialog() { return { canceled: true, filePaths: [] } }, async showSaveDialog() { return { canceled: true } }, async showMessageBox() { return { response: 1 } } },
    ipcMain: {
      handle: (name, fn) => state.handlers.set(name, fn),
      on: (name, fn) => state.listeners.set(name, fn),
    },
    Menu: {
      buildFromTemplate(template) {
        return Object.assign([...template], {
          items: template,
          popup(opts) {
            state.popups.push({ template, options: opts })
          },
        })
      },
      setApplicationMenu() {},
    },
    protocol: { registerSchemesAsPrivileged() {} },
    session: { fromPartition: () => isolated },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) },
    ClipboardItem: class { constructor(v) { this.values = v } },
    powerMonitor: new EventEmitter(),
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' },
    shell: { showItemInFolder() {}, async openExternal() {} },
    utilityProcess: { fork() { const c = new EventEmitter(); c.postMessage = () => {}; c.kill = () => {}; return c } },
    clipboard: { read: async () => [], write: async () => {} },
  }
  state.Sidecar = class {
    async stop() { return true }
    async request(method) {
      if (method === 'health') return { protocolVersion: 1, maxDocumentBytes: DOCUMENT_BYTE_LIMIT, documentTransferVersion: 1, documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES } }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'recovery.list') return { entries: [], issues: [] }
      return {}
    }
  }
  state.spawn = () => { const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit('spawn')); return c }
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
  source = source.replace('const here = path.dirname(fileURLToPath(import.meta.url))', `const here = ${JSON.stringify(path.dirname(fileURLToPath(src)))}`)
  source = source.replace(/from (['"])(\.\/[^'"]+)\1/g, (_match, _quote, relative) =>
    `from ${JSON.stringify(new URL(`../src/${relative.slice(2)}`, import.meta.url).href)}`)
  source = source.replaceAll('fileURLToPath(import.meta.url)', JSON.stringify(fileURLToPath(src)))
  source = `const setTimeout = (cb) => { globalThis[${JSON.stringify(key)}].timers.push(cb); return 0 }; const clearTimeout = () => {};\n` + source

  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  await loaded
  return {
    state,
    async dispose() {
      delete globalThis[key]
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    },
  }
}

test('webContents context-menu never opens native popups for editable inputs; the app-owned DOM menu handles edits', async () => {
  const { state, dispose } = await bootMainHost()
  try {
    assert.ok(state.window, 'main window should be created')

    // 1. Non-editable canvas/panel right-click: never pop a native menu
    state.window.webContents.emit('context-menu', {}, { isEditable: false, editFlags: { canCopy: true } })
    assert.equal(state.popups.length, 0, 'non-editable clicks must remain untouched for custom DOM menus')

    // 2. Editable input right-click: renderer-owned DOM menu (EditableContextMenuHost)
    // handles undo/redo/cut/copy/paste/delete/select-all without an OS-native popup.
    state.window.webContents.emit('context-menu', {}, {
      isEditable: true,
      misspelledWord: '',
      dictionarySuggestions: [],
      editFlags: { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canDelete: false, canSelectAll: true },
    })
    assert.equal(state.popups.length, 0)
    state.window.webContents.emit('context-menu', {}, {
      isEditable: true,
      misspelledWord: 'teh',
      dictionarySuggestions: ['the', 'tea'],
      editFlags: { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canDelete: true, canSelectAll: true },
    })
    assert.equal(state.popups.length, 0)
  } finally {
    await dispose()
  }
})
