import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createLinuxDialogFacade, listDialogDirectory } from '../src/linux-file-dialog.mjs'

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
    this.listeners = new Map()
    this.classList = new FakeClassList()
    this.dataset = {}
    this.attributes = new Map()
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
  set className(value) { this.classList = new FakeClassList(); for (const name of String(value).split(/\s+/).filter(Boolean)) this.classList.add(name) }
  get textContent() { return this._textContent }
  set textContent(value) { this._textContent = String(value); this.children = [] }
  append(...nodes) { this.children.push(...nodes) }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }
  dispatchEvent(type, init = {}) {
    const event = { type, preventDefault() {}, stopPropagation() {}, ...init }
    for (const listener of this.listeners.get(type) || []) listener(event)
  }
  click() { this.dispatchEvent('click') }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this }
  select() {}
  setSelectionRange() {}
  querySelectorAll(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : null
    const matches = []
    const visit = node => {
      for (const child of node.children) {
        if (className && child.classList.contains(className)) matches.push(child)
        visit(child)
      }
    }
    visit(this)
    return matches
  }
}

const DIALOG_ELEMENT_IDS = [
  'breadcrumbs', 'cancel-btn', 'close-btn', 'col-modified', 'col-name', 'col-size', 'col-type',
  'confirm-btn', 'dialog-title', 'filename-field', 'filename-input', 'filename-label', 'filter-field',
  'filter-label', 'filter-select', 'footer-actions', 'listing', 'new-folder-bar', 'new-folder-btn',
  'new-folder-cancel', 'new-folder-create', 'new-folder-input', 'overwrite-back', 'overwrite-bar',
  'overwrite-confirm', 'overwrite-text', 'path-input', 'path-wrap', 'places', 'places-heading',
  'search-input', 'show-hidden', 'show-hidden-label', 'status-banner', 'up-btn',
]

function createFakeDocument() {
  const elements = new Map()
  const document = {
    title: '',
    activeElement: null,
    documentElement: { lang: '', dataset: {} },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new FakeElement('div', id, document))
      return elements.get(id)
    },
    createElement(tagName) { return new FakeElement(tagName, '', document) },
    addEventListener() {},
  }
  for (const id of DIALOG_ELEMENT_IDS) elements.set(id, new FakeElement('div', id, document))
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
    ipcMain: { handle(channel, handler) { ipcHandlers.set(channel, handler) } },
    ipcHandlers,
    createdWindows,
    session,
    FakeBrowserWindow,
    protocol: request => protocolHandler(request),
  }
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail(`Timed out waiting for ${label}`)
}

function listingState(document) {
  const listing = document.getElementById('listing')
  const rows = listing.children.filter(child => child.classList.contains('row'))
  const empty = listing.children.find(child => child.classList.contains('empty'))
  return {
    rows,
    names: rows.map(row => row.children[0].children[1].textContent),
    empty: empty ? empty.textContent : null,
  }
}

function rowFor(document, name) {
  return listingState(document).rows.find(row => row.children[0].children[1].textContent === name)
}

function setSearch(document, value) {
  const input = document.getElementById('search-input')
  input.value = value
  input.dispatchEvent('input')
}

async function bootDialog(initialDir) {
  const electron = fakeElectron()
  const facade = createLinuxDialogFacade({
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
      async showMessageBox() { return { response: 0 } },
    },
    BrowserWindow: electron.FakeBrowserWindow,
    session: electron.session,
    ipcMain: electron.ipcMain,
    nativeTheme: { shouldUseDarkColors: false },
    getLocale: () => 'zh-CN',
    getHomeDir: () => initialDir,
    platform: 'linux',
    forceAppDialog: true,
  })
  const pending = facade.showOpenDialog({ isDestroyed: () => false }, {
    title: '打开 Futureox Design 文件',
    defaultPath: initialDir,
    properties: ['openFile'],
    filters: [],
  })
  await new Promise(resolve => setImmediate(resolve))
  const dialogWindow = electron.createdWindows[0]
  assert.ok(dialogWindow, 'Linux app dialog window should be created')
  const scriptUrl = new URL('linux-file-dialog.js', dialogWindow.webContents.mainFrame.url).href
  const scriptResponse = await electron.protocol({ method: 'GET', url: scriptUrl })
  assert.equal(scriptResponse.status, 200)
  const senderEvent = { sender: dialogWindow.webContents, senderFrame: dialogWindow.webContents.mainFrame }
  const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)
  const document = createFakeDocument()
  const api = {
    init: async () => init,
    list: async targetPath => {
      const result = await listDialogDirectory(targetPath)
      return result.ok ? result : { ok: false, error: init.text.unreadableDir }
    },
    confirm: async () => ({ ok: true }),
    cancel: () => {},
    mkdir: async () => ({ ok: false }),
  }
  vm.runInNewContext(await scriptResponse.text(), {
    window: { linuxFileDialog: api },
    document,
    console,
    setTimeout,
    clearTimeout,
  })
  await waitFor(() => listingState(document).rows.length > 0, 'initial directory listing')
  return { document, electron, senderEvent, pending }
}

test('#3726: entering a folder clears the parent search filter and shows its files; genuine empty and active filters still report correctly', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-dir-filter-')))
  try {
    const targetDir = path.join(scratch, 'futureox-t463')
    const emptyDir = path.join(scratch, 'futureox-empty')
    await mkdir(targetDir, { recursive: true })
    await mkdir(emptyDir, { recursive: true })
    await writeFile(path.join(targetDir, 'launch-map.md'), 'map')

    const { document, electron, senderEvent, pending } = await bootDialog(scratch)
    const search = document.getElementById('search-input')
    const listing = document.getElementById('listing')
    const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)

    assert.deepEqual(listingState(document).names, ['futureox-empty', 'futureox-t463'])
    assert.equal(init.text.noMatches, '没有匹配的文件')
    assert.equal(init.text.emptyDir, '此文件夹为空')

    // The filter applies in the current folder and leaves only the matching folder.
    setSearch(document, 'futureox-t4')
    assert.deepEqual(listingState(document).names, ['futureox-t463'])

    // Entering the folder must not carry the parent filter into the new directory.
    rowFor(document, 'futureox-t463').dispatchEvent('dblclick')
    await waitFor(() => listingState(document).names.includes('launch-map.md'), 'file inside entered folder')
    assert.equal(search.value, '')
    assert.deepEqual(listingState(document).names, ['launch-map.md'])
    assert.equal(listingState(document).empty, null)

    // Filtering the newly entered folder still works and distinguishes "no
    // matches" from an actually empty folder.
    setSearch(document, 'unmatched-file')
    assert.deepEqual(listingState(document).names, [])
    assert.equal(listingState(document).empty, '没有匹配的文件')
    setSearch(document, '')
    assert.deepEqual(listingState(document).names, ['launch-map.md'])

    // Go back up: the cleared filter stays cleared, and a genuinely empty
    // folder still shows the empty-folder message.
    document.getElementById('up-btn').click()
    await waitFor(() => listingState(document).names.includes('futureox-empty'), 'parent directory listing')
    assert.equal(search.value, '')
    setSearch(document, 'futureox-e')
    assert.deepEqual(listingState(document).names, ['futureox-empty'])
    rowFor(document, 'futureox-empty').dispatchEvent('dblclick')
    await waitFor(() => listingState(document).empty === '此文件夹为空', 'empty directory message')
    assert.equal(search.value, '')
    assert.deepEqual(listingState(document).names, [])
    assert.equal(listingState(document).empty, '此文件夹为空')
    assert.ok(listing.children.length > 0)

    await electron.ipcHandlers.get('design-linux-dialog:cancel')(senderEvent)
    await pending
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
