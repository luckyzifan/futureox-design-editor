import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
  contains(node) {
    if (node === this) return true
    return this.children.some(child => child === node || (child && typeof child.contains === 'function' && child.contains(node)))
  }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }
  dispatchEvent(type, init = {}) {
    const event = {
      type,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...init,
    }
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

function createFakeDocument() {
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
      const registered = listeners.get(type) || []
      registered.push(listener)
      listeners.set(type, registered)
    },
    dispatchEvent(type, init = {}) {
      const event = {
        type,
        target: document,
        preventDefault() {},
        stopPropagation() {},
        ...init,
      }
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
  return {
    rows,
    names: rows.map(row => row.children[0].children[1].textContent),
  }
}

function rowFor(document, name) {
  return listingState(document).rows.find(row => row.children[0].children[1].textContent === name)
}

function isDisabled(document, name) {
  const row = rowFor(document, name)
  assert.ok(row, `Expected row for ${name}`)
  return row.classList.contains('disabled')
}

const OPEN_FILTERS = [
  { name: '设计文件', extensions: ['fd', 'sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'pdf', 'json'] },
  { name: 'Futureox Design 设计文件', extensions: ['fd'] },
  { name: 'Sketch / Figma / SVG / PDF', extensions: ['sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'pdf', 'json'] },
  { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'tif', 'tiff', 'heic', 'heif'] },
  { name: '全部文件', extensions: ['*'] },
]

const OPEN_FILTER_TEXTS = [
  '设计文件 (.fd, .sketch, .fig, .jam, .deck, .svg, .svgz, .pdf, .json)',
  'Futureox Design 设计文件 (.fd)',
  'Sketch / Figma / SVG / PDF (.sketch, .fig, .jam, .deck, .svg, .svgz, .pdf, .json)',
  '图片文件 (.png, .jpg, .jpeg, .webp, .gif, .tif, .tiff, .heic, .heif)',
  '全部文件 (*)',
]

async function bootDialog({ initialDir, filters, mode = 'open', locale = 'zh-CN', defaultFilename = '' }) {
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
    getLocale: () => locale,
    getHomeDir: () => initialDir,
    platform: 'linux',
    forceAppDialog: true,
  })
  const pending = mode === 'save'
    ? facade.showSaveDialog({ isDestroyed: () => false }, {
      title: '保存文件',
      defaultPath: defaultFilename || 'export.fd',
      filters,
      properties: ['createDirectory'],
    })
    : facade.showOpenDialog({ isDestroyed: () => false }, {
      title: '打开文件',
      defaultPath: initialDir,
      properties: ['openFile'],
      filters,
    })
  await new Promise(resolve => setImmediate(resolve))
  const dialogWindow = electron.createdWindows[0]
  assert.ok(dialogWindow, 'Linux app dialog window should be created')
  const htmlUrl = dialogWindow.webContents.mainFrame.url
  const htmlResponse = await electron.protocol({ method: 'GET', url: htmlUrl })
  const cssUrl = new URL('linux-file-dialog.css', htmlUrl).href
  const cssResponse = await electron.protocol({ method: 'GET', url: cssUrl })
  const scriptUrl = new URL('linux-file-dialog.js', htmlUrl).href
  const scriptResponse = await electron.protocol({ method: 'GET', url: scriptUrl })
  assert.equal(htmlResponse.status, 200)
  assert.equal(cssResponse.status, 200)
  assert.equal(scriptResponse.status, 200)
  const senderEvent = { sender: dialogWindow.webContents, senderFrame: dialogWindow.webContents.mainFrame }
  const init = await electron.ipcHandlers.get('design-linux-dialog:init')(senderEvent)
  const document = createFakeDocument()
  const state = { cancelCalls: 0, confirmCalls: [] }
  const api = {
    init: async () => init,
    list: async targetPath => {
      const result = await listDialogDirectory(targetPath)
      return result.ok ? result : { ok: false, error: init.text.unreadableDir }
    },
    confirm: async payload => {
      state.confirmCalls.push(payload)
      return { ok: true }
    },
    cancel: () => { state.cancelCalls += 1 },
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
  const cleanup = async () => {
    try { await electron.ipcHandlers.get('design-linux-dialog:cancel')(senderEvent) } catch {}
    await pending.catch(() => {})
  }
  return {
    document,
    state,
    cleanup,
    html: await htmlResponse.text(),
    css: await cssResponse.text(),
  }
}

test('#3955/#3956/#3957: Linux app dialog replaces the native filter select with an app-styled listbox while preserving options', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-filter-menu-')))
  try {
    await writeFile(path.join(scratch, 'design.fd'), 'fd')
    await writeFile(path.join(scratch, 'photo.png'), 'png')
    await writeFile(path.join(scratch, 'notes.txt'), 'txt')
    const { document, cleanup, html, css } = await bootDialog({ initialDir: scratch, filters: OPEN_FILTERS })
    try {
      assert.equal(/<\s*select\b/i.test(html), false, 'No native select element may remain for the filter')
      assert.equal(html.includes('filter-select'), false)
      assert.match(html, /id="filter-trigger"[^>]*aria-haspopup="listbox"[^>]*aria-labelledby="filter-label filter-value"/)
      assert.match(html, /id="filter-menu"[^>]*role="listbox"/)
      assert.match(css, /\.dropdown-menu\{[^}]*border-radius:10px/)
      assert.match(css, /\.dropdown-option\.selected\{[^}]*background:var\(--accent-soft\)[^}]*color:var\(--text\)/)
      assert.match(css, /\.dropdown-check\{[^}]*visibility:hidden/)
      assert.match(css, /\.dropdown-option\.selected \.dropdown-check\{visibility:visible\}/)

      const trigger = document.getElementById('filter-trigger')
      const menu = document.getElementById('filter-menu')
      assert.equal(document.getElementById('filter-label').textContent, '文件类型')
      assert.equal(document.getElementById('filter-value').textContent, OPEN_FILTER_TEXTS[0])
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')
      assert.equal(menu.classList.contains('hidden'), true)

      const options = [...menu.children]
      assert.equal(options.length, OPEN_FILTERS.length)
      assert.deepEqual(options.map(option => option.children[1].textContent), OPEN_FILTER_TEXTS)
      options.forEach((option, index) => {
        assert.equal(option.getAttribute('role'), 'option')
        assert.equal(option.getAttribute('aria-selected'), index === 0 ? 'true' : 'false')
        assert.equal(option.children[0].textContent, '✓')
        assert.equal(option.classList.contains('selected'), index === 0)
      })
    } finally {
      await cleanup()
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#3955/#3956/#3957: filter listbox supports keyboard, selection, click outside and updates matchesFilter instead of the native popup', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-filter-keys-')))
  try {
    await writeFile(path.join(scratch, 'design.fd'), 'fd')
    await writeFile(path.join(scratch, 'photo.png'), 'png')
    await writeFile(path.join(scratch, 'notes.txt'), 'txt')
    const { document, state, cleanup } = await bootDialog({ initialDir: scratch, filters: OPEN_FILTERS })
    try {
      const trigger = document.getElementById('filter-trigger')
      const menu = document.getElementById('filter-menu')
      const options = [...menu.children]
      const value = document.getElementById('filter-value')
      assert.equal(isDisabled(document, 'design.fd'), false)
      assert.equal(isDisabled(document, 'photo.png'), true)
      assert.equal(isDisabled(document, 'notes.txt'), true)

      // Enter opens the listbox with the current option active.
      trigger.focus()
      trigger.dispatchEvent('keydown', { key: 'Enter' })
      assert.equal(menu.classList.contains('hidden'), false)
      assert.equal(trigger.getAttribute('aria-expanded'), 'true')
      assert.equal(trigger.getAttribute('aria-activedescendant'), 'filter-option-0')
      assert.equal(options[0].classList.contains('active'), true)
      assert.equal(options[0].classList.contains('selected'), true)

      // Escape closes without changing the filter or canceling the dialog.
      trigger.dispatchEvent('keydown', { key: 'Escape' })
      assert.equal(menu.classList.contains('hidden'), true)
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')
      assert.equal(trigger.getAttribute('aria-activedescendant'), null)
      assert.equal(value.textContent, OPEN_FILTER_TEXTS[0])
      assert.equal(state.cancelCalls, 0)

      // Space opens; Arrow keys move the active option; Enter selects it.
      trigger.dispatchEvent('keydown', { key: ' ' })
      assert.equal(menu.classList.contains('hidden'), false)
      for (let step = 0; step < 3; step++) trigger.dispatchEvent('keydown', { key: 'ArrowDown' })
      assert.equal(options[3].classList.contains('active'), true)
      assert.equal(trigger.getAttribute('aria-activedescendant'), 'filter-option-3')
      assert.equal(options[0].classList.contains('selected'), true)
      trigger.dispatchEvent('keydown', { key: 'Enter' })
      assert.equal(menu.classList.contains('hidden'), true)
      assert.equal(value.textContent, OPEN_FILTER_TEXTS[3])
      assert.equal(options[3].getAttribute('aria-selected'), 'true')
      assert.equal(options[3].classList.contains('selected'), true)
      assert.equal(options[0].getAttribute('aria-selected'), 'false')
      assert.equal(options[0].classList.contains('selected'), false)
      assert.equal(isDisabled(document, 'photo.png'), false)
      assert.equal(isDisabled(document, 'design.fd'), true)
      assert.equal(document.activeElement, trigger)

      // Click opens; clicking outside closes without changing the selection.
      trigger.click()
      assert.equal(menu.classList.contains('hidden'), false)
      document.dispatchEvent('click', { target: document.getElementById('listing') })
      assert.equal(menu.classList.contains('hidden'), true)
      assert.equal(value.textContent, OPEN_FILTER_TEXTS[3])

      // Clicking an option selects it and updates the filter.
      trigger.click()
      options[4].click()
      assert.equal(menu.classList.contains('hidden'), true)
      assert.equal(value.textContent, OPEN_FILTER_TEXTS[4])
      assert.equal(options[4].getAttribute('aria-selected'), 'true')
      assert.equal(isDisabled(document, 'notes.txt'), false)
      assert.equal(isDisabled(document, 'photo.png'), false)

      // Document-level Escape closes an open listbox before the dialog.
      trigger.click()
      document.dispatchEvent('keydown', { key: 'Escape' })
      assert.equal(menu.classList.contains('hidden'), true)
      assert.equal(state.cancelCalls, 0)
    } finally {
      await cleanup()
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#3957: save dialog displays the selected format in the app listbox and keeps its extensions for confirm', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-filter-save-')))
  try {
    await writeFile(path.join(scratch, 'design.fd'), 'fd')
    await writeFile(path.join(scratch, 'photo.png'), 'png')
    const filters = [{ name: 'Futureox Design 设计文件', extensions: ['fd'] }]
    const { document, state, cleanup } = await bootDialog({
      initialDir: scratch,
      filters,
      mode: 'save',
      defaultFilename: 'copy.fd',
    })
    try {
      const trigger = document.getElementById('filter-trigger')
      const menu = document.getElementById('filter-menu')
      const options = [...menu.children]
      assert.equal(document.getElementById('filter-value').textContent, 'Futureox Design 设计文件 (.fd)')
      assert.equal(options.length, 1)
      assert.equal(options[0].children[1].textContent, 'Futureox Design 设计文件 (.fd)')
      assert.equal(options[0].getAttribute('aria-selected'), 'true')
      assert.equal(isDisabled(document, 'design.fd'), false)
      assert.equal(isDisabled(document, 'photo.png'), true)

      trigger.click()
      assert.equal(menu.classList.contains('hidden'), false)
      options[0].click()
      assert.equal(menu.classList.contains('hidden'), true)
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')
      assert.equal(document.getElementById('filter-value').textContent, 'Futureox Design 设计文件 (.fd)')

      document.getElementById('filename-input').value = 'copy'
      document.getElementById('confirm-btn').click()
      await waitFor(() => state.confirmCalls.length === 1, 'save confirm')
      assert.deepEqual(state.confirmCalls[0].extensions, ['fd'])
    } finally {
      await cleanup()
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
