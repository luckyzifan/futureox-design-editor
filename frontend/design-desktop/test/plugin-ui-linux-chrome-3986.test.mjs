import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { PLUGIN_UI_CSP, createPluginUiHost } from '../src/plugin-ui.mjs'

function makeHost(platform) {
  const windows = []
  const sent = []
  const host = createPluginUiHost({
    platform,
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.menuBarHidden = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        windows.push(this)
      }
      isDestroyed() { return false }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setMenuBarVisibility(visible) { this.menuBarHidden = visible === false }
      show() {}
      hide() {}
      close() { this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  return { host, windows, sent }
}

test('#3986 Linux plugin UI window is frameless with app-owned chrome and keeps the sandbox contract', async () => {
  const { host, windows, sent } = makeHost('linux')
  await host.open({ html: '<main>Labeled rectangles</main>', width: 300, height: 220, title: 'Labeled rectangles' })
  const window = windows[0]
  assert.equal(window.options.frame, false)
  assert.equal(window.options.autoHideMenuBar, true)
  assert.equal(window.menuBarHidden, true)
  assert.equal(window.options.title, 'Labeled rectangles')
  // Existing plugin UI sandbox / preload / CSP contract stays intact.
  assert.equal(window.options.webPreferences.sandbox, true)
  assert.equal(window.options.webPreferences.contextIsolation, true)
  assert.equal(window.options.webPreferences.nodeIntegration, false)
  assert.equal(window.options.webPreferences.preload, '/plugin-ui-preload.cjs')
  assert.equal(window.options.webPreferences.v8CacheOptions, 'bypassHeatCheck')
  const document = Buffer.from(window.url.split(',')[1], 'base64').toString('utf8')
  assert.ok(document.includes(`content="${PLUGIN_UI_CSP}"`))
  assert.match(document, /<main>Labeled rectangles<\/main>/)
  // Frameless must not change message delivery or close behavior.
  await host.open({ html: '<p>next</p>', title: 'Next' })
  const next = windows[1]
  assert.equal(next.options.frame, false)
  host.post({ ok: true })
  next.webContents.emit('did-finish-load')
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-deliver', { pluginMessage: { ok: true } }])
  host.close()
  assert.equal(next.options.frame, false)
})

test('#3986 macOS and Windows plugin UI windows keep their existing platform framing', async () => {
  for (const platform of ['darwin', 'win32']) {
    const { host, windows } = makeHost(platform)
    await host.open({ html: '<p>platform</p>' })
    const window = windows[0]
    assert.notEqual(window.options.frame, false, `${platform} must keep its existing frame`)
    assert.equal(window.menuBarHidden, false)
    assert.equal(window.options.autoHideMenuBar, true)
    assert.equal(window.options.webPreferences.sandbox, true)
    host.close()
  }
})

test('#4977 Linux frameless plugin UI injects draggable header, offsets away from centered host close button, and forwards bare Escape as dismiss-host', async () => {
  const windows = []
  const sent = []
  const parent = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 100, y: 50, width: 1280, height: 800 }),
  }
  const host = createPluginUiHost({
    platform: 'linux',
    parent,
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.menuBarHidden = false
        this.closed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        windows.push(this)
      }
      isDestroyed() { return this.closed }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setMenuBarVisibility(visible) { this.menuBarHidden = visible === false }
      show() {}
      hide() {}
      close() { this.closed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  await host.open({ html: '<main>Document Change Sample</main>', width: 600, height: 600, title: 'Document Change Sample', parent })
  const win = windows[0]
  assert.equal(win.options.frame, false)
  assert.equal(win.options.height, 628)
  assert.equal(win.options.x, 124)
  assert.ok(win.options.y >= 74)
  const docHtml = Buffer.from(win.url.split(',')[1], 'base64').toString('utf8')
  assert.match(docHtml, /-webkit-app-region:drag/)
  assert.match(docHtml, /data-plugin-drag-bar/)
  // Bare Escape notifies host to dismiss modal panel without closing the plugin window.
  let prevented = false
  win.webContents.emit('before-input-event', { preventDefault() { prevented = true } }, {
    type: 'keyDown', key: 'Escape', control: false, meta: false, alt: false, shift: false, isComposing: false,
  })
  assert.equal(prevented, false)
  assert.equal(win.closed, false)
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-notice', { kind: 'dismiss-host' }])
  host.close()
})

function focusedWindowHost() {
  const windows = []
  const sent = []
  const host = createPluginUiHost({
    platform: 'linux',
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.menuBarHidden = false
        this.destroyed = false
        this.focused = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      isFocused() { return this.focused }
      focus() { this.focused = true; this.emit('focus') }
      blur() { this.focused = false; this.emit('blur') }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setMenuBarVisibility(visible) { this.menuBarHidden = visible === false }
      show() {}
      hide() {}
      close() { this.emit('close'); this.destroyed = true; this.emit('closed') }
      destroy() { this.emit('close'); this.destroyed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  return { host, windows, sent }
}

test('#5211 closing a focused plugin UI window returns focus to the host window, without stealing it when unfocused', async () => {
  let focusCalls = 0
  const parent = {
    isDestroyed: () => false,
    focus: () => { focusCalls += 1 },
  }
  const { host, windows } = focusedWindowHost()
  await host.open({ html: '<p>first</p>', title: 'First', parent })
  const first = windows[0]
  first.focus()
  // Browser-window close from the plugin page (its injected Linux close button).
  first.close()
  assert.equal(focusCalls, 1)

  await host.open({ html: '<p>second</p>', title: 'Second', parent })
  const second = windows[1]
  second.focus()
  // Host-initiated close (plugin finishes or Stop plugin) must restore focus too.
  host.close()
  assert.equal(focusCalls, 2)

  await host.open({ html: '<p>third</p>', title: 'Third', parent })
  const third = windows[2]
  third.focus()
  third.blur()
  host.close()
  assert.equal(focusCalls, 2)
})
