import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createAppMessageDialog } from '../src/app-message-dialog.mjs'
import { createHostMessageBox } from '../src/dialog-box.mjs'

function fixture({ dark = false, locale = 'en' } = {}) {
  const windows = []
  const sent = []
  const listeners = new Map()
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.shown = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        send: (...args) => sent.push(args),
        setWindowOpenHandler() {},
        setIgnoreMenuShortcuts() {},
      })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) { this.webContents.mainFrame.url = url; this.url = url; return Promise.resolve() }
    show() { this.shown = true }
    moveTop() {}
    focus() {}
    destroy() { this.destroyed = true; this.emit('closed') }
    setMenuBarVisibility() {}
  }
  const ipcMain = { on(channel, fn) { listeners.set(channel, fn) } }
  const dialog = createAppMessageDialog({
    BrowserWindow: FakeWindow,
    ipcMain,
    nativeTheme: { shouldUseDarkColors: dark },
    getLocale: () => locale,
  })
  return { dialog, windows, sent, listeners }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('#5436 app message dialogs are self-drawn sandboxed BrowserWindows and validate the responder', async () => {
  const f = fixture()
  const parent = { isDestroyed: () => false, on() {}, removeListener() {} }
  const pending = f.dialog.ask(parent, {
    type: 'warning', title: 'Replace file?', message: 'Existing target', detail: 'Path detail',
    buttons: [' Cancel ', 'Replace', '   '], defaultId: 1, cancelId: 0,
  })
  await tick()
  assert.equal(f.windows.length, 1)
  const child = f.windows[0]
  assert.equal(child.options.frame, false)
  assert.equal(child.options.modal, true)
  assert.equal(child.options.parent, parent)
  assert.equal(child.options.webPreferences.sandbox, true)
  assert.equal(child.options.webPreferences.contextIsolation, true)
  assert.equal(child.options.webPreferences.nodeIntegration, false)
  assert.equal(child.options.webPreferences.devTools, false)
  assert.match(child.options.webPreferences.preload, /app-dialog-preload\.cjs$/)
  assert.match(child.url, /^data:text\/html;charset=utf-8,/)
  assert.match(decodeURIComponent(child.url), /Content-Security-Policy/)
  assert.equal(child.shown, true)
  const init = f.sent.find(([channel]) => channel === 'design-app-dialog:init')
  assert.ok(init)
  const payload = init[1]
  assert.equal(payload.title, 'Replace file?')
  assert.equal(payload.message, 'Existing target')
  assert.equal(payload.detail, 'Path detail')
  assert.deepEqual(payload.buttons, ['Cancel', 'Replace', 'OK'])
  assert.equal(payload.defaultId, 1)
  assert.equal(payload.cancelId, 0)
  assert.equal(payload.locale, 'en')

  const respond = f.listeners.get('design-app-dialog:respond')
  assert.ok(respond)
  // A wrong sender or unknown request id must not settle or destroy the dialog.
  respond({ sender: {}, senderFrame: {} }, { id: payload.id, response: 1 })
  assert.equal(child.destroyed, false)
  respond({ sender: child.webContents, senderFrame: child.webContents.mainFrame }, { id: 'wrong', response: 1 })
  assert.equal(child.destroyed, false)
  respond({ sender: child.webContents, senderFrame: child.webContents.mainFrame }, { id: payload.id, response: 9 })
  assert.equal(child.destroyed, false)
  respond({ sender: child.webContents, senderFrame: child.webContents.mainFrame }, { id: payload.id, response: 1 })
  assert.deepEqual(await pending, { response: 1 })
  assert.equal(child.destroyed, true)
})

test('#5436 app message dialogs default to cancel on close, bound payload text, and queue concurrently', async () => {
  const f = fixture({ dark: true, locale: 'zh-CN' })
  const first = f.dialog.ask({
    message: 'm'.repeat(10000), detail: 'd'.repeat(30000), buttons: Array.from({ length: 20 }, (_, i) => `B${i}`),
    defaultId: 99, cancelId: -1, title: 't'.repeat(500),
  })
  await tick()
  assert.equal(f.windows.length, 1)
  const firstChild = f.windows[0]
  const init = f.sent.find(([channel]) => channel === 'design-app-dialog:init')?.[1]
  assert.equal(init.title.length, 160)
  assert.equal(init.message.length, 4000)
  assert.equal(init.detail.length, 16000)
  assert.equal(init.buttons.length, 8)
  assert.equal(init.defaultId, 0)
  assert.equal(init.cancelId, 0)
  assert.equal(init.dark, true)
  assert.equal(init.locale, 'zh-CN')

  // A second request waits for the first active window instead of stacking.
  const second = f.dialog.ask({ message: 'second', buttons: ['OK'] })
  await tick()
  assert.equal(f.windows.length, 1)
  firstChild.emit('closed')
  assert.deepEqual(await first, { response: 0 })
  await tick()
  assert.equal(f.windows.length, 2)
  const secondChild = f.windows[1]
  const secondPayload = f.sent.filter(([channel]) => channel === 'design-app-dialog:init').at(-1)[1]
  secondChild.webContents.emit('render-process-gone')
  assert.deepEqual(await second, { response: 0 })
  assert.ok(secondPayload)
})

test('#5436 desktop source has no OS-native showMessageBox call sites', async () => {
  const files = [
    'main.mjs', 'workspace-roots.mjs', 'automation-bridge.mjs', 'sketch-session.mjs',
    'register-exports.mjs', 'isolated-session.mjs',
  ]
  for (const file of files) {
    const source = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /dialog\.showMessageBox(?:Sync)?\b/, `${file} must use the self-drawn app dialog`)
    assert.doesNotMatch(source, /showMessageBoxSync\b/, `${file} must not call showMessageBoxSync`)
  }
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(main, /LEGACY_USER_DATA_MIGRATED/)
  assert.doesNotMatch(main, /migrated\.source/)
})


test('#5436 production Electron always routes host messages to the app dialog, while test fakes keep their injected dialog', async () => {
  const calls = []
  const appDialog = { async ask(parent, options) { calls.push(['app', parent, options]); return { response: 1 } } }
  let legacyCalls = 0
  const dialog = { async showMessageBox() { legacyCalls += 1; return { response: 0 } } }
  const hadElectron = Object.prototype.hasOwnProperty.call(process.versions, 'electron')
  const previousElectron = process.versions.electron
  try {
    Object.defineProperty(process.versions, 'electron', { value: '44.7.0', configurable: true, writable: true })
    const box = createHostMessageBox({ appDialog, dialog })
    const parent = { isDestroyed: () => false }
    assert.deepEqual(await box(parent, { message: 'M', buttons: ['A', 'B'], cancelId: 0 }), { response: 1 })
    assert.equal(legacyCalls, 0)
    assert.equal(calls.at(-1)[0], 'app')
    assert.equal(calls.at(-1)[1], parent)

    delete process.versions.electron
    const testBox = createHostMessageBox({ appDialog, dialog })
    assert.deepEqual(await testBox({ message: 'M', cancelId: 0 }), { response: 0 })
    assert.equal(legacyCalls, 1)
  } finally {
    if (hadElectron) Object.defineProperty(process.versions, 'electron', { value: previousElectron, configurable: true, writable: true })
    else delete process.versions.electron
  }
})

test('#7901 app dialog preload answers each request exactly once across clicks, keys and replacement', async () => {
  const source = await readFile(new URL('../src/app-dialog-preload.cjs', import.meta.url), 'utf8')
  const sent = [], ipcRenderer = Object.assign(new EventEmitter(), { send: (channel, data) => sent.push([channel, data.id, data.response]) })
  const events = new EventEmitter()
  const window = { addEventListener: events.on.bind(events), removeEventListener: events.off.bind(events) }
  let buttons = []
  function createElement(tagName) {
    const element = {
      dataset: {}, children: [], setAttribute() {}, focus() {},
      addEventListener(type, callback) { this[type] = callback },
      append(...items) { this.children.push(...items) },
      remove() { document.body.children = document.body.children.filter(item => item !== this) },
    }
    if (tagName === 'button') buttons.push(element)
    return element
  }
  const document = { createElement, documentElement: createElement('html'), body: createElement('body') }
  vm.runInNewContext(source, { require: () => ({ ipcRenderer }), window, document })
  const init = id => {
    buttons = []
    ipcRenderer.emit('design-app-dialog:init', {}, { id, defaultId: 0, cancelId: 1, buttons: ['OK', 'Cancel'] })
    return buttons
  }
  const key = (key, options = {}) => events.emit('keydown', { key, preventDefault() {}, stopPropagation() {}, ...options })
  const stale = init('old')
  const current = init('choose')
  stale[2].click()
  current[1].click()
  current[2].click()
  init('close')[0].click()
  init('escape')
  key('Escape', { isComposing: true })
  key('Enter', { metaKey: true })
  key('Escape')
  init('confirm')
  key('Enter')
  assert.deepEqual(sent, [['choose', 0], ['close', 1], ['escape', 1], ['confirm', 0]].map(pair => ['design-app-dialog:respond', ...pair]))
  assert.equal(events.listenerCount('keydown'), 0)
})
