import { waitForDialog as waitFor } from './dialog-wait.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { access, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  buildSidebarPlaces,
  createLinuxDialogFacade,
  isSafeDialogEntryName,
  resolveInitialDialogLocation,
  resolveSaveTargetFilename,
} from '../src/linux-file-dialog.mjs'

const T = {
  brand: 'Futureox Design', closeLabel: 'Close', up: 'Up', pathPlaceholder: 'Path', searchPlaceholder: 'Search',
  showHidden: 'Show hidden', newFolder: 'New Folder', newFolderPrompt: 'Folder name', create: 'Create',
  cancel: 'Cancel', places: 'Places', colName: 'Name', colType: 'Type', colSize: 'Size', colModified: 'Modified',
  fileNameLabel: 'File name', fileTypeLabel: 'Format', back: 'Back', overwriteAction: 'Replace',
  invalidName: 'Enter a valid name', folderExists: 'Folder exists', invalidPath: 'Invalid path',
  emptyDir: 'Empty', noMatches: 'No matches', unreadableDir: 'Unreadable', fileType: 'File', folderType: 'Folder',
  overwriteTitle: 'Overwrite?',
}

test('#6133 rejects Windows path separators, drive colons, traversal and NUL in every entry name', () => {
  for (const bad of ['', '.', '..', '../escape.fd', '..\\escape.fd', 'sub/file.fd', 'sub\\file.fd', 'C:escape.fd', 'a:b.fd', 'bad\0name']) {
    assert.equal(isSafeDialogEntryName(bad), false, bad)
    assert.equal(resolveSaveTargetFilename(bad, ['fd']), null, bad)
  }
  for (const good of ['report.fd', 'v1.2.report', '中文 文件名']) {
    assert.equal(isSafeDialogEntryName(good), true, good)
  }
  assert.equal(resolveSaveTargetFilename('safe', ['fd']), 'safe.fd')
})

test('#6133 Windows dialog path helpers resolve drive roots, breadcrumbs metadata and drive-sidebar places', () => {
  const existing = new Set([
    'C:\\Users\\Alice', 'C:\\Users\\Alice\\Desktop', 'C:\\Users\\Alice\\Documents',
    'C:\\Users\\Alice\\Downloads', 'C:\\', 'D:\\',
  ])
  const exists = target => existing.has(target)
  const places = buildSidebarPlaces({ homeDir: 'C:\\Users\\Alice', locale: 'en', platform: 'win32', exists })
  assert.deepEqual(places.map(place => place.path), [
    'C:\\Users\\Alice', 'C:\\Users\\Alice\\Desktop', 'C:\\Users\\Alice\\Documents',
    'C:\\Users\\Alice\\Downloads', 'C:\\', 'D:\\',
  ])
  assert.equal(places.some(place => place.path === '/' || place.path === '/workspace'), false)
  assert.deepEqual(places.slice(-2), [
    { label: 'C:\\', path: 'C:\\' },
    { label: 'D:\\', path: 'D:\\' },
  ])

  const save = resolveInitialDialogLocation({
    mode: 'save', defaultPath: 'C:\\Users\\Alice\\Documents\\poster.fd',
    homeDir: 'C:\\Users\\Alice', exists, platform: 'win32',
  })
  assert.deepEqual(save, { initialDir: 'C:\\Users\\Alice\\Documents', defaultFilename: 'poster.fd' })
  const open = resolveInitialDialogLocation({
    mode: 'open', defaultPath: 'C:\\Users\\Alice\\Documents\\poster.fd',
    homeDir: 'C:\\Users\\Alice', exists, platform: 'win32',
  })
  assert.equal(open.initialDir, 'C:\\Users\\Alice\\Documents')
  const fallback = resolveInitialDialogLocation({ mode: 'save', homeDir: 'Z:\\Missing', exists: () => false, platform: 'win32' })
  assert.equal(fallback.initialDir, 'C:\\')
})

class FakeClassList {
  constructor() { this.names = new Set() }
  add(...names) { for (const name of names) this.names.add(name) }
  remove(...names) { for (const name of names) this.names.delete(name) }
  toggle(name, force) {
    const enabled = force === undefined ? !this.names.has(name) : Boolean(force)
    if (enabled) this.names.add(name)
    else this.names.delete(name)
    return enabled
  }
  contains(name) { return this.names.has(name) }
}

class FakeElement {
  constructor(tagName = 'div', id = '', ownerDocument = null) {
    this.tagName = tagName.toUpperCase()
    this.id = id
    this.ownerDocument = ownerDocument
    this.children = []
    this.parentNode = null
    this.listeners = new Map()
    this.classList = new FakeClassList()
    this.dataset = {}
    this.attributes = new Map()
    this.style = {}
    this.value = ''
    this.checked = false
    this.disabled = false
    this.placeholder = ''
    this.title = ''
    this.type = ''
    this.scrollLeft = 0
    this.scrollWidth = 0
    this._textContent = ''
  }
  get className() { return [...this.classList.names].join(' ') }
  set className(value) {
    this.classList = new FakeClassList()
    for (const name of String(value).split(/\s+/).filter(Boolean)) this.classList.add(name)
  }
  get textContent() { return this._textContent }
  set textContent(value) { this._textContent = String(value); this.children = [] }
  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === 'object') node.parentNode = this
      this.children.push(node)
    }
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  removeAttribute(name) { this.attributes.delete(name) }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || []
    list.push(listener)
    this.listeners.set(type, list)
  }
  dispatchEvent(type, init = {}) {
    const event = { type, target: this, preventDefault() {}, stopPropagation() {}, ...init }
    for (const listener of [...(this.listeners.get(type) || [])]) listener(event)
  }
  click() { this.dispatchEvent('click') }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this }
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
  querySelectorAll(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : null
    const matches = []
    const visit = node => {
      for (const child of node.children) {
        if (className && child.classList?.contains(className)) matches.push(child)
        visit(child)
      }
    }
    visit(this)
    return matches
  }
}

function makeFakeDocument() {
  const elements = new Map()
  const listeners = new Map()
  const document = {
    title: '',
    activeElement: null,
    documentElement: { lang: '', dataset: {}, clientWidth: 780 },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new FakeElement('div', id, document))
      return elements.get(id)
    },
    createElement(tagName) { return new FakeElement(tagName, '', document) },
    addEventListener(type, listener) {
      const list = listeners.get(type) || []
      list.push(listener)
      listeners.set(type, list)
    },
    dispatchEvent(type, init = {}) {
      const event = { type, target: document, preventDefault() {}, stopPropagation() {}, ...init }
      for (const listener of [...(listeners.get(type) || [])]) listener(event)
    },
  }
  return document
}

function fakeElectron() {
  const ipcHandlers = new Map()
  const createdWindows = []
  let protocolHandler = null
  const isolated = {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle(_scheme, handler) { protocolHandler = handler } },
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
    async loadURL(url) { this.webContents.mainFrame.url = url }
  }
  return {
    ipcHandlers,
    createdWindows,
    ipcMain: { handle(channel, handler) { ipcHandlers.set(channel, handler) } },
    session,
    FakeBrowserWindow,
    protocol: request => protocolHandler(request),
  }
}

test('#6133 Windows dialog renders drive-root breadcrumbs and validates save/new-folder names against traversal', async () => {
  const electron = fakeElectron()
  const facade = createLinuxDialogFacade({
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
    },
    BrowserWindow: electron.FakeBrowserWindow,
    session: electron.session,
    ipcMain: electron.ipcMain,
    nativeTheme: { shouldUseDarkColors: false },
    getLocale: () => 'en',
    getHomeDir: () => 'C:\\Users\\Alice',
    platform: 'win32',
    forceAppDialog: true,
  })
  const pending = facade.showSaveDialog({ isDestroyed: () => false }, {
    title: 'Save', defaultPath: 'C:\\Users\\Alice\\Documents\\copy.fd', properties: ['createDirectory'],
  })
  await new Promise(resolve => setImmediate(resolve))
  const dialogWindow = electron.createdWindows[0]
  assert.ok(dialogWindow)
  const scriptUrl = new URL('linux-file-dialog.js', dialogWindow.webContents.mainFrame.url).href
  const scriptResponse = await electron.protocol({ method: 'GET', url: scriptUrl })
  assert.equal(scriptResponse.status, 200)
  const script = await scriptResponse.text()
  new vm.Script(script)

  const document = makeFakeDocument()
  const listCalls = []
  const state = { confirmCalls: [], mkdirCalls: [] }
  const dirEntries = target => [
    { name: 'report.fd', path: `${target}\\report.fd`, isDirectory: false, size: 10, mtimeMs: 0, ext: 'fd' },
  ]
  const api = {
    init: async () => ({
      mode: 'save', locale: 'en', platform: 'win32', pathSeparator: '\\', dark: false, embedded: false,
      title: 'Save', buttonLabel: 'Save', directoryOnly: false, multi: false, allowCreateDirectory: true,
      initialDir: 'C:\\Users\\Alice\\Documents', defaultFilename: 'copy.fd', filters: [],
      places: [{ label: 'C:\\', path: 'C:\\' }], text: T,
    }),
    list: async targetPath => {
      listCalls.push(targetPath)
      return { ok: true, dir: targetPath, parentDir: targetPath === 'C:\\' ? 'C:\\' : path.win32.dirname(targetPath), entries: dirEntries(targetPath) }
    },
    confirm: async payload => { state.confirmCalls.push(payload); return { ok: true } },
    cancel: () => {},
    mkdir: async (parentPath, name) => { state.mkdirCalls.push([parentPath, name]); return { ok: true, path: `${parentPath}\\${name}` } },
  }
  vm.runInNewContext(script, { window: { linuxFileDialog: api }, document, console, setTimeout, clearTimeout })
  await waitFor(() => listCalls.includes('C:\\Users\\Alice\\Documents'), 'initial Windows directory listing')

  const breadcrumbs = document.getElementById('breadcrumbs').children
  const root = breadcrumbs[0]
  assert.equal(root.textContent, 'C:\\')
  const crumbLabels = []
  for (const node of breadcrumbs.slice(1)) {
    if (node.classList.contains('crumb')) crumbLabels.push(node.textContent)
    else if (node.classList.contains('crumb-sep')) assert.equal(node.textContent, '\\')
  }
  assert.deepEqual(crumbLabels, ['Users', 'Alice', 'Documents'])
  root.click()
  await waitFor(() => listCalls.includes('C:\\'), 'Windows drive root navigation')

  const filename = document.getElementById('filename-input')
  filename.value = '..\\escape.fd'
  document.getElementById('confirm-btn').click()
  assert.equal(state.confirmCalls.length, 0)
  assert.equal(document.getElementById('status-banner').textContent, 'Enter a valid name')

  filename.value = 'safe.fd'
  document.getElementById('confirm-btn').click()
  await waitFor(() => state.confirmCalls.length === 1, 'valid save confirm')
  assert.equal(state.confirmCalls[0].dir, 'C:\\Users\\Alice\\Documents')
  assert.equal(state.confirmCalls[0].filename, 'safe.fd')

  const newFolder = document.getElementById('new-folder-input')
  newFolder.value = 'C:escape'
  document.getElementById('new-folder-create').click()
  assert.equal(state.mkdirCalls.length, 0)
  assert.equal(document.getElementById('status-banner').textContent, 'Enter a valid name')

  newFolder.value = 'NewFolder'
  document.getElementById('new-folder-create').click()
  await waitFor(() => state.mkdirCalls.length === 1, 'valid mkdir')
  assert.deepEqual(state.mkdirCalls[0], ['C:\\Users\\Alice\\Documents', 'NewFolder'])

  dialogWindow.emit('closed')
  await pending.catch(() => {})
})

test('#6133 dialog IPC fails closed on Windows traversal names for save and mkdir', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-6133-dialog-')))
  const electron = fakeElectron()
  try {
    const facade = createLinuxDialogFacade({
      dialog: {
        async showOpenDialog() { return { canceled: true, filePaths: [] } },
        async showSaveDialog() { return { canceled: true } },
      },
      BrowserWindow: electron.FakeBrowserWindow,
      session: electron.session,
      ipcMain: electron.ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'en',
      getHomeDir: () => scratch,
      platform: 'linux',
      forceAppDialog: true,
    })
    const pending = facade.showSaveDialog({ isDestroyed: () => false }, {
      title: 'Save', defaultPath: 'copy.fd', properties: ['createDirectory'],
    })
    await new Promise(resolve => setImmediate(resolve))
    const window = electron.createdWindows[0]
    const senderEvent = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.allowCreateDirectory, true)

    for (const bad of ['..\\escape', 'C:escape', 'sub/dir', 'sub\\dir', '..', '.', 'bad\0name']) {
      const saveResult = await electron.ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, {
        mode: 'save', dir: scratch, filename: bad, extensions: ['fd'], forceOverwrite: false,
      })
      assert.equal(saveResult.ok, false, `save name ${bad}`)
      assert.equal(saveResult.error, init.text.invalidName, `save name ${bad}`)
      const mkdirResult = await electron.ipcHandlers.get('design-linux-dialog:mkdir')(senderEvent, {
        parentPath: scratch, name: bad,
      })
      assert.equal(mkdirResult.ok, false, `mkdir name ${bad}`)
      assert.equal(mkdirResult.error, init.text.invalidName, `mkdir name ${bad}`)
    }
    await assert.rejects(() => access(path.join(path.dirname(scratch), 'escape')))
    window.emit('closed')
    await pending.catch(() => {})
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
